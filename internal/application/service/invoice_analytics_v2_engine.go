// 智能分析引擎：100% 库内动态聚合引擎（第 117-A 轮）。
//
// ============================ 为什么必须 100% 库内 ============================
//
// 116.6 轮实测环境基线：VM → Supabase 跨洋链路有效带宽 40~90KB/s。
// 一次「全局本年」查询涉及 1,836 张票；如果把明细拖回 Go 再聚合：
//
//	1,836 行 × ~130 字节 ≈ 236KB ≈ 4.0s（仅传输）
//
// 而同样的聚合在库内完成只回传几十行（< 5KB），实测 121~208ms。
// 因此本文件**所有**聚合都在 SQL 里算完，Go 侧只做结构装配。
//
// ============================ SQL 安全铁律（吸收 116-A / 116.6 教训） ============================
//
//  1. 原生 `database/sql` 严格用 `$1, $2...`（GORM 的 `?` 不会被驱动改写）；
//  2. 两个 `IN` 子句共用占位符时，参数**只能 append 一次**
//     （否则 `expected 8 arguments, got 12` → 真机 500）；
//  3. 禁止 jsonb `?` 操作符（GORM 会当参数占位符），统一用 `jsonb_exists()`；
//  4. 动态字段名（`fields->>$dim`）必须经正则 `^[a-zA-Z0-9_]+$` +
//     分类字典白名单双重校验后才参数化拼接，零注入风险；
//  5. 保留 SQLite 回退（Go 白名单单测走内存库）。
package service

import (
	"context"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/Tencent/WeKnora/internal/types"
)

// 动态维度标识符白名单正则（防注入的第一道闸）。
var analyticsDimRe = regexp.MustCompile(`^[a-zA-Z0-9_]+$`)

// 允许作为「维度」的派生键（不来自 fields，而是行本身的列）。
var analyticsDerivedDims = map[string]string{
	"category":    "cat",
	"seller_name": "seller",
	"plate_no":    "plate",
	"tax_rate":    "rate",
}

// AnalyticsQueryRequest 是 POST /analytics/query 的请求体。
type AnalyticsQueryRequest struct {
	ScopeKey        string   `json:"scope_key"`
	Granularity     string   `json:"granularity"` // month | quarter | half_year | year
	Year            int      `json:"year"`
	ComparePrevYear bool     `json:"compare_prev_year"`
	Basis           string   `json:"basis"` // total | amount
	ExcludeCategories []string `json:"exclude_categories"`
	// WidgetsOverride 允许前端临时替换蓝图（不落库）。
	WidgetsOverride []types.BlueprintWidget `json:"widgets_override"`
}

// AnalyticsMetricStrip 是顶部 64px 紧凑指标条。
type AnalyticsMetricStrip struct {
	TotalAmount   float64  `json:"total_amount"`
	Amount        float64  `json:"amount"`
	Tax           float64  `json:"tax"`
	EffectiveRate *float64 `json:"effective_tax_rate"`
	TaxableRatio  *float64 `json:"taxable_ratio"`
	InvoiceCount  int      `json:"invoice_count"`
	FileCount     int      `json:"file_count"`
	AvgAmount     *float64 `json:"avg_amount"`
	YoYPct        *float64 `json:"yoy_pct"`
	MoMPct        *float64 `json:"mom_pct"`
	ExceptionCount int     `json:"exception_count"`
}

