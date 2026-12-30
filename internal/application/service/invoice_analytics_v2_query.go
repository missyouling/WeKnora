// 智能分析引擎：动态聚合查询实现（第 117-A 轮）。
//
// 本文件是 `POST /analytics/query` 的核心：按蓝图里的每个 widget 跑一条
// 库内聚合 SQL，装配成紧凑响应（< 5KB）。
//
// ============================ 为什么每个 widget 一条 SQL ============================
//
// 曾考虑「一条大 SQL 出全部结果」，但 8 类聚合的 GROUP BY 粒度互不相同
// （分期 / 维度 / 双轴 / 构成），合并会产生笛卡尔膨胀 —— 实测比分开查更慢，
// 且 SQL 复杂度爆炸后极易写错口径。分开查的代价是多次往返（每次 ~81ms），
// 但每次只回传几十行（< 2KB），总耗时仍远低于「拖 1,836 行明细」。
//
// 折中：**同类 widget 合并**（例如多个 dimension_rank 共用一次按维度展开的
// 查询，在 Go 侧按维度拆分）。
package service

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/Tencent/WeKnora/internal/types"
)

// QueryAnalytics 执行动态聚合（100% 库内）。
func (s *InvoiceAnalyticsService) QueryAnalytics(
	ctx context.Context, kbID string, tenantID uint64, req AnalyticsQueryRequest,
) (*AnalyticsQueryResult, error) {
	req.Granularity = normalizeGranularity(req.Granularity)
	if req.Year <= 0 {
		req.Year = currentYear()
	}
	if req.Basis != "amount" {
		req.Basis = "total"
	}
	scope := s.resolveScope(ctx, req.ScopeKey)
	cardCats := s.scopeCardCategories(ctx, scope)

	// 蓝图：优先用请求里的 override（前端临时调整），否则取缓存的蓝图。
	var widgets []types.BlueprintWidget
	if len(req.WidgetsOverride) > 0 {
		widgets = req.WidgetsOverride
	} else {
		bp, err := s.GetBlueprint(ctx, kbID, tenantID, scope.Key, req.Year, false)
		if err != nil || bp == nil {
			// 蓝图不可用也不能让接口 500 —— 用规则蓝图兜底。
			profile := s.ProfileScope(ctx, kbID, tenantID, scope, req.Year)
			fallback := BuildRuleBlueprint(profile)
			bp = &fallback
		}
		widgets = bp.Widgets
	}

	res := &AnalyticsQueryResult{
		ScopeKey:    scope.Key,
		Granularity: req.Granularity,
		Year:        req.Year,
		Basis:       req.Basis,
		WidgetsData: make([]AnalyticsWidgetData, 0, len(widgets)),
	}

	// ---- 并发取数（第 117-C 轮性能修正）----
	//
	// 报告接口要求在 1.5s 内返回（真机链路单次 SQL 往返 250~500ms）。
	// 原先这里是 **5 条串行 SQL**：指标条 → 异常 → 分期 → 维度A → 维度B，
	// 叠加起来 2.6~5.2s。这些查询彼此**没有任何数据依赖**（都只读同一层 CTE），
	// 因此并发执行，墙钟时间收敛到「最慢的那一条」。
	//
	// 依赖关系只有一处必须保留：`linked_compare_table` 的 period 模式要复用
	// `period_compare` 的结果（省掉一条最贵的 SQL），所以分两个阶段：
	//   Phase A（并发）：指标条 / 异常 / 除分期表外的全部积木
	//   Phase B（串行）：分期表（直接吃 Phase A 的缓存，通常零 SQL）
	//
	// 输出顺序必须稳定：结果写进**按原下标预分配**的切片，最后按序回收，
	// 否则同一视角两次请求的积木顺序会变，前端 key 抖动、联动下标错位。
	type widgetOut struct {
		data AnalyticsWidgetData
		ok   bool
	}
	outs := make([]widgetOut, len(widgets))
	var periodCacheMu sync.Mutex
	periodCache := map[string]AnalyticsWidgetData{}

	var (
		strip *AnalyticsMetricStrip
		exc   []InvoiceExceptionItem
		counts InvoiceExceptionCounts
		metricErr error
	)
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		s2, err := s.buildMetricStrip(ctx, kbID, tenantID, scope, cardCats, req)
		if err != nil {
			metricErr = err
			return
		}
		strip = s2
	}()
	go func() {
		defer wg.Done()
		e2, c2 := s.buildExceptionsForScope(ctx, kbID, tenantID, scope, cardCats, req)
		exc, counts = e2, c2
	}()

	for i, w := range widgets {
		if w.Type == types.WidgetTypeLinkedTable && (w.TableMode == "" || w.TableMode == "period") {
			continue // Phase B 用缓存算，避免重复跑最贵的那条 SQL
		}
		wg.Add(1)
		go func(i int, w types.BlueprintWidget) {
			defer wg.Done()
			if w.Type == types.WidgetTypePeriodCompare {
				if data, ok := s.buildPeriodCompare(ctx, kbID, tenantID, scope, cardCats, req, w); ok {
					periodCacheMu.Lock()
					periodCache[w.ID] = data
					periodCacheMu.Unlock()
					outs[i] = widgetOut{data: data, ok: true}
				}
				return
			}
			data, ok := s.buildWidgetData(ctx, kbID, tenantID, scope, cardCats, req, w)
			outs[i] = widgetOut{data: data, ok: ok}
		}(i, w)
	}
	wg.Wait()

	if metricErr != nil {
		return nil, metricErr
	}
	res.MetricStrip = *strip
	res.MetricStrip.ExceptionCount = counts.Total
	res.Exceptions = exc
	res.ExceptionCounts = counts

	// 用 period 结果回填指标条的环比（省掉一次独立 SQL）。
	if res.MetricStrip.MoMPct == nil {
		for _, v := range periodCache {
			for i := len(v.Current) - 1; i >= 1; i-- {
				if v.Current[i] > 0 && v.Current[i-1] > 0 {
					if pct := growthPercent(v.Current[i], v.Current[i-1]); pct != nil {
						res.MetricStrip.MoMPct = pct
					}
					break
				}
			}
			break
		}
	}

	// Phase B：分期表（缓存命中则零 SQL）。
	for i, w := range widgets {
		if !(w.Type == types.WidgetTypeLinkedTable && (w.TableMode == "" || w.TableMode == "period")) {
			continue
		}
		if data, ok := s.buildLinkedTableFromCache(ctx, req, w, periodCache); ok {
			// 第 117-B4 轮：缓存路径同样必须补「占比 + 动态拆分列」。
			//
			// 这里曾是漏洞：`buildLinkedTable`（独立查询路径）补了 share_pct 与
			// breakdown_columns，而**绝大多数请求**走的是本缓存路径 ——
			// 于是真机上表格永远是「无占比、无拆分列」的 4 列形态，
			// 后端新加的两个字段一个都没生效。
			attachSharePct(&data)
			if spec := s.resolveBreakdownSpec(ctx, kbID, tenantID, scope, req); len(spec.keys) > 0 {
				s.fillBreakdownCells(ctx, kbID, tenantID, scope, cardCats, req, spec, &data)
			}
			outs[i] = widgetOut{data: data, ok: true}
			continue
		}
		if data, ok := s.buildWidgetData(ctx, kbID, tenantID, scope, cardCats, req, w); ok {
			outs[i] = widgetOut{data: data, ok: true}
		}
	}

	// 按原顺序回收（跳过失败/空结果的积木）。
	for i := range widgets {
		if outs[i].ok {
			res.WidgetsData = append(res.WidgetsData, outs[i].data)
		}
	}
	return res, nil
}

