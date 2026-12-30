// 智能分析引擎：各 widget 的聚合实现（第 117-A 轮）。
//
// 每个 widget 一条库内聚合 SQL，只回传几十行。
// 所有维度名都经 `validateDimension` 的白名单校验（正则 + 分类字典双闸）。
package service

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"github.com/Tencent/WeKnora/internal/types"
)

// analyticsDimAggSQL 按维度聚合（排行 / 构成 / 多序列共用）。
//
// 参数：kbID, tenantID, from, to [+ 视角/排除条件]
// %s = 维度表达式（已白名单校验）
const analyticsDimAggSQL = `
WITH %s,
scoped AS (
  SELECT * FROM dedup
  WHERE COALESCE(d,'') >= $3 AND COALESCE(d,'') <= $4 %s
)
SELECT
  COALESCE(NULLIF(%s, ''), '未分类') AS dim_value,
  sum(total_amount) AS amt,
  sum(amount) AS amt_ex,
  count(*) AS cnt
FROM scoped
GROUP BY 1
ORDER BY 2 DESC
LIMIT 200`

// analyticsDimRow 是维度聚合的单行。
type analyticsDimRow struct {
	DimValue string  `gorm:"column:dim_value"`
	Amt      float64 `gorm:"column:amt"`
	AmtEx    float64 `gorm:"column:amt_ex"`
	Cnt      int     `gorm:"column:cnt"`
}

// buildWidgetData 按 widget 类型分发到具体聚合。
func (s *InvoiceAnalyticsService) buildWidgetData(
	ctx context.Context, kbID string, tenantID uint64, scope AnalyticsScope, cardCats []string,
	req AnalyticsQueryRequest, w types.BlueprintWidget,
) (AnalyticsWidgetData, bool) {
	switch w.Type {
	case types.WidgetTypePeriodCompare:
		return s.buildPeriodCompare(ctx, kbID, tenantID, scope, cardCats, req, w)
	case types.WidgetTypeDimensionRank:
		return s.buildDimensionRank(ctx, kbID, tenantID, scope, cardCats, req, w)
	case types.WidgetTypeBreakdownDonut:
		return s.buildBreakdown(ctx, kbID, tenantID, scope, cardCats, req, w)
	case types.WidgetTypeCumulativeCompare:
		return s.buildCumulativeCompare(ctx, kbID, tenantID, scope, cardCats, req, w)
	case types.WidgetTypeMultiSeries:
		return s.buildMultiSeries(ctx, kbID, tenantID, scope, cardCats, req, w)
	case types.WidgetTypeLinkedTable:
		return s.buildLinkedTable(ctx, kbID, tenantID, scope, cardCats, req, w)
	}
	return AnalyticsWidgetData{}, false
}

// loadDimRows 执行维度聚合（内部工具）。
func (s *InvoiceAnalyticsService) loadDimRows(
	ctx context.Context, kbID string, tenantID uint64, scope AnalyticsScope, cardCats []string,
	req AnalyticsQueryRequest, dimExpr string,
) ([]analyticsDimRow, float64) {
	from := fmt.Sprintf("%d-01-01", req.Year)
	to := fmt.Sprintf("%d-12-31", req.Year)
	args := []any{kbID, tenantID, from, to}
	scopeSQL, scopeArgs := scopeFilterForCard(scope, cardCats, req.ExcludeCategories, len(args))
	args = append(args, scopeArgs...)
	sqlText := fmt.Sprintf(analyticsDimAggSQL, analyticsBaseCTE(), scopeSQL, dimExpr)
	var rows []analyticsDimRow
	if err := s.db.WithContext(ctx).Raw(sqlText, args...).Scan(&rows).Error; err != nil {
		return nil, 0
	}
	var total float64
	for _, r := range rows {
		if req.Basis == "amount" {
			total += r.AmtEx
		} else {
			total += r.Amt
		}
	}
	return rows, total
}

// buildDimensionRank 维度排行 + CR5。
func (s *InvoiceAnalyticsService) buildDimensionRank(
	ctx context.Context, kbID string, tenantID uint64, scope AnalyticsScope, cardCats []string,
	req AnalyticsQueryRequest, w types.BlueprintWidget,
) (AnalyticsWidgetData, bool) {
	allowed := s.scopeFieldSet(ctx, scope)
	dim := strings.TrimSpace(w.Dimension)
	if dim == "" {
		dim = "seller_name"
	}
	expr, ok := validateDimension(dim, allowed)
	if !ok {
		return AnalyticsWidgetData{}, false
	}
	rows, total := s.loadDimRows(ctx, kbID, tenantID, scope, cardCats, req, expr)
	if len(rows) == 0 {
		return AnalyticsWidgetData{}, false
	}
	topN := w.TopN
	if topN <= 0 {
		topN = 10
	}
	items := make([]AnalyticsRankItem, 0, topN)
	var cr5 float64
	for i, r := range rows {
		v := r.Amt
		if req.Basis == "amount" {
			v = r.AmtEx
		}
		item := AnalyticsRankItem{
			Name: r.DimValue, Amount: analyticsRound(v), Count: r.Cnt,
			RowKey: r.DimValue,
		}
		// 供应商走智能简称（与既有 analytics 口径一致）。
		if dim == "seller_name" {
			item.Label = SellerSmartShortName(r.DimValue)
		}
		if total > 0 {
			item.Ratio = analyticsRound(v / total * 100)
		}
		if i < 5 {
			cr5 += v
		}
		if i < topN {
			items = append(items, item)
		}
	}
	sortRankItems(items)
	data := AnalyticsWidgetData{ID: w.ID, Type: w.Type, RankItems: items}
	if total > 0 {
		cr := analyticsRound(cr5 / total * 100)
		data.CR5Ratio = &cr
	}
	return data, true
}

// buildBreakdown 构成（环形 + 排行）。
//
// 硬约束：基数 < 2 时**不生成**（100% 单色死环无信息量）。
func (s *InvoiceAnalyticsService) buildBreakdown(
	ctx context.Context, kbID string, tenantID uint64, scope AnalyticsScope, cardCats []string,
	req AnalyticsQueryRequest, w types.BlueprintWidget,
) (AnalyticsWidgetData, bool) {
	allowed := s.scopeFieldSet(ctx, scope)
	dim := strings.TrimSpace(w.Dimension)
	if dim == "" {
		dim = "category"
	}
	expr, ok := validateDimension(dim, allowed)
	if !ok {
		return AnalyticsWidgetData{}, false
	}
	rows, total := s.loadDimRows(ctx, kbID, tenantID, scope, cardCats, req, expr)
	// 死环防护：去重后只有 1 项 → 不画。
	if len(rows) < 2 {
		return AnalyticsWidgetData{}, false
	}
	items := make([]AnalyticsRankItem, 0, len(rows))
	for _, r := range rows {
		v := r.Amt
		if req.Basis == "amount" {
			v = r.AmtEx
		}
		item := AnalyticsRankItem{
			Name: r.DimValue, Amount: analyticsRound(v), Count: r.Cnt,
			RowKey: r.DimValue,
		}
		if dim == "seller_name" {
			item.Label = SellerSmartShortName(r.DimValue)
		}
		if total > 0 {
			item.Ratio = analyticsRound(v / total * 100)
		}
		items = append(items, item)
	}
	sortRankItems(items)
	return AnalyticsWidgetData{ID: w.ID, Type: w.Type, Breakdown: items}, true
}

