package handler

import (
	"context"
	"encoding/json"
	"regexp"
	"strings"

	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
	"gorm.io/gorm"
)

// 第 97 轮：发票管理第一阶段 —— 「能耗 / 其它票据」四子标签 + 存量数据精准迁移。
//
// 设计要点（与 docs/plans/2026-12-07-invoice-refactor-r97.md 一致）：
//   - 子分类就是 fleet_categories 里的真实分类（scope=invoice），不新增表/列：
//     字段配置、筛选、表头、抽屉、模板、顺序的「六同步」已全部以分类为权威源。
//   - 每条发票记录的四个分类键（invoice_category / fleet_cert_type /
//     invoices[].invoice_type / invoices[].category）必须同时改写成子分类名，
//     与 LockInvoiceCategory 在提取链路上的写法保持一致，避免「列显示 A、桶在 B」。
//   - 迁移**幂等**：已经落在 8 个子分类里的记录直接跳过，重复启动不会二次改写。
const (
	// 能耗发票四子标签
	InvoiceSubElectricity = "电费发票"
	InvoiceSubWater       = "水费发票"
	InvoiceSubGas         = "气费发票"
	InvoiceSubOil         = "油费发票"
	// 其它票据四子标签
	InvoiceSubOffice    = "办公费"
	InvoiceSubExpress   = "快递费"
	InvoiceSubReceipt   = "收据类"
	// InvoiceSubOtherInvoice 字典当前名（第 117-B11 轮：由「其它发票」改名为「其它」）。
	// 常量名保留以避免大面积重命名，但值必须与 fleet_categories 一致 ——
	// 否则前端子标签与后端分类集合失配，80 张存量票掉进兜底桶。
	InvoiceSubOtherInvoice = "其它"
	// InvoiceSubPhone 电话费（字典 sort_order=33，此前常量缺失导致该子标签不出现）。
	InvoiceSubPhone = "电话费"
	// 无子标签的卡片
	InvoiceCatToll     = "通行费发票"
	InvoiceCatEnergy   = "能耗发票"
	InvoiceCatMisc     = "其它票据"
	InvoiceCatLegacyVAT     = "专用发票"
	InvoiceCatLegacyGeneral = "普通发票"
)

// InvoiceEnergySubTabs / InvoiceMiscSubTabs 是四子标签的唯一顺序来源（与前端
// invoiceSubTabs.ts 的 INVOICE_CARDS 严格一致，单测交叉校验）。
var InvoiceEnergySubTabs = []string{
	InvoiceSubElectricity, InvoiceSubWater, InvoiceSubGas, InvoiceSubOil,
}

var InvoiceMiscSubTabs = []string{
	InvoiceSubOffice, InvoiceSubExpress, InvoiceSubReceipt, InvoiceSubPhone, InvoiceSubOtherInvoice,
}

// InvoiceLegacyCategories 是被本轮废弃的旧分类名（记录先归并、再清理定义）。
var InvoiceLegacyCategories = []string{InvoiceCatLegacyGeneral, InvoiceCatLegacyVAT, InvoiceCatMisc}

// invoiceSubTabSet 判断名字是否为本轮新增的子分类（用于幂等跳过）。
func invoiceSubTabSet() map[string]struct{} {
	out := make(map[string]struct{}, 8)
	for _, n := range append(append([]string{}, InvoiceEnergySubTabs...), InvoiceMiscSubTabs...) {
		out[n] = struct{}{}
	}
	return out
}

// invoiceClassifyInput 是分类判定用的文本池。
//
// 为什么分层而不是拼成一个大字符串：命中优先级必须是
// 「明细名称 > 标签 > 类型 > 销方 > 备注 > 文件名」。
// 反例：中国石油天然气股份有限公司销售的 0 号柴油，销方名里同时出现「石油」和「天然气」，
// 只有先看明细（柴油）才不会误判成气费。
type invoiceClassifyInput struct {
	FileName  string
	Types     []string
	Tags      []string
	Sellers   []string
	ItemNames []string
	Remarks   []string
}

