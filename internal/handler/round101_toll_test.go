// 第 101 轮门禁：P0 通行费归类回归修复 + 上传归属强锁定 + 滚动最近一个月。
//
// 需求逐条：
//  ① 误归「其它发票」的通行费文件必须按四键恢复为「通行费发票」，且不误伤真「其它发票」；
//  ② 根因修复：ClassifyMiscInvoice 对通行费输入不得再兜底成「其它发票」；
//  ③ 恢复迁移幂等：连续执行两次结果一致；
//  ④ 上传归属强锁定：用户指定分类高于模型输出与自定义识别规则。
package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/Tencent/WeKnora/internal/application/service"
	"github.com/Tencent/WeKnora/internal/types"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func newRound101DB(t *testing.T) *gorm.DB {
	t.Helper()
	dsn := fmt.Sprintf("file:%s?mode=memory&cache=shared", t.Name())
	db, err := gorm.Open(sqlite.Open(dsn), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if err := db.AutoMigrate(&types.FleetCategory{}, &types.KnowledgeBase{}, &types.Knowledge{}); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	return db
}

// tollMeta 构造一份「通行费电子票据汇总单」形态的 custom_metadata。
// category 为该文件当前的 invoice_category（用于构造误归脏数据）。
func tollMeta(category string) types.JSON {
	raw := map[string]interface{}{
		"kind":             "invoice",
		"invoice_category": category,
		"fleet_cert_type":  category,
		"extract_status":   "success",
		"invoices": []interface{}{
			map[string]interface{}{
				"invoice_no":   "26507000000358964599",
				"invoice_type": category,
				"category":     category,
				"invoice_date": "2026-09-05",
				"seller_name":  "重庆铁发遂渝高速公路有限公司",
				"total_amount": 123.45,
				"remark":       "车牌号：渝C87567；通行日期起：20260905；通行日期止：20260922",
			},
		},
	}
	b, _ := json.Marshal(raw)
	return types.JSON(b)
}

// miscMeta 构造一份真「其它」（办公用品，不应被恢复）。
//
// 第 117-B11 轮：字典把「其它发票」改名为「其它」，fixture 必须用当前名，
// 否则它与 ClassifyMiscInvoice 的返回值（常量 InvoiceSubOtherInvoice = 其它）
// 不一致，测试会误判为「被误改」。
func miscMeta() types.JSON {
	raw := map[string]interface{}{
		"kind":             "invoice",
		"invoice_category": "其它",
		"fleet_cert_type":  "其它",
		"extract_status":   "success",
		"invoices": []interface{}{
			map[string]interface{}{
				"invoice_no":   "26507000000111111111",
				"invoice_type": "其它",
				"category":     "其它",
				"invoice_date": "2026-10-01",
				"seller_name":  "某某文具店",
				"total_amount": 88.00,
			},
		},
	}
	b, _ := json.Marshal(raw)
	return types.JSON(b)
}

// TestRound101MiscRulesHasToll 根因修复：通行费输入不得被兜底成「其它发票」。
//
// 真机根因：miscRules 只有快递/收据/办公三组关键词，通行费一律兜底「其它发票」，
// 导致 131 个通行费汇总单被写进「其它发票」、通行费卡片归零。
func TestRound101MiscRulesHasToll(t *testing.T) {
	cases := []invoiceClassifyInput{
		{FileName: "通行费电子票据汇总单(发票).pdf"},
		{Sellers: []string{"重庆北新渝长高速公路建设有限公司"}},
		{Remarks: []string{"车牌号：渝C87567；通行日期起：20260905"}},
		{ItemNames: []string{"通行费"}},
	}
	for i, in := range cases {
		if got := ClassifyMiscInvoice(in); got != InvoiceCatToll {
			t.Fatalf("case %d: 通行费输入必须判为 %q，实际 %q", i, InvoiceCatToll, got)
		}
	}
	// 真「其它」仍兜底「其它发票」，不得被误判成通行费
	if got := ClassifyMiscInvoice(invoiceClassifyInput{FileName: "杂项票据.pdf"}); got != InvoiceSubOtherInvoice {
		t.Fatalf("非通行费输入必须兜底 %q，实际 %q", InvoiceSubOtherInvoice, got)
	}
}

// TestRound101TollRestore 误归记录恢复：四键同步、零误伤、幂等。
func TestRound101TollRestore(t *testing.T) {
	db := newRound101DB(t)
	h := &FleetHandler{db: db}
	ctx := context.Background()

	rows := []types.Knowledge{
		// 已正确的通行费：不应被改动
		{ID: "k-toll-ok", FileName: "通行费电子票据汇总单(发票).pdf",
			CustomMetadata: tollMeta(InvoiceCatToll)},
		// 误归的通行费（文件名命中）
		{ID: "k-toll-bad1", FileName: "通行费电子票据汇总单(发票).pdf",
			CustomMetadata: tollMeta(InvoiceSubOtherInvoice)},
		// 误归的通行费（文件名不含「汇总单」，靠 seller/remark 命中）
		{ID: "k-toll-bad2", FileName: "高速票据.pdf",
			CustomMetadata: tollMeta(InvoiceSubOtherInvoice)},
		// 真其它发票：不得被恢复
		{ID: "k-misc-ok", FileName: "杂项票据.pdf",
			CustomMetadata: miscMeta()},
	}
	kb := types.KnowledgeBase{ID: "kb-invoice-101", Name: "日常事务-发票"}
	if err := db.Create(&kb).Error; err != nil {
		t.Fatalf("create kb: %v", err)
	}
	for i := range rows {
		rows[i].KnowledgeBaseID = kb.ID
		if err := db.Create(&rows[i]).Error; err != nil {
			t.Fatalf("create row %d: %v", i, err)
		}
	}

	stats, err := h.DaFixTollCategory101(ctx)
	if err != nil {
		t.Fatalf("restore: %v", err)
	}
	if stats.Restored != 2 {
		t.Fatalf("应恢复 2 个文件，实际 %d（scanned=%d skipped=%d）", stats.Restored, stats.Scanned, stats.AlreadyToll)
	}

	// 逐条校验四键
	check := func(id, wantCat string) {
		var k types.Knowledge
		if err := db.Where("id = ?", id).First(&k).Error; err != nil {
			t.Fatalf("reload %s: %v", id, err)
		}
		var m struct {
			InvoiceCategory string           `json:"invoice_category"`
			FleetCertType   string           `json:"fleet_cert_type"`
			Invoices        []map[string]any `json:"invoices"`
		}
		if err := json.Unmarshal(k.CustomMetadata, &m); err != nil {
			t.Fatalf("%s: unmarshal: %v", id, err)
		}
		if m.InvoiceCategory != wantCat {
			t.Fatalf("%s: invoice_category 期望 %q，实际 %q", id, wantCat, m.InvoiceCategory)
		}
		if m.FleetCertType != wantCat {
			t.Fatalf("%s: fleet_cert_type 期望 %q，实际 %q", id, wantCat, m.FleetCertType)
		}
		for j, inv := range m.Invoices {
			if got, _ := inv["invoice_type"].(string); got != wantCat {
				t.Fatalf("%s: invoices[%d].invoice_type 期望 %q，实际 %q", id, j, wantCat, got)
			}
			if got, _ := inv["category"].(string); got != wantCat {
				t.Fatalf("%s: invoices[%d].category 期望 %q，实际 %q", id, j, wantCat, got)
			}
		}
	}
	check("k-toll-ok", InvoiceCatToll)
	check("k-toll-bad1", InvoiceCatToll)
	check("k-toll-bad2", InvoiceCatToll)
	check("k-misc-ok", InvoiceSubOtherInvoice)

	// 幂等：第二次不应再恢复任何文件
	stats2, err := h.DaFixTollCategory101(ctx)
	if err != nil {
		t.Fatalf("second restore: %v", err)
	}
	if stats2.Restored != 0 {
		t.Fatalf("幂等失败：第二次仍恢复了 %d 个文件", stats2.Restored)
	}
}

// TestRound101ApplyPrecedenceLocksUserCategory 上传归属强锁定：
// certType 非空时，无论模型/规则返回什么，四键必须等于用户所选分类。
func TestRound101ApplyPrecedenceLocksUserCategory(t *testing.T) {
	db := newRound101DB(t)
	h := &BusinessExtractHandler{db: db}
	ctx := context.Background()

	// 构造一个启用的「通行费发票」分类，使 activeTypes 包含它
	cat := types.FleetCategory{
		ID: "cat-101-toll", TenantID: 0, Scope: "invoice", Name: InvoiceCatToll,
		Enabled: true,
		Subs:    []types.FleetCategorySub{{Name: "invoiceNo", Label: "发票号码", Enabled: true, DataType: "text"}},
	}
	if err := db.Create(&cat).Error; err != nil {
		t.Fatalf("create category: %v", err)
	}

	// 模拟 LLM 返回各种「错误」分类
	for _, modelSaid := range []string{"其它发票", "普通发票", "其它票据", ""} {
		meta := service.InvoiceCustomMetadata{
			Kind: "invoice",
			Invoices: []service.InvoiceExtractionItem{{
				InvoiceNo:   "12345678",
				InvoiceType: modelSaid,
				Category:    modelSaid,
			}},
		}
		h.applyInvoiceUserCategoryPrecedence(ctx, &meta, InvoiceCatToll)

		if meta.InvoiceCategory != InvoiceCatToll {
			t.Fatalf("模型说 %q：invoice_category 必须锁定为 %q，实际 %q",
				modelSaid, InvoiceCatToll, meta.InvoiceCategory)
		}
		if meta.FleetCertType != InvoiceCatToll {
			t.Fatalf("模型说 %q：fleet_cert_type 必须锁定为 %q，实际 %q",
				modelSaid, InvoiceCatToll, meta.FleetCertType)
		}
		for i, inv := range meta.Invoices {
			if inv.InvoiceType != InvoiceCatToll {
				t.Fatalf("模型说 %q：invoices[%d].invoice_type 必须锁定为 %q，实际 %q",
					modelSaid, i, InvoiceCatToll, inv.InvoiceType)
			}
			if inv.Category != InvoiceCatToll {
				t.Fatalf("模型说 %q：invoices[%d].category 必须锁定为 %q，实际 %q",
					modelSaid, i, InvoiceCatToll, inv.Category)
			}
		}
	}
}

// TestRound101RollingMonthRange 默认区间 = 滚动最近一个月（跨年 / 大小月 / 闰年）。
func TestRound101RollingMonthRange(t *testing.T) {
	loc := time.UTC
	cases := []struct {
		now  time.Time
		from string
		to   string
		why  string
	}{
		{time.Date(2026, 12, 8, 0, 0, 0, 0, loc), "2026-11-08", "2026-12-08", "常规跨月"},
		{time.Date(2026, 1, 15, 0, 0, 0, 0, loc), "2025-12-15", "2026-01-15", "跨年"},
		{time.Date(2026, 3, 31, 0, 0, 0, 0, loc), "2026-02-28", "2026-03-31", "大月推非闰年 2 月"},
		{time.Date(2024, 3, 31, 0, 0, 0, 0, loc), "2024-02-29", "2024-03-31", "大月推闰年 2 月"},
		{time.Date(2026, 5, 31, 0, 0, 0, 0, loc), "2026-04-30", "2026-05-31", "大月推小月"},
		{time.Date(2026, 3, 1, 0, 0, 0, 0, loc), "2026-02-01", "2026-03-01", "月初不下推"},
	}
	for _, c := range cases {
		gotFrom, gotTo := defaultInvoiceMonthRange(c.now)
		if gotFrom != c.from || gotTo != c.to {
			t.Fatalf("%s：期望 [%s, %s]，实际 [%s, %s]", c.why, c.from, c.to, gotFrom, gotTo)
		}
	}
}
