package handler

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/Tencent/WeKnora/internal/types"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// 第 97 轮门禁：发票子标签分类器 + 存量迁移 0 丢失 + 默认当月区间。

func newInvoiceSubTabTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	dsn := fmt.Sprintf("file:%s?mode=memory&cache=shared", t.Name())
	db, err := gorm.Open(sqlite.Open(dsn), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if err := db.AutoMigrate(&types.KnowledgeBase{}, &types.Knowledge{}, &types.FleetCategory{}); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	return db
}

func TestRound97EnergyClassifier(t *testing.T) {
	cases := []struct {
		name string
		in   invoiceClassifyInput
		want string
	}{
		{
			name: "电力公司供电按电费",
			in: invoiceClassifyInput{
				Sellers:   []string{"国网重庆市电力公司璧山供电分公司"},
				ItemNames: []string{"*供电*电费"},
			},
			want: InvoiceSubElectricity,
		},
		{
			name: "自来水公司按水费",
			in: invoiceClassifyInput{
				Sellers:   []string{"重庆水资源产业股份有限公司璧山自来水分公司"},
				ItemNames: []string{"自来水厂（公司）代收 污水处理费"},
			},
			want: InvoiceSubWater,
		},
		{
			name: "天然气按气费",
			in: invoiceClassifyInput{
				Sellers:   []string{"重庆璧山天然气有限责任公司"},
				ItemNames: []string{"天然气气费"},
			},
			want: InvoiceSubGas,
		},
		{
			name: "中国石油天然气卖的柴油必须判油费（不能判气费）",
			in: invoiceClassifyInput{
				Sellers:   []string{"中国石油天然气股份有限公司重庆销售分公司"},
				ItemNames: []string{"0号柴油"},
			},
			want: InvoiceSubOil,
		},
		{
			name: "标签命中优先于销方",
			in: invoiceClassifyInput{
				Sellers: []string{"重庆璧山天然气有限责任公司"},
				Tags:    []string{"电费"},
			},
			want: InvoiceSubElectricity,
		},
		{
			name: "全部未命中返回空串（由调用方兜底并计数）",
			in:   invoiceClassifyInput{ItemNames: []string{"服务费"}},
			want: "",
		},
		{
			name: "裸「油」不算油费（放油螺栓不能吞进油费）",
			in: invoiceClassifyInput{
				Sellers:   []string{"上海阑途信息技术有限公司"},
				ItemNames: []string{"发动机油底壳放油螺栓"},
			},
			want: "",
		},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := ClassifyEnergyInvoice(c.in); got != c.want {
				t.Fatalf("ClassifyEnergyInvoice = %q, want %q", got, c.want)
			}
		})
	}
}

func TestRound97MiscClassifier(t *testing.T) {
	cases := []struct {
		name string
		in   invoiceClassifyInput
		want string
	}{
		{"快递单", invoiceClassifyInput{ItemNames: []string{"快递服务费"}}, InvoiceSubExpress},
		{"邮寄", invoiceClassifyInput{ItemNames: []string{"邮寄费"}}, InvoiceSubExpress},
		{"顺丰", invoiceClassifyInput{Sellers: []string{"顺丰速运有限公司"}}, InvoiceSubExpress},
		{"收据", invoiceClassifyInput{Types: []string{"收据类"}}, InvoiceSubReceipt},
		{"办公用品", invoiceClassifyInput{ItemNames: []string{"办公用品-打印纸"}}, InvoiceSubOffice},
		{"未命中兜底其它发票", invoiceClassifyInput{ItemNames: []string{"住宿服务*住宿费"}}, InvoiceSubOtherInvoice},
		{"物流辅助服务不算快递（叉车租赁）", invoiceClassifyInput{ItemNames: []string{"物流辅助服务"}}, InvoiceSubOtherInvoice},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := ClassifyMiscInvoice(c.in); got != c.want {
				t.Fatalf("ClassifyMiscInvoice = %q, want %q", got, c.want)
			}
		})
	}
}

