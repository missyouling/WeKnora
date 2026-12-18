package handler

import (
	"context"
	"strings"

	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
)

// ---------------------------------------------------------------------------
// 第 117-B12 / 117-B12.1 轮：内置字段「所属期」的字段配置补齐 + 类型纠偏（幂等）
// ---------------------------------------------------------------------------
//
// 目标：全部分类（scope=invoice）的 subs 统一内置 `accounting_period`，
// 默认「启用 + 默认显示 + 月份类型 + 内置不可删」并紧邻「开票日期」（invoiceDate）之后。
//
// 第 117-B12.1 轮补强：**强制纠偏**
//   真机取证：通行费发票 / 电费发票 / 油费发票 三个分类的 `accounting_period`
//   的 data_type 在库中为 `text`（字段设置保存时被写成 text），其余 9 个分类为
//   `month` —— 同一字段在不同分类的抽屉里渲染成「文本框」与「月份选择器」两种形态，
//   违反六同步「字段定义类型 = 抽屉组件类型」。
//   现在迁移对**已存在**的 accounting_period 也校验：
//     · data_type != month → 强制改回 month；
//     · label 为空 → 补「所属期」；
//     · builtin != true → 置 true（设置抽屉里锁定名称与类型，防止再次被改成 text；
//       开关 / 排序 / 列宽仍可调）。
//
// 幂等：无变更时不写库；用户改过的开关/排序/列宽一律保留。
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
	Builtin:   true,
}

// DaMigrateInvoiceAccountingPeriod117B12 为所有发票分类补齐/纠偏所属期字段配置。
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
	fixed := 0
	for i := range cats {
		cat := &cats[i]
		idx := -1
		insertAt := -1
		for j, s := range cat.Subs {
			if strings.TrimSpace(s.Name) == "accounting_period" {
				idx = j
				break
			}
			if strings.TrimSpace(s.Name) == "invoiceDate" && insertAt < 0 {
				insertAt = j
			}
		}
		if idx >= 0 {
			// 已存在 → 纠偏（类型 / 文案 / 内置标记），保留用户的开关与列宽
			s := cat.Subs[idx]
			dirty := false
			if strings.TrimSpace(s.DataType) != "month" {
				s.DataType = "month"
				dirty = true
			}
			if strings.TrimSpace(s.Label) == "" {
				s.Label = "所属期"
				dirty = true
			}
			if !s.Builtin {
				s.Builtin = true
				dirty = true
			}
			if !dirty {
				continue
			}
			cat.Subs[idx] = s
			if err := h.db.WithContext(ctx).Save(cat).Error; err != nil {
				logger.Warnf(ctx, "migrate accounting period subs: save %s failed: %v", cat.Name, err)
				continue
			}
			fixed++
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
	if changed > 0 || fixed > 0 {
		logger.Infof(ctx, "invoice accounting period subs migrate117b12: added=%d corrected=%d", changed, fixed)
	}
	return nil
}