// analyticsPeriodAggSQL 分期聚合（当前年 + 去年同期）。
//
// 参数：kbID, tenantID, yearFrom, yearTo, prevFrom, prevTo [+ 视角/排除条件]
// 输出：每期一行（period_key, amount, count, qty, price）
const analyticsPeriodAggSQL = `
WITH %s,
scoped AS (
  SELECT * FROM dedup
  WHERE COALESCE(d,'') >= $3 AND COALESCE(d,'') <= $4 %s
),
cur AS (
  SELECT
    %s AS period_key,
    sum(total_amount) AS amt,
    sum(amount) AS amt_ex,
    sum(tax) AS tax_amt,
    count(*) AS cnt
  FROM scoped
  GROUP BY 1
),
prev AS (
  SELECT
    -- 第 117-B8 轮 P0：去年同期 CTE 必须产出**本期年份**的 period_key。
    -- 旧实现与 cur 共用 periodExprFor（含年份），prev 产出 2025-01、cur 产出
    -- 2026-01，FULL OUTER JOIN 永远匹配不上 → prev_amt 全为 0（表格同期全 0、
    -- 主图灰柱全空）。现在把年份替换成当前查询年的前缀（$3 的前 4 位），
    -- 只保留月/季/半年后缀，使去年同月能落到本期同一行。
    (substring($3,1,4) || %s) AS period_key,
    sum(total_amount) AS amt,
    sum(amount) AS amt_ex
  FROM dedup
  WHERE COALESCE(d,'') >= $5 AND COALESCE(d,'') <= $6 %s
  GROUP BY 1
)
SELECT COALESCE(c.period_key, p.period_key) AS period_key,
       COALESCE(c.amt, 0) AS amt,
       COALESCE(c.amt_ex, 0) AS amt_ex,
       COALESCE(c.tax_amt, 0) AS tax_amt,
       COALESCE(c.cnt, 0) AS cnt,
       COALESCE(p.amt, 0) AS prev_amt,
       COALESCE(p.amt_ex, 0) AS prev_amt_ex
FROM cur c
FULL OUTER JOIN prev p ON p.period_key = c.period_key
ORDER BY 1`

