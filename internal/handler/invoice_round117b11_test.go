// 第 117-B11 轮 Go 单测（handler 包）：分类改名必须原子级联改写存量发票。
//
// 真机 P0：字典把「其它发票」改名为「其它」后，库里 80 条记录的
// invoice_category / fleet_cert_type / invoices[].category 仍是旧名，
// 不在启用分类集合内 → 掉进兜底「其它票据」桶 → 卡片计数从 148 降到 64。
// 本测试锁定改名传播函数确实覆盖 4 处键，且不动票面数据。
package handler

import (
	"strings"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
)

// TestRound117B11_CategoryRenameCascadesInvoices 锁定改名传播覆盖 4 处键。
func TestRound117B11_CategoryRenameCascadesInvoices(t *testing.T) {
	// 真实形态：顶层两键 + invoices[] 内两键全部是旧名。
	raw := types.JSON(`{
		"invoice_category": "其它发票",
		"fleet_cert_type": "其它发票",
		"invoices": [
			{"invoice_no": "A1", "invoice_type": "其它发票", "category": "其它发票", "total_amount": 100},
			{"invoice_no": "A2", "invoice_type": "其它发票", "category": "其它发票", "total_amount": 200}
		]
	}`)

	got, changed := renameInvoiceCategoryInMeta(raw, "其它发票", "其它")
	if !changed {
		t.Fatal("改名必须发生（否则 80 张存量票失联）")
	}
	out := string(got)
	if strings.Contains(out, "其它发票") {
		t.Fatalf("4 处键必须全部改写，仍有残留：%s", out)
	}
	// 票面数据（票号 / 金额）不得被改动
	for _, keep := range []string{"A1", "A2", "100", "200"} {
		if !strings.Contains(out, keep) {
			t.Fatalf("票面数据 %q 不得丢失：%s", keep, out)
		}
	}
}

// TestRound117B11_RenameDoesNotTouchOtherValues 锁定「只整值替换」语义。
func TestRound117B11_RenameDoesNotTouchOtherValues(t *testing.T) {
	raw := types.JSON(`{"invoice_category":"其它票据","fleet_cert_type":"其它"}`)
	_, changed := renameInvoiceCategoryInMeta(raw, "其它发票", "其它")
	if changed {
		t.Fatal("不含旧名的记录不得被改写")
	}
}

// TestRound117B11_SubTabsMatchDictionary 子标签常量必须与字典一致。
func TestRound117B11_SubTabsMatchDictionary(t *testing.T) {
	if InvoiceSubOtherInvoice != "其它" {
		t.Fatalf("其它票据的末位子分类必须是「其它」（字典当前名），实际 %q", InvoiceSubOtherInvoice)
	}
	if InvoiceSubPhone != "电话费" {
		t.Fatalf("必须有「电话费」常量，实际 %q", InvoiceSubPhone)
	}
	found := map[string]bool{}
	for _, n := range InvoiceMiscSubTabs {
		found[n] = true
	}
	for _, want := range []string{"办公费", "快递费", "收据类", "电话费", "其它"} {
		if !found[want] {
			t.Fatalf("其它票据子标签缺 %q，实际 %v", want, InvoiceMiscSubTabs)
		}
	}
}
