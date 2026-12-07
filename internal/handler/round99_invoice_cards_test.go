// 第 99 轮门禁：发票卡片排序（历史记录置末）+ 新建卡空字段。
//
// 需求逐条：
//   ① `历史记录` 卡片永远在卡片栏最末位，新建业务卡一律排在它之前；
//   ② 用户新建自定义卡片时，初始分类的字段列表为空（[]），
//      完全由用户在设置抽屉里自主添加/引用（六同步：空 subs 即空列）。
package handler

import (
	"context"
	"fmt"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func newRound99CardDB(t *testing.T) *gorm.DB {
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
	); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	return db
}

// TestRound99HistoryCardAlwaysLast 历史记录卡片必须始终排在最后。
//
// 真机事故：新建「体检发票」后，它按 sort_order = max+1 排到了历史记录（40）之后，
// 历史记录从最右侧变成中间，卡片栏语义（业务卡 → 历史台账）被打乱。
func TestRound99HistoryCardAlwaysLast(t *testing.T) {
	db := newRound99CardDB(t)
	h := &FleetHandler{db: db}
	ctx := context.Background()
	if err := h.DaMigrateInvoiceCards98(ctx); err != nil {
		t.Fatalf("migrate cards: %v", err)
	}
	// 模拟「新建业务卡」：sort_order 取当前最大值 +1（旧实现），必然 > 40
	grp := types.FleetCertGroup{
		ID: "invoice-card-new", TenantID: 0, ParentScope: InvoiceCardParentScope,
		Name: "体检发票", SortOrder: 999, Builtin: false,
	}
	if err := db.Create(&grp).Error; err != nil {
		t.Fatalf("create card: %v", err)
	}
	if err := db.Create(&types.FleetCategory{
		ID: "cat-new", TenantID: 0, Scope: "invoice", GroupID: grp.ID,
		Name: "体检发票", Enabled: true, SortOrder: 1,
		Subs: []types.FleetCategorySub{},
	}).Error; err != nil {
		t.Fatalf("create category: %v", err)
	}

	groups, err := h.invoiceCardRows(ctx)
	if err != nil {
		t.Fatalf("load cards: %v", err)
	}
	cards := h.buildInvoiceCardDTOs(ctx, groups)
	if len(cards) < 2 {
		t.Fatalf("至少应返回 2 张卡，实际 %d", len(cards))
	}
	last := cards[len(cards)-1]
	if last.ID != InvoiceCardHistoryID {
		t.Fatalf("历史记录必须是最后一张卡，实际最后一张是 %q（顺序：%v）",
			last.Name, cardNamesOf(cards))
	}
	// 且历史记录只出现一次（不得被复制到中间）
	n := 0
	for _, c := range cards {
		if c.ID == InvoiceCardHistoryID {
			n++
		}
	}
	if n != 1 {
		t.Fatalf("历史记录卡片只能出现一次，实际 %d 次", n)
	}
}

func cardNamesOf(cards []invoiceCardDTO) []string {
	out := make([]string, 0, len(cards))
	for _, c := range cards {
		out = append(out, c.Name)
	}
	return out
}

// TestRound99NewCardStartsEmpty 新建卡片初始分类的字段必须为空。
func TestRound99NewCardStartsEmpty(t *testing.T) {
	db := newRound99CardDB(t)
	h := &FleetHandler{db: db}
	ctx := context.Background()
	if err := h.DaMigrateInvoiceCards98(ctx); err != nil {
		t.Fatalf("migrate cards: %v", err)
	}
	// 走与 HTTP handler 同一条建卡路径（提取成可测函数）
	groupID, err := h.createInvoiceCardWithCategory(ctx, "体检发票")
	if err != nil {
		t.Fatalf("create card: %v", err)
	}
	var cat types.FleetCategory
	if err := db.Where("scope = ? AND group_id = ? AND deleted_at IS NULL", "invoice", groupID).
		First(&cat).Error; err != nil {
		t.Fatalf("load category: %v", err)
	}
	if len(cat.Subs) != 0 {
		t.Fatalf("新建卡片的初始分类字段必须为空（0 个预设字段），实际 %d 个", len(cat.Subs))
	}
}

// TestRound99NewCardInsertedBeforeHistory 新建卡的 sort_order 必须落在历史记录之前。
func TestRound99NewCardInsertedBeforeHistory(t *testing.T) {
	db := newRound99CardDB(t)
	h := &FleetHandler{db: db}
	ctx := context.Background()
	if err := h.DaMigrateInvoiceCards98(ctx); err != nil {
		t.Fatalf("migrate cards: %v", err)
	}
	groupID, err := h.createInvoiceCardWithCategory(ctx, "体检发票")
	if err != nil {
		t.Fatalf("create card: %v", err)
	}
	var grp types.FleetCertGroup
	if err := db.Where("id = ?", groupID).First(&grp).Error; err != nil {
		t.Fatalf("load group: %v", err)
	}
	var hist types.FleetCertGroup
	if err := db.Where("id = ?", InvoiceCardHistoryID).First(&hist).Error; err != nil {
		t.Fatalf("load history card: %v", err)
	}
	if grp.SortOrder >= hist.SortOrder {
		t.Fatalf("新建卡 sort_order 必须小于历史记录（%d），实际 %d", hist.SortOrder, grp.SortOrder)
	}
}

// TestRound99CardRefsCoverAllCategoryKeys 记录数统计必须覆盖四个分类键。
//
// 真机事故：新建卡下挂「通行费发票」分类后，删除该卡竟然成功（应 409）。
// 根因是 countFleetCategoryRefs 只比对 invoices[].invoice_type，
// 而通行费记录的归属写在 invoice_category / fleet_cert_type / invoices[].category 上。
// 这个统计是「有数据不可删」守卫的唯一依据，漏一个键就等于守卫失效。
func TestRound99CardRefsCoverAllCategoryKeys(t *testing.T) {
	db := newRound99CardDB(t)
	h := &FleetHandler{db: db}
	ctx := context.Background()

	cases := []struct {
		name string
		meta string
		want int
	}{
		{"invoice_category 命中", `{"invoice_category":"通行费发票"}`, 1},
		{"fleet_cert_type 命中", `{"fleet_cert_type":"通行费发票"}`, 1},
		{"invoices[].category 命中", `{"invoices":[{"category":"通行费发票"}]}`, 1},
		{"invoices[].invoice_type 命中", `{"invoices":[{"invoice_type":"通行费发票"}]}`, 1},
		{"完全不命中", `{"invoice_category":"电费发票"}`, 0},
	}
	for i, c := range cases {
		if err := db.Create(&types.Knowledge{
			ID: fmt.Sprintf("k-%d", i), TenantID: 0, CustomMetadata: types.JSON(c.meta),
		}).Error; err != nil {
			t.Fatalf("seed knowledge: %v", err)
		}
	}
	// 逐个独立统计：每类各建一条，全部命中应得 4（不命中的那条不计）
	got, err := h.countFleetCategoryRefs(ctx, "invoice", "通行费发票")
	if err != nil {
		t.Fatalf("count refs: %v", err)
	}
	if got != 4 {
		t.Fatalf("四个分类键都必须计入引用数，期望 4，实际 %d", got)
	}
}
