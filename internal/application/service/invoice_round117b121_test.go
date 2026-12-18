package service

import (
	"strings"
	"testing"
)

// 第 117-B12.1 轮 service 侧契约：
//   ① 全分类默认所属期 = 开票日期上一月（跨年）；
//   ② 删除边界：多页删单页保留源文件；删空级联删源文件（零孤儿）；
//   ③ 分析兜底口径全分类统一（无分类分支）。

func TestRound117B121_AllCategoriesPrevMonth(t *testing.T) {
	cases := []struct{ cat, date, want string }{
		{"电费发票", "2026-01-08", "2025-12"},
		{"水费发票", "2026-12-15", "2026-11"},
		{"气费发票", "2026-03-31", "2026-02"},
		// 第 117-B12.1：非水电气同样回退一月
		{"油费发票", "2025-10-10", "2025-09"},
		{"通行费发票", "2026-12-04", "2026-11"},
		{"电话费", "2026-12-14", "2026-11"},
		{"快递费", "2026-12-04", "2026-11"},
		{"办公费", "2026-01-05", "2025-12"},
		{"房租费", "2026-06-01", "2026-05"},
		{"物业费", "2026-06-01", "2026-05"},
		{"收据类", "2026-06-01", "2026-05"},
		{"其它", "2026-06-01", "2026-05"},
	}
	for _, c := range cases {
		if got := DefaultAccountingPeriod(c.cat, c.date); got != c.want {
			t.Errorf("DefaultAccountingPeriod(%q,%q) = %q，期望 %q", c.cat, c.date, got, c.want)
		}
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