// periodSuffixExprFor 返回**不含年份**的分期后缀表达式（以 '-' 开头，按年为 ''）。
//
// 第 117-B8 轮拆分：cur 的 period_key 需要带年份（2026-01 / 2026-Q1 / 2026），
// 而 prev（去年同期）必须映射回本期同一把 key，否则无法 JOIN。
func periodSuffixExprFor(granularity string) string {
	return periodSuffixExprForCol(granularity, "d")
}

// periodSuffixExprForCol 与 periodSuffixExprFor 同口径，但列可指定：
// 双轴电费 SQL 在「按月聚合后的 ym（YYYY-MM）」上做季/半年/年聚合，
// substring(ym,6,2) 仍是月份（YYYY-MM 的第 6–7 个字符）。
func periodSuffixExprForCol(granularity, col string) string {
	switch granularity {
	case "quarter":
		// '-Q' + 季度号
		return `('-Q' || ((CAST(substring(` + col + `,6,2) AS int) - 1) / 3 + 1)::text)`
	case "half_year":
		// '-H' + 半年号
		return `('-H' || ((CAST(substring(` + col + `,6,2) AS int) - 1) / 6 + 1)::text)`
	case "year":
		// 年度粒度只有一年一柱：后缀为空，key 即年份本身
		return `''`
	default:
		// '-MM'
		return `('-' || substring(` + col + `,6,2))`
	}
}

// periodExprFor 返回该粒度的 SQL 分期表达式（带年份）。
//
// 注意：只用 `$n` 参数化的「值」，表达式本身是固定字面量（无注入面）。
func periodExprFor(granularity string) string {
	return `(substring(d,1,4) || ` + periodSuffixExprFor(granularity) + `)`
}

// analyticsPeriodRow 是分期聚合的单行。
type analyticsPeriodRow struct {
	PeriodKey string  `gorm:"column:period_key"`
	Amt       float64 `gorm:"column:amt"`
	AmtEx     float64 `gorm:"column:amt_ex"`
	TaxAmt    float64 `gorm:"column:tax_amt"`
	Cnt       int     `gorm:"column:cnt"`
	PrevAmt   float64 `gorm:"column:prev_amt"`
	PrevAmtEx float64 `gorm:"column:prev_amt_ex"`
}