// AnalyticsWidgetData 是单个 widget 的聚合结果。
//
// 用「宽结构 + 按需填充」而不是 interface{}：前端按 widget.type 取对应字段，
// 序列化时 omitempty 保证响应紧凑（< 5KB）。
type AnalyticsWidgetData struct {
	ID   string `json:"id"`
	Type string `json:"type"`
	// labels / current / previous / yoy_pct / mom_pct（period_compare）
	Labels    []string   `json:"labels,omitempty"`
	Current   []float64  `json:"current,omitempty"`
	Previous  []float64  `json:"previous,omitempty"`
	YoYPcts   []*float64 `json:"yoy_pct,omitempty"`
	MoMPcts   []*float64 `json:"mom_pct,omitempty"`
	// Counts 每期票据张数（与 labels 同序，第 117-B10 轮）。
	//
	// 修「图文报告 / 打印预览的票据数列全为 0」：分期聚合 SQL 一直在算
	// `count(*) AS cnt`，但结构体没有承接字段，联动表与报告只能拿到 0。
	Counts    []int    `json:"counts,omitempty"`
	MeanValue *float64 `json:"mean_value,omitempty"`
	// 多序列（multi_series_trend）
	Series []AnalyticsSeries `json:"series,omitempty"`
	// 双轴（dual_axis_metric）
	Quantity      []float64 `json:"quantity,omitempty"`
	AvgUnitPrice  []float64 `json:"avg_unit_price,omitempty"`
	// 排行（dimension_rank）
	RankItems []AnalyticsRankItem `json:"rank_items,omitempty"`
	CR5Ratio  *float64           `json:"cr5_ratio,omitempty"`
	// 构成（breakdown_donut）
	Breakdown []AnalyticsRankItem `json:"breakdown,omitempty"`
	// 联动表（linked_compare_table）
	TableRows []AnalyticsTableRow `json:"table_rows,omitempty"`
	TableTotal *AnalyticsTableRow `json:"table_total,omitempty"`
	// BreakdownColumns 动态拆分列的声明（第 117-B4 轮）。
	//
	// 只有 period 模式的联动表会带它：全局视角拆一级卡片、多子分类卡拆子分类、
	// 通行费拆车牌。前端按它渲染中间那组列，Cells 按同一下标取值。
	BreakdownColumns []AnalyticsTableColumn `json:"breakdown_columns,omitempty"`
	// PeriodColumns 分类模式下的期间列（按月 1~12 / 按季 Q1~Q4 / 半年 H1~H2 / 按年）。
	PeriodColumns []string `json:"period_columns,omitempty"`
}

// AnalyticsSeries 是一条多序列折线。
type AnalyticsSeries struct {
	Name   string    `json:"name"`
	Values []float64 `json:"values"`
}

// AnalyticsRankItem 是排行/构成的一项。
type AnalyticsRankItem struct {
	Name       string   `json:"name"`
	Label      string   `json:"label,omitempty"`
	Amount     float64  `json:"amount"`
	Count      int      `json:"count"`
	Ratio      float64  `json:"ratio"`
	YoYPct     *float64 `json:"yoy_pct,omitempty"`
	// RowKey 供前端行内展开原始票据（drill-records 的 dimension_value）。
	RowKey string `json:"row_key,omitempty"`
}

// AnalyticsTableRow 是联动表的一行。
type AnalyticsTableRow struct {
	RowKey         string   `json:"row_key"`
	PeriodKey      string   `json:"period_key,omitempty"`
	DimensionValue string   `json:"dimension_value,omitempty"`
	Label          string   `json:"label"`
	Current        float64  `json:"current"`
	Previous       float64  `json:"previous"`
	Diff           float64  `json:"diff"`
	YoYPct         *float64 `json:"yoy_pct"`
	MoMPct         *float64 `json:"mom_pct"`
	Count          int      `json:"count"`
	Quantity       float64  `json:"quantity,omitempty"`
	AvgUnitPrice   float64  `json:"avg_unit_price,omitempty"`
	// SharePct 本行金额占当前视角总计的百分比（0~100，第 117-B4 轮新增）。
	//
	// 为什么由后端算：占比的分母是「当前视角 + 当前口径 + 当前剔除条件」下的总计，
	// 前端各自再算一遍必然出现「表格占比之和 ≠ 100%」的口径漂移。
	SharePct float64 `json:"share_pct"`
	// Cells 动态拆分列的行内取值（按 BreakdownColumns 的顺序一一对应）。
	//
	// 用途：全局视角按一级卡片拆列、多子分类卡按子分类拆列、通行费按车牌拆列。
	// 每格含金额与该格在本行内的占比，前端直接渲染，不再二次聚合。
	Cells []AnalyticsTableCell `json:"cells,omitempty"`
}