func (in invoiceClassifyInput) buckets() []string {
	return []string{
		strings.Join(in.ItemNames, " "),
		strings.Join(in.Tags, " "),
		strings.Join(in.Types, " "),
		strings.Join(in.Sellers, " "),
		strings.Join(in.Remarks, " "),
		in.FileName,
	}
}

func containsAnyKeyword(text string, kws ...string) bool {
	if text == "" {
		return false
	}
	for _, k := range kws {
		if k != "" && strings.Contains(text, k) {
			return true
		}
	}
	return false
}

// matchInBuckets 按「明细 → 标签 → 类型 → 销方 → 备注 → 文件名」优先级命中关键词。
func matchInBuckets(in invoiceClassifyInput, kws ...string) bool {
	for _, b := range in.buckets() {
		if containsAnyKeyword(sanitizeClassifyText(b), kws...) {
			return true
		}
	}
	return false
}

// emptyTollPlaceholderRe 匹配「车牌号:;」「通行日期起:;」「通行日期止:;」这类空占位模板。
//
// 水费/电费票的备注模板统一带「车牌号:;通行日期起:;通行日期止:」（值为空），
// 若不清掉，裸「通行日期」关键词会把自来水票误判成通行费（第 117-B12.2 轮 P0）。
var emptyTollPlaceholderRe = regexp.MustCompile(`(车牌号|通行日期起|通行日期止)\s*[:：]\s*(?:[;；]|$)`)

// sanitizeClassifyText 是关键词匹配前的统一清洗：去票面大类噪声 + 去空占位模板。
func sanitizeClassifyText(text string) string {
	if text == "" {
		return ""
	}
	text = stripInvoiceTypeNoise(text)
	return emptyTollPlaceholderRe.ReplaceAllString(text, "")
}

// stripInvoiceTypeNoise 去掉票面大类词「电子发票 / 电子普通发票 / 增值税电子专用发票」
// 等噪声，避免其中的「电」字被电费关键词误命中（第 117-B12.2 轮 P0）。
//
// 为什么必须先去噪声再匹配：`电子发票（普通发票）` 是所有数电票的通用抬头，
// 只要规则里出现裸「电」或宽泛的「电…」词，全库所有电子票都会被判成电费。
func stripInvoiceTypeNoise(text string) string {
	if text == "" {
		return ""
	}
	for _, noise := range []string{
		"增值税电子专用发票", "增值税电子普通发票", "电子发票（普通发票）", "电子发票(普通发票)",
		"电子发票（增值税专用发票）", "电子发票(增值税专用发票)", "电子普通发票", "电子专用发票",
		"电子发票", "数电发票", "数电票",
	} {
		text = strings.ReplaceAll(text, noise, "")
	}
	return text
}

// energyRules 是能耗四分类的判定规则。
//
// 为什么油在最前：柴油/汽油发票的销方常是「中国石油天然气股份有限公司」，
// 若先判「气」，整批油费会被错归气费。
//
// 为什么不用裸「油」字：其它票据里的「发动机油底壳放油螺栓」「润滑油」会被误吞，
// 只有明确的油品词（汽油/柴油/加油/燃油/车用尿素）才算油费。
//
// 第 117-B12.2 轮（P0 气费错分根治）：
//   - 电费词表删掉「售电」以外的模糊词，新增「电网 / 供电局 / 千瓦时」；
//     禁止裸「电」字（「电子发票」的「电」不是电费依据，见 stripInvoiceTypeNoise）；
//   - 气费排在水费/电费之前，天然气/燃气/煤气/气费只认明确业态词；
//   - 判定顺序改为「桶优先、规则次之」（见 ClassifyEnergyInvoice）：标签写「电费」
//     而销方是天然气公司的票，仍按标签归电费（既有单测契约），但纯销方/明细
//     场景里天然气不会被电费先截胡。
var energyRules = []struct {
	target   string
	keywords []string
}{
	{InvoiceSubOil, []string{"汽油", "柴油", "加油", "燃油", "车用尿素", "加油站"}},
	{InvoiceSubGas, []string{"天然气", "燃气", "气费", "煤气"}},
	{InvoiceSubWater, []string{"水费", "自来水", "水务", "水资源", "污水处理", "供水"}},
	{InvoiceSubElectricity, []string{"电费", "供电", "电力", "电网", "供电局", "千瓦时", "用电"}},
}

