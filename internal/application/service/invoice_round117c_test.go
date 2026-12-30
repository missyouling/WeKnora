// 第 117-C 轮门禁：AI 问数 + 蓝图缓存 + 固定卡片的契约单测。
//
// 覆盖指令要求的 3 组：
//  ① `GetBlueprint` 缓存命中仅走结构校验，绝不因「最小画像」误删辅助积木；
//  ② `validateDimension` 在扁平 CTE（cat/seller/plate/tax_rate/fields）下语法合法，
//     且注入串一律被白名单挡住；
//  ③ `/analytics/ask` 的规则兜底、白名单校验与结论文案（零 NaN）全覆盖。
//
// 说明：这三组全部是**纯函数**测试（不需要数据库）。
// 维度聚合的真实 SQL 只在 PostgreSQL 上成立（jsonb），
// 真机验证放在 d117c.mjs 的断言 2 里，避免在 sqlite 上跑出假失败。
package service

import (
	"strings"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
)

// fullProfile 是「画像完整」的视角（真实数据形态）。
func fullProfile() AnalyticsScopeProfile {
	return AnalyticsScopeProfile{
		ScopeKey: "module:all", ScopeType: "module", Title: "全局总览",
		Fields:             []string{"category", "seller_name", "plate_no", "tax_rate", "plate_no"},
		HasItemsQuantity:   true,
		CategoryCardinality: 9,
		SellerCardinality:   30,
		PlateCardinality:    12,
		InvoiceCount:        1086,
	}
}

// minimalProfile 是缓存命中路径用的「最小画像」：只有视角与字段名，
// 基数/量价全部为 0/false（这正是 117-A 误删辅助位的根因）。
func minimalProfile() AnalyticsScopeProfile {
	return AnalyticsScopeProfile{
		ScopeKey: "module:all", ScopeType: "module", Title: "全局总览",
		Fields: []string{"category", "seller_name", "plate_no", "tax_rate"},
	}
}

func auxCount(bp *types.AnalyticsBlueprint) int {
	n := 0
	for _, w := range bp.Widgets {
		if w.Slot == types.SlotAuxLeft6 || w.Slot == types.SlotAuxRight6 {
			n++
		}
	}
	return n
}

// ---------------------------------------------------------------------------
// ① 蓝图缓存命中不得降级
// ---------------------------------------------------------------------------

func TestRound117C_BlueprintCacheHitPreservesAuxWidgets(t *testing.T) {
	// 三份独立实例：sanitize 会原地改写传入的蓝图，共用一份会互相污染。
	origin := BuildRuleBlueprint(fullProfile())
	want := auxCount(&origin)
	if want < 2 {
		t.Fatalf("完整画像下辅助位应有 2 个，实际 %d（规则生成器本身有问题）", want)
	}

	// 结构校验（缓存命中路径）：辅助位必须原样保留。
	cached := BuildRuleBlueprint(fullProfile())
	structural := sanitizeBlueprintStructural(&cached, minimalProfile())
	if got := auxCount(structural); got != want {
		t.Fatalf("缓存命中路径误删辅助位：期望 %d 个，实际 %d 个：%+v", want, got, structural.Widgets)
	}

	// 严格校验（生成 / PUT 路径）在最小画像下确实会裁剪 —— 这正是两者必须分开的原因。
	strictBase := BuildRuleBlueprint(fullProfile())
	strict := sanitizeBlueprint(&strictBase, minimalProfile())
	if got := auxCount(strict); got >= want {
		t.Fatalf("严格校验在最小画像下应裁掉辅助位（期望 < %d，实际 %d）：%+v",
			want, got, strict.Widgets)
	}

	// 缓存命中仍必须保住主图与联动表（骨架不能丢）。
	if len(structural.Widgets) < 2 {
		t.Fatalf("缓存命中后积木数 %d，骨架丢失", len(structural.Widgets))
	}
	var hasPrimary, hasTable bool
	for _, w := range structural.Widgets {
		if w.Slot == types.SlotPrimary12 {
			hasPrimary = true
		}
		if w.Type == types.WidgetTypeLinkedTable {
			hasTable = true
		}
	}
	if !hasPrimary || !hasTable {
		t.Fatalf("缓存命中后必须保留主图与联动表（primary=%v table=%v）", hasPrimary, hasTable)
	}
}