// ---------------------------------------------------------------------------
// 第 117-B12.7 轮：年度累计支出对比（YTD，cumulative_compare）
//
// 全面下线「用量与金额 / 电量与金额」双轴图（含对能耗管理账单模块的跨模块
// 查询），发票分析回归 100% 独立自洽的财务金额口径：
//   · 本期金额：当前视角按所属期（analyticsEffectiveDateSQL 產出的 d）聚合；
//   · 去年同期：上一年度同口径聚合后映射到本期分期键；
//   · 逐期累计：PostgreSQL 窗口函数 SUM() OVER (ORDER BY idx) 计算 cum_current /
//     cum_previous；累计差额 / 累计同比在库内同步计算；
//   · 智能截断：定位本年最后一个 amt > 0 的期序号 last_active_idx，
//     其后未来空期的 cum_current / cum_delta / cum_yoy_pct 返回 NULL。
// ---------------------------------------------------------------------------

// cumulativePeriodCount 该粒度下的期数（月 12 / 季 4 / 半年 2 / 年 1）。
func cumulativePeriodCount(granularity string) int {
	switch granularity {
	case "quarter":
		return 4
	case "half_year":
		return 2
	case "year":
		return 1
	default:
		return 12
	}
}

// cumulativePeriodsCTE 生成当前查询年的完整期网格（PostgreSQL generate_series）。
//
// 必须产出完整网格而不是只产出有数据的期：这样「未来空月」才有对应的行，
// 才能在库内把 cum_current 截断为 NULL；缺月也能沿用前值累计，不中断 X 轴。
func cumulativePeriodsCTE(granularity string) string {
	switch granularity {
	case "quarter":
		return `SELECT g AS idx, (substring($3,1,4) || '-Q' || g::text) AS period_key FROM generate_series(1, 4) AS g`
	case "half_year":
		return `SELECT g AS idx, (substring($3,1,4) || '-H' || g::text) AS period_key FROM generate_series(1, 2) AS g`
	case "year":
		return `SELECT 1 AS idx, substring($3,1,4) AS period_key`
	default:
		return `SELECT g AS idx, (substring($3,1,4) || '-' || lpad(g::text, 2, '0')) AS period_key FROM generate_series(1, 12) AS g`
	}
}

// analyticsCumulativeCompareSQL 年度累计支出对比（PostgreSQL 100% 库内聚合）。
//
// 参数：kbID, tenantID, from, to, prevFrom, prevTo [+ 视角/排除条件，$7 起]
// 输出：每期一行（idx, period_key, amt, prev_amt, cum_current, cum_previous,
// cum_delta, cum_yoy_pct）。
//
// 注意：本 SQL 经 GORM Raw 执行，文本中**不得出现任何字面量问号**。
const analyticsCumulativeCompareSQL = `
WITH %s,
scoped AS (
  SELECT * FROM dedup
  WHERE COALESCE(d,'') >= $3 AND COALESCE(d,'') <= $4 %s
),
cur AS (
  SELECT %s AS period_key,
         COALESCE(sum(total_amount), 0) AS amt
  FROM scoped
  GROUP BY 1
),
prev AS (
  SELECT %s AS period_key,
         COALESCE(sum(total_amount), 0) AS amt
  FROM dedup
  WHERE COALESCE(d,'') >= $5 AND COALESCE(d,'') <= $6 %s
  GROUP BY 1
),
periods AS (
  %s
),
joined AS (
  SELECT p.idx, p.period_key,
         COALESCE(c.amt, 0) AS amt,
         COALESCE(pr.amt, 0) AS prev_amt
  FROM periods p
  LEFT JOIN cur c ON c.period_key = p.period_key
  LEFT JOIN prev pr ON pr.period_key = p.period_key
),
running AS (
  SELECT idx, period_key, amt, prev_amt,
         sum(amt) OVER (ORDER BY idx) AS cum_cur,
         sum(prev_amt) OVER (ORDER BY idx) AS cum_prev
  FROM joined
),
active AS (
  SELECT COALESCE(max(idx) FILTER (WHERE amt > 0), 0) AS last_active_idx FROM running
)
SELECT r.idx, r.period_key,
       r.amt, r.prev_amt,
       CASE WHEN r.idx <= a.last_active_idx THEN r.cum_cur ELSE NULL END AS cum_current,
       r.cum_prev AS cum_previous,
       CASE WHEN r.idx <= a.last_active_idx THEN r.cum_cur - r.cum_prev ELSE NULL END AS cum_delta,
       CASE WHEN r.idx <= a.last_active_idx AND r.cum_prev > 0
            THEN ROUND((r.cum_cur - r.cum_prev) / r.cum_prev * 100, 1)
            ELSE NULL END AS cum_yoy_pct
FROM running r CROSS JOIN active a
ORDER BY r.idx`

// analyticsCumulativeRow 是累计对比 SQL 的单行结果。
type analyticsCumulativeRow struct {
	Idx         int      `gorm:"column:idx"`
	PeriodKey   string   `gorm:"column:period_key"`
	Amt         float64  `gorm:"column:amt"`
	PrevAmt     float64  `gorm:"column:prev_amt"`
	CumCurrent  *float64 `gorm:"column:cum_current"`
	CumPrevious float64  `gorm:"column:cum_previous"`
	CumDelta    *float64 `gorm:"column:cum_delta"`
	CumYoyPct   *float64 `gorm:"column:cum_yoy_pct"`
}

// cumulativeLabels 该粒度下的 X 轴标签。按年粒度只保留查询年这一期（YTD 语义）。
func cumulativeLabels(granularity string, year int) []string {
	if granularity == "year" {
		return []string{fmt.Sprintf("%d", year)}
	}
	return periodLabelsFor(granularity, year)
}

// assembleCumulativeRows 把 SQL 行装配为前端契约（按 idx 1..N 对齐标签）。
func assembleCumulativeRows(
	w types.BlueprintWidget, granularity string, year int, rows []analyticsCumulativeRow,
) AnalyticsWidgetData {
	labels := cumulativeLabels(granularity, year)
	n := len(labels)
	data := AnalyticsWidgetData{ID: w.ID, Type: w.Type, Labels: labels}
	data.CumCurrent = make([]*float64, n)
	data.CumPrevious = make([]*float64, n)
	data.CumDelta = make([]*float64, n)
	data.CumYoyPct = make([]*float64, n)
	for _, r := range rows {
		if r.Idx < 1 || r.Idx > n {
			continue
		}
		i := r.Idx - 1
		if r.CumCurrent != nil {
			v := analyticsRound(*r.CumCurrent)
			data.CumCurrent[i] = &v
		}
		prev := analyticsRound(r.CumPrevious)
		data.CumPrevious[i] = &prev
		if r.CumDelta != nil {
			v := analyticsRound(*r.CumDelta)
			data.CumDelta[i] = &v
		}
		if r.CumYoyPct != nil {
			v := analyticsRound1(*r.CumYoyPct)
			data.CumYoyPct[i] = &v
		}
	}
	return data
}

// analyticsRound1 四舍五入到 1 位小数（累计同比 %）。
func analyticsRound1(v float64) float64 {
	if v >= 0 {
		return float64(int64(v*10+0.5)) / 10
	}
	return -float64(int64(-v*10+0.5)) / 10
}

