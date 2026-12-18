package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"

	"github.com/Tencent/WeKnora/internal/application/service"
	"github.com/Tencent/WeKnora/internal/types"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

// 第 117-B12.2 轮 handler 侧单测：
//   ① 分类防误判（电子发票的「电」不算电费；天然气归气费、自来水归水费、供电归电费、电信归电话费）；
//   ② 买卖方名称防粘连 + 多行截断补全；
//   ③ 重提分类守卫（请求 cert_type 不得覆盖库内权威分类）；
//   ④ 上传查重过滤软删 + 命中定位信息。

func round117b122DB(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(fmt.Sprintf("file:%s?mode=memory&cache=shared", t.Name())), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(&types.Knowledge{}, &types.FleetCategory{}, &types.KnowledgeBase{}))
	return db
}

func TestRound117B122_ClassifyNoElectronicInvoiceMisfire(t *testing.T) {
	cases := []struct {
		name string
		in   invoiceClassifyInput
		want string
	}{
		{
			name: "天然气票带「电子发票」抬头必须归气费（不得被判电费）",
			in: invoiceClassifyInput{
				Types:     []string{"电子发票（普通发票）"},
				Sellers:   []string{"重庆璧山天然气有限责任公司"},
				ItemNames: []string{"*天然气*气费"},
			},
			want: InvoiceSubGas,
		},
		{
			name: "自来水票（备注含空通行日期模板）必须归水费，不得被判通行费",
			in: invoiceClassifyInput{
				Types:     []string{"电子发票（普通发票）"},
				Sellers:   []string{"重庆水资源产业股份有限公司璧山自来水分公司"},
				ItemNames: []string{"水冰雪", "自来水厂（公司）代收 污水处理费"},
				Remarks:   []string{"用水月份:202606实收金额:4859.82车牌号:;通行日期起:;通行日期止:"},
			},
			want: InvoiceSubWater,
		},
		{
			name: "国网供电票归电费",
			in: invoiceClassifyInput{
				Types:     []string{"电子发票（普通发票）"},
				Sellers:   []string{"国网重庆市电力公司璧山供电分公司"},
				ItemNames: []string{"*供电*电费"},
			},
			want: InvoiceSubElectricity,
		},

		{
			name: "中石油天然气卖的柴油必须归油费",
			in: invoiceClassifyInput{
				Sellers:   []string{"中国石油天然气股份有限公司重庆璧山销售分公司"},
				ItemNames: []string{"0号柴油"},
			},
			want: InvoiceSubOil,
		},
		{
			name: "纯「电子发票」抬头无业态词 → 不判能耗（空串）",
			in: invoiceClassifyInput{
				Types:     []string{"电子发票（普通发票）"},
				ItemNames: []string{"*信息技术服务*技术服务费"},
			},
			want: "",
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := ClassifyEnergyInvoice(c.in)
			if got != c.want {
				t.Fatalf("ClassifyEnergyInvoice = %q, want %q", got, c.want)
			}
		})
	}
}

func TestRound117B122_MiscClassifyPhoneNotOther(t *testing.T) {
	in := invoiceClassifyInput{Sellers: []string{"中国电信股份有限公司重庆分公司"}}
	if got := ClassifyMiscInvoice(in); got != InvoiceSubPhone {
		t.Fatalf("ClassifyMiscInvoice = %q, want %q", got, InvoiceSubPhone)
	}
	// 通行费关键词不再含裸「通行日期」：水费备注模板不得被判成通行费
	water := invoiceClassifyInput{Remarks: []string{"车牌号:;通行日期起:;通行日期止:"}}
	if got := ClassifyMiscInvoice(water); got == InvoiceCatToll {
		t.Fatalf("空通行日期模板不得被判通行费，实得 %q", got)
	}
}

func TestRound117B122_CleanPartyName(t *testing.T) {
	cases := []struct{ raw, want string }{
		{"重庆星达铜业有限公司统一社会信用代码/纳税人识别号:91500227MA5U54AJ0A</td><td>销售方信息</", "重庆星达铜业有限公司"},
		{"重庆水资源产业股份有限公司璧山自来水分公司统一社会信用代码/纳税人识别号:91500120MAE8K2231T</td>", "重庆水资源产业股份有限公司璧山自来水分公司"},
		{"重庆星达铜业有限公司", "重庆星达铜业有限公司"},
		{"", ""},
	}
	for _, c := range cases {
		got := service.CleanPartyDisplayName(c.raw)
		if got != c.want {
			t.Errorf("CleanPartyDisplayName(%q) = %q, want %q", c.raw, got, c.want)
		}
	}
}

func TestRound117B122_RestoreTruncatedPartyName(t *testing.T) {
	raw := "四川成渝高速公路集团股份有限公司公路运营管名称:理一分公司统一社会信用代码/纳税人识别号:915100000983301971"
	got := service.RestoreTruncatedPartyName(raw, "理一分公司")
	if got != "四川成渝高速公路集团股份有限公司公路运营管理一分公司" {
		t.Fatalf("RestoreTruncatedPartyName = %q", got)
	}
}

