// 第 103 轮门禁（续）：明细子字段配置经 fleet_categories 持久化，
// 换一条全新的数据库连接（等价「服务重启」）后仍完整可读。
//
// 为什么单独立案：子字段是「发票详情明细表列 / 提取骨架 items 定义 / 设置抽屉」
// 三处的唯一真相源，一旦只存在前端草稿里、没有真正落库，用户配完重启就白配了。
// 这里直接验证持久化层（JSON 往返），不依赖 gin 上下文，跑得快且稳定。
package handler

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// openRound103DB 打开一个**文件型** sqlite（不是 :memory:），
// 这样第二次 Open 拿到的是真正的新连接，能证明「重启后还在库里」。
func openRound103DB(t *testing.T, path string) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(path), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		t.Fatalf("open sqlite %s: %v", path, err)
	}
	return db
}

// TestRound103ItemSubFieldsPersistAcrossRestart 明细子字段落库并在重连后完整可读。
func TestRound103ItemSubFieldsPersistAcrossRestart(t *testing.T) {
	dsn := filepath.Join(t.TempDir(), "round103.db")

	db := openRound103DB(t, dsn)
	if err := db.AutoMigrate(&types.FleetCategory{}); err != nil {
		t.Fatalf("migrate: %v", err)
	}

	// 前端「设置抽屉」保存时下发的 subs 形态：items 字段携带 sub_fields。
	subs := []types.FleetCategorySub{
		{Name: "invoiceNo", Label: "发票号码", Enabled: true, IsDefault: true, DataType: "text"},
		{
			Name: "items", Label: "项目明细", Enabled: true, IsDefault: true, DataType: "items",
			SubFields: []types.FleetItemSubField{
				{Key: "name", Label: "项目名称", DataType: "text"},
				{Key: "spec", Label: "规格型号", DataType: "text"},
				{Key: "unit", Label: "单位", DataType: "text"},
				{Key: "qty", Label: "数量", DataType: "number"},
				{Key: "price", Label: "单价", DataType: "amount"},
				{Key: "amount", Label: "金额", DataType: "amount"},
				{Key: "tax_rate", Label: "税率", DataType: "number"},
				{Key: "tax_amount", Label: "税额", DataType: "amount"},
				// 第 103 轮用户在抽屉里新加的一条
				{Key: "sub_9", Label: "备注列", DataType: "text", Enabled: subFieldBoolPtr(false)},
			},
		},
	}
	raw, err := json.Marshal(subs)
	if err != nil {
		t.Fatalf("marshal subs: %v", err)
	}
	cat := types.FleetCategory{
		ID: "cat-round103", TenantID: 0, Scope: "invoice", Name: "电费发票", Enabled: true,
	}
	if err := db.Create(&cat).Error; err != nil {
		t.Fatalf("create category: %v", err)
	}
	// 与 UpdateFleetCategory 同一条落库语句（updates["subs"] = string(JSON)）。
	if err := db.Model(&types.FleetCategory{}).Where("id = ?", cat.ID).
		Updates(map[string]any{"subs": string(raw)}).Error; err != nil {
		t.Fatalf("persist subs: %v", err)
	}

	// 关掉连接，重新打开 —— 等价于服务重启（数据只可能来自库）。
	sqlDB, _ := db.DB()
	_ = sqlDB.Close()

	db2 := openRound103DB(t, dsn)
	var after types.FleetCategory
	if err := db2.Where("id = ?", cat.ID).First(&after).Error; err != nil {
		t.Fatalf("reload after restart: %v", err)
	}

	var itemsSub *types.FleetCategorySub
	for i := range after.Subs {
		if after.Subs[i].Name == "items" {
			itemsSub = &after.Subs[i]
			break
		}
	}
	if itemsSub == nil {
		t.Fatalf("重启后 items 字段丢失：%+v", after.Subs)
	}
	if len(itemsSub.SubFields) != 9 {
		t.Fatalf("重启后明细子字段应为 9 条，实际 %d：%+v", len(itemsSub.SubFields), itemsSub.SubFields)
	}
	byKey := map[string]types.FleetItemSubField{}
	for _, sf := range itemsSub.SubFields {
		byKey[sf.Key] = sf
	}
	for _, want := range []string{"name", "spec", "unit", "qty", "price", "amount", "tax_rate", "tax_amount", "sub_9"} {
		if _, ok := byKey[want]; !ok {
			t.Fatalf("重启后缺少子字段 %q：%+v", want, itemsSub.SubFields)
		}
	}
	// 顺序必须原样保留（列序就是用户拖出来的顺序）
	if itemsSub.SubFields[0].Key != "name" || itemsSub.SubFields[8].Key != "sub_9" {
		t.Fatalf("子字段顺序被打乱：%v", subFieldKeysOf(itemsSub.SubFields))
	}
	// 用户新加的那条：文案/类型/显隐开关都要在
	added := byKey["sub_9"]
	if added.Label != "备注列" || added.DataType != "text" || added.IsEnabled() {
		t.Fatalf("新增子字段的 label/type/enabled 未正确落库：%+v", added)
	}
	// 存量条目没有 enabled 键 → 必须视为启用（否则上线即消失）
	if !byKey["name"].IsEnabled() {
		t.Fatalf("存量子字段缺 enabled 时必须视为启用：%+v", byKey["name"])
	}
}

func subFieldKeysOf(list []types.FleetItemSubField) []string {
	out := make([]string, 0, len(list))
	for _, s := range list {
		out = append(out, fmt.Sprintf("%s(%s)", s.Key, s.Label))
	}
	return out
}

func subFieldBoolPtr(v bool) *bool { return &v }
