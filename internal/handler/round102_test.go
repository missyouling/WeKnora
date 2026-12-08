// 第 102 轮门禁：历史记录字段体系 + 全量加载 + 业务卡改名/删除开放。
//
// 需求逐条：
//  ① 历史记录字段必须覆盖完整文件管理语义（文件名/格式/大小/归属/关联数/两态/时间/异常），
//    且老库（只有 5 列）必须被幂等补齐 —— 不覆盖用户已改的 label / 宽度 / 顺序；
//  ② 修改展示文件名只动 title，**绝不**触碰 file_name（物理存储键）与提取关联；
//  ③ 业务卡（含内置 能耗/通行费/其它）可改名、可删除；历史记录卡永久锁定；
//  ④ 删除守卫：卡片下任一分类存在记录时必须拦截。
package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func newRound102DB(t *testing.T) *gorm.DB {
	t.Helper()
	dsn := fmt.Sprintf("file:%s?mode=memory&cache=shared", t.Name())
	db, err := gorm.Open(sqlite.Open(dsn), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if err := db.AutoMigrate(
		&types.FleetCategory{}, &types.FleetCertGroup{},
		&types.KnowledgeBase{}, &types.Knowledge{},
		// 删除卡片会级联清理提取配置（softDeleteExtractConfigsOfCategoryTx）
		&types.KbExtractConfig{},
	); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	return db
}

// TestRound102HistorySubsComplete 历史记录字段必须覆盖完整文件管理语义。
func TestRound102HistorySubsComplete(t *testing.T) {
	subs := invoiceHistorySubs()
	want := map[string]string{
		"fileName":      "文件名",
		"fileFormat":    "文件格式",
		"fileSize":      "文件大小",
		"docType":       "归属分类",
		"linkedCount":   "关联记录",
		"parseStatus":   "解析状态",
		"extractStatus": "提取状态",
		"createdAt":     "上传时间",
		"errorNote":     "异常说明",
	}
	got := map[string]types.FleetCategorySub{}
	for _, s := range subs {
		got[s.Name] = s
	}
	for name, label := range want {
		s, ok := got[name]
		if !ok {
			t.Fatalf("历史记录字段缺少 %q", name)
		}
		if strings.TrimSpace(s.Label) != label {
			t.Fatalf("字段 %q 的 label 应为 %q，实际 %q", name, label, s.Label)
		}
	}
	// 异常说明默认隐藏：它是排障信息，常驻列表只会挤占宽度。
	if got["errorNote"].IsDefault {
		t.Fatal("异常说明必须默认隐藏（IsDefault=false）")
	}
	// 其余 8 列默认显示
	for name := range want {
		if name == "errorNote" {
			continue
		}
		if !got[name].IsDefault {
			t.Fatalf("字段 %q 必须默认显示", name)
		}
		if !got[name].Enabled {
			t.Fatalf("字段 %q 必须启用", name)
		}
	}
	if len(subs) != len(want) {
		t.Fatalf("历史记录字段数应为 %d，实际 %d", len(want), len(subs))
	}
}

// TestRound102MigrateHistoryFieldsBackfills 老库 5 列 → 9 列，幂等，且不覆盖用户改动。
func TestRound102MigrateHistoryFieldsBackfills(t *testing.T) {
	db := newRound102DB(t)
	h := &FleetHandler{db: db}
	ctx := context.Background()

	// 模拟第 100 轮的老库：5 列，fileName 的 label 还是「文件」，且用户把宽度改成 300。
	legacy := []types.FleetCategorySub{
		{Name: "fileName", Label: "文件", Enabled: true, IsDefault: true, DataType: "text", Width: 300},
		{Name: "docType", Label: "归属分类", Enabled: true, IsDefault: true, DataType: "text"},
		{Name: "parseStatus", Label: "解析状态", Enabled: true, IsDefault: true, DataType: "status"},
		{Name: "extractStatus", Label: "提取状态", Enabled: true, IsDefault: true, DataType: "status"},
		{Name: "createdAt", Label: "上传时间", Enabled: true, IsDefault: true, DataType: "datetime"},
	}
	cat := types.FleetCategory{
		ID: "cat-hist-102", TenantID: 0, Scope: "invoice-history",
		Name: "历史记录", BuiltinKey: "invoice-history-fields", Enabled: true, Subs: legacy,
	}
	if err := db.Create(&cat).Error; err != nil {
		t.Fatalf("create category: %v", err)
	}

	st, err := h.DaMigrateInvoiceHistoryFields102(ctx)
	if err != nil {
		t.Fatalf("migrate: %v", err)
	}
	if st.Added != 4 {
		t.Fatalf("应新增 4 个字段（fileFormat/fileSize/linkedCount/errorNote），实际 %d", st.Added)
	}
	if st.Relabeled != 1 {
		t.Fatalf("应纠正 1 个 label（文件→文件名），实际 %d", st.Relabeled)
	}

	var after types.FleetCategory
	if err := db.Where("id = ?", cat.ID).First(&after).Error; err != nil {
		t.Fatalf("reload: %v", err)
	}
	byName := map[string]types.FleetCategorySub{}
	for _, s := range after.Subs {
		byName[s.Name] = s
	}
	if len(after.Subs) != 9 {
		t.Fatalf("迁移后应 9 列，实际 %d", len(after.Subs))
	}
	if byName["fileName"].Label != "文件名" {
		t.Fatalf("fileName label 应为「文件名」，实际 %q", byName["fileName"].Label)
	}
	if byName["fileName"].Width != 300 {
		t.Fatalf("用户设的列宽必须保留（300），实际 %d", byName["fileName"].Width)
	}
	// 新增字段位置：文件大小紧跟文件名之后（与需求给出的列序一致）
	var order []string
	for _, s := range after.Subs {
		order = append(order, s.Name)
	}
	if strings.Join(order, ",") != "fileName,fileFormat,fileSize,docType,linkedCount,parseStatus,extractStatus,createdAt,errorNote" {
		t.Fatalf("字段顺序不符：%v", order)
	}

	// 幂等：第二次执行不再有任何变更
	st2, err := h.DaMigrateInvoiceHistoryFields102(ctx)
	if err != nil {
		t.Fatalf("migrate twice: %v", err)
	}
	if st2.Added != 0 || st2.Relabeled != 0 {
		t.Fatalf("第二次迁移必须无变更，实际 added=%d relabeled=%d", st2.Added, st2.Relabeled)
	}
}

// TestRound102RenameKeepsStorageAndLink 改展示名只写 title，物理文件名与关联元数据不变。
func TestRound102RenameKeepsStorageAndLink(t *testing.T) {
	db := newRound102DB(t)
	h := &BusinessExtractHandler{db: db}
	ctx := context.Background()

	meta := map[string]interface{}{
		"kind":             "invoice",
		"invoice_category": "油费发票",
		"fleet_cert_type":  "油费发票",
		"invoices": []interface{}{
			map[string]interface{}{"invoice_no": "11112222", "invoice_type": "油费发票"},
		},
	}
	raw, _ := json.Marshal(meta)
	kb := types.KnowledgeBase{ID: "kb-102", Name: "日常事务-发票"}
	if err := db.Create(&kb).Error; err != nil {
		t.Fatalf("create kb: %v", err)
	}
	k := types.Knowledge{
		ID: "k-102", KnowledgeBaseID: kb.ID,
		FileName: "2026.9-10油费发票.pdf", Title: "2026.9-10油费发票.pdf",
		Type: "file", TenantID: 0, CustomMetadata: types.JSON(raw),
	}
	if err := db.Create(&k).Error; err != nil {
		t.Fatalf("create knowledge: %v", err)
	}

	newTitle := "9-10 月油费发票（已核对）"
	if got, err := h.renameKnowledgeDisplayTitle(ctx, kb.ID, k.ID, newTitle); err != nil {
		t.Fatalf("rename: %v", err)
	} else if got != newTitle {
		t.Fatalf("返回的展示名应为 %q，实际 %q", newTitle, got)
	}

	var after types.Knowledge
	if err := db.Where("id = ?", k.ID).First(&after).Error; err != nil {
		t.Fatalf("reload: %v", err)
	}
	if after.Title != newTitle {
		t.Fatalf("title 应为 %q，实际 %q", newTitle, after.Title)
	}
	// 物理存储键（file_name / type / 路径）绝对不能变
	if after.FileName != "2026.9-10油费发票.pdf" {
		t.Fatalf("物理文件名被改写：%q", after.FileName)
	}
	if after.Type != "file" {
		t.Fatalf("存储类型被改写：%q", after.Type)
	}
	// 提取关联（custom_metadata 的分类与票据）必须完好
	var gotMeta map[string]interface{}
	if err := json.Unmarshal(after.CustomMetadata, &gotMeta); err != nil {
		t.Fatalf("metadata 不是合法 JSON: %v", err)
	}
	if gotMeta["invoice_category"] != "油费发票" {
		t.Fatalf("分类被改写：%v", gotMeta["invoice_category"])
	}
	invs, _ := gotMeta["invoices"].([]interface{})
	if len(invs) != 1 {
		t.Fatalf("票据关联丢失：%v", gotMeta["invoices"])
	}
}

// TestRound102BuiltinCardRenameDeleteAllowed 业务卡（含内置）可改名删除，历史卡永久锁定。
func TestRound102BuiltinCardRenameDeleteAllowed(t *testing.T) {
	db := newRound102DB(t)
	h := &FleetHandler{db: db}
	ctx := context.Background()

	energy := types.FleetCertGroup{
		ID: InvoiceCardEnergyID, TenantID: 0, ParentScope: InvoiceCardParentScope,
		Name: "能耗发票", Builtin: true, SortOrder: 10,
	}
	history := types.FleetCertGroup{
		ID: InvoiceCardHistoryID, TenantID: 0, ParentScope: InvoiceCardParentScope,
		Name: "历史记录", Builtin: true, SortOrder: 40,
	}
	for _, g := range []types.FleetCertGroup{energy, history} {
		if err := db.Create(&g).Error; err != nil {
			t.Fatalf("create group: %v", err)
		}
	}
	// 能耗卡下的分类（无记录）：删除应放行
	cat := types.FleetCategory{
		ID: "cat-energy-102", TenantID: 0, Scope: "invoice", Name: "电费发票",
		GroupID: InvoiceCardEnergyID, BuiltinKey: "invoice-energy-electric", Enabled: true,
	}
	if err := db.Create(&cat).Error; err != nil {
		t.Fatalf("create category: %v", err)
	}

	if err := h.renameInvoiceCardGroup(ctx, InvoiceCardEnergyID, "能耗票据"); err != nil {
		t.Fatalf("内置业务卡必须允许改名：%v", err)
	}
	var got types.FleetCertGroup
	if err := db.Where("id = ?", InvoiceCardEnergyID).First(&got).Error; err != nil {
		t.Fatalf("reload: %v", err)
	}
	if got.Name != "能耗票据" {
		t.Fatalf("改名未生效：%q", got.Name)
	}
	// 历史记录卡必须仍然锁定
	if err := h.renameInvoiceCardGroup(ctx, InvoiceCardHistoryID, "历史"); err == nil {
		t.Fatal("历史记录卡不得改名")
	}

	// 无记录时可删除
	if err := h.deleteInvoiceCardGroup(ctx, InvoiceCardEnergyID); err != nil {
		t.Fatalf("无记录的业务卡必须允许删除：%v", err)
	}
	// 历史记录卡必须仍然锁定
	if err := h.deleteInvoiceCardGroup(ctx, InvoiceCardHistoryID); err == nil {
		t.Fatal("历史记录卡不得删除")
	}
}

// TestRound102DeleteCardBlockedByRecords 卡片下任一分类有记录 → 删除被拦截。
func TestRound102DeleteCardBlockedByRecords(t *testing.T) {
	db := newRound102DB(t)
	h := &FleetHandler{db: db}
	ctx := context.Background()

	grp := types.FleetCertGroup{
		ID: InvoiceCardTollID, TenantID: 0, ParentScope: InvoiceCardParentScope,
		Name: "通行费发票", Builtin: true, SortOrder: 20,
	}
	if err := db.Create(&grp).Error; err != nil {
		t.Fatalf("create group: %v", err)
	}
	cat := types.FleetCategory{
		ID: "cat-toll-102", TenantID: 0, Scope: "invoice", Name: "通行费发票",
		GroupID: InvoiceCardTollID, BuiltinKey: "invoice-toll", Enabled: true,
	}
	if err := db.Create(&cat).Error; err != nil {
		t.Fatalf("create category: %v", err)
	}
	kb := types.KnowledgeBase{ID: "kb-102b", Name: "日常事务-发票"}
	if err := db.Create(&kb).Error; err != nil {
		t.Fatalf("create kb: %v", err)
	}
	raw, _ := json.Marshal(map[string]interface{}{
		"kind": "invoice", "invoice_category": "通行费发票", "fleet_cert_type": "通行费发票",
	})
	k := types.Knowledge{
		ID: "k-102b", KnowledgeBaseID: kb.ID, FileName: "通行费.pdf",
		Type: "file", TenantID: 0, CustomMetadata: types.JSON(raw),
	}
	if err := db.Create(&k).Error; err != nil {
		t.Fatalf("create knowledge: %v", err)
	}

	if err := h.deleteInvoiceCardGroup(ctx, InvoiceCardTollID); err == nil {
		t.Fatal("卡片下有记录时必须拦截删除")
	}
	// 软删记录后即可删除
	if err := db.Model(&types.Knowledge{}).Where("id = ?", k.ID).
		Update("deleted_at", "2026-12-08 00:00:00").Error; err != nil {
		t.Fatalf("soft delete: %v", err)
	}
	if err := h.deleteInvoiceCardGroup(ctx, InvoiceCardTollID); err != nil {
		t.Fatalf("记录清空后必须允许删除：%v", err)
	}
}
