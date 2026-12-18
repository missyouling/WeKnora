package handler

// 第 117-B12.2 轮：存量发票数据纠偏（一次性迁移，幂等）。
//
// 修三件事（真库取证见报告 §1）：
//  1. **气费错分**：5 张 `璧山天然气电费发票2025xxxx.pdf`（销方=重庆璧山天然气
//     有限责任公司、明细=天然气）被写成「电费发票」—— 重提时前端把当前标签页
//     的 `filterInvoiceType` 当 `cert_type` 传了，请求分类优先级高于库内权威分类；
//  2. **水费被误判通行费**：`有限璧山自来水通行费发票20260623.pdf`（水费两页票）
//     被 `miscRules` 的裸「通行日期」关键词判成通行费 —— 该票备注模板带
//     「通行日期起:;通行日期止:」空占位；它也是「幽灵重复」的真凶（票在水费列表
//     当然找不到）；
//  3. **买卖方名称粘连/截断**：`…统一社会信用代码/纳税人识别号:…</td>`（16 张）与
//     `理一分公司`/`理二分公司`（3 张）。
//
// 判定全部基于**票面强特征**（销方业态词 + 明细名），不猜、不覆盖已正确记录；
// 无变更不写库，因此可每次启动幂等执行（仍带一次性标记兜底）。

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/Tencent/WeKnora/internal/application/service"
	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
	"gorm.io/gorm"
)

// InvoiceFix117B122Stats 纠偏统计（日志与测试断言共用）。
type InvoiceFix117B122Stats struct {
	Scanned       int
	CategoryFixed int // 分类纠偏的记录数
	PartyCleaned  int // 购销方名称被清洗的记录数
	TitleFixed    int // 展示名按纠偏后分类重算的记录数
}

// daFixInvoice117B122Mark 一次性标记键（与 migrate114 同表）。
const daFixInvoice117B122Mark = "invoice_fix_117b122"

// strongEnergyCategory 按票面强特征判定能耗分类；判不出返回空串。
//
// 顺序：油（中石油/中石化的销方名里带「天然气」字样，必须先判油）→ 气 → 水 → 电。
// 只认**销方业态词**，不看明细名称 —— 干跑实证明细名太宽：
// 「柴油车尾气处理液」会被判油费、「家用电热电力器」会被判电费（3 条「其它」误伤）。
func strongEnergyCategory(meta invoiceMetaForMigration) string {
	for _, inv := range meta.Invoices {
		seller, _ := inv["seller_name"].(string)
		if strings.TrimSpace(seller) == "" {
			continue
		}
		switch {
		case strings.Contains(seller, "中国石油") || strings.Contains(seller, "中国石化") ||
			strings.Contains(seller, "加油站") || strings.Contains(seller, "成品油"):
			return InvoiceSubOil
		case strings.Contains(seller, "天然气") || strings.Contains(seller, "燃气") ||
			strings.Contains(seller, "煤气"):
			return InvoiceSubGas
		case strings.Contains(seller, "自来水") || strings.Contains(seller, "水务") ||
			strings.Contains(seller, "水资源"):
			return InvoiceSubWater
		case strings.Contains(seller, "供电") || strings.Contains(seller, "电力公司") ||
			strings.Contains(seller, "电网"):
			return InvoiceSubElectricity
		}
	}
	return ""
}

// isEnergyOrTollCategory 判断当前分类是否属于「能耗四类 + 通行费」。
//
// 纠偏只在已归入这几类的记录里做：错分只发生在它们之间（电费↔气费、水费↔通行费），
// 其它/办公费/快递费等记录不参与，避免把正常业务票改写成能耗票。
func isEnergyOrTollCategory(cat string) bool {
	switch strings.TrimSpace(cat) {
	case InvoiceSubElectricity, InvoiceSubWater, InvoiceSubGas, InvoiceSubOil, InvoiceCatToll:
		return true
	}
	return false
}

