// 智能分析引擎：明细下钻（drill-records）与图文报告摘要（report-summary）（第 117-A 轮）。
//
// ============================ drill-records ============================
//
// 联动表某一行点击「展开」时，按 `period_key` / `dimension_value` 精准取回
// 原始票据明细（默认 50 条，最多 200）。SQL 侧过滤 + 紧凑投影，
// 目标 <= 1.0s。
//
// ============================ report-summary ============================
//
// **绝不让 LLM 算账**：确定性指标先由后端算好（复用 query 的聚合结果），
// LLM 只负责把这些数字组织成中文管理结论。LLM 不可用时回落到
// 确定性中文模板 —— 保证「生成图文报告」100% 可用、零幻觉。
package service

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/Tencent/WeKnora/internal/types"
)

// AnalyticsDrillRecord 是一条下钻票据（紧凑投影）。
type AnalyticsDrillRecord struct {
	KnowledgeID string  `json:"knowledge_id"`
	Title       string  `json:"title"`
	InvoiceNo   string  `json:"invoice_no"`
	InvoiceDate string  `json:"invoice_date"`
	Category    string  `json:"category"`
	SellerName  string  `json:"seller_name"`
	SellerShort string  `json:"seller_short"`
	Amount      float64 `json:"amount"`
	Tax         float64 `json:"tax"`
	TotalAmount float64 `json:"total_amount"`
	PlateNo     string  `json:"plate_no,omitempty"`
	Tags        []string `json:"tags,omitempty"`
}

// AnalyticsDrillRequest 是 drill-records 的参数。
type AnalyticsDrillRequest struct {
	ScopeKey     string
	Granularity  string
	Year         int
	PeriodKey    string
	Dimension    string
	DimensionValue string
	ExcludeCategories []string
	Limit        int
}

// analyticsDrillSQL 下钻明细查询（库内过滤 + 紧凑投影）。
//
// 参数：kbID, tenantID, from, to, [periodKey], [dimValue], [视角/排除...], limit
const analyticsDrillSQL = `
WITH %s,
scoped AS (
  SELECT * FROM dedup
  WHERE COALESCE(d,'') >= $3 AND COALESCE(d,'') <= $4 %s %s %s
)
SELECT
  kid AS knowledge_id,
  COALESCE(NULLIF(no,''),'') AS invoice_no,
  d AS invoice_date,
  COALESCE(NULLIF(cat,''),'未分类') AS category,
  seller AS seller_name,
  plate AS plate_no,
  total_amount,
  tax
FROM scoped
ORDER BY d DESC, no ASC
LIMIT $%d`