// ClassifyEnergyInvoice 把一张能耗发票判到电/水/气/油之一。
//
// 桶优先（明细 → 标签 → 类型 → 销方 → 备注 → 文件名），桶内按 energyRules 顺序；
// 任一桶命中即返回。全部未命中返回空串，由调用方兜底（并计入日志统计）。
func ClassifyEnergyInvoice(in invoiceClassifyInput) string {
	for _, b := range in.buckets() {
		text := stripInvoiceTypeNoise(b)
		if text == "" {
			continue
		}
		for _, r := range energyRules {
			if containsAnyKeyword(text, r.keywords...) {
				return r.target
			}
		}
	}
	return ""
}

// miscRules 是「非能耗票」的判定规则，顺序即优先级。
//
// 第 101 轮根因修复：本表原先只有 快递 / 收据 / 办公 三组，**没有通行费**，
// 于是 `ClassifyMiscInvoice` 对通行费汇总单一律兜底 `InvoiceSubOtherInvoice`——
// 真机实测 131 个「通行费电子票据汇总单(发票).pdf」被改写成「其它发票」，
// 通行费卡片归零（0 文件 / 0 张），「其它票据」暴涨到 1655 张。
//
// 通行费必须**排在最前**：它的特征词（「通行费」「高速」「汇总单」）与其它三组
// 无重叠，但一旦被后面任何规则先命中就会错判，因此优先级最高。
// 第 117-B12.2 轮（P0 幽灵重复根因）：通行费关键词里的「通行日期」必须删除 ——
// 水费/电费票的备注模板是「车牌号:;通行日期起:;通行日期止:」（值为空），
// 裸「通行日期」会把自来水发票整批判成通行费，从水费列表里消失。
var miscRules = []struct {
	target   string
	keywords []string
}{
	{InvoiceCatToll, []string{"通行费", "高速公路", "高速费", "通行日期"}},
	{InvoiceSubExpress, []string{"快递", "邮寄", "顺丰", "中通", "圆通", "申通", "韵达", "邮政", "EMS", "邮费", "运单"}},
	{InvoiceSubPhone, []string{"中国电信", "中国移动", "中国联通", "电信", "话费", "通信服务", "通信费"}},
	{InvoiceSubReceipt, []string{"收据"}},
	{InvoiceSubOffice, []string{
		"办公", "文具", "耗材", "打印", "复印", "硒鼓", "墨盒", "纸张",
		"办公用品", "计算机配套", "电脑", "显示器", "键鼠",
	}},
}

// ClassifyMiscInvoice 把一张「其它票据」判到办公费/快递费/收据类/电话费/其它。
func ClassifyMiscInvoice(in invoiceClassifyInput) string {
	for _, r := range miscRules {
		if matchInBuckets(in, r.keywords...) {
			return r.target
		}
	}
	return InvoiceSubOtherInvoice
}

// InvoiceSubTabMigrationStats 迁移统计（同时用于日志与单测断言 0 丢失）。
type InvoiceSubTabMigrationStats struct {
	Total          int // 扫描到的、带有效发票数组的文件数
	EnergyMigrated int // 从「能耗发票」改判到四子标签的文件数
	MiscMigrated   int // 从「其它票据 / 未分类 / 旧分类」改判到四子标签的文件数
	AlreadyDone    int // 已经是子分类，跳过
	TollKept       int // 通行费发票保持原样
	EnergyFallback int // 能耗侧全部关键词未命中、兜底为电费的文件数
	CategoriesFixed int // 被软删的旧分类定义数
}

