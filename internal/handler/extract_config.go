package handler

import (
	"context"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/Tencent/WeKnora/internal/application/service"
	"github.com/Tencent/WeKnora/internal/errors"
	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
	secutils "github.com/Tencent/WeKnora/internal/utils"
)

const maxExtractConfigVersions = 20

// getExtractConfig 按知识库 × scope 读取生效中的提取规则配置；certType 非空时精确匹配类型，为空时回退整体规则。
func (h *BusinessExtractHandler) getExtractConfig(ctx context.Context, kbID, scope, certType string) *types.KbExtractConfig {
	var ec types.KbExtractConfig
	q := h.db.WithContext(ctx).
		Where("knowledge_base_id = ? AND scope = ? AND enabled = TRUE AND deleted_at IS NULL",
			kbID, strings.TrimSpace(scope))
	ct := strings.TrimSpace(certType)
	if ct != "" {
		q = q.Where("cert_type = ?", ct)
	} else {
		// 整体规则：cert_type 为空或 __all__ 哨兵
		q = q.Where("cert_type = ? OR cert_type = ?", "", "__all__")
	}
	if err := q.Order("updated_at DESC").First(&ec).Error; err != nil {
		return nil
	}
	return &ec
}

// resolveInvoiceRuleCfg 发票提取规则解析：优先按上传打标的分类规则（certType）读取，
// 分类规则缺失时回退「普通发票」规则（内置通用兜底），再缺失回退整体规则（” / __all__）。
func (h *BusinessExtractHandler) resolveInvoiceRuleCfg(ctx context.Context, kbID, certType string) *types.KbExtractConfig {
	scope := types.FleetCategoryScopeInvoice
	if ct := strings.TrimSpace(certType); ct != "" {
		if cfg := h.getExtractConfig(ctx, kbID, scope, ct); cfg != nil {
			return cfg
		}
		if cfg := h.getExtractConfig(ctx, kbID, scope, "普通发票"); cfg != nil {
			return cfg
		}
	}
	return h.getExtractConfig(ctx, kbID, scope, "")
}

// injectInvoiceItemSubFields 从分类配置（fleet_categories，tenant_id=0，scope=invoice）
// 实时读取 data_type=items 字段的 SubFields（子列口径的单一权威源，用户在字段设置里
// 可编辑），注入提取规则 cfg.Fields 中 Type=items 的字段。分类缺失或 items 无子列
// 配置时保持默认（items 四键 name/qty/price/tax_rate 兜底），保证非明细分类不受影响。
// 该注入只影响本次提取的 Prompt 生成，不持久化到 extract_config 表。
func (h *BusinessExtractHandler) injectInvoiceItemSubFields(ctx context.Context, certType string, cfg *types.KbExtractConfig) {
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
	var subs []types.FleetItemSubField
	seen := map[string]bool{}
	for _, s := range cat.Subs {
		if s.DataType != "items" {
			continue
		}
		for _, sf := range s.SubFields {
			k := strings.TrimSpace(sf.Key)
			if k == "" || seen[k] {
				continue
			}
			seen[k] = true
			subs = append(subs, sf)
		}
	}
	if len(subs) == 0 {
		return
	}
	// 稳定顺序：按 Key 字典序，保证 Prompt 每次生成一致
	sort.Slice(subs, func(i, j int) bool { return subs[i].Key < subs[j].Key })
	injected := false
	for i := range cfg.Fields {
		if cfg.Fields[i].Type != "items" {
			continue
		}
		// 按 key 合并：结构（label/type/width/builtin）以分类配置为权威，
		// 口径（desc/rule/regex/enabled）以 extract_config 为权威。
		// 直接覆盖会让用户在「提取规则」面板为明细子项配的规则在下次提取时静默丢失。
		existing := make(map[string]types.FleetItemSubField, len(cfg.Fields[i].SubFields))
		for _, old := range cfg.Fields[i].SubFields {
			existing[strings.TrimSpace(old.Key)] = old
		}
		merged := make([]types.FleetItemSubField, 0, len(subs))
		for _, sf := range subs {
			if old, ok := existing[sf.Key]; ok {
				sf.Desc, sf.Rule, sf.Regex = old.Desc, old.Rule, old.Regex
				if old.Enabled != nil {
					sf.Enabled = old.Enabled
				}
			}
			merged = append(merged, sf)
		}
		cfg.Fields[i].SubFields = merged
		// 强制启用：Prompt 生成会跳过未启用字段（knowledge_invoice_extract.go 的
		// buildInvoiceRuleSystemPrompt / invoiceItemsSubFieldsInstruction 都判 !Enabled），
		// 字段被禁用时子列根本不会进 Prompt，模型自然不会输出车牌号/车辆类型/
		// 通行日期（2026-10-17 实测：items.enabled=false 导致 4 个子列全丢）。
		cfg.Fields[i].Enabled = true
		injected = true
	}
	// 规则里没有 items 字段时追加一个：否则上面的循环一次都不执行，子列无处注入，
	// Prompt 只字不提明细子列。实测该 KB「通行费发票」规则的 fields 为空数组，
	// 正是子列全部缺失的直接原因（只开分类里的 items 开关并不够）。
	if !injected {
		cfg.Fields = append(cfg.Fields, types.ExtractFieldConfig{
			Name:      "items",
			Label:     "明细",
			Type:      "items",
			Enabled:   true,
			SubFields: subs,
		})
	}
}

func validateExtractScope(scope string) bool {
	return scope == types.FleetCategoryScopeVehicle ||
		scope == types.FleetCategoryScopeDriver ||
		scope == types.FleetCategoryScopeMaintain ||
		scope == types.FleetCategoryScopeInvoice ||
		scope == "contract" ||
		scope == "regulation" ||
		scope == "award_punish" ||
		// energy：能耗设置抽屉的 scope（市电账单/光伏账单/能耗单三类共用）。
		// 漏了它会让「提取规则」页能读不能存——点保存报「scope 必须是 …」，
		// 用户配的规则全部丢失（真机踩过）。
		scope == EnergyScope ||
		// 第 104 轮：历史记录列表的字段配置（scope=invoice-history）。
		// 与上面 energy 完全同型的坑：读取路径（isBusinessCategoryScope /
		// businessScopes）早已放行，写入侧却漏了 —— 「历史记录设置 → 高级模式 →
		// 恢复默认模板 → 保存」直接 400，用户改的规则与 Prompt 全部丢失且重启不可恢复。
		scope == InvoiceHistoryScope
}

// InvoiceHistoryScope 是发票「历史记录」列表的字段配置 scope。
//
// 它不是发票分类（没有证照类型维度），而是「已上传文件台账」的列配置，
// 读写两条路径必须用同一个常量，避免再次出现「读放行、写不放行」的口径分裂。
const InvoiceHistoryScope = "invoice-history"

// invalidExtractScopeMessage 是 scope 校验失败时的统一提示。
//
// 必须与 validateExtractScope 的白名单逐项对应：提示里没列出的合法值会让用户
// 以为「这个 scope 不支持」（第 104 轮 energy / invoice-history 都踩过这个坑）。
const invalidExtractScopeMessage = "scope 必须是 vehicle|driver|maintain|invoice|invoice-history|" +
	"contract|regulation|award_punish|energy"

func normalizeExtractFields(fields []types.ExtractFieldConfig) []types.ExtractFieldConfig {
	seen := map[string]bool{}
	out := make([]types.ExtractFieldConfig, 0, len(fields))
	for _, f := range fields {
		name := strings.TrimSpace(f.Name)
		if name == "" || seen[name] {
			continue
		}
		seen[name] = true
		if f.Type == "" {
			f.Type = "string"
		}
		out = append(out, f)
	}
	return out
}

