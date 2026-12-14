// 第 117-B6 轮 Go 单测：问数实体维度精准过滤（车牌 / 供应商）。
//
// 覆盖：
//  ① 车牌识别（含新能源 8 位、脏序号、大小写归一）
//  ② 车牌命中后自动锁定「通行费发票」分类
//  ③ 车牌 / 供应商必须下推到 SQL WHERE（不是事后在 Go 里过滤）
//  ④ 零结果必须明确回答 0 元 0 次，绝不回落全量
//  ⑤ 结论文案必须写出车牌，让读者能核对「答的是不是这台车」
//
// 真库数值（2026-10，kb 3919e8d5）：
//   渝A75R1C → 8 张 / 价税合计 282.79 / 不含税 266.92 / 税额 15.87
//   通行费全量 → 95 张 / 价税合计 19588.90
// 这两组数字由 `scripts/b6verify.sh` 的 psql 取证与 d117b6 真机验收双向锁定。
package service

import (
	"strings"
	"testing"
)

// ---------------------------------------------------------------------------
// ① 车牌识别
// ---------------------------------------------------------------------------

func TestRound117B6_AskPlateRecognition(t *testing.T) {
	cases := []struct {
		q    string
		want string
	}{
		// 指令点名的核心用例。
		{"渝A75R1C 2026年10月通行费多少", "渝A75R1C"},
		// 常规 7 位车牌。
		{"渝C87567 2026年10月的通行费", "渝C87567"},
		// 新能源 8 位（渝ADH6307）。
		{"渝ADH6307 上个月花了多少", "渝ADH6307"},
		// 小写字母必须归一成大写。
		{"渝a75r1c 10月通行费", "渝A75R1C"},
		// 无车牌时返回空。
		{"2026年10月通行费多少", ""},
		{"办公费5月费用和税额是多少", ""},
		// 不能把普通中文误判成车牌。
		{"对比今年各季度支出走势", ""},
	}
	for _, c := range cases {
		if got := matchAskPlate(c.q); got != c.want {
			t.Errorf("matchAskPlate(%q) = %q，期望 %q", c.q, got, c.want)
		}
	}
}

// TestRound117B6_PlateLocksTollCategory 锁定「点了车牌就自动锁通行费」。
//
// 为什么必须锁：车牌只出现在通行费票上，但用户问「渝A75R1C 10月花了多少」
// 时不会说「通行费」。若不锁分类，SQL 会在全部分类里找这个车牌 ——
// 结果通常也是那 8 张（因为其它票没车牌字段），但一旦某天能耗票也录了车牌，
// 就会把油费算进「通行费」。显式锁定让语义无歧义。
func TestRound117B6_PlateLocksTollCategory(t *testing.T) {
	f, ok := parseAskPeriodFact("渝A75R1C 2026年10月通行费多少", 2026, "")
	if !ok {
		t.Fatal("该问句必须解析成功")
	}
	if f.Plate != "渝A75R1C" {
		t.Fatalf("车牌识别错误：%q", f.Plate)
	}
	if f.Category != "通行费发票" {
		t.Fatalf("分类锁定错误：%q", f.Category)
	}
	if len(f.Periods) != 1 || f.Periods[0].MonthFrom != 10 {
		t.Fatalf("期间解析错误：%+v", f.Periods)
	}

	// 只说车牌、不说分类时，也要自动锁通行费。
	f2, ok2 := parseAskPeriodFact("渝C87567 10月花了多少", 2026, "")
	if !ok2 {
		t.Fatal("必须解析成功")
	}
	if f2.Category != "通行费发票" {
		t.Errorf("未点名分类时也必须锁通行费，实际 %q", f2.Category)
	}
}

// ---------------------------------------------------------------------------
// ② 供应商关键词
// ---------------------------------------------------------------------------

func TestRound117B6_SellerRecognition(t *testing.T) {
	cases := []struct {
		q    string
		want string
	}{
		{"国网 2026年10月电费多少", "国网"},
		{"中国电信 5月的费用", "中国电信"},
		{"顺丰 4月和5月快递费", "顺丰"},
		{"中石油 9月油费", "中石油"},
		{"2026年10月通行费多少", ""},
	}
	for _, c := range cases {
		if got := matchAskSeller(c.q); got != c.want {
			t.Errorf("matchAskSeller(%q) = %q，期望 %q", c.q, got, c.want)
		}
	}
	// 长词优先：「中国电信」不能被截成「电信」。
	if got := matchAskSeller("中国电信的费用"); got != "中国电信" {
		t.Errorf("必须长词优先，实际 %q", got)
	}
}

// ---------------------------------------------------------------------------
// ③ SQL 下推（源码契约）
// ---------------------------------------------------------------------------

