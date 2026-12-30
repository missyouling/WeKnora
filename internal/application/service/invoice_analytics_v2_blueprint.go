// 智能分析引擎：蓝图服务（缓存 / AI 规划 / 规则兜底）（第 117-A 轮）。
//
// ============================ 三级策略（可用性优先） ============================
//
//	① 缓存命中（schema_hash 一致）→ 毫秒级返回，零 LLM 调用；
//	② LLM 可用 → 用「分类名 + 结构化画像」生成受控 JSON 蓝图（短超时 12s），
//	   经白名单校验器清洗（剔除无效字段、去掉基数=1 的死环、强制槽位对称）；
//	③ LLM 不可用/超时/输出不合规 → **无缝回落规则蓝图**（BuildRuleBlueprint）。
//
// 为什么必须这样分层：LLM 会超时、会被限流、会输出不合规 JSON。如果只有 AI 路径，
// 「首次进入某视角」在 LLM 抖动时就会空白 —— 这是不可接受的可用性缺陷。
//
// ============================ 缓存失效 ============================
//
// `schema_hash` = 视角 + 字段集合 + 画像特征的哈希。以下任一变化即自动重算：
//   · 分类字段配置变化（新增/删除/改名一个自定义字段）；
//   · 数据形态变化（从单供应商变成多供应商、从无数量变成有数量）。
// 后者是有意为之：数据形态变了，旧的「不画环形图」决策可能已经过时。
package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
	"gorm.io/gorm/clause"
)

// analyticsBlueprintTTL 蓝图缓存的有效期上限（即便 schema_hash 未变也定期刷新）。
//
// 30 天：蓝图是「展示编排」，不像金额那样需要强一致；但也不能永久缓存，
// 否则产品迭代后用户永远看到旧布局。
const analyticsBlueprintTTL = 30 * 24 * time.Hour

// EnsureBlueprintSchema 幂等建表（da_analytics_blueprints）。
//
// 与 fleet_attachments 同策略：AutoMigrate 单表 + IF NOT EXISTS 语义，
// 重复执行无害，且不触碰上游迁移体系。
func (s *InvoiceAnalyticsService) EnsureBlueprintSchema(ctx context.Context) {
	if s.db == nil {
		return
	}
	if err := s.db.WithContext(ctx).AutoMigrate(&types.AnalyticsBlueprintRecord{}); err != nil {
		logger.Warnf(ctx, "ensure da_analytics_blueprints schema failed: %v", err)
		return
	}
	// 第 117-B12.7 轮：全部下线 dual_axis_metric（用量与金额 / 电量与金额）。
	// 旧蓝图缓存里仍带 dual_axis_metric 的记录立即失效（清空 schema_hash 触发
	// 下次进入自动重建为 cumulative_compare）；幂等，重建后不再命中。
	if err := s.db.WithContext(ctx).Model(&types.AnalyticsBlueprintRecord{}).
		Where("blueprint_json LIKE ? OR pinned_widgets_json LIKE ?",
			"%dual_axis_metric%", "%dual_axis_metric%").
		Update("schema_hash", "").Error; err != nil {
		logger.Warnf(ctx, "invalidate legacy dual_axis blueprints failed: %v", err)
	}
}