// DrillRecords 按联动表行下钻原始票据。
func (s *InvoiceAnalyticsService) DrillRecords(
	ctx context.Context, kbID string, tenantID uint64, req AnalyticsDrillRequest,
) ([]AnalyticsDrillRecord, error) {
	req.Granularity = normalizeGranularity(req.Granularity)
	if req.Year <= 0 {
		req.Year = currentYear()
	}
	if req.Limit <= 0 {
		req.Limit = 50
	}
	if req.Limit > 200 {
		req.Limit = 200
	}
	scope := s.resolveScope(ctx, req.ScopeKey)
	cardCats := s.scopeCardCategories(ctx, scope)

	from := fmt.Sprintf("%d-01-01", req.Year)
	to := fmt.Sprintf("%d-12-31", req.Year)
	args := []any{kbID, tenantID, from, to}

	// 分期过滤（period_key 直接与 SQL 的分期表达式比对）。
	periodSQL := ""
	if pk := strings.TrimSpace(req.PeriodKey); pk != "" {
		args = append(args, pk)
		periodSQL = fmt.Sprintf(" AND (%s) = $%d", periodExprFor(req.Granularity), len(args))
	}
	// 维度过滤（如某车牌 / 某分类）。
	dimSQL := ""
	if dv := strings.TrimSpace(req.DimensionValue); dv != "" {
		allowed := s.scopeFieldSet(ctx, scope)
		dim := strings.TrimSpace(req.Dimension)
		if dim == "" {
			dim = "category"
		}
		if expr, ok := validateDimension(dim, allowed); ok {
			args = append(args, dv)
			dimSQL = fmt.Sprintf(" AND COALESCE(NULLIF(%s,''),'未分类') = $%d", expr, len(args))
		}
	}
	scopeSQL, scopeArgs := scopeFilterForCard(scope, cardCats, req.ExcludeCategories, len(args))
	args = append(args, scopeArgs...)
	args = append(args, req.Limit)

	sqlText := fmt.Sprintf(analyticsDrillSQL, analyticsBaseCTE(), scopeSQL, periodSQL, dimSQL, len(args))
	var rows []struct {
		KnowledgeID string  `gorm:"column:knowledge_id"`
		InvoiceNo   string  `gorm:"column:invoice_no"`
		InvoiceDate string  `gorm:"column:invoice_date"`
		Category    string  `gorm:"column:category"`
		SellerName  string  `gorm:"column:seller_name"`
		PlateNo     string  `gorm:"column:plate_no"`
		TotalAmount float64 `gorm:"column:total_amount"`
		Tax         float64 `gorm:"column:tax"`
	}
	if err := s.db.WithContext(ctx).Raw(sqlText, args...).Scan(&rows).Error; err != nil {
		return nil, fmt.Errorf("analytics drill: %w", err)
	}
	if len(rows) == 0 {
		return []AnalyticsDrillRecord{}, nil
	}
	// 标题与标签：单独一次轻量查询（避免在主 SQL 里重复传输 title）。
	ids := make([]string, 0, len(rows))
	for _, r := range rows {
		ids = append(ids, r.KnowledgeID)
	}
	titles := s.loadTitlesByIDs(ctx, kbID, ids)
	tagMap := s.loadTagsByIDs(ctx, ids)

	out := make([]AnalyticsDrillRecord, 0, len(rows))
	for _, r := range rows {
		rec := AnalyticsDrillRecord{
			KnowledgeID: r.KnowledgeID,
			Title:       titles[r.KnowledgeID],
			InvoiceNo:   r.InvoiceNo,
			InvoiceDate: r.InvoiceDate,
			Category:    r.Category,
			SellerName:  r.SellerName,
			SellerShort: SellerSmartShortName(r.SellerName),
			Tax:         analyticsRound(r.Tax),
			TotalAmount: analyticsRound(r.TotalAmount),
			PlateNo:     r.PlateNo,
			Tags:        tagMap[r.KnowledgeID],
		}
		out = append(out, rec)
	}
	return out, nil
}

// loadTagsByIDs 批量取标签（一次 IN 查询，消除 N+1）。
func (s *InvoiceAnalyticsService) loadTagsByIDs(
	ctx context.Context, ids []string,
) map[string][]string {
	out := make(map[string][]string, len(ids))
	if s.db == nil || len(ids) == 0 {
		return out
	}
	var pairs []struct {
		KnowledgeID string `gorm:"column:knowledge_id"`
		TagName     string `gorm:"column:tag_name"`
	}
	if err := s.db.WithContext(ctx).Raw(`
SELECT r.knowledge_id::text AS knowledge_id, COALESCE(t.name,'') AS tag_name
FROM knowledge_tag_relations r
JOIN knowledge_tags t ON t.id = r.tag_id
WHERE r.knowledge_id::text IN ?`, ids).Scan(&pairs).Error; err != nil {
		return out
	}
	for _, p := range pairs {
		if p.TagName = strings.TrimSpace(p.TagName); p.TagName == "" {
			continue
		}
		out[p.KnowledgeID] = append(out[p.KnowledgeID], p.TagName)
	}
	return out
}

// loadTitlesByIDs 批量取文件标题（一次 IN 查询）。
func (s *InvoiceAnalyticsService) loadTitlesByIDs(
	ctx context.Context, kbID string, ids []string,
) map[string]string {
	out := make(map[string]string, len(ids))
	if s.db == nil || len(ids) == 0 {
		return out
	}
	var pairs []struct {
		ID    string `gorm:"column:id"`
		Title string `gorm:"column:title"`
	}
	if err := s.db.WithContext(ctx).Raw(`
SELECT id::text AS id, COALESCE(NULLIF(title,''), file_name, '') AS title
FROM knowledges WHERE knowledge_base_id = ? AND id::text IN ?`, kbID, ids).
		Scan(&pairs).Error; err != nil {
		return out
	}
	for _, p := range pairs {
		out[p.ID] = p.Title
	}
	return out
}

// ---------------------------------------------------------------------------
// 图文报告摘要
// ---------------------------------------------------------------------------

// AnalyticsReportRequest 是 report-summary 的入参。
type AnalyticsReportRequest struct {
	ScopeKey    string `json:"scope_key"`
	Granularity string `json:"granularity"`
	Year        int    `json:"year"`
	Basis       string `json:"basis"`
	// Summary 前端已拿到的确定性聚合摘要（可选）。
	// 传了就直接用，不传则由后端按 scope+granularity+year 现算。
	Summary *AnalyticsReportSummary `json:"summary,omitempty"`
}

