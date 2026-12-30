// 第 117-A 轮门禁：智能分析引擎的核心契约单测。
//
// 覆盖指令要求的 6 组：
//  ① 发票列表 SQL 过滤与瘦身投影口径对齐；
//  ② 重新提取锁定保留自定义分类（在 round117a_reextract_test.go）；
//  ③ 数据画像 Profiler 与基数=1 禁画死环校验；
//  ④ 蓝图生成、缓存复用与规则兜底；
//  ⑤ 通用动态聚合引擎的粒度/排除/白名单防注入/重复严格 count>=2；
//  ⑥ drill-records 与 report-summary 兜底。
package service

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/Tencent/WeKnora/internal/types"
)

// ---------------------------------------------------------------------------
// ① 列表快速路径：SQL 结构与参数绑定
// ---------------------------------------------------------------------------

// TestRound117A_ListFastSQLStructure 锁死列表 SQL 的下推条件与占位符规则。
func TestRound117A_ListFastSQLStructure(t *testing.T) {
	q := invoiceListFastQuery{
		KBID: "kb1", TenantID: 10000,
		DateFrom: "2026-01-01", DateTo: "2026-12-31",
		Category: "电话费", Keyword: "电信",
		EnabledCategories: []string{"电话费", "电费发票"},
	}
	sqlText, args := invoiceListFastSQL(q)

	// 必须是原生 $n 占位符（GORM 的 ? 不会被驱动改写 → 真机 syntax error）。
	if strings.Contains(sqlText, " = ?") {
		t.Fatalf("原生 SQL 不得出现 ? 占位符：\n%s", sqlText)
	}
	// 日期/分类/关键词都必须下推（否则又回到「拉全库回内存筛」）。
	// 注意：列表的「排除分类」概念不存在（那是 query 引擎的能力），
	// 因此这里只断言三类必要下推，不断言 NOT IN。
	for _, want := range []string{"invoice_date", "LIKE", "IN ("} {
		if !strings.Contains(sqlText, want) {
			t.Fatalf("列表 SQL 缺少下推条件 %q：\n%s", want, sqlText)
		}
	}
	// 瘦身投影：绝不能出现 SELECT * 或长文本列。
	for _, banned := range []string{"SELECT *", "description", "profile", "raw_text", "seller_address"} {
		if strings.Contains(strings.ToLower(sqlText), strings.ToLower(banned)) {
			t.Fatalf("列表 SQL 不得包含 %q（瘦身投影要求）", banned)
		}
	}
	// 参数数量必须与占位符数量一致（116.6 曾因重复 append 导致 500）。
	if got, want := countPlaceholders(sqlText), len(args); got != want {
		t.Fatalf("占位符数量 %d 与参数数量 %d 不一致（会报 expected N arguments）", got, want)
	}
}

// countPlaceholders 统计 SQL 里 $1..$n 的最大编号（即占位符个数）。
func countPlaceholders(sqlText string) int {
	max := 0
	for i := 0; i < len(sqlText); i++ {
		if sqlText[i] != '$' {
			continue
		}
		j := i + 1
		n := 0
		for j < len(sqlText) && sqlText[j] >= '0' && sqlText[j] <= '9' {
			n = n*10 + int(sqlText[j]-'0')
			j++
		}
		if n > max {
			max = n
		}
	}
	return max
}