// GetExtractConfig godoc
// @Summary      获取提取规则配置
// @Description  按 kb_id + scope + cert_type 返回字段配置与高级 Prompt 模板；无配置时返回空结构。
// @Tags         知识管理
// @Accept       json
// @Produce      json
// @Param        id         path    string  true  "知识库ID"
// @Param        scope      query   string  false "vehicle|driver|maintain，默认 vehicle"
// @Param        cert_type  query   string  true  "证照类型"
// @Success      200  {object}  map[string]interface{}
// @Router       /knowledge-bases/{id}/extract-config [get]
func (h *BusinessExtractHandler) GetExtractConfig(c *gin.Context) {
	ctx := c.Request.Context()
	kbID := secutils.SanitizeForLog(c.Param("id"))
	if kbID == "" {
		c.Error(errors.NewBadRequestError("knowledge base id cannot be empty"))
		return
	}
	scope := strings.TrimSpace(c.Query("scope"))
	if scope == "" {
		scope = types.FleetCategoryScopeVehicle
	}
	certType := strings.TrimSpace(c.Query("cert_type"))
	if _, _, _, _, err := h.validateKnowledgeBaseAccessWithKBID(c, kbID); err != nil {
		c.Error(err)
		return
	}
	ec := h.getExtractConfig(ctx, kbID, scope, certType)
	// 合同/制度/通知公告：未保存过配置时现场合成默认底稿并落库（幂等），
	// 已保存过则补齐 desc/rule/regex/prompt_template 的空值（不覆盖用户改过的文案）。
	// 这样用户第一次打开「设置 -> 提取规则」就能看到完整规则，而不是一片「未配置」。
	if isBusinessDocumentScope(scope) {
		if _, _, tenantID, _, aerr := h.validateKnowledgeBaseAccessWithKBID(c, kbID); aerr == nil {
			if ensured := h.ensureBusinessExtractConfigDefaults(ctx, kbID, tenantID, scope, certType); ensured != nil {
				ec = ensured
			}
		}
	} else if service.IsFleetArchiveScope(scope) && certType != "" {
		// 车辆/司机/维保：字段清单来自分类 subs，规则/正则由 service 注册表富化。
		// 未保存过就现场合成并落库，用户第一次打开「提取规则」即可看到完整 Prompt。
		if _, _, tenantID, _, aerr := h.validateKnowledgeBaseAccessWithKBID(c, kbID); aerr == nil {
			if ensured := h.ensureFleetArchiveExtractConfigDefaults(ctx, kbID, tenantID, scope, certType); ensured != nil {
				ec = ensured
			}
		}
	}
	if ec == nil {
		// 发票分类没有配置时，按「分类对应的发票类型」现场合成一份底稿返回
		// （不落库）：新建的分类无需重启服务就能看到对应规则与正则。
		// 合成前同样走 matchInvoiceRuleTemplate 的类型校验，类型对不上只给通用规则。
		if scope == types.FleetCategoryScopeInvoice && certType != "" {
			if synth := h.synthesizeInvoiceRuleConfig(ctx, certType); synth != nil {
				// 第 107 轮：一并回传内置业务 Prompt，供前端「恢复内置默认」使用
				// 第 108 轮：再回传本次提取实际会注入的 {{fields_schema}}（含枚举可选值），
				// 让用户在高级模式里看到的就是模型真正收到的约束。
				data := withBuiltinPrompt(synth, scope, certType)
				data = attachFieldsSchema(data, h.fieldsSchemaPreview(ctx, synth, scope, certType))
				c.JSON(http.StatusOK, gin.H{"success": true, "data": data})
				return
			}
		}
		c.JSON(http.StatusOK, gin.H{"success": true, "data": gin.H{
			"scope": scope, "cert_type": certType,
			"fields": []types.ExtractFieldConfig{}, "advanced_enabled": false, "prompt_template": "", "version": 0,
		}})
		return
	}
	// 六同步（2026-10-21）：返回前按**最新 subs** 对齐字段集合 / 顺序 / 类型。
	// 用户在「字段定义」里删除、改名、改类型后，只要切到「提取规则」Tab 就该看到
	// 同步结果——不必保存一次规则、也不必等重启。对齐只改内存副本（不落库），
	// 用户点保存时才真正持久化，避免读接口产生写副作用。
	if isBusinessDocumentScope(scope) && certType != "" {
		ec = h.alignExtractConfigWithCategory(ctx, ec, scope, certType)
	}
	// 能耗：把配置按最新 subs 对齐，并从字段目录补齐 desc/rule/regex 的空值。
	//
	// 不做这一步的后果（真机）：用户在设置里打开「提取规则 → 光伏账单」，
	// 看到的是一批 desc/rule 空白的字段，以为规则没生效 —— 实际是存量配置
	// 由旧版目录生成，缺后加字段的规则文案。对齐只改内存副本，保存时才落库。
	if scope == EnergyScope && ec != nil && certType != "" {
		ec = h.alignEnergyConfigWithSubs(ctx, ec, certType)
	}
	// 第 108 轮：{{fields_schema}} 预览（含枚举措注入后的可选范围）
	data := attachFieldsSchema(withBuiltinPrompt(ec, scope, certType), h.fieldsSchemaPreview(ctx, ec, scope, certType))
	c.JSON(http.StatusOK, gin.H{"success": true, "data": data})
}

// alignExtractConfigWithCategory 把一份提取规则配置按**最新分类 subs** 对齐（只改内存副本）。
//
// 六同步（同步点②）：用户在「字段定义」里删 / 改 / 增 / 排序字段后，提取规则面板必须
// 立刻与字段定义一致。此前的实现让两处各自为政：
//
//	· 字段定义删掉的字段 → 提取规则里仍在（保存时被后端静默忽略，但界面上还看得见）；
//	· 字段改名（摘要→摘要2）→ 提取规则精确 `cfgMap.get("summary")` 命中旧键，
//	  界面上新名字 miss、旧名字无配置，用户配的 desc/rule/regex 看起来"丢了"；
//	· 字段改类型（text→array）→ 规则面板还显示「字符串」。
//
// 对齐规则（与前端 sixWaySync.buildRuleFieldsFromSubs 同一口径）：
//
//	· 集合 / 顺序 / 启用 → subs；
//	· 类型 → subs.data_type（extract_config 里的旧 type 只做缺省）；
//	· desc / rule / regex / required → 保留用户在规则面板配的文案（按 name 命中，
//	  改名时回退按 subs.label 匹配旧行，迁移其口径）。
//
// 不落库：GET 接口不得产生写副作用（用户可能只是打开看一眼）。
func (h *BusinessExtractHandler) alignExtractConfigWithCategory(
	ctx context.Context, cfg *types.KbExtractConfig, scope, certType string,
) *types.KbExtractConfig {
	if cfg == nil {
		return nil
	}
	// energy 走专用对齐：它一个分类下挂 21 个分组（163 个字段），
	// 其中只有「账单概况」是真正的提取字段，其余是子表列/行标题。
	// 通用对齐会把 163 行全塞进规则表，还会让多个同名 name/period/qty 抢配置。
	if strings.EqualFold(strings.TrimSpace(scope), EnergyScope) {
		return h.alignEnergyConfigWithSubs(ctx, cfg, certType)
	}
	var cat types.FleetCategory
	q := h.db.WithContext(ctx).
		Where("scope = ? AND name = ? AND deleted_at IS NULL", scope, certType)
	// 会话 tenant 口径与 ListFleetCategories 一致：业务四 scope 用全局行（tenant_id=0）
	if isBusinessCategoryScope(scope) {
		q = q.Where("tenant_id = 0")
	}
	if err := q.Order("sort_order ASC, created_at ASC").First(&cat).Error; err != nil {
		return cfg
	}
	if len(cat.Subs) == 0 {
		return cfg
	}

	// 旧配置索引：按 name 精确 + 按 name 归一（snake）双索引，
	// 让 camelCase / snake_case 两种存量写法都能命中同一行。
	byName := make(map[string]types.ExtractFieldConfig, len(cfg.Fields))
	byLabel := make(map[string]types.ExtractFieldConfig, len(cfg.Fields))
	for _, f := range cfg.Fields {
		n := strings.TrimSpace(f.Name)
		if n == "" {
			continue
		}
		byName[n] = f
		byName[service.SnakeKey(n)] = f
		if lb := strings.TrimSpace(f.Label); lb != "" {
			byLabel[lb] = f
		}
	}

	aligned := make([]types.ExtractFieldConfig, 0, len(cat.Subs))
	seen := make(map[string]bool, len(cat.Subs))
	for _, s := range cat.Subs {
		name := strings.TrimSpace(s.Name)
		if name == "" || isBusinessListSystemKey(name) || seen[name] {
			continue
		}
		seen[name] = true
		// 未启用的字段不进提取规则（与前端「字段定义」的启停开关同步）
		if !s.Enabled {
			continue
		}
		old, ok := byName[name]
		if !ok {
			old, ok = byName[service.SnakeKey(name)]
		}
		// 改名场景：subs.label 是用户新起的名字，旧配置行仍挂着旧 label，
		// 用 label 反查可以把 desc/rule/regex 迁移过来（否则看起来"配置丢了"）。
		if !ok {
			if lb := strings.TrimSpace(s.Label); lb != "" {
				old, ok = byLabel[lb]
			}
		}
		field := types.ExtractFieldConfig{
			Name:    name,
			Enabled: true,
		}
		if ok {
			field.Desc = old.Desc
			field.Rule = old.Rule
			field.Regex = old.Regex
			field.Required = old.Required
			field.SubFields = old.SubFields
		}
		// 类型以 subs 为权威：subs.data_type 才是「字段定义」里用户选的那个值
		field.Type = extractTypeOfSubDataType(s.DataType)
		// 界面显示名：分类 label（用户改名）优先
		if lb := strings.TrimSpace(s.Label); lb != "" {
			field.Label = lb
		}
		aligned = append(aligned, field)
	}
	// 分类里一个启用字段都没有时保持原样，避免把用户配置整体清空
	if len(aligned) == 0 {
		return cfg
	}
	out := *cfg
	out.Fields = aligned
	return &out
}