// AnalyticsReportSummary 是报告的确定性数字底座（LLM 只描述、不计算）。
type AnalyticsReportSummary struct {
	ScopeLabel   string   `json:"scope_label"`
	Year         int      `json:"year"`
	Granularity  string   `json:"granularity"`
	TotalAmount  float64  `json:"total_amount"`
	Amount       float64  `json:"amount"`
	Tax          float64  `json:"tax"`
	InvoiceCount int      `json:"invoice_count"`
	YoYPct       *float64 `json:"yoy_pct"`
	MoMPct       *float64 `json:"mom_pct"`
	// TopCategory / TopCategoryRatio 最大分类。
	TopCategory      string  `json:"top_category"`
	TopCategoryRatio float64 `json:"top_category_ratio"`
	// TopSeller / CR5。
	TopSeller string   `json:"top_seller"`
	CR5Ratio  *float64 `json:"cr5_ratio"`
	// PeakMonth / PeakMonthAmount 支出最高月。
	PeakMonth       string  `json:"peak_month"`
	PeakMonthAmount float64 `json:"peak_month_amount"`
	ExceptionCount  int     `json:"exception_count"`
	// Series 分期金额（用于生成「波动」类结论）。
	SeriesLabels []string  `json:"series_labels"`
	SeriesValues []float64 `json:"series_values"`
}

// AnalyticsReportResult 是 report-summary 的响应。
type AnalyticsReportResult struct {
	Summary     AnalyticsReportSummary `json:"summary"`
	Conclusions []string               `json:"conclusions"`
	// Source llm | rule（前端可据此显示「AI 生成 / 规则生成」角标）。
	Source string `json:"source"`
}

// reportSummarizer 是 LLM 摘要能力的最小接口（可选注入）。
type reportSummarizer interface {
	SummarizeReport(ctx context.Context, s AnalyticsReportSummary) ([]string, error)
}

// SetReportSummarizer 注入 LLM 摘要器（nil 表示只用规则模板）。
func (s *InvoiceAnalyticsService) SetReportSummarizer(r reportSummarizer) {
	if s != nil {
		s.reportSummarizer = r
	}
}

// BuildReportSummary 计算报告的确定性数字底座。
func (s *InvoiceAnalyticsService) BuildReportSummary(
	ctx context.Context, kbID string, tenantID uint64, req AnalyticsReportRequest,
) AnalyticsReportSummary {
	req.Granularity = normalizeGranularity(req.Granularity)
	if req.Year <= 0 {
		req.Year = currentYear()
	}
	if req.Basis != "amount" {
		req.Basis = "total"
	}
	scope := s.resolveScope(ctx, req.ScopeKey)
	out := AnalyticsReportSummary{
		ScopeLabel: scope.Label, Year: req.Year, Granularity: req.Granularity,
	}
	if out.ScopeLabel == "" {
		out.ScopeLabel = "当前视角"
	}

	q := AnalyticsQueryRequest{
		ScopeKey: req.ScopeKey, Granularity: req.Granularity,
		Year: req.Year, Basis: req.Basis,
		// 只要指标条与主图，避免为一个摘要跑全部 widget。
		WidgetsOverride: []types.BlueprintWidget{{
			ID: "w_report_period", Type: types.WidgetTypePeriodCompare,
			Slot: types.SlotPrimary12, Granularity: req.Granularity,
		}},
	}
	res, err := s.QueryAnalytics(ctx, kbID, tenantID, q)
	if err != nil || res == nil {
		return out
	}
	out.TotalAmount = res.MetricStrip.TotalAmount
	out.Amount = res.MetricStrip.Amount
	out.Tax = res.MetricStrip.Tax
	out.InvoiceCount = res.MetricStrip.InvoiceCount
	out.YoYPct = res.MetricStrip.YoYPct
	out.MoMPct = res.MetricStrip.MoMPct
	out.ExceptionCount = res.MetricStrip.ExceptionCount

	// 主图序列 + 峰值月。
	for _, wd := range res.WidgetsData {
		if wd.Type != types.WidgetTypePeriodCompare {
			continue
		}
		out.SeriesLabels = wd.Labels
		out.SeriesValues = wd.Current
		var peak float64
		for i, v := range wd.Current {
			if v > peak {
				peak = v
				if i < len(wd.Labels) {
					out.PeakMonth = wd.Labels[i]
					out.PeakMonthAmount = v
				}
			}
		}
	}
	// 最大分类与 CR5（复用既有 Analytics 的聚合，口径一致）。
	lq := InvoiceAnalyticsQuery{
		StartDate: fmt.Sprintf("%d-01-01", req.Year),
		EndDate:   fmt.Sprintf("%d-12-31", req.Year),
		Basis:     req.Basis,
	}
	if scope.Type == "category" {
		lq.Category = scope.Category
	} else if scope.Type == "card" {
		lq.CardID = scope.CardID
	}
	if legacy, err := s.Analytics(ctx, kbID, tenantID, lq); err == nil && legacy != nil {
		if len(legacy.Categories) > 0 {
			out.TopCategory = legacy.Categories[0].Category
			if legacy.KPI.TotalAmount > 0 {
				out.TopCategoryRatio = legacy.Categories[0].TotalAmount / legacy.KPI.TotalAmount
			}
		}
		if len(legacy.SellersTop) > 0 {
			out.TopSeller = legacy.SellersTop[0].ShortName
			if out.TopSeller == "" {
				out.TopSeller = legacy.SellersTop[0].SellerName
			}
		}
		out.CR5Ratio = legacy.CR5Ratio
	}
	return out
}