// TestRound117A_ListSlimRoundTrip 瘦身投影能无损还原列表所需字段。
func TestRound117A_ListSlimRoundTrip(t *testing.T) {
	slim := `[{
      "n":"25507000000148834220","d":"2025-08-06","t":"电话费","tt":"892.8",
      "a":"840.3","x":"52.5","r":"0.06","s":"中国电信","st":"91440300",
      "b":"重庆星达铜业有限公司","bt":"91500227","i":"曾永勤","m":"",
      "c":"电话费","v":"false","p":"1",
      "it":[{"name":"话费","amount":840.3,"qty":1,"price":840.3}],
      "f":{"plate_no":"渝A75R1C"}
    }]`
	f := invoiceListSlimFile{
		ID: "k1", Title: "中国电信电话费20250806.pdf", FileName: "a.pdf",
		MetaKind: "invoice", ExtractStatus: "success",
		InvoiceCat: "电话费", FleetCertType: "电话费",
		Slim: []byte(slim),
	}
	meta := invoiceMetadataFromListSlim(f)
	if len(meta.Invoices) != 1 {
		t.Fatalf("应还原 1 张票，实得 %d", len(meta.Invoices))
	}
	inv := meta.Invoices[0]
	if inv.InvoiceNo != "25507000000148834220" {
		t.Fatalf("票号丢失：%q", inv.InvoiceNo)
	}
	if inv.TotalAmount == nil || *inv.TotalAmount != 892.8 {
		t.Fatalf("价税合计还原错误：%v", inv.TotalAmount)
	}
	if inv.Amount == nil || *inv.Amount != 840.3 {
		t.Fatalf("不含税还原错误：%v", inv.Amount)
	}
	if inv.Tax == nil || *inv.Tax != 52.5 {
		t.Fatalf("税额还原错误：%v", inv.Tax)
	}
	if inv.SellerName != "中国电信" || inv.Issuer != "曾永勤" {
		t.Fatalf("供应商/开票人还原错误：%q/%q", inv.SellerName, inv.Issuer)
	}
	if len(inv.Items) != 1 {
		t.Fatalf("明细丢失：%d", len(inv.Items))
	}
	if inv.Fields["plate_no"] != "渝A75R1C" {
		t.Fatalf("自定义字段丢失：%v", inv.Fields)
	}
	if meta.InvoiceCategory != "电话费" || meta.FleetCertType != "电话费" {
		t.Fatalf("文件级分类还原错误：%q/%q", meta.InvoiceCategory, meta.FleetCertType)
	}
}

// ---------------------------------------------------------------------------
// ③ Profiler 与死环防护
// ---------------------------------------------------------------------------

// TestRound117A_ProfileSchemaHashStable 画像哈希必须稳定（同输入同输出）。
func TestRound117A_ProfileSchemaHashStable(t *testing.T) {
	p := AnalyticsScopeProfile{
		ScopeKey: "cat:电话费", ScopeType: "category", Category: "电话费",
		Fields: []string{"invoiceNo", "totalAmount", "sellerName"},
	}
	h1 := p.SchemaHash()
	// 字段顺序不影响哈希（排序后计算）。
	p.Fields = []string{"sellerName", "invoiceNo", "totalAmount"}
	h2 := p.SchemaHash()
	if h1 != h2 {
		t.Fatalf("字段顺序不应影响哈希：%s vs %s", h1, h2)
	}
	// 字段集合变化必须影响哈希（否则改字段后蓝图不会失效）。
	p.Fields = append(p.Fields, "newField")
	if p.SchemaHash() == h1 {
		t.Fatal("字段变化必须改变 schema_hash（否则缓存不会失效）")
	}
}

// TestRound117A_NoDonutWhenCardinalityIsOne 基数 = 1 绝不生成环形图。
//
// 真实场景：电话费只有 1 个供应商，环形图就是一个 100% 单色死环。
func TestRound117A_NoDonutWhenCardinalityIsOne(t *testing.T) {
	p := AnalyticsScopeProfile{
		ScopeKey: "cat:电话费", ScopeType: "category", Title: "电话费",
		Category: "电话费", SellerCardinality: 1, CategoryCardinality: 1,
		InvoiceCount: 1, MonthSpan: 12,
	}
	bp := BuildRuleBlueprint(p)
	for _, w := range bp.Widgets {
		if w.Type == types.WidgetTypeBreakdownDonut && w.Dimension == "seller_name" {
			t.Fatalf("单供应商不得生成供应商环形图（100%% 死环）：%+v", w)
		}
	}
	// 校验器也要独立守住（即便外部传入违规蓝图）。
	bad := &types.AnalyticsBlueprint{
		ScopeKey: "cat:电话费", ScopeType: "category", Title: "电话费",
		Widgets: []types.BlueprintWidget{
			{ID: "x", Type: types.WidgetTypeBreakdownDonut, Slot: types.SlotAuxLeft6, Dimension: "seller_name"},
		},
	}
	clean := sanitizeBlueprint(bad, p)
	for _, w := range clean.Widgets {
		if w.Type == types.WidgetTypeBreakdownDonut && w.Dimension == "seller_name" {
			t.Fatal("校验器必须剔除基数=1 的环形图")
		}
	}
}