// 子标签必须互不重复——前端 invoiceSubTabs.ts 与后端共用同一份名字。
//
// 第 117-B11 轮：能耗 4 项不变；其它票据由 4 项改为 **5 项**
// （补 `电话费`，字典 sort_order=33 真实存在，此前常量缺失）。
func TestRound97SubTabSets(t *testing.T) {
	if len(InvoiceEnergySubTabs) != 4 || len(InvoiceMiscSubTabs) != 5 {
		t.Fatalf("子标签必须为 能耗4 / 其它票据5，实际 %d / %d", len(InvoiceEnergySubTabs), len(InvoiceMiscSubTabs))
	}
	seen := map[string]bool{}
	for _, n := range append(append([]string{}, InvoiceEnergySubTabs...), InvoiceMiscSubTabs...) {
		if seen[n] {
			t.Fatalf("子标签重复：%s", n)
		}
		seen[n] = true
	}
	if seen[InvoiceCatToll] || seen[InvoiceCatEnergy] || seen[InvoiceCatMisc] {
		t.Fatal("卡片名不得混进子标签集合")
	}
	for _, legacy := range InvoiceLegacyCategories {
		if seen[legacy] {
			t.Fatalf("退役分类 %s 不能出现在子标签里", legacy)
		}
	}
}

// TestRound97DefaultMonthRange 第 101 轮契约变更：默认区间由「当前自然月」改为
// 「滚动最近一个月」（今天往前推 1 个自然月 ~ 今天）。
//
// 保留本测试（而非删除）是为了守住边界：跨年、大月推小月、闰年 2 月都必须按
// **目标月最大天数**收敛，绝不能因 AddDate 归一化进位把起点推到未来。
func TestRound97DefaultMonthRange(t *testing.T) {
	cases := []struct {
		now      time.Time
		from, to string
		why      string
	}{
		{time.Date(2026, 12, 7, 15, 4, 5, 0, time.Local), "2026-11-07", "2026-12-07", "常规跨月（保留时分不参与计算）"},
		{time.Date(2026, 2, 10, 0, 0, 0, 0, time.Local), "2026-01-10", "2026-02-10", "跨年跨月"},
		{time.Date(2028, 2, 1, 0, 0, 0, 0, time.Local), "2028-01-01", "2028-02-01", "年初起点"},
		{time.Date(2026, 4, 30, 23, 59, 59, 0, time.Local), "2026-03-30", "2026-04-30", "日末不影响日期"},
		{time.Date(2026, 1, 1, 0, 0, 0, 0, time.Local), "2025-12-01", "2026-01-01", "跨年首日"},
		{time.Date(2026, 3, 31, 0, 0, 0, 0, time.Local), "2026-02-28", "2026-03-31", "大月推非闰年 2 月"},
		{time.Date(2024, 3, 31, 0, 0, 0, 0, time.Local), "2024-02-29", "2024-03-31", "大月推闰年 2 月"},
	}
	for _, c := range cases {
		from, to := defaultInvoiceMonthRange(c.now)
		if from != c.from || to != c.to {
			t.Fatalf("%s（%s）: got %s ~ %s, want %s ~ %s",
				c.now.Format("2006-01-02"), c.why, from, to, c.from, c.to)
		}
	}
}

