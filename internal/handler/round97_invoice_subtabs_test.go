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

// TestRound97MigrateInvoiceSubTabs 第 117-B12.4 轮新契约：
// 该启动迁移已**永久封杀** —— 不再改写任何存量分类（含旧分类/空分类/用户自建分类），
// 只写一次性不可逆标记；重复启动 0 变化。
func TestRound97MigrateInvoiceSubTabs(t *testing.T) {
	db := newInvoiceSubTabTestDB(t)
	kb := types.KnowledgeBase{ID: "kb-inv", Name: "日常事务-发票", TenantID: 1}
	if err := db.Create(&kb).Error; err != nil {
		t.Fatalf("create kb: %v", err)
	}
	mkMeta := func(category, invoiceType, seller, item string) types.JSON {
		m := map[string]any{
			"kind": "invoice", "extract_status": "success",
			"invoice_category": category, "fleet_cert_type": category,
			"invoices": []any{map[string]any{
				"invoice_no": "NO-" + seller, "invoice_type": invoiceType, "category": category,
				"seller_name": seller, "amount": 100,
				"items": []any{map[string]any{"name": item}},
			}},
		}
		raw, _ := json.Marshal(m)
		return types.JSON(raw)
	}
	rows := []struct{ id, category, itype, seller, item string }{
		{"k1", InvoiceCatEnergy, InvoiceCatEnergy, "国网重庆市电力公司", "*供电*电费"},
		{"k2", InvoiceCatEnergy, InvoiceCatEnergy, "重庆璧山天然气有限责任公司", "天然气"},
		{"k3", InvoiceSubWater, InvoiceSubWater, "重庆水资源产业股份有限公司", "自来水水费"},
		{"k5", InvoiceCatToll, InvoiceCatToll, "重庆高速", "通行费"},
		{"k6", InvoiceCatMisc, InvoiceCatMisc, "顺丰速运", "快递服务费"},
		{"k7", "普通发票", "普通发票", "某文具店", "办公用品"},
		{"k8", "", "其它票据", "某饭店", "餐费"},
		{"k9", "房租费", "房租费", "两山建设", "房屋租赁"},
	}
	for _, r := range rows {
		if err := db.Create(&types.Knowledge{
			ID: r.id, KnowledgeBaseID: kb.ID, TenantID: 1, FileName: r.id + ".pdf",
			CustomMetadata: mkMeta(r.category, r.itype, r.seller, r.item), ParseStatus: "completed",
		}).Error; err != nil {
			t.Fatalf("create knowledge %s: %v", r.id, err)
		}
	}
	readCat := func(id string) string {
		var k types.Knowledge
		if err := db.First(&k, "id = ?", id).Error; err != nil {
			t.Fatalf("reload %s: %v", id, err)
		}
		var meta invoiceMetaForMigration
		if err := json.Unmarshal(k.CustomMetadata, &meta); err != nil {
			t.Fatalf("unmarshal %s: %v", id, err)
		}
		return currentInvoiceCategory(meta)
	}
	before := map[string]string{}
	for _, r := range rows {
		before[r.id] = readCat(r.id)
	}

	h := &FleetHandler{db: db}
	for i := 0; i < 3; i++ {
		st, err := h.DaMigrateInvoiceSubTabs97(t.Context())
		if err != nil {
			t.Fatalf("run %d: %v", i, err)
		}
		if st.Total != 0 || st.EnergyMigrated != 0 || st.MiscMigrated != 0 {
			t.Fatalf("run %d: 启动迁移必须 0 改写，实际 total=%d energy=%d misc=%d",
				i, st.Total, st.EnergyMigrated, st.MiscMigrated)
		}
	}
	for _, r := range rows {
		if got := readCat(r.id); got != before[r.id] {
			t.Errorf("%s 分类被启动迁移改写：%q → %q", r.id, before[r.id], got)
		}
	}
	var mark daMigrationMark
	if err := db.Where(`"key" = ?`, invoiceSubTabsSealedMark97).First(&mark).Error; err != nil {
		t.Fatalf("封杀标记未写入: %v", err)
	}
}