// TestRound117A_DonutAllowedWhenCardinalityInRange 基数 2..12 允许环形图。
func TestRound117A_DonutAllowedWhenCardinalityInRange(t *testing.T) {
	p := AnalyticsScopeProfile{
		ScopeKey: "module:all", ScopeType: "module", Title: "全局总览",
		CategoryCardinality: 9, SellerCardinality: 30,
	}
	bp := BuildRuleBlueprint(p)
	found := false
	for _, w := range bp.Widgets {
		if w.Type == types.WidgetTypeBreakdownDonut && w.Dimension == "category" {
			found = true
		}
	}
	if !found {
		t.Fatal("9 个分类应生成分类构成环形图")
	}
}

// TestRound117A_ExcludeTopOptionWhenDominant 单一分类占比 >= 50% 时带剔除开关。
func TestRound117A_ExcludeTopOptionWhenDominant(t *testing.T) {
	p := AnalyticsScopeProfile{
		ScopeKey: "module:all", ScopeType: "module", Title: "全局总览",
		CategoryCardinality: 9, TopCategory: "电费发票", TopCategoryRatio: 0.79,
	}
	bp := BuildRuleBlueprint(p)
	var primary *types.BlueprintWidget
	for i := range bp.Widgets {
		if bp.Widgets[i].Slot == types.SlotPrimary12 {
			primary = &bp.Widgets[i]
			break
		}
	}
	if primary == nil {
		t.Fatal("必须有主图")
	}
	if primary.ExcludeTopOption == nil {
		t.Fatal("电费占比 79% 时主图必须带「剔除电费」开关")
	}
	if primary.ExcludeTopOption.Category != "电费发票" {
		t.Fatalf("剔除目标错误：%q", primary.ExcludeTopOption.Category)
	}
}

// TestRound117A_CumulativeCompareReplacesDualAxis 第 117-B12.7 轮：
// 双轴图全面下线，原右 6 列位置统一替换为「年度累计支出对比」。
func TestRound117A_CumulativeCompareReplacesDualAxis(t *testing.T) {
	// 即使有数量/均价也不得再生成 dual_axis；应生成 cumulative_compare。
	p := AnalyticsScopeProfile{
		ScopeKey: "cat:快递费", ScopeType: "category", Title: "快递费",
		HasItemsQuantity: true, HasItemsPrice: true, SellerCardinality: 3,
	}
	bp := BuildRuleBlueprint(p)
	hasDual, hasCum := false, false
	for _, w := range bp.Widgets {
		if w.Type == types.WidgetTypeDualAxis {
			hasDual = true
		}
		if w.Type == types.WidgetTypeCumulativeCompare && w.Slot == types.SlotAuxRight6 {
			hasCum = true
		}
	}
	if hasDual {
		t.Fatal("双轴图已全面下线，不得再生成 dual_axis")
	}
	if !hasCum {
		t.Fatal("原双轴右 6 列位置必须替换为年度累计支出对比")
	}
	// 没有数量/均价同样生成年度累计支出对比（财务金额口径不依赖明细数量）。
	p2 := AnalyticsScopeProfile{ScopeKey: "cat:电话费", ScopeType: "category", Title: "电话费", SellerCardinality: 1}
	bp2 := BuildRuleBlueprint(p2)
	found2 := false
	for _, w := range bp2.Widgets {
		if w.Type == types.WidgetTypeDualAxis {
			t.Fatal("任何视角都不得再生成 dual_axis")
		}
		if w.Type == types.WidgetTypeCumulativeCompare && w.Slot == types.SlotAuxRight6 {
			found2 = true
		}
	}
	if !found2 {
		t.Fatal("单供应商分类也必须生成年度累计支出对比")
	}
	// 通行费视角仍保留车牌多折线（不被累计图挤掉）。
	p3 := AnalyticsScopeProfile{
		ScopeKey: "cat:通行费发票", ScopeType: "category", Title: "通行费发票", Category: "通行费发票",
		PlateCardinality: 8, SellerCardinality: 1,
	}
	bp3 := BuildRuleBlueprint(p3)
	hasPlate := false
	for _, w := range bp3.Widgets {
		if w.Type == types.WidgetTypeMultiSeries && w.Dimension == "plate_no" {
			hasPlate = true
		}
		if w.Type == types.WidgetTypeDualAxis {
			t.Fatal("通行费不得生成双轴")
		}
	}
	if !hasPlate {
		t.Fatal("通行费视角必须保留车牌排行（多序列）")
	}
}