// extractTypeOfSubDataType 把分类 subs 的 data_type 归一为提取配置的 type 方言。
//
// `textarea` 与 `string` 在这里是**同一个语义**（都是 string 类型的提取结果，
// 送模型的 JSON Schema 也都是 "type": "string"）。但必须原样保留 `textarea`：
// 前端「提取规则」的类型下拉据此显示「多行文本」，与「字段定义」保持一致；
// 归一成 string 会让同一字段在两张表里显示不同类型，六同步断裂。
func extractTypeOfSubDataType(dataType string) string {
	switch strings.TrimSpace(dataType) {
	case "number", "amount":
		// 第 77 轮：amount 与 number 同为数值提取类型（列表侧另有金额格式）
		return "number"
	case "date":
		return "date"
	case "array":
		return "array"
	case "items":
		return "items"
	case "textarea":
		return "textarea"
	// 第 108 轮：枚举原样保留（与前端 fieldTypeOfSub 同口径）。
	// 归一成 string 会让提取规则面板显示「单行文本」，用户在字段定义里
	// 明明选了枚举，两处口径对不上。
	case "enum":
		return "enum"
	default:
		return "string"
	}
}

// SaveExtractConfig godoc
// @Summary      保存提取规则配置
// @Description  保存字段配置与高级 Prompt 模板；每次保存 version+1 并写版本快照（保留最近 20 版）。
// @Tags         知识管理
// @Accept       json
// @Produce      json
// @Param        id    path  string  true  "知识库ID"
// @Param        body  body  object  true  "{scope, cert_type, fields[], advanced_enabled, prompt_template, remark}"
// @Success      200  {object}  map[string]interface{}
// @Router       /knowledge-bases/{id}/extract-config [post]
func (h *BusinessExtractHandler) SaveExtractConfig(c *gin.Context) {
	ctx := c.Request.Context()
	kbID := secutils.SanitizeForLog(c.Param("id"))
	if kbID == "" {
		c.Error(errors.NewBadRequestError("knowledge base id cannot be empty"))
		return
	}
	_, _, effectiveTenantID, _, err := h.validateKnowledgeBaseAccessWithKBID(c, kbID)
	if err != nil {
		c.Error(err)
		return
	}
	var req struct {
		Scope           string                     `json:"scope"`
		CertType        string                     `json:"cert_type"`
		Fields          []types.ExtractFieldConfig `json:"fields"`
		AdvancedEnabled bool                       `json:"advanced_enabled"`
		PromptTemplate  string                     `json:"prompt_template"`
		Remark          string                     `json:"remark"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.Error(errors.NewBadRequestError("invalid request body"))
		return
	}
	scope := strings.TrimSpace(req.Scope)
	if scope == "" {
		scope = types.FleetCategoryScopeVehicle
	}
	if !validateExtractScope(scope) {
		c.Error(errors.NewBadRequestError(invalidExtractScopeMessage))
		return
	}
	certType := strings.TrimSpace(req.CertType)
	fields := normalizeExtractFields(req.Fields)
	// 写入侧规范化：高级模板必须带 {{fields_schema}} 插槽，否则字段规则无法注入。
	// 用户可能粘贴了不含插槽的模板，这里幂等补齐后再落库，避免"保存成功但规则不生效"。
	promptTemplate := strings.TrimSpace(req.PromptTemplate)
	if promptTemplate != "" {
		promptTemplate = service.EnsureFieldsSchemaSlot(promptTemplate)
	}
	effCtx := context.WithValue(ctx, types.TenantIDContextKey, effectiveTenantID)
	now := time.Now().UTC()

	// 字段名权威校验：若该证照类型已在证照配置中入库，提交的每个字段名必须存在于其启用的 subs 中，
	// 杜绝提取规则与证照配置双写漂移（证照配置是字段名的唯一权威源）。
	// 整体规则（cert_type 为空）不按单证照类型校验字段归属，字段名权威由 categories[scope][0].subs 承担
	// tenant 口径：与 ListFleetCategories 完全一致——business scope 用全局 tenant_id=0 配置，
	// 其余 scope 用当前租户。禁止无 tenant 过滤 First()，否则会误读到其他租户的同名空分类（subs 为空）
	// 导致提交的字段被全部剔除、规则被静默清空。
	var cat types.FleetCategory
	catQ := h.db.WithContext(effCtx).
		Where("scope = ? AND name = ? AND deleted_at IS NULL", scope, certType)
	if isBusinessCategoryScope(scope) {
		catQ = catQ.Where("tenant_id = 0")
	} else {
		catQ = catQ.Where("tenant_id = ?", effectiveTenantID)
	}
	catFound := certType != "" && catQ.Order("sort_order ASC, created_at ASC").First(&cat).Error == nil
	if catFound {
		valid := map[string]bool{}
		for _, s := range cat.Subs {
			n := strings.TrimSpace(s.Name)
			if n != "" && s.Enabled {
				valid[n] = true
			}
		}
		// 容错降级：未知/已禁用字段仅记警告并忽略，不再整体 400 中断保存，
		// 避免「字段定义」调整后提取规则面板残留旧字段导致保存失败。
		for _, f := range fields {
			if !valid[f.Name] {
				logger.Warnf(ctx, "ignoring extract rule for unknown/disabled field: %s (scope=%s cert_type=%s)", f.Name, scope, certType)
			}
		}
		kept := fields[:0]
		for _, f := range fields {
			if valid[f.Name] {
				kept = append(kept, f)
			}
		}
		fields = kept
	}

	var ec types.KbExtractConfig
	found := h.db.WithContext(effCtx).
		Where("knowledge_base_id = ? AND scope = ? AND cert_type = ? AND deleted_at IS NULL", kbID, scope, certType).
		First(&ec).Error == nil
	if found {
		ec.Version++
		ec.Fields = fields
		ec.AdvancedEnabled = req.AdvancedEnabled
		ec.PromptTemplate = promptTemplate
		ec.Enabled = true
		ec.UpdatedAt = now
		// 结构体 Save：GORM serializer:json 将 Fields 序列化为 JSON 数组写入 jsonb 列，
		// 与读取路径（serializer 反序列化）严格一致；禁止再使用 mustJSON 字符串 + map Updates，
		// 否则写入形态与读取形态不一致会导致回填防覆盖判定误判。
		if err := h.db.WithContext(effCtx).Save(&ec).Error; err != nil {
			logger.Errorf(ctx, "update extract config failed: %v", err)
			c.Error(errors.NewInternalServerError("保存提取规则失败"))
			return
		}
	} else {
		ec = types.KbExtractConfig{
			ID: uuid.NewString(), TenantID: int64(effectiveTenantID), KnowledgeBaseID: kbID,
			Scope: scope, CertType: certType, Fields: fields, AdvancedEnabled: req.AdvancedEnabled,
			PromptTemplate: promptTemplate, Version: 1, Enabled: true, CreatedAt: now, UpdatedAt: now,
		}
		if err := h.db.WithContext(effCtx).Create(&ec).Error; err != nil {
			logger.Errorf(ctx, "create extract config failed: %v", err)
			c.Error(errors.NewInternalServerError("保存提取规则失败"))
			return
		}
	}

	// 版本快照 + 清理超出保留上限的历史
	ver := types.KbExtractConfigVersion{
		ID: uuid.NewString(), ConfigID: ec.ID, Version: ec.Version,
		Fields: fields, AdvancedEnabled: req.AdvancedEnabled, PromptTemplate: promptTemplate,
		Remark: strings.TrimSpace(req.Remark), CreatedAt: now,
	}
	if err := h.db.WithContext(effCtx).Create(&ver).Error; err != nil {
		logger.Warnf(ctx, "create extract config version failed: %v", err)
	}
	var keepIDs []string
	if err := h.db.WithContext(effCtx).Model(&types.KbExtractConfigVersion{}).
		Where("config_id = ?", ec.ID).Order("version DESC").Limit(maxExtractConfigVersions).Pluck("id", &keepIDs).Error; err == nil {
		if len(keepIDs) > 0 {
			_ = h.db.WithContext(effCtx).Where("config_id = ? AND id NOT IN ?", ec.ID, keepIDs).Delete(&types.KbExtractConfigVersion{}).Error
		}
	}

	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"message": "提取规则已保存",
		"data":    gin.H{"id": ec.ID, "scope": scope, "cert_type": certType, "version": ec.Version},
	})
}

// TestExtractConfig godoc
// @Summary      测试提取规则（沙箱）
// @Description  使用传入的（可为未保存的）字段配置与 Prompt 模板，对文本或知识库文件执行一次提取，不落库，返回结构化结果与缺失字段。
// @Tags         知识管理
// @Accept       json
// @Produce      json
// @Param        id    path  string  true  "知识库ID"
// @Param        body  body  object  true  "{scope, cert_type, text|knowledge_id, fields[], advanced_enabled, prompt_template}"
// @Success      200  {object}  map[string]interface{}
// @Router       /knowledge-bases/{id}/extract-config/test [post]
func (h *BusinessExtractHandler) TestExtractConfig(c *gin.Context) {
	ctx := c.Request.Context()
	kbID := secutils.SanitizeForLog(c.Param("id"))
	if kbID == "" {
		c.Error(errors.NewBadRequestError("knowledge base id cannot be empty"))
		return
	}
	kb, _, effectiveTenantID, permission, err := h.validateKnowledgeBaseAccessWithKBID(c, kbID)
	if err != nil {
		c.Error(err)
		return
	}
	if permission != types.OrgRoleAdmin && permission != types.OrgRoleEditor {
		c.Error(errors.NewForbiddenError("No permission to test extract config"))
		return
	}
	var req struct {
		Scope           string                     `json:"scope"`
		CertType        string                     `json:"cert_type"`
		Text            string                     `json:"text"`
		KnowledgeID     string                     `json:"knowledge_id"`
		Fields          []types.ExtractFieldConfig `json:"fields"`
		AdvancedEnabled bool                       `json:"advanced_enabled"`
		PromptTemplate  string                     `json:"prompt_template"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.Error(errors.NewBadRequestError("invalid request body"))
		return
	}
	scope := strings.TrimSpace(req.Scope)
	if scope == "" {
		scope = types.FleetCategoryScopeVehicle
	}
	if !validateExtractScope(scope) {
		c.Error(errors.NewBadRequestError(invalidExtractScopeMessage))
		return
	}
	certType := strings.TrimSpace(req.CertType)
	if certType == "" {
		c.Error(errors.NewBadRequestError("cert_type is required"))
		return
	}
	effCtx := context.WithValue(ctx, types.TenantIDContextKey, effectiveTenantID)

	// 测试内容：直接文本优先，否则复用知识库已解析文件
	var content string
	// 发票沙箱需要原始 chunk（走与生产一致的分批/规则管线），其它 scope 只吃拼装文本。
	var testChunks []*types.Chunk
	var testKnowledgeID string
	// 被测文件持久化的权威分类（上传时选定）。沙箱的"用户分类绝对优先"必须与
	// 正式提取同源：上传所选的分类会强制锁定所有票的类型与细分分类。
	var testKnowledgeMeta types.JSON
	if strings.TrimSpace(req.Text) != "" {
		content = req.Text
	} else if kid := strings.TrimSpace(req.KnowledgeID); kid != "" {
		knowledge, gerr := h.kgService.GetKnowledgeByIDOnly(effCtx, kid)
		if gerr != nil {
			c.Error(errors.NewNotFoundError("knowledge not found"))
			return
		}
		if knowledge.KnowledgeBaseID != kbID {
			c.Error(errors.NewBadRequestError("knowledge does not belong to the given knowledge base"))
			return
		}
		if knowledge.ParseStatus != types.ParseStatusCompleted {
			c.Error(errors.NewBadRequestError("document has not been parsed yet, please wait for parsing to finish"))
			return
		}
		testKnowledgeID = kid
		chunks, cerr := h.chunkService.ListChunksByKnowledgeIDAndTypes(effCtx, kid, service.ExtractSourceChunkTypes())
		if cerr != nil {
			logger.Error(ctx, "Failed to list chunks for extract config test", cerr)
			c.Error(errors.NewInternalServerError("list chunks failed: " + cerr.Error()))
			return
		}
		testChunks = chunks
		testKnowledgeMeta = knowledge.CustomMetadata
		content = buildFleetExtractionContent(knowledge.FileName, knowledge.Description, chunks)
	} else {
		c.Error(errors.NewBadRequestError("text 或 knowledge_id 至少提供一个"))
		return
	}
	if strings.TrimSpace(content) == "" {
		c.Error(errors.NewBadRequestError("无可用文本（文件可能为纯扫描件，无 OCR 文本）"))
		return
	}

	modelID := strings.TrimSpace(kb.SummaryModelID)
	if modelID == "" {
		c.Error(errors.NewBadRequestError("no extraction model configured for the knowledge base"))
		return
	}
	chatModel, merr := h.modelService.GetChatModel(effCtx, modelID)
	if merr != nil {
		logger.Error(ctx, "Failed to load extraction model for test", merr)
		c.Error(errors.NewInternalServerError("get extraction model failed: " + merr.Error()))
		return
	}

	fields := normalizeExtractFields(req.Fields)
	ec := &types.KbExtractConfig{
		Scope: scope, CertType: certType, Fields: fields,
		AdvancedEnabled: req.AdvancedEnabled, PromptTemplate: normalizePromptTemplate(req.PromptTemplate),
	}

	// 结果统一容器：发票走结构体管线，其它 scope 走通用 map 管线，最后汇成同一种响应。
	var (
		resultFields map[string]any
		issues       []service.ExtractFieldIssue
		patches      []service.RegexFieldPatch
		docType      string
		invoiceCount int
	)

	if strings.EqualFold(scope, types.FleetCategoryScopeInvoice) && len(testChunks) > 0 {
		// P0-2（2026-10-19 审查）：沙箱与正式提取必须同管线。
		// 旧实现走 ExtractFleetDocumentFromContent（120000 bytes、无前置规则、无分类
		// 锁定），正式提取走「三套规则 → 分批 LLM → Normalize → 确定性覆盖」并限
		// 24000 runes，两边差异导致"沙箱通过、生产失败"。
		docHint := testKnowledgeID
		if len(docHint) > 8 {
			docHint = docHint[:8]
		}
		invRes, ierr := service.ExtractInvoiceForSandbox(effCtx, chatModel, testChunks, ec, docHint)
		if ierr != nil {
			logger.Error(ctx, "Extract config test invoice pipeline failed", ierr)
			c.Error(errors.NewInternalServerError("提取失败: " + ierr.Error()))
			return
		}
		// —— 与正式提取同源的后处理（runInvoiceCore 同序）——
		// 1) 自定义识别规则归类：票面类型为空时用全文兜底。缺失这一步会假报
		// "未提取到"——正式库里的类型就是这一步补的（实测：沙箱 invoice_type
		// 空、库中"其它票据"）。
		if recCfg, rerr := h.kgService.GetRecognitionConfig(effCtx, kbID); rerr == nil {
			src := service.BuildExtractSourceText(testChunks)
			for i := range invRes.Invoices {
				if t := service.ClassifyTypeFromRules(invRes.Invoices[i].InvoiceType, recCfg); t != "" {
					invRes.Invoices[i].InvoiceType = t
				} else if invRes.Invoices[i].InvoiceType == "" {
					if t := service.ClassifyTypeFromRules(src.Content, recCfg); t != "" {
						invRes.Invoices[i].InvoiceType = t
					}
				}
			}
		}
		// 2) 用户分类绝对优先 + 停用分类隔离：上传所选分类强制锁定所有票的
		//    类型与细分分类（铁律）；未选时按启用分类集合隔离。ruleCertType 的
		//    解析顺序与正式提取一致：请求 cert_type > 文件 invoice_category >
		//    历史 fleet_cert_type。
		ruleCertType := service.ResolveInvoiceCertType(certType, testKnowledgeMeta)
		meta := service.InvoiceCustomMetadata{Invoices: invRes.Invoices}
		h.applyInvoiceUserCategoryPrecedence(effCtx, &meta, ruleCertType)
		invRes.Invoices = meta.Invoices

		issues = invRes.ExtractIssues
		patches = invRes.RegexPatches
		invoiceCount = len(invRes.Invoices)
		if invoiceCount > 0 {
			// 沙箱语义是「按一份样票验证配置」：取首张票字段回显（键名落在配置
			// 空间，否则 missing 会把所有字段误报为未提取到）。
			// invoice_count 告知本文件实际识别出几张。
			resultFields = service.InvoiceSandboxFields(invRes.Invoices[0], fields)
			docType = invRes.Invoices[0].InvoiceType
		}
	} else {
		sysPrompt := service.BuildExtractSystemPrompt(ec)
		fieldNames := service.EnabledExtractFieldNames(fields)
		result, xerr := service.ExtractFleetDocumentFromContent(effCtx, chatModel, content, scope, certType, fieldNames, sysPrompt)
		if xerr != nil {
			logger.Error(ctx, "Extract config test model call failed", xerr)
			c.Error(errors.NewInternalServerError("提取失败: " + xerr.Error()))
			return
		}
		resultFields = result.Fields
		docType = result.DocType
		// 质量闭环（Phase D）：把与正式提取同一套确定性校验（日期归一化 + 必填 +
		// 配置级正则补洞）跑一遍，issues/patches 随响应返回供测试弹窗渲染。
		if len(result.Fields) > 0 {
			records := []service.GenericExtractRecord{service.NewGenericRecordFromMap(0, result.Fields)}
			issues, patches = service.ValidateGenericExtraction(records, content, ec)
		}
	}

	// 缺失字段：按配置字段顺序，空值/空数组/0 视为缺失。
	// 必须在补洞之后重算：被正则回填的字段不该再报"未提取到"。
	missing := make([]string, 0)
	for _, f := range fields {
		if !f.Enabled {
			continue
		}
		if isEmptyExtractValue(resultFields[f.Name]) {
			missing = append(missing, f.Name)
		}
	}

	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"data": gin.H{
			"doc_type":         docType,
			"fields":           resultFields,
			"missing":          missing,
			"extract_issues":   issues,
			"patched_by_regex": service.PatchedFieldNames(patches),
			"regex_patches":    patches,
			"invoice_count":    invoiceCount,
		},
	})
}