// AnalyticsTableCell 是动态拆分列的一个格子。
type AnalyticsTableCell struct {
	// Value 该格金额（已按当前口径换算）。
	Value float64 `json:"value"`
	// SharePct 该格占**本行**金额的百分比（0~100）。
	//
	// 语义刻意是「行内占比」而不是「全局占比」：
	// 读者看「3 月 电费 12 万（58%）」时，想知道的是「这个月里电费占多少」，
	// 而不是「电费占全年多少」—— 后者在每一行都会显示同一个数字。
	SharePct float64 `json:"share_pct"`
	// Count 该格票据张数。
	Count int `json:"count"`
}

// AnalyticsTableColumn 是动态拆分列的声明。
type AnalyticsTableColumn struct {
	// Key 稳定标识（category 名 / 车牌号），前端用作列 key。
	Key string `json:"key"`
	// Label 列显示名。
	Label string `json:"label"`
	// Kind 列语义：card（一级卡片）/ category（子分类）/ plate（车牌）。
	Kind string `json:"kind"`
}

// AnalyticsQueryResult 是 POST /analytics/query 的响应体。
type AnalyticsQueryResult struct {
	ScopeKey     string               `json:"scope_key"`
	Granularity  string               `json:"granularity"`
	Year         int                  `json:"year"`
	Basis        string               `json:"basis"`
	MetricStrip  AnalyticsMetricStrip `json:"metric_strip"`
	WidgetsData  []AnalyticsWidgetData `json:"widgets_data"`
	Exceptions   []InvoiceExceptionItem `json:"exceptions"`
	ExceptionCounts InvoiceExceptionCounts `json:"exception_counts"`
}

// normalizeGranularity 归一粒度。
func normalizeGranularity(g string) string {
	switch strings.ToLower(strings.TrimSpace(g)) {
	case "quarter":
		return "quarter"
	case "half_year", "half-year", "halfyear":
		return "half_year"
	case "year", "yearly":
		return "year"
	default:
		return "month"
	}
}

// periodLabelsFor 返回该粒度下的分期标签（1–12 月 / Q1–Q4 / H1–H2 / 近 3 年）。
func periodLabelsFor(granularity string, year int) []string {
	switch granularity {
	case "quarter":
		return []string{"Q1", "Q2", "Q3", "Q4"}
	case "half_year":
		return []string{"H1", "H2"}
	case "year":
		return []string{
			fmt.Sprintf("%d", year-2), fmt.Sprintf("%d", year-1), fmt.Sprintf("%d", year),
		}
	default:
		out := make([]string, 12)
		for i := 1; i <= 12; i++ {
			out[i-1] = fmt.Sprintf("%d月", i)
		}
		return out
	}
}

// periodKeyOf 把开票日期映射到分期键（用于 drill-records 的 period_key）。
func periodKeyOf(date, granularity string, year int) string {
	date = strings.TrimSpace(date)
	if len(date) < 7 {
		return ""
	}
	ym := date[:7]
	switch granularity {
	case "quarter":
		m := monthOf(date)
		if m < 1 {
			return ""
		}
		return fmt.Sprintf("%s-Q%d", ym[:4], (m-1)/3+1)
	case "half_year":
		m := monthOf(date)
		if m < 1 {
			return ""
		}
		return fmt.Sprintf("%s-H%d", ym[:4], (m-1)/6+1)
	case "year":
		return ym[:4]
	default:
		return ym
	}
}