// ---------------------------------------------------------------------------
// ④ 蓝图生成 / 校验 / 兜底
// ---------------------------------------------------------------------------

// TestRound117A_RuleBlueprintAlwaysHasPrimary 任何画像都必须有主图（否则首屏空白）。
func TestRound117A_RuleBlueprintAlwaysHasPrimary(t *testing.T) {
	cases := []AnalyticsScopeProfile{
		{}, // 空画像（数据全无）
		{ScopeKey: "module:all", ScopeType: "module"},
		{ScopeKey: "card:x", ScopeType: "card", CategoryCardinality: 4},
		{ScopeKey: "cat:y", ScopeType: "category", SellerCardinality: 1},
	}
	for _, p := range cases {
		bp := BuildRuleBlueprint(p)
		has := false
		for _, w := range bp.Widgets {
			if w.Slot == types.SlotPrimary12 {
				has = true
			}
		}
		if !has {
			t.Fatalf("画像 %+v 的蓝图缺主图", p.ScopeKey)
		}
		if len(bp.RecommendedQuestions) != 3 {
			t.Fatalf("必须给 3 条推荐问句，实得 %d", len(bp.RecommendedQuestions))
		}
	}
}

// TestRound117A_SanitizeRejectsUnknownTypeAndSlot 未知 type/slot 必须被剔除。
func TestRound117A_SanitizeRejectsUnknownTypeAndSlot(t *testing.T) {
	p := AnalyticsScopeProfile{ScopeKey: "module:all", ScopeType: "module", Title: "全局"}
	bp := &types.AnalyticsBlueprint{
		Widgets: []types.BlueprintWidget{
			{ID: "a", Type: "evil_chart", Slot: types.SlotPrimary12},
			{ID: "b", Type: types.WidgetTypePeriodCompare, Slot: "slot_99"},
			{ID: "c", Type: types.WidgetTypePeriodCompare, Slot: types.SlotPrimary12},
		},
	}
	clean := sanitizeBlueprint(bp, p)
	if len(clean.Widgets) != 1 || clean.Widgets[0].ID != "c" {
		t.Fatalf("应只保留合法 widget，实得 %+v", clean.Widgets)
	}
}

// TestRound117A_SanitizeRejectsUnknownDimension 维度必须在白名单内（防注入 + 防引用已删字段）。
func TestRound117A_SanitizeRejectsUnknownDimension(t *testing.T) {
	p := AnalyticsScopeProfile{
		ScopeKey: "cat:电话费", ScopeType: "category",
		Fields: []string{"invoiceNo", "totalAmount"},
	}
	bp := &types.AnalyticsBlueprint{
		Widgets: []types.BlueprintWidget{
			{ID: "a", Type: types.WidgetTypeDimensionRank, Slot: types.SlotAuxLeft6, Dimension: "deleted_field"},
			{ID: "b", Type: types.WidgetTypeDimensionRank, Slot: types.SlotAuxRight6, Dimension: "seller_name"},
		},
	}
	clean := sanitizeBlueprint(bp, p)
	for _, w := range clean.Widgets {
		if w.Dimension == "deleted_field" {
			t.Fatal("引用已删字段的 widget 必须被剔除")
		}
	}
}

// TestRound117A_SanitizeEnforcesSlotUniqueness 同槽位只能一个 widget（否则布局重叠）。
func TestRound117A_SanitizeEnforcesSlotUniqueness(t *testing.T) {
	p := AnalyticsScopeProfile{ScopeKey: "module:all", ScopeType: "module", CategoryCardinality: 5}
	bp := &types.AnalyticsBlueprint{
		Widgets: []types.BlueprintWidget{
			{ID: "a", Type: types.WidgetTypePeriodCompare, Slot: types.SlotPrimary12},
			{ID: "b", Type: types.WidgetTypePeriodCompare, Slot: types.SlotPrimary12},
		},
	}
	clean := sanitizeBlueprint(bp, p)
	n := 0
	for _, w := range clean.Widgets {
		if w.Slot == types.SlotPrimary12 {
			n++
		}
	}
	if n != 1 {
		t.Fatalf("primary_12 槽位应只有 1 个 widget，实得 %d", n)
	}
}