// assembleCumulativeFromAmounts 用逐期本期金额/同期金额装配累计对比结果。
//
// 与 PostgreSQL SQL 同口径：逐期累加、last_active_idx 之后截断为 null；
// 累计同比在 cum_previous > 0 时保留 1 位小数，否则 null。
func assembleCumulativeFromAmounts(
	w types.BlueprintWidget, granularity string, year int, cur, prev []float64,
) AnalyticsWidgetData {
	labels := cumulativeLabels(granularity, year)
	n := len(labels)
	data := AnalyticsWidgetData{ID: w.ID, Type: w.Type, Labels: labels}
	data.CumCurrent = make([]*float64, n)
	data.CumPrevious = make([]*float64, n)
	data.CumDelta = make([]*float64, n)
	data.CumYoyPct = make([]*float64, n)
	lastActive := 0
	for i := 0; i < n; i++ {
		var a float64
		if i < len(cur) {
			a = cur[i]
		}
		if a > 0 {
			lastActive = i + 1
		}
	}
	var cumCur, cumPrev float64
	for i := 0; i < n; i++ {
		if i < len(cur) {
			cumCur += cur[i]
		}
		if i < len(prev) {
			cumPrev += prev[i]
		}
		pv := analyticsRound(cumPrev)
		data.CumPrevious[i] = &pv
		if i+1 <= lastActive {
			cv := analyticsRound(cumCur)
			dv := analyticsRound(cumCur - cumPrev)
			data.CumCurrent[i] = &cv
			data.CumDelta[i] = &dv
			if cumPrev > 0 {
				yoy := analyticsRound1((cumCur - cumPrev) / cumPrev * 100)
				data.CumYoyPct[i] = &yoy
			}
		}
	}
	return data
}

// buildCumulativeCompare 年度累计支出对比（100% 库内聚合；SQLite 测试走 Go 兜底）。
func (s *InvoiceAnalyticsService) buildCumulativeCompare(
	ctx context.Context, kbID string, tenantID uint64, scope AnalyticsScope, cardCats []string,
	req AnalyticsQueryRequest, w types.BlueprintWidget,
) (AnalyticsWidgetData, bool) {
	gran := normalizeGranularity(req.Granularity)
	if s.db == nil || s.db.Dialector == nil || s.db.Dialector.Name() != "postgres" {
		return s.buildCumulativeCompareFallback(ctx, kbID, tenantID, scope, cardCats, req, w)
	}
	from := fmt.Sprintf("%d-01-01", req.Year)
	to := fmt.Sprintf("%d-12-31", req.Year)
	prevFrom := fmt.Sprintf("%d-01-01", req.Year-1)
	prevTo := fmt.Sprintf("%d-12-31", req.Year-1)
	args := []any{kbID, tenantID, from, to, prevFrom, prevTo}
	scopeSQL, scopeArgs := scopeFilterForCard(scope, cardCats, req.ExcludeCategories, len(args))
	args = append(args, scopeArgs...)
	prevExpr := "(substring($3,1,4) || " + periodSuffixExprFor(gran) + ")"
	sqlText := fmt.Sprintf(analyticsCumulativeCompareSQL,
		analyticsBaseCTE(), scopeSQL, periodExprFor(gran), prevExpr, scopeSQL,
		cumulativePeriodsCTE(gran))
	var rows []analyticsCumulativeRow
	if err := s.db.WithContext(ctx).Raw(sqlText, args...).Scan(&rows).Error; err != nil {
		return AnalyticsWidgetData{}, false
	}
	if len(rows) == 0 {
		return AnalyticsWidgetData{}, false
	}
	return assembleCumulativeRows(w, gran, req.Year, rows), true
}

// cumulativePeriodIdx 把月份（1..12）映射到该粒度的 1 基期序号。
func cumulativePeriodIdx(month int, granularity string) int {
	if month < 1 || month > 12 {
		return 0
	}
	switch granularity {
	case "quarter":
		return (month-1)/3 + 1
	case "half_year":
		return (month-1)/6 + 1
	case "year":
		return 1
	default:
		return month
	}
}

// cumulativeScopeMatch 判断某个分类是否在当前视角范围内。
func cumulativeScopeMatch(scope AnalyticsScope, cardCats []string, exclude []string, cat string) bool {
	for _, ex := range exclude {
		if ex != "" && ex == cat {
			return false
		}
	}
	switch scope.Type {
	case "category":
		return scope.Category == "" || cat == scope.Category
	case "card":
		if len(cardCats) == 0 {
			return true
		}
		for _, c := range cardCats {
			if c == cat {
				return true
			}
		}
		return false
	default:
		return true
	}
}

// buildCumulativeCompareFallback 是累计对比的 SQLite 兼容兜底（仅非 PostgreSQL 方言）。
//
// 与生产 SQL 同口径：读取同租户同知识库发票元数据 → 按所属期归入本期/去年同期
// 的期序号 → 逐期累加、未来空期截断为 null。生产库始终走单条 PostgreSQL SQL。
func (s *InvoiceAnalyticsService) buildCumulativeCompareFallback(
	ctx context.Context, kbID string, tenantID uint64, scope AnalyticsScope, cardCats []string,
	req AnalyticsQueryRequest, w types.BlueprintWidget,
) (AnalyticsWidgetData, bool) {
	if s.db == nil {
		return AnalyticsWidgetData{}, false
	}
	gran := normalizeGranularity(req.Granularity)
	n := cumulativePeriodCount(gran)
	cur := make([]float64, n)
	prev := make([]float64, n)
	var rows []struct {
		KnowledgeBaseID string `gorm:"column:knowledge_base_id"`
		CustomMetadata  []byte `gorm:"column:custom_metadata"`
	}
	err := s.db.WithContext(ctx).Table("knowledges").
		Select("knowledge_base_id, custom_metadata").
		Where("deleted_at IS NULL AND tenant_id = ?", tenantID).
		Scan(&rows).Error
	if err != nil {
		return AnalyticsWidgetData{}, false
	}
	seen := map[string]bool{}
	for _, row := range rows {
		if row.KnowledgeBaseID != kbID || len(row.CustomMetadata) == 0 {
			continue
		}
		var meta map[string]any
		if err := json.Unmarshal(row.CustomMetadata, &meta); err != nil {
			continue
		}
		if strings.TrimSpace(energyString(meta, "kind")) != "invoice" {
			continue
		}
		fileCat := strings.TrimSpace(energyString(meta, "invoice_category"))
		if fileCat == "" {
			fileCat = strings.TrimSpace(energyString(meta, "fleet_cert_type"))
		}
		invs, _ := meta["invoices"].([]any)
		for _, iv := range invs {
			inv, ok := iv.(map[string]any)
			if !ok {
				continue
			}
			cat := fileCat
			if cat == "" {
				cat = strings.TrimSpace(energyString(inv, "category"))
			}
			if cat == "" {
				cat = strings.TrimSpace(energyString(inv, "invoice_type"))
			}
			if !cumulativeScopeMatch(scope, cardCats, req.ExcludeCategories, cat) {
				continue
			}
			no := strings.TrimSpace(energyString(inv, "invoice_no"))
			if no != "" {
				if seen[no] {
					continue
				}
				seen[no] = true
			}
			ym := strings.TrimSpace(energyString(inv, "accounting_period"))
			if !isCumulativeYearMonth(ym) {
				d := strings.TrimSpace(energyString(inv, "invoice_date"))
				if len(d) >= 7 {
					ym = d[:7]
				}
			}
			if !isCumulativeYearMonth(ym) {
				continue
			}
			y := 0
			m := 0
			for i := 0; i < 4; i++ {
				y = y*10 + int(ym[i]-'0')
			}
			m = int(ym[5]-'0')*10 + int(ym[6]-'0')
			idx := cumulativePeriodIdx(m, gran)
			if idx < 1 || idx > n {
				continue
			}
			amt, _ := energyNumber(inv, "total_amount")
			if y == req.Year {
				cur[idx-1] += amt
			} else if y == req.Year-1 {
				prev[idx-1] += amt
			}
		}
	}
	return assembleCumulativeFromAmounts(w, gran, req.Year, cur, prev), true
}