// GetBlueprint 取某视角的蓝图（缓存优先，未命中则生成并落库）。
//
// force 为 true 时忽略缓存（对应 POST /blueprint/regenerate）。
func (s *InvoiceAnalyticsService) GetBlueprint(
	ctx context.Context, kbID string, tenantID uint64, scopeKey string, year int, force bool,
) (*types.AnalyticsBlueprint, error) {
	scope := s.resolveScope(ctx, scopeKey)

	// **先查缓存，再算画像**（第 117-A 轮性能修正）。
	//
	// 为什么顺序很重要：画像要跑一条 `jsonb_array_elements` 展开的聚合 SQL
	// （跨洋 400~700ms）。旧实现每次都先算画像再比对 hash，于是「命中缓存」
	// 也要付这笔钱 —— 真机实测 blueprint 缓存命中仍需 1.5~3.1s。
	//
	// 现在改用**轻量 hash**（只含视角 + 字段名集合，不含画像特征）做首次比对：
	// 命中即直接返回，完全不跑画像 SQL；未命中才走完整画像 + 生成。
	// 轻量 hash 变化覆盖了「分类字段增删改名」这一真正需要重算的场景；
	// 数据形态变化（单供应商→多供应商）由 TTL 兜底（30 天）。
	lightHash := s.lightSchemaHash(ctx, scope)
	if !force {
		if rec := s.loadBlueprintRecord(ctx, kbID, tenantID, scope.Key); rec != nil {
			if rec.SchemaHash == lightHash && time.Since(rec.UpdatedAt) < analyticsBlueprintTTL {
				var bp types.AnalyticsBlueprint
				if err := json.Unmarshal([]byte(rec.BlueprintJSON), &bp); err == nil {
					// 命中缓存也过一遍校验：字段可能在两次部署之间被删，而 hash
					// 只覆盖字段名集合。这里用**结构校验**（不按画像裁剪）——
					// 最小画像的基数/量价恒为 0，按它裁会把辅助位全部误删。
					minimal := AnalyticsScopeProfile{
						ScopeKey: scope.Key, ScopeType: scope.Type, Title: scope.Label,
						Category: scope.Category, CardID: scope.CardID,
						Fields: s.scopeFieldNames(ctx, scope),
					}
					if pinned := pinnedFromRecord(rec); pinned != nil {
						bp.PinnedWidgets = pinned
					}
					return sanitizeBlueprintStructural(&bp, minimal), nil
				}
			}
		}
	}

	profile := s.ProfileScope(ctx, kbID, tenantID, scope, year)
	wantHash := lightHash
	profile.HashOverride = wantHash

	// 生成：AI 优先，失败回落规则。
	//
	// 只有走到这里（缓存未命中 / force / hash 变化）才写库 —— 命中缓存时
	// 绝不重复 UPDATE（真机实测：一次 UPDATE 在跨洋链路上 620ms，
	// blueprint 接口曾因此从 0.2s 拖到 3.45s）。
	bp := s.generateBlueprint(ctx, profile)
	bp.SchemaHash = wantHash
	// 重规划不得丢掉用户钉住的卡片：固定卡片是用户意图，蓝图是布局建议。
	if pinned := s.loadPinnedSpecs(ctx, kbID, tenantID, scope.Key); pinned != nil {
		bp.PinnedWidgets = pinned
	}
	s.saveBlueprintRecord(ctx, kbID, tenantID, bp)
	return sanitizeBlueprint(&bp, profile), nil
}

// lightSchemaHash 计算「轻量 schema 哈希」：只含视角 + 字段名集合。
//
// 与 `AnalyticsScopeProfile.SchemaHash()` 的区别：
//   · 本函数**不跑画像 SQL**（只读分类字典，有 30s 缓存）→ 亚毫秒级；
//   · 覆盖「分类字段增删改名」这一真正需要重算蓝图的场景；
//   · 不覆盖「数据形态变化」（如从单供应商变成多供应商），由 TTL 兜底。
//
// 这是 blueprint 接口从 1.5~3.1s 降到 < 0.5s 的关键：命中缓存时完全不碰数据库。
func (s *InvoiceAnalyticsService) lightSchemaHash(ctx context.Context, scope AnalyticsScope) string {
	fields := s.scopeFieldNames(ctx, scope)
	sort.Strings(fields)
	raw := fmt.Sprintf("scope=%s|type=%s|cat=%s|card=%s|fields=%s",
		scope.Key, scope.Type, scope.Category, scope.CardID, strings.Join(fields, ","))
	return profileHashString(raw)[:32]
}

// generateBlueprint 调 LLM 生成；任何异常都回落规则蓝图。
func (s *InvoiceAnalyticsService) generateBlueprint(
	ctx context.Context, profile AnalyticsScopeProfile,
) types.AnalyticsBlueprint {
	if s.blueprintPlanner != nil {
		// 短超时：蓝图生成不能拖住首屏（12s 足够一次结构化输出）。
		callCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
		defer cancel()
		if bp, err := s.blueprintPlanner.PlanBlueprint(callCtx, profile); err == nil && bp != nil {
			bp.Source = types.BlueprintSourceAI
			// 校验器兜底：AI 输出必须与规则蓝图同样合规，否则退回规则。
			if validated := sanitizeBlueprint(bp, profile); len(validated.Widgets) >= 2 {
				return *validated
			}
			logger.Warnf(ctx, "[analytics] AI blueprint rejected by validator (scope=%s), falling back to rule",
				profile.ScopeKey)
		} else if err != nil {
			logger.Warnf(ctx, "[analytics] AI blueprint failed (scope=%s): %v, falling back to rule",
				profile.ScopeKey, err)
		}
	}
	return BuildRuleBlueprint(profile)
}