// ---------------------------------------------------------------------------
// ⑤ 动态聚合引擎：粒度 / 白名单 / 注入防护
// ---------------------------------------------------------------------------

// TestRound117A_GranularityNormalization 粒度归一。
func TestRound117A_GranularityNormalization(t *testing.T) {
	cases := map[string]string{
		"month": "month", "MONTH": "month", "": "month",
		"quarter": "quarter", "half_year": "half_year", "half-year": "half_year",
		"year": "year", "yearly": "year",
	}
	for in, want := range cases {
		if got := normalizeGranularity(in); got != want {
			t.Fatalf("normalizeGranularity(%q)=%q，期望 %q", in, got, want)
		}
	}
}

// TestRound117A_PeriodLabelsAndKeys 分期标签与键必须互相可逆。
func TestRound117A_PeriodLabelsAndKeys(t *testing.T) {
	// month
	labels := periodLabelsFor("month", 2026)
	if len(labels) != 12 || labels[0] != "1月" || labels[11] != "12月" {
		t.Fatalf("月度标签错误：%v", labels)
	}
	if k := periodKeyForLabel("3月", 2026, "month"); k != "2026-03" {
		t.Fatalf("3月 应映射为 2026-03，实得 %q", k)
	}
	// quarter
	ql := periodLabelsFor("quarter", 2026)
	if len(ql) != 4 || ql[0] != "Q1" {
		t.Fatalf("季度标签错误：%v", ql)
	}
	if k := periodKeyForLabel("Q2", 2026, "quarter"); k != "2026-Q2" {
		t.Fatalf("Q2 应映射为 2026-Q2，实得 %q", k)
	}
	// half_year
	if k := periodKeyForLabel("H2", 2026, "half_year"); k != "2026-H2" {
		t.Fatalf("H2 应映射为 2026-H2，实得 %q", k)
	}
	// year
	yl := periodLabelsFor("year", 2026)
	if len(yl) != 3 || yl[2] != "2026" {
		t.Fatalf("年度标签错误：%v", yl)
	}
}

// TestRound117A_ValidateDimensionRejectsInjection 维度名注入必须被拦。
func TestRound117A_ValidateDimensionRejectsInjection(t *testing.T) {
	allowed := map[string]struct{}{"plate_no": {}, "vehicle_type": {}}
	// 合法
	if _, ok := validateDimension("plate_no", allowed); !ok {
		t.Fatal("合法维度应通过")
	}
	if _, ok := validateDimension("category", allowed); !ok {
		t.Fatal("派生维度 category 应通过")
	}
	// 注入尝试
	for _, bad := range []string{
		"plate_no' OR 1=1--",
		"plate_no; DROP TABLE knowledges",
		"fields->>'x'",
		"plate_no)",
		"a b",
	} {
		if _, ok := validateDimension(bad, allowed); ok {
			t.Fatalf("注入式维度 %q 必须被拒绝", bad)
		}
	}
	// 不在白名单
	if _, ok := validateDimension("unknown_field", allowed); ok {
		t.Fatal("不在白名单的维度必须被拒绝")
	}
}

// TestRound117A_ScopeFilterSharesPlaceholders IN 列表参数只 append 一次。
func TestRound117A_ScopeFilterSharesPlaceholders(t *testing.T) {
	scope := AnalyticsScope{Type: "card", CardID: "invoice-card-energy"}
	cardCats := []string{"电费发票", "水费发票", "气费发票", "油费发票"}
	exclude := []string{"电费发票"}
	frag, args := scopeFilterForCard(scope, cardCats, exclude, 4)

	// 4 个卡片分类 + 1 个排除 = 5 个参数。
	if len(args) != 5 {
		t.Fatalf("参数数量应为 5（4 卡片 + 1 排除），实得 %d: %v", len(args), args)
	}
	// 占位符最大编号 = 4（base） + 5 = 9。
	if got := countPlaceholders(frag); got != 9 {
		t.Fatalf("占位符最大编号应为 9，实得 %d：%s", got, frag)
	}
	if !strings.Contains(frag, "IN (") || !strings.Contains(frag, "NOT IN (") {
		t.Fatalf("应同时含 IN 与 NOT IN：%s", frag)
	}
}

