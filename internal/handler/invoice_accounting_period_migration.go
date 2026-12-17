package handler

import (
	"context"
	"strings"

	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
)

// ---------------------------------------------------------------------------
// 第 117-B12 轮：内置字段「所属期」的字段配置补齐（幂等）
// ---------------------------------------------------------------------------
//
// 目标：全部分类（scope=invoice）的 subs 统一内置 `accounting_period`，
// 默认「启用 + 默认显示」并紧邻「开票日期」（invoiceDate）之后。
//
// 幂等铁律：
//   · 已存在 accounting_period 的分类一律不动（保留用户改过的 Label/开关/排序）；
//   · 只补缺失的；无变更时不写库。
//
// 存量发票数据本身的回填（invoices[].accounting_period）由一次性 SQL 完成
// （见 scripts/invoice_backfill_accounting_period.sql），不在启动迁移里扫全表 ——
// 跨洋逐行 UPDATE 会拖慢启动且与 SQL 回填重复。

// invoiceAccountingPeriodSub 是「所属期」字段的标准配置。
var invoiceAccountingPeriodSub = types.FleetCategorySub{
	Name:      "accounting_period",
	Label:     "所属期",
	Enabled:   true,
	IsDefault: true,
	DataType:  "month",
}

// DaMigrateInvoiceAccountingPeriod117B12 为所有发票分类补齐所属期字段配置。
func (h *FleetHandler) DaMigrateInvoiceAccountingPeriod117B12(ctx context.Context) error {
	if h == nil || h.db == nil {
		return nil
	}
	var cats []types.FleetCategory
	if err := h.db.WithContext(ctx).
		Where("deleted_at IS NULL AND scope = ?", "invoice").
		Order("sort_order ASC, name ASC").
		Find(&cats).Error; err != nil {
		logger.Warnf(ctx, "migrate accounting period subs: list failed: %v", err)
		return err
	}
	changed := 0
	for i := range cats {
		cat := &cats[i]
		have := false
		insertAt := -1
		for j, s := range cat.Subs {
			if strings.TrimSpace(s.Name) == "accounting_period" {
				have = true
				break
			}
			if strings.TrimSpace(s.Name) == "invoiceDate" && insertAt < 0 {
				insertAt = j
			}
		}
		if have {
			continue
		}
		subs := make([]types.FleetCategorySub, 0, len(cat.Subs)+1)
		if insertAt >= 0 && insertAt < len(cat.Subs) {
			subs = append(subs, cat.Subs[:insertAt+1]...)
			subs = append(subs, invoiceAccountingPeriodSub)
			subs = append(subs, cat.Subs[insertAt+1:]...)
		} else {
			// 没有开票日期列（用户删了）→ 追加在末尾，仍保证字段存在
			subs = append(subs, cat.Subs...)
			subs = append(subs, invoiceAccountingPeriodSub)
		}
		cat.Subs = subs
		// 必须整体 Save：`Update("subs", slice)` 在 PG 上会被静默忽略（历史踩坑）。
		if err := h.db.WithContext(ctx).Save(cat).Error; err != nil {
			logger.Warnf(ctx, "migrate accounting period subs: save %s failed: %v", cat.Name, err)
			continue
		}
		changed++
	}
	if changed > 0 {
		logger.Infof(ctx, "invoice accounting period subs migrate117b12: %d category(ies) updated", changed)
	}
	return nil
}
