// 第 105 轮：发票卡片列表的**分类引用计数批量化**（独立文件，不碰上游）。
//
// 事故形态（真机实测）：`GET /api/v1/fleet/invoice-cards` 耗时 **53 秒**，
// 页面一直停在骨架屏，用户以为「发票管理打不开了」。
//
// 根因：buildInvoiceCardDTOs 对每张卡的每个分类各调一次 countFleetCategoryRefs，
// 而后者是 `CAST(custom_metadata AS TEXT) LIKE '%分类名%'` + 全量 json.Unmarshal ——
// 9 个分类 = 9 次全表扫描 + 9 次全量反序列化（292 条记录 × 每条约 2KB JSON）。
//
// 修法：一次查出所有发票记录的 custom_metadata，在内存里按分类名归并，
// 把 O(分类数 × 全表) 降到 O(全表 + 记录数 × 分类数)。语义与原实现**逐字一致**：
//   · 判定键覆盖四键：invoice_category / fleet_cert_type / doc_type / invoices[].invoice_type|category；
//   · 一条 knowledge 含多张票时按票数累加，无票记 1。
package handler

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
)

// invoiceCategoryRefCounts 一次扫描算出「分类名 → 引用票数」。
//
// 返回的 map 缺键即 0（调用方按 0 处理，不必判存在）。
func (h *FleetHandler) invoiceCategoryRefCounts(ctx context.Context) map[string]int {
	// 优先走**库侧聚合**（invoice_card_ref_agg.go）：跨公网环境下把 2MB JSON
	// 拉回来要 61 秒，库侧算完只传个位数行只要 828ms。
	// 仅当库侧聚合失败（sqlite 测试环境不支持 jsonb）时回退到下面的内存聚合。
	if counts, ok := h.invoiceCategoryRefCountsFromDB(ctx); ok {
		return counts
	}
	return h.invoiceCategoryRefCountsInMemory(ctx)
}

// invoiceCategoryRefCountsInMemory 是库侧聚合的回退实现（单测也用它做对照）。
func (h *FleetHandler) invoiceCategoryRefCountsInMemory(ctx context.Context) map[string]int {
	out := map[string]int{}
	// 用原始字节（[]byte）而非 types.Knowledge 接收：后者会在 GORM 扫描阶段
	// 自动 json.Unmarshal，**任何一条**损坏的 metadata 都会让整个查询失败，
	// 结果所有分类计数一起归零（真机风险：一张脏记录 → 全站卡片显示 0 张）。
	// 逐行反序列化则可以把坏行单独跳过，其余照常统计。
	var rows []struct {
		CustomMetadata []byte
	}
	if err := h.db.WithContext(ctx).
		Model(&types.Knowledge{}).
		Where("deleted_at IS NULL").
		Select("custom_metadata").
		Scan(&rows).Error; err != nil {
		logger.Warnf(ctx, "batch invoice category ref counts failed: %v", err)
		return out
	}
	for i := range rows {
		if len(rows[i].CustomMetadata) == 0 {
			continue
		}
		var meta struct {
			InvoiceCategory string `json:"invoice_category"`
			FleetCertType   string `json:"fleet_cert_type"`
			DocType         string `json:"doc_type"`
			Invoices        []struct {
				InvoiceType string `json:"invoice_type"`
				Category    string `json:"category"`
			} `json:"invoices"`
		}
		if err := json.Unmarshal(rows[i].CustomMetadata, &meta); err != nil {
			continue
		}
		// 一条 knowledge 的「票数」：有多张票按张数，否则记 1（与原实现一致）
		weight := len(meta.Invoices)
		if weight == 0 {
			weight = 1
		}
		// 该记录命中的分类名集合（去重后再累加，避免同一条记录被同一分类重复计数）
		hit := map[string]struct{}{}
		for _, k := range []string{meta.InvoiceCategory, meta.FleetCertType, meta.DocType} {
			if k = strings.TrimSpace(k); k != "" {
				hit[k] = struct{}{}
			}
		}
		for _, inv := range meta.Invoices {
			for _, k := range []string{inv.InvoiceType, inv.Category} {
				if k = strings.TrimSpace(k); k != "" {
					hit[k] = struct{}{}
				}
			}
		}
		for k := range hit {
			out[k] += weight
		}
	}
	return out
}