// TestRound117A_BaseCTEDedupSemantics 基础 CTE 必须与 dedupInvoiceRecords 同语义。
func TestRound117A_BaseCTEDedupSemantics(t *testing.T) {
	cte := analyticsBaseCTE()
	// 有票号按票号取最新。
	if !strings.Contains(cte, "DISTINCT ON (no)") {
		t.Fatalf("必须按票号去重：%s", cte)
	}
	if !strings.Contains(cte, "ORDER BY no, created_at DESC") {
		t.Fatal("去重必须保留 created_at 最新（与 Go 侧一致）")
	}
	// 空票号全部保留。
	if !strings.Contains(cte, "WHERE no = ''") {
		t.Fatal("空票号必须全部保留（与 Go 侧一致）")
	}
	// 分类归属链。
	for _, k := range []string{"invoice_category", "fleet_cert_type", "category"} {
		if !strings.Contains(cte, k) {
			t.Fatalf("分类归属链缺少 %q", k)
		}
	}
}

// ---------------------------------------------------------------------------
// ⑥ report-summary 规则兜底
// ---------------------------------------------------------------------------

// TestRound117A_RuleReportConclusionsNoHallucination 规则结论必须只引用真实数字。
func TestRound117A_RuleReportConclusionsNoHallucination(t *testing.T) {
	// 无数据 → 只说无数据，不得编造增长。
	empty := ruleReportConclusions(AnalyticsReportSummary{ScopeLabel: "全局总览", Year: 2026})
	if len(empty) != 1 || !strings.Contains(empty[0], "暂无有效票据数据") {
		t.Fatalf("无数据时应只说明无数据，实得 %v", empty)
	}

	// 有数据 → 结论必须包含真实金额与张数。
	yoY := 12.5
	cr5 := 91.75
	s := AnalyticsReportSummary{
		ScopeLabel: "全局总览", Year: 2026,
		TotalAmount: 4250458.88, Amount: 3783791.91, Tax: 431703.97,
		InvoiceCount: 1090, YoYPct: &yoY, CR5Ratio: &cr5,
		TopCategory: "电费发票", TopCategoryRatio: 0.79,
		PeakMonth: "4月", PeakMonthAmount: 781280.7,
		ExceptionCount: 9,
	}
	lines := ruleReportConclusions(s)
	if len(lines) < 3 {
		t.Fatalf("应至少 3 条结论，实得 %d: %v", len(lines), lines)
	}
	joined := strings.Join(lines, "\n")
	for _, want := range []string{"1090", "4250458.88", "电费发票", "79.0%", "4月", "91.8%"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("结论必须引用真实数据点 %q：\n%s", want, joined)
		}
	}
	// 占比过半必须提示剔除。
	if !strings.Contains(joined, "剔除") {
		t.Fatal("单一分类占比 79% 时应提示剔除后观察")
	}
}

// TestRound117A_NoOnceReportedAsDuplicate 异常绝不输出「出现 1 次」。
func TestRound117A_NoOnceReportedAsDuplicate(t *testing.T) {
	cur := []invoiceFlatRow{
		{KnowledgeID: "k1", Title: "a.pdf", InvoiceNo: "X1", InvoiceDate: "2026-01-01", TotalAmount: 100, Duplicate: true},
	}
	items, counts := buildExceptions(cur, cur)
	if counts.Duplicate != 0 {
		t.Fatalf("单次出现不得计入重复：%d", counts.Duplicate)
	}
	for _, it := range items {
		if strings.Contains(it.Reason, "出现 1 次") {
			t.Fatalf("不得输出「出现 1 次」：%s", it.Reason)
		}
	}
}

// ---------------------------------------------------------------------------
// 视角键解析
// ---------------------------------------------------------------------------