func isEmptyExtractValue(v any) bool {
	if v == nil {
		return true
	}
	switch t := v.(type) {
	case string:
		return strings.TrimSpace(t) == ""
	case []any:
		return len(t) == 0
	case []string:
		return len(t) == 0
	case float64:
		return t == 0
	case bool:
		return false
	default:
		return strings.TrimSpace(mustJSON(v)) == "" || mustJSON(v) == "null" || mustJSON(v) == "[]"
	}
}

// invoiceRuleDescFor 按「字段名 × 分类名」生成内置提取规则底稿的字段描述/规则文案。
// 字段名以分类 subs.name 为权威（可能是中文名，如「车牌号」），用包含匹配归一判断。
func invoiceRuleDescFor(fieldName, catName string) (string, string) {
	name := strings.TrimSpace(fieldName)
	// 1) 英文键名精准分支：水电/通行费/其它票据等分类的 subs 使用英文键名
	//    （invoiceNo/invoiceDate/...），中文包含匹配无法命中，此前全部落入
	//    default「自定义字段」兜底。这里按字段语义 + 分类差异化给精准 desc/rule。
	switch name {
	case "invoiceNo":
		return "发票号码", "提取票面“发票号码 / 发票号”栏，数字或数字字母组合，去除多余空白。"
	case "invoiceDate":
		return "开票日期", "提取票面“开票日期”栏，统一为 YYYY-MM-DD。"
	case "invoiceType":
		switch {
		case strings.Contains(catName, "通行费"):
			return "发票类型", "识别为“通行费发票”；票面含“通行费”或高速/桥梁收费抬头即可判定。"
		case strings.Contains(catName, "水电") || strings.Contains(catName, "电费"):
			return "发票类型", "识别为“水电发票（电费/水费）”；票面含“电费/水费”或供电/供水公司抬头即可判定。"
		case strings.Contains(catName, "其它票据"):
			return "票据类型", "按票面标题识别：专用发票、普通发票、通行费发票、电费发票等；无法识别时保持为空。"
		default:
			return "发票类型", "从 专用发票、普通发票 中识别；含通行费/电费/水费抬头的归入对应细分分类。"
		}
	case "amount":
		return "不含税金额", "从票面“金额 / 不含税金额”栏提取数字金额，保留两位小数，不要货币符号。"
	case "taxRate":
		return "税率", "提取票面税率（如 13%、9%、6%、3%、1%）；一张票含多行明细且税率不同时，提取所有不重复税率并以英文逗号拼接（如：13%,9%,6%）。"
	case "tax":
		return "税额", "从票面“税额”栏提取数字金额，保留两位小数，不要货币符号。"
	case "totalAmount":
		return "价税合计", "从票面“价税合计 / 合计”栏提取数字金额，保留两位小数，不要货币符号。"
	case "buyerName":
		if strings.Contains(catName, "水电") || strings.Contains(catName, "电费") {
			return "购买方（受票方）名称", "购买方通常为用电/用水的企业名称（户号对应单位），从票面“购买方”或“户名”栏识别提取。"
		}
		return "购买方（受票方）名称", "从票面“购买方 / 付款方 / 户名”栏识别提取。"
	case "buyerTaxNo":
		return "购买方纳税人识别号", "提取“购买方纳税人识别号 / 统一社会信用代码”栏，18 位数字或字母数字组合。"
	case "sellerName":
		if strings.Contains(catName, "水电") || strings.Contains(catName, "电费") {
			return "销售方（开票方）名称", "销售方通常为国家电网、南方电网或当地自来水/燃气公司，从票面“销售方”栏识别提取。"
		}
		return "销售方（开票方）名称", "从票面“销售方 / 收款方”栏识别提取。"
	case "sellerTaxNo":
		return "销售方纳税人识别号", "提取“销售方纳税人识别号”栏，18 位数字或字母数字组合。"
	case "issuer":
		return "开票人", "从票面开票人、收款人或经办人栏识别提取姓名；原文无则留空。"
	case "fileName":
		return "源文件名", "取上传文件的原始文件名，无需识别。"
	case "extractStatus":
		return "提取状态", "系统自动判断：提取成功 / 解析失败 / 提取失败；无需人工填写。"
	case "tags":
		return "发票标签", "根据货物/劳务名称或销方类型归纳业务标签（如 差旅、办公用品、加油）；多个标签以数组返回。"
	case "remark":
		switch {
		case strings.Contains(catName, "水电") || strings.Contains(catName, "电费"):
			return "用电/用水明细汇总", "请从票面的明细行中，尝试提取总用电量/用水量、单价及计费起止日期，并将这些信息格式化后汇总至备注字段中返回。"
		case strings.Contains(catName, "通行费"):
			return "备注", "保留票面备注原文；若备注中包含车牌号、通行日期等关键信息，同时按字段口径输出到对应独立字段。"
		default:
			return "备注", "保留票面备注原文。"
		}
	case "items":
		return "项目明细行", "提取票面货物/服务明细：名称、数量、单价、税率；多行明细逐行输出。"
	}
	// 2) 中文名包含匹配（用户自定义中文键名，如 车牌号/购买方名称/收款事由）
	switch {
	case strings.Contains(name, "车牌号") || strings.Contains(name, "车牌"):
		// 通行费发票关键动态字段：票面常无独立表头，车牌号藏在备注栏文字中
		return "通行车辆的号牌号码",
			"格式通常为省份简称加字母和数字（如：渝C87567）。如果票面上没有独立的‘车牌号’表头，请务必仔细阅读‘备注’栏文字，从中分离并提取出车牌号，直接输出车牌号本身，不要带有‘车牌号：’等前缀。"
	case strings.Contains(name, "通行") || strings.Contains(name, "入口") || strings.Contains(name, "出口"):
		return "通行区间（入口/出口收费站）", "从票面出入口信息或备注中提取，格式如：重庆江北收费站-重庆大学城收费站。"
	case strings.Contains(name, "购买方") || strings.Contains(name, "购方") || strings.Contains(name, "付款方") || strings.Contains(name, "买方") || strings.Contains(name, "客户"):
		if strings.Contains(catName, "水电") || strings.Contains(catName, "电费") {
			return "用电/用水的企业名称", "购买方通常为用电/用水的企业名称（户号对应单位），从票面‘购买方’或‘户名’栏识别提取。"
		}
		return "购买方（付款方）名称", "从票面‘购买方’/‘付款方’/‘户名’栏识别提取。"
	case strings.Contains(name, "销售方") || strings.Contains(name, "销方") || strings.Contains(name, "收款方") || strings.Contains(name, "卖方"):
		if strings.Contains(catName, "水电") || strings.Contains(catName, "电费") {
			return "供电/供水单位名称", "销售方通常为国家电网、南方电网或当地自来水/燃气公司，从票面‘销售方’栏识别提取。"
		}
		return "销售方（收款方）名称", "从票面‘销售方’/‘收款方’栏识别提取。"
	case strings.Contains(name, "税号"):
		return "纳税人识别号", "从票面税号栏提取完整纳税人识别号（18 位数字或字母数字组合）。"
	case strings.Contains(name, "发票号码") || strings.Contains(name, "发票号") || strings.Contains(name, "票据编号") || strings.Contains(name, "编号") || strings.Contains(name, "号码"):
		return "票据号码", "从票面‘发票号码/票据号码’栏识别提取，去除多余空白。"
	case strings.Contains(name, "日期"):
		return "开票/入账日期", "从票面日期栏识别提取，格式统一为 YYYY-MM-DD。"
	case strings.Contains(name, "税率"):
		return "税率", "提取票面税率（如 13%、9%、6%、3%、1%）；一张票含多行明细且税率不同时，提取所有不重复税率并以英文逗号拼接（如：13%,9%,6%）。"
	case strings.Contains(name, "金额") || strings.Contains(name, "小计"):
		return "不含税金额", "从票面‘金额/小计’栏提取数字金额，保留两位小数，不要货币符号。"
	case strings.Contains(name, "税额"):
		return "税额", "从票面‘税额’栏提取数字金额，保留两位小数，不要货币符号。"
	case strings.Contains(name, "价税合计") || strings.Contains(name, "合计"):
		return "价税合计金额", "从票面‘价税合计/合计’栏提取数字金额，保留两位小数，不要货币符号。"
	case strings.Contains(name, "开票人") || strings.Contains(name, "收款人") || strings.Contains(name, "经办"):
		return "开票/经办人", "从票面开票人、收款人或经办人栏识别提取姓名。"
	case strings.Contains(name, "备注"):
		if strings.Contains(catName, "水电") || strings.Contains(catName, "电费") {
			return "用电/用水明细汇总", "请从票面的明细行中，尝试提取总用电量/用水量、单价及计费起止日期，并将这些信息格式化后汇总至备注字段中返回。"
		}
		if strings.Contains(catName, "通行费") {
			return "备注", "保留票面备注原文；若备注中包含车牌号、通行日期等关键信息，同时按字段口径输出到对应独立字段。"
		}
		return "备注", "保留票面备注原文。"
	case strings.Contains(name, "明细") || strings.Contains(name, "items"):
		return "项目明细行", "提取票面货物/服务明细：名称、数量、单价、税率；多行明细逐行输出。"
	default:
		if strings.Contains(catName, "其它票据") {
			return "非标准票据业务信息", "此为非标准格式票据（如三联收据、手写票、非正规机打票等）。请尽最大能力识别并提取票面上的付款方（购买方）、收款方（销售方）、开票日期和合计金额。对于无法归入常规字段的有效业务信息（如事由、经办人等），请全部整合汇总提取至‘备注’字段。"
		}
		return "自定义字段", "从票面及备注信息中尽力识别并提取该字段对应内容。"
	}
}

