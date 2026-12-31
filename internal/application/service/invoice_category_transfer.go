// 发票批量转移归属分类（第 115 轮）。
//
// 为什么单独成文件（§0.3）：本文件承接「四键原子同步 + 字段一致性校验 +
// title 重算边界」三件纯逻辑，全部可单测；handler 侧只留薄薄一层参数解析，
// 上游文件 diff 压到最小。
//
// 三条不可动摇的契约：
//  1. **四键同源**：invoice_category / fleet_cert_type / invoices[].invoice_type /
//     invoices[].category 必须同时写成目标分类。少写任何一个，列表列、概览桶、
//     详情抽屉下拉、打印分类就会各说各话（第 23/27/113 轮反复踩过）。
//  2. **字段结构一致才允许迁移**：目标分类的字段集合（fleet_categories.subs 中
//     enabled != false 的字段）必须与来源分类的**数量相同、逐个 data_type 相同**。
//     否则迁移后「车牌号」这类来源专属字段在目标分类里没有定义，值会变成孤儿。
//  3. **title 只在整份文件全迁时重算**：多票文件只迁其中一部分时，文件级分类
//     保持原值、title 不动 —— 否则文件名会宣称一个它并不完全属于的分类。
package service

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"github.com/Tencent/WeKnora/internal/types"
)

// InvoiceFieldSchema 是一个分类的「字段结构指纹」，用于迁移前的兼容性校验。
//
// 只保留 name + data_type：label 是展示文案（用户可随时改，不影响取值），
// width 是列宽（纯视觉），两者都不影响「这个字段的值能不能落进目标分类」。
type InvoiceFieldSchema struct {
	Category string
	Fields   []InvoiceFieldShape
}

// InvoiceFieldShape 是单个字段的 name + 类型。
type InvoiceFieldShape struct {
	Name     string `json:"name"`
	DataType string `json:"data_type"`
}

// InvoiceSchemaMismatch 描述一次字段结构不一致的具体原因（用于 400 响应体）。
type InvoiceSchemaMismatch struct {
	// Reason 是可直接展示给用户的中文原因。
	Reason string `json:"reason"`
	// OnlyInSource / OnlyInTarget 是两侧各自独有的字段名（按 name 比较）。
	OnlyInSource []string `json:"only_in_source,omitempty"`
	OnlyInTarget []string `json:"only_in_target,omitempty"`
	// TypeDiffs 是「同名但类型不同」的字段明细。
	TypeDiffs []InvoiceFieldTypeDiff `json:"type_diffs,omitempty"`
}

// InvoiceFieldTypeDiff 同名字段的类型差异。
type InvoiceFieldTypeDiff struct {
	Name        string `json:"name"`
	SourceType  string `json:"source_type"`
	TargetType  string `json:"target_type"`
}

// BuildInvoiceFieldSchema 从分类行构造字段结构指纹。
//
// 口径与前端完全一致：`subs[].enabled !== false` 视为启用。Go 侧 Enabled 是
// bool，JSON 缺省即 false —— 但历史数据里存在「字段没写 enabled 却应当在用」
// 的行，因此这里额外把 builtin 字段与 is_default 字段视为启用，避免把
// 真实在用的字段误判成已停用而放宽校验。
func BuildInvoiceFieldSchema(cat types.FleetCategory) InvoiceFieldSchema {
	out := InvoiceFieldSchema{Category: strings.TrimSpace(cat.Name)}
	for _, s := range cat.Subs {
		name := strings.TrimSpace(s.Name)
		if name == "" {
			continue
		}
		if !invoiceSubEffectivelyEnabled(s) {
			continue
		}
		dt := strings.TrimSpace(s.DataType)
		if dt == "" {
			dt = "text" // 缺省类型与前端控件默认一致
		}
		out.Fields = append(out.Fields, InvoiceFieldShape{Name: name, DataType: dt})
	}
	return out
}

// invoiceSubEffectivelyEnabled 判定一个 sub 是否处于启用态。
//
// 与前端 `enabled !== false` 的差异说明：前端拿到的是原始 JSON，缺省键可判为
// undefined；Go 结构体反序列化后缺省就是 false，无法区分「显式 false」与
// 「键不存在」。历史数据里大量 subs 没有 enabled 键，若直接按 false 处理会把
// 所有老分类的字段全部滤掉，校验恒等通过 —— 这等于把这道闸门废掉。
// 因此这里取「显式 false 才算停用」的近似：builtin / is_default 一律算启用，
// 其余按 Enabled 字段。
func invoiceSubEffectivelyEnabled(s types.FleetCategorySub) bool {
	return s.Enabled || s.Builtin || s.IsDefault
}

