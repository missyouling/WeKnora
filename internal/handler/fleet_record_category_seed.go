// 车队 12 个菜单的分类种子（第 28 轮 Q2/Q5 决策）。
//
// 背景：轮胎 / 年检 / 成本 7 项此前只有前端 `TYPES` / `RECORD_COLS` 两份硬编码，
// 数据库里没有任何分类 → 「字段定义 / 列表列 / 筛选器 / 抽屉字段 / 提取规则」
// 五条链路全部无法从 subs 派生，用户改一个字段要发一次前端版本。
//
// 本文件把 9 类字段一次性幂等 seed 进 fleet_categories：
// tire → 轮胎管理（单分类）；inspection → 年检管理（单分类）；
// fleet-cost → 加油充电 / 路桥费 / 维修保养费 / 保险理赔 / 违章处理 / 辅材记录 / 请车记录。
//
// 字段命名口径：**中文名即 data key**。记录型存量仅 5 条且都是档案类，没有
// `data.tire_no` 这类英文键的历史包袱，统一中文可以少一层映射
// （前端 form.data['轮胎编号'] 直存直取），也让用户在抽屉里看到的字段名
// 与 subs 完全一致。
//
// 类型只用 text/textarea/number/date：`FleetCategorySub` 没有枚举选项字段，
// 引入 select 需要额外的 options schema 与迁移；枚举值先按文本录入，
// 后续如需下拉再扩 schema（不影响已存数据）。
package handler

import (
	"context"

	"github.com/google/uuid"

	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
)

// fleetCategorySeed 一条分类种子（与库存分类按 scope+name 对齐）。
type fleetCategorySeed struct {
	Scope      string
	Name       string
	BuiltinKey string
	SortOrder  int
	Subs       []types.FleetCategorySub
}

// txt/num/dt/area 是种子字段的构造器：统一 Enabled=true、IsDefault 由调用方决定。
func txt(name string) types.FleetCategorySub {
	return types.FleetCategorySub{Name: name, Enabled: true, DataType: "text"}
}

func num(name string) types.FleetCategorySub {
	return types.FleetCategorySub{Name: name, Enabled: true, DataType: "number"}
}

func dt(name string) types.FleetCategorySub {
	return types.FleetCategorySub{Name: name, Enabled: true, DataType: "date"}
}

func area(name string) types.FleetCategorySub {
	return types.FleetCategorySub{Name: name, Enabled: true, DataType: "textarea"}
}

// def 把字段标记为「列表默认展示」。
func def(s types.FleetCategorySub) types.FleetCategorySub {
	s.IsDefault = true
	return s
}

// filt 把字段标记为「筛选栏可见」。
//
// 口径（第 29 轮）：**每个分类最多 2~3 个高频字段可筛**。之前把 subs 全量
// 塞进 BusinessFilterBar，29 个字段平铺占满 4 行（真机截图确认）。其余字段
// 默认不可筛，用户可在「设置 → 字段定义」里手动开启并点保存。
// 与 IsDefault（列表默认显示）完全独立：一个字段可以默认显示但不可筛。
func filt(s types.FleetCategorySub) types.FleetCategorySub {
	s.Filterable = true
	return s
}

// fleetRecordCategorySeeds 返回 9 个记录型分类的默认配置。
//
// 顺序即左侧菜单顺序：轮胎 → 年检 → 成本 7 项（加油/路桥/维修/保险/违章/辅材/请车）。
func fleetRecordCategorySeeds() []fleetCategorySeed {
	// [upstream-touch] 第 82 轮：轮胎/年检/成本 7 项的旧种子已全部下线。
	// 存量分类与记录由 fleetMigrateRound82 迁移（停用不删除，数据不丢），
	// 新的 4 张成本卡片由 FleetCostCardSeeds82() 在函数末尾追加。
	seeds := []fleetCategorySeed{}
	// 第 82 轮：4 卡片种子由 fleet_round82.go 提供（字段口径与前端 fleetCostCards.ts 同源）
	return append(seeds, FleetCostCardSeeds82()...)
}

// mergeCategorySubs 把 expected 中**缺失**的字段追加到 existing，返回新数组与新增数。
//
// 只补不改：用户在设置抽屉里调整过的顺序、启停、类型、宽度一律保留；
// 同名即视为同一字段（中文名就是 data key，改名等同新增字段，属预期行为）。
func mergeCategorySubs(existing, expected []types.FleetCategorySub) ([]types.FleetCategorySub, int) {
	have := make(map[string]bool, len(existing))
	for _, s := range existing {
		have[s.Name] = true
	}
	merged := existing
	added := 0
	for _, e := range expected {
		if have[e.Name] {
			continue
		}
		merged = append(merged, e)
		have[e.Name] = true
		added++
	}
	return merged, added
}