// normalizePromptTemplate 写入前的模板规范化：去空白 + 幂等补 {{fields_schema}}。
// 空模板保持为空（= 未启用高级模式），不能凭空造出一个插槽。
func normalizePromptTemplate(tpl string) string {
	v := strings.TrimSpace(tpl)
	if v == "" {
		return ""
	}
	return service.EnsureFieldsSchemaSlot(v)
}

// defaultInvoicePromptTemplate 按分类生成默认高级 Prompt 模板。
// 模板使用 {{document_text}}、{{fields_schema}} 插槽，由提取引擎渲染；
// 仅在配置的 prompt_template 为空时回填（不覆盖用户已保存模板）。
func defaultInvoicePromptTemplate(catName string) string {
	name := strings.TrimSpace(catName)
	switch {
	case strings.Contains(name, "通行费"):
		return "你是一个通行费发票信息提取助手。请从以下文档中提取结构化信息：{{document_text}}。\n" +
			"通行费发票票面通常包含：发票号码、开票日期、车牌号、通行区间、金额、税率、税额、价税合计、购买方、销售方、开票人。\n" +
			"注意：车牌号常常没有独立表头，而是隐藏在“备注”栏文字中（格式如“车牌号：渝C87567”），必须仔细阅读备注栏，将车牌号、通行日期起止等信息分离提取到对应独立字段，不要整体堆入备注。\n" +
			"需要提取的字段定义见 {{fields_schema}}，严格按字段名输出 JSON；未找到的字段输出 null，不臆造内容。"
	case strings.Contains(name, "水电") || strings.Contains(name, "电费"):
		return "你是一个水电发票信息提取助手。请从以下文档中提取结构化信息：{{document_text}}。\n" +
			"水电发票的购买方通常为用电/用水的企业名称（户号对应单位），销售方通常为国家电网、南方电网或当地自来水/燃气公司。\n" +
			"请提取票面的发票号码、开票日期、金额、税率、税额、价税合计、购买方（含税号）、销售方（含税号）、开票人；\n" +
			"并从明细行中尝试提取总用电量/用水量、单价及计费起止日期，格式化汇总至备注字段。\n" +
			"需要提取的字段定义见 {{fields_schema}}，严格按字段名输出 JSON；未找到的字段输出 null，不臆造内容。"
	case strings.Contains(name, "其它票据"):
		return "你是一个票据信息提取助手。请从以下文档中提取结构化信息：{{document_text}}。\n" +
			"此为非标准格式票据（如三联收据、手写票、非正规机打票等）。请尽最大能力识别并提取票面上的付款方（购买方）、收款方（销售方）、开票日期和合计金额。\n" +
			"对于无法归入常规字段的有效业务信息（如事由、经办人等），请全部整合汇总提取至“备注”字段。\n" +
			"需要提取的字段定义见 {{fields_schema}}，严格按字段名输出 JSON；未找到的字段输出 null，不臆造内容。"
	default:
		return "你是一个发票信息提取助手。请从以下文档中提取结构化信息：{{document_text}}。\n" +
			"需要提取的字段定义见 {{fields_schema}}，严格按字段名输出 JSON，未找到的字段输出 null，不臆造内容。"
	}
}

