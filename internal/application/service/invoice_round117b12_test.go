package service

import (
	"encoding/json"
	"strings"
	"testing"
)

// 第 117-B12 轮 Go 单测：发票「所属期」内置字段。
//
// 覆盖：
//   · 默认填充规则（水电气跨年回退、其余当月、空/非法留空）；
//   · 提取落库时的锁定继承（重提不得覆盖用户值）；
//   · 按页重提保留锁定；
//   · 详情保存校验（非法清空）；
//   · 分析引擎 SQL 优先读 accounting_period，兜底才走 B8 规则（绝不二次回退）。

func TestRound117B12_DefaultAccountingPeriod(t *testing.T) {
	cases := []struct {
		date string
		prev bool
		want string
	}{
		// 开启「所属期取上月」：跨年 2026-01 → 2025-12
		{"2026-01-08", true, "2025-12"},
		{"2026-12-06", true, "2026-11"},
		{"2026-01-31", true, "2025-12"},
		{"2026-03-31", true, "2026-02"},
		// 关闭：开票当月（第 117-B12.3 每分类可配置）
		{"2026-08-15", false, "2026-08"},
		{"2026-01-08", false, "2026-01"},
		// 空 / 非法日期 → 留空（绝不伪造）
		{"", true, ""},
		{"", false, ""},
		{"2026-1-5", true, ""},
		{"invalid", false, ""},
	}
	for _, c := range cases {
		if got := DefaultAccountingPeriod(c.date, c.prev); got != c.want {
			t.Errorf("DefaultAccountingPeriod(%q,%v) = %q，期望 %q", c.date, c.prev, got, c.want)
		}
	}
}

func TestRound117B12_IsValidAccountingPeriod(t *testing.T) {
	valid := []string{"2025-12", "2026-01", "2026-12"}
	for _, v := range valid {
		if !IsValidAccountingPeriod(v) {
			t.Errorf("%q 应合法", v)
		}
	}
	invalid := []string{"", "2026-1", "2026-13", "2026-00", "2026/01", "2026-01-01", "abc"}
	for _, v := range invalid {
		if IsValidAccountingPeriod(v) {
			t.Errorf("%q 应非法", v)
		}
	}
}

// 提取落库：默认填充 + 旧锁定值继承。
// round117B123Rule 构造测试用分类开关：列出的分类 = 开启取上月，其余 = 开票当月。
func round117B123Rule(prevCats ...string) AccountingPeriodRule {
	m := map[string]bool{}
	for _, c := range prevCats {
		m[c] = true
	}
	return func(cat string) bool { return m[cat] }
}

func TestRound117B12_ApplyAccountingPeriodsPreservesLocked(t *testing.T) {
	prev := InvoiceCustomMetadata{
		Kind: "invoice",
		Invoices: []InvoiceExtractionItem{
			// 用户手改并锁定了 2026-01 这张电费票的所属期
			{InvoiceNo: "A1", InvoiceDate: "2026-01-08", AccountingPeriod: "2025-10", AccountingPeriodLocked: true},
			// 未锁定：允许按最新开票日期重算
			{InvoiceNo: "A2", InvoiceDate: "2026-01-09", AccountingPeriod: "2025-11"},
		},
	}
	prevBytes, _ := json.Marshal(prev)

	meta := InvoiceCustomMetadata{
		Kind:           "invoice",
		InvoiceCategory: "电费发票",
		Invoices: []InvoiceExtractionItem{
			{InvoiceNo: "A1", InvoiceDate: "2026-01-08"}, // 重提后开票日期相同
			{InvoiceNo: "A2", InvoiceDate: "2026-02-09"}, // 重提后开票日期变了
			{InvoiceNo: "A3", InvoiceDate: ""},           // 无开票日期 → 留空
		},
	}
	filled := ApplyInvoiceAccountingPeriods(&meta, prevBytes, round117B123Rule("电费发票"))
	if filled != 2 {
		t.Fatalf("应有 2 张成功填入所属期，实际 %d", filled)
	}
	if meta.Invoices[0].AccountingPeriod != "2025-10" || !meta.Invoices[0].AccountingPeriodLocked {
		t.Fatalf("已锁定值必须原样保留，实际 %+v", meta.Invoices[0])
	}
	if meta.Invoices[1].AccountingPeriod != "2026-01" || meta.Invoices[1].AccountingPeriodLocked {
		t.Fatalf("未锁定应按新日期重算（2026-02 → 2026-01），实际 %+v", meta.Invoices[1])
	}
	if meta.Invoices[2].AccountingPeriod != "" {
		t.Fatalf("无开票日期必须留空，实际 %q", meta.Invoices[2].AccountingPeriod)
	}
}