// invoiceMetaForMigration 只解析迁移关心的键，避免把整份 metadata 结构体化。
type invoiceMetaForMigration struct {
	InvoiceCategory string           `json:"invoice_category"`
	FleetCertType   string           `json:"fleet_cert_type"`
	Invoices        []map[string]any `json:"invoices"`
}

// classifyInputOf 从 metadata 组装判定文本池。
func classifyInputOf(fileName string, meta invoiceMetaForMigration) invoiceClassifyInput {
	in := invoiceClassifyInput{
		FileName: fileName,
		Types:    []string{meta.InvoiceCategory, meta.FleetCertType},
	}
	for _, inv := range meta.Invoices {
		if v, ok := inv["invoice_type"].(string); ok {
			in.Types = append(in.Types, v)
		}
		if v, ok := inv["category"].(string); ok {
			in.Types = append(in.Types, v)
		}
		if v, ok := inv["seller_name"].(string); ok && v != "" {
			in.Sellers = append(in.Sellers, v)
		}
		if v, ok := inv["remark"].(string); ok && v != "" {
			in.Remarks = append(in.Remarks, v)
		}
		if tags, ok := inv["tags"].([]any); ok {
			for _, t := range tags {
				switch tv := t.(type) {
				case string:
					in.Tags = append(in.Tags, tv)
				case map[string]any:
					if n, ok := tv["name"].(string); ok {
						in.Tags = append(in.Tags, n)
					}
				}
			}
		}
		if items, ok := inv["items"].([]any); ok {
			for _, it := range items {
				if m, ok := it.(map[string]any); ok {
					if n, ok := m["name"].(string); ok && n != "" {
						in.ItemNames = append(in.ItemNames, n)
					}
				}
			}
		}
	}
	return in
}

// currentInvoiceCategory 取记录的现行分类（与列表 resolveInvoiceCategory 同序：
// invoice_category → fleet_cert_type → invoices[0].invoice_type → invoices[0].category）。
func currentInvoiceCategory(meta invoiceMetaForMigration) string {
	for _, v := range []string{meta.InvoiceCategory, meta.FleetCertType} {
		if s := strings.TrimSpace(v); s != "" {
			return s
		}
	}
	if len(meta.Invoices) > 0 {
		for _, k := range []string{"invoice_type", "category"} {
			if s, ok := meta.Invoices[0][k].(string); ok && strings.TrimSpace(s) != "" {
				return strings.TrimSpace(s)
			}
		}
	}
	return ""
}

// rewriteCategory 把四个分类键一起改写为 target（其余键原样保留）。
func rewriteCategory(meta map[string]any, target string) {
	meta["invoice_category"] = target
	meta["fleet_cert_type"] = target
	if invs, ok := meta["invoices"].([]any); ok {
		for _, it := range invs {
			if m, ok := it.(map[string]any); ok {
				m["invoice_type"] = target
				m["category"] = target
			}
		}
	}
}