// invoiceGenericRuleFor 返回该分类底稿 default 分支的泛用兜底 rule 文案，
// 用于识别「未精配」的 seed 泛用规则（可升级为按字段精准规则），不误伤用户手写文案。
//
// 文案本体在 service 层（InvoiceGenericRuleFor）——智能配置规则接口需要同一条文案
// 来判断"AI 产出的 rule 是否与泛用兜底一字不差"（防重启被 mergeInvoiceRuleFields 覆盖）。
// 两处硬编码必然漂移，故此处只做委托。
func invoiceGenericRuleFor(catName string) string {
	return service.InvoiceGenericRuleFor(catName)
}

// mergeInvoiceRuleFields 字段级增量合并（防覆盖铁律的字段级实现）：
//   - 底稿有、现状缺失的字段 → 追加（desc/rule 按底稿）；
//   - 已有字段 rule 为空，或 rule 等于底稿泛用兜底文案（seed 未精配）→ 升级 desc/rule；
//   - 已有字段 rule 非空且非泛用兜底（用户手工精配）→ 严格保留，不覆盖。
//
// 返回合并后的字段列表与是否有变化。
func mergeInvoiceRuleFields(cur, draft []types.ExtractFieldConfig, catName string) ([]types.ExtractFieldConfig, bool) {
	generic := invoiceGenericRuleFor(catName)
	changed := false
	byName := make(map[string]*types.ExtractFieldConfig, len(cur)+len(draft))
	order := make([]string, 0, len(cur)+len(draft))
	for i := range cur {
		n := strings.TrimSpace(cur[i].Name)
		if n == "" {
			continue
		}
		// 全字段精准分支升级：不依赖底稿是否包含该字段（如 subs.enabled=false 的
		// fileName 不在底稿里），只要 invoiceRuleDescFor 对当前字段名有精准分支
		// （desc != 「自定义字段」），且现状是未精配（desc=自定义字段 / rule 空 /
		// rule=泛用兜底），就按精准分支升级 desc/rule。
		rule := strings.TrimSpace(cur[i].Rule)
		desc := strings.TrimSpace(cur[i].Desc)
		if desc == "自定义字段" || rule == "" || (generic != "" && rule == generic) {
			if d, r := invoiceRuleDescFor(n, catName); d != "自定义字段" && (cur[i].Desc != d || cur[i].Rule != r) {
				cur[i].Desc = d
				cur[i].Rule = r
				changed = true
			}
		}
		if _, ok := byName[n]; !ok {
			order = append(order, n)
		}
		byName[n] = &cur[i]
	}
	for _, d := range draft {
		n := strings.TrimSpace(d.Name)
		if n == "" {
			continue
		}
		c, ok := byName[n]
		if !ok {
			cp := d
			byName[n] = &cp
			order = append(order, n)
			changed = true
			continue
		}
		rule := strings.TrimSpace(c.Rule)
		desc := strings.TrimSpace(c.Desc)
		// 未精配判定：rule 为空、rule 为底稿泛用兜底文案、或 desc 仍为 default 分支的
		// 「自定义字段」（说明该字段从未被精准配置过，旧 seed 残留），一律按底稿升级。
		if rule == "" || desc == "自定义字段" || (generic != "" && rule == generic) {
			if c.Desc != d.Desc || c.Rule != d.Rule {
				c.Desc = d.Desc
				c.Rule = d.Rule
				changed = true
			}
		}
		// 正则补洞：只在现状为空时回填底稿正则；
		// 用户手配/手改过的正则一律保留（防覆盖铁律同样适用于正则）。
		if strings.TrimSpace(c.Regex) == "" && strings.TrimSpace(d.Regex) != "" {
			c.Regex = d.Regex
			changed = true
		}
	}
	out := make([]types.ExtractFieldConfig, 0, len(order))
	for _, n := range order {
		out = append(out, *byName[n])
	}
	return out, changed
}

// invoiceRuleTypeFor 将 FleetCategorySub.DataType 映射为 ExtractFieldConfig.Type。
//
// textarea 必须保留（同 extractTypeOfSubDataType 的注释）：发票的备注/说明也是
// 多行文本字段，规则面板要显示「多行文本」，不能让它在发票模块里退回「字符串」。
func invoiceRuleTypeFor(dt string) string {
	switch strings.TrimSpace(dt) {
	case "number", "amount":
		return "number"
	case "array", "items":
		return "array"
	case "textarea":
		return "textarea"
	case "date":
		return "string"
	default:
		return "string"
	}
}

// defaultInvoiceRuleFields 按分类 subs（名称权威）生成内置提取规则底稿字段。
//
// 覆盖范围：**全部发票分类**（普通/专用/水电/通行费/其它票据/用户自建），
// 每条底稿含 desc + rule + regex 三段。
//
// 类型校验（补全前必做）：先经 matchInvoiceRuleTemplate 判定「分类名 + 核心字段」
// 是否与某类发票模板匹配——
//   - 匹配 → 套用该类型模板，并补上形状确定字段的正则；
//   - 不匹配/歧义 → 只给通用语义规则，**不给任何正则**，避免把 A 类型的正则
//     当成 B 类型的兜底（那会把票面上别的数字误填进来）。
func defaultInvoiceRuleFields(catName string, subs []types.FleetCategorySub) []types.ExtractFieldConfig {
	name := strings.TrimSpace(catName)
	if name == "" || len(subs) == 0 {
		return nil
	}
	tpl := matchInvoiceRuleTemplate(name, subs)
	out := make([]types.ExtractFieldConfig, 0, len(subs))
	for _, s := range subs {
		if strings.TrimSpace(s.Name) == "" || !s.Enabled {
			continue
		}
		desc, rule := invoiceRuleDescFor(s.Name, name)
		regex := ""
		if tpl != nil {
			regex = invoiceFieldRegexFor(s.Name, name)
		}
		out = append(out, types.ExtractFieldConfig{
			Name:    s.Name,
			Label:   s.Name,
			Desc:    desc,
			Type:    invoiceRuleTypeFor(s.DataType),
			Rule:    rule,
			Regex:   regex,
			Enabled: true,
		})
	}
	return out
}