// CompareInvoiceFieldSchemas 比较来源与目标分类的字段结构。
//
// 返回 nil 表示结构一致、允许迁移；返回非 nil 时其 Reason 可直接回给前端。
// 比较维度严格按需求：**数量相同 + 逐个 data_type 相同**（按 name 对齐）。
func CompareInvoiceFieldSchemas(src, dst InvoiceFieldSchema) *InvoiceSchemaMismatch {
	if len(src.Fields) == len(dst.Fields) {
		// 数量相同仍要逐个核对类型：字段数量一样但类型改了（text → number）
		// 同样会让迁移后的值渲染错控件、甚至写坏数据。
		srcMap := make(map[string]string, len(src.Fields))
		for _, f := range src.Fields {
			srcMap[f.Name] = f.DataType
		}
		dstMap := make(map[string]string, len(dst.Fields))
		for _, f := range dst.Fields {
			dstMap[f.Name] = f.DataType
		}
		var onlySrc, onlyDst []string
		var typeDiffs []InvoiceFieldTypeDiff
		for _, f := range src.Fields {
			dstType, ok := dstMap[f.Name]
			if !ok {
				onlySrc = append(onlySrc, f.Name)
				continue
			}
			if dstType != f.DataType {
				typeDiffs = append(typeDiffs, InvoiceFieldTypeDiff{
					Name: f.Name, SourceType: f.DataType, TargetType: dstType,
				})
			}
		}
		for _, f := range dst.Fields {
			if _, ok := srcMap[f.Name]; !ok {
				onlyDst = append(onlyDst, f.Name)
			}
		}
		if len(onlySrc) == 0 && len(onlyDst) == 0 && len(typeDiffs) == 0 {
			return nil
		}
		// 数量相同但字段名集合不同：仍然拦下，并给出具体差异。
		return &InvoiceSchemaMismatch{
			Reason: fmt.Sprintf("「%s」与「%s」字段数量相同但字段构成不同，迁移会造成字段值失联",
				src.Category, dst.Category),
			OnlyInSource: onlySrc,
			OnlyInTarget: onlyDst,
			TypeDiffs:    typeDiffs,
		}
	}
	return &InvoiceSchemaMismatch{
		Reason: fmt.Sprintf("「%s」有 %d 个字段，「%s」有 %d 个字段，数量不一致不允许迁移",
			src.Category, len(src.Fields), dst.Category, len(dst.Fields)),
	}
}

// InvoiceTransferTarget 描述一次批量转移的目标。
type InvoiceTransferTarget struct {
	// Category 是目标分类名（必须命中已启用的发票分类）。
	Category string
	// SellerKey 非空时表示「只迁移该销售方的票」；为空表示迁移所选全部票。
	SellerKey string
}

// InvoiceTransferPlan 是一次转移在**单个源文件**上的落地计划。
//
// 之所以按文件聚合：四键是文件级字段，一次 PUT 只能改一份文件的 metadata，
// 而「同销售方全迁」可能横跨多份文件，因此先规划、再逐文件提交。
type InvoiceTransferPlan struct {
	KnowledgeID string
	// MoveAll 为 true 表示该文件内**全部**票都要迁到目标分类。
	MoveAll bool
	// InvoiceIndexes 是本次要改写的票下标（MoveAll 时也填，便于断言数量）。
	InvoiceIndexes []int
	// Retitle 表示迁移后是否重算 title（仅 MoveAll 为 true 时成立）。
	Retitle bool
}

// PlanInvoiceTransfer 计算单份文件的迁移计划。
//
// 入参 meta 是该文件的完整发票元数据；target 是目标分类与可选销售方过滤。
// 返回值 ok=false 表示这份文件没有任何票命中目标（调用方跳过）。
//
// 判定细节：
//   - SellerKey 为空 → 全部票都迁；
//   - SellerKey 非空 → 只迁 seller_tax_no 或 seller_name 与之相等的票
//     （税号优先，缺失时退化为名称，与前端展示口径一致）。
func PlanInvoiceTransfer(knowledgeID string, meta InvoiceCustomMetadata, target InvoiceTransferTarget) (InvoiceTransferPlan, bool) {
	plan := InvoiceTransferPlan{KnowledgeID: knowledgeID}
	sellerKey := strings.TrimSpace(target.SellerKey)
	total := 0
	for i := range meta.Invoices {
		inv := meta.Invoices[i]
		// 空票（提取失败的占位）不参与迁移，否则会把「无内容」也标成目标分类。
		if invoiceExtractionItemBlank(inv) {
			continue
		}
		total++
		if sellerKey != "" && !invoiceSellerMatches(inv, sellerKey) {
			continue
		}
		plan.InvoiceIndexes = append(plan.InvoiceIndexes, i)
	}
	if len(plan.InvoiceIndexes) == 0 {
		return plan, false
	}
	plan.MoveAll = len(plan.InvoiceIndexes) == total
	// title 只在整份文件全迁时重算：部分迁移时文件级分类保持原值，
	// 文件名继续描述它原本完整所属的分类，不会出现「名字说 A、里面一半是 B」。
	plan.Retitle = plan.MoveAll
	return plan, true
}