// buildPeriodCompare 构造 period_compare 的数据。
func (s *InvoiceAnalyticsService) buildPeriodCompare(
	ctx context.Context, kbID string, tenantID uint64, scope AnalyticsScope, cardCats []string,
	req AnalyticsQueryRequest, w types.BlueprintWidget,
) (AnalyticsWidgetData, bool) {
	gran := req.Granularity
	if g := strings.TrimSpace(w.Granularity); g != "" {
		gran = normalizeGranularity(g)
	}
	from := fmt.Sprintf("%d-01-01", req.Year)
	to := fmt.Sprintf("%d-12-31", req.Year)
	prevFrom := fmt.Sprintf("%d-01-01", req.Year-1)
	prevTo := fmt.Sprintf("%d-12-31", req.Year-1)

	args := []any{kbID, tenantID, from, to, prevFrom, prevTo}
	scopeSQL, scopeArgs := scopeFilterForCard(scope, cardCats, req.ExcludeCategories, len(args))
	args = append(args, scopeArgs...)

	pe := periodExprFor(gran)
	prevSuffix := periodSuffixExprFor(gran)
	sqlText := fmt.Sprintf(analyticsPeriodAggSQL,
		analyticsBaseCTE(), scopeSQL, pe, prevSuffix, scopeSQL)

	var rows []analyticsPeriodRow
	if err := s.db.WithContext(ctx).Raw(sqlText, args...).Scan(&rows).Error; err != nil {
		return AnalyticsWidgetData{}, false
	}
	byKey := make(map[string]analyticsPeriodRow, len(rows))
	for _, r := range rows {
		byKey[r.PeriodKey] = r
	}

	labels := periodLabelsFor(gran, req.Year)
	data := AnalyticsWidgetData{ID: w.ID, Type: w.Type, Labels: labels}
	data.Current = make([]float64, len(labels))
	data.Previous = make([]float64, len(labels))
	data.YoYPcts = make([]*float64, len(labels))
	data.MoMPcts = make([]*float64, len(labels))
	// 第 117-B10 轮：每期票据张数一并回填（报告与联动表的「票据数」列取它）。
	data.Counts = make([]int, len(labels))
	var sum float64
	var active int
	prevVal := 0.0
	for i, lb := range labels {
		key := periodKeyForLabel(lb, req.Year, gran)
		row := byKey[key]
		cur := row.Amt
		prevAmt := row.PrevAmt
		if req.Basis == "amount" {
			cur = row.AmtEx
			prevAmt = row.PrevAmtEx
		}
		data.Current[i] = analyticsRound(cur)
		data.Previous[i] = analyticsRound(prevAmt)
		data.Counts[i] = row.Cnt
		if prevAmt > 0 {
			data.YoYPcts[i] = growthPercent(cur, prevAmt)
		}
		if i > 0 && prevVal > 0 {
			data.MoMPcts[i] = growthPercent(cur, prevVal)
		}
		if cur > 0 {
			sum += cur
			active++
		}
		prevVal = cur
	}
	if w.ShowMeanLine && active > 0 {
		m := analyticsRound(sum / float64(active))
		data.MeanValue = &m
	}
	return data, true
}

// periodKeyForLabel 把展示标签反解成 SQL 里的 period_key。
func periodKeyForLabel(label string, year int, granularity string) string {
	switch granularity {
	case "quarter":
		return fmt.Sprintf("%d-%s", year, label) // Q1 → 2026-Q1
	case "half_year":
		return fmt.Sprintf("%d-%s", year, label) // H1 → 2026-H1
	case "year":
		return label
	default:
		// "1月" → 2026-01
		m := strings.TrimSuffix(label, "月")
		if len(m) == 1 {
			m = "0" + m
		}
		return fmt.Sprintf("%d-%s", year, m)
	}
}

// scopeFilterForCard 构造视角过滤 SQL（卡片用 IN，分类用等值，含排除分类）。
//
// 参数从 baseArgs 之后开始编号。返回 (sqlFragment, args)。
//
// 关键：两个 IN 子句**共用同一组占位符**，参数只 append 一次
// （116.6 轮曾因重复 append 导致 `expected 8 arguments, got 12` → 500）。
func scopeFilterForCard(
	scope AnalyticsScope, cardCats []string, exclude []string, baseArgs int,
) (string, []any) {
	var b strings.Builder
	args := make([]any, 0, 8)
	if scope.Type == "category" && strings.TrimSpace(scope.Category) != "" {
		args = append(args, scope.Category)
		b.WriteString(fmt.Sprintf(" AND cat = $%d", baseArgs+len(args)))
	} else if scope.Type == "card" && len(cardCats) > 0 {
		ph := make([]string, 0, len(cardCats))
		for _, c := range cardCats {
			args = append(args, c)
			ph = append(ph, fmt.Sprintf("$%d", baseArgs+len(args)))
		}
		b.WriteString(fmt.Sprintf(" AND COALESCE(cat,'') IN (%s)", strings.Join(ph, ", ")))
	}
	if len(exclude) > 0 {
		ph := make([]string, 0, len(exclude))
		for _, c := range exclude {
			if c = strings.TrimSpace(c); c == "" {
				continue
			}
			args = append(args, c)
			ph = append(ph, fmt.Sprintf("$%d", baseArgs+len(args)))
		}
		if len(ph) > 0 {
			b.WriteString(fmt.Sprintf(" AND COALESCE(cat,'') NOT IN (%s)", strings.Join(ph, ", ")))
		}
	}
	return b.String(), args
}