// TestRound117B6_PlatePushedToSQL 锁定「车牌在 SQL WHERE 里过滤」。
//
// 反例（本轮要避免的写法）：先查出该期间全部 95 张，再在 Go 里 filter ——
// 那会把 95 行明细全部跨洋传回来，且「合计」若在 Go 侧另算一次极易漏改。
func TestRound117B6_PlatePushedToSQL(t *testing.T) {
	src := mustReadFile(t, "invoice_analytics_v2_ask.go")
	idx := strings.Index(src, "func (s *InvoiceAnalyticsService) sumPeriodFact")
	if idx < 0 {
		t.Fatal("找不到 sumPeriodFact")
	}
	body := src[idx:]
	if end := strings.Index(body, "\n// parseAskPeriodFact"); end > 0 {
		body = body[:end]
	}

	// 必须构造 plate 表达式并与参数比较（下推）。
	if !strings.Contains(body, "plateExpr") {
		t.Fatal("必须构造 plate 表达式用于 SQL 过滤")
	}
	if !strings.Contains(body, "fact.Plate != \"\"") {
		t.Fatal("必须有「有车牌才加过滤」的条件分支")
	}
	if !strings.Contains(body, "scopeSQL += fmt.Sprintf(\" AND %s = $%d\", plateExpr, len(args))") {
		t.Fatal("车牌必须拼进 WHERE（scopeSQL），不能事后在 Go 里过滤")
	}
	// 供应商同样下推。
	if !strings.Contains(body, "ILIKE $%d") {
		t.Fatal("供应商必须用 ILIKE 下推")
	}
	// 车牌表达式必须覆盖三个落点（fields / items / remark），否则会漏票。
	for _, frag := range []string{
		`inv->'fields'->>'plate_no'`,
		`inv->'fields'->>'车牌号'`,
		`jsonb_array_elements`,
		`车牌号[：:]`,
	} {
		if !strings.Contains(body, frag) {
			t.Fatalf("车牌表达式缺少落点：%s", frag)
		}
	}
}

// ---------------------------------------------------------------------------
// ④ 零结果
// ---------------------------------------------------------------------------

// TestRound117B6_ZeroResultNeverFallsBack 锁定「零结果必须答 0，不回落全量」。
//
// 这是本轮最严重的一类风险：问「某车某月」而该车无票时，
// 若代码把「查不到」当成「不加条件」处理，就会返回全公司数据 ——
// 用户看到 ¥19,588.90 会以为这台车花了近两万。
func TestRound117B6_ZeroResultNeverFallsBack(t *testing.T) {
	src := mustReadFile(t, "invoice_analytics_v2_ask.go")
	idx := strings.Index(src, "func buildAskPeriodSummary")
	if idx < 0 {
		t.Fatal("找不到 buildAskPeriodSummary")
	}
	body := src[idx:]
	if end := strings.Index(body, "\n// buildAskPeriodTable"); end > 0 {
		body = body[:end]
	}
	// 零结果必须给出三个 ¥0.00 与 0 张，而不是一句「没有票据」了事
	// （用户问的是金额，就该回答金额）。
	if !strings.Contains(body, "¥0.00 元") {
		t.Fatal("零结果必须明确回答 ¥0.00，不能只说「没有票据」")
	}
	if !strings.Contains(body, "sum.Count == 0") {
		t.Fatal("必须有零结果分支")
	}
}

// ---------------------------------------------------------------------------
// ⑤ 文案必须写出过滤条件
// ---------------------------------------------------------------------------

// TestRound117B6_SummaryNamesPlate 锁定「结论文案必须写出车牌」。
//
// 目的不是好看，是**可核对**：读者看到「渝A75R1C · 通行费发票」时，
// 能立刻确认答的是这台车；若某天过滤失效，文案里的车牌与实际数据不符，
// 也会成为第一个暴露点。
func TestRound117B6_SummaryNamesPlate(t *testing.T) {
	src := mustReadFile(t, "invoice_analytics_v2_ask.go")
	if !strings.Contains(src, `catLabel = fmt.Sprintf("%s · %s", fact.Plate, catLabel)`) {
		t.Fatal("结论标签必须前置车牌")
	}
	if !strings.Contains(src, `catLabel = fmt.Sprintf("%s · %s", catLabel, fact.Seller)`) {
		t.Fatal("结论标签必须带供应商")
	}
	// 车牌场景下「张数」应说成「次」（通行次数）。
	if !strings.Contains(src, `unit := "张"`) || !strings.Contains(src, `unit = "次"`) {
		t.Fatal("车牌场景必须把单位改成「次」")
	}
}