// fixPartyNamesInMeta 清洗一份 metadata 里全部票的购销方名称（就地修改），
// 返回是否有改动。截断名称用 chunks 原文尝试补全（找不到就保留原值）。
func fixPartyNamesInMeta(raw map[string]any, chunksText string) bool {
	invs, ok := raw["invoices"].([]any)
	if !ok {
		return false
	}
	changed := false
	for _, it := range invs {
		m, ok := it.(map[string]any)
		if !ok {
			continue
		}
		for _, key := range []string{"buyer_name", "seller_name"} {
			orig, _ := m[key].(string)
			if strings.TrimSpace(orig) == "" {
				continue
			}
			cleaned := service.CleanPartyDisplayName(orig)
			if service.PartyNameLooksTruncated(cleaned) && chunksText != "" {
				if full := service.RestoreTruncatedPartyName(chunksText, cleaned); full != "" {
					cleaned = full
				}
			}
			if cleaned != "" && cleaned != orig {
				m[key] = cleaned
				changed = true
			}
		}
	}
	return changed
}

// DaFixInvoice117B122 存量发票纠偏（分类 + 购销方 + 展示名），幂等。
func (h *FleetHandler) DaFixInvoice117B122(ctx context.Context) (InvoiceFix117B122Stats, error) {
	var stats InvoiceFix117B122Stats
	if h == nil || h.db == nil {
		return stats, nil
	}
	db := h.db.WithContext(ctx)
	if err := db.AutoMigrate(&daMigrationMark{}); err != nil {
		return stats, err
	}
	var mark daMigrationMark
	if err := db.Where(`"key" = ?`, daFixInvoice117B122Mark).First(&mark).Error; err == nil {
		return stats, nil // 已执行过
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		return stats, err
	}

	var kbIDs []string
	if err := db.Model(&types.KnowledgeBase{}).
		Where("deleted_at IS NULL AND name LIKE ?", "%发票%").
		Pluck("id", &kbIDs).Error; err != nil {
		return stats, err
	}
	if len(kbIDs) == 0 {
		return stats, nil
	}
	var rows []types.Knowledge
	if err := db.Select("id", "title", "file_name", "custom_metadata").
		Where("knowledge_base_id IN ? AND deleted_at IS NULL", kbIDs).
		Find(&rows).Error; err != nil {
		return stats, err
	}

	for i := range rows {
		if len(rows[i].CustomMetadata) == 0 {
			continue
		}
		var raw map[string]any
		if err := json.Unmarshal(rows[i].CustomMetadata, &raw); err != nil || raw == nil {
			continue
		}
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
		if strings.TrimSpace(metaKindOf(raw)) != "invoice" {
			continue
		}
		stats.Scanned++

		// 1) 分类纠偏：当前不是强特征判定的能耗分类 → 改写四键。
		//
		// 包含「被误判成通行费的水费票」（真机 `有限璧山自来水通行费发票20260623.pdf`）：
		// 真通行费的销方是高速/公路公司、明细是「通行费」，strongEnergyCategory 判不出
		// 任何能耗分类（返回空串），因此这里不会误伤真通行费。
		cur := currentInvoiceCategory(meta)
		want := strongEnergyCategory(meta)
		catFixed := false
		if want != "" && cur != want && isEnergyOrTollCategory(cur) {
			rewriteCategory(raw, want)
			catFixed = true
			stats.CategoryFixed++
		}

		// 2) 购销方清洗：需要原始文本才能补全截断名称 → 懒加载 chunks
		var chunksText string
		if jsonNeedsPartyFix(raw) {
			chunksText = h.loadKnowledgeChunksText(ctx, rows[i].ID)
		}
		partyFixed := fixPartyNamesInMeta(raw, chunksText)
		if partyFixed {
			stats.PartyCleaned++
		}

		if !catFixed && !partyFixed {
			continue
		}
		// 重新解析改写后的 raw，保证后续展示名重算读到的是纠偏后的分类与清洗后的名称
		if buf2, merr := json.Marshal(raw); merr == nil {
			var fresh invoiceMetaForMigration
			if json.Unmarshal(buf2, &fresh) == nil {
				meta = fresh
			}
		}
		next, err := json.Marshal(raw)
		if err != nil {
			continue
		}
		if err := db.Model(&types.Knowledge{}).Where("id = ?", rows[i].ID).
			Update("custom_metadata", types.JSON(next)).Error; err != nil {
			logger.Warnf(ctx, "invoice fix 117b122 update %s failed: %v", rows[i].ID, err)
			continue
		}
		// 3) 展示名重算：仅在「标题含错分类词（电费发票/通行费发票）」时改（保留用户手改）
		if catFixed && (strings.Contains(rows[i].Title, "电费发票") || strings.Contains(rows[i].Title, "通行费发票")) {
			// finalCat 用纠偏后的目标分类（meta 是改写前解析的，currentInvoiceCategory 会读到旧值）
			finalCat := want
			if finalCat == "" {
				finalCat = currentInvoiceCategory(meta)
			}
			if name := service.InvoiceAutoDisplayName(metaInvoicesOf(meta.Invoices), finalCat, rows[i].FileName); name != "" && name != rows[i].Title {
				if err := db.Model(&types.Knowledge{}).Where("id = ?", rows[i].ID).
					Update("title", name).Error; err == nil {
					stats.TitleFixed++
				}
			}
		}
	}

	if stats.CategoryFixed > 0 || stats.PartyCleaned > 0 || stats.TitleFixed > 0 {
		logger.Infof(ctx, "invoice fix 117b122: scanned=%d category_fixed=%d party_cleaned=%d title_fixed=%d",
			stats.Scanned, stats.CategoryFixed, stats.PartyCleaned, stats.TitleFixed)
	}
	// 写一次性标记（失败不阻断结果）
	_ = db.Create(&daMigrationMark{Key: daFixInvoice117B122Mark, AppliedAt: timeNowUTC(), Note: "invoice fix 117b122"}).Error
	return stats, nil
}