// 按页重提：旧票锁定则保留；未锁定按新日期重算。
func TestRound117B12_PageReextractPreservesLocked(t *testing.T) {
	old := InvoiceExtractionItem{
		InvoiceNo: "P1", InvoiceDate: "2026-01-08",
		AccountingPeriod: "2025-09", AccountingPeriodLocked: true,
	}
	upd := InvoiceExtractionItem{InvoiceNo: "P1", InvoiceDate: "2026-03-08"}
	PreserveLockedAccountingPeriodOnPageReextract(&upd, &old, "电费发票", round117B123Rule("电费发票"))
	if upd.AccountingPeriod != "2025-09" || !upd.AccountingPeriodLocked {
		t.Fatalf("已锁定必须保留，实际 %+v", upd)
	}

	old2 := InvoiceExtractionItem{InvoiceNo: "P2", InvoiceDate: "2026-01-08", AccountingPeriod: "2025-12"}
	upd2 := InvoiceExtractionItem{InvoiceNo: "P2", InvoiceDate: "2026-03-08"}
	PreserveLockedAccountingPeriodOnPageReextract(&upd2, &old2, "电费发票", round117B123Rule("电费发票"))
	if upd2.AccountingPeriod != "2026-02" || upd2.AccountingPeriodLocked {
		t.Fatalf("未锁定应按新日期重算（2026-03 → 2026-02），实际 %+v", upd2)
	}
}

// 详情保存校验：非法格式清空。
func TestRound117B12_NormalizeOnSave(t *testing.T) {
	items := []InvoiceExtractionItem{
		{AccountingPeriod: "2026-13", AccountingPeriodLocked: true},
		{AccountingPeriod: "2026-05", AccountingPeriodLocked: true},
		{AccountingPeriod: "2026-5", AccountingPeriodLocked: false},
	}
	NormalizeInvoiceAccountingPeriods(items)
	if items[0].AccountingPeriod != "" || items[0].AccountingPeriodLocked {
		t.Fatalf("非法所属期必须清空并解锁，实际 %+v", items[0])
	}
	if items[1].AccountingPeriod != "2026-05" || !items[1].AccountingPeriodLocked {
		t.Fatalf("合法所属期必须原样保留，实际 %+v", items[1])
	}
	if items[2].AccountingPeriod != "" {
		t.Fatalf("2026-5 非法，必须清空，实际 %q", items[2].AccountingPeriod)
	}
}

// 分析引擎 SQL：优先读 accounting_period，兜底仍保留 B8 规则（防二次回退）。
func TestRound117B12_EffectiveDateSQLPrefersAccountingPeriod(t *testing.T) {
	eff := analyticsEffectiveDateSQL("d_raw", "cat", "ap")
	for _, want := range []string{
		"COALESCE(ap,'')",   // 优先读所属期
		"|| '-01'",           // 所属期映射为月初
		"INTERVAL '1 month'", // 兜底回退一月（仅当所属期为空时；全分类统一）
	} {
		if !strings.Contains(eff, want) {
			t.Fatalf("归属日期 SQL 缺少 %q：%s", want, eff)
		}
	}
	// 第 117-B12.1 轮：兜底不再按分类分支（全部分类统一回退一月）
	if strings.Contains(eff, "电费发票") {
		t.Fatalf("归属日期 SQL 不应再含分类分支：%s", eff)
	}
	// 所属期分支必须在兜底分支之前（CASE WHEN 顺序 = 优先级）
	iPeriod := strings.Index(eff, "COALESCE(ap,'')")
	iBack := strings.Index(eff, "INTERVAL '1 month'")
	if iPeriod < 0 || iBack < 0 || iPeriod > iBack {
		t.Fatalf("所属期分支必须优先于回退兜底分支：%s", eff)
	}
}

// 基础 CTE 必须投影 ap 并把它传进归属日期表达式。
func TestRound117B12_BaseCTEHasAccountingPeriod(t *testing.T) {
	cte := analyticsBaseCTE()
	for _, want := range []string{"AS ap", "m.ap", "COALESCE(inv->>'accounting_period','')"} {
		if !strings.Contains(cte, want) {
			t.Fatalf("analyticsBaseCTE 缺少 %q", want)
		}
	}
}

// scopes / years / profile / ask 全部复用同一口径（含所属期参数）。
func TestRound117B12_AllQueriesUseAccountingPeriod(t *testing.T) {
	for _, f := range []string{
		"invoice_analytics_v2_scopes.go",
		"invoice_analytics_v2_profile.go",
		"invoice_analytics_v2_ask.go",
		"invoice_analytics_v2_engine.go",
	} {
		src := mustReadFile(t, f)
		if !strings.Contains(src, "accounting_period") {
			t.Fatalf("%s 未接入 accounting_period", f)
		}
	}
	// 概览本月口径同步改按所属期
	agg := mustReadFile(t, "invoice_overview_agg.go")
	if !strings.Contains(agg, "accounting_period") || !strings.Contains(agg, "em = ?") {
		t.Fatal("invoice_overview_agg.go 的本月口径必须同步改按所属期")
	}
}