// seedFleetRecordCategories 幂等写入 9 个记录型分类。
//
// 只处理 tenant_id=0 的模板行（与发票分类 seed 同口径）：用户租户的分类由
// 「从模板复制」链路创建，直接在模板上补字段即可被后续新建租户继承。
// 存量租户若已有同名分类，这里也会按 (tenant_id, scope, name) 命中并补字段。
func (h *FleetHandler) seedFleetRecordCategories(ctx context.Context) {
	// 记录型 scope 按租户隔离（与 vehicle/driver/maintain 同口径），
	// 因此要为「已有分类的每个租户」各补一份，而不是只写 tenant_id=0 的模板行 ——
	// 前端 ListFleetCategories 走 tenant_id = 当前租户，模板行查不到。
	tenantIDs := []int64{0}
	var existing []int64
	if err := h.db.WithContext(ctx).Model(&types.FleetCategory{}).
		Where("deleted_at IS NULL AND tenant_id > 0").
		Distinct().Pluck("tenant_id", &existing).Error; err == nil {
		tenantIDs = append(tenantIDs, existing...)
	}
	for _, tenantID := range tenantIDs {
		h.seedFleetRecordCategoriesForTenant(ctx, tenantID)
		// [upstream-touch] 第 82 轮：分类补完后做菜单重组迁移（幂等，见 fleet_round82.go）
		if _, err := h.fleetMigrateRound82(ctx, tenantID); err != nil {
			logger.Warnf(ctx, "第 82 轮车队迁移失败(tenant=%d): %v", tenantID, err)
		}
		// [upstream-touch] 第 84 轮：清理「请车记录」混入的 6 个历史旧字段
		if _, err := h.hrCleanDispatchLegacyFields84(ctx, tenantID); err != nil {
			logger.Warnf(ctx, "第 84 轮清理请车记录旧字段失败(tenant=%d): %v", tenantID, err)
		}
	}
}

// seedFleetRecordCategoriesForTenant 为单个租户补齐 9 个记录型分类。
func (h *FleetHandler) seedFleetRecordCategoriesForTenant(ctx context.Context, tenantID int64) {
	for _, seed := range fleetRecordCategorySeeds() {
		var rows []types.FleetCategory
		err := h.db.WithContext(ctx).
			Where("tenant_id = ? AND scope = ? AND name = ? AND deleted_at IS NULL",
				tenantID, seed.Scope, seed.Name).
			Find(&rows).Error
		if err != nil {
			logger.Warnf(ctx, "seed fleet record category %s/%s: query failed: %v", seed.Scope, seed.Name, err)
			continue
		}
		if len(rows) == 0 {
			cat := types.FleetCategory{
				ID:         uuid.New().String(),
				TenantID:   tenantID,
				Scope:      seed.Scope,
				Name:       seed.Name,
				BuiltinKey: seed.BuiltinKey,
				Subs:       seed.Subs,
				SortOrder:  seed.SortOrder,
				Enabled:    true,
			}
			if cerr := h.db.WithContext(ctx).Create(&cat).Error; cerr != nil {
				logger.Warnf(ctx, "seed fleet record category %s/%s: create failed: %v", seed.Scope, seed.Name, cerr)
				continue
			}
			logger.Infof(ctx, "seeded fleet record category %s/%s (fields=%d)", seed.Scope, seed.Name, len(seed.Subs))
			continue
		}
		for i := range rows {
			merged, added := mergeCategorySubs(rows[i].Subs, seed.Subs)
			if added == 0 {
				continue
			}
			// 必须用结构体 Save，不能 Update("subs", 切片)：GORM 会把 []FleetCategorySub
			// 当 record 传给 PG，报 `column "subs" is of type jsonb but expression is
			// of type record`（SQLSTATE 42804），字段永远补不进去。Save 走 JSON 序列化，
			// PG 与 sqlite 都能落库。
			rows[i].Subs = merged
			if uerr := h.db.WithContext(ctx).Save(&rows[i]).Error; uerr != nil {
				logger.Warnf(ctx, "seed fleet record category %s/%s: backfill failed: %v",
					seed.Scope, seed.Name, uerr)
				continue
			}
			logger.Infof(ctx, "backfilled %d field(s) into fleet category %s/%s", added, seed.Scope, seed.Name)
		}
	}
}
