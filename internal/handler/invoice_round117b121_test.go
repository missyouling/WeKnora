package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

// 第 117-B12.1 轮 handler 侧单测：
//   ① 所属期字段类型纠偏（text → month + builtin）；
//   ② 编辑态（已有票号）不触发重复校验，仅新增票号查重。

func fleetPeriodTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(fmt.Sprintf("file:%s?mode=memory&cache=shared", t.Name())), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, db.AutoMigrate(&types.FleetCategory{}, &types.Knowledge{}))
	return db
}

func TestRound117B121_MigrationCorrectsAccountingPeriodType(t *testing.T) {
	db := fleetPeriodTestDB(t)
	// 分类 A：已有 accounting_period 但 data_type=text（真机电费/油费/通行费的形态）
	require.NoError(t, db.Create(&types.FleetCategory{
		ID: "cat-electric", Name: "电费发票", Scope: "invoice", SortOrder: 10,
		Subs: []types.FleetCategorySub{
			{Name: "invoiceDate", Label: "开票日期", Enabled: true, IsDefault: true, DataType: "date"},
			{Name: "accounting_period", Label: "所属期", Enabled: true, IsDefault: true, DataType: "text"},
		},
	}).Error)
	// 分类 B：没有 accounting_period（应插入 month + builtin）
	require.NoError(t, db.Create(&types.FleetCategory{
		ID: "cat-oil", Name: "油费发票", Scope: "invoice", SortOrder: 11,
		Subs: []types.FleetCategorySub{
			{Name: "invoiceDate", Label: "开票日期", Enabled: true, IsDefault: true, DataType: "date"},
			{Name: "invoiceType", Label: "发票类型", Enabled: true, IsDefault: true, DataType: "text"},
		},
	}).Error)

	h := &FleetHandler{db: db}
	require.NoError(t, h.DaMigrateInvoiceAccountingPeriod117B12(context.Background()))

	for _, id := range []string{"cat-electric", "cat-oil"} {
		var cat types.FleetCategory
		require.NoError(t, db.Where("id = ?", id).First(&cat).Error)
		found := false
		for _, s := range cat.Subs {
			if s.Name != "accounting_period" {
				continue
			}
			found = true
			require.Equal(t, "month", s.DataType, "%s 的所属期类型必须纠偏为 month", id)
			require.True(t, s.Builtin, "%s 的所属期必须标记内置（防再次被改成 text）", id)
			require.Equal(t, "所属期", s.Label)
		}
		require.True(t, found, "%s 必须有 accounting_period 字段", id)
	}
	// 插入的字段必须紧跟 invoiceDate
	var oil types.FleetCategory
	require.NoError(t, db.Where("id = ?", "cat-oil").First(&oil).Error)
	require.Equal(t, "invoiceDate", oil.Subs[0].Name)
	require.Equal(t, "accounting_period", oil.Subs[1].Name, "所属期必须紧邻开票日期之后")
}

func TestRound117B121_DuplicateCheckSkipsExistingNos(t *testing.T) {
	db := fleetPeriodTestDB(t)
	// 另一个 knowledge 持有票号 DUP-001
	meta, _ := json.Marshal(map[string]any{
		"kind":     "invoice",
		"invoices": []map[string]any{{"invoice_no": "DUP-001"}},
	})
	require.NoError(t, db.Create(&types.Knowledge{
		ID: "k-other", TenantID: 1, KnowledgeBaseID: "kb1",
		CustomMetadata: types.JSON(meta),
	}).Error)
	h := &BusinessExtractHandler{db: db}
	ctx := context.WithValue(context.Background(), types.TenantIDContextKey, uint64(1))

	saveMeta := func(no string) map[string]interface{} {
		return map[string]interface{}{
			"kind":     "invoice",
			"invoices": []interface{}{map[string]interface{}{"invoice_no": no}},
		}
	}

	// ① 新增票号（prevNos 为空）→ 命中重复
	dupNo, _, err := h.checkDuplicateNo(ctx, "kb1", "k-self", saveMeta("DUP-001"), false, map[string]bool{})
	require.NoError(t, err)
	require.Equal(t, "DUP-001", dupNo, "新增票号重复必须命中")

	// ② 编辑已有发票（prevNos 已含该票号）→ 不触发重复校验（第 117-B12.1 轮）
	dupNo, _, err = h.checkDuplicateNo(ctx, "kb1", "k-self", saveMeta("DUP-001"), false, map[string]bool{"DUP-001": true})
	require.NoError(t, err)
	require.Equal(t, "", dupNo, "编辑已有发票保存不得被重复校验拦下")

	// ③ 编辑时把票号改成另一个库内已有的新票号 → 仍需校验（新增票号语义）
	meta2, _ := json.Marshal(map[string]any{
		"kind":     "invoice",
		"invoices": []map[string]any{{"invoice_no": "DUP-002"}},
	})
	require.NoError(t, db.Create(&types.Knowledge{
		ID: "k-other2", TenantID: 1, KnowledgeBaseID: "kb1",
		CustomMetadata: types.JSON(meta2),
	}).Error)
	dupNo, _, err = h.checkDuplicateNo(ctx, "kb1", "k-self", saveMeta("DUP-002"), false, map[string]bool{"DUP-001": true})
	require.NoError(t, err)
	require.Equal(t, "DUP-002", dupNo, "编辑时引入的新票号仍应查重")
}