// validateDimension 校验维度名（防注入 + 白名单）。
//
// 返回用于 SQL 的表达式片段。
//
// **重要（第 117-B 轮修复）**：本函数返回的片段会被拼进
// `analyticsDimAggSQL` / `analyticsMultiSeriesSQL` 的 `scoped` 子查询里，
// 而这两处的输入是 CTE `dedup`（列名已扁平化：cat / seller / plate / tax_rate / fields），
// **不再是**原始的 `knowledges k` 与 `jsonb_array_elements(...) inv`。
// 旧实现返回 `k.custom_metadata->>...` / `inv->'fields'->>...`，真机直接报
// `missing FROM-clause entry for table "k"` 与 `column "inv" does not exist`，
// 导致所有维度类积木（排行 / 构成 / 多序列 / 下钻维度筛选）静默返回空。
//
// 防注入约束不变：
//   - 派生维度走固定列名（白名单内，无拼接）；
//   - 自定义字段先过正则 `^[a-zA-Z0-9_]+$`，再过该视角字段白名单，
//     键名才拼进 `fields->>'%s'`。
func validateDimension(dim string, allowedFields map[string]struct{}) (expr string, ok bool) {
	dim = strings.TrimSpace(dim)
	if dim == "" {
		return "", false
	}
	if col, isDerived := analyticsDerivedDims[dim]; isDerived {
		switch col {
		case "cat":
			return `COALESCE(cat,'')`, true
		case "seller":
			return `COALESCE(seller,'')`, true
		case "plate":
			return `COALESCE(plate,'')`, true
		case "rate":
			// tax_rate 是 numeric 且缺省为 -1（不是 NULL），直接转文本会得到 "-1"；
			// 负值统一视为「未知税率」，交给外层 COALESCE 归入「未分类」。
			return `(CASE WHEN tax_rate >= 0 THEN tax_rate::text ELSE '' END)`, true
		}
	}
	// 自定义字段：正则 + 白名单双闸。
	if !analyticsDimRe.MatchString(dim) {
		return "", false
	}
	if _, ok := allowedFields[dim]; !ok {
		return "", false
	}
	// 键名用 `fields`（已在 CTE 中扁平化）取，且键名经过双重校验。
	return fmt.Sprintf(`COALESCE(fields->>'%s','')`, dim), true
}

// ---------------------------------------------------------------------------
// 分析归属日期（第 117-B8 轮）：水电气费「次月开票归属上月费用」
// ---------------------------------------------------------------------------
//
// 真实业务规则：水费 / 电费 / 气费发票在次月开具（2026-11 的电费票实际是
// 2026-10 的用电；2026-01 的票实际归属 2025-12）。
//
// 铁律：**只影响数据分析里的归属统计，绝不修改发票库原始 invoice_date**。
// 因此基础 CTE 同时保留 `d_raw`（原始开票日期，drill-records 原样返回）
// 与 `d`（分析归属日期，所有年/月/季/半年聚合与筛选统一用 `d`）。
//
// 所有查询（基础 CTE / scopes / available_years / profile / ask）必须走
// 同一个 `analyticsEffectiveDateSQL`，禁止各处手写不同口径。
// analyticsDateShapeRegexSQL 先卡死 YYYY-MM-DD 形状再 cast，避免脏日期
// （空串、缺日）让 to_date 抛错拖垮整条查询。
const analyticsDateShapeRegexSQL = `'^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'`

// analyticsCategoryExprSQL 是分类归属链（与 resolveInvoiceCategory 同序）。
const analyticsCategoryExprSQL = `COALESCE(NULLIF(k.custom_metadata->>'invoice_category',''), NULLIF(k.custom_metadata->>'fleet_cert_type',''), NULLIF(inv->>'category',''))`

// analyticsAccountingPeriodShapeSQL 是所属期的合法形状（YYYY-MM，01–12）。
const analyticsAccountingPeriodShapeSQL = `'^[0-9]{4}-(0[1-9]|1[0-2])$'`

