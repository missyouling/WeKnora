package handler

import (
	"context"
	"strings"

	"github.com/Tencent/WeKnora/internal/application/service"
	"github.com/Tencent/WeKnora/internal/types"
)

// applyEnumOptionsToFields 把分类字段配置里的枚举选项注入提取字段（第 108 轮）。
//
// 为什么需要动态注入而不是直接读 extract_config：
//
//	枚举的可选值属于「字段结构」，口径与名称/类型/顺序一样以 **fleet_categories.subs**
//	为单一权威源（用户在字段设置抽屉里配的那一份）。extract_config 只承载
//	desc/rule/regex 这类提取口径，两边各存一份必然漂移 —— 与本轮 SubFields 的
//	注入口径完全一致。
//
// 匹配顺序：先按字段名（subs.name），再按中文标签（subs.label）。
// 存量分类里字段名常常就是中文（「学历」），而新分类用英文 snake_case，
// 两种都得能命中，否则一半用户配了枚举却仍拿到「type: string」。
//
// 只注入**启用**的字段与**启用**的选项：禁用项一旦进 Prompt，模型会输出用户
// 已经关掉的选项，下拉里没有该值 → 回显空白。
func applyEnumOptionsToFields(fields []types.ExtractFieldConfig, subs []types.FleetCategorySub) {
	if len(fields) == 0 || len(subs) == 0 {
		return
	}
	byKey := make(map[string]types.FleetCategorySub, len(subs)*2)
	for _, s := range subs {
		if s.DataType != "enum" || !s.Enabled {
			continue
		}
		if n := strings.TrimSpace(s.Name); n != "" {
			byKey[n] = s
		}
		// 中文标签也建索引；只在不冲突时写入，避免两条同 label 的字段互相覆盖。
		if l := strings.TrimSpace(s.Label); l != "" {
			if _, exists := byKey[l]; !exists {
				byKey[l] = s
			}
		}
	}
	if len(byKey) == 0 {
		return
	}
	for i := range fields {
		if !fields[i].Enabled {
			continue
		}
		s, ok := byKey[strings.TrimSpace(fields[i].Name)]
		if !ok {
			if l := strings.TrimSpace(fields[i].Label); l != "" {
				s, ok = byKey[l]
			}
		}
		if !ok {
			continue
		}
		labels := make([]string, 0, len(s.EnumOptions))
		for _, o := range s.EnumOptions {
			if o.Enabled != nil && !*o.Enabled {
				continue
			}
			if v := strings.TrimSpace(o.Label); v != "" {
				labels = append(labels, v)
			}
		}
		if len(labels) == 0 {
			// 没有可选值就保持原类型：空枚举会让模型无从取值，也不该改它的类型。
			continue
		}
		fields[i].Type = "enum"
		fields[i].EnumOptions = labels
		fields[i].EnumMultiple = s.EnumMultiple
	}
}

// injectInvoiceEnumFields 从分类配置读取枚举选项并注入本次提取的字段定义。
//
// 只影响本次 Prompt 生成，不持久化到 extract_config 表（与 injectInvoiceItemSubFields 同契约）。
func (h *BusinessExtractHandler) injectInvoiceEnumFields(ctx context.Context, certType string, cfg *types.KbExtractConfig) {
	if cfg == nil {
		return
	}
	name := strings.TrimSpace(certType)
	if name == "" {
		return
	}
	var cat types.FleetCategory
	if err := h.db.WithContext(ctx).
		Where("tenant_id = 0 AND scope = ? AND name = ? AND deleted_at IS NULL",
			types.FleetCategoryScopeInvoice, name).
		First(&cat).Error; err != nil {
		return
	}
	applyEnumOptionsToFields(cfg.Fields, cat.Subs)
}

// fieldsSchemaPreview 计算「本次提取实际会注入的 {{fields_schema}}」（第 108 轮）。
//
// 为什么在服务端算而不是前端拼：
//
//	Schema 的唯一权威源是 Go 侧 `service.BuildFieldsSchema`，前端再写一份必然漂移
//	（枚举 / 明细子列 / 金额类型的写法只要有一处分叉，用户看到的预览就和模型
//	真正收到的不一样，预览反而变成误导）。
//
// 注入顺序与真实提取严格一致：先明细子列、再枚举措 —— 预览才有意义。
// 只改内存副本，不落库（读接口不产生写副作用）。
func (h *BusinessExtractHandler) fieldsSchemaPreview(ctx context.Context, cfg *types.KbExtractConfig, scope, certType string) string {
	if cfg == nil {
		return ""
	}
	// 对齐是预览成立的前提：用户在「字段定义」里新增的字段**此刻还没进 extract_config**
	// （那份配置要等用户打开「提取规则」并保存才会重写）。不做对齐的话，刚加的枚举字段
	// 在预览里根本不存在 —— 用户会以为「配了枚举却没进 Prompt」。
	aligned := h.alignExtractConfigWithCategory(ctx, cfg, scope, certType)
	if aligned != nil {
		cfg = aligned
	}
	h.injectInvoiceItemSubFields(ctx, certType, cfg)
	h.injectInvoiceEnumFields(ctx, certType, cfg)
	return service.BuildFieldsSchema(cfg.Fields)
}

// attachFieldsSchema 把算好的 Schema 挂到读接口的响应体上（第 108 轮）。
//
// `withBuiltinPrompt` 返回 `any`：正常路径是 map[string]any，序列化失败时回退成
// 原始结构体。只有 map 形态能挂附加键，其它形态原样返回（不为了预览去改响应契约）。
func attachFieldsSchema(data any, schema string) any {
	if schema == "" {
		return data
	}
	if m, ok := data.(map[string]any); ok {
		m["fields_schema"] = schema
		return m
	}
	return data
}