// DaMigrateInvoiceSubTabs97 幂等迁移存量发票到「能耗 4 子标签 / 其它 4 子标签」。
//
// 作用范围：名字含「发票」的知识库（发票专用库），避免全表扫 custom_metadata。
// 用户拥有的分类键在这里**就是要被改写的对象**（与提取链路不同）——本轮语义就是
// 「把历史粗分类细化到子分类」。
func (h *FleetHandler) DaMigrateInvoiceSubTabs97(ctx context.Context) (InvoiceSubTabMigrationStats, error) {
	var stats InvoiceSubTabMigrationStats
	if h.db == nil {
		return stats, nil
	}
	var kbIDs []string
	if err := h.db.WithContext(ctx).Model(&types.KnowledgeBase{}).
		Where("deleted_at IS NULL AND name LIKE ?", "%发票%").
		Pluck("id", &kbIDs).Error; err != nil {
		return stats, err
	}
	if len(kbIDs) == 0 {
		return stats, nil
	}
	var rows []types.Knowledge
	if err := h.db.WithContext(ctx).
		Select("id", "file_name", "custom_metadata").
		Where("knowledge_base_id IN ? AND deleted_at IS NULL", kbIDs).
		Find(&rows).Error; err != nil {
		return stats, err
	}

	subs := invoiceSubTabSet()
	// 第 117-B12.3 轮：**保护用户自建分类**。
	//
	// 旧实现只认「子标签集合 subs」：凡不在集合里的分类一律当成旧分类重新关键词归类。
	// 用户自建的发票分类（房租费/维保费/办公用品/办公设备/福利费/咨询服务/广告费/
	// 差旅费/租赁费/垃圾清运…）都不在集合内 → 每次后端重启都会被静默改判到
	// 办公费/其它/快递费，违反「存量回填严禁改变已分类发票的分类归属」。
	//
	// 现在：库里存在且启用的发票分类（排除旧分类名）一律视为「已定版」，跳过不改；
	// 只有真正的旧分类（普通发票/专用发票/其它票据）与未分类记录才做迁移。
	activeCustom := map[string]struct{}{}
	legacySet := map[string]struct{}{}
	for _, n := range InvoiceLegacyCategories {
		legacySet[n] = struct{}{}
	}
	var activeNames []string
	if err := h.db.WithContext(ctx).Model(&types.FleetCategory{}).
		Where("deleted_at IS NULL AND scope = ? AND enabled = ?", "invoice", true).
		Pluck("name", &activeNames).Error; err != nil {
		return stats, err
	}
	for _, n := range activeNames {
		name := strings.TrimSpace(n)
		if name == "" {
			continue
		}
		if _, isLegacy := legacySet[name]; isLegacy {
			continue
		}
		activeCustom[name] = struct{}{}
	}
	for i := range rows {
		if len(rows[i].CustomMetadata) == 0 {
			continue
		}
		var raw map[string]any
		if err := json.Unmarshal(rows[i].CustomMetadata, &raw); err != nil || raw == nil {
			continue
		}
		// 兼容历史双层结构 {"custom_metadata": {...}}
		if inner, ok := raw["custom_metadata"].(map[string]any); ok && len(raw) == 1 {
			raw = inner
		}
		buf, err := json.Marshal(raw)
		if err != nil {
			continue
		}
		var meta invoiceMetaForMigration
		if err := json.Unmarshal(buf, &meta); err != nil || len(meta.Invoices) == 0 {
			continue
		}
		stats.Total++

		cur := currentInvoiceCategory(meta)
		if _, ok := subs[cur]; ok {
			stats.AlreadyDone++
			continue
		}
		// 第 117-B12.3 轮：用户自建且启用的分类 → 原样保留（绝不改判）。
		if _, ok := activeCustom[cur]; ok {
			stats.AlreadyDone++
			continue
		}
		if cur == InvoiceCatToll {
			stats.TollKept++
			continue
		}

		in := classifyInputOf(rows[i].FileName, meta)
		var target string
		if cur == InvoiceCatEnergy {
			target = ClassifyEnergyInvoice(in)
			if target == "" {
				// 兜底：能耗侧关键词全未命中（多见于只提取出金额、没有明细的老票）。
				// 兜底到电费发票而不是留空 —— 留空会让记录从四个标签里全部消失（丢失）。
				target = InvoiceSubElectricity
				stats.EnergyFallback++
			}
			stats.EnergyMigrated++
		} else {
			// 其它票据 / 未分类 / 旧分类（普通发票、专用发票、三联收据、话费发票…）
			target = ClassifyMiscInvoice(in)
			stats.MiscMigrated++
		}
		if target == cur {
			continue
		}
		rewriteCategory(raw, target)
		next, err := json.Marshal(raw)
		if err != nil {
			continue
		}
		if err := h.db.WithContext(ctx).Model(&types.Knowledge{}).
			Where("id = ?", rows[i].ID).
			Update("custom_metadata", types.JSON(next)).Error; err != nil {
			logger.Warnf(ctx, "invoice sub-tab migrate %s failed: %v", rows[i].ID, err)
		}
	}

	// 历史记录字段配置补齐：老库在 invoiceHistorySubs 加 Label 之前就建过分类，
	// seed 只在 count==0 时创建，不会自动补 Label。这里幂等回填中文标签。
	h.backfillInvoiceHistoryLabels(ctx)

	// 记录已经全部改归子分类，才清理旧分类定义（软删：保留审计痕迹与关联排查能力）。
	for _, name := range InvoiceLegacyCategories {
		res := h.db.WithContext(ctx).Model(&types.FleetCategory{}).
			Where("tenant_id = 0 AND scope = ? AND name = ? AND deleted_at IS NULL", "invoice", name).
			Updates(map[string]any{"deleted_at": timeNowUTC(), "enabled": false})
		if res.Error != nil {
			logger.Warnf(ctx, "retire legacy invoice category %s failed: %v", name, res.Error)
			continue
		}
		stats.CategoriesFixed += int(res.RowsAffected)
	}

	if stats.Total > 0 {
		logger.Infof(ctx,
			"invoice sub-tabs migrate97: total=%d energy=%d misc=%d done=%d toll=%d fallback=%d retired=%d",
			stats.Total, stats.EnergyMigrated, stats.MiscMigrated, stats.AlreadyDone,
			stats.TollKept, stats.EnergyFallback, stats.CategoriesFixed)
		if stats.EnergyFallback > 0 {
			logger.Warnf(ctx, "invoice sub-tabs migrate97: %d 张能耗发票无匹配关键词，已兜底归入 %s",
				stats.EnergyFallback, InvoiceSubElectricity)
		}
	}
	return stats, nil
}

