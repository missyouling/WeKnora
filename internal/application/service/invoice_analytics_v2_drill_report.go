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
	"sync"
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
  -- 第 117-B8 轮：返回**原始开票日期**供核对票面；命中归属期由 scoped 的
  -- 分析归属日期 d 负责（点 2025年12月 电费行会命中 2026-01 开票的票）。
  d_raw AS invoice_date,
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
	/*
		SingleCategory 表示当前视角本身就是单一分类（如 `cat:办公费`，第 117-B11 轮）。

		为什么需要它：单分类视角下 TopCategoryRatio 恒为 100%，若沿用
		「占比最高 / 建议剔除」模板，会输出
		「支出结构上『办公费』占比最高，达 100.0%。单一分类占比过半，
		建议剔除后观察日常开支的真实变化趋势。」——
		用户已经在看办公费，却被告知「建议剔除办公费」，纯属语义倒错。
		单分类视角改说峰值期、环比/同比与供应商集中度。
	*/
	SingleCategory bool `json:"single_category"`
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
		// 第 117-B11 轮：单分类视角（cat:xxx）跳过「占比最高 / 建议剔除」结构段。
		SingleCategory: scope.Type == "category" && strings.TrimSpace(scope.Category) != "",
	}
	if out.ScopeLabel == "" {
		out.ScopeLabel = "当前视角"
	}

	// ---- 并发取数（第 117-C 轮性能修正）----
	//
	// 报告只需要 4 组数字：指标条 / 分期序列 / 分类 Top / 供应商 Top+CR5，
	// 外加一个「异常项数」。这 5 条查询彼此无依赖，并发跑，墙钟 = 最慢那条。
	//
	// 关键取舍：**不再拉 800 行明细去算异常**。
	// 真机实测（VM→Supabase 跨洋 40~90KB/s）：一次 exceptions 扫描要传 ~100KB，
	// 单这一项就 1.2~2.6s —— 而报告只用到 4 个计数字段。
	// 现在改用一条只回传单行的聚合 SQL（`buildExceptionCounts`），
	// 判据与 `buildExceptions` 逐条对齐（含「票号出现 ≥2 次才算重复」）。
	qreq := AnalyticsQueryRequest{
		ScopeKey: scope.Key, Granularity: req.Granularity,
		Year: req.Year, Basis: req.Basis, ComparePrevYear: true,
	}
	cardCats := s.scopeCardCategories(ctx, scope)

	var (
		strip    *AnalyticsMetricStrip
		period   AnalyticsWidgetData
		hasPeriod bool
		catRank  AnalyticsWidgetData
		hasCat   bool
		sellRank AnalyticsWidgetData
		hasSell  bool
		counts   InvoiceExceptionCounts
	)
	var wg sync.WaitGroup
	wg.Add(5)
	go func() {
		defer wg.Done()
		if v, err := s.buildMetricStrip(ctx, kbID, tenantID, scope, cardCats, qreq); err == nil {
			strip = v
		}
	}()
	go func() {
		defer wg.Done()
		period, hasPeriod = s.buildPeriodCompare(ctx, kbID, tenantID, scope, cardCats, qreq, types.BlueprintWidget{
			ID: "w_report_period", Type: types.WidgetTypePeriodCompare,
			Slot: types.SlotPrimary12, Granularity: req.Granularity, ShowMeanLine: true,
		})
	}()
	go func() {
		defer wg.Done()
		catRank, hasCat = s.buildDimensionRank(ctx, kbID, tenantID, scope, cardCats, qreq, types.BlueprintWidget{
			ID: "w_report_cat", Type: types.WidgetTypeDimensionRank,
			Slot: types.SlotAuxLeft6, Dimension: "category", TopN: 5,
		})
	}()
	go func() {
		defer wg.Done()
		sellRank, hasSell = s.buildDimensionRank(ctx, kbID, tenantID, scope, cardCats, qreq, types.BlueprintWidget{
			ID: "w_report_seller", Type: types.WidgetTypeDimensionRank,
			Slot: types.SlotAuxRight6, Dimension: "seller_name", TopN: 5,
		})
	}()
	go func() {
		defer wg.Done()
		counts = s.buildExceptionCounts(ctx, kbID, tenantID, scope, cardCats, qreq)
	}()
	wg.Wait()

	if strip != nil {
		out.TotalAmount = strip.TotalAmount
		out.Amount = strip.Amount
		out.Tax = strip.Tax
		out.InvoiceCount = strip.InvoiceCount
		out.YoYPct = strip.YoYPct
	}
	out.ExceptionCount = counts.Total

	// 主图序列 + 峰值期。
	if hasPeriod {
		out.SeriesLabels = period.Labels
		out.SeriesValues = period.Current
		var peak float64
		for i, v := range period.Current {
			if v > peak {
				peak = v
				if i < len(period.Labels) {
					out.PeakMonth = period.Labels[i]
					out.PeakMonthAmount = v
				}
			}
		}
		// 环比：取最近两个有数据的期（与指标条口径一致，不额外查库）。
		for i := len(period.Current) - 1; i >= 1; i-- {
			if period.Current[i] > 0 && period.Current[i-1] > 0 {
				out.MoMPct = growthPercent(period.Current[i], period.Current[i-1])
				break
			}
		}
	}
	// 最大分类 / Top 供应商 / CR5：全部来自 v2 维度排行，口径与页面表格一致。
	if hasCat && len(catRank.RankItems) > 0 {
		top := catRank.RankItems[0]
		out.TopCategory = top.Name
		// RankItem.Ratio 是百分比（0~100），summary 里要 0~1 比例。
		out.TopCategoryRatio = top.Ratio / 100
	}
	if hasSell && len(sellRank.RankItems) > 0 {
		top := sellRank.RankItems[0]
		out.TopSeller = top.Label
		if out.TopSeller == "" {
			out.TopSeller = top.Name
		}
		out.CR5Ratio = sellRank.CR5Ratio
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
	//
	// 单分类视角跳过本段（第 117-B11 轮）：`cat:办公费` 下占比恒为 100%，
	// 「占比最高 + 建议剔除」是语义倒错 —— 用户已经在看这一类。
	// 单分类改由 ③ 峰值期与 ④ 供应商集中度承担洞察，不再输出结构段。
	if !s.SingleCategory && s.TopCategory != "" && s.TopCategoryRatio > 0 {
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

// analyticsExceptionCountSQL 只回传 4 个异常计数（单行），不拉明细。
//
// 判据与 `buildExceptions` 逐条对齐（第 116.6 轮的「票号出现 ≥2 次才算重复」
// 也在里面），区别只是把分类工作交给 SQL、回传一行而不是 800 行：
//   · extract_failed：同一文件（kid）去重后，提取状态 failed 且解析未 failed；
//   · duplicate：本视角口径内同一票号出现 >= 2 次的**票号个数**；
//   · missing_fields：缺票号 / 缺日期 / 价税合计 <= 0 的行数；
//   · monthly_spike：某月金额 >= 年内月均 × 1.8 的月份数（月数 > 1 才判）。
const analyticsExceptionCountSQL = `
WITH %s,
scoped AS (
  SELECT * FROM dedup
  WHERE COALESCE(d,'') >= $3 AND COALESCE(d,'') <= $4 %s
),
base AS (
  SELECT
    count(DISTINCT kid) FILTER (WHERE est = 'failed' AND COALESCE(pst,'') <> 'failed') AS extract_failed,
    count(*) FILTER (WHERE COALESCE(no,'') = '' OR COALESCE(d,'') = '' OR total_amount <= 0) AS missing_fields
  FROM scoped
),
dups AS (
  SELECT count(*) AS n FROM (
    SELECT no FROM scoped WHERE COALESCE(no,'') <> '' GROUP BY no HAVING count(*) >= 2
  ) t
),
months AS (
  SELECT substring(d,1,7) AS m, sum(total_amount) AS s
  FROM scoped WHERE length(d) >= 7 GROUP BY 1
),
spike AS (
  SELECT count(*) AS n FROM months
  WHERE s >= 1.8 * (SELECT COALESCE(sum(s),0) FROM months) / NULLIF((SELECT count(*) FROM months), 0)
)
SELECT
  base.extract_failed AS extract_failed,
  dups.n AS duplicate,
  base.missing_fields AS missing_fields,
  CASE
    WHEN (SELECT count(*) FROM months) > 1
     AND (SELECT COALESCE(sum(s),0) FROM months) > 0
    THEN (SELECT n FROM spike)
    ELSE 0
  END AS monthly_spike
FROM base, dups`

// buildExceptionCounts 计算异常计数（不返回明细）。
func (s *InvoiceAnalyticsService) buildExceptionCounts(
	ctx context.Context, kbID string, tenantID uint64, scope AnalyticsScope, cardCats []string,
	req AnalyticsQueryRequest,
) InvoiceExceptionCounts {
	from := fmt.Sprintf("%d-01-01", req.Year)
	to := fmt.Sprintf("%d-12-31", req.Year)
	args := []any{kbID, tenantID, from, to}
	scopeSQL, scopeArgs := scopeFilterForCard(scope, cardCats, req.ExcludeCategories, len(args))
	args = append(args, scopeArgs...)
	sqlText := fmt.Sprintf(analyticsExceptionCountSQL, analyticsBaseCTE(), scopeSQL)

	var row struct {
		ExtractFailed int `gorm:"column:extract_failed"`
		Duplicate     int `gorm:"column:duplicate"`
		MissingFields int `gorm:"column:missing_fields"`
		MonthlySpike  int `gorm:"column:monthly_spike"`
	}
	if err := s.db.WithContext(ctx).Raw(sqlText, args...).Scan(&row).Error; err != nil {
		// 计数失败不能拖垮报告：返回零值，前端只会少一行「待处理异常」提示。
		return InvoiceExceptionCounts{}
	}
	out := InvoiceExceptionCounts{
		ExtractFailed: row.ExtractFailed,
		Duplicate:     row.Duplicate,
		MissingFields: row.MissingFields,
		MonthlySpike:  row.MonthlySpike,
	}
	out.Total = out.ExtractFailed + out.Duplicate + out.MissingFields + out.MonthlySpike
	return out
}
