package service

import (
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
)

// TestRound109InvoiceListFilterPushesDates 日期区间必须原样下推到仓储筛选。
//
// 这是本轮 `/invoices` 提速的关键接线：一旦这里漏掉日期，接口会静默退回
// 「整库拉回内存再过滤」——结果仍然正确，但耗时从秒级退化到几十秒，
// 且长查询会占满跨区连接池，表现为后续请求 500。
func TestRound109InvoiceListFilterPushesDates(t *testing.T) {
	got := invoiceListKnowledgeFilter(types.InvoiceListFilter{
		DateFrom: "2026-11-09",
		DateTo:   "2026-12-09",
	})
	if got.InvoiceDateFrom != "2026-11-09" || got.InvoiceDateTo != "2026-12-09" {
		t.Fatalf("日期未下推：%+v", got)
	}
	if !got.SkipTotalCount || !got.OmitDescription {
		t.Fatalf("既有裁剪（跳过 COUNT / 不取 description）被破坏：%+v", got)
	}
}

// TestRound109InvoiceListFilterTrimsAndAllowsEmpty 空白日期不得变成非法下推条件。
func TestRound109InvoiceListFilterTrimsAndAllowsEmpty(t *testing.T) {
	got := invoiceListKnowledgeFilter(types.InvoiceListFilter{DateFrom: "  ", DateTo: "\t"})
	if got.InvoiceDateFrom != "" || got.InvoiceDateTo != "" {
		t.Fatalf("空白日期必须归一为空：%+v", got)
	}
}

// TestRound109InvoiceListFilterSingleSided 单端日期只下推那一端（另一端保持空）。
func TestRound109InvoiceListFilterSingleSided(t *testing.T) {
	got := invoiceListKnowledgeFilter(types.InvoiceListFilter{DateFrom: "2026-12-01"})
	if got.InvoiceDateFrom != "2026-12-01" || got.InvoiceDateTo != "" {
		t.Fatalf("单端下推错误：%+v", got)
	}
}