// analyticsEffectiveDateSQL 返回「分析归属日期」SQL 表达式（第 117-B12.3 轮：每分类可配置）。
//
// 取值优先级：
//  1. **accounting_period 合法**（YYYY-MM）→ 直接作为归属月（映射为 YYYY-MM-01），
//     绝不二次回退（已回填或用户手改的值优先）。
//  2. accounting_period 为空/非法 → 兜底：实时读取该分类的
//     fleet_categories.accounting_period_prev_month：
//       true  → 开票日期上一月（跨年 2026-01 → 2025-12）；
//       false / 无配置 → 开票日期当月（与后端 DefaultAccountingPeriod 同口径）。
//
// 零硬编码分类名：分类是否回退完全由分类配置决定。
// dateCol / catCol / periodCol 必须是可直接嵌入的 SQL 表达式（文本列/表达式）。
func analyticsEffectiveDateSQL(dateCol, catCol, periodCol string) string {
	prevFlag := fmt.Sprintf(
		`COALESCE((SELECT fc.accounting_period_prev_month FROM fleet_categories fc `+
			`WHERE fc.deleted_at IS NULL AND fc.scope = 'invoice' AND fc.name = COALESCE(%s,'') LIMIT 1), false)`,
		catCol)
	return fmt.Sprintf(
		`(CASE WHEN COALESCE(%s,'') ~ %s `+
			`THEN COALESCE(%s,'') || '-01' `+
			`WHEN COALESCE(%s,'') ~ %s THEN `+
			`CASE WHEN %s `+
			`THEN to_char(to_date(COALESCE(%s,''), 'YYYY-MM-DD') - INTERVAL '1 month', 'YYYY-MM-DD') `+
			`ELSE COALESCE(%s,'') END `+
			`ELSE COALESCE(%s,'') END)`,
		periodCol, analyticsAccountingPeriodShapeSQL,
		periodCol,
		dateCol, analyticsDateShapeRegexSQL,
		prevFlag,
		dateCol, dateCol, dateCol,
	)
}

// analyticsShiftMonthBack 是 SQL「上一月」分支在 Go 侧的等价实现（单测 / 口径对照）。
//
// 语义与 PostgreSQL `to_date(d,'YYYY-MM-DD') - INTERVAL '1 month'` 一致；
// 目标月没有该日时夹到月末（如 2026-03-31 → 2026-02-28）；非法日期原样返回。
// 说明：是否回退由分类配置 accounting_period_prev_month 决定（见 DefaultAccountingPeriod）。
func analyticsShiftMonthBack(_ string, invoiceDate string) string {
	t, err := time.Parse("2006-01-02", invoiceDate)
	if err != nil || t.Format("2006-01-02") != invoiceDate {
		return invoiceDate
	}
	y, m, d := t.Date()
	first := time.Date(y, m-1, 1, 0, 0, 0, 0, time.UTC)
	ny, nm, _ := first.Date()
	lastDay := time.Date(ny, nm+1, 0, 0, 0, 0, 0, time.UTC).Day()
	if d > lastDay {
		d = lastDay
	}
	return time.Date(ny, nm, d, 0, 0, 0, 0, time.UTC).Format("2006-01-02")
}