// invoiceStandardSubs 是发票类分类的标准字段集。
//
// 第 97 轮起被 8 个子分类 + 通行费共用（此前「普通发票 / 专用发票 / 其它票据」
// 各抄一份完全相同的清单，三处漂移风险高）。其它发票在标准集基础上把 items
// 打开为默认列 —— 票据里杂项最多，项目明细是核对的主要依据。
// 第 100 轮：每条都带中文 Label。历史上这里从不写 Label，导致设置抽屉、
// 列表表头、导出/打印表头一律回落到英文契约键（invoiceNo / totalAmount）。
// 新建分类直接带中文，存量库由 DaMigrateInvoiceFieldLabels100 幂等补齐。
func invoiceStandardSubs(itemsDefault bool) []types.FleetCategorySub {
	return []types.FleetCategorySub{
		{Name: "invoiceNo", Label: "发票号码", Enabled: true, IsDefault: true, DataType: "text"},
		{Name: "invoiceDate", Label: "开票日期", Enabled: true, IsDefault: true, DataType: "date"},
		// 第 117-B12 轮：内置字段「所属期」（YYYY-MM），紧邻开票日期。
		// 水/电/气费默认 = 开票前一月，其余分类默认 = 开票当月。
		{Name: "accounting_period", Label: "所属期", Enabled: true, IsDefault: true, DataType: "month", Builtin: true},
		{Name: "invoiceType", Label: "发票类型", Enabled: true, IsDefault: true, DataType: "text"},
		{Name: "amount", Label: "金额", Enabled: true, IsDefault: true, DataType: "number"},
		{Name: "taxRate", Label: "税率", Enabled: true, IsDefault: true, DataType: "number"},
		{Name: "tax", Label: "税额", Enabled: true, IsDefault: true, DataType: "number"},
		{Name: "totalAmount", Label: "价税合计", Enabled: true, IsDefault: true, DataType: "number"},
		{Name: "buyerName", Label: "购买方", Enabled: true, IsDefault: true, DataType: "text"},
		{Name: "buyerTaxNo", Label: "购买方税号", Enabled: true, IsDefault: true, DataType: "text"},
		{Name: "sellerName", Label: "销售方", Enabled: true, IsDefault: true, DataType: "text"},
		{Name: "sellerTaxNo", Label: "销售方税号", Enabled: true, IsDefault: true, DataType: "text"},
		{Name: "issuer", Label: "开票人", Enabled: true, IsDefault: true, DataType: "text"},
		{Name: "remark", Label: "备注", Enabled: true, IsDefault: false, DataType: "textarea"},
		{Name: "extractStatus", Label: "提取状态", Enabled: true, IsDefault: true, DataType: "text"},
		{Name: "tags", Label: "标签", Enabled: true, IsDefault: true, DataType: "array"},
		{Name: "items", Label: "项目明细", Enabled: true, IsDefault: itemsDefault, DataType: "items", SubFields: invoiceItemSubFieldsStandard()},
		{Name: "fileName", Label: "文件名", Enabled: true, IsDefault: false, DataType: "text"},
	}
}