func TestRound117C_StructuralSanitizeStillRejectsUnknownType(t *testing.T) {
	bp := &types.AnalyticsBlueprint{
		ScopeKey: "module:all", ScopeType: "module", Title: "全局总览",
		Widgets: []types.BlueprintWidget{
			{ID: "ok", Type: types.WidgetTypePeriodCompare, Slot: types.SlotPrimary12},
			{ID: "bad", Type: "freeform_chart", Slot: types.SlotAuxLeft6},
			{ID: "bad_slot", Type: types.WidgetTypeDimensionRank, Slot: "somewhere_else"},
		},
	}
	clean := sanitizeBlueprintStructural(bp, minimalProfile())
	for _, w := range clean.Widgets {
		if w.Type == "freeform_chart" {
			t.Fatal("结构校验仍必须拒绝未知积木类型（前端无法渲染）")
		}
		if w.Slot != types.SlotPrimary12 && w.Slot != types.SlotTable12 &&
			w.Slot != types.SlotAuxLeft6 && w.Slot != types.SlotAuxRight6 {
			t.Fatalf("结构校验仍必须拒绝非法槽位：%s", w.Slot)
		}
	}
}

// ---------------------------------------------------------------------------
// ② 维度表达式必须在扁平 CTE 上成立
// ---------------------------------------------------------------------------

func TestRound117C_ValidateDimensionUsesFlatCTEColumns(t *testing.T) {
	allowed := map[string]struct{}{}
	for _, f := range fullProfile().Fields {
		allowed[f] = struct{}{}
	}
	cases := map[string]string{
		"category":    "cat",
		"seller_name": "seller",
		"plate_no":    "plate",
		"tax_rate":    "tax_rate",
	}
	for dim, col := range cases {
		expr, ok := validateDimension(dim, allowed)
		if !ok {
			t.Fatalf("系统维度 %s 必须合法", dim)
		}
		// 117-A 的旧实现引用 k.* / inv->*，而维度聚合的输入是扁平 CTE dedup，
		// 真机报 `missing FROM-clause entry for table "k"`。这里锁死只许用 CTE 列。
		for _, banned := range []string{"inv->", "inv ->", "k.", "knowledges"} {
			if strings.Contains(expr, banned) {
				t.Fatalf("维度 %s 的表达式不得引用 %q（扁平 CTE 里不存在）：%s", dim, banned, expr)
			}
		}
		if !strings.Contains(expr, col) {
			t.Fatalf("维度 %s 的表达式必须基于列 %s：%s", dim, col, expr)
		}
	}
}

func TestRound117C_ValidateDimensionCustomFieldViaFieldsColumn(t *testing.T) {
	allowed := map[string]struct{}{"plate_no": {}, "usage_kwh": {}}
	expr, ok := validateDimension("usage_kwh", allowed)
	if !ok {
		t.Fatal("白名单内的自定义字段必须可用")
	}
	if !strings.Contains(expr, "fields->>") {
		t.Fatalf("自定义字段必须通过扁平化的 fields 列取值：%s", expr)
	}
	if strings.Contains(expr, "inv->") {
		t.Fatalf("不得再引用原始 inv 别名：%s", expr)
	}
}

func TestRound117C_ValidateDimensionRejectsInjection(t *testing.T) {
	allowed := map[string]struct{}{"plate_no": {}, "usage_kwh": {}}
	bad := []string{
		"plate_no'; DROP TABLE invoices; --",
		"fields->>'x'",
		"1=1",
		"invoices.secret",
		"unknown_field",
		"",
		"-1",
	}
	for _, dim := range bad {
		if expr, ok := validateDimension(dim, allowed); ok {
			t.Fatalf("注入/非法维度 %q 必须被拒绝，却返回 %s", dim, expr)
		}
	}
}

// ---------------------------------------------------------------------------
// ③ AI 问数：规则兜底 / 白名单 / 结论
// ---------------------------------------------------------------------------

func TestRound117C_AskRuleRouterCoverage(t *testing.T) {
	p := fullProfile()
	cases := []struct {
		question string
		wantType string
	}{
		{"今年各季度费用走势如何", types.WidgetTypePeriodCompare},
		{"按月看支出趋势和同比", types.WidgetTypePeriodCompare},
		{"各车牌的通行费对比", types.WidgetTypeMultiSeries},
		{"哪个供应商花得最多", types.WidgetTypeDimensionRank},
		{"供应商集中度怎么样", types.WidgetTypeDimensionRank},
		{"分类占比结构", types.WidgetTypeBreakdownDonut},
		{"税率构成是什么样", types.WidgetTypeBreakdownDonut},
		{"年度累计支出对比如何", types.WidgetTypeCumulativeCompare},
		{"列一下本月明细清单", types.WidgetTypeLinkedTable},
	}
	for _, c := range cases {
		spec := RuleWidgetSpecForQuestion(c.question, p, "month")
		if spec.Type != c.wantType {
			t.Fatalf("问题 %q 应路由到 %s，实际 %s", c.question, c.wantType, spec.Type)
		}
		// 路由结果必须能过结构校验（否则等于把非法 spec 送进聚合引擎）。
		clean := normalizeAskSpec(&spec, p)
		if clean.Type == "" {
			t.Fatalf("问题 %q 的路由结果未通过校验：%+v", c.question, spec)
		}
		if clean.Slot != types.SlotPrimary12 {
			t.Fatalf("问数积木槽位必须是 primary_12，实际 %s", clean.Slot)
		}
	}
}

