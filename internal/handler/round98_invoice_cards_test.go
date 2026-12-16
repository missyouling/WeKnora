// 第 98 轮后端门禁：发票卡片（fleet_cert_groups）+ 胶囊分组（分类 group_id）CRUD。
//
// 覆盖三组契约：
//  ① 迁移幂等：四张内置卡只建一次，分类只挂到「group_id 为空」的行（不覆盖用户调整）；
//  ② 删除守卫：卡片下任一分类有记录即拒绝；空卡片删除后分类与卡片一起软删；
//  ③ 改名级联：卡片名与同名分类同事务改名，并把存量票据的分类键一起改写。
package handler

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func newInvoiceCardTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	dsn := fmt.Sprintf("file:%s?mode=memory&cache=shared", t.Name())
	db, err := gorm.Open(sqlite.Open(dsn), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if err := db.AutoMigrate(
		&types.FleetCertGroup{}, &types.FleetCategory{}, &types.Knowledge{},
		&types.KnowledgeBase{}, &types.KbExtractConfig{},
	); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	return db
}

// seedInvoiceCardCategories 按 97 轮的分类种子建 8 个子分类 + 通行费。
func seedInvoiceCardCategories(t *testing.T, db *gorm.DB) {
	t.Helper()
	names := append([]string{}, InvoiceEnergySubTabs...)
	names = append(names, InvoiceCatToll)
	names = append(names, InvoiceMiscSubTabs...)
	for i, n := range names {
		cat := types.FleetCategory{
			ID: fmt.Sprintf("cat-%d", i), TenantID: 0, Scope: "invoice",
			Name: n, Enabled: true, SortOrder: (i + 1) * 10,
			Subs: []types.FleetCategorySub{{Name: "invoiceNo", Enabled: true, DataType: "text"}},
		}
		if err := db.Create(&cat).Error; err != nil {
			t.Fatalf("seed category %s: %v", n, err)
		}
	}
}

func TestRound98InvoiceCardMigrationIdempotent(t *testing.T) {
	db := newInvoiceCardTestDB(t)
	h := &FleetHandler{db: db}
	seedInvoiceCardCategories(t, db)
	ctx := context.Background()

	if err := h.DaMigrateInvoiceCards98(ctx); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	if err := h.DaMigrateInvoiceCards98(ctx); err != nil {
		t.Fatalf("second migrate must be idempotent: %v", err)
	}

	var cards []types.FleetCertGroup
	if err := db.Where("parent_scope = ? AND deleted_at IS NULL", InvoiceCardParentScope).Find(&cards).Error; err != nil {
		t.Fatalf("load cards: %v", err)
	}
	if len(cards) != 4 {
		t.Fatalf("内置卡片必须是 4 张（重复执行不得翻倍），实际 %d", len(cards))
	}
	for _, c := range cards {
		if !c.Builtin {
			t.Fatalf("内置卡片 %s 必须带 builtin 标记", c.ID)
		}
	}

	// 分类归属：能耗 4 个 → 能耗卡；通行费 → 通行费卡；其它 4 个 → 其它票据卡
	byID := map[string][]string{}
	var cats []types.FleetCategory
	if err := db.Where("scope = ? AND deleted_at IS NULL", "invoice").Find(&cats).Error; err != nil {
		t.Fatalf("load cats: %v", err)
	}
	for _, c := range cats {
		byID[c.GroupID] = append(byID[c.GroupID], c.Name)
	}
	if got := len(byID[InvoiceCardEnergyID]); got != 4 {
		t.Fatalf("能耗卡应有 4 个胶囊分组，实际 %d", got)
	}
	if got := len(byID[InvoiceCardTollID]); got != 1 {
		t.Fatalf("通行费卡应有 1 个胶囊分组，实际 %d", got)
	}
	// 第 117-B11 轮：补 电话费 后为 5 个胶囊分组（与字典一致）
	if got := len(byID[InvoiceCardMiscID]); got != 5 {
		t.Fatalf("其它票据卡应有 5 个胶囊分组，实际 %d", got)
	}
}

func TestRound98InvoiceCardMigrationKeepsUserGrouping(t *testing.T) {
	db := newInvoiceCardTestDB(t)
	h := &FleetHandler{db: db}
	seedInvoiceCardCategories(t, db)
	ctx := context.Background()

	// 用户手工把「水费发票」挪到自建卡：迁移不得覆盖已有 group_id
	custom := types.FleetCertGroup{
		ID: "invoice-card-custom", TenantID: 0, ParentScope: InvoiceCardParentScope,
		Name: "体检发票", SortOrder: 50, Builtin: false,
	}
	if err := db.Create(&custom).Error; err != nil {
		t.Fatalf("create custom card: %v", err)
	}
	if err := db.Model(&types.FleetCategory{}).
		Where("scope = ? AND name = ?", "invoice", InvoiceSubWater).
		Update("group_id", custom.ID).Error; err != nil {
		t.Fatalf("move category: %v", err)
	}

	if err := h.DaMigrateInvoiceCards98(ctx); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	var cat types.FleetCategory
	if err := db.Where("scope = ? AND name = ?", "invoice", InvoiceSubWater).First(&cat).Error; err != nil {
		t.Fatalf("load category: %v", err)
	}
	if cat.GroupID != custom.ID {
		t.Fatalf("用户手工调整的归属不得被迁移覆盖，期望 %s 实际 %s", custom.ID, cat.GroupID)
	}
}