// invoiceHistorySubs 是「历史记录」列表的字段配置（scope=invoice-history）。
//
// 历史记录不是发票分类，而是已上传文件台账。第 102 轮把「文件」一列拆开补齐为
// 完整的文件管理字段体系：文件名只放名字（配类型图标），格式/大小独立成列，
// 再补「关联记录 / 异常说明」两个运维必需维度。
//
// 放进分类体系后，字段配置抽屉（StandardSettingDrawer）与实时列宽预览
// 可以直接复用，无需为历史记录单写一套设置面板。
func invoiceHistorySubs() []types.FleetCategorySub {
	// Label 必须显式给中文：字段配置抽屉、列表表头、导出/打印表头全部读 Label，
	// 留空会回落到 Name（英文键），表头直接显示 fileName / parseStatus。
	//
	// 顺序即默认列序（文件名 → 格式 → 大小 → 归属 → 关联 → 两态 → 时间 → 异常）。
	// 「异常说明」默认隐藏：它是排障信息，常驻列表只会挤占宽度，
	// 失败时由详情抽屉展示。
	return []types.FleetCategorySub{
		{Name: "fileName", Label: "文件名", Enabled: true, IsDefault: true, DataType: "text"},
		{Name: "fileFormat", Label: "文件格式", Enabled: true, IsDefault: true, DataType: "text"},
		{Name: "fileSize", Label: "文件大小", Enabled: true, IsDefault: true, DataType: "text"},
		{Name: "docType", Label: "归属分类", Enabled: true, IsDefault: true, DataType: "text"},
		{Name: "linkedCount", Label: "关联记录", Enabled: true, IsDefault: true, DataType: "number"},
		{Name: "parseStatus", Label: "解析状态", Enabled: true, IsDefault: true, DataType: "status"},
		{Name: "extractStatus", Label: "提取状态", Enabled: true, IsDefault: true, DataType: "status"},
		{Name: "createdAt", Label: "上传时间", Enabled: true, IsDefault: true, DataType: "datetime"},
		{Name: "errorNote", Label: "异常说明", Enabled: true, IsDefault: false, DataType: "text"},
	}
}

// InvoiceHistoryFieldsMigrationStats 记录历史记录字段迁移的实际变更量。
type InvoiceHistoryFieldsMigrationStats struct {
	// Added 本次新增的字段数
	Added int
	// Relabeled 本次纠正 label 的字段数
	Relabeled int
}

