// 第 117-B5 轮 Go 单测：未归类根治 + 多期间精准问数 + 三态回答。
//
// 覆盖（对应交付指令 §一 的 2 个 P0）：
//  ① 视角树不再产出「未归类」胶囊，孤儿分类并入「其它票据」且总额守恒
//  ② 多期间解析（「4月和5月」「一季度和二季度」「4月到6月」）
//  ③ display_mode 三态（text / table / chart）与结构契约
//  ④ 润色结果的数字一致性校验（模型不得改数字）
//
// 本文件只做**不依赖数据库**的断言（纯函数 / 源码契约）。
// 真库数值由 `scripts/b5verify.sh` 的 psql 取证与 d117b5 真机验收覆盖。
package service

import (
	"strings"
	"testing"
)

// ---------------------------------------------------------------------------
// ① 未归类胶囊根治
// ---------------------------------------------------------------------------

// TestRound117B5_NoUnassignedPill 锁定「视角树不再产生未归类节点」。
//
// 真库取证（2026）：9 个分类值不在 fleet_categories 字典里 ——
// 「其它发票」65 张 / 181,266.35 元、「水电发票」1,393,316.66 元等，
// 它们被旧实现塞进 card:unassigned，于是顶部多出一个业务页里根本没有的
// 「未归类 18.1万」胶囊。
func TestRound117B5_NoUnassignedPill(t *testing.T) {
	src := mustReadFile(t, "invoice_analytics_v2_scopes.go")

	if strings.Contains(src, `Label: "未归类"`) {
		t.Fatal("视角树不得再产出「未归类」胶囊（孤儿分类应并入「其它票据」）")
	}
	if !strings.Contains(src, "func indexOfFallbackCard") {
		t.Fatal("必须有「兜底卡片」定位函数")
	}
	if !strings.Contains(src, "orphanTotal") || !strings.Contains(src, "orphanCount") {
		t.Fatal("必须把孤儿分类的金额与张数累加后并入兜底卡片")
	}
	// 并入后必须更新占比，否则卡片金额变了而占比还是旧值。
	if !strings.Contains(src, "cardNodes[i].Ratio = cardNodes[i].TotalAmount / grand") {
		t.Fatal("并入孤儿金额后必须重算卡片占比")
	}
	// 旧的无用判定函数必须移除（它只服务「未归类沉底」这一已删除逻辑）。
	if strings.Contains(src, "func isUnassignedCard") {
		t.Fatal("isUnassignedCard 已无调用点，必须删除（死代码）")
	}
}

// TestRound117B5_OrphanGoesToOtherCard 锁定兜底卡片的匹配顺序。
//
// 不写死 `invoice-card-misc`：卡片 id 是租户数据，换租户/重建字典就会变。
// 语义匹配（名字含「其它/其他」）更稳，最后才退到「最后一个非历史记录卡片」。
func TestRound117B5_OrphanGoesToOtherCard(t *testing.T) {
	src := mustReadFile(t, "invoice_analytics_v2_scopes.go")
	if !strings.Contains(src, `strings.Contains(n.Label, "其它")`) {
		t.Fatal("兜底卡片必须优先按「其它」语义匹配")
	}
	// 退路：遍历 `nodes` 并排除「历史记录」。
	if !strings.Contains(src, `strings.Contains(nodes[i].Label, "历史")`) {
		t.Fatal("退路必须排除「历史记录」卡片（它不是业务卡片）")
	}
	// 与 cardCaseExpr 的 SQL 兜底同源：两处都归「其它票据」，口径才一致。
	widgetsSrc := mustReadFile(t, "invoice_analytics_v2_widgets.go")
	if !strings.Contains(widgetsSrc, "fallbackKey") {
		t.Fatal("cardCaseExpr 必须也有兜底卡片（与视角树同一套归属）")
	}
}

// ---------------------------------------------------------------------------
// ② 多期间解析
// ---------------------------------------------------------------------------

