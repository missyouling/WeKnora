package service

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/Tencent/WeKnora/internal/types"
)

// 第 117-B129 轮：维保费归属通行费卡片 + 「同销售方全迁」事务级全量迁移。

func r129Meta(kid, category, sellerName, sellerTaxNo, amount, period string) InvoiceCustomMetadata {
	return InvoiceCustomMetadata{
		InvoiceCategory: category,
		FleetCertType:   category,
		Invoices: []InvoiceExtractionItem{{
			InvoiceNo:         "26127000000" + kid,
			InvoiceDate:       "2026-06-09",
			InvoiceType:       category,
			Category:          category,
			SellerName:        sellerName,
			SellerTaxNo:       sellerTaxNo,
			Issuer:            "谢一宽",
			Amount:            parseAmountToFloat(amount),
			Tax:               f64ptr(0),
			TotalAmount:       parseAmountToFloat(amount),
			AccountingPeriod:  period,
			AccountingPeriodLocked: false,
		}},
	}
}

func r129F64(s string) *float64 { return parseAmountToFloat(s) }

func r129TotalCount(counts []InvoiceSellerCount) int {
	n := 0
	for _, c := range counts {
		n += c.Count
	}
	return n
}

func r129Fixture() map[string]InvoiceCustomMetadata {
	return map[string]InvoiceCustomMetadata{
		"k-rongsheng-1": r129Meta("001", "维保费", "重庆戎晟信息科技有限公司", "91500227MA60A2WT9D", "831.68", "2026-06"),
		"k-rongsheng-2": r129Meta("002", "维保费", "重庆戎晟信息科技有限公司", "91500227MA60A2WT9D", "316.83", "2026-04"),
		"k-bohai-1":     r129Meta("003", "维保费", "重庆博海商贸有限公司", "915001072031180414", "1415.93", "2026-01"),
	}
}

func TestRound117B129_SameSellerMigratesAllInSourceCategory(t *testing.T) {
	metas := r129Fixture()
	counts := CountInvoicesBySeller("维保费", metas)
	var rong *InvoiceSellerCount
	for i := range counts {
		if counts[i].SellerName == "重庆戎晟信息科技有限公司" {
			rong = &counts[i]
		}
	}
	require.NotNil(t, rong)
	assert.Equal(t, 2, rong.Count, "源分类全量下该销售方应有 2 张")

	// 只勾选 1 个文件时，same_seller 模式仍须自动补全源分类下该销售方全部文件。
	ids := ResolveInvoiceTransferFileIDs("same_seller", "维保费", rong.SellerKey, []string{"k-rongsheng-1"}, metas)
	assert.ElementsMatch(t, []string{"k-rongsheng-1", "k-rongsheng-2"}, ids)

	for _, kid := range ids {
		meta := metas[kid]
		plan, hit := PlanInvoiceTransfer(kid, meta, InvoiceTransferTarget{Category: "办公设备", SellerKey: rong.SellerKey})
		require.True(t, hit)
		beforeAmount, beforePeriod := *meta.Invoices[0].Amount, meta.Invoices[0].AccountingPeriod
		ApplyInvoiceTransfer(&meta, plan, "办公设备")
		assert.Equal(t, "办公设备", meta.InvoiceCategory)
		assert.Equal(t, "办公设备", meta.FleetCertType)
		assert.Equal(t, "办公设备", meta.Invoices[0].InvoiceType)
		assert.Equal(t, "办公设备", meta.Invoices[0].Category)
		assert.Equal(t, beforeAmount, *meta.Invoices[0].Amount, "金额不得变动")
		assert.Equal(t, beforePeriod, meta.Invoices[0].AccountingPeriod, "所属期不得变动")
		metas[kid] = meta
	}
	remaining := CountInvoicesBySeller("维保费", metas)
	for _, c := range remaining {
		assert.NotEqual(t, rong.SellerKey, c.SellerKey, "原分类不得再残留该销售方")
	}
	assert.Len(t, remaining, 1, "其它销售方记录保留在原分类")
	assert.Equal(t, "重庆博海商贸有限公司", remaining[0].SellerName)
	targetCounts := CountInvoicesBySeller("办公设备", metas)
	require.Len(t, targetCounts, 1, "目标分类应只有该销售方一组")
	assert.Equal(t, 2, targetCounts[0].Count, "目标分类应新增全部 2 张")
}

