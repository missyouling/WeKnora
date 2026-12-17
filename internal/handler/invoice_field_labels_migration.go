package handler

import (
	"context"
	"strings"

	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
)

// ---------------------------------------------------------------------------
// 第 100 轮：发票字段中文名（Label）权威字典 + 幂等回填
// ---------------------------------------------------------------------------
//
// 背景（真实数据实测）：`fleet_categories.subs[].label` 在库中**全部为空** ——
// 三个种子函数（invoiceStandardSubs / invoiceDefaultStandardSubs /
// seedInvoiceMiscSubsBackfill）构造 FleetCategorySub 时从不写 Label，
// 于是设置抽屉、列表表头、导出/打印表头一律回落到英文契约键
// （invoiceNo / totalAmount / extractStatus …）。
//
// 为什么不在前端「只做展示映射」：
//   ① 导出 Excel / 打印 PDF 走的是后端列定义（Label 为空 → 表头英文）；
//   ② 六同步要求「字段配置 = 表头 = 模板 = 打印」，只在设置抽屉做映射会让
//      列表表头与配置面板显示不同名字，直接违反同步铁律。
// 因此权威做法是**把中文写进数据库**，前端字典只作为历史脏数据的兜底。

// invoiceFieldLabelSeed 发票字段英文契约键 → 规范中文名。
//
// 必须与前端 `INVOICE_FIELD_LABELS`（frontend/src/views/dailyAffairs/invoiceFieldLabels.ts）
// 保持一致：前端负责「未迁移库 / 用户自建字段」的兜底，后端负责落库权威值。
// camelCase 与 snake_case 两种形态都列，避免 AI 标准字典链路写入 snake 键时漏映射。
var invoiceFieldLabelSeed = map[string]string{
	// camelCase（分类 subs 的实际形态）
	"invoiceNo":          "发票号码",
	"invoiceCode":        "发票代码",
	"invoiceDate":        "开票日期",
	"accounting_period":  "所属期",
	"accountingPeriod":   "所属期",
	"invoiceType":   "发票类型",
	"amount":        "金额",
	"taxRate":       "税率",
	"tax":           "税额",
	"totalAmount":   "价税合计",
	"buyerName":     "购买方",
	"sellerName":    "销售方",
	"buyerTaxNo":    "购买方税号",
	"sellerTaxNo":   "销售方税号",
	"issuer":        "开票人",
	"remark":        "备注",
	"extractStatus": "提取状态",
	"tags":          "标签",
	"items":         "项目明细",
	"fileName":      "文件名",
	"pdfUrl":        "源文件",
	"sourceFile":    "源文件",
	// snake_case（AI 标准字段字典 / 后端契约形态）
	"invoice_no":      "发票号码",
	"invoice_code":    "发票代码",
	"invoice_date":    "开票日期",
	"invoice_type":    "发票类型",
	"buyer_name":      "购买方",
	"seller_name":     "销售方",
	"buyer_tax_no":    "购买方税号",
	"seller_tax_no":   "销售方税号",
	"total_amount":    "价税合计",
	"tax_rate":        "税率",
	"tax_amount":      "税额",
	"extract_status":  "提取状态",
	"invoice_category": "发票类型",
	// 能耗/通行费等分类的专属字段
	"plate_no":    "车牌号",
	"vehicle_type": "车辆类型",
	"travel_from": "通行日期起",
	"travel_to":   "通行日期止",
}

// invoiceFieldLabelOf 查中文名：先精确匹配，再 camel/snake 互换后重试。
//
// 返回空串表示「字典不认识」（用户自建字段，中文名由用户自己填）。
//
// 中文键（用户自建的「用电量」「收据编号」）直接返回自身：Label 与 Name 同为
// 中文时，界面显示中文、导出表头也是中文，不需要也不该被英文键字典改写。
func invoiceFieldLabelOf(name string) string {
	n := strings.TrimSpace(name)
	if n == "" {
		return ""
	}
	for _, r := range n {
		if r > 127 {
			return n
		}
	}
	if v, ok := invoiceFieldLabelSeed[n]; ok {
		return v
	}
	// camel → snake
	snake := strings.ToLower(n)
	var b strings.Builder
	for i, r := range n {
		if r >= 'A' && r <= 'Z' {
			if i > 0 {
				b.WriteByte('_')
			}
			b.WriteRune(r + 32)
			continue
		}
		b.WriteRune(r)
	}
	snake = b.String()
	if v, ok := invoiceFieldLabelSeed[snake]; ok {
		return v
	}
	// snake → camel
	parts := strings.Split(n, "_")
	if len(parts) > 1 {
		var c strings.Builder
		c.WriteString(parts[0])
		for _, p := range parts[1:] {
			if p == "" {
				continue
			}
			c.WriteString(strings.ToUpper(p[:1]))
			c.WriteString(p[1:])
		}
		if v, ok := invoiceFieldLabelSeed[c.String()]; ok {
			return v
		}
	}
	return ""
}