func TestRound117C_AskRuleRouterDetectsGranularity(t *testing.T) {
	p := fullProfile()
	cases := map[string]string{
		"按季度看支出":  "quarter",
		"上下半年对比":  "half_year",
		"逐年支出变化":  "year",
		"这个月花了多少": "month",
	}
	for q, want := range cases {
		if got := RuleWidgetSpecForQuestion(q, p, "month").Granularity; got != want {
			t.Fatalf("问题 %q 的粒度应为 %s，实际 %s", q, want, got)
		}
	}
}

func TestRound117C_AskRuleRouterFallsBackWhenDimensionUnusable(t *testing.T) {
	// 电话费场景：单供应商 + 无车牌 + 无量价 → 不能产出排行/多序列/双轴。
	p := AnalyticsScopeProfile{
		ScopeKey: "cat:电话费", ScopeType: "category", Title: "电话费",
		Category: "电话费", CategoryCardinality: 1, SellerCardinality: 1,
		PlateCardinality: 0, InvoiceCount: 1,
		Fields: []string{"category", "seller_name", "tax_rate"},
	}
	for _, q := range []string{"供应商排名", "车牌走势", "电量与单价对比"} {
		spec := RuleWidgetSpecForQuestion(q, p, "month")
		if spec.Type == types.WidgetTypeDimensionRank || spec.Type == types.WidgetTypeMultiSeries {
			t.Fatalf("问题 %q 在基数不足的视角下不应产出 %s（会得到空图）", q, spec.Type)
		}
	}
}

func TestRound117C_AskSpecWhitelistRejectsUnknown(t *testing.T) {
	p := fullProfile()
	bad := []*types.BlueprintWidget{
		{ID: "x", Type: "sql_passthrough"},
		{ID: "y", Type: types.WidgetTypeDimensionRank, Dimension: "secret_column"},
		{ID: "z", Type: types.WidgetTypeDimensionRank, Dimension: "x'; DROP TABLE t; --"},
	}
	for _, spec := range bad {
		if clean := normalizeAskSpec(spec, p); clean.Type != "" {
			t.Fatalf("非法 spec 必须被拒绝：%+v", spec)
		}
	}
	// 合法 spec 会被补齐槽位/topN/默认维度。
	ok := normalizeAskSpec(&types.BlueprintWidget{
		ID: "ok", Type: types.WidgetTypeDimensionRank, Dimension: "seller_name", TopN: 999,
	}, p)
	if ok.Type == "" || ok.Slot != types.SlotPrimary12 || ok.TopN != 20 {
		t.Fatalf("合法 spec 归一化结果异常：%+v", ok)
	}
}