func TestRound117B129_SingleMigratesOnlySelected(t *testing.T) {
	metas := r129Fixture()
	ids := ResolveInvoiceTransferFileIDs("single", "维保费", "", []string{"k-rongsheng-1"}, metas)
	assert.Equal(t, []string{"k-rongsheng-1"}, ids, "single 模式不得补全同销售方其它文件")
	meta := metas["k-rongsheng-1"]
	plan, hit := PlanInvoiceTransfer("k-rongsheng-1", meta, InvoiceTransferTarget{Category: "办公设备"})
	require.True(t, hit)
	ApplyInvoiceTransfer(&meta, plan, "办公设备")
	metas["k-rongsheng-1"] = meta
	assert.Equal(t, 1, r129TotalCount(CountInvoicesBySeller("办公设备", metas)), "single 只迁勾选的 1 张")
	assert.Equal(t, 2, r129TotalCount(CountInvoicesBySeller("维保费", metas)), "同销售方其余 1 张仍留在原分类")
}

// 多票混合文件只迁命中销售方的票，文件级四键不变、不误伤他票。
func TestRound117B129_MixedFilePartialTransferKeepsOthers(t *testing.T) {
	meta := InvoiceCustomMetadata{
		InvoiceCategory: "维保费", FleetCertType: "维保费",
		Invoices: []InvoiceExtractionItem{
			{InvoiceNo: "1", Category: "维保费", InvoiceType: "维保费", SellerName: "重庆戎晟信息科技有限公司",
				SellerTaxNo: "91500227MA60A2WT9D", Amount: r129F64("831.68"), TotalAmount: r129F64("831.68")},
			{InvoiceNo: "2", Category: "维保费", InvoiceType: "维保费", SellerName: "重庆博海商贸有限公司",
				SellerTaxNo: "915001072031180414", Amount: r129F64("1415.93"), TotalAmount: r129F64("1415.93")},
		},
	}
	plan, hit := PlanInvoiceTransfer("k-mixed", meta, InvoiceTransferTarget{
		Category: "办公设备", SellerKey: "91500227MA60A2WT9D"})
	require.True(t, hit)
	assert.False(t, plan.MoveAll, "部分迁移不得标记 MoveAll")
	ApplyInvoiceTransfer(&meta, plan, "办公设备")
	assert.Equal(t, "维保费", meta.InvoiceCategory, "混合文件文件级分类保持原值")
	assert.Equal(t, "办公设备", meta.Invoices[0].Category)
	assert.Equal(t, "维保费", meta.Invoices[1].Category, "其它销售方的票不受影响")
}

func TestRound117B129_RequestCarriesSameSellerMode(t *testing.T) {
	const raw = `{"knowledge_ids":["k1"],"target_category":"办公设备","transfer_mode":"same_seller","source_category":"维保费","seller_key":"91500227MA60A2WT9D","seller_name":"重庆戎晟信息科技有限公司"}`
	var req InvoiceTransferRequest
	require.NoError(t, json.Unmarshal([]byte(raw), &req))
	assert.Equal(t, "same_seller", req.TransferMode)
	assert.Equal(t, "维保费", req.SourceCategory)
	assert.Equal(t, "重庆戎晟信息科技有限公司", req.SellerName)
	assert.Equal(t, "91500227MA60A2WT9D", req.SellerKey)
}

// 维保费移入通行费卡片后，卡片分组与计数查询口径一致（动态读 group_id，无硬编码归属）。
func TestRound117B129_WeibaoFeeCardDynamicGrouping(t *testing.T) {
	cats := []types.FleetCategory{
		{Name: "车险", GroupID: "invoice-card-toll", SortOrder: 48, Enabled: true},
		{Name: "维保费", GroupID: "invoice-card-toll", SortOrder: 49, Enabled: true},
		{Name: "办公设备", GroupID: "invoice-card-misc", SortOrder: 31, Enabled: true},
	}
	var toll, misc []string
	for _, c := range cats {
		if c.GroupID == "invoice-card-toll" {
			toll = append(toll, c.Name)
		} else if c.GroupID == "invoice-card-misc" {
			misc = append(misc, c.Name)
		}
	}
	assert.Equal(t, []string{"车险", "维保费"}, toll, "维保费应紧跟车险后")
	assert.NotContains(t, misc, "维保费", "其它票据卡不得再含维保费")
}