// sanitizeBlueprint 是**白名单校验器**（严格模式）：保证任何来源的蓝图都满足渲染契约。
//
// 清洗规则（每条都防一类真实故障）：
//  1. type / slot 不在受控枚举内 → 丢弃该 widget（前端无法渲染未知类型）；
//  2. 基数 = 1 的维度不得用 donut（100% 单色死环无信息量）；
//  3. 没有数量/均价时不得用 dual_axis（右轴全 0）；
//  4. 维度名必须在该视角的字段白名单内（防注入 + 防引用已删字段）；
//  5. 槽位对称：同一 slot 最多一个 widget（12 列栅格只有 4 个位置）；
//  6. 至少保留主图（primary_12）；若被清空则补一个 period_compare。
func sanitizeBlueprint(bp *types.AnalyticsBlueprint, profile AnalyticsScopeProfile) *types.AnalyticsBlueprint {
	return sanitizeBlueprintWith(bp, profile, true)
}

// sanitizeBlueprintStructural 只做**结构**校验（规则 1 / 4 / 5 / 6），
// 不按画像裁剪积木（跳过规则 2 / 3）。
//
// 为什么必须有这个模式（第 117-B 轮修复）：
//   117-A 为把 blueprint 接口压到缓存命中 < 0.5s，命中缓存时不再跑画像 SQL，
//   改用一个「只有字段名」的最小画像去过校验器。可规则 2/3 恰恰依赖画像里的
//   基数与量价标记 —— 最小画像里它们全是 0/false，于是：
//     · 分类构成环形图被判成「死环」→ 删；
//     · 量价双轴被判成「右轴全 0」→ 删；
//     · 多序列 / 供应商排行被判成「基数不足」→ 删。
//   结果同一份蓝图首刷 4 个积木、二刷只剩 2 个，`/query` 也跟着只聚合 2 个：
//   电费看不到量价双轴、通行费看不到车牌走势（真机必现）。
//   缓存里存的蓝图**本来就经过严格校验**（写库前走过一次），
//   所以命中缓存时再按画像裁一遍不但多余，而且有害。
func sanitizeBlueprintStructural(bp *types.AnalyticsBlueprint, profile AnalyticsScopeProfile) *types.AnalyticsBlueprint {
	return sanitizeBlueprintWith(bp, profile, false)
}

