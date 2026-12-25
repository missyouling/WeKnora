package service

import (
	"strings"
	"testing"
)

// 第 117-B12.1 轮 service 侧契约：
//   ① 全分类默认所属期 = 开票日期上一月（跨年）；
//   ② 删除边界：多页删单页保留源文件；删空级联删源文件（零孤儿）；
//   ③ 分析兜底口径全分类统一（无分类分支）。

func TestRound117B121_AccountingPeriodRuleDriven(t *testing.T) {
	cases := []struct {
		date string
		prev bool
		want string
	}{
		// prev=true（分类开启「所属期取上月」）
		{"2026-01-08", true, "2025-12"},
		{"2026-12-15", true, "2026-11"},
		{"2026-03-31", true, "2026-02"},
		{"2025-10-10", true, "2025-09"},
		{"2026-12-04", true, "2026-11"},
		// prev=false（分类关闭 = 开票当月；第 117-B12.3 每分类可配置）
		{"2026-12-04", false, "2026-12"},
		{"2026-01-08", false, "2026-01"},
		// 空 / 非法日期留空
		{"", true, ""},
		{"2026-1-5", true, ""},
	}
	for _, c := range cases {
		if got := DefaultAccountingPeriod(c.date, c.prev); got != c.want {
			t.Errorf("DefaultAccountingPeriod(%q,%v) = %q，期望 %q", c.date, c.prev, got, c.want)
		}
	}
	// nil 规则 = 默认取开票当月（零硬编码）
	var nilRule AccountingPeriodRule
	if nilRule.IsPrevMonth("电费发票") {
		t.Fatal("nil rule 必须默认返回 false（开票当月）")
	}
	rule := AccountingPeriodRule(func(cat string) bool { return cat == "电费发票" })
	if !rule.IsPrevMonth("电费发票") || rule.IsPrevMonth("办公用品") {
		t.Fatal("规则必须按分类配置实时返回，不得对所有分类同值")
	}
}

func TestRound117B121_RemoveInvoicePageBoundaryContract(t *testing.T) {
	src := mustReadFile(t, "knowledge_invoice_cascade_delete.go")
	// 情况 A：仍有剩余发票 → 只更新 metadata，不动源文件
	if !strings.Contains(src, "if len(meta.Invoices) > 0 {") {
		t.Fatal("RemoveInvoicePage 必须区分「仍有剩余」分支（只删该页、保留源文件）")
	}
	if !strings.Contains(src, "return false, meta.Invoices, nil") {
		t.Fatal("仍有剩余时必须返回 deletedFile=false（不删源文件）")
	}
	// 情况 B：删空 → 标记 deleting + 删行（级联删源文件，零孤儿）
	for _, want := range []string{
		"pendingFileDeleteKey",
		`"parse_status":    "deleting"`,
		"s.repo.DeleteKnowledge(ctx, tenantID, knowledgeID)",
		"return true, nil, nil",
	} {
		if !strings.Contains(src, want) {
			t.Fatalf("删空级联分支缺少 %q（会留下孤儿文件）", want)
		}
	}
}

func TestRound117B121_EffectiveDateNoCategoryBranch(t *testing.T) {
	eff := analyticsEffectiveDateSQL("d_raw", "cat", "ap")
	if strings.Contains(eff, "电费发票") {
		t.Fatalf("兜底分支不得再按分类判断（全分类统一上一月）：%s", eff)
	}
	if !strings.Contains(eff, "INTERVAL '1 month'") {
		t.Fatalf("兜底必须保留上一月回退：%s", eff)
	}
}