// isCumulativeYearMonth 判断 YYYY-MM（月份 01–12）。
func isCumulativeYearMonth(v string) bool {
	if len(v) != 7 || v[4] != '-' {
		return false
	}
	for i := 0; i < 4; i++ {
		if v[i] < '0' || v[i] > '9' {
			return false
		}
	}
	if v[5] < '0' || v[5] > '9' || v[6] < '0' || v[6] > '9' {
		return false
	}
	m := int(v[5]-'0')*10 + int(v[6]-'0')
	return m >= 1 && m <= 12
}

// analyticsMultiSeriesSQL 多对象分期走势。
//
// 参数：kbID, tenantID, from, to [+ 视角/排除条件...] + topN（**动态占位符**）
//
// 第 117-B 轮修复：LIMIT 的占位符原先写死 `$7`，但视角过滤会按分类个数追加
// `$5..$N`，于是 topN 的实际位置随视角变化 —— 卡片视角（1 个子分类）时 topN 是
// `$6`，SQL 却引用 `$7`，PostgreSQL 直接报
// `could not determine data type of parameter $6`，
// 多序列积木因此整天返回空（通行费看不到车牌走势）。现在由调用方算好位置再拼。
const analyticsMultiSeriesSQL = `
WITH %s,
scoped AS (
  SELECT * FROM dedup
  WHERE COALESCE(d,'') >= $3 AND COALESCE(d,'') <= $4 %s
),
top AS (
  SELECT COALESCE(NULLIF(%s,''),'未分类') AS v, sum(total_amount) AS amt
  FROM scoped GROUP BY 1 ORDER BY 2 DESC LIMIT %s
)
SELECT
  COALESCE(NULLIF(%s,''),'未分类') AS dim_value,
  %s AS period_key,
  sum(total_amount) AS amt
FROM scoped
WHERE COALESCE(NULLIF(%s,''),'未分类') IN (SELECT v FROM top)
GROUP BY 1, 2
ORDER BY 1, 2`

// buildMultiSeries 多序列走势（Top N 对象 × 分期）。
func (s *InvoiceAnalyticsService) buildMultiSeries(
	ctx context.Context, kbID string, tenantID uint64, scope AnalyticsScope, cardCats []string,
	req AnalyticsQueryRequest, w types.BlueprintWidget,
) (AnalyticsWidgetData, bool) {
	allowed := s.scopeFieldSet(ctx, scope)
	dim := strings.TrimSpace(w.Dimension)
	if dim == "" {
		dim = "plate_no"
	}
	expr, ok := validateDimension(dim, allowed)
	if !ok {
		return AnalyticsWidgetData{}, false
	}
	gran := req.Granularity
	from := fmt.Sprintf("%d-01-01", req.Year)
	to := fmt.Sprintf("%d-12-31", req.Year)
	topN := w.TopN
	/*
		车牌维度**忽略蓝图里的 top_n**（第 117-B11 轮 P0）。

		真机事故：通行费分期表已正确列出 8 个车牌（含 渝A75R1C / 川AE75938 /
		京AN8145），但上方「车牌通行费」折线图只有 5 个胶囊 —— 因为已落库的
		蓝图里写着 `"top_n": 5`，它走了下面「显式指定」的分支，把第 6 名以后
		全截掉了。

		车牌是有界维度（一个车队的车辆数有限，实测 8 个），全量返回不会撑爆
		图例；而少一个车牌就是「数据看起来缺失」，用户会怀疑统计错了。
		因此这里对 plate_no 强制走全量上限，前端只默认勾选前 5 条保持曲线清爽。
	*/
	isPlateDim := strings.TrimSpace(dim) == "plate_no"
	if isPlateDim {
		topN = 50
	} else if topN <= 0 {
		// 第 117-B4 轮：默认上限从 5 放宽到 30。
		//
		// 真库取证：通行费 2026 年共 8 个有效车牌，旧默认 5 条按金额降序取
		// 渝D95256 / 渝C87567 / 渝C81022 / 渝ADH6307 / (空) —— 正好把
		// 渝AAU0092、川AE75938、渝A75R1C 全部截掉，用户以为「车牌缺失」。
		topN = 30
	}
	// 上限：车牌 50，其它维度 30（避免分类/供应商这类高基数列拖慢查询）
	maxTopN := 30
	if isPlateDim {
		maxTopN = 50
	}
	if topN > maxTopN {
		topN = maxTopN
	}
	args := []any{kbID, tenantID, from, to}
	scopeSQL, scopeArgs := scopeFilterForCard(scope, cardCats, req.ExcludeCategories, len(args))
	args = append(args, scopeArgs...)
	args = append(args, topN) // 位置由视角过滤条件个数决定，不能写死
	limitPh := fmt.Sprintf("$%d", len(args))

	sqlText := fmt.Sprintf(analyticsMultiSeriesSQL,
		analyticsBaseCTE(), scopeSQL, expr, limitPh, expr, periodExprFor(gran), expr)
	var rows []struct {
		DimValue  string  `gorm:"column:dim_value"`
		PeriodKey string  `gorm:"column:period_key"`
		Amt       float64 `gorm:"column:amt"`
	}
	if err := s.db.WithContext(ctx).Raw(sqlText, args...).Scan(&rows).Error; err != nil {
		return AnalyticsWidgetData{}, false
	}
	if len(rows) == 0 {
		return AnalyticsWidgetData{}, false
	}
	labels := periodLabelsFor(gran, req.Year)
	labelIdx := make(map[string]int, len(labels))
	for i, lb := range labels {
		labelIdx[periodKeyForLabel(lb, req.Year, gran)] = i
	}
	// 按维度聚合到序列。
	seriesMap := map[string][]float64{}
	order := make([]string, 0, 8)
	for _, r := range rows {
		if _, ok := seriesMap[r.DimValue]; !ok {
			seriesMap[r.DimValue] = make([]float64, len(labels))
			order = append(order, r.DimValue)
		}
		if i, ok := labelIdx[r.PeriodKey]; ok {
			seriesMap[r.DimValue][i] = analyticsRound(r.Amt)
		}
	}
	series := make([]AnalyticsSeries, 0, len(order))
	for _, name := range order {
		series = append(series, AnalyticsSeries{Name: name, Values: seriesMap[name]})
	}
	return AnalyticsWidgetData{ID: w.ID, Type: w.Type, Labels: labels, Series: series}, true
}

