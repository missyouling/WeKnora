// 智能分析引擎：各 widget 的聚合实现（第 117-A 轮）。
//
// 每个 widget 一条库内聚合 SQL，只回传几十行。
// 所有维度名都经 `validateDimension` 的白名单校验（正则 + 分类字典双闸）。
package service

import (
	"context"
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
	case types.WidgetTypeDualAxis:
		return s.buildDualAxis(ctx, kbID, tenantID, scope, cardCats, req, w)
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

// analyticsDualAxisSQL 量价双轴聚合。
//
// 参数：kbID, tenantID, from, to [+ 视角/排除条件]
// 输出：每期一行（period_key, amt, qty, price）
const analyticsDualAxisSQL = `
WITH %s,
scoped AS (
  SELECT * FROM dedup
  WHERE COALESCE(d,'') >= $3 AND COALESCE(d,'') <= $4 %s
),
expanded AS (
  SELECT
    %s AS period_key,
    s.total_amount,
    COALESCE((it->>'qty')::numeric, 0)   AS qty,
    COALESCE((it->>'amount')::numeric, 0) AS line_amount
  FROM scoped s
  LEFT JOIN LATERAL jsonb_array_elements(COALESCE(s.items,'[]'::jsonb)) it ON TRUE
)
SELECT
  period_key,
  COALESCE(sum(DISTINCT total_amount), 0) AS amt,
  COALESCE(sum(qty), 0) AS qty,
  CASE WHEN sum(qty) > 0 THEN COALESCE(sum(line_amount), 0) / sum(qty) ELSE 0 END AS price
FROM expanded
GROUP BY 1
ORDER BY 1`

// buildDualAxis 双轴（金额 + 数量/均价）。
func (s *InvoiceAnalyticsService) buildDualAxis(
	ctx context.Context, kbID string, tenantID uint64, scope AnalyticsScope, cardCats []string,
	req AnalyticsQueryRequest, w types.BlueprintWidget,
) (AnalyticsWidgetData, bool) {
	gran := req.Granularity
	from := fmt.Sprintf("%d-01-01", req.Year)
	to := fmt.Sprintf("%d-12-31", req.Year)
	args := []any{kbID, tenantID, from, to}
	scopeSQL, scopeArgs := scopeFilterForCard(scope, cardCats, req.ExcludeCategories, len(args))
	args = append(args, scopeArgs...)
	sqlText := fmt.Sprintf(analyticsDualAxisSQL, analyticsBaseCTE(), scopeSQL, periodExprFor(gran))

	var rows []struct {
		PeriodKey string  `gorm:"column:period_key"`
		Amt       float64 `gorm:"column:amt"`
		Qty       float64 `gorm:"column:qty"`
		Price     float64 `gorm:"column:price"`
	}
	if err := s.db.WithContext(ctx).Raw(sqlText, args...).Scan(&rows).Error; err != nil {
		return AnalyticsWidgetData{}, false
	}
	if len(rows) == 0 {
		return AnalyticsWidgetData{}, false
	}
	byKey := make(map[string]int, len(rows))
	for i, r := range rows {
		byKey[r.PeriodKey] = i
	}
	labels := periodLabelsFor(gran, req.Year)
	data := AnalyticsWidgetData{ID: w.ID, Type: w.Type, Labels: labels}
	data.Current = make([]float64, len(labels))
	data.Quantity = make([]float64, len(labels))
	data.AvgUnitPrice = make([]float64, len(labels))
	for i, lb := range labels {
		key := periodKeyForLabel(lb, req.Year, gran)
		if idx, ok := byKey[key]; ok {
			data.Current[i] = analyticsRound(rows[idx].Amt)
			data.Quantity[i] = analyticsRound(rows[idx].Qty)
			data.AvgUnitPrice[i] = analyticsRound(rows[idx].Price)
		}
	}
	return data, true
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
	if topN <= 0 {
		topN = 5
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
		for i, lb := range pc.Labels {
			cur := pc.Current[i]
			prev := pc.Previous[i]
			row := AnalyticsTableRow{
				RowKey:    "p:" + periodKeyForLabel(lb, req.Year, gran),
				PeriodKey: periodKeyForLabel(lb, req.Year, gran),
				Label:     lb, Current: cur, Previous: prev,
				Diff: analyticsRound(cur - prev),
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
		}
		total := &AnalyticsTableRow{
			RowKey: "p:__total__", Label: "合计",
			Current: analyticsRound(sumCur), Previous: analyticsRound(sumPrev),
			Diff: analyticsRound(sumCur - sumPrev),
		}
		if sumPrev > 0 {
			total.YoYPct = growthPercent(sumCur, sumPrev)
		}
		data.TableTotal = total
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
	for i, lb := range pc.Labels {
		cur := float64(0)
		prev := float64(0)
		if i < len(pc.Current) {
			cur = pc.Current[i]
		}
		if i < len(pc.Previous) {
			prev = pc.Previous[i]
		}
		row := AnalyticsTableRow{
			RowKey:    "p:" + periodKeyForLabel(lb, req.Year, gran),
			PeriodKey: periodKeyForLabel(lb, req.Year, gran),
			Label:     lb, Current: cur, Previous: prev,
			Diff: analyticsRound(cur - prev),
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
	}
	total := &AnalyticsTableRow{
		RowKey: "p:__total__", Label: "合计",
		Current: analyticsRound(sumCur), Previous: analyticsRound(sumPrev),
		Diff: analyticsRound(sumCur - sumPrev),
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