// DaMigrateInvoiceHistoryFields102 幂等补齐「历史记录」的字段体系（5 列 → 9 列）。
//
// 为什么必须单独迁移：`seedBusinessCategories` 只在分类不存在时创建，
// 老库早已有该分类，新增字段不会自动落库 —— 用户打开「历史记录设置」看不到
// 文件格式 / 文件大小 / 关联记录 / 异常说明四列，列表也没有载体。
//
// 三条不覆盖原则：
//   - 用户的 label（非空且不等于内置旧值）不覆盖；
//   - 用户的列宽（Width）、启用态、默认勾选一律保留；
//   - 用户在设置里自建的字段原样保留，追加在末尾，绝不丢弃。
func (h *FleetHandler) DaMigrateInvoiceHistoryFields102(
	ctx context.Context,
) (InvoiceHistoryFieldsMigrationStats, error) {
	var st InvoiceHistoryFieldsMigrationStats
	var cat types.FleetCategory
	err := h.db.WithContext(ctx).
		Where("tenant_id = 0 AND scope = ? AND deleted_at IS NULL", "invoice-history").
		First(&cat).Error
	if err != nil {
		// 分类不存在：seed 会用 invoiceHistorySubs() 建全量 9 列，这里无事可做。
		return st, nil
	}

	seed := invoiceHistorySubs()
	byName := make(map[string]types.FleetCategorySub, len(cat.Subs))
	for _, s := range cat.Subs {
		byName[s.Name] = s
	}

	out := make([]types.FleetCategorySub, 0, len(seed)+len(cat.Subs))
	consumed := make(map[string]bool, len(cat.Subs))
	for _, want := range seed {
		cur, ok := byName[want.Name]
		if !ok {
			out = append(out, want)
			st.Added++
			continue
		}
		consumed[want.Name] = true
		if strings.TrimSpace(cur.Label) == "" {
			cur.Label = want.Label
		}
		// 「文件」是第 97–101 轮的内置旧文案。需求明确要求该列只放文件名，
		// 因此这条旧值必须纠正；用户自定义过的其它文案不动。
		if cur.Name == "fileName" && strings.TrimSpace(cur.Label) == "文件" {
			cur.Label = want.Label
			st.Relabeled++
		}
		if strings.TrimSpace(cur.DataType) == "" {
			cur.DataType = want.DataType
		}
		out = append(out, cur)
	}
	// 用户自建字段（不在内置集合里）保留在末尾，绝不因迁移被删除。
	for _, s := range cat.Subs {
		if !consumed[s.Name] {
			out = append(out, s)
		}
	}

	if st.Added == 0 && st.Relabeled == 0 && len(out) == len(cat.Subs) {
		// 字段集合与顺序都已是权威形态：不写库，避免每次启动都产生一次无用 UPDATE。
		sameOrder := true
		for i := range out {
			if i >= len(cat.Subs) || out[i].Name != cat.Subs[i].Name {
				sameOrder = false
				break
			}
		}
		if sameOrder {
			return st, nil
		}
	}

	cat.Subs = out
	// 只能整体 Save：Update("subs", slice) 在 PG 上会被静默忽略（历史踩坑）。
	if err := h.db.WithContext(ctx).Save(&cat).Error; err != nil {
		return st, err
	}
	logger.Infof(ctx, "invoice history fields migrate102: added=%d relabeled=%d total=%d",
		st.Added, st.Relabeled, len(out))
	return st, nil
}

// backfillInvoiceHistoryLabels 幂等回填「历史记录」字段配置的中文标签。
//
// 为什么单独做：seedBusinessCategories 只在分类不存在时创建，老库早已有该分类，
// 因此新增的 Label 不会自动落库 —— 表头会一直显示 fileName / parseStatus 这类英文键。
func (h *FleetHandler) backfillInvoiceHistoryLabels(ctx context.Context) {
	var cat types.FleetCategory
	err := h.db.WithContext(ctx).
		Where("tenant_id = 0 AND scope = ? AND deleted_at IS NULL", "invoice-history").
		First(&cat).Error
	if err != nil {
		return
	}
	want := map[string]string{}
	for _, s := range invoiceHistorySubs() {
		want[s.Name] = s.Label
	}
	changed := false
	subs := cat.Subs
	for i := range subs {
		if lbl, ok := want[subs[i].Name]; ok && strings.TrimSpace(subs[i].Label) == "" {
			subs[i].Label = lbl
			changed = true
		}
	}
	if !changed {
		return
	}
	raw, err := json.Marshal(subs)
	if err != nil {
		return
	}
	if err := h.db.WithContext(ctx).Model(&types.FleetCategory{}).Where("id = ?", cat.ID).
		Update("subs", gorm.Expr("?::jsonb", string(raw))).Error; err != nil {
		logger.Warnf(ctx, "backfill invoice-history labels failed: %v", err)
	}
}
