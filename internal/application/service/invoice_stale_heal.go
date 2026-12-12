// 僵尸 processing 状态自愈（第 116.5 轮）。
//
// 真实事故（Phase 1 取证结论）：
//   `2026.11月电费发票.pdf`（knowledge id 62f95389…）在 2026-12-07 上传，
//   `parse_status = completed`（解析成功、自动重命名成功），`invoices` 已落库 2 条
//   有效记录，但 `custom_metadata.extract_status` 永久停在 `processing`。
//
// 根因链：
//   ① 提取是**前端显式调用** `extract-business` 触发的（不是解析后自动衔接）；
//   ② 该接口进入时会先把 `extract_status` 写成 `processing` 中间态（让前端状态条
//      实时显示进度）；
//   ③ 若此后进程重启 / 请求被网关断开 / 任务 panic 未走到 defer 收尾，
//      终态（success / failed）就永远写不回去；
//   ④ 状态条与卡片因此永久显示「提取中」，用户无法自愈（重提会被 in-flight 锁挡）。
//
// 解法：**读路径上的惰性自愈**。
//   · 不引入定时任务（多实例部署会重复执行、且增加运维面）；
//   · 在「历史记录列表」与「概览统计」这两个必然被访问的入口上，顺带检查
//     停留在 `processing` 超过阈值的记录，按是否已有有效发票条目收敛终态；
//   · 收敛只写 `custom_metadata.extract_status`（与 `extract_error`），
//     不动 `invoices` / `parse_status` / `title`，因此对已落库数据零风险。
package service

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
)

// StaleProcessingThreshold 僵尸 processing 的超时阈值。
//
// 取 15 分钟：单次模型调用硬超时是 5 分钟（`invoiceExtractCallTimeout`），
// 正常提取链路最多「解析 + 1~2 次重试」；15 分钟足够覆盖正常长尾，
// 又不会让用户面对一个卡死状态等太久。
const StaleProcessingThreshold = 15 * time.Minute

// staleProcessingOutcome 判定僵尸 processing 应收敛到哪个终态。
//
// 判据：**是否已有有效发票条目**。
//   · 有 → success（数据已经落库，只是终态没写回，收敛为成功最贴近事实）；
//   · 无 → failed（确实什么都没提到，必须让用户看到失败并重试）。
//
// 抽成独立函数便于单测（`TestRound116_5StaleProcessingDecision`）。
func staleProcessingOutcome(invoiceCount int) string {
	if invoiceCount > 0 {
		return "success"
	}
	return "failed"
}

// staleProcessingReason 收敛为 failed 时写入的原因文案（面向用户，可读）。
const staleProcessingReason = "提取任务超时未返回（服务重启或请求中断），已自动标记失败，请重新提取"

// HealStaleProcessingInvoices 在读取发票列表/概览时惰性自愈僵尸 processing。
//
// 返回被修复的记录数。任何单条失败都只记 warn 并继续（自愈是尽力而为，
// 绝不能因为它自己出错而让列表接口整体失败）。
//
// 注意：本函数**不在读接口的同步路径上**。触发时机与冷却见
// `invoice_stale_heal_trigger.go` 的 `TriggerStaleProcessingHealAsync`。

// buildStaleProcessingProbeSQL 构造「僵尸 processing 探测」的轻量 SQL（第 116.6 轮）。
//
// 设计要点（每条都对应一次真实性能事故）：
//  ① **按条件过滤而不是全量遍历**：只让真正 `extract_status='processing'` 的行
//     进入结果集。实测该条件在全库 321 份文件中命中 0 行，SQL 耗时 < 30ms
//     （对比旧实现：把 321 份完整 custom_metadata 全拖回 Go 再逐条 JSON 解析）。
//  ② **带 updated_at 阈值**：只捞「停留超过 15 分钟」的，正常在途任务不会被误收敛。
//  ③ **LIMIT 上限**：即使出现批量卡死也不会一次捞出上千行，避免把自愈本身
//     变成新的慢查询。每轮最多处理 50 条，剩余留待下一轮。
//  ④ 只取**判定与改写所需的最小列**：id / updated_at / custom_metadata。
//     不取 description、不取 issues 等大字段（那是旧实现慢的另一个原因）。
//
// 返回的 SQL 与参数分离，便于单测直接断言「必须含 processing / updated_at / LIMIT」。
func buildStaleProcessingProbeSQL(kbID string, tenantID uint64, threshold time.Duration) (string, []any) {
	const sqlText = `
SELECT id::text AS id,
       updated_at,
       custom_metadata
FROM knowledges
WHERE deleted_at IS NULL
  AND knowledge_base_id = ?
  AND tenant_id = ?
  AND COALESCE(custom_metadata->>'kind', '') = 'invoice'
  AND COALESCE(custom_metadata->>'extract_status', '') = 'processing'
  AND updated_at < ?
ORDER BY updated_at ASC
LIMIT 50`
	// 阈值用「当前时间 - 阈值」直接比较，避免在 SQL 里做 interval 运算
	// （SQLite 方言不支持 interval，单测路径要兼容）。
	cutoff := time.Now().Add(-threshold)
	return sqlText, []any{kbID, tenantID, cutoff}
}

