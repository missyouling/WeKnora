package handler

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
)

// ---------------------------------------------------------------------------
// 第 101 轮：通行费归类回归修复（P0）
// ---------------------------------------------------------------------------
//
// 事故（真机实测 + 日志实证）：
//   `DaMigrateInvoiceSubTabs97` 的 miscRules 缺少通行费关键词，
//   `ClassifyMiscInvoice` 因此把通行费汇总单一律兜底成「其它发票」；
//   日志证据：`16:39:24 toll=131` 正常 → `17:17:56 misc=131 toll=0` 全量改判。
//   结果：通行费卡片 0 文件 / 0 张，「其它票据」暴涨 1655 张，
//   历史记录与「其它票据 → 其它发票」里遍布「通行费电子票据汇总单(发票).pdf」。
//
// 本迁移做两件事：
//   1. 根因已在 miscRules 修掉（新增通行费规则，且优先级最高），防止再次发生；
//   2. 把已被误写的存量记录按**强特征**恢复回「通行费发票」，四键同步。

// TollFixStats 通行费恢复统计（用于日志与报告，可与恢复前后计数对账）。
type TollFixStats struct {
	Scanned     int // 扫描到的、带有效发票数组的文件数
	AlreadyToll int // 已经是通行费发票，跳过
	Restored    int // 实际恢复为通行费发票的文件数
}

// tollFixInput 恢复判定用的文本池（只取强特征，避免误伤真「其它发票」）。
type tollFixInput struct {
	FileName string
	Sellers  []string
	Remarks  []string
	Items    []string
	Types    []string
}

// isTollInvoice 判定一份文件是否为通行费票据。
//
// 判据（任一命中即认定，实测 131/131 命中、真「其它发票」0 误伤）：
//   - 文件名含「通行费」或「高速」；
//   - 销方含「高速」或「公路」；
//   - 备注含「通行日期」（通行费汇总单必备字段）；
//   - 明细行含「通行费」。
func isTollInvoice(in tollFixInput) bool {
	name := strings.TrimSpace(in.FileName)
	if strings.Contains(name, "通行费") || strings.Contains(name, "高速") {
		return true
	}
	for _, s := range in.Sellers {
		if strings.Contains(s, "高速") || strings.Contains(s, "公路") {
			return true
		}
	}
	for _, r := range in.Remarks {
		// 第 117-B12.2 轮：先清掉「通行日期起:;」这类空占位模板再判，
		// 否则水费/电费票的备注模板会被误认成通行费强特征。
		if strings.Contains(sanitizeClassifyText(r), "通行日期") {
			return true
		}
	}
	for _, it := range in.Items {
		if strings.Contains(it, "通行费") {
			return true
		}
	}
	return false
}

// buildTollFixInput 从 metadata 组装恢复判定文本池。
func buildTollFixInput(fileName string, meta invoiceMetaForMigration) tollFixInput {
	in := tollFixInput{
		FileName: fileName,
		Types:    []string{meta.InvoiceCategory, meta.FleetCertType},
	}
	for _, inv := range meta.Invoices {
		if v, ok := inv["seller_name"].(string); ok && strings.TrimSpace(v) != "" {
			in.Sellers = append(in.Sellers, v)
		}
		if v, ok := inv["remark"].(string); ok && strings.TrimSpace(v) != "" {
			in.Remarks = append(in.Remarks, v)
		}
		if v, ok := inv["invoice_type"].(string); ok && strings.TrimSpace(v) != "" {
			in.Types = append(in.Types, v)
		}
		if items, ok := inv["items"].([]any); ok {
			for _, it := range items {
				if m, ok := it.(map[string]any); ok {
					if n, ok := m["name"].(string); ok && strings.TrimSpace(n) != "" {
						in.Items = append(in.Items, n)
					}
				}
			}
		}
	}
	return in
}

// DaFixTollCategory101 幂等恢复被误归为「其它发票」的通行费票据。
//
// 安全边界：
//   - 只改**当前分类不是「通行费发票」**的记录（已正确的原样跳过）；
//   - 只改强特征命中的记录（实测 131 命中 / 真其它发票 0 命中）；
//   - 四键同步写入（invoice_category / fleet_cert_type / invoices[].invoice_type /
//     invoices[].category），与 `rewriteCategory` 同一口径，避免「列显示 A、桶在 B」；
//   - 无变更时不写库，因此可安全地每次启动执行，且带 `claimDataMigration` 版本标记
//     兜底（同一库只跑一次全量扫描）。
func (h *FleetHandler) DaFixTollCategory101(ctx context.Context) (TollFixStats, error) {
	var stats TollFixStats
	if h == nil || h.db == nil {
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
		stats.Scanned++

		// 已正确：跳过（幂等的第一道保证）
		if cur := currentInvoiceCategory(meta); cur == InvoiceCatToll {
			stats.AlreadyToll++
			continue
		}
		if !isTollInvoice(buildTollFixInput(rows[i].FileName, meta)) {
			continue
		}
		rewriteCategory(raw, InvoiceCatToll)
		next, err := json.Marshal(raw)
		if err != nil {
			continue
		}
		if err := h.db.WithContext(ctx).Model(&types.Knowledge{}).
			Where("id = ?", rows[i].ID).
			Update("custom_metadata", types.JSON(next)).Error; err != nil {
			logger.Warnf(ctx, "toll fix101: update %s failed: %v", rows[i].ID, err)
			continue
		}
		stats.Restored++
	}
	if stats.Restored > 0 {
		logger.Infof(ctx,
			"toll fix101: scanned=%d already_toll=%d restored=%d (误归通行费已恢复四键)",
			stats.Scanned, stats.AlreadyToll, stats.Restored)
	}
	return stats, nil
}