// sanitizeBlueprintWith 是校验器的唯一实现（strict=false 时跳过画像裁剪）。
func sanitizeBlueprintWith(
	bp *types.AnalyticsBlueprint, profile AnalyticsScopeProfile, strict bool,
) *types.AnalyticsBlueprint {
	if bp == nil {
		out := BuildRuleBlueprint(profile)
		return &out
	}
	allowedFields := make(map[string]struct{}, len(profile.Fields))
	for _, f := range profile.Fields {
		allowedFields[f] = struct{}{}
	}
	// 这几个是派生维度，不依赖分类字段配置。
	for _, f := range []string{"category", "seller_name", "tax_rate", "plate_no"} {
		allowedFields[f] = struct{}{}
	}

	validType := map[string]struct{}{
		types.WidgetTypePeriodCompare: {}, types.WidgetTypeMultiSeries: {},
		types.WidgetTypeCumulativeCompare: {}, types.WidgetTypeDimensionRank: {},
		types.WidgetTypeBreakdownDonut: {}, types.WidgetTypeLinkedTable: {},
	}
	validSlot := map[string]struct{}{
		types.SlotPrimary12: {}, types.SlotTable12: {},
		types.SlotAuxLeft6: {}, types.SlotAuxRight6: {},
	}

	usedSlot := map[string]struct{}{}
	kept := make([]types.BlueprintWidget, 0, len(bp.Widgets))
	for _, w := range bp.Widgets {
		if _, ok := validType[w.Type]; !ok {
			continue
		}
		if _, ok := validSlot[w.Slot]; !ok {
			continue
		}
		// 槽位唯一（同一格只放一个图，否则前端布局会重叠）。
		if _, dup := usedSlot[w.Slot]; dup {
			continue
		}
		// 维度白名单。
		if dim := strings.TrimSpace(w.Dimension); dim != "" {
			if _, ok := allowedFields[dim]; !ok {
				continue
			}
		}
		switch w.Type {
		case types.WidgetTypeBreakdownDonut:
			// 死环防护：基数必须 >= 2；上限 12（再多就不是「构成」而是一团乱麻）。
			// 仅严格模式按画像裁 —— 缓存命中时画像是最小画像，基数恒为 0。
			if strict {
				card := cardinalityOf(w.Dimension, profile)
				if card < 2 {
					continue
				}
				if card > 12 {
					continue
				}
			}
		case types.WidgetTypeMultiSeries:
			// 多序列至少要有 2 个对象才有对比意义。
			if strict && cardinalityOf(w.Dimension, profile) < 2 {
				continue
			}
		case types.WidgetTypeLinkedTable:
			if w.TableMode == "" {
				w.TableMode = "period"
			}
		}
		if w.TopN <= 0 {
			w.TopN = 5
		}
		if w.TopN > 20 {
			w.TopN = 20
		}
		if strings.TrimSpace(w.ID) == "" {
			w.ID = fmt.Sprintf("w_%s_%d", w.Type, len(kept))
		}
		usedSlot[w.Slot] = struct{}{}
		kept = append(kept, w)
	}
	bp.Widgets = kept

	// 必须至少有一个主图，否则页面首屏空白。
	hasPrimary := false
	for _, w := range bp.Widgets {
		if w.Slot == types.SlotPrimary12 {
			hasPrimary = true
			break
		}
	}
	if !hasPrimary {
		bp.Widgets = append([]types.BlueprintWidget{{
			ID: "w_primary_period", Type: types.WidgetTypePeriodCompare,
			Slot: types.SlotPrimary12, Title: bp.Title + "分期支出与同比",
			ShowMeanLine: true,
		}}, bp.Widgets...)
	}
	if bp.ScopeKey == "" {
		bp.ScopeKey = profile.ScopeKey
	}
	if bp.ScopeType == "" {
		bp.ScopeType = profile.ScopeType
	}
	if bp.Title == "" {
		bp.Title = profile.Title
	}
	if len(bp.RecommendedQuestions) == 0 {
		bp.RecommendedQuestions = ruleRecommendedQuestions(profile)
	}
	if strings.TrimSpace(bp.InsightPromptHint) == "" {
		bp.InsightPromptHint = ruleInsightHint(profile)
	}
	return bp
}

// cardinalityOf 返回某维度的去重基数（用于死环防护）。
func cardinalityOf(dim string, p AnalyticsScopeProfile) int {
	switch strings.TrimSpace(dim) {
	case "category":
		return p.CategoryCardinality
	case "seller_name":
		return p.SellerCardinality
	case "plate_no":
		return p.PlateCardinality
	case "tax_rate":
		// 税率档位通常 1~4 档，保守给 3（>= 2 才画环）。
		return 3
	default:
		// 自定义维度没有画像数据时保守返回 0（不画环，避免死环）。
		return 0
	}
}

// loadBlueprintRecord 读蓝图持久化行。
func (s *InvoiceAnalyticsService) loadBlueprintRecord(
	ctx context.Context, kbID string, tenantID uint64, scopeKey string,
) *types.AnalyticsBlueprintRecord {
	if s.db == nil {
		return nil
	}
	var rec types.AnalyticsBlueprintRecord
	err := s.db.WithContext(ctx).
		Where("tenant_id = ? AND knowledge_base_id = ? AND scope_key = ?", tenantID, kbID, scopeKey).
		Limit(1).Find(&rec).Error
	if err != nil || rec.ID == "" {
		return nil
	}
	return &rec
}

// saveBlueprintRecord 落库（upsert 语义）。
func (s *InvoiceAnalyticsService) saveBlueprintRecord(
	ctx context.Context, kbID string, tenantID uint64, bp types.AnalyticsBlueprint,
) {
	if s.db == nil {
		return
	}
	raw, err := json.Marshal(bp)
	if err != nil {
		return
	}
	now := time.Now()
	rec := types.AnalyticsBlueprintRecord{
		ID:              blueprintRecordID(tenantID, kbID, bp.ScopeKey),
		TenantID:        tenantID,
		KnowledgeBaseID: kbID,
		ScopeKey:        bp.ScopeKey,
		SchemaHash:      bp.SchemaHash,
		BlueprintJSON:   string(raw),
		Source:          bp.Source,
		CreatedAt:       now,
		UpdatedAt:       now,
	}
	// 单次 upsert（GORM 的 Save 会先 UPDATE 再 INSERT，跨洋链路上就是两次
	// 620ms 往返 —— 真机实测 blueprint 接口 3.45s 里 1.24s 全是这次双写）。
	// 用 clause.OnConflict 一次成型。
	if err := s.db.WithContext(ctx).Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "id"}},
		DoUpdates: clause.AssignmentColumns([]string{
			"schema_hash", "blueprint_json", "source", "updated_at",
		}),
	}).Create(&rec).Error; err != nil {
		logger.Warnf(ctx, "[analytics] save blueprint failed (scope=%s): %v", bp.ScopeKey, err)
	}
}