// buildLinkedTable 联动对比表（period / category / dimension_matrix）。
func (s *InvoiceAnalyticsService) buildLinkedTable(
	ctx context.Context, kbID string, tenantID uint64, scope AnalyticsScope, cardCats []string,
	req AnalyticsQueryRequest, w types.BlueprintWidget,
) (AnalyticsWidgetData, bool) {
	mode := strings.TrimSpace(w.TableMode)
	if mode == "" {
		mode = "period"
	}
	switch mode {
	case "category":
		allowed := s.scopeFieldSet(ctx, scope)
		expr, ok := validateDimension("category", allowed)
		if !ok {
			return AnalyticsWidgetData{}, false
		}
		rows, total := s.loadDimRows(ctx, kbID, tenantID, scope, cardCats, req, expr)
		if len(rows) == 0 {
			return AnalyticsWidgetData{}, false
		}
		data := AnalyticsWidgetData{ID: w.ID, Type: w.Type}
		data.TableRows = make([]AnalyticsTableRow, 0, len(rows))
		var cntSum int
		for _, r := range rows {
			v := r.Amt
			if req.Basis == "amount" {
				v = r.AmtEx
			}
			data.TableRows = append(data.TableRows, AnalyticsTableRow{
				RowKey: "cat:" + r.DimValue, DimensionValue: r.DimValue,
				Label: r.DimValue, Current: analyticsRound(v), Count: r.Cnt,
			})
			cntSum += r.Cnt
		}
		data.TableTotal = &AnalyticsTableRow{
			RowKey: "cat:__total__", Label: "合计",
			Current: analyticsRound(total), Count: cntSum,
		}
		// 第 117-B4 轮：分类模式补「占比」与动态期间列。
		attachSharePct(&data)
		data.PeriodColumns = periodColumnsFor(req.Granularity, req.Year)
		// 期间列的**值**必须一起填：只给列名不给 Cells，前端会渲染出一整片 `--`
		// （第 117-B4 轮真机复现）。一条 SQL 拿「分类 × 期间」，再按分类归并。
		s.fillCategoryPeriodCells(ctx, kbID, tenantID, scope, cardCats, req, &data)
		return data, true
	default:
		// period 模式：与主图 1:1 对齐。
		pc, ok := s.buildPeriodCompare(ctx, kbID, tenantID, scope, cardCats, req, types.BlueprintWidget{
			ID: w.ID, Type: types.WidgetTypePeriodCompare, Granularity: w.Granularity,
		})
		if !ok {
			return AnalyticsWidgetData{}, false
		}
		gran := req.Granularity
		if g := strings.TrimSpace(w.Granularity); g != "" {
			gran = normalizeGranularity(g)
		}
		data := AnalyticsWidgetData{ID: w.ID, Type: w.Type}
		data.TableRows = make([]AnalyticsTableRow, 0, len(pc.Labels))
		var sumCur, sumPrev float64
		var sumCnt int
		for i, lb := range pc.Labels {
			cur := pc.Current[i]
			prev := pc.Previous[i]
			// 第 117-B10 轮：每行票据张数取 pc.Counts（报告「票据数」列的数据源）。
			cnt := 0
			if i < len(pc.Counts) {
				cnt = pc.Counts[i]
			}
			row := AnalyticsTableRow{
				RowKey:    "p:" + periodKeyForLabel(lb, req.Year, gran),
				PeriodKey: periodKeyForLabel(lb, req.Year, gran),
				Label:     lb, Current: cur, Previous: prev,
				Diff:  analyticsRound(cur - prev),
				Count: cnt,
			}
			if i < len(pc.YoYPcts) {
				row.YoYPct = pc.YoYPcts[i]
			}
			if i < len(pc.MoMPcts) {
				row.MoMPct = pc.MoMPcts[i]
			}
			data.TableRows = append(data.TableRows, row)
			sumCur += cur
			sumPrev += prev
			sumCnt += cnt
		}
		total := &AnalyticsTableRow{
			RowKey: "p:__total__", Label: "合计",
			Current: analyticsRound(sumCur), Previous: analyticsRound(sumPrev),
			Diff: analyticsRound(sumCur - sumPrev), Count: sumCnt,
		}
		if sumPrev > 0 {
			total.YoYPct = growthPercent(sumCur, sumPrev)
		}
		data.TableTotal = total
		// 第 117-B4 轮：分期模式补「占比」与动态拆分列（卡片 / 子分类 / 车牌）。
		attachSharePct(&data)
		if spec := s.resolveBreakdownSpec(ctx, kbID, tenantID, scope, req); len(spec.keys) > 0 {
			s.fillBreakdownCells(ctx, kbID, tenantID, scope, cardCats, req, spec, &data)
		}
		return data, true
	}
}

// buildLinkedTableFromCache 用已算好的 period_compare 结果构造分期对比表。
//
// 复用而不是重算：两者数据完全同源（同一份分期聚合），重算等于把最贵的
// SQL 跑两遍。缓存里没有同粒度结果时才回退到独立查询。
func (s *InvoiceAnalyticsService) buildLinkedTableFromCache(
	ctx context.Context, req AnalyticsQueryRequest, w types.BlueprintWidget,
	cache map[string]AnalyticsWidgetData,
) (AnalyticsWidgetData, bool) {
	var pc AnalyticsWidgetData
	found := false
	for _, v := range cache {
		pc = v
		found = true
		break
	}
	if !found {
		return AnalyticsWidgetData{}, false
	}
	gran := req.Granularity
	if g := strings.TrimSpace(w.Granularity); g != "" {
		gran = normalizeGranularity(g)
	}
	data := AnalyticsWidgetData{ID: w.ID, Type: w.Type}
	data.TableRows = make([]AnalyticsTableRow, 0, len(pc.Labels))
	var sumCur, sumPrev float64
	var sumCnt int
	for i, lb := range pc.Labels {
		cur := float64(0)
		prev := float64(0)
		if i < len(pc.Current) {
			cur = pc.Current[i]
		}
		if i < len(pc.Previous) {
			prev = pc.Previous[i]
		}
		// 第 117-B10 轮：缓存路径同样要带张数（否则走缓存时「票据数」还是 0）。
		cnt := 0
		if i < len(pc.Counts) {
			cnt = pc.Counts[i]
		}
		row := AnalyticsTableRow{
			RowKey:    "p:" + periodKeyForLabel(lb, req.Year, gran),
			PeriodKey: periodKeyForLabel(lb, req.Year, gran),
			Label:     lb, Current: cur, Previous: prev,
			Diff:  analyticsRound(cur - prev),
			Count: cnt,
		}
		if i < len(pc.YoYPcts) {
			row.YoYPct = pc.YoYPcts[i]
		}
		if i < len(pc.MoMPcts) {
			row.MoMPct = pc.MoMPcts[i]
		}
		data.TableRows = append(data.TableRows, row)
		sumCur += cur
		sumPrev += prev
		sumCnt += cnt
	}
	total := &AnalyticsTableRow{
		RowKey: "p:__total__", Label: "合计",
		Current: analyticsRound(sumCur), Previous: analyticsRound(sumPrev),
		Diff: analyticsRound(sumCur - sumPrev), Count: sumCnt,
	}
	if sumPrev > 0 {
		total.YoYPct = growthPercent(sumCur, sumPrev)
	}
	data.TableTotal = total
	return data, true
}

// scopeFieldSet 返回该视角的字段白名单集合。
func (s *InvoiceAnalyticsService) scopeFieldSet(ctx context.Context, scope AnalyticsScope) map[string]struct{} {
	names := s.scopeFieldNames(ctx, scope)
	out := make(map[string]struct{}, len(names)+4)
	for _, n := range names {
		out[n] = struct{}{}
	}
	for _, n := range []string{"category", "seller_name", "plate_no", "tax_rate"} {
		out[n] = struct{}{}
	}
	return out
}

// sortRankItemsStable 稳定排序（保留原顺序时使用）。
func sortRankItemsStable(items []AnalyticsRankItem) {
	sort.SliceStable(items, func(i, j int) bool { return items[i].Amount > items[j].Amount })
}

// ---------------------------------------------------------------------------
// 联动表：占比与动态拆分列（第 117-B4 轮）
// ---------------------------------------------------------------------------