// growthPercent 计算增长率（百分比）。基数为 0 时返回 nil（前端显示 `--`）。
func growthPercent(cur, prev float64) *float64 {
	if prev == 0 {
		return nil
	}
	v := (cur - prev) / prev * 100
	return &v
}

// timeNow 是当前时间（抽成变量便于单测固定时钟）。
var timeNow = func() time.Time { return time.Now() }

// currentYear 取当前年份（抽成函数便于单测固定时间）。
var currentYear = func() int { return timeNow().Year() }

// CurrentAnalyticsYear 供 handler 取默认年份。
func CurrentAnalyticsYear() int { return currentYear() }

// analyticsMetricSQL 指标条聚合（一条 SQL，库内完成）。
//
// 参数：kbID, tenantID, from, to, prevFrom, prevTo [+ 视角/排除]
// 输出单行：本期/去年同期的金额、张数、文件数、税额。
const analyticsMetricSQL = `
WITH %s,
scoped AS (
  SELECT * FROM dedup
  WHERE COALESCE(d,'') >= $3 AND COALESCE(d,'') <= $4 %s
),
prev AS (
  SELECT * FROM dedup
  WHERE COALESCE(d,'') >= $5 AND COALESCE(d,'') <= $6 %s
)
SELECT
  COALESCE(sum(total_amount),0) AS total_amount,
  COALESCE(sum(amount),0)       AS amount,
  COALESCE(sum(tax),0)          AS tax,
  count(*)                      AS cnt,
  count(DISTINCT kid)           AS file_cnt,
  count(*) FILTER (WHERE tax > 0) AS taxable_cnt,
  (SELECT COALESCE(sum(total_amount),0) FROM prev) AS prev_total,
  (SELECT count(*) FROM prev) AS prev_cnt
FROM scoped`

// buildMetricStrip 构造指标条（单条库内聚合 SQL）。
//
// 旧实现直接调 `Analytics()`（116.6 的重接口：拉 1836 行 + fillTitles 二次查询），
// 实测让 query 接口飙到 15s。现在指标条用一条库内聚合 SQL（< 200ms），
// 异常列表复用既有的 `buildExceptions` 但**只在小范围数据上跑**。
func (s *InvoiceAnalyticsService) buildMetricStrip(
	ctx context.Context, kbID string, tenantID uint64, scope AnalyticsScope, cardCats []string,
	req AnalyticsQueryRequest,
) (*AnalyticsMetricStrip, error) {
	from := fmt.Sprintf("%d-01-01", req.Year)
	to := fmt.Sprintf("%d-12-31", req.Year)
	prevFrom := fmt.Sprintf("%d-01-01", req.Year-1)
	prevTo := fmt.Sprintf("%d-12-31", req.Year-1)
	args := []any{kbID, tenantID, from, to, prevFrom, prevTo}
	scopeSQL, scopeArgs := scopeFilterForCard(scope, cardCats, req.ExcludeCategories, len(args))
	args = append(args, scopeArgs...)

	sqlText := fmt.Sprintf(analyticsMetricSQL, analyticsBaseCTE(), scopeSQL, scopeSQL)
	var row struct {
		TotalAmount float64 `gorm:"column:total_amount"`
		Amount      float64 `gorm:"column:amount"`
		Tax         float64 `gorm:"column:tax"`
		Cnt         int     `gorm:"column:cnt"`
		FileCnt     int     `gorm:"column:file_cnt"`
		TaxableCnt  int     `gorm:"column:taxable_cnt"`
		PrevTotal   float64 `gorm:"column:prev_total"`
		PrevCnt     int     `gorm:"column:prev_cnt"`
	}
	if err := s.db.WithContext(ctx).Raw(sqlText, args...).Scan(&row).Error; err != nil {
		return nil, fmt.Errorf("analytics metric strip: %w", err)
	}

	strip := &AnalyticsMetricStrip{
		TotalAmount:  analyticsRound(row.TotalAmount),
		Amount:       analyticsRound(row.Amount),
		Tax:          analyticsRound(row.Tax),
		InvoiceCount: row.Cnt,
		FileCount:    row.FileCnt,
	}
	if row.Amount > 0 {
		r := analyticsRound(row.Tax / row.Amount * 100)
		strip.EffectiveRate = &r
	}
	if row.Cnt > 0 {
		r := analyticsRound(float64(row.TaxableCnt) / float64(row.Cnt) * 100)
		strip.TaxableRatio = &r
		avg := analyticsRound(row.TotalAmount / float64(row.Cnt))
		strip.AvgAmount = &avg
	}
	strip.YoYPct = growthPercent(row.TotalAmount, row.PrevTotal)

	// 异常与环比都不在这里算：
	//   · 异常由 QueryAnalytics 并发跑（与本条 SQL 无依赖）；
	//   · 环比从 period_compare 的结果推导（旧实现单独查「最近两个月」，
	//     跨洋 500~800ms 纯浪费）。
	return strip, nil
}