// profileHashString 计算任意字符串的短哈希（用于稳定 id 与版本戳）。
func profileHashString(in string) string {
	h := sha256.Sum256([]byte(in))
	return hex.EncodeToString(h[:])
}

// blueprintRecordID 生成稳定的行 id（同视角复用同一行，避免无限增长）。
func blueprintRecordID(tenantID uint64, kbID, scopeKey string) string {
	h := profileHashString(fmt.Sprintf("%d|%s|%s", tenantID, kbID, scopeKey))
	return "bp_" + h[:32]
}

// UpdateBlueprint 供 PUT 接口：用户微调蓝图或更新固定卡片。
func (s *InvoiceAnalyticsService) UpdateBlueprint(
	ctx context.Context, kbID string, tenantID uint64, scopeKey string,
	incoming types.AnalyticsBlueprint, pinned []types.BlueprintWidget, year int,
) (*types.AnalyticsBlueprint, error) {
	scope := s.resolveScope(ctx, scopeKey)
	profile := s.ProfileScope(ctx, kbID, tenantID, scope, year)
	incoming.ScopeKey = scope.Key
	if incoming.ScopeType == "" {
		incoming.ScopeType = scope.Type
	}
	incoming.Source = types.BlueprintSourceUser
	incoming.SchemaHash = profile.SchemaHash()
	// 固定卡片（第 117-C 轮）：清掉 id 冲突/非法类型后再落库，避免脏 spec 进库。
	incoming.PinnedWidgets = normalizePinnedWidgets(pinned, profile)
	// 用户输入同样要过校验器：前端可能传来引用了已删字段的旧蓝图。
	clean := sanitizeBlueprint(&incoming, profile)
	if err := s.persistBlueprint(ctx, kbID, tenantID, *clean, pinned); err != nil {
		return nil, err
	}
	return clean, nil
}

// persistBlueprint 落库（含 pinned widgets）。
func (s *InvoiceAnalyticsService) persistBlueprint(
	ctx context.Context, kbID string, tenantID uint64, bp types.AnalyticsBlueprint,
	pinned []types.BlueprintWidget,
) error {
	if s.db == nil {
		return fmt.Errorf("blueprint db unavailable")
	}
	raw, err := json.Marshal(bp)
	if err != nil {
		return err
	}
	pinnedRaw := "[]"
	if len(pinned) > 0 {
		if b, e := json.Marshal(pinned); e == nil {
			pinnedRaw = string(b)
		}
	}
	now := time.Now()
	rec := types.AnalyticsBlueprintRecord{
		ID:                blueprintRecordID(tenantID, kbID, bp.ScopeKey),
		TenantID:          tenantID,
		KnowledgeBaseID:   kbID,
		ScopeKey:          bp.ScopeKey,
		SchemaHash:        bp.SchemaHash,
		BlueprintJSON:     string(raw),
		PinnedWidgetsJSON: pinnedRaw,
		Source:            bp.Source,
		CreatedAt:         now,
		UpdatedAt:         now,
	}
	return s.db.WithContext(ctx).Save(&rec).Error
}

// pinnedFromRecord 从持久化行解码固定卡片（旧格式返回 nil）。
func pinnedFromRecord(rec *types.AnalyticsBlueprintRecord) []types.BlueprintWidget {
	if rec == nil || strings.TrimSpace(rec.PinnedWidgetsJSON) == "" {
		return nil
	}
	var out []types.BlueprintWidget
	if err := json.Unmarshal([]byte(rec.PinnedWidgetsJSON), &out); err != nil {
		return nil
	}
	// 第 117-B12.7 轮：旧固定卡里的 dual_axis 一并剔除（已下线，不再渲染）。
	kept := out[:0]
	for _, w := range out {
		if w.Type == types.WidgetTypeDualAxis {
			continue
		}
		kept = append(kept, w)
	}
	return kept
}