// synthesizeInvoiceRuleConfig 按分类 subs 现场合成一份发票提取规则底稿（不落库）。
//
// 用途：新建的发票分类在服务未重启时也能立刻看到「按类型」的 desc/rule/regex；
// 用户点保存后才会写库（与启动回填共用同一套底稿函数，口径不会分叉）。
// 返回 nil 表示该分类不存在/已禁用/没有启用字段——调用方回空配置。
func (h *BusinessExtractHandler) synthesizeInvoiceRuleConfig(ctx context.Context, certType string) *types.KbExtractConfig {
	name := strings.TrimSpace(certType)
	if name == "" {
		return nil
	}
	var cat types.FleetCategory
	if err := h.db.WithContext(ctx).
		Where("tenant_id = 0 AND scope = ? AND name = ? AND deleted_at IS NULL", types.FleetCategoryScopeInvoice, name).
		First(&cat).Error; err != nil {
		return nil
	}
	fields := defaultInvoiceRuleFields(name, cat.Subs)
	if len(fields) == 0 {
		return nil
	}
	return &types.KbExtractConfig{
		Scope:           types.FleetCategoryScopeInvoice,
		CertType:        name,
		Fields:          fields,
		AdvancedEnabled: false,
		PromptTemplate:  defaultInvoicePromptTemplate(name),
		Version:         0, // 0 = 尚未落库（前端保存后才会变成 1）
		Enabled:         true,
	}
}

// SeedInvoiceExtractRuleBackfill 幂等回填发票分类提取规则底稿（启动时调用一次）。
// 判定规则（防覆盖铁律）：
//   - 该 知识库×分类 已存在 extract-config 且 fields 非空（用户已配置）→ 严格跳过，
//     绝不 Update 覆盖，保证「用户保存的规则 → 重启后仍在」（验收点）。
//   - 记录存在但 fields 为空（历史空配置）→ 仅对底稿覆盖的分类填充底稿。
//   - 记录不存在 → 仅对底稿覆盖的分类创建；其余分类不主动建空配置。
func (h *BusinessExtractHandler) SeedInvoiceExtractRuleBackfill(ctx context.Context) {
	var kbs []types.KnowledgeBase
	if err := h.db.WithContext(ctx).Select("id").Find(&kbs).Error; err != nil {
		logger.Warnf(ctx, "seed invoice extract rules: list knowledge bases failed: %v", err)
		return
	}
	var cats []types.FleetCategory
	if err := h.db.WithContext(ctx).
		Where("tenant_id = 0 AND scope = ? AND enabled = TRUE AND deleted_at IS NULL", types.FleetCategoryScopeInvoice).
		Find(&cats).Error; err != nil {
		logger.Warnf(ctx, "seed invoice extract rules: list categories failed: %v", err)
		return
	}
	now := time.Now().UTC()
	for _, kb := range kbs {
		for _, cat := range cats {
			name := strings.TrimSpace(cat.Name)
			if name == "" {
				continue
			}
			fields := defaultInvoiceRuleFields(name, cat.Subs)
			baseQ := "knowledge_base_id = ? AND scope = ? AND cert_type = ? AND deleted_at IS NULL"
			var exists int64
			if err := h.db.WithContext(ctx).Model(&types.KbExtractConfig{}).
				Where(baseQ, kb.ID, types.FleetCategoryScopeInvoice, name).Count(&exists).Error; err != nil {
				logger.Warnf(ctx, "seed invoice extract rules: count %s/%s failed: %v", kb.ID, name, err)
				continue
			}
			if exists > 0 {
				// 防覆盖铁律（字段级实现）：不覆盖用户已保存的非空规则；
				// 但对底稿覆盖分类做增量补齐——缺失字段追加、空规则/seed 泛用兜底
				// 规则升级为按字段精准规则、空高级模板回填默认模板。取最新一行合并
				// （与前端 getExtractConfig 读取口径一致）。
				if len(fields) == 0 {
					continue
				}
				var latest types.KbExtractConfig
				if lerr := h.db.WithContext(ctx).
					Where(baseQ, kb.ID, types.FleetCategoryScopeInvoice, name).
					Order("updated_at DESC").First(&latest).Error; lerr != nil {
					logger.Warnf(ctx, "seed invoice extract rules: load %s/%s failed: %v", kb.ID, name, lerr)
					continue
				}
				merged, changed := mergeInvoiceRuleFields(latest.Fields, fields, name)
				if strings.TrimSpace(latest.PromptTemplate) == "" {
					latest.PromptTemplate = defaultInvoicePromptTemplate(name)
					changed = true
				}
				if !changed {
					continue
				}
				latest.Fields = merged
				latest.Version++
				latest.Enabled = true
				latest.UpdatedAt = now
				if uerr := h.db.WithContext(ctx).Save(&latest).Error; uerr != nil {
					logger.Warnf(ctx, "seed invoice extract rules: backfill %s/%s failed: %v", kb.ID, name, uerr)
				}
				continue
			}
			if len(fields) == 0 {
				continue
			}
			ec := types.KbExtractConfig{
				ID: uuid.NewString(), TenantID: 0, KnowledgeBaseID: kb.ID,
				Scope: types.FleetCategoryScopeInvoice, CertType: name, Fields: fields,
				AdvancedEnabled: false, PromptTemplate: defaultInvoicePromptTemplate(name),
				Version: 1, Enabled: true, CreatedAt: now, UpdatedAt: now,
			}
			if cerr := h.db.WithContext(ctx).Create(&ec).Error; cerr != nil {
				logger.Warnf(ctx, "seed invoice extract rules: create %s/%s failed: %v", kb.ID, name, cerr)
			}
		}
	}
}

// isBusinessDocumentScope 判断是否为「一文件一档案」的文档业务 scope。
//
// energy 纳入的理由：能耗单（账期台账）本身就是一文件一档案，走中台 document
// 管线；纳入后它同样享受「首次打开设置 → 现场合成默认底稿并落库」，
// 不用先手填规则才能提取。
func isBusinessDocumentScope(scope string) bool {
	switch strings.TrimSpace(scope) {
	case "contract", "regulation", "award_punish", "notice", EnergyScope:
		return true
	}
	return false
}

// ensureBusinessExtractConfigDefaults 幂等落库默认提取规则底稿。
//
//   - 无配置：按字段目录创建（fields 全量 + prompt_template 默认高级模板）；
//   - 有配置：只补 desc/rule/regex/type/prompt_template 的空值，绝不覆盖用户改动；
//   - tenantID 传 0 时按知识库归属补查（解析链路在 worker 上下文里拿不到 gin 侧数据）。
func (h *BusinessExtractHandler) ensureBusinessExtractConfigDefaults(
	ctx context.Context, kbID string, tenantID uint64, scope, certType string,
) *types.KbExtractConfig {
	scope = strings.TrimSpace(scope)
	if scope == "notice" {
		scope = "award_punish"
	}
	certType = strings.TrimSpace(certType)
	fields := service.DefaultExtractFields(scope, certType)
	tpl := service.DefaultBusinessPromptTemplate(scope, certType)
	if len(fields) == 0 {
		return h.getExtractConfig(ctx, kbID, scope, certType)
	}
	now := time.Now().UTC()
	existing := h.getExtractConfig(ctx, kbID, scope, certType)
	if existing != nil {
		if service.BackfillExtractConfigDefaults(existing) {
			existing.UpdatedAt = now
			if err := h.db.WithContext(ctx).Save(existing).Error; err != nil {
				logger.Warnf(ctx, "backfill extract config defaults failed: %v", err)
			}
		}
		return existing
	}
	// 已存在「整体规则」时不再新建分类级配置，避免两套规则并存。
	//
	// energy 豁免：它一个 scope 下承载三类字段完全不同的账单
	// （市电 40+ / 光伏 19 / 台账 11），共用一条整体规则会让三类都拿到
	// 同一份字段集——市电的峰平谷/容需量字段在光伏单上永远提取不到。
	if certType != "" && !strings.EqualFold(scope, EnergyScope) {
		if all := h.getExtractConfig(ctx, kbID, scope, ""); all != nil {
			return all
		}
	}
	cfg := &types.KbExtractConfig{
		ID:              uuid.NewString(),
		TenantID:        int64(tenantID),
		KnowledgeBaseID: kbID,
		Scope:           scope,
		CertType:        certType,
		Fields:          fields,
		PromptTemplate:  tpl,
		Version:         1,
		Enabled:         true,
		CreatedAt:       now,
		UpdatedAt:       now,
	}
	if err := h.db.WithContext(ctx).Create(cfg).Error; err != nil {
		logger.Warnf(ctx, "create default extract config failed: %v", err)
		return nil
	}
	return cfg
}

