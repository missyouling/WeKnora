// 第 111 轮门禁：发票业务分类「项目明细」字段全量补齐（六同步）。
//
// 需求逐条：
//
//	① 9 个发票业务分类必须都有 items 字段，且默认带 8 个标准子列；
//	② 已存在 items 且配了自定义子列的分类，一个字段都不许动（用户数据优先）；
//	③ 幂等：连跑两次，第二次不得再写库（Added/Filled 均为 0）；
//	④ 历史记录（scope=invoice-history）不是发票分类，不得被补 items。
package handler

import (
	"context"
	"fmt"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	gormlogger "gorm.io/gorm/logger"
)

func newRound111DB(t *testing.T) *gorm.DB {
	t.Helper()
	dsn := fmt.Sprintf("file:%s?mode=memory&cache=shared", t.Name())
	db, err := gorm.Open(sqlite.Open(dsn), &gorm.Config{
		Logger: gormlogger.Default.LogMode(gormlogger.Silent),
	})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if err := db.AutoMigrate(&types.FleetCategory{}); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	return db
}

func seedRound111Category(t *testing.T, db *gorm.DB, name, scope string, subs []types.FleetCategorySub) {
	t.Helper()
	// ID 是 string 主键且没有默认值：不显式给值，多个分类会撞 UNIQUE 约束。
	cat := types.FleetCategory{ID: fmt.Sprintf("cat-%s", name), Name: name, Scope: scope, Enabled: true, Subs: subs}
	if err := db.Create(&cat).Error; err != nil {
		t.Fatalf("seed category %s: %v", name, err)
	}
}

func loadRound111Category(t *testing.T, db *gorm.DB, name string) types.FleetCategory {
	t.Helper()
	var cat types.FleetCategory
	if err := db.Where("name = ? AND deleted_at IS NULL", name).First(&cat).Error; err != nil {
		t.Fatalf("load category %s: %v", name, err)
	}
	return cat
}

// TestRound111ItemsAddedToCategoriesWithoutItems 缺 items 的分类必须被补齐 8 个标准子列。
func TestRound111ItemsAddedToCategoriesWithoutItems(t *testing.T) {
	db := newRound111DB(t)
	h := &FleetHandler{db: db}
	seedRound111Category(t, db, "办公费", "invoice", []types.FleetCategorySub{
		{Name: "invoiceNo", Label: "发票号码", Enabled: true, DataType: "text"},
		{Name: "amount", Label: "金额", Enabled: true, DataType: "number"},
	})

	st, err := h.DaMigrateInvoiceItemsField111(context.Background())
	if err != nil {
		t.Fatalf("migrate: %v", err)
	}
	if st.Added != 1 {
		t.Fatalf("应新增 1 个分类的 items，实际 %+v", st)
	}
	cat := loadRound111Category(t, db, "办公费")
	var items *types.FleetCategorySub
	for i := range cat.Subs {
		if cat.Subs[i].Name == "items" {
			items = &cat.Subs[i]
		}
	}
	if items == nil {
		t.Fatal("补齐后必须有 items 字段")
	}
	if !items.Enabled {
		t.Fatal("补齐的 items 必须默认启用（开箱可用）")
	}
	if items.IsDefault {
		t.Fatal("补齐的 items 不得默认进列表（与能耗发票一致：IsDefault=false）")
	}
	if items.DataType != "items" {
		t.Fatalf("类型必须是 items，实际 %q", items.DataType)
	}
	if len(items.SubFields) != 8 {
		t.Fatalf("标准子列应为 8 个，实际 %d", len(items.SubFields))
	}
	// 用户原有字段必须原样保留且排在 items 之前
	if len(cat.Subs) != 3 || cat.Subs[0].Name != "invoiceNo" || cat.Subs[1].Name != "amount" {
		t.Fatalf("原有字段被改动：%+v", cat.Subs)
	}
}