// attachSharePct 给每行算「占当前视角总计」的百分比，并补合计行占比。
//
// 分母取**合计行的本期金额**（它就是当前视角 + 当前口径 + 当前剔除条件下的总计），
// 因此各行占比之和必然等于 100%（末位四舍五入误差除外）。
func attachSharePct(data *AnalyticsWidgetData) {
	if data == nil || len(data.TableRows) == 0 {
		return
	}
	var total float64
	if data.TableTotal != nil {
		total = data.TableTotal.Current
	}
	if total <= 0 {
		for _, r := range data.TableRows {
			total += r.Current
		}
	}
	if total <= 0 {
		return
	}
	for i := range data.TableRows {
		data.TableRows[i].SharePct = analyticsRound(data.TableRows[i].Current / total * 100)
	}
	if data.TableTotal != nil {
		data.TableTotal.SharePct = 100
	}
}

// breakdownSpec 描述「按什么拆列」。
type breakdownSpec struct {
	kind string   // card | category | plate
	keys []string // 列 key（有序）
}

// resolveBreakdownSpec 决定当前视角该按什么拆列。
//
// 规则（与业务层级一一对应）：
//
//	· module:all       → 按一级卡片拆（能耗 / 通行费 / 其它 …）
//	· card:{id} 多子类 → 按该卡下的子分类拆（电费 / 水费 / 气费 / 油费）
//	· cat:通行费发票   → 按车牌拆（当前年度全部有效车牌）
//	· 其它单子分类     → 不拆（列已够满，再拆只剩重复信息）
func (s *InvoiceAnalyticsService) resolveBreakdownSpec(
	ctx context.Context, kbID string, tenantID uint64, scope AnalyticsScope,
	req AnalyticsQueryRequest,
) breakdownSpec {
	switch scope.Type {
	case "module":
		cards := s.invoiceAnalyticsCards(ctx)
		// 只保留**该年度真有金额**的卡片作为拆分列（第 117-B4 轮）。
		//
		// 原因：「历史记录」这类业务操作卡在分析库里 invoice_count 恒为 0，
		// 视角胶囊已经按 `NON_ANALYTIC_KEYS` 把它排除，但拆分列原先照字典全量输出，
		// 于是真机上出现一整列 `--`（2026 年 12 行全是空）。一列全空既无信息，
		// 又会让读者以为「历史记录的钱算丢了」。两处规则现在统一：零金额不出现。
		amounts := s.cardAmountsForYear(ctx, kbID, tenantID, scope, req)
		keys := make([]string, 0, len(cards))
		for _, c := range cards {
			key := strings.TrimSpace(c.Key)
			if key == "" {
				continue
			}
			// 注意：**map 里没有这个 key 也等于 0**（SQL 只返回出现过的卡片）。
			// 写成 `if v, ok := m[key]; ok && v <= 0` 会漏掉「一次都没出现」的卡片 ——
			// 「历史记录」正是这种情况，真机上仍留一整列 `--`。
			if amounts != nil && amounts[key] <= 0 {
				continue
			}
			keys = append(keys, key)
		}
		if len(keys) >= 2 {
			return breakdownSpec{kind: "card", keys: keys}
		}
	case "card":
		for _, c := range s.invoiceAnalyticsCards(ctx) {
			if c.Key != scope.CardID {
				continue
			}
			// 子分类同样剔除零金额项（与 module 分支规则统一）：
			// 能耗卡下「水费 / 气费」在 2026 年没有发票，留一列全 `--` 只会制造噪音。
			catAmt := s.categoryAmountsForYear(ctx, kbID, tenantID, scope, req)
			keys := make([]string, 0, len(c.Tabs))
			for _, t := range c.Tabs {
				n := strings.TrimSpace(t)
				if n == "" {
					continue
				}
				// 同 module 分支：map 里没有 = 金额 0（该年无票），一并剔除。
				if catAmt != nil && catAmt[n] <= 0 {
					continue
				}
				keys = append(keys, n)
			}
			if len(keys) >= 2 {
				return breakdownSpec{kind: "category", keys: keys}
			}
			return breakdownSpec{}
		}
	case "category":
		// 通行费按车牌拆列（车牌是它唯一有意义的第二维度）。
		if strings.Contains(scope.Category, "通行费") {
			plates := s.loadPlateKeys(ctx, kbID, tenantID, scope, req)
			if len(plates) >= 2 {
				return breakdownSpec{kind: "plate", keys: plates}
			}
		}
	}
	return breakdownSpec{}
}