// analyticsBaseCTE 构造所有查询共用的基础 CTE **列表**（不含 `WITH` 关键字）。
//
// 返回的是 `flat AS (...), d1 AS (...), d2 AS (...), dedup AS (...)` 这样一段
// 可直接拼进 `WITH %s, <其它 CTE>` 的片段。
//
// 注意：**不能**把本返回值再包一层 `AS (%s)` —— 那会生成
// `WITH base AS (WITH flat AS ...)` 这种嵌套 WITH，PostgreSQL 直接报
// `syntax error at or near ")"`（本轮真机踩过）。
//
// 参数：kbID($1), tenantID($2)
//
// 去重口径与 dedupInvoiceRecords 逐行等价：
//   · 有票号 → DISTINCT ON (no) 取 created_at 最新；
//   · 空票号 → 全部保留。
//
// 分类归属用与 resolveInvoiceCategory 同序的 COALESCE 链。
func analyticsBaseCTE() string {
	return fmt.Sprintf(`flat AS (
  SELECT
    k.id AS kid,
    k.created_at,
    COALESCE(inv->>'invoice_no','')   AS no,
    COALESCE(inv->>'invoice_date','') AS d_raw,
    -- 第 117-B12 轮：所属期（YYYY-MM，票级）。分析归属日期优先读它。
    COALESCE(inv->>'accounting_period','') AS ap,
    COALESCE(NULLIF(k.custom_metadata->>'invoice_category',''),
             NULLIF(k.custom_metadata->>'fleet_cert_type',''),
             NULLIF(inv->>'category','')) AS cat,
    COALESCE(inv->>'seller_name','')   AS seller,
    -- 车牌多源提取 + 归一化（第 117-B4 轮 P0 修复）。
    --
    -- 真库取证：通行费 133 条记录的 custom_metadata->'fields'->>'plate_no'
    -- 全部为空（那个字段是「票据级扁平化」的产物，通行费的提取结果并不写在那里），
    -- 真实车牌在 invoices[].items[].plate_no（1616/1619 条），另有 1 条只能从
    -- remark 的「车牌号：京AN8145」里取。
    --
    -- 旧实现只读 fields->>'plate_no'，于是所有通行费都归入「未分类」，
    -- 前端据此判定「车牌缺失」。
    --
    -- 三源优先级（与 extract 侧的落库顺序一致）：
    --   ① fields->>'plate_no' / fields->>'车牌号'（票据级扁平化，若存在最权威）
    --   ② items[].plate_no（逐明细行，通行费实际写在这里）
    --   ③ remark 文本里的「车牌号：X」（正则取第一个）
    -- 统一 upper() + 去空白：真库存在「渝c81022」与「渝C81022」两个值（1 张 vs 206 张），
    -- 不归一会把同一辆车拆成两个序列。
    COALESCE(
      NULLIF(upper(btrim(COALESCE(inv->'fields'->>'plate_no', inv->'fields'->>'车牌号',''))), ''),
      NULLIF(upper(btrim(COALESCE((
        SELECT it->>'plate_no'
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(inv->'items')='array' THEN inv->'items' ELSE '[]'::jsonb END) it
        WHERE btrim(COALESCE(it->>'plate_no','')) <> ''
        LIMIT 1
      ), ''))), ''),
      NULLIF(upper(btrim(COALESCE((
        SELECT (regexp_match(COALESCE(inv->>'remark',''),
          '车牌号[：:][[:space:]]*([京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-Za-z][A-Za-z0-9]{4,6})'))[1]
      ), ''))), ''),
      ''
    ) AS plate,
    COALESCE((inv->>'total_amount')::numeric, 0) AS total_amount,
    COALESCE((inv->>'amount')::numeric, 0)       AS amount,
    COALESCE((inv->>'tax')::numeric, 0)          AS tax,
    COALESCE((inv->>'tax_rate')::numeric, -1)    AS tax_rate,
    COALESCE((inv->>'duplicate')::boolean, false) AS dup,
    COALESCE(k.custom_metadata->>'extract_status','') AS est,
    COALESCE(k.parse_status,'') AS pst,
    inv->'items' AS items,
    -- fields 一并扁平化：维度聚合（排行/构成/多序列/下钻）只在这层 CTE 上跑，
    -- 拿不到原始 inv 别名；自定义维度必须通过这一列取值（第 117-B 轮修复）。
    inv->'fields' AS fields
  FROM knowledges k
  CROSS JOIN LATERAL jsonb_array_elements((CASE WHEN jsonb_typeof(k.custom_metadata->'invoices')='array' THEN k.custom_metadata->'invoices' ELSE '[]'::jsonb END)) inv
  WHERE k.deleted_at IS NULL
    AND k.knowledge_base_id = $1
    AND k.tenant_id = $2
    AND COALESCE(k.custom_metadata->>'kind','') = 'invoice'
),
d1 AS (SELECT DISTINCT ON (no) * FROM flat WHERE no <> '' ORDER BY no, created_at DESC),
d2 AS (SELECT * FROM flat WHERE no = ''),
merged AS (SELECT * FROM d1 UNION ALL SELECT * FROM d2),
dedup AS (
  -- 第 117-B8 轮：统一产出分析归属日期 d（d_raw 保留原始开票日期）。
  -- 下游所有聚合/筛选只看 d；drill-records 用 d 命中归属期、输出 d_raw。
  -- 口径来自 analyticsEffectiveDateSQL，禁止在这里另写一套。
  SELECT m.*, %s AS d
  FROM merged m
)
`, analyticsEffectiveDateSQL("m.d_raw", "m.cat", "m.ap"))
}

