package handler

import (
	"os"
	"strings"
	"testing"
)

func mustReadSrc117B12(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile(name)
	if err != nil {
		t.Fatalf("读取 %s 失败：%v", name, err)
	}
	return string(b)
}

// 第 117-B12 轮 handler 侧单测：所属期字段配置与迁移存在性。

func TestRound117B12_StandardSubsIncludeAccountingPeriod(t *testing.T) {
	subs := invoiceStandardSubs(true)
	idxDate, idxPeriod := -1, -1
	for i, s := range subs {
		if s.Name == "invoiceDate" {
			idxDate = i
		}
		if s.Name == "accounting_period" {
			idxPeriod = i
			if s.Label != "所属期" {
				t.Fatalf("Label 必须为「所属期」，实际 %q", s.Label)
			}
			if s.DataType != "month" {
				t.Fatalf("DataType 必须为 month（YYYY-MM 月份选择器），实际 %q", s.DataType)
			}
			if !s.Enabled || !s.IsDefault {
				t.Fatalf("默认必须启用且默认显示，实际 %+v", s)
			}
		}
	}
	if idxPeriod < 0 {
		t.Fatal("invoiceStandardSubs 必须内置 accounting_period")
	}
	if idxDate < 0 || idxPeriod != idxDate+1 {
		t.Fatalf("所属期必须紧邻开票日期之后（invoiceDate=%d, accounting_period=%d）", idxDate, idxPeriod)
	}
}

func TestRound117B12_DefaultStandardSubsIncludeAccountingPeriod(t *testing.T) {
	subs := invoiceDefaultStandardSubs()
	found := false
	for i, s := range subs {
		if s.Name == "accounting_period" {
			found = true
			if i == 0 || subs[i-1].Name != "invoiceDate" {
				t.Fatalf("新建分类默认字段集里，所属期必须紧跟开票日期，实际位置 %d", i)
			}
		}
	}
	if !found {
		t.Fatal("invoiceDefaultStandardSubs 必须内置 accounting_period（新建分类也自动带）")
	}
}

func TestRound117B12_MigrationAndWiringPresent(t *testing.T) {
	src := mustReadSrc117B12(t, "invoice_accounting_period_migration.go")
	for _, want := range []string{"DaMigrateInvoiceAccountingPeriod117B12", "accounting_period", "Save(cat)"} {
		if !strings.Contains(src, want) {
			t.Fatalf("迁移实现缺少 %q", want)
		}
	}
	fleet := mustReadSrc117B12(t, "fleet.go")
	if !strings.Contains(fleet, "DaMigrateInvoiceAccountingPeriod117B12") {
		t.Fatal("fleet.go 启动流程必须调用所属期字段迁移")
	}
	kb := mustReadSrc117B12(t, "knowledge_business.go")
	for _, want := range []string{
		"ApplyInvoiceAccountingPeriods",                // 主提取默认填充（保留锁定）
		"PreserveLockedAccountingPeriodOnPageReextract", // 按页重提保留锁定
		"NormalizeInvoiceAccountingPeriods",            // 详情保存校验
	} {
		if !strings.Contains(kb, want) {
			t.Fatalf("knowledge_business.go 缺少所属期接入点 %q", want)
		}
	}
}