// GenerateReport 生成图文报告结论（LLM 优先，规则兜底）。
func (s *InvoiceAnalyticsService) GenerateReport(
	ctx context.Context, kbID string, tenantID uint64, req AnalyticsReportRequest,
) *AnalyticsReportResult {
	summary := AnalyticsReportSummary{}
	if req.Summary != nil {
		// 前端已算好 → 直接用（保证「数字来自前端看到的同一份聚合」）。
		summary = *req.Summary
	} else {
		summary = s.BuildReportSummary(ctx, kbID, tenantID, req)
	}
	res := &AnalyticsReportResult{Summary: summary, Source: "rule"}
	if s.reportSummarizer != nil {
		callCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		if lines, err := s.reportSummarizer.SummarizeReport(callCtx, summary); err == nil && len(lines) > 0 {
			res.Conclusions = lines
			res.Source = "llm"
			return res
		}
	}
	res.Conclusions = ruleReportConclusions(summary)
	return res
}

// ruleReportConclusions 确定性中文结论模板（零幻觉）。
//
// 每条结论都引用真实数据点，且只在数据支持时才输出（避免「本月无数据却
// 说本月增长」这类胡说）。
func ruleReportConclusions(s AnalyticsReportSummary) []string {
	out := make([]string, 0, 4)
	if s.InvoiceCount == 0 {
		return []string{fmt.Sprintf("%s %d 年暂无有效票据数据。", s.ScopeLabel, s.Year)}
	}
	// ① 总量 + 同比。
	line := fmt.Sprintf("%s %d 年共 %d 张有效发票，价税合计 ¥%.2f（不含税 ¥%.2f，进项税 ¥%.2f）。",
		s.ScopeLabel, s.Year, s.InvoiceCount, s.TotalAmount, s.Amount, s.Tax)
	if s.YoYPct != nil {
		line += fmt.Sprintf("同比增长 %.1f%%。", *s.YoYPct)
	}
	out = append(out, line)

	// ② 结构：最大分类占比。
	if s.TopCategory != "" && s.TopCategoryRatio > 0 {
		pct := s.TopCategoryRatio * 100
		line = fmt.Sprintf("支出结构上「%s」占比最高，达 %.1f%%。", s.TopCategory, pct)
		if pct >= 50 {
			line += "单一分类占比过半，建议剔除后观察日常开支的真实变化趋势。"
		}
		out = append(out, line)
	}

	// ③ 波动：峰值月。
	if s.PeakMonth != "" && s.PeakMonthAmount > 0 {
		line = fmt.Sprintf("分期看，%s 支出最高，为 ¥%.2f。", s.PeakMonth, s.PeakMonthAmount)
		if s.MoMPct != nil {
			line += fmt.Sprintf("最近一期环比 %.1f%%。", *s.MoMPct)
		}
		out = append(out, line)
	}

	// ④ 风险：供应商集中度 + 异常。
	risk := make([]string, 0, 2)
	if s.CR5Ratio != nil && *s.CR5Ratio >= 60 {
		risk = append(risk, fmt.Sprintf("前 5 大供应商集中度 %.1f%%，存在供应依赖风险", *s.CR5Ratio))
	}
	if s.ExceptionCount > 0 {
		risk = append(risk, fmt.Sprintf("待处理异常 %d 项（含重复入账/字段缺失）", s.ExceptionCount))
	}
	if len(risk) > 0 {
		out = append(out, "风险提示："+strings.Join(risk, "；")+"。")
	}
	return out
}