// invoiceSellerMatches 判断一张票是否属于指定销售方。
func invoiceSellerMatches(inv InvoiceExtractionItem, sellerKey string) bool {
	if taxNo := strings.TrimSpace(inv.SellerTaxNo); taxNo != "" && taxNo == sellerKey {
		return true
	}
	if name := normalizeInvoiceNameText(inv.SellerName); name != "" && name == sellerKey {
		return true
	}
	return false
}

// ApplyInvoiceTransfer 把计划落地到 metadata 上（原地修改），返回新的 metadata。
//
// 契约：
//   - 被选中的票：invoice_type 与 category 都写成目标分类；
//   - 文件级 invoice_category / fleet_cert_type：**仅在 MoveAll 时**改写；
//   - 未选中的票保持原样（部分迁移时它们仍归原分类）。
func ApplyInvoiceTransfer(meta *InvoiceCustomMetadata, plan InvoiceTransferPlan, targetCategory string) {
	if meta == nil {
		return
	}
	cat := strings.TrimSpace(targetCategory)
	if cat == "" {
		return
	}
	for _, idx := range plan.InvoiceIndexes {
		if idx < 0 || idx >= len(meta.Invoices) {
			continue
		}
		meta.Invoices[idx].InvoiceType = cat
		meta.Invoices[idx].Category = cat
	}
	if plan.MoveAll {
		meta.InvoiceCategory = cat
		meta.FleetCertType = cat
	}
}

// InvoiceSellerCount 是按销售方聚合的计数结果。
type InvoiceSellerCount struct {
	// SellerKey 是聚合键（税号优先，缺失时用归一化名称）。
	SellerKey string `json:"seller_key"`
	// SellerName / SellerTaxNo 是展示用的原始值。
	SellerName  string `json:"seller_name"`
	SellerTaxNo string `json:"seller_tax_no"`
	// Count 是该销售方在本分类下的发票张数（按票计数，不是文件数）。
	Count int `json:"count"`
	// KnowledgeIDs 是涉及的文件 id（去重），前端据此判断「是否跨多份文件」。
	KnowledgeIDs []string `json:"knowledge_ids"`
}

// CountInvoicesBySeller 从一批文件的 metadata 中按销售方聚合计数。
//
// **口径与列表接口完全解耦**：这里不看日期筛选、不看关键词、不看分类筛选，
// 只统计「当前分类下」的全部票。原因：列表接口带筛选，用它算「同销售方共几张」
// 会随用户当前筛选条件漂移，导致「全迁 M 张」的数字与实际迁移数量不一致。
//
// 只统计归属分类等于 category 的票：调用方已按文件级分类取到候选文件，
// 但多票文件内可能混有别的分类的票（部分迁移后的产物），必须逐票核对。
func CountInvoicesBySeller(category string, metas map[string]InvoiceCustomMetadata) []InvoiceSellerCount {
	cat := strings.TrimSpace(category)
	order := make([]string, 0, 8)
	byKey := make(map[string]*InvoiceSellerCount, 8)
	for kbID, meta := range metas {
		for i := range meta.Invoices {
			inv := meta.Invoices[i]
			if invoiceExtractionItemBlank(inv) {
				continue
			}
			// 票的实际归属：票级 category/invoice_type 命中目标分类才算。
			if !invoiceItemBelongsTo(inv, cat) {
				continue
			}
			key := invoiceSellerKey(inv)
			if key == "" {
				continue // 无销售方信息：不参与「同销售方全迁」聚合
			}
			hit, ok := byKey[key]
			if !ok {
				hit = &InvoiceSellerCount{
					SellerKey:   key,
					SellerName:  strings.TrimSpace(inv.SellerName),
					SellerTaxNo: strings.TrimSpace(inv.SellerTaxNo),
				}
				byKey[key] = hit
				order = append(order, key)
			}
			hit.Count++
			if !containsString(hit.KnowledgeIDs, kbID) {
				hit.KnowledgeIDs = append(hit.KnowledgeIDs, kbID)
			}
		}
	}
	out := make([]InvoiceSellerCount, 0, len(order))
	for _, k := range order {
		out = append(out, *byKey[k])
	}
	return out
}