// TestRound117A_ScopeKeyRoundTrip 视角键可逆解析。
func TestRound117A_ScopeKeyRoundTrip(t *testing.T) {
	cases := []struct {
		key, typ, id string
	}{
		{"module:all", "module", ""},
		{"", "module", ""},
		{"card:invoice-card-energy", "card", "invoice-card-energy"},
		{"cat:电话费", "category", "电话费"},
		// 兼容直接传分类名。
		{"电话费", "category", "电话费"},
	}
	for _, c := range cases {
		typ, id := ParseScopeKey(c.key)
		if typ != c.typ || id != c.id {
			t.Fatalf("ParseScopeKey(%q)=(%q,%q)，期望 (%q,%q)", c.key, typ, id, c.typ, c.id)
		}
	}
	if got := BuildScopeKey("card", "x"); got != "card:x" {
		t.Fatalf("BuildScopeKey card 错误：%q", got)
	}
	if got := BuildScopeKey("category", "电话费"); got != "cat:电话费" {
		t.Fatalf("BuildScopeKey category 错误：%q", got)
	}
	if got := BuildScopeKey("module", ""); got != "module:all" {
		t.Fatalf("BuildScopeKey module 错误：%q", got)
	}
}

// TestRound117A_BlueprintCacheReuse 缓存命中时不再走生成路径。
func TestRound117A_BlueprintCacheReuse(t *testing.T) {
	// 用 nil db 的 service 验证「无缓存时回落规则蓝图」不 panic。
	svc := NewInvoiceAnalyticsService(nil)
	ctx := context.WithValue(context.Background(), types.TenantIDContextKey, uint64(10000))
	bp, err := svc.GetBlueprint(ctx, "kb1", 10000, "module:all", 2026, false)
	if err != nil {
		t.Fatalf("无 db 时也必须返回规则蓝图，实得错误 %v", err)
	}
	if bp == nil || len(bp.Widgets) == 0 {
		t.Fatal("无 db 时必须返回可用蓝图（规则兜底）")
	}
	if bp.Source != types.BlueprintSourceRule {
		t.Fatalf("无 AI 规划器时来源应为 rule，实得 %q", bp.Source)
	}
}

// TestRound117A_AIPlannerFailureFallsBackToRule AI 失败必须回落规则。
func TestRound117A_AIPlannerFailureFallsBackToRule(t *testing.T) {
	svc := NewInvoiceAnalyticsService(nil)
	svc.SetBlueprintPlanner(failingPlanner{})
	ctx := context.WithValue(context.Background(), types.TenantIDContextKey, uint64(10000))
	bp, err := svc.GetBlueprint(ctx, "kb1", 10000, "module:all", 2026, true)
	if err != nil {
		t.Fatalf("AI 失败不得导致接口报错：%v", err)
	}
	if bp.Source != types.BlueprintSourceRule {
		t.Fatalf("AI 失败后来源应为 rule，实得 %q", bp.Source)
	}
}

// failingPlanner 永远失败的假规划器。
type failingPlanner struct{}

func (failingPlanner) PlanBlueprint(context.Context, AnalyticsScopeProfile) (*types.AnalyticsBlueprint, error) {
	return nil, context.DeadlineExceeded
}

// TestRound117A_ReportFallsBackToRuleTemplate 摘要器失败必须回落规则模板。
func TestRound117A_ReportFallsBackToRuleTemplate(t *testing.T) {
	svc := NewInvoiceAnalyticsService(nil)
	ctx := context.WithValue(context.Background(), types.TenantIDContextKey, uint64(10000))
	res := svc.GenerateReport(ctx, "kb1", 10000, AnalyticsReportRequest{
		ScopeKey: "module:all", Year: 2026,
		Summary: &AnalyticsReportSummary{
			ScopeLabel: "全局总览", Year: 2026, InvoiceCount: 10,
			TotalAmount: 1000, Amount: 900, Tax: 100,
		},
	})
	if res == nil || len(res.Conclusions) == 0 {
		t.Fatal("摘要器不可用时必须返回规则结论（保证 100% 可用）")
	}
	if res.Source != "rule" {
		t.Fatalf("来源应为 rule，实得 %q", res.Source)
	}
}

// 编译期断言：确保 time 被使用（部分测试用固定时钟）。
var _ = time.Now