// 迁移核心断言：所有记录都必须落进 8 个子分类之一（0 丢失），且幂等。
func TestRound97MigrateInvoiceSubTabs(t *testing.T) {
	db := newInvoiceSubTabTestDB(t)
	kb := types.KnowledgeBase{ID: "kb-inv", Name: "日常事务-发票", TenantID: 1}
	if err := db.Create(&kb).Error; err != nil {
		t.Fatalf("create kb: %v", err)
	}

	mkMeta := func(category string, invoiceType string, seller string, item string) types.JSON {
		m := map[string]any{
			"kind":             "invoice",
			"extract_status":   "success",
			"invoice_category": category,
			"fleet_cert_type":  category,
			"invoices": []any{map[string]any{
				"invoice_no":   "NO-" + seller,
				"invoice_type": invoiceType,
				"category":     category,
				"seller_name":  seller,
				"amount":       100,
				"items":        []any{map[string]any{"name": item}},
			}},
		}
		raw, _ := json.Marshal(m)
		return types.JSON(raw)
	}

	rows := []struct {
		id       string
		category string
		itype    string
		seller   string
		item     string
		want     string
	}{
		{"k1", InvoiceCatEnergy, InvoiceCatEnergy, "国网重庆市电力公司", "*供电*电费", InvoiceSubElectricity},
		{"k2", InvoiceCatEnergy, InvoiceCatEnergy, "重庆璧山天然气有限责任公司", "天然气", InvoiceSubGas},
		{"k3", InvoiceCatEnergy, InvoiceCatEnergy, "重庆水资源产业股份有限公司", "自来水水费", InvoiceSubWater},
		{"k4", InvoiceCatEnergy, InvoiceCatEnergy, "中国石油天然气股份有限公司", "0号柴油", InvoiceSubOil},
		{"k5", InvoiceCatToll, InvoiceCatToll, "重庆高速", "通行费", InvoiceCatToll},
		{"k6", InvoiceCatMisc, InvoiceCatMisc, "顺丰速运", "快递服务费", InvoiceSubExpress},
		{"k7", InvoiceCatLegacyGeneral, InvoiceCatLegacyGeneral, "某文具店", "办公用品", InvoiceSubOffice},
		{"k8", "", "其它票据", "某饭店", "餐费", InvoiceSubOtherInvoice},
		{"k9", InvoiceCatEnergy, InvoiceCatEnergy, "某未知名", "服务费", InvoiceSubElectricity}, // 兜底
	}
	for i, r := range rows {
		k := types.Knowledge{
			ID:               r.id,
			KnowledgeBaseID:  kb.ID,
			TenantID:         1,
			FileName:         r.id + ".pdf",
			CreatedAt:        time.Now(),
			CustomMetadata:   mkMeta(r.category, r.itype, r.seller, r.item),
			ParseStatus:      "completed",
			Title:            r.id,
			StorageSize:      int64(i),
		}
		if err := db.Create(&k).Error; err != nil {
			t.Fatalf("create knowledge %s: %v", r.id, err)
		}
	}

	// 旧分类定义：迁移后应被软删
	for _, n := range InvoiceLegacyCategories {
		if err := db.Create(&types.FleetCategory{
			ID: "seed-invoice-" + n, TenantID: 0, Scope: "invoice", Name: n, Enabled: true,
		}).Error; err != nil {
			t.Fatalf("create legacy category: %v", err)
		}
	}

	h := &FleetHandler{db: db}
	stats, err := h.DaMigrateInvoiceSubTabs97(t.Context())
	if err != nil {
		t.Fatalf("migrate: %v", err)
	}
	if stats.Total != len(rows) {
		t.Fatalf("扫描到 %d 条，期望 %d 条（不能少扫）", stats.Total, len(rows))
	}
	if stats.EnergyFallback != 1 {
		t.Fatalf("兜底计数 = %d，期望 1", stats.EnergyFallback)
	}

	subs := invoiceSubTabSet()
	for _, r := range rows {
		var k types.Knowledge
		if err := db.First(&k, "id = ?", r.id).Error; err != nil {
			t.Fatalf("reload %s: %v", r.id, err)
		}
		var meta invoiceMetaForMigration
		if err := json.Unmarshal(k.CustomMetadata, &meta); err != nil {
			t.Fatalf("unmarshal %s: %v", r.id, err)
		}
		got := currentInvoiceCategory(meta)
		if got != r.want {
			t.Errorf("%s 分类 = %q, want %q", r.id, got, r.want)
		}
		if r.want == InvoiceCatToll {
			if _, ok := subs[got]; ok {
				t.Errorf("通行费不得被子标签化")
			}
			continue
		}
		// 四个键必须一起改写：列表列（invoice_type）与统计桶（category）不能分裂
		if _, ok := subs[got]; !ok {
			t.Errorf("%s 落进了非子分类 %q（会从四个标签里丢失）", r.id, got)
		}
		if len(meta.Invoices) != 1 || meta.Invoices[0]["invoice_type"] != got || meta.Invoices[0]["category"] != got {
			t.Errorf("%s 票内 invoice_type/category 未同步为 %q: %+v", r.id, got, meta.Invoices)
		}
	}

	// 旧分类定义被软删
	for _, n := range InvoiceLegacyCategories {
		var cat types.FleetCategory
		if err := db.First(&cat, "id = ?", "seed-invoice-"+n).Error; err != nil {
			t.Fatalf("reload category %s: %v", n, err)
		}
		if cat.DeletedAt == nil {
			t.Errorf("旧分类 %s 未被清理", n)
		}
	}

	// 幂等：第二遍不应再改写任何记录
	again, err := h.DaMigrateInvoiceSubTabs97(t.Context())
	if err != nil {
		t.Fatalf("migrate again: %v", err)
	}
	if again.EnergyMigrated != 0 || again.MiscMigrated != 0 {
		t.Fatalf("幂等失败：第二遍又迁移了 %d + %d 条", again.EnergyMigrated, again.MiscMigrated)
	}
	if again.AlreadyDone != 8 || again.TollKept != 1 {
		t.Fatalf("幂等统计异常: done=%d toll=%d", again.AlreadyDone, again.TollKept)
	}
}