func TestRound117B5_ParseMultipleMonths(t *testing.T) {
	cases := []struct {
		q        string
		wantSpan [][2]int // 期望的 (from,to) 序列
		wantList bool
	}{
		// 指令点名的核心用例：两个月求和。
		// 「和」是并列连接词 → 两个离散点，各自成段（table 形态要逐月列出）。
		{"2026年4月和5月的总共税额是多少", [][2]int{{4, 4}, {5, 5}}, false},
		// 顿号同理。
		{"4月、5月的税额", [][2]int{{4, 4}, {5, 5}}, false},
		// 非相邻月份必须拆成两段（不能被当成 4~6 月把 5 月也算进去）。
		{"4月和6月的税额", [][2]int{{4, 4}, {6, 6}}, false},
		// 区间写法（「到/至/-」是范围连接，不是并列）合并成一段。
		{"4月到6月的支出", [][2]int{{4, 6}}, false},
		{"4-6月的支出", [][2]int{{4, 6}}, false},
		// 单月保持单段。
		{"5月的费用", [][2]int{{5, 5}}, false},
		// 明细意图。
		{"列出4月和5月办公费明细", [][2]int{{4, 4}, {5, 5}}, true},
	}

	for _, c := range cases {
		f, ok := parseAskPeriodFact(c.q, 2026, "")
		if !ok {
			t.Errorf("%q 必须解析成功", c.q)
			continue
		}
		if len(f.Periods) != len(c.wantSpan) {
			t.Errorf("%q 期间段数错误：期望 %d，实际 %d (%+v)",
				c.q, len(c.wantSpan), len(f.Periods), f.Periods)
			continue
		}
		for i, want := range c.wantSpan {
			got := f.Periods[i]
			if got.MonthFrom != want[0] || got.MonthTo != want[1] {
				t.Errorf("%q 第 %d 段错误：期望 %d~%d，实际 %d~%d",
					c.q, i, want[0], want[1], got.MonthFrom, got.MonthTo)
			}
		}
		if f.WantList != c.wantList {
			t.Errorf("%q WantList 期望 %v，实际 %v", c.q, c.wantList, f.WantList)
		}
	}
}

// TestRound117B5_PointVsRange 锁定「并列连接词 = 点，范围连接词 = 区间」。
//
// 这个区分不是文字游戏：它决定 SQL 是「逐月求和后分别成行」还是
// 「一次区间求和」。合并错了，table 形态就会只剩一行（5 月消失）。
func TestRound117B5_PointVsRange(t *testing.T) {
	if !hasConjunction("4月和5月") {
		t.Fatal("「和」必须被识别为并列连接词")
	}
	if !hasConjunction("4月、5月") {
		t.Fatal("「、」必须被识别为并列连接词")
	}
	if hasConjunction("4月到6月") {
		t.Fatal("「到」是范围连接词，不得当作并列")
	}
	// 区间写法必须合并成一段。
	if got := parseAskPeriods("4月到6月"); len(got) != 1 || got[0].MonthTo != 6 {
		t.Errorf("区间写法必须合并成一段：%+v", got)
	}
	// 并列写法必须拆成两段。
	if got := parseAskPeriods("4月和5月"); len(got) != 2 {
		t.Errorf("并列写法必须拆成两段：%+v", got)
	}
}

func TestRound117B5_ParseMultipleQuarters(t *testing.T) {
	f, ok := parseAskPeriodFact("一季度和二季度的支出", 2026, "")
	if !ok {
		t.Fatal("「一季度和二季度」必须解析成功")
	}
	if len(f.Periods) != 2 {
		t.Fatalf("期望 2 个季度段，实际 %d (%+v)", len(f.Periods), f.Periods)
	}
	if f.Periods[0].MonthFrom != 1 || f.Periods[0].MonthTo != 3 {
		t.Errorf("Q1 区间错误：%d~%d", f.Periods[0].MonthFrom, f.Periods[0].MonthTo)
	}
	if f.Periods[1].MonthFrom != 4 || f.Periods[1].MonthTo != 6 {
		t.Errorf("Q2 区间错误：%d~%d", f.Periods[1].MonthFrom, f.Periods[1].MonthTo)
	}
}