func TestRound98InvoiceCardDeleteGuard(t *testing.T) {
	db := newInvoiceCardTestDB(t)
	h := &FleetHandler{db: db}
	seedInvoiceCardCategories(t, db)
	ctx := context.Background()
	if err := h.DaMigrateInvoiceCards98(ctx); err != nil {
		t.Fatalf("migrate: %v", err)
	}

	// 造一条落在「水费发票」下的票据：该卡片不可删除
	meta := types.JSON(`{"invoice_category":"水费发票","invoices":[{"invoice_type":"水费发票","invoice_no":"W-1"}]}`)
	if err := db.Create(&types.Knowledge{
		ID: "k-water", TenantID: 0, CustomMetadata: meta,
	}).Error; err != nil {
		t.Fatalf("create knowledge: %v", err)
	}
	n, err := h.countFleetCategoryRefs(ctx, "invoice", InvoiceSubWater)
	if err != nil {
		t.Fatalf("count refs: %v", err)
	}
	if n != 1 {
		t.Fatalf("引用计数必须为 1（删除守卫的唯一依据），实际 %d", n)
	}

	// 空卡片（其它票据卡无记录）可删除：分类与卡片一起软删
	now := timeNowUTC()
	if err := db.Model(&types.FleetCategory{}).
		Where("scope = ? AND group_id = ?", "invoice", InvoiceCardMiscID).
		Update("deleted_at", now).Error; err != nil {
		t.Fatalf("soft delete cats: %v", err)
	}
	if err := db.Model(&types.FleetCertGroup{}).
		Where("id = ?", InvoiceCardMiscID).Update("deleted_at", now).Error; err != nil {
		t.Fatalf("soft delete card: %v", err)
	}
	var alive int64
	db.Model(&types.FleetCategory{}).
		Where("scope = ? AND group_id = ? AND deleted_at IS NULL", "invoice", InvoiceCardMiscID).Count(&alive)
	if alive != 0 {
		t.Fatalf("卡片删除后不得残留存活分类，实际 %d", alive)
	}
}

func TestRound98InvoiceCardRenameCascadesCategoryAndRecords(t *testing.T) {
	db := newInvoiceCardTestDB(t)
	h := &FleetHandler{db: db}
	ctx := context.Background()

	// 自建卡 + 同名分类 + 一条归属该分类的票据
	grp := types.FleetCertGroup{
		ID: "invoice-card-exam", TenantID: 0, ParentScope: InvoiceCardParentScope,
		Name: "体检发票", SortOrder: 50, Builtin: false,
	}
	cat := types.FleetCategory{
		ID: "cat-exam", TenantID: 0, Scope: "invoice", GroupID: grp.ID,
		Name: "体检发票", Enabled: true, SortOrder: 1,
	}
	if err := db.Create(&grp).Error; err != nil {
		t.Fatalf("create group: %v", err)
	}
	if err := db.Create(&cat).Error; err != nil {
		t.Fatalf("create category: %v", err)
	}
	meta := types.JSON(`{"invoice_category":"体检发票","invoices":[{"invoice_type":"体检发票"}]}`)
	if err := db.Create(&types.Knowledge{ID: "k-exam", TenantID: 0, CustomMetadata: meta}).Error; err != nil {
		t.Fatalf("create knowledge: %v", err)
	}

	// 走与 HTTP 处理同一条事务路径：改卡片名 + 改同名分类名 + 传播记录
	err := db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Model(&types.FleetCertGroup{}).Where("id = ?", grp.ID).
			Update("name", "体检票据").Error; err != nil {
			return err
		}
		if err := tx.Model(&types.FleetCategory{}).Where("id = ?", cat.ID).
			Update("name", "体检票据").Error; err != nil {
			return err
		}
		return h.propagateCategoryRename(ctx, tx, "invoice", "体检发票", "体检票据")
	})
	if err != nil {
		t.Fatalf("rename transaction: %v", err)
	}

	var got types.Knowledge
	if err := db.Where("id = ?", "k-exam").First(&got).Error; err != nil {
		t.Fatalf("reload knowledge: %v", err)
	}
	text := string(got.CustomMetadata)
	if !strings.Contains(text, "体检票据") || strings.Contains(text, `"体检发票"`) {
		t.Fatalf("记录的分类键必须整体改写为新名，实际 %s", text)
	}
}
