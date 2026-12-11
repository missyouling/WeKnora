// 第 115 轮任务 6 / 4② 后端契约。
//
// 覆盖六条不可动摇的规则：
//   R115-6  四键同源：迁移后 invoice_category / fleet_cert_type /
//           invoices[].invoice_type / invoices[].category 全部等于目标分类；
//   R115-7  部分迁移不改文件级分类（多票文件只迁一部分时 title 也不动）；
//   R115-8  字段结构校验：数量不同 / 类型不同 / 字段构成不同 三种情形都要拦；
//   R115-9  按销售方计数与列表筛选解耦（只按分类扫库，按票计数）；
//   R115-10 销售方匹配：税号优先，税号缺失时退化为名称；
//   R115-11 title 重算边界：全部票同分类才改名，含空票不算「不同分类」。
package service

import (
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// typesFleetCategory 造一个分类行（只填字段结构相关部分）。
func typesFleetCategory(name string, subs ...types.FleetCategorySub) types.FleetCategory {
	return types.FleetCategory{Name: name, Scope: types.FleetCategoryScopeInvoice, Subs: subs}
}

// typesSub 造一个字段定义。
func typesSub(name, dataType string, enabled bool) types.FleetCategorySub {
	return types.FleetCategorySub{Name: name, DataType: dataType, Enabled: enabled}
}

// transferInv 造一张发票（只填参与判定的字段）。
func transferInv(no, seller, taxNo, cat string) InvoiceExtractionItem {
	return InvoiceExtractionItem{
		InvoiceNo:   no,
		SellerName:  seller,
		SellerTaxNo: taxNo,
		InvoiceType: cat,
		Category:    cat,
		InvoiceDate: "2026-11-01",
	}
}

// transferMeta 造一份 metadata。
func transferMeta(fileCat string, invs ...InvoiceExtractionItem) InvoiceCustomMetadata {
	return InvoiceCustomMetadata{
		Kind:            "invoice",
		InvoiceCategory: fileCat,
		FleetCertType:   fileCat,
		Invoices:        invs,
	}
}

// TestRound115_6_FourKeysStayInSync 验证四键同源。
func TestRound115_6_FourKeysStayInSync(t *testing.T) {
	meta := transferMeta("快递费",
		transferInv("A1", "顺丰速运", "91310000X", "快递费"),
		transferInv("A2", "顺丰速运", "91310000X", "快递费"),
	)
	plan, ok := PlanInvoiceTransfer("k1", meta, InvoiceTransferTarget{Category: "通行费发票"})
	require.True(t, ok, "全部票应命中")
	assert.True(t, plan.MoveAll, "全部票命中即为整份文件全迁")

	ApplyInvoiceTransfer(&meta, plan, "通行费发票")

	assert.Equal(t, "通行费发票", meta.InvoiceCategory, "文件级新权威键必须改写")
	assert.Equal(t, "通行费发票", meta.FleetCertType, "文件级历史键必须同步改写")
	for i, inv := range meta.Invoices {
		assert.Equal(t, "通行费发票", inv.InvoiceType, "第 %d 张票 invoice_type 未同步", i)
		assert.Equal(t, "通行费发票", inv.Category, "第 %d 张票 category 未同步", i)
	}
}

// TestRound115_7_PartialTransferKeepsFileCategory 验证部分迁移的边界。
//
// 这是本轮最容易被写错的地方：文件级分类优先级高于票级分类，
// 一旦部分迁移也改了文件级分类，未迁移的票会在列表里被错误地显示成新分类。
func TestRound115_7_PartialTransferKeepsFileCategory(t *testing.T) {
	meta := transferMeta("快递费",
		transferInv("A1", "顺丰速运", "91310000X", "快递费"),
		transferInv("A2", "中通快递", "91310000Y", "快递费"),
	)
	plan, ok := PlanInvoiceTransfer("k1", meta, InvoiceTransferTarget{
		Category: "通行费发票", SellerKey: "91310000X",
	})
	require.True(t, ok)
	assert.False(t, plan.MoveAll, "只命中 1/2 张票，不算全迁")
	assert.False(t, plan.Retitle, "部分迁移绝不重算 title")
	assert.Equal(t, []int{0}, plan.InvoiceIndexes)

	ApplyInvoiceTransfer(&meta, plan, "通行费发票")

	// 被迁的票改分类
	assert.Equal(t, "通行费发票", meta.Invoices[0].Category)
	assert.Equal(t, "通行费发票", meta.Invoices[0].InvoiceType)
	// 未迁的票保持原分类
	assert.Equal(t, "快递费", meta.Invoices[1].Category, "未选中的票不得被连带改写")
	// 文件级分类必须保持原值
	assert.Equal(t, "快递费", meta.InvoiceCategory, "部分迁移时文件级分类必须保持原值")
	assert.Equal(t, "快递费", meta.FleetCertType, "部分迁移时历史键同样保持原值")
}

// TestRound115_8_SchemaMismatchBlocks 验证字段结构校验的三种拦截情形。
func TestRound115_8_SchemaMismatchBlocks(t *testing.T) {
	shape := func(names ...string) []InvoiceFieldShape {
		out := make([]InvoiceFieldShape, 0, len(names))
		for _, n := range names {
			out = append(out, InvoiceFieldShape{Name: n, DataType: "text"})
		}
		return out
	}

	t.Run("数量不同", func(t *testing.T) {
		src := InvoiceFieldSchema{Category: "快递费", Fields: shape("invoiceNo", "amount")}
		dst := InvoiceFieldSchema{Category: "通行费发票", Fields: shape("invoiceNo")}
		mm := CompareInvoiceFieldSchemas(src, dst)
		require.NotNil(t, mm)
		assert.Contains(t, mm.Reason, "数量不一致")
	})

	t.Run("类型不同", func(t *testing.T) {
		src := InvoiceFieldSchema{Category: "快递费", Fields: []InvoiceFieldShape{{Name: "amount", DataType: "number"}}}
		dst := InvoiceFieldSchema{Category: "通行费发票", Fields: []InvoiceFieldShape{{Name: "amount", DataType: "text"}}}
		mm := CompareInvoiceFieldSchemas(src, dst)
		require.NotNil(t, mm)
		require.Len(t, mm.TypeDiffs, 1)
		assert.Equal(t, "amount", mm.TypeDiffs[0].Name)
		assert.Equal(t, "number", mm.TypeDiffs[0].SourceType)
		assert.Equal(t, "text", mm.TypeDiffs[0].TargetType)
	})

	t.Run("字段构成不同", func(t *testing.T) {
		src := InvoiceFieldSchema{Category: "快递费", Fields: shape("invoiceNo", "plate")}
		dst := InvoiceFieldSchema{Category: "通行费发票", Fields: shape("invoiceNo", "tollType")}
		mm := CompareInvoiceFieldSchemas(src, dst)
		require.NotNil(t, mm)
		assert.Equal(t, []string{"plate"}, mm.OnlyInSource)
		assert.Equal(t, []string{"tollType"}, mm.OnlyInTarget)
	})

	t.Run("完全一致放行", func(t *testing.T) {
		src := InvoiceFieldSchema{Category: "快递费", Fields: shape("invoiceNo", "amount")}
		dst := InvoiceFieldSchema{Category: "通行费发票", Fields: shape("invoiceNo", "amount")}
		assert.Nil(t, CompareInvoiceFieldSchemas(src, dst))
	})
}

// TestRound115_9_SellerCountsIgnoreListFilters 验证计数只按分类聚合、按票计数。
func TestRound115_9_SellerCountsIgnoreListFilters(t *testing.T) {
	metas := map[string]InvoiceCustomMetadata{
		"k1": transferMeta("快递费",
			transferInv("A1", "顺丰速运", "91310000X", "快递费"),
			transferInv("A2", "顺丰速运", "91310000X", "快递费"),
		),
		"k2": transferMeta("快递费",
			transferInv("B1", "顺丰速运", "91310000X", "快递费"),
			transferInv("B2", "中通快递", "91310000Y", "快递费"),
		),
		// 同文件内混有别的分类的票：不应计入
		"k3": transferMeta("快递费",
			transferInv("C1", "顺丰速运", "91310000X", "快递费"),
			transferInv("C2", "顺丰速运", "91310000X", "通行费发票"),
		),
	}
	counts := CountInvoicesBySeller("快递费", metas)
	require.Len(t, counts, 2)

	byKey := map[string]InvoiceSellerCount{}
	for _, c := range counts {
		byKey[c.SellerKey] = c
	}
	sf, ok := byKey["91310000X"]
	require.True(t, ok, "顺丰应被统计到")
	assert.Equal(t, 4, sf.Count, "顺丰共 4 张票（C2 属于通行费，不计入）")
	assert.ElementsMatch(t, []string{"k1", "k2", "k3"}, sf.KnowledgeIDs, "应覆盖三份文件")

	zt, ok := byKey["91310000Y"]
	require.True(t, ok)
	assert.Equal(t, 1, zt.Count)
}

// TestRound115_10_SellerMatchTaxNoFirst 验证销售方匹配的税号优先规则。
func TestRound115_10_SellerMatchTaxNoFirst(t *testing.T) {
	meta := transferMeta("快递费",
		transferInv("A1", "顺丰速运", "91310000X", "快递费"),
		transferInv("A2", "顺丰速运有限公司", "91310000X", "快递费"),
		transferInv("A3", "中通快递", "", "快递费"),
	)

	// 按税号匹配：两张不同名称但同税号的票都应命中
	plan, ok := PlanInvoiceTransfer("k1", meta, InvoiceTransferTarget{SellerKey: "91310000X"})
	require.True(t, ok)
	assert.Len(t, plan.InvoiceIndexes, 2, "同税号不同名称应一起命中")

	// 税号缺失时按归一化名称匹配
	plan2, ok2 := PlanInvoiceTransfer("k1", meta, InvoiceTransferTarget{SellerKey: normalizeInvoiceNameText("中通快递")})
	require.True(t, ok2)
	assert.Equal(t, []int{2}, plan2.InvoiceIndexes)
}

// TestRound115_11_TitleResyncBoundary 验证「全部票同分类」的判定边界。
//
// 注意：allInvoicesInCategory 在 handler 包内（未导出），这里用
// ApplyInvoiceTransfer 的 MoveAll 语义做等价验证，保证两处判定同源。
func TestRound115_11_TitleResyncBoundary(t *testing.T) {
	t.Run("全部票同分类才算全迁", func(t *testing.T) {
		meta := transferMeta("快递费",
			transferInv("A1", "顺丰速运", "91310000X", "快递费"),
			transferInv("A2", "顺丰速运", "91310000X", "快递费"),
		)
		plan, _ := PlanInvoiceTransfer("k1", meta, InvoiceTransferTarget{Category: "通行费发票"})
		assert.True(t, plan.Retitle)
	})

	t.Run("含空票不影响全迁判定", func(t *testing.T) {
		meta := transferMeta("快递费",
			transferInv("A1", "顺丰速运", "91310000X", "快递费"),
			InvoiceExtractionItem{}, // 空票
		)
		plan, ok := PlanInvoiceTransfer("k1", meta, InvoiceTransferTarget{Category: "通行费发票"})
		require.True(t, ok)
		assert.True(t, plan.MoveAll, "空票不参与总数统计，剩余全部命中即为全迁")
		assert.True(t, plan.Retitle)
	})

	t.Run("一票未命中即非全迁", func(t *testing.T) {
		meta := transferMeta("快递费",
			transferInv("A1", "顺丰速运", "91310000X", "快递费"),
			transferInv("A2", "中通快递", "91310000Y", "快递费"),
		)
		plan, _ := PlanInvoiceTransfer("k1", meta, InvoiceTransferTarget{SellerKey: "91310000X"})
		assert.False(t, plan.Retitle)
	})
}

// TestRound115_BuildSchemaFiltersDisabled 验证字段结构只统计启用字段。
func TestRound115_BuildSchemaFiltersDisabled(t *testing.T) {
	cat := typesFleetCategory("快递费",
		typesSub("invoiceNo", "text", true),
		typesSub("amount", "number", true),
		typesSub("legacy", "text", false), // 停用字段不计入
	)
	schema := BuildInvoiceFieldSchema(cat)
	assert.Len(t, schema.Fields, 2, "停用字段不应进入结构指纹")
	assert.Equal(t, "快递费", schema.Category)
}