// metaInvoicesOf 把迁移用的 map 切片还原成 service 的发票结构（用于展示名重算）。
func metaInvoicesOf(invs []map[string]any) []service.InvoiceExtractionItem {
	buf, err := json.Marshal(invs)
	if err != nil {
		return nil
	}
	var out []service.InvoiceExtractionItem
	if err := json.Unmarshal(buf, &out); err != nil {
		return nil
	}
	return out
}

// metaKindOf 读 raw["kind"]。
func metaKindOf(raw map[string]any) string {
	if v, ok := raw["kind"].(string); ok {
		return v
	}
	return ""
}

// jsonNeedsPartyFix 判断一份 metadata 里是否有需要清洗的购销方名称。
func jsonNeedsPartyFix(raw map[string]any) bool {
	invs, ok := raw["invoices"].([]any)
	if !ok {
		return false
	}
	for _, it := range invs {
		m, ok := it.(map[string]any)
		if !ok {
			continue
		}
		for _, key := range []string{"buyer_name", "seller_name"} {
			orig, _ := m[key].(string)
			if orig == "" {
				continue
			}
			if service.CleanPartyDisplayName(orig) != orig || service.PartyNameLooksTruncated(orig) {
				return true
			}
		}
	}
	return false
}

// loadKnowledgeChunksText 读取某条 knowledge 的存活 chunks 文本（拼接）。
// 失败返回空串（调用方降级为仅清洗、不补全）。
func (h *FleetHandler) loadKnowledgeChunksText(ctx context.Context, knowledgeID string) string {
	var parts []string
	if err := h.db.WithContext(ctx).Table("chunks").
		Where("knowledge_id = ? AND deleted_at IS NULL", knowledgeID).
		Order("chunk_index ASC").
		Pluck("content", &parts).Error; err != nil {
		return ""
	}
	return strings.Join(parts, "\n")
}
