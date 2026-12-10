package handler

import (
	"context"
	"strings"

	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
)

// ---------------------------------------------------------------------------
// 第 111 轮：「项目明细」（items）字段全量补齐（六同步）
// ---------------------------------------------------------------------------
//
// 事故（真机审计）：发票管理 9 个业务分类里有 7 个缺 items ——
// 水费 / 气费 / 油费 / 办公费 / 快递费 / 收据类 / 其它发票 只有 15 个字段，
// 与「能耗发票」的 17 个字段不一致。后果是三处一起断：
//
//	① 字段配置里没有「项目明细」行，用户无从配置子列；
//	② 提取时 {{fields_schema}} 里没有 items 定义（Schema 由分类 subs 实时生成），
//	   模型不会输出明细，列表「金额/税额」也拿不到明细回退值；
//	③ 详情抽屉的明细区块按「分类是否有 items」门控，于是这些分类整块缺失。
//
// 本迁移只做**补齐**，绝不覆盖：
//   - 分类已有 items 且配了子字段 → 一个字段都不动（用户自定义子列优先）；
//   - 分类已有 items 但子字段为空 → 按标准八列补齐（空配置没有可覆盖的内容）；
//   - 分类没有 items → 追加到末尾（与「能耗发票」的顺序一致：明细在标签之后）。

// InvoiceItemsMigrationStats 补齐统计（日志与报告对账用）。
type InvoiceItemsMigrationStats struct {
	Scanned int // 扫描到的发票业务分类数
	Added   int // 新增 items 字段的分类数
	Filled  int // 已有 items 但子字段为空、本次补上标准子列的分类数
}

// daInvoiceItemsField111 构造标准「项目明细」字段。
//
// IsDefault 取 false（与「能耗发票」一致）：明细是核对时的下钻信息，
// 默认铺在列表里会把一行撑得过高，需要时由用户在设置里打开。
// Enabled 取 true：补齐后的分类开箱即可用，不需要用户再点一次开关。
func daInvoiceItemsField111() types.FleetCategorySub {
	return types.FleetCategorySub{
		Name:      "items",
		Label:     "项目明细",
		Enabled:   true,
		IsDefault: false,
		DataType:  "items",
		SubFields: invoiceItemSubFieldsStandard(),
	}
}

// DaMigrateInvoiceItemsField111 幂等补齐发票业务分类的「项目明细」字段。
//
// 只处理 scope=invoice（历史记录是文件台账，没有明细语义）。
// 幂等性：补齐后再跑，Scanned 不变、Added/Filled 为 0，且不写库
// （避免每次启动都产生一次无用 UPDATE）。
func (h *FleetHandler) DaMigrateInvoiceItemsField111(ctx context.Context) (InvoiceItemsMigrationStats, error) {
	var st InvoiceItemsMigrationStats
	var cats []types.FleetCategory
	if err := h.db.WithContext(ctx).
		Where("tenant_id = 0 AND scope = ? AND deleted_at IS NULL", "invoice").
		Order("sort_order ASC, id ASC").
		Find(&cats).Error; err != nil {
		return st, err
	}
	st.Scanned = len(cats)
	for i := range cats {
		cat := &cats[i]
		idx := -1
		for j := range cat.Subs {
			if strings.TrimSpace(cat.Subs[j].Name) == "items" {
				idx = j
				break
			}
		}
		changed := false
		switch {
		case idx < 0:
			cat.Subs = append(cat.Subs, daInvoiceItemsField111())
			st.Added++
			changed = true
		case len(cat.Subs[idx].SubFields) == 0:
			// 空白明细字段：补标准子列。已有任一子列则完全不动 ——
			// 通行费/电费的子列是业务自定义的（车牌号、规格型号…），覆盖等于删数据。
			cat.Subs[idx].SubFields = invoiceItemSubFieldsStandard()
			if strings.TrimSpace(cat.Subs[idx].Label) == "" {
				cat.Subs[idx].Label = "项目明细"
			}
			if strings.TrimSpace(cat.Subs[idx].DataType) == "" {
				cat.Subs[idx].DataType = "items"
			}
			st.Filled++
			changed = true
		}
		if !changed {
			continue
		}
		// 只能整体 Save：Update("subs", slice) 在 PG 上会被静默忽略（历史踩坑）。
		if err := h.db.WithContext(ctx).Save(cat).Error; err != nil {
			return st, err
		}
	}
	if st.Added > 0 || st.Filled > 0 {
		logger.Infof(ctx, "invoice items field migrate111: scanned=%d added=%d filled=%d",
			st.Scanned, st.Added, st.Filled)
	}
	return st, nil
}