// loadPinnedSpecs 取某视角已固定的分析卡（无记录时返回 nil）。
func (s *InvoiceAnalyticsService) loadPinnedSpecs(
	ctx context.Context, kbID string, tenantID uint64, scopeKey string,
) []types.BlueprintWidget {
	return pinnedFromRecord(s.loadBlueprintRecord(ctx, kbID, tenantID, scopeKey))
}

// normalizePinnedWidgets 归一化前端提交的固定卡片：
//   - 类型/槽位/维度必须过白名单（复用与蓝图同一套校验）；
//   - id 必须唯一且稳定（重复钉同一张卡只保留第一条）；
//   - 槽位统一为 aux_left_6（固定区是 2 列网格，与 12 列槽位无关，但结构校验需要合法值）。
func normalizePinnedWidgets(
	in []types.BlueprintWidget, profile AnalyticsScopeProfile,
) []types.BlueprintWidget {
	if len(in) == 0 {
		return nil
	}
	allowedFields := make(map[string]struct{}, len(profile.Fields))
	for _, f := range profile.Fields {
		allowedFields[f] = struct{}{}
	}
	for _, f := range []string{"category", "seller_name", "plate_no", "tax_rate"} {
		allowedFields[f] = struct{}{}
	}
	validType := map[string]struct{}{
		types.WidgetTypePeriodCompare: {}, types.WidgetTypeMultiSeries: {},
		types.WidgetTypeCumulativeCompare: {}, types.WidgetTypeDimensionRank: {},
		types.WidgetTypeBreakdownDonut: {}, types.WidgetTypeLinkedTable: {},
	}
	seen := map[string]struct{}{}
	out := make([]types.BlueprintWidget, 0, len(in))
	for _, w := range in {
		if _, ok := validType[w.Type]; !ok {
			continue
		}
		if dim := strings.TrimSpace(w.Dimension); dim != "" {
			if _, ok := allowedFields[dim]; !ok {
				continue
			}
			if _, ok := validateDimension(dim, allowedFields); !ok {
				continue
			}
		}
		if strings.TrimSpace(w.ID) == "" {
			continue
		}
		if _, dup := seen[w.ID]; dup {
			continue
		}
		seen[w.ID] = struct{}{}
		w.Slot = types.SlotAuxLeft6
		if w.TopN <= 0 {
			w.TopN = 5
		}
		if w.TopN > 20 {
			w.TopN = 20
		}
		if w.Type == types.WidgetTypeLinkedTable && w.TableMode == "" {
			w.TableMode = "period"
		}
		out = append(out, w)
	}
	return out
}

// PinnedWidgets 读取某视角的固定卡片（第 117-C 轮起返回 spec 列表）。
func (s *InvoiceAnalyticsService) PinnedWidgets(
	ctx context.Context, kbID string, tenantID uint64, scopeKey string,
) []types.BlueprintWidget {
	return s.loadPinnedSpecs(ctx, kbID, tenantID, scopeKey)
}

// SetBlueprintHint 记录用户的一句话偏好（第 117-C 轮「AI 重新规划」旁的可选输入）。
//
// 为什么单独一个方法而不是把它塞进 GetBlueprint：
//   无参重规划（`force=true` 且无 hint）是既有行为，必须原样保留；
//   hint 属于「用户的额外偏好」，只在用户真的填了才写库，
//   写库方式是把偏好放到 `insight_prompt_hint` 的最前面 —— 这样
//   前端的蓝图抽屉能立刻看到「这条蓝图是按什么偏好生成的」。
func (s *InvoiceAnalyticsService) SetBlueprintHint(
	ctx context.Context, kbID string, tenantID uint64, scopeKey, hint string, year int,
) (*types.AnalyticsBlueprint, error) {
	bp, err := s.GetBlueprint(ctx, kbID, tenantID, scopeKey, year, false)
	if err != nil || bp == nil {
		return nil, err
	}
	hint = strings.TrimSpace(hint)
	if hint == "" {
		return bp, nil
	}
	// 幂等：重复提交同一句偏好不会不断堆叠前缀。
	if !strings.HasPrefix(bp.InsightPromptHint, hint) {
		if strings.TrimSpace(bp.InsightPromptHint) == "" {
			bp.InsightPromptHint = hint
		} else {
			bp.InsightPromptHint = hint + "｜" + bp.InsightPromptHint
		}
	}
	if err := s.persistBlueprint(ctx, kbID, tenantID, *bp, bp.PinnedWidgets); err != nil {
		return nil, err
	}
	return bp, nil
}
