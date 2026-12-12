// 第 117-A 轮门禁：重新提取不得让用户已确定的分类漂移。
//
// ============================ 真实事故（连续复发 3 次） ============================
//
// `中国电信电话费20250806.pdf`（knowledge 7ded043c…）已被用户手动转移到
// 自定义分类「电话费」。但每次触发「重新提取」后，`custom_metadata` 的
//
//	invoice_category / fleet_cert_type / invoices[].category
//
// 三处都会被打回「其它发票」，列表里这张票就凭空跳回「其它票据」卡片。
// 116.5 / 116.6 两轮都是靠手工 SQL 修数据，属于治标。
//
// ============================ 根因（Phase 1 核实） ============================
//
//  ① `ExtractBusinessDocument` 只解析 body 里的 `cert_type`，**不解析**
//     `invoice_category`（而 `invoice_category` 才是 116 之后的新权威键）。
//     调用方按新协议传 `invoice_category` 时，handler 完全收不到。
//  ② worker 在 `certType == ""` 时只用 `legacyFleetCertType`（仅读
//     `fleet_cert_type`）兜底，没有走 `ResolveInvoiceCertType` 的
//     「invoice_category 优先」链。于是「只写了 invoice_category」的记录
//     在重提时拿不到任何分类 → 落到 `applyInvoiceUserCategoryPrecedence`
//     的降级分支 → 被判「不在启用集合」→ 归「其它发票」。
//
// 本测试锁死两条契约：
//   A. 请求显式传 invoice_category 时必须被采纳；
//   B. 未显式传时，必须锁定原记录已有的 invoice_category（且仅当它仍启用）。
package handler

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/Tencent/WeKnora/internal/application/service"
	"github.com/Tencent/WeKnora/internal/types"
	"gorm.io/gorm"
)

// newRound117ADB 建一个带发票分类字典的内存库。
func newRound117ADB(t *testing.T) *gorm.DB {
	t.Helper()
	db := newRound101DB(t)
	// 启用分类：含自定义分类「电话费」（真实事故里它就是自定义分类，
	// 不属于任何内置 group，因此必须能通过 enabled 校验）。
	for _, c := range []struct {
		id, name, group string
		sort            int
	}{
		{"cat-tel", "电话费", "invoice-card-misc", 10},
		{"cat-power", "电费发票", "invoice-card-energy", 20},
		{"cat-toll", "通行费发票", "invoice-card-toll", 30},
		{"cat-misc", "其它发票", "invoice-card-misc", 40},
	} {
		if err := db.Create(&types.FleetCategory{
			ID: c.id, TenantID: 0, Scope: types.FleetCategoryScopeInvoice,
			GroupID: c.group, Name: c.name, Enabled: true, SortOrder: c.sort,
		}).Error; err != nil {
			t.Fatalf("seed category %s: %v", c.name, err)
		}
	}
	return db
}

// TestRound117A_ReextractPreservesCustomCategory 锁死「重提不漂移」。
func TestRound117A_ReextractPreservesCustomCategory(t *testing.T) {
	db := newRound117ADB(t)
	h := &BusinessExtractHandler{db: db}
	ctx := context.WithValue(context.Background(), types.TenantIDContextKey, uint64(10000))

	// 用户已把该票转移到「电话费」——三处一致。
	original := types.JSON(`{
      "kind": "invoice",
      "invoice_category": "电话费",
      "fleet_cert_type": "电话费",
      "extract_status": "success",
      "invoices": [{
        "invoice_no": "25507000000148834220",
        "invoice_date": "2025-08-06",
        "invoice_type": "电话费",
        "category": "电话费",
        "total_amount": 892.8,
        "amount": 840.3,
        "tax": 52.5
      }]
    }`)

	// 场景 1：调用方**未显式**传分类（前端轮询式重提）→ 必须锁定原分类。
	if got := service.ResolveInvoiceCertType("", original); got != "电话费" {
		t.Fatalf("未显式传分类时应锁定原 invoice_category=电话费，实得 %q", got)
	}

	// 场景 2：只有 invoice_category、fleet_cert_type 缺失（历史脏数据）→ 仍要锁定。
	onlyNewKey := types.JSON(`{
      "kind": "invoice",
      "invoice_category": "电话费",
      "invoices": [{"invoice_no": "25507000000148834220", "category": "电话费"}]
    }`)
	if got := service.ResolveInvoiceCertType("", onlyNewKey); got != "电话费" {
		t.Fatalf("只有 invoice_category 时必须锁定为电话费，实得 %q", got)
	}

	// 场景 3：显式传入新分类 → 以显式值为准（用户主动改分类）。
	if got := service.ResolveInvoiceCertType("电费发票", original); got != "电费发票" {
		t.Fatalf("显式传分类时应以显式值为准，实得 %q", got)
	}

	// 场景 4：锁定后落库的三处必须一致，且发票号/金额零丢失。
	meta := service.InvoiceCustomMetadata{}
	if err := json.Unmarshal(original, &meta); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	locked := service.ResolveInvoiceCertType("", original)
	h.applyInvoiceUserCategoryPrecedence(ctx, &meta, locked)

	if meta.InvoiceCategory != "电话费" {
		t.Fatalf("invoice_category 必须保持电话费，实得 %q", meta.InvoiceCategory)
	}
	if meta.FleetCertType != "电话费" {
		t.Fatalf("fleet_cert_type 必须与 invoice_category 一致，实得 %q", meta.FleetCertType)
	}
	if len(meta.Invoices) != 1 {
		t.Fatalf("发票条数不得变化，实得 %d", len(meta.Invoices))
	}
	if meta.Invoices[0].Category != "电话费" || meta.Invoices[0].InvoiceType != "电话费" {
		t.Fatalf("票内 category/invoice_type 必须为电话费，实得 %q/%q",
			meta.Invoices[0].Category, meta.Invoices[0].InvoiceType)
	}
	if meta.Invoices[0].InvoiceNo != "25507000000148834220" {
		t.Fatalf("发票号不得丢失，实得 %q", meta.Invoices[0].InvoiceNo)
	}
}

// TestRound117A_DisabledCategoryNotLocked 原分类已被停用时不得锁定。
//
// 为什么需要这条：用户可能把某个自定义分类删掉/停用，此时原值已不在
// 启用集合里，继续锁定会让这张票永久挂在「看不见的分类」下（列表按启用
// 分类渲染卡片，它会彻底消失）。这种情况应回退到正常推断链。
func TestRound117A_DisabledCategoryNotLocked(t *testing.T) {
	db := newRound117ADB(t)
	h := &BusinessExtractHandler{db: db}
	ctx := context.WithValue(context.Background(), types.TenantIDContextKey, uint64(10000))

	// 「旧分类」不在字典里（相当于被删除/停用）。
	stale := types.JSON(`{
      "kind": "invoice",
      "invoice_category": "旧分类",
      "invoices": [{"invoice_no": "X1", "invoice_type": "普通发票", "category": "旧分类"}]
    }`)
	meta := service.InvoiceCustomMetadata{}
	if err := json.Unmarshal(stale, &meta); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	// 模拟「已停用分类 → 走降级链」：传空 certType，且原分类不启用。
	h.applyInvoiceUserCategoryPrecedence(ctx, &meta, "")
	if meta.InvoiceCategory == "旧分类" {
		t.Fatal("已停用分类不得被锁定为归属分类")
	}
}