// invoiceItemBelongsTo 判断一张票是否归属指定分类（票级判定）。
func invoiceItemBelongsTo(inv InvoiceExtractionItem, category string) bool {
	if category == "" {
		return true
	}
	return strings.TrimSpace(inv.Category) == category || strings.TrimSpace(inv.InvoiceType) == category
}

// invoiceSellerKey 生成销售方聚合键：税号优先（唯一且稳定），名称兜底。
func invoiceSellerKey(inv InvoiceExtractionItem) string {
	if taxNo := strings.TrimSpace(inv.SellerTaxNo); taxNo != "" {
		return taxNo
	}
	return normalizeInvoiceNameText(inv.SellerName)
}

// InvoiceTransferRequest 是批量转移接口的请求体。
type InvoiceTransferRequest struct {
	// KnowledgeIDs 是参与迁移的源文件 id 列表（same_seller 模式下作为勾选起点，后端自动补全）。
	KnowledgeIDs []string `json:"knowledge_ids"`
	// TargetCategory 是目标分类名。
	TargetCategory string `json:"target_category"`
	// SellerKey 非空时表示「只迁该销售方的票」（同销售方全迁）。
	SellerKey string `json:"seller_key"`
	// TransferMode 为 "same_seller" 时按源分类+销售方扫全量；"single"（或空）仅迁勾选记录。
	TransferMode string `json:"transfer_mode"`
	// SourceCategory 是同销售方全迁的源分类（与弹窗统计口径一致）。
	SourceCategory string `json:"source_category"`
	// SellerName 是所选销售方的展示名（用于迁移成功提示）。
	SellerName string `json:"seller_name"`
}

// ResolveInvoiceTransferFileIDs 决定本次转移真正参与迁移的源文件 id（有序去重）。
//
// same_seller 模式：metas 必须是调用方按 source_category 扫出的**源分类全量文件**，
// 这里只保留命中 sellerKey 的文件，不再受勾选列表 / 列表分页 / 搜索词限制；
// 其它模式：严格只处理勾选的 knowledgeIDs（single 语义）。
func ResolveInvoiceTransferFileIDs(
	mode, sourceCategory, sellerKey string,
	selectedIDs []string,
	metas map[string]InvoiceCustomMetadata,
) []string {
	if mode != "same_seller" {
		out := make([]string, 0, len(selectedIDs))
		seen := make(map[string]bool, len(selectedIDs))
		for _, id := range selectedIDs {
			id = strings.TrimSpace(id)
			if id == "" || seen[id] {
				continue
			}
			seen[id] = true
			out = append(out, id)
		}
		return out
	}
	key := strings.TrimSpace(sellerKey)
	cat := strings.TrimSpace(sourceCategory)
	if key == "" || cat == "" {
		return nil
	}
	ids := make([]string, 0, len(metas))
	// 保持源分类内已有顺序（按 id 排序保证结果稳定可复现）。
	for kid, meta := range metas {
		if !invoiceItemBelongsTo(InvoiceExtractionItem{Category: meta.InvoiceCategory, InvoiceType: meta.FleetCertType}, cat) {
			continue
		}
		for i := range meta.Invoices {
			inv := meta.Invoices[i]
			if !invoiceExtractionItemBlank(inv) && invoiceItemBelongsTo(inv, cat) && invoiceSellerMatches(inv, key) {
				ids = append(ids, kid)
				break
			}
		}
	}
	sort.Strings(ids)
	return ids
}

// InvoiceItemBlank 是对 invoiceExtractionItemBlank 的导出包装。
//
// 为什么导出：handler 侧（批量转移的落库前校验、title 重算的「全部票同分类」
// 判定）需要与列表平铺完全相同的「空票」口径。若两边各写一份判定，只要
// 字段清单有任何一处不一致，就会出现「列表认为这是空票、转移认为不是」
// 的分裂 —— 这正是前几轮反复踩过的坑。
func InvoiceItemBlank(inv InvoiceExtractionItem) bool {
	return invoiceExtractionItemBlank(inv)
}

// ParseInvoiceCustomMetadata 把原始 JSON 解析成强类型 metadata。
// 供 handler 与单测共用，保证两侧解析口径一致。
func ParseInvoiceCustomMetadata(raw types.JSON) (InvoiceCustomMetadata, error) {
	var meta InvoiceCustomMetadata
	if len(raw) == 0 {
		return meta, fmt.Errorf("metadata 为空")
	}
	if err := json.Unmarshal(raw, &meta); err != nil {
		return meta, fmt.Errorf("metadata 解析失败: %w", err)
	}
	return meta, nil
}