// TestRound117B5_MonthBeatsQuarter 锁定优先级：显式月份优先于季度。
//
// 「4月和第二季度」若同时展开，4~6 月会被算两次（月份一次、季度一次），
// 合计翻倍。用户已经点名了月份，就以月份为准。
func TestRound117B5_MonthBeatsQuarter(t *testing.T) {
	f, ok := parseAskPeriodFact("4月和第二季度的税额", 2026, "")
	if !ok {
		t.Fatal("必须解析成功")
	}
	for _, sp := range f.Periods {
		if sp.MonthTo-sp.MonthFrom+1 == 3 && sp.MonthFrom == 4 {
			t.Fatalf("不得把季度展开成 4~6 月（会与显式月份重复计数）：%+v", f.Periods)
		}
	}
}

func TestRound117B5_MergeAdjacentMonths(t *testing.T) {
	// [4,5,6] 应合并为一段 4~6；[4,6] 应保持两段。
	if got := mergeMonthSpans([]int{4, 5, 6}); len(got) != 1 || got[0].MonthFrom != 4 || got[0].MonthTo != 6 {
		t.Errorf("相邻月份必须合并：%+v", got)
	}
	if got := mergeMonthSpans([]int{6, 4}); len(got) != 2 {
		t.Errorf("非相邻月份必须分段且升序：%+v", got)
	}
	if got := mergeMonthSpans([]int{4, 4, 5}); len(got) != 1 {
		t.Errorf("重复月份必须去重：%+v", got)
	}
}

// TestRound117B5_FormatMultiplePeriods 锁定多期间文案（「2026年4月、5月」）。
func TestRound117B5_FormatMultiplePeriods(t *testing.T) {
	f := askPeriodFact{
		Year: 2026,
		Periods: []askPeriodSpan{
			{MonthFrom: 4, MonthTo: 4, Label: "4月"},
			{MonthFrom: 5, MonthTo: 5, Label: "5月"},
		},
	}
	got := formatAskPeriod(f)
	if got != "2026年4月、5月" {
		t.Errorf("多期间标签错误：%q", got)
	}
}

// ---------------------------------------------------------------------------
// ③ 三态回答契约
// ---------------------------------------------------------------------------

func TestRound117B5_DisplayModesDeclared(t *testing.T) {
	src := mustReadFile(t, "invoice_analytics_v2_ask.go")
	for _, want := range []string{
		`askDisplayText  = "text"`,
		`askDisplayTable = "table"`,
		`askDisplayChart = "chart"`,
		`DisplayMode string`,
		`TableData *AnalyticsAskTable`,
	} {
		if !strings.Contains(src, want) {
			t.Fatalf("缺少三态回答契约：%s", want)
		}
	}
	// 数值型问题绝不能返回图表（这是本轮 P0：问两个月税额不该画全年柱图）。
	if !strings.Contains(src, "res.DisplayMode = askDisplayText") {
		t.Fatal("精确数值问答必须返回 display_mode=text")
	}
	if strings.Contains(src, "answerPeriodFact") &&
		strings.Contains(src, "WidgetSpec:     &spec,") &&
		strings.Contains(src, "res.DisplayMode = askDisplayText") {
		// text 分支之前若仍在构造 period_compare 图，说明没有真正移除冗余图。
		idxText := strings.Index(src, "res.DisplayMode = askDisplayText")
		idxSpec := strings.Index(src, "WidgetSpec:     &spec,")
		if idxSpec > 0 && idxSpec < idxText {
			// 允许 chart 路径有 spec；只要 text 分支没有给 WidgetData 赋值即可。
			textBlock := src[idxText:]
			if end := strings.Index(textBlock, "return res, true"); end > 0 {
				textBlock = textBlock[:end]
			}
			if strings.Contains(textBlock, "WidgetData") {
				t.Fatal("display_mode=text 时不得附带图表数据（用户要的是数字）")
			}
		}
	}
}

func TestRound117B5_ChartPathMarksDisplayMode(t *testing.T) {
	src := mustReadFile(t, "invoice_analytics_v2_ask.go")
	if !strings.Contains(src, "DisplayMode:    askDisplayChart") {
		t.Fatal("常规画图路径必须显式标记 display_mode=chart")
	}
}