// TestRound111ItemsKeepsCustomSubFields 已有自定义子列的 items 绝不被覆盖。
func TestRound111ItemsKeepsCustomSubFields(t *testing.T) {
	db := newRound111DB(t)
	h := &FleetHandler{db: db}
	custom := []types.FleetItemSubField{{Key: "plate_no", Label: "车牌号", DataType: "text"}}
	seedRound111Category(t, db, "通行费发票", "invoice", []types.FleetCategorySub{
		{Name: "invoiceNo", Label: "发票号码", Enabled: true, DataType: "text"},
		{Name: "items", Label: "项目明细", Enabled: true, DataType: "items", SubFields: custom},
	})

	st, err := h.DaMigrateInvoiceItemsField111(context.Background())
	if err != nil {
		t.Fatalf("migrate: %v", err)
	}
	if st.Added != 0 || st.Filled != 0 {
		t.Fatalf("已有自定义子列时不应改动，实际 %+v", st)
	}
	cat := loadRound111Category(t, db, "通行费发票")
	for _, s := range cat.Subs {
		if s.Name != "items" {
			continue
		}
		if len(s.SubFields) != 1 || s.SubFields[0].Key != "plate_no" {
			t.Fatalf("自定义子列被覆盖：%+v", s.SubFields)
		}
	}
}

// TestRound111ItemsFillsEmptySubFields 有 items 但子列为空 → 补标准子列（空配置无内容可覆盖）。
func TestRound111ItemsFillsEmptySubFields(t *testing.T) {
	db := newRound111DB(t)
	h := &FleetHandler{db: db}
	seedRound111Category(t, db, "快递费", "invoice", []types.FleetCategorySub{
		{Name: "items", Label: "项目明细", Enabled: false, DataType: "items"},
	})

	st, err := h.DaMigrateInvoiceItemsField111(context.Background())
	if err != nil {
		t.Fatalf("migrate: %v", err)
	}
	if st.Filled != 1 || st.Added != 0 {
		t.Fatalf("应记 1 次子列补齐，实际 %+v", st)
	}
	cat := loadRound111Category(t, db, "快递费")
	for _, s := range cat.Subs {
		if s.Name == "items" && len(s.SubFields) != 8 {
			t.Fatalf("子列应补齐为 8 个，实际 %d", len(s.SubFields))
		}
	}
}

// TestRound111ItemsMigrationIdempotent 幂等：第二次运行不再产生任何改动。
func TestRound111ItemsMigrationIdempotent(t *testing.T) {
	db := newRound111DB(t)
	h := &FleetHandler{db: db}
	seedRound111Category(t, db, "收据类", "invoice", []types.FleetCategorySub{
		{Name: "invoiceNo", Label: "发票号码", Enabled: true, DataType: "text"},
	})
	if _, err := h.DaMigrateInvoiceItemsField111(context.Background()); err != nil {
		t.Fatalf("first migrate: %v", err)
	}
	st, err := h.DaMigrateInvoiceItemsField111(context.Background())
	if err != nil {
		t.Fatalf("second migrate: %v", err)
	}
	if st.Added != 0 || st.Filled != 0 {
		t.Fatalf("第二次运行不得再改动，实际 %+v", st)
	}
	cat := loadRound111Category(t, db, "收据类")
	items := 0
	for _, s := range cat.Subs {
		if s.Name == "items" {
			items++
		}
	}
	if items != 1 {
		t.Fatalf("幂等失败：items 出现 %d 次", items)
	}
}

// TestRound111ItemsSkipsHistoryScope 历史记录是文件台账，不得被补 items。
func TestRound111ItemsSkipsHistoryScope(t *testing.T) {
	db := newRound111DB(t)
	h := &FleetHandler{db: db}
	seedRound111Category(t, db, "历史记录", "invoice-history", []types.FleetCategorySub{
		{Name: "fileName", Label: "文件名", Enabled: true, DataType: "text"},
	})
	if _, err := h.DaMigrateInvoiceItemsField111(context.Background()); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	cat := loadRound111Category(t, db, "历史记录")
	for _, s := range cat.Subs {
		if s.Name == "items" {
			t.Fatal("历史记录分类不得出现 items 字段")
		}
	}
}