// HealStaleProcessingInvoices 自愈僵尸 processing（第 116.6 轮重写）。
//
// **彻底移出同步读路径**：本函数不再接收 `knowledges` 切片、也不再被
// `InvoiceOverviewStats` 的分页循环调用。它自己用一条带条件的轻量 SQL
// 精准命中卡死行，只对命中行做「单列 UPDATE」。
//
// 挂在 `InvoiceAnalyticsService` 而不是 `BusinessExtractService` 上，
// 因为后者没有 db 句柄（只有 repo 接口），而本逻辑需要「带条件的原生 SQL」
// 才能做到 < 30ms；用 repo 的通用分页接口无法下推 extract_status 条件。
//
// 调用方式（见 invoice_stale_heal_trigger.go）：概览接口**不等待**它，
// 而是丢进一个带冷却的后台 goroutine。首屏接口因此完全不受自愈影响。
//
// 返回被修复的记录数。任何单条失败都只记 warn 并继续。
func (s *InvoiceAnalyticsService) HealStaleProcessingInvoices(ctx context.Context, kbID string, tenantID uint64) int {
	if s.db == nil {
		return 0
	}
	sqlText, args := buildStaleProcessingProbeSQL(kbID, tenantID, StaleProcessingThreshold)
	var rows []struct {
		ID             string     `gorm:"column:id"`
		UpdatedAt      time.Time  `gorm:"column:updated_at"`
		CustomMetadata types.JSON `gorm:"column:custom_metadata"`
	}
	if err := s.db.WithContext(ctx).Raw(sqlText, args...).Scan(&rows).Error; err != nil {
		logger.Warnf(ctx, "[heal] stale processing probe failed (kb=%s): %v", kbID, err)
		return 0
	}
	if len(rows) == 0 {
		return 0
	}
	now := time.Now()
	healed := 0
	for _, row := range rows {
		var meta struct {
			Invoices []struct {
				InvoiceNo   string   `json:"invoice_no"`
				TotalAmount *float64 `json:"total_amount"`
			} `json:"invoices"`
		}
		if err := json.Unmarshal(row.CustomMetadata, &meta); err != nil {
			continue
		}
		// 统计「有效发票条目」：有金额或票号才算有效，空占位不算。
		valid := 0
		for _, inv := range meta.Invoices {
			if strings.TrimSpace(inv.InvoiceNo) != "" || (inv.TotalAmount != nil && *inv.TotalAmount > 0) {
				valid++
			}
		}
		outcome := staleProcessingOutcome(valid)

		// 只在 custom_metadata 上打补丁，其余字段原样保留。
		var raw map[string]interface{}
		if err := json.Unmarshal(row.CustomMetadata, &raw); err != nil {
			continue
		}
		raw["extract_status"] = outcome
		if outcome == "failed" {
			raw["extract_error"] = staleProcessingReason
		} else {
			delete(raw, "extract_error")
		}
		patch, err := json.Marshal(raw)
		if err != nil {
			continue
		}
		// 只 UPDATE 一列（custom_metadata），不读整行再写回 ——
		// 少一次跨公网往返（约 350ms），且不会被并发写入覆盖其他列。
		if err := s.db.WithContext(ctx).
			Table("knowledges").
			Where("id = ? AND tenant_id = ?", row.ID, tenantID).
			Update("custom_metadata", types.JSON(patch)).Error; err != nil {
			logger.Warnf(ctx, "[heal] stale processing patch failed (knowledge=%s): %v", row.ID, err)
			continue
		}
		logger.Infof(ctx,
			"[heal] stale processing healed: knowledge=%s status=processing→%s valid_invoices=%d idle=%s",
			row.ID, outcome, valid, now.Sub(row.UpdatedAt).Truncate(time.Minute))
		healed++
	}
	return healed
}