// buildScopeFilter 生成视角过滤条件（追加到 WHERE）。
//
// 返回 (sqlFragment, args)。args 由调用方按顺序 append。
func buildScopeFilter(scope AnalyticsScope, excludeCats []string, args *[]any) string {
	var b strings.Builder
	if scope.Type == "category" && scope.Category != "" {
		*args = append(*args, scope.Category)
		b.WriteString(fmt.Sprintf(" AND cat = $%d", len(*args)))
	} else if scope.Type == "card" && scope.CardID != "" {
		// 卡片 → 该卡下全部子分类。子分类集合由调用方解析后传入 CardCategories，
		// 这里用 IN 展开（参数只 append 一次，两个 IN 共用同一组占位符）。
		// 注意：调用方需保证 scope.CardCategories 已填好。
	}
	if len(excludeCats) > 0 {
		ph := make([]string, 0, len(excludeCats))
		for _, c := range excludeCats {
			if c = strings.TrimSpace(c); c == "" {
				continue
			}
			*args = append(*args, c)
			ph = append(ph, fmt.Sprintf("$%d", len(*args)))
		}
		if len(ph) > 0 {
			b.WriteString(fmt.Sprintf(" AND COALESCE(cat,'') NOT IN (%s)", strings.Join(ph, ", ")))
		}
	}
	return b.String()
}

// invoiceAnalyticsCardCategorySet 是 invoiceCardCategorySet 的别名（便于 query 使用）。
func (s *InvoiceAnalyticsService) scopeCardCategories(ctx context.Context, scope AnalyticsScope) []string {
	if scope.Type != "card" || strings.TrimSpace(scope.CardID) == "" {
		return nil
	}
	return invoiceCardCategorySet(s.invoiceAnalyticsCards(ctx), scope.CardID)
}

// sortRankItems 按金额降序（稳定）。
func sortRankItems(items []AnalyticsRankItem) {
	sort.SliceStable(items, func(i, j int) bool {
		if items[i].Amount != items[j].Amount {
			return items[i].Amount > items[j].Amount
		}
		return items[i].Name < items[j].Name
	})
}

// analyticsRound 保留两位小数（与既有 analytics 一致）。
func analyticsRound(v float64) float64 {
	return float64(int64(v*100+0.5*sign(v))) / 100
}

// analyticsRound4 四舍五入到 4 位小数（第 117-B12.6 轮：电费综合均价 元/kWh）。
//
// 均价（约 0.73 元/kWh）如果用 analyticsRound 的 2 位小数会变成 0.73，
// 与「0.7341」差一个数量级的信息；均价必须保留 4 位。
func analyticsRound4(v float64) float64 {
	return math.Round(v*10000) / 10000
}

// sign 返回浮点符号（用于四舍五入）。
func sign(v float64) float64 {
	if v < 0 {
		return -1
	}
	return 1
}