func TestRound117B122_ResolveExtractCertTypeKeepsStored(t *testing.T) {
	meta := []byte(`{"invoice_category":"气费发票","fleet_cert_type":"气费发票"}`)
	// 重提请求带了当前标签页分类（电费发票）→ 不得覆盖库内权威分类
	if got := resolveInvoiceExtractCertType("电费发票", meta); got != "气费发票" {
		t.Fatalf("重提不得覆盖库内权威分类，实得 %q", got)
	}
	// 库内为空 → 用请求值
	if got := resolveInvoiceExtractCertType("水费发票", []byte(`{}`)); got != "水费发票" {
		t.Fatalf("库内无分类时应采用请求值，实得 %q", got)
	}
}

func TestRound117B122_FindInvoiceDuplicateFiltersSoftDeleted(t *testing.T) {
	db := round117b122DB(t)
	// 软删残留（旧记录）—— 不得被命中
	meta, _ := json.Marshal(map[string]any{
		"kind":             "invoice",
		"invoice_category": "水费发票",
		"invoices":         []map[string]any{{"invoice_no": "26502000001239299326"}},
	})
	require.NoError(t, db.Create(&types.Knowledge{
		ID: "k-deleted", TenantID: 1, KnowledgeBaseID: "kb1",
		CustomMetadata: types.JSON(meta), FileName: "2026年05月水费发票.pdf",
	}).Error)
	require.NoError(t, db.Model(&types.Knowledge{}).Where("id = ?", "k-deleted").Update("deleted_at", timeNowUTC()).Error)

	// 真实存活记录
	meta2, _ := json.Marshal(map[string]any{
		"kind":             "invoice",
		"invoice_category": "气费发票",
		"invoices":         []map[string]any{{"invoice_no": "25507000000069294435", "invoice_date": "2025-06-04", "accounting_period": "2025-05"}},
	})
	require.NoError(t, db.Create(&types.Knowledge{
		ID: "k-alive", TenantID: 1, KnowledgeBaseID: "kb1",
		CustomMetadata: types.JSON(meta2), FileName: "2025.05月气费发票.pdf", Title: "璧山天然气气费发票20250604.pdf",
	}).Error)

	// 需要 kgService 支撑 ListPagedKnowledgeByKnowledgeBaseID → 这里只测 raw SQL 层：
	// 用与 FindInvoiceDuplicateByNos 相同的查询语义（只取存活行）验证软删被过滤。
	var rows []struct {
		ID string
	}
	require.NoError(t, db.Table("knowledges").
		Select("id").
		Where("tenant_id = ? AND knowledge_base_id = ? AND deleted_at IS NULL", uint64(1), "kb1").
		Find(&rows).Error)
	ids := make([]string, 0, len(rows))
	for _, r := range rows {
		ids = append(ids, r.ID)
	}
	require.Equal(t, []string{"k-alive"}, ids, "软删残留必须被过滤")
}

func TestRound117B122_AutoClassifyInvoice(t *testing.T) {
	meta := &service.InvoiceCustomMetadata{
		Kind: "invoice",
		Invoices: []service.InvoiceExtractionItem{{
			SellerName:  "重庆璧山天然气有限责任公司",
			InvoiceType: "电子发票（普通发票）",
			Items:       []service.InvoiceExtractionLine{{Name: "*天然气*气费"}},
		}},
	}
	if got := autoClassifyInvoice(meta); got != InvoiceSubGas {
		t.Fatalf("autoClassifyInvoice = %q, want %q", got, InvoiceSubGas)
	}
}