// loadPlateKeys 取当前视角该年度全部有效车牌（按金额降序，上限 30）。
func (s *InvoiceAnalyticsService) loadPlateKeys(
	ctx context.Context, kbID string, tenantID uint64, scope AnalyticsScope, req AnalyticsQueryRequest,
) []string {
	if s.db == nil || s.db.Dialector == nil || s.db.Dialector.Name() != "postgres" {
		return nil
	}
	from := fmt.Sprintf("%d-01-01", req.Year)
	to := fmt.Sprintf("%d-12-31", req.Year)
	args := []any{kbID, tenantID, from, to}
	scopeSQL, scopeArgs := scopeFilterForCard(scope, s.scopeCardCategories(ctx, scope), req.ExcludeCategories, len(args))
	args = append(args, scopeArgs...)
	sqlText := fmt.Sprintf(`
WITH %s,
scoped AS (SELECT * FROM dedup WHERE COALESCE(d,'') >= $3 AND COALESCE(d,'') <= $4 %s)
SELECT plate, sum(total_amount) AS amt
FROM scoped WHERE COALESCE(plate,'') <> ''
GROUP BY 1 ORDER BY 2 DESC LIMIT 30`, analyticsBaseCTE(), scopeSQL)
	var rows []struct {
		Plate string  `gorm:"column:plate"`
		Amt   float64 `gorm:"column:amt"`
	}
	if err := s.db.WithContext(ctx).Raw(sqlText, args...).Scan(&rows).Error; err != nil {
		return nil
	}
	out := make([]string, 0, len(rows))
	for _, r := range rows {
		if p := strings.TrimSpace(r.Plate); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// fillBreakdownCells 按 spec 填充每行的拆分格。
//
// 一条 SQL 拿到「期间 × 拆分键」的金额与张数，再按期间归并到行上。
// 用一条聚合而不是 N 条（N 可能到 30 个车牌）。
func (s *InvoiceAnalyticsService) fillBreakdownCells(
	ctx context.Context, kbID string, tenantID uint64, scope AnalyticsScope, cardCats []string,
	req AnalyticsQueryRequest, spec breakdownSpec, data *AnalyticsWidgetData,
) {
	if s.db == nil || data == nil || len(spec.keys) == 0 || len(data.TableRows) == 0 {
		return
	}
	if s.db.Dialector == nil || s.db.Dialector.Name() != "postgres" {
		return
	}
	// 拆分键对应的 SQL 表达式。
	var expr string
	switch spec.kind {
	case "card":
		// 一级卡片：用分类字典反查「分类 → 卡片」，在 SQL 里用 CASE 归并。
		expr = s.cardCaseExpr(ctx)
	case "category":
		expr = "COALESCE(NULLIF(cat,''),'未分类')"
	case "plate":
		expr = "COALESCE(NULLIF(plate,''),'未分类')"
	default:
		return
	}
	if expr == "" {
		return
	}
	gran := req.Granularity
	from := fmt.Sprintf("%d-01-01", req.Year)
	to := fmt.Sprintf("%d-12-31", req.Year)
	args := []any{kbID, tenantID, from, to}
	scopeSQL, scopeArgs := scopeFilterForCard(scope, cardCats, req.ExcludeCategories, len(args))
	args = append(args, scopeArgs...)
	sqlText := fmt.Sprintf(`
WITH %s,
scoped AS (SELECT * FROM dedup WHERE COALESCE(d,'') >= $3 AND COALESCE(d,'') <= $4 %s)
SELECT %s AS bkey, %s AS period_key, sum(total_amount) AS amt, count(*) AS cnt
FROM scoped GROUP BY 1, 2`, analyticsBaseCTE(), scopeSQL, expr, periodExprFor(gran))
	var rows []struct {
		BKey      string  `gorm:"column:bkey"`
		PeriodKey string  `gorm:"column:period_key"`
		Amt       float64 `gorm:"column:amt"`
		Cnt       int     `gorm:"column:cnt"`
	}
	if err := s.db.WithContext(ctx).Raw(sqlText, args...).Scan(&rows).Error; err != nil {
		return
	}

	// 期间 → (键 → 格) 的索引。
	type cellAgg struct {
		amt float64
		cnt int
	}
	idx := map[string]map[string]*cellAgg{}
	for _, r := range rows {
		m, ok := idx[r.PeriodKey]
		if !ok {
			m = map[string]*cellAgg{}
			idx[r.PeriodKey] = m
		}
		c, ok := m[r.BKey]
		if !ok {
			c = &cellAgg{}
			m[r.BKey] = c
		}
		c.amt += r.Amt
		c.cnt += r.Cnt
	}

	// 列声明。
	data.BreakdownColumns = make([]AnalyticsTableColumn, 0, len(spec.keys))
	for _, k := range spec.keys {
		data.BreakdownColumns = append(data.BreakdownColumns, AnalyticsTableColumn{
			Key: k, Label: s.breakdownLabel(ctx, spec.kind, k), Kind: spec.kind,
		})
	}

	// 逐行填充（缺的键补 0，保证每行 cells 长度一致）。
	for i := range data.TableRows {
		row := &data.TableRows[i]
		pk := row.PeriodKey
		m := idx[pk]
		cells := make([]AnalyticsTableCell, 0, len(spec.keys))
		var rowSum float64
		for _, k := range spec.keys {
			var amt float64
			var cnt int
			if c, ok := m[k]; ok {
				amt, cnt = c.amt, c.cnt
			}
			rowSum += amt
			cells = append(cells, AnalyticsTableCell{Value: analyticsRound(amt), Count: cnt})
		}
		// 行内占比：分母优先用该行本期金额（与「本期」列一致），
		// 为 0 时退到拆分格之和。
		denom := row.Current
		if denom <= 0 {
			denom = rowSum
		}
		if denom > 0 {
			for j := range cells {
				cells[j].SharePct = analyticsRound(cells[j].Value / denom * 100)
			}
		}
		row.Cells = cells
	}
}

// fillCategoryPeriodCells 给分类模式的联动表填「每行 × 每个期间」的金额。
//
// 为什么要这一步：分类模式的行是「分类」，读者最想看的是「这个分类每个月花了多少」
// —— 只看一行合计等于把 12 个月的信息全丢了。PeriodColumns 只声明了列名，
// 值必须由这里填进 Cells（与前端 `cells[i]` 同序）。
//
// 一条 SQL 取「分类 × 期间」聚合，再按分类归并；不是每个分类一条（分类可能到 10+ 个）。
// 期间口径与主图完全一致（同一份 periodExprFor），否则表格里的月份与图上柱子对不上。
func (s *InvoiceAnalyticsService) fillCategoryPeriodCells(
	ctx context.Context, kbID string, tenantID uint64, scope AnalyticsScope, cardCats []string,
	req AnalyticsQueryRequest, data *AnalyticsWidgetData,
) {
	if s.db == nil || data == nil || len(data.TableRows) == 0 || len(data.PeriodColumns) == 0 {
		return
	}
	if s.db.Dialector == nil || s.db.Dialector.Name() != "postgres" {
		return
	}
	gran := req.Granularity
	from := fmt.Sprintf("%d-01-01", req.Year)
	to := fmt.Sprintf("%d-12-31", req.Year)
	args := []any{kbID, tenantID, from, to}
	scopeSQL, scopeArgs := scopeFilterForCard(scope, cardCats, req.ExcludeCategories, len(args))
	args = append(args, scopeArgs...)
	// 口径跟随请求：不含税口径必须取 amount，否则表格与指标条口径不一致。
	amtExpr := "sum(total_amount)"
	if req.Basis == "amount" {
		amtExpr = "sum(amount)"
	}
	sqlText := fmt.Sprintf(`
WITH %s,
scoped AS (SELECT * FROM dedup WHERE COALESCE(d,'') >= $3 AND COALESCE(d,'') <= $4 %s)
SELECT COALESCE(NULLIF(cat,''),'未分类') AS cat_name, %s AS period_key,
       %s AS amt, count(*) AS cnt
FROM scoped GROUP BY 1, 2`, analyticsBaseCTE(), scopeSQL, periodExprFor(gran), amtExpr)
	var rows []struct {
		CatName   string  `gorm:"column:cat_name"`
		PeriodKey string  `gorm:"column:period_key"`
		Amt       float64 `gorm:"column:amt"`
		Cnt       int     `gorm:"column:cnt"`
	}
	if err := s.db.WithContext(ctx).Raw(sqlText, args...).Scan(&rows).Error; err != nil {
		return
	}
	if len(rows) == 0 {
		return
	}

	// 期间键 → 下标（列名与期间键一一对应，保证 cells 顺序与 PeriodColumns 一致）。
	pKeys := make([]string, 0, len(data.PeriodColumns))
	for _, label := range data.PeriodColumns {
		pKeys = append(pKeys, periodKeyForLabel(label, req.Year, gran))
	}
	pIdx := make(map[string]int, len(pKeys))
	for i, k := range pKeys {
		pIdx[k] = i
	}

	// 分类 → 期间金额。
	type agg struct {
		amt float64
		cnt int
	}
	idx := map[string]map[string]*agg{}
	for _, r := range rows {
		m, ok := idx[r.CatName]
		if !ok {
			m = map[string]*agg{}
			idx[r.CatName] = m
		}
		c, ok := m[r.PeriodKey]
		if !ok {
			c = &agg{}
			m[r.PeriodKey] = c
		}
		c.amt += r.Amt
		c.cnt += r.Cnt
	}

	for i := range data.TableRows {
		row := &data.TableRows[i]
		m := idx[row.Label]
		cells := make([]AnalyticsTableCell, len(pKeys))
		var rowSum float64
		for pi, pk := range pKeys {
			var amt float64
			var cnt int
			if c, ok := m[pk]; ok {
				amt, cnt = c.amt, c.cnt
			}
			rowSum += amt
			cells[pi] = AnalyticsTableCell{Value: analyticsRound(amt), Count: cnt}
		}
		// 行内占比：分母用该分类全年金额（与「本期」列同源），为 0 时退到格之和。
		denom := row.Current
		if denom <= 0 {
			denom = rowSum
		}
		if denom > 0 {
			for j := range cells {
				cells[j].SharePct = analyticsRound(cells[j].Value / denom * 100)
			}
		}
		row.Cells = cells
	}
}

// cardAmountsForYear 取「一级卡片 → 该年度金额」映射（第 117-B4 轮）。
//
// 用途：拆分列只输出真有金额的卡片，避免整列 `--`。
// 复用卡片 CASE 表达式（分类 → 卡片）在 SQL 侧归并，一条聚合拿全量，
// 不为每张卡片各查一次（卡片数少，但跨洋往返次数才是延迟主因）。
//
// 查询失败时返回 nil，调用方据此**不做过滤**（退化为旧行为）——
// 宁可多一列空列，也不能因为这条辅助 SQL 失败就把拆分列整个吞掉。
func (s *InvoiceAnalyticsService) cardAmountsForYear(
	ctx context.Context, kbID string, tenantID uint64, scope AnalyticsScope,
	req AnalyticsQueryRequest,
) map[string]float64 {
	if s.db == nil || s.db.Dialector == nil || s.db.Dialector.Name() != "postgres" {
		return nil
	}
	expr := s.cardCaseExpr(ctx)
	if expr == "" {
		return nil
	}
	from := fmt.Sprintf("%d-01-01", req.Year)
	to := fmt.Sprintf("%d-12-31", req.Year)
	args := []any{kbID, tenantID, from, to}
	scopeSQL, scopeArgs := scopeFilterForCard(scope, s.scopeCardCategories(ctx, scope), req.ExcludeCategories, len(args))
	args = append(args, scopeArgs...)
	amtExpr := "sum(total_amount)"
	if req.Basis == "amount" {
		amtExpr = "sum(amount)"
	}
	sqlText := fmt.Sprintf(`
WITH %s,
scoped AS (SELECT * FROM dedup WHERE COALESCE(d,'') >= $3 AND COALESCE(d,'') <= $4 %s)
SELECT %s AS card_key, %s AS amt FROM scoped GROUP BY 1`,
		analyticsBaseCTE(), scopeSQL, expr, amtExpr)
	var rows []struct {
		CardKey string  `gorm:"column:card_key"`
		Amt     float64 `gorm:"column:amt"`
	}
	if err := s.db.WithContext(ctx).Raw(sqlText, args...).Scan(&rows).Error; err != nil {
		return nil
	}
	out := make(map[string]float64, len(rows))
	for _, r := range rows {
		key := strings.TrimSpace(r.CardKey)
		if key == "" {
			continue
		}
		out[key] += r.Amt
	}
	return out
}

// categoryAmountsForYear 取「分类 → 该年度金额」映射（第 117-B4 轮）。
//
// 与 `cardAmountsForYear` 同用途：让拆分列只出现真有金额的子分类。
// 失败返回 nil（调用方不过滤，退化为旧行为）。
func (s *InvoiceAnalyticsService) categoryAmountsForYear(
	ctx context.Context, kbID string, tenantID uint64, scope AnalyticsScope,
	req AnalyticsQueryRequest,
) map[string]float64 {
	if s.db == nil || s.db.Dialector == nil || s.db.Dialector.Name() != "postgres" {
		return nil
	}
	from := fmt.Sprintf("%d-01-01", req.Year)
	to := fmt.Sprintf("%d-12-31", req.Year)
	args := []any{kbID, tenantID, from, to}
	scopeSQL, scopeArgs := scopeFilterForCard(scope, s.scopeCardCategories(ctx, scope), req.ExcludeCategories, len(args))
	args = append(args, scopeArgs...)
	amtExpr := "sum(total_amount)"
	if req.Basis == "amount" {
		amtExpr = "sum(amount)"
	}
	sqlText := fmt.Sprintf(`
WITH %s,
scoped AS (SELECT * FROM dedup WHERE COALESCE(d,'') >= $3 AND COALESCE(d,'') <= $4 %s)
SELECT COALESCE(NULLIF(cat,''),'未分类') AS cat_name, %s AS amt FROM scoped GROUP BY 1`,
		analyticsBaseCTE(), scopeSQL, amtExpr)
	var rows []struct {
		CatName string  `gorm:"column:cat_name"`
		Amt     float64 `gorm:"column:amt"`
	}
	if err := s.db.WithContext(ctx).Raw(sqlText, args...).Scan(&rows).Error; err != nil {
		return nil
	}
	out := make(map[string]float64, len(rows))
	for _, r := range rows {
		name := strings.TrimSpace(r.CatName)
		if name == "" {
			continue
		}
		out[name] += r.Amt
	}
	return out
}

// cardCaseExpr 生成「分类 → 一级卡片」的 CASE 表达式。
//
// 为什么用 CASE 而不是 JOIN 字典表：卡片归属来自 `fleet_cert_groups` +
// `fleet_categories`（已在内存里），拼进 SQL 比多一次 JOIN 更简单，
// 且分类名是受控字典值（不是用户输入），无注入风险。
//
// 兜底分支（第 117-B4 轮修复）：不在任何卡片字典里的分类（历史脏数据、
// 「未归类」下的「其它发票」等）**归到「其它票据」卡片**，而不是空串。
//
// 为什么必须兜底：空串会让这些金额在拆分列里整体消失，于是
// 「各格之和 < 本期金额」，读者会怀疑表格算错了（实测 2026 年 1 月差 20,520 元）。
// 归到「其它票据」后，每行各格之和严格等于本期金额 —— 这是可核对的硬约束。
func (s *InvoiceAnalyticsService) cardCaseExpr(ctx context.Context) string {
	cards := s.invoiceAnalyticsCards(ctx)
	// 兜底卡片：优先用「其它票据」这张真实卡片，没有就用第一个卡片。
	fallbackKey := ""
	for _, c := range cards {
		if strings.Contains(c.Label, "其它") || strings.Contains(c.Label, "其他") {
			fallbackKey = c.Key
			break
		}
	}
	if fallbackKey == "" && len(cards) > 0 {
		fallbackKey = cards[0].Key
	}
	var b strings.Builder
	b.WriteString("CASE")
	for _, c := range cards {
		if strings.TrimSpace(c.Key) == "" {
			continue
		}
		for _, t := range c.Tabs {
			name := strings.TrimSpace(t)
			if name == "" {
				continue
			}
			// 单引号转义（分类名理论上是受控值，但防御性处理）。
			b.WriteString(fmt.Sprintf(" WHEN cat = '%s' THEN '%s'", sqlQuote(name), sqlQuote(c.Key)))
		}
	}
	if fallbackKey != "" {
		b.WriteString(fmt.Sprintf(" ELSE '%s' END", sqlQuote(fallbackKey)))
	} else {
		b.WriteString(" ELSE '' END")
	}
	return b.String()
}

// breakdownLabel 把列 key 转成显示名。
func (s *InvoiceAnalyticsService) breakdownLabel(ctx context.Context, kind, key string) string {
	switch kind {
	case "card":
		for _, c := range s.invoiceAnalyticsCards(ctx) {
			if c.Key == key {
				return c.Label
			}
		}
		return key
	default:
		return key
	}
}

// sqlQuote 单引号转义（SQL 标准写法）。
func sqlQuote(s string) string {
	return strings.ReplaceAll(s, "'", "''")
}

// periodColumnsFor 生成分类模式的期间列（按月 1~12 / 按季 Q1~Q4 / 半年 H1~H2 / 按年）。
func periodColumnsFor(gran string, year int) []string {
	switch normalizeGranularity(gran) {
	case "quarter":
		return []string{"Q1", "Q2", "Q3", "Q4"}
	case "half_year":
		return []string{"H1", "H2"}
	case "year":
		return []string{fmt.Sprintf("%d", year)}
	default:
		out := make([]string, 0, 12)
		for m := 1; m <= 12; m++ {
			out = append(out, fmt.Sprintf("%d月", m))
		}
		return out
	}
}