// DaMigrateInvoiceFieldLabels100 幂等回填发票分类字段的中文 Label。
//
// 铁律（防覆盖）：**只在 Label 为空时写入**。用户改过名的字段（Label 非空）
// 一律原样保留 —— 这是「重启不恢复默认」的硬要求，也是本函数不带版本标记
// 却能安全重复执行的原因（无变更时一次写库都不发生）。
//
// 覆盖范围：scope=invoice 与 scope=invoice-history 两个 scope（历史记录虽然
// 已有中文 Label，但存量库可能被用户清空，一并兜底）。
func (h *FleetHandler) DaMigrateInvoiceFieldLabels100(ctx context.Context) error {
	if h == nil || h.db == nil {
		return nil
	}
	var cats []types.FleetCategory
	if err := h.db.WithContext(ctx).
		Where("deleted_at IS NULL AND scope IN ?", []string{"invoice", "invoice-history"}).
		Find(&cats).Error; err != nil {
		logger.Warnf(ctx, "migrate invoice field labels: list failed: %v", err)
		return err
	}
	changed := 0
	for i := range cats {
		cat := &cats[i]
		dirty := false
		subs := make([]types.FleetCategorySub, len(cat.Subs))
		copy(subs, cat.Subs)
		for j := range subs {
			if strings.TrimSpace(subs[j].Label) != "" {
				continue // 用户已配置（或已是中文键）：绝不覆盖
			}
			if lbl := invoiceFieldLabelOf(subs[j].Name); lbl != "" {
				subs[j].Label = lbl
				dirty = true
			}
		}
		if !dirty {
			continue
		}
		cat.Subs = subs
		// 必须整体 Save：`Update("subs", slice)` 在 PG 上会被静默忽略（历史踩坑）。
		if err := h.db.WithContext(ctx).Save(cat).Error; err != nil {
			logger.Warnf(ctx, "migrate invoice field labels: save %s failed: %v", cat.Name, err)
			continue
		}
		changed++
	}
	if changed > 0 {
		logger.Infof(ctx, "invoice field labels migrate100: %d category(ies) backfilled", changed)
	}
	return nil
}

// DaDedupInvoiceHistory100 清理同名「历史记录」分类重复行。
//
// 真机根因：`seedBusinessCategories` 按 `(tenant_id=0, scope, name)` 判存在，
// 但历史库中存在一条**用户自建**的同名行（builtin_key 为空），
// 于是 seed 又建了一条 builtin_key=invoice-history-fields 的行 —— 两条并存。
// 前端 `reloadFieldConfig` 取 `[0]`（按 sort_order），而设置抽屉保存时可能
// 落到另一条，表现为「改了字段名/列宽，列表没反应」。
//
// 保留规则：优先保留 builtin_key 非空的那条（它是 seed 权威行，带完整中文 Label）；
// 若都没有 builtin_key，保留 sort_order 最小、created_at 最早的那条。
func (h *FleetHandler) DaDedupInvoiceHistory100(ctx context.Context) error {
	if h == nil || h.db == nil {
		return nil
	}
	var rows []types.FleetCategory
	if err := h.db.WithContext(ctx).
		Where("deleted_at IS NULL AND scope = ?", "invoice-history").
		Order("sort_order ASC, created_at ASC").Find(&rows).Error; err != nil {
		logger.Warnf(ctx, "dedup invoice-history: list failed: %v", err)
		return err
	}
	// 按名称分组去重
	byName := map[string][]types.FleetCategory{}
	for _, r := range rows {
		byName[strings.TrimSpace(r.Name)] = append(byName[strings.TrimSpace(r.Name)], r)
	}
	deleted := 0
	for name, group := range byName {
		if len(group) <= 1 {
			continue
		}
		keep := group[0]
		for _, g := range group {
			if strings.TrimSpace(g.BuiltinKey) != "" {
				keep = g
				break
			}
		}
		for _, g := range group {
			if g.ID == keep.ID {
				continue
			}
			if err := h.db.WithContext(ctx).Delete(&types.FleetCategory{}, "id = ?", g.ID).Error; err != nil {
				logger.Warnf(ctx, "dedup invoice-history: soft delete %s failed: %v", g.ID, err)
				continue
			}
			deleted++
		}
		logger.Infof(ctx, "dedup invoice-history: kept %s (%s), removed %d duplicate row(s)",
			keep.ID, name, len(group)-1)
	}
	if deleted > 0 {
		logger.Infof(ctx, "invoice-history dedup100: %d duplicate row(s) soft-deleted", deleted)
	}
	return nil
}