// buildExceptionsForScope 只在该视角 + 该年度范围内取异常（避免全量扫描）。
//
// 与既有 `buildExceptions` 同一份判定逻辑（严格 count>=2），
// 只是输入被限制在视角范围内，因此「出现 1 次」同样不可能出现。
func (s *InvoiceAnalyticsService) buildExceptionsForScope(
	ctx context.Context, kbID string, tenantID uint64, scope AnalyticsScope, cardCats []string,
	req AnalyticsQueryRequest,
) ([]InvoiceExceptionItem, InvoiceExceptionCounts) {
	from := fmt.Sprintf("%d-01-01", req.Year)
	to := fmt.Sprintf("%d-12-31", req.Year)
	args := []any{kbID, tenantID, from, to}
	scopeSQL, scopeArgs := scopeFilterForCard(scope, cardCats, req.ExcludeCategories, len(args))
	args = append(args, scopeArgs...)
	sqlText := fmt.Sprintf(`
WITH %s,
scoped AS (
  SELECT * FROM dedup
  WHERE COALESCE(d,'') >= $3 AND COALESCE(d,'') <= $4 %s
)
SELECT kid, no, d, COALESCE(NULLIF(cat,''),'未分类') AS cat, total_amount, dup, est, pst
FROM scoped
LIMIT 800`, analyticsBaseCTE(), scopeSQL)

	var rows []struct {
		Kid   string  `gorm:"column:kid"`
		No    string  `gorm:"column:no"`
		D     string  `gorm:"column:d"`
		Cat   string  `gorm:"column:cat"`
		Amt   float64 `gorm:"column:total_amount"`
		Dup   bool    `gorm:"column:dup"`
		Est   string  `gorm:"column:est"`
		Pst   string  `gorm:"column:pst"`
	}
	if err := s.db.WithContext(ctx).Raw(sqlText, args...).Scan(&rows).Error; err != nil {
		return nil, InvoiceExceptionCounts{}
	}
	cur := make([]invoiceFlatRow, 0, len(rows))
	for _, r := range rows {
		cur = append(cur, invoiceFlatRow{
			KnowledgeID: r.Kid, InvoiceNo: r.No, InvoiceDate: r.D,
			Category: r.Cat, TotalAmount: r.Amt, Duplicate: r.Dup,
			ExtractStatus: r.Est, ParseStatus: r.Pst,
		})
	}
	items, counts := buildExceptions(cur, cur)
	return items, counts
}

// latestMoMPercent 取最近两个有数据月份的环比（百分比）。
func (s *InvoiceAnalyticsService) latestMoMPercent(
	ctx context.Context, kbID string, tenantID uint64, scope AnalyticsScope, cardCats []string,
	req AnalyticsQueryRequest,
) *float64 {
	from := fmt.Sprintf("%d-01-01", req.Year)
	to := fmt.Sprintf("%d-12-31", req.Year)
	args := []any{kbID, tenantID, from, to}
	scopeSQL, scopeArgs := scopeFilterForCard(scope, cardCats, req.ExcludeCategories, len(args))
	args = append(args, scopeArgs...)
	sqlText := fmt.Sprintf(`
WITH %s,
scoped AS (
  SELECT * FROM dedup
  WHERE COALESCE(d,'') >= $3 AND COALESCE(d,'') <= $4 %s
)
SELECT substring(d,1,7) AS m, sum(total_amount) AS amt
FROM scoped WHERE length(d) >= 7
GROUP BY 1 ORDER BY 1 DESC LIMIT 2`, analyticsBaseCTE(), scopeSQL)
	var rows []struct {
		M   string  `gorm:"column:m"`
		Amt float64 `gorm:"column:amt"`
	}
	if err := s.db.WithContext(ctx).Raw(sqlText, args...).Scan(&rows).Error; err != nil || len(rows) < 2 {
		return nil
	}
	// rows[0] 是最近月，rows[1] 是上一月。
	return growthPercent(rows[0].Amt, rows[1].Amt)
}