func TestRound117C_AskAnswerSummaryNeverNaN(t *testing.T) {
	mean := 100.0
	cr5 := 87.5
	cases := []struct {
		name string
		spec types.BlueprintWidget
		data AnalyticsWidgetData
	}{
		{
			name: "分期有数据",
			spec: types.BlueprintWidget{Type: types.WidgetTypePeriodCompare},
			data: AnalyticsWidgetData{
				Labels: []string{"1月", "2月"}, Current: []float64{120.5, 0},
				Previous: []float64{100, 0}, MeanValue: &mean,
			},
		},
		{
			name: "分期全零",
			spec: types.BlueprintWidget{Type: types.WidgetTypePeriodCompare},
			data: AnalyticsWidgetData{Labels: []string{"1月"}, Current: []float64{0}},
		},
		{
			name: "排行",
			spec: types.BlueprintWidget{Type: types.WidgetTypeDimensionRank},
			data: AnalyticsWidgetData{
				RankItems: []AnalyticsRankItem{{Name: "国网璧山供电", Amount: 1000, Ratio: 42.5, Count: 3}},
				CR5Ratio:  &cr5,
			},
		},
		{
			name: "构成",
			spec: types.BlueprintWidget{Type: types.WidgetTypeBreakdownDonut},
			data: AnalyticsWidgetData{Breakdown: []AnalyticsRankItem{
				{Name: "电费发票", Amount: 100, Ratio: 60}, {Name: "油费发票", Amount: 60, Ratio: 40},
			}},
		},
		{
			name: "年度累计",
			spec: types.BlueprintWidget{Type: types.WidgetTypeCumulativeCompare},
			data: AnalyticsWidgetData{
				Labels:      []string{"1月", "2月", "3月"},
				CumCurrent:  []*float64{fp117c(100), fp117c(250), nil},
				CumPrevious: []*float64{fp117c(90), fp117c(220), fp117c(300)},
				CumDelta:    []*float64{fp117c(10), fp117c(30), nil},
				CumYoyPct:   []*float64{fp117c(11.1), fp117c(13.6), nil},
			},
		},
		{
			name: "多序列",
			spec: types.BlueprintWidget{Type: types.WidgetTypeMultiSeries},
			data: AnalyticsWidgetData{Series: []AnalyticsSeries{
				{Name: "渝ADH6307", Values: []float64{10, 20}},
				{Name: "渝C81022", Values: []float64{5, 5}},
			}},
		},
		{
			name: "空数据",
			spec: types.BlueprintWidget{Type: types.WidgetTypeLinkedTable},
			data: AnalyticsWidgetData{},
		},
	}
	for _, c := range cases {
		got := askAnswerSummary(c.spec, c.data, fullProfile(), "month", "total")
		if strings.TrimSpace(got) == "" {
			t.Fatalf("[%s] 结论不得为空", c.name)
		}
		for _, banned := range []string{"NaN", "Inf", "+Inf", "-Inf", "null"} {
			if strings.Contains(got, banned) {
				t.Fatalf("[%s] 结论里出现 %q：%s", c.name, banned, got)
			}
		}
		if !strings.HasSuffix(got, "。") {
			t.Fatalf("[%s] 结论应以句号结尾：%s", c.name, got)
		}
	}
}

func TestRound117C_AskTitleMatchesType(t *testing.T) {
	cases := map[string]string{
		types.WidgetTypePeriodCompare:  "分期支出与同比",
		types.WidgetTypeMultiSeries:    "多对象分期走势",
		types.WidgetTypeCumulativeCompare: "年度累计支出对比",
		types.WidgetTypeLinkedTable:    "明细清单",
		types.WidgetTypeBreakdownDonut: "支出构成",
	}
	for typ, want := range cases {
		if got := askTitleOf(types.BlueprintWidget{Type: typ}); got != want {
			t.Fatalf("类型 %s 的标题应为 %q，实际 %q", typ, want, got)
		}
	}
	if got := askTitleOf(types.BlueprintWidget{
		Type: types.WidgetTypeDimensionRank, Dimension: "seller_name",
	}); got != "供应商支出排行" {
		t.Fatalf("供应商排行的标题应为「供应商支出排行」，实际 %q", got)
	}
}

// ---------------------------------------------------------------------------
// ④ 固定卡片归一化
// ---------------------------------------------------------------------------

func TestRound117C_PinnedWidgetsNormalized(t *testing.T) {
	p := fullProfile()
	in := []types.BlueprintWidget{
		{ID: "a", Type: types.WidgetTypePeriodCompare, Slot: types.SlotPrimary12},
		{ID: "a", Type: types.WidgetTypePeriodCompare}, // 重复 id → 丢弃
		{ID: "b", Type: "freeform"},                    // 未知类型 → 丢弃
		{ID: "c", Type: types.WidgetTypeDimensionRank, Dimension: "secret"}, // 未知维度 → 丢弃
		{ID: "", Type: types.WidgetTypeDimensionRank, Dimension: "category"}, // 缺 id → 丢弃
		{ID: "d", Type: types.WidgetTypeDimensionRank, Dimension: "category", TopN: 99},
	}
	out := normalizePinnedWidgets(in, p)
	if len(out) != 2 {
		t.Fatalf("归一化后应剩 2 条，实际 %d：%+v", len(out), out)
	}
	for _, w := range out {
		if w.Slot != types.SlotAuxLeft6 {
			t.Fatalf("固定卡片槽位应统一为 aux_left_6，实际 %s", w.Slot)
		}
		if w.TopN > 20 {
			t.Fatalf("TopN 必须收敛到 20 以内，实际 %d", w.TopN)
		}
	}
	if normalizePinnedWidgets(nil, p) != nil {
		t.Fatal("空输入应返回 nil（前端据此渲染「无固定卡片」）")
	}
}
func fp117c(v float64) *float64 { return &v }
