// 第 100 轮门禁：设置抽屉全中文化 + 能耗 4 分类正则 + 历史记录去重 + UI 偏好持久化。
//
// 需求逐条：
//  ① 发票分类 subs 的 Label 为空时必须回填规范中文（幂等、绝不覆盖用户改名）；
//  ② 能耗 4 分类（电/水/气/油）的字段级正则必须开箱可用；
//  ③ 历史记录同名分类只保留 builtin_key 那条（否则设置改在 A 行、列表读 B 行）；
//  ④ 启动期迁移连续执行两次，用户改过的 label/width/is_default 一律不变。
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

func newRound100DB(t *testing.T) *gorm.DB {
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

// TestRound100FieldLabelBackfill 空 Label 必须补中文，已有自定义 Label 不得覆盖。
func TestRound100FieldLabelBackfill(t *testing.T) {
	db := newRound100DB(t)
	h := &FleetHandler{db: db}
	ctx := context.Background()

	cat := types.FleetCategory{
		ID: "cat-round100-label", TenantID: 0, Scope: "invoice", Name: "电费发票",
		Enabled: true,
		Subs: []types.FleetCategorySub{
			// 三条空 label（历史脏数据形态）
			{Name: "invoiceNo", Enabled: true, IsDefault: true, DataType: "text"},
			{Name: "totalAmount", Enabled: true, IsDefault: true, DataType: "number"},
			{Name: "extractStatus", Enabled: true, IsDefault: true, DataType: "text"},
			// 用户改过名的字段：必须原样保留
			{Name: "remark", Label: "我的备注列", Enabled: true, DataType: "textarea"},
			// 用户自建中文键：label 为空也不该被英文键字典污染
			{Name: "用电量", Enabled: true, DataType: "number"},
		},
	}
	if err := db.Create(&cat).Error; err != nil {
		t.Fatalf("create category: %v", err)
	}

	if err := h.DaMigrateInvoiceFieldLabels100(ctx); err != nil {
		t.Fatalf("migrate labels: %v", err)
	}

	var got types.FleetCategory
	if err := db.Where("id = ?", cat.ID).First(&got).Error; err != nil {
		t.Fatalf("reload category: %v", err)
	}
	labels := map[string]string{}
	for _, s := range got.Subs {
		labels[s.Name] = s.Label
	}
	cases := map[string]string{
		"invoiceNo":     "发票号码",
		"totalAmount":   "价税合计",
		"extractStatus": "提取状态",
		"remark":        "我的备注列", // 用户自定义必须保留
		"用电量":           "用电量",  // 中文键原样保留
	}
	for name, want := range cases {
		if labels[name] != want {
			t.Fatalf("字段 %s 的 Label 期望 %q，实际 %q", name, want, labels[name])
		}
	}
}

// TestRound100FieldLabelBackfillIdempotent 连续跑两次，第二次不得再改动任何行。
func TestRound100FieldLabelBackfillIdempotent(t *testing.T) {
	db := newRound100DB(t)
	h := &FleetHandler{db: db}
	ctx := context.Background()
	cat := types.FleetCategory{
		ID: "cat-round100-idem", TenantID: 0, Scope: "invoice", Name: "水费发票",
		Enabled: true,
		Subs: []types.FleetCategorySub{
			{Name: "invoiceNo", Enabled: true, DataType: "text"},
			{Name: "amount", Label: "自定义金额", Enabled: true, DataType: "number", Width: 222},
		},
	}
	if err := db.Create(&cat).Error; err != nil {
		t.Fatalf("create: %v", err)
	}
	if err := h.DaMigrateInvoiceFieldLabels100(ctx); err != nil {
		t.Fatalf("first migrate: %v", err)
	}
	var first types.FleetCategory
	db.Where("id = ?", cat.ID).First(&first)
	// 第二次：不应产生任何写入（updated_at 不变）
	if err := h.DaMigrateInvoiceFieldLabels100(ctx); err != nil {
		t.Fatalf("second migrate: %v", err)
	}
	var second types.FleetCategory
	db.Where("id = ?", cat.ID).First(&second)
	if !first.UpdatedAt.Equal(second.UpdatedAt) {
		t.Fatalf("幂等失败：第二次迁移仍写库（%v → %v）", first.UpdatedAt, second.UpdatedAt)
	}
	for _, s := range second.Subs {
		if s.Name == "amount" && (s.Label != "自定义金额" || s.Width != 222) {
			t.Fatalf("用户配置被覆盖：label=%q width=%d", s.Label, s.Width)
		}
	}
}

// TestRound100EnergyRegexComplete 能耗 4 分类必须都拿到字段级正则。
func TestRound100EnergyRegexComplete(t *testing.T) {
	subs := invoiceStandardSubs(false)
	for _, cat := range []string{"电费发票", "水费发票", "气费发票", "油费发票"} {
		fields := defaultInvoiceRuleFields(cat, subs)
		if len(fields) == 0 {
			t.Fatalf("%s: 底稿字段为空", cat)
		}
		got := map[string]string{}
		for _, f := range fields {
			if f.Regex != "" {
				got[f.Name] = f.Regex
			}
		}
		// 五个形状确定的字段必须都有正则
		for _, need := range []string{"invoiceNo", "invoiceDate", "totalAmount", "taxRate", "tax"} {
			if got[need] == "" {
				names := make([]string, 0, len(got))
				for k := range got {
					names = append(names, k)
				}
				t.Fatalf("%s: 字段 %s 缺少正则（实际有正则的字段：%v）", cat, need, names)
			}
		}
	}
}

// TestRound100EnergyUsageRegex 电/水/气/油用量与单价字段必须能识别到正则语义。
func TestRound100EnergyUsageRegex(t *testing.T) {
	cases := map[string]string{
		"用电量": "usage_qty",
		"用水量": "usage_qty",
		"用气量": "usage_qty",
		"油量":  "usage_qty",
		"单价":  "unit_price",
		"电费单价": "unit_price",
	}
	for name, want := range cases {
		if got := invoiceFieldSemantic(name); got != want {
			t.Fatalf("%s 的语义期望 %q，实际 %q", name, want, got)
		}
		if invoiceFieldRegexFor(name, "电费发票") == "" {
			t.Fatalf("%s 必须能生成正则", name)
		}
	}
}

// TestRound100HistoryDedup 同名历史记录分类只保留 builtin_key 那条。
func TestRound100HistoryDedup(t *testing.T) {
	db := newRound100DB(t)
	h := &FleetHandler{db: db}
	ctx := context.Background()
	rows := []types.FleetCategory{
		{
			ID: "seed-invoice-history-invoice-history-fields", TenantID: 0,
			Scope: "invoice-history", BuiltinKey: "invoice-history-fields", Name: "历史记录",
			SortOrder: 1, Enabled: true,
			Subs: []types.FleetCategorySub{
				{Name: "fileName", Label: "文件", Enabled: true, IsDefault: true, DataType: "text"},
			},
		},
		{
			ID: "dup-history-row", TenantID: 0, Scope: "invoice-history", Name: "历史记录",
			SortOrder: 2, Enabled: true,
			Subs: []types.FleetCategorySub{
				{Name: "fileName", Label: "文件名", Width: 300, Enabled: true, IsDefault: true, DataType: "text"},
			},
		},
	}
	for i := range rows {
		if err := db.Create(&rows[i]).Error; err != nil {
			t.Fatalf("create row %d: %v", i, err)
		}
	}
	if err := h.DaDedupInvoiceHistory100(ctx); err != nil {
		t.Fatalf("dedup: %v", err)
	}
	var alive []types.FleetCategory
	db.Where("scope = ? AND deleted_at IS NULL", "invoice-history").Find(&alive)
	if len(alive) != 1 {
		t.Fatalf("历史记录分类应只剩 1 条，实际 %d 条", len(alive))
	}
	if alive[0].BuiltinKey != "invoice-history-fields" {
		t.Fatalf("必须保留 builtin_key 那条，实际保留 %q", alive[0].ID)
	}
	// 保留行的字段配置不能被吞：至少 fileName 仍在
	if len(alive[0].Subs) == 0 {
		t.Fatal("保留行的 subs 不得为空")
	}
}

// TestRound100SeedDoesNotOverwriteUserConfig 启动迁移不得覆盖用户改过的字段属性。
func TestRound100SeedDoesNotOverwriteUserConfig(t *testing.T) {
	db := newRound100DB(t)
	h := &FleetHandler{db: db}
	ctx := context.Background()
	cat := types.FleetCategory{
		ID: "cat-round100-keep", TenantID: 0, Scope: "invoice", Name: "油费发票",
		Enabled: true, SortOrder: 13,
		Subs: []types.FleetCategorySub{
			{Name: "invoiceNo", Label: "发票号（自定义）", Enabled: true, IsDefault: false,
				DataType: "text", Width: 188},
		},
	}
	if err := db.Create(&cat).Error; err != nil {
		t.Fatalf("create: %v", err)
	}
	// 连续两次全量迁移（模拟两次重启）
	for i := 0; i < 2; i++ {
		if err := h.DaMigrateInvoiceFieldLabels100(ctx); err != nil {
			t.Fatalf("migrate #%d: %v", i+1, err)
		}
	}
	var got types.FleetCategory
	db.Where("id = ?", cat.ID).First(&got)
	for _, s := range got.Subs {
		if s.Name != "invoiceNo" {
			continue
		}
		if s.Label != "发票号（自定义）" {
			t.Fatalf("用户改名被覆盖：%q", s.Label)
		}
		if s.Width != 188 {
			t.Fatalf("用户列宽被覆盖：%d", s.Width)
		}
		if s.IsDefault {
			t.Fatal("用户关闭的「默认表头」被强行打开")
		}
	}
}

// TestRound100HistoryFileNameNotStripped invoice-history 的 fileName 是台账真实列，
// 保存时绝不能被当作「列表系统列」剥离。
//
// 真机事故（第 100 轮）：用户在「历史记录设置」把「文件」列宽改成 280 保存后，
// fileName 从 subs 里消失，列表只剩 4 列；根因是 UpdateFleetCategory 无条件调用
// stripListSystemSubs，而 invoice 的 fileName 确实是「文件属性附带渲染」的系统列。
func TestRound100HistoryFileNameNotStripped(t *testing.T) {
	in := []types.FleetCategorySub{
		{Name: "fileName", Label: "文件", Width: 280, Enabled: true, IsDefault: true, DataType: "text"},
		{Name: "docType", Label: "归属分类", Enabled: true, IsDefault: true, DataType: "text"},
	}
	// invoice-history：必须原样保留
	got := stripListSystemSubsForScope("invoice-history", in)
	if len(got) != 2 {
		t.Fatalf("invoice-history 必须保留 fileName，实际只剩 %d 条：%+v", len(got), got)
	}
	if got[0].Name != "fileName" || got[0].Width != 280 {
		t.Fatalf("fileName 的列宽必须原样保留，实际 %+v", got[0])
	}
	// invoice（普通发票分类）：仍必须剥离
	got2 := stripListSystemSubsForScope("invoice", in)
	if len(got2) != 1 || got2[0].Name != "docType" {
		t.Fatalf("invoice scope 必须剥离 fileName，实际 %+v", got2)
	}
	// 空 scope（旧调用形态）：保持原行为（剥离）
	if got3 := stripListSystemSubs(in); len(got3) != 1 {
		t.Fatalf("stripListSystemSubs 必须保持旧行为（剥离 fileName），实际 %+v", got3)
	}
}