// TestRound117B5_NoMonthRangeBleed 锁定「非相邻月份不得被 BETWEEN 吞掉」。
//
// 旧实现用 from..to 两端日期做 BETWEEN，「4月和6月」会把 5 月一起算进来。
// 现在必须按月份 IN 列表过滤。
func TestRound117B5_NoMonthRangeBleed(t *testing.T) {
	src := mustReadFile(t, "invoice_analytics_v2_ask.go")
	idx := strings.Index(src, "func (s *InvoiceAnalyticsService) sumPeriodFact")
	if idx < 0 {
		t.Fatal("找不到 sumPeriodFact")
	}
	body := src[idx:]
	if end := strings.Index(body, "\n// parseAskPeriodFact"); end > 0 {
		body = body[:end]
	}
	if !strings.Contains(body, "IN (%s)") {
		t.Fatal("必须按月份 IN 列表过滤（否则非相邻月份会把中间月份算进来）")
	}
	if strings.Contains(body, ">= $3") && strings.Contains(body, "<= $4") {
		t.Fatal("不得再用日期 BETWEEN 圈定期间（会吞掉中间月份）")
	}
}

// ---------------------------------------------------------------------------
// ④ 润色不得改数字
// ---------------------------------------------------------------------------

func TestRound117B5_PolishKeepsNumbers(t *testing.T) {
	src := mustReadFile(t, "invoice_analytics_v2_ask.go")
	if !strings.Contains(src, "func extractNumbers") {
		t.Fatal("必须有数字提取函数（润色一致性校验用）")
	}
	if !strings.Contains(src, "polish rejected: number") {
		t.Fatal("润色结果数字不一致时必须丢弃并回落模板")
	}
	// 润色只在 LLM 规划成功（source=ai）时启用。
	if !strings.Contains(src, `if source == types.BlueprintSourceAI`) {
		t.Fatal("润色必须只在 source=ai 时启用")
	}

	// extractNumbers 行为：千分位与小数都要保留成一个整体。
	nums := extractNumbers("合计 ¥1,234,567.89 元，共 12 张")
	found := map[string]bool{}
	for _, n := range nums {
		found[n] = true
	}
	if !found["1,234,567.89"] {
		t.Errorf("千分位小数必须整体提取，实际 %v", nums)
	}
	if !found["12"] {
		t.Errorf("整数必须提取，实际 %v", nums)
	}
}

// TestRound117B5_PolishPromptForbidsNumberChange 锁定提示词的三条硬约束。
func TestRound117B5_PolishPromptForbidsNumberChange(t *testing.T) {
	src := mustReadFile(t, "invoice_analytics_v2_ask_llm.go")
	if !strings.Contains(src, "askPolishPrompt") {
		t.Fatal("必须有润色提示词")
	}
	if !strings.Contains(src, "绝对不能修改任何数字") {
		t.Fatal("提示词必须明确禁止修改数字")
	}
	if !strings.Contains(src, "func (p *chatQuestionPlanner) PolishAnswer") {
		t.Fatal("chatQuestionPlanner 必须实现 PolishAnswer")
	}
	if !strings.Contains(src, "func (p *lazyQuestionPlanner) PolishAnswer") {
		t.Fatal("lazyQuestionPlanner 必须转发 PolishAnswer")
	}
}

// TestRound117B5_AskTableShape 锁定 table 形态的列与合计行。
func TestRound117B5_AskTableShape(t *testing.T) {
	src := mustReadFile(t, "invoice_analytics_v2_ask.go")
	if !strings.Contains(src, "func (s *InvoiceAnalyticsService) buildAskPeriodTable") {
		t.Fatal("必须有明细表构造函数")
	}
	for _, col := range []string{"期间", "不含税金额", "进项税额", "价税合计", "张数"} {
		if !strings.Contains(src, `"`+col+`"`) {
			t.Fatalf("明细表缺少列：%s", col)
		}
	}
	if !strings.Contains(src, "TotalRow") {
		t.Fatal("明细表必须有合计行")
	}
}