// stripListSystemFieldsFromConfigs 从存量提取配置里移除列表系统列（fileName）字段。
//
// 旧 seed 把 fileName 写进了字段目录，`DefaultExtractFields` 又按目录生成了
// 提取规则，于是「文件名称」一路出现在提取规则表里——模型根本不该提取文件名
// （它来自上传元数据，让 LLM 提取只会得到臆造值）。用户在字段定义里也找不到它。
//
// 幂等：没有该字段的行返回 false，不产生写库；重复启动无副作用。
// 只删系统列字段，绝不动其它字段的 desc/rule/regex。
func (h *BusinessExtractHandler) stripListSystemFieldsFromConfigs(ctx context.Context) {
	if h == nil || h.db == nil {
		return
	}
	var rows []types.KbExtractConfig
	if err := h.db.WithContext(ctx).
		Where("scope IN ? AND deleted_at IS NULL", []string{"contract", "regulation", "award_punish", "notice"}).
		Find(&rows).Error; err != nil {
		logger.Warnf(ctx, "strip list system fields: list configs failed: %v", err)
		return
	}
	patched := 0
	for i := range rows {
		kept := make([]types.ExtractFieldConfig, 0, len(rows[i].Fields))
		changed := false
		for _, f := range rows[i].Fields {
			if isBusinessListSystemKey(f.Name) {
				changed = true
				continue
			}
			kept = append(kept, f)
		}
		if !changed {
			continue
		}
		rows[i].Fields = kept
		rows[i].UpdatedAt = time.Now().UTC()
		if err := h.db.WithContext(ctx).Save(&rows[i]).Error; err != nil {
			logger.Warnf(ctx, "strip list system fields: patch %s failed: %v", rows[i].ID, err)
			continue
		}
		patched++
	}
	if patched > 0 {
		logger.Infof(ctx, "strip list system fields: patched=%d config(s)", patched)
	}
}

// SeedBusinessExtractConfigBackfill 幂等回填合同/制度/通知公告的提取规则底稿（启动时调用一次）。
//
// 与 GET 接口的懒回填共用 BackfillExtractConfigDefaults，保证两条入口口径一致：
//   - 存量行：只补 desc/rule/regex/type/prompt_template 的空值，绝不覆盖用户改过的文案；
//     目录里有、配置里没有的字段不硬塞（用户可能主动关掉了某个字段，复活会打乱其配置）。
//   - 缺失配置的 知识库×scope：按字段目录创建一份整体规则底稿（cert_type 空），
//     这样用户第一次打开「设置 → 提取规则」看到的是完整规则而不是一片「未配置」。
//
// 幂等：已填满的行 BackfillExtractConfigDefaults 返回 false，不会产生写库；重复启动无副作用。
func (h *BusinessExtractHandler) SeedBusinessExtractConfigBackfill(ctx context.Context) {
	if h == nil || h.db == nil {
		return
	}
	// 四个 document scope 中 notice 与 award_punish 共用一份目录，但历史数据可能两种 scope
	// 都写过，这里一并纳入补齐范围（只补空值，不改 scope 列，避免动到既有路由语义）。
	legacyScopes := []string{"contract", "regulation", "award_punish", "notice"}
	var rows []types.KbExtractConfig
	if err := h.db.WithContext(ctx).
		Where("scope IN ? AND deleted_at IS NULL", legacyScopes).
		Find(&rows).Error; err != nil {
		logger.Warnf(ctx, "seed business extract configs: list configs failed: %v", err)
		return
	}
	patched := 0
	for i := range rows {
		if !service.BackfillExtractConfigDefaults(&rows[i]) {
			continue
		}
		rows[i].UpdatedAt = time.Now().UTC()
		if err := h.db.WithContext(ctx).Save(&rows[i]).Error; err != nil {
			logger.Warnf(ctx, "seed business extract configs: patch %s failed: %v", rows[i].ID, err)
			continue
		}
		patched++
	}
	// 已有任意配置（含分类级）的 知识库×scope 不再新建整体规则，避免两套规则并存。
	have := make(map[string]struct{}, len(rows))
	for _, r := range rows {
		have[r.KnowledgeBaseID+"|"+r.Scope] = struct{}{}
	}
	var kbs []types.KnowledgeBase
	if err := h.db.WithContext(ctx).Select("id", "tenant_id").Find(&kbs).Error; err != nil {
		logger.Warnf(ctx, "seed business extract configs: list knowledge bases failed: %v", err)
		return
	}
	created := 0
	now := time.Now().UTC()
	for _, kb := range kbs {
		for _, scope := range []string{"contract", "regulation", "award_punish"} {
			if _, ok := have[kb.ID+"|"+scope]; ok {
				continue
			}
			fields := service.DefaultExtractFields(scope, "")
			if len(fields) == 0 {
				continue
			}
			cfg := &types.KbExtractConfig{
				ID:              uuid.NewString(),
				TenantID:        int64(kb.TenantID),
				KnowledgeBaseID: kb.ID,
				Scope:           scope,
				CertType:        "",
				Fields:          fields,
				PromptTemplate:  service.DefaultBusinessPromptTemplate(scope),
				Version:         1,
				Enabled:         true,
				CreatedAt:       now,
				UpdatedAt:       now,
			}
			if err := h.db.WithContext(ctx).Create(cfg).Error; err != nil {
				logger.Warnf(ctx, "seed business extract configs: create %s/%s failed: %v", kb.ID, scope, err)
				continue
			}
			created++
		}
	}
	if patched > 0 || created > 0 {
		logger.Infof(ctx, "seed business extract configs: patched=%d created=%d", patched, created)
	}
}

// StripListSystemFieldsFromConfigs 启动幂等清理入口：移除存量提取配置里的列表系统列字段。
// 见 stripListSystemFieldsFromConfigs 的说明；导出仅为路由层调用。
func (h *BusinessExtractHandler) StripListSystemFieldsFromConfigs(ctx context.Context) {
	h.stripListSystemFieldsFromConfigs(ctx)
}

// resolveContractRuleCfg 合同提取规则解析：按 scope=contract 读取用户配置的提取规则。
// 规则为空时返回 nil，调用方回退默认提取逻辑。
func (h *BusinessExtractHandler) resolveContractRuleCfg(ctx context.Context, kbID, certType string) *types.KbExtractConfig {
	scope := "contract"
	// 优先按归档分类（上传弹窗选择的合同类型，如"服务合同"）精确匹配分类规则；
	// 未配置分类规则时回退合同整体规则（与发票 resolveInvoiceRuleCfg 回退链一致）。
	if ct := strings.TrimSpace(certType); ct != "" {
		if cfg := h.getExtractConfig(ctx, kbID, scope, ct); cfg != nil {
			return service.WithSnakeFieldKeys(cfg)
		}
	}
	if cfg := h.getExtractConfig(ctx, kbID, scope, ""); cfg != nil {
		return service.WithSnakeFieldKeys(cfg)
	}
	// 用户从未保存过规则：落一份默认底稿（含 desc/rule/regex/高级模板），
	// 保证提取用的字段口径与设置页看到的一致。
	return service.WithSnakeFieldKeys(h.ensureBusinessExtractConfigDefaults(ctx, kbID, 0, scope, certType))
}

// resolveRegulationRuleCfg 制度提取规则解析：按 scope=regulation 读取用户配置的提取规则。
// 规则为空时返回 nil，调用方回退默认提取逻辑。
func (h *BusinessExtractHandler) resolveRegulationRuleCfg(ctx context.Context, kbID, certType string) *types.KbExtractConfig {
	scope := "regulation"
	// 优先按归档分类（上传弹窗选择的制度类型，如"人事管理"）精确匹配分类规则；
	// 未配置分类规则时回退制度整体规则（与发票/合同 resolveRuleCfg 回退链一致）。
	if ct := strings.TrimSpace(certType); ct != "" {
		if cfg := h.getExtractConfig(ctx, kbID, scope, ct); cfg != nil {
			return service.WithSnakeFieldKeys(cfg)
		}
	}
	if cfg := h.getExtractConfig(ctx, kbID, scope, ""); cfg != nil {
		return service.WithSnakeFieldKeys(cfg)
	}
	// 用户从未保存过规则：落一份默认底稿（含 desc/rule/regex/高级模板），
	// 保证提取用的字段口径与设置页看到的一致。
	return service.WithSnakeFieldKeys(h.ensureBusinessExtractConfigDefaults(ctx, kbID, 0, scope, certType))
}

// resolveNoticeRuleCfg 通知公告提取规则解析：按 scope=award_punish 读取用户配置的提取规则。
// 规则为空时返回 nil，调用方回退默认提取逻辑。
func (h *BusinessExtractHandler) resolveNoticeRuleCfg(ctx context.Context, kbID, certType string) *types.KbExtractConfig {
	scope := "award_punish"
	// 优先按归档分类（上传弹窗选择的通知类型，如"通知""公告"）精确匹配分类规则；
	// 未配置分类规则时回退通知公告整体规则（与发票/合同/制度 resolveRuleCfg 回退链一致）。
	if ct := strings.TrimSpace(certType); ct != "" {
		if cfg := h.getExtractConfig(ctx, kbID, scope, ct); cfg != nil {
			return service.WithSnakeFieldKeys(cfg)
		}
	}
	if cfg := h.getExtractConfig(ctx, kbID, scope, ""); cfg != nil {
		return service.WithSnakeFieldKeys(cfg)
	}
	// 用户从未保存过规则：落一份默认底稿（含 desc/rule/regex/高级模板），
	// 保证提取用的字段口径与设置页看到的一致。
	return service.WithSnakeFieldKeys(h.ensureBusinessExtractConfigDefaults(ctx, kbID, 0, scope, certType))
}