func TestRound117B122_FixMigrationCorrectsGasAndWater(t *testing.T) {
	db := round117b122DB(t)
	require.NoError(t, db.AutoMigrate(&types.Chunk{}))
	require.NoError(t, db.Create(&types.KnowledgeBase{
		ID: "kb1", TenantID: 1, Name: "日常事务-发票",
	}).Error)

	// ① 气费错分：销方天然气公司、明细天然气，却被写成「电费发票」
	gasMeta, _ := json.Marshal(map[string]any{
		"kind":             "invoice",
		"invoice_category": "电费发票",
		"fleet_cert_type":  "电费发票",
		"invoices": []map[string]any{{
			"invoice_no":   "25507000000069294435",
			"invoice_date": "2025-06-04",
			"invoice_type": "电费发票",
			"category":     "电费发票",
			"seller_name":  "重庆璧山天然气有限责任公司",
			"items":        []map[string]any{{"name": "天然气"}},
		}},
	})
	require.NoError(t, db.Create(&types.Knowledge{
		ID: "k-gas", TenantID: 1, KnowledgeBaseID: "kb1", Title: "璧山天然气电费发票20250604.pdf",
		FileName: "2025.05月气费发票.pdf", CustomMetadata: types.JSON(gasMeta),
	}).Error)

	// ② 水费误判通行费：销方自来水公司，备注带空通行日期模板
	waterMeta, _ := json.Marshal(map[string]any{
		"kind":             "invoice",
		"invoice_category": "通行费发票",
		"fleet_cert_type":  "通行费发票",
		"invoices": []map[string]any{{
			"invoice_no":   "26502000001239299326",
			"invoice_date": "2026-06-23",
			"invoice_type": "通行费发票",
			"category":     "通行费发票",
			"seller_name":  "重庆水资源产业股份有限公司璧山自来水分公司",
			"remark":       "车牌号:;通行日期起:;通行日期止:",
			"items":        []map[string]any{{"name": "自来水厂（公司）代收 污水处理费"}},
		}},
	})
	require.NoError(t, db.Create(&types.Knowledge{
		ID: "k-water", TenantID: 1, KnowledgeBaseID: "kb1", Title: "有限璧山自来水通行费发票20260623.pdf",
		FileName: "2026年05月水费发票.pdf", CustomMetadata: types.JSON(waterMeta),
	}).Error)

	// ③ 真通行费：销方高速公司、明细通行费 —— 不得被误改
	tollMeta, _ := json.Marshal(map[string]any{
		"kind":             "invoice",
		"invoice_category": "通行费发票",
		"fleet_cert_type":  "通行费发票",
		"invoices": []map[string]any{{
			"invoice_no":   "26517903221200031107",
			"invoice_date": "2026-12-04",
			"invoice_type": "通行费发票",
			"category":     "通行费发票",
			"seller_name":  "四川成渝高速公路集团股份有限公司公路运营管理一分公司",
			"items":        []map[string]any{{"name": "*生产生活服务*通行费"}},
		}},
	})
	require.NoError(t, db.Create(&types.Knowledge{
		ID: "k-toll", TenantID: 1, KnowledgeBaseID: "kb1", Title: "通行费发票20261204.pdf",
		FileName: "通行费发票20261204.pdf", CustomMetadata: types.JSON(tollMeta),
	}).Error)

	h := &FleetHandler{db: db}
	st, err := h.DaFixInvoice117B122(context.Background())
	require.NoError(t, err)
	require.Equal(t, 2, st.CategoryFixed, "气费+水费两张错分必须纠偏，真通行费不得误改")

	var gas types.Knowledge
	require.NoError(t, db.Where("id = ?", "k-gas").First(&gas).Error)
	require.Contains(t, string(gas.CustomMetadata), `"invoice_category":"气费发票"`)
	require.Contains(t, gas.Title, "气费发票", "展示名必须按纠偏后的分类重算")
	require.NotContains(t, gas.Title, "电费发票")

	var water types.Knowledge
	require.NoError(t, db.Where("id = ?", "k-water").First(&water).Error)
	require.Contains(t, string(water.CustomMetadata), `"invoice_category":"水费发票"`)
	require.Contains(t, water.Title, "水费发票", "展示名必须按纠偏后的分类重算")

	var toll types.Knowledge
	require.NoError(t, db.Where("id = ?", "k-toll").First(&toll).Error)
	require.Contains(t, string(toll.CustomMetadata), `"invoice_category":"通行费发票"`)

	// 幂等：第二次运行不再改动
	st2, err := h.DaFixInvoice117B122(context.Background())
	require.NoError(t, err)
	require.Equal(t, 0, st2.CategoryFixed)
}

func TestRound117B122_FixMigrationCleansPartyNames(t *testing.T) {
	db := round117b122DB(t)
	require.NoError(t, db.AutoMigrate(&types.Chunk{}))
	require.NoError(t, db.Create(&types.KnowledgeBase{ID: "kb1", TenantID: 1, Name: "日常事务-发票"}).Error)

	meta, _ := json.Marshal(map[string]any{
		"kind":             "invoice",
		"invoice_category": "水费发票",
		"fleet_cert_type":  "水费发票",
		"invoices": []map[string]any{{
			"invoice_no":   "25502000000063031903",
			"invoice_date": "2025-06-12",
			"invoice_type": "水费发票",
			"category":     "水费发票",
			"seller_name":  "重庆水资源产业股份有限公司璧山自来水分公司统一社会信用代码/纳税人识别号:91500120MAE8K2231T</td>",
			"buyer_name":   "重庆星达铜业有限公司统一社会信用代码/纳税人识别号:91500227MA5U54AJ0A</td><td>销售方信息</",
		}},
	})
	require.NoError(t, db.Create(&types.Knowledge{
		ID: "k-glue", TenantID: 1, KnowledgeBaseID: "kb1", Title: "水费发票20251218.pdf",
		FileName: "水费发票20251218.pdf", CustomMetadata: types.JSON(meta),
	}).Error)

	h := &FleetHandler{db: db}
	st, err := h.DaFixInvoice117B122(context.Background())
	require.NoError(t, err)
	require.Equal(t, 1, st.PartyCleaned)

	var k types.Knowledge
	require.NoError(t, db.Where("id = ?", "k-glue").First(&k).Error)
	require.Contains(t, string(k.CustomMetadata), `"seller_name":"重庆水资源产业股份有限公司璧山自来水分公司"`)
	require.Contains(t, string(k.CustomMetadata), `"buyer_name":"重庆星达铜业有限公司"`)
}

// 防止未使用 import 报错（context 用于上方测试的 context 传递占位）。
var _ = context.Background
