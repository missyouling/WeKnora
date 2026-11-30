package handler

import (
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
)

// 12 个菜单必须全部有分类配置（第 28 轮 Q2 决策）：
// 成本 7 项统一 fleet-cost scope + 7 个分类；轮胎/年检各自独立 scope。
// 缺任何一个 → 该菜单的六同步（列/筛选/抽屉/规则）无源，只能回退前端硬编码。
func TestFleetRecordCategorySeedsCoverAllMenus(t *testing.T) {
	seeds := fleetRecordCategorySeeds()
	// [upstream-touch] 第 82 轮：轮胎并入维保、年检下线、成本收敛为 4 卡片 → 只剩 4 个种子
	if len(seeds) != 4 {
		t.Fatalf("应有 4 个记录型分类（成本 4 卡片），实际 %d", len(seeds))
	}
	byScope := map[string][]fleetCategorySeed{}
	for _, s := range seeds {
		if s.Scope == "" || s.Name == "" || s.BuiltinKey == "" {
			t.Fatalf("分类定义不完整: %+v", s)
		}
		if len(s.Subs) == 0 {
			t.Fatalf("%s/%s 没有默认字段", s.Scope, s.Name)
		}
		byScope[s.Scope] = append(byScope[s.Scope], s)
	}
	// 第 82 轮：tire / inspection 不再 seed（存量由 fleetMigrateRound82 迁移）
	if len(byScope[types.FleetCategoryScopeTire]) != 0 {
		t.Fatalf("轮胎不应再有独立分类（已并入维保/轮胎更换），实际 %d", len(byScope[types.FleetCategoryScopeTire]))
	}
	if len(byScope[types.FleetCategoryScopeInspection]) != 0 {
		t.Fatalf("年检不应再有独立分类（已由行驶证联动），实际 %d", len(byScope[types.FleetCategoryScopeInspection]))
	}
	if len(byScope[types.FleetCategoryScopeFleetCost]) != 4 {
		t.Fatalf("成本管理应有 4 个分类（加油/充电/请车/理赔），实际 %d", len(byScope[types.FleetCategoryScopeFleetCost]))
	}
}

// 字段清单必须覆盖前端旧 TYPES 的关键字段（删掉硬编码后靠它渲染表单）。
func TestFleetRecordCategorySeedsHaveKeyFields(t *testing.T) {
	// 车牌号是记录型菜单的归属键（派生台账按车牌归属、筛选器也按它派生），
	// 每个分类都必须有。
	// [upstream-touch] 第 82 轮：分类收敛为成本 4 卡片（轮胎并入维保后由前端种子校验）
	want := map[string][]string{
		"加油记录": {"车牌号", "订单时间", "油量", "实付金额", "油站名称"},
		"充电记录": {"车牌号码", "开始充电时间", "充电量", "总费用", "站点名称"},
		"请车记录": {"车牌号", "用车时间", "运费", "平台", "驾驶人"},
		"理赔记录": {"车牌号", "出险日期", "报案号", "理赔金额", "理赔状态"},
	}
	for _, s := range fleetRecordCategorySeeds() {
		keys := make(map[string]bool, len(s.Subs))
		for _, sub := range s.Subs {
			if keys[sub.Name] {
				t.Fatalf("%s/%s 字段重复: %s", s.Scope, s.Name, sub.Name)
			}
			keys[sub.Name] = true
			switch sub.DataType {
			// [upstream-touch] 第 82 轮：数据类型正式扩展 datetime / month / amount / attachment
			case "text", "textarea", "number", "date", "select", "array", "items",
				"datetime", "month", "amount", "attachment":
			default:
				t.Fatalf("%s/%s 字段 %s 的类型不合法: %q", s.Scope, s.Name, sub.Name, sub.DataType)
			}
		}
		for _, k := range want[s.Name] {
			if !keys[k] {
				t.Fatalf("%s/%s 缺少关键字段 %q", s.Scope, s.Name, k)
			}
		}
	}
}

// 幂等合并只补缺失字段：用户在设置抽屉改过的顺序/启停/类型绝不能被 seed 覆盖。
func TestMergeCategorySubsOnlyAppendsMissing(t *testing.T) {
	existing := []types.FleetCategorySub{
		{Name: "轮胎编号", Enabled: false, IsDefault: false, DataType: "textarea", Width: 200},
	}
	expected := []types.FleetCategorySub{
		{Name: "轮胎编号", Enabled: true, IsDefault: true, DataType: "text"},
		{Name: "品牌", Enabled: true, IsDefault: false, DataType: "text"},
	}
	merged, added := mergeCategorySubs(existing, expected)
	if added != 1 {
		t.Fatalf("只应补 1 个缺失字段，实际 %d", added)
	}
	if len(merged) != 2 {
		t.Fatalf("合并后应有 2 个字段，实际 %d", len(merged))
	}
	if merged[0].DataType != "textarea" || merged[0].Enabled {
		t.Fatalf("已有字段被覆盖: %+v", merged[0])
	}
	if merged[1].Name != "品牌" || !merged[1].Enabled {
		t.Fatalf("新增字段不正确: %+v", merged[1])
	}
	// 二次合并必须零改动（幂等）
	again, added2 := mergeCategorySubs(merged, expected)
	if added2 != 0 || len(again) != 2 {
		t.Fatalf("二次合并应幂等，added=%d len=%d", added2, len(again))
	}
}
