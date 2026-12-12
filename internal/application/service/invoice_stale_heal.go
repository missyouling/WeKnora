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
	"sync"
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
// staleHealCooldown 同一知识库的自愈冷却窗口。
//
// 为什么必须有：自愈挂在「概览统计」这个高频入口上，而概览接口在页面每次
// 刷新/轮询时都会被调用。若每次都全量遍历 + 逐条 JSON 解析，实测把 overview
// 从 1.5s 拖到 45~55s（真机实测），属于典型的「修复引入的性能事故」。
// 5 分钟窗口足够覆盖「用户发现状态条挂死后重进页面」的场景，
// 同时把常态请求的额外开销降到一次 map 查找。
const staleHealCooldown = 5 * time.Minute

// staleHealLastRun 记录每个知识库上次自愈的时间（进程内，单实例）。
var (
	staleHealMu      sync.Mutex
	staleHealLastRun = map[string]time.Time{}
)

func (s *BusinessExtractService) HealStaleProcessingInvoices(
	ctx context.Context, kbID string, tenantID uint64, knowledges []*types.Knowledge,
) int {
	if len(knowledges) == 0 {
		return 0
	}
	now := time.Now()
	// 冷却检查：同一 KB 在窗口内只扫一次。
	staleHealMu.Lock()
	if last, ok := staleHealLastRun[kbID]; ok && now.Sub(last) < staleHealCooldown {
		staleHealMu.Unlock()
		return 0
	}
	staleHealLastRun[kbID] = now
	staleHealMu.Unlock()
	healed := 0
	for _, k := range knowledges {
		if k == nil || len(k.CustomMetadata) == 0 {
			continue
		}
		// 只处理 kind=invoice 且 extract_status=processing 的记录。
		var meta struct {
			Kind          string `json:"kind"`
			ExtractStatus string `json:"extract_status"`
			Invoices      []struct {
				InvoiceNo   string   `json:"invoice_no"`
				TotalAmount *float64 `json:"total_amount"`
			} `json:"invoices"`
		}
		if err := json.Unmarshal(k.CustomMetadata, &meta); err != nil {
			continue
		}
		if meta.Kind != "invoice" || strings.TrimSpace(meta.ExtractStatus) != "processing" {
			continue
		}
		// 阈值判定：以 updated_at 为基准（写入 processing 时会更新该列）。
		if !k.UpdatedAt.IsZero() && now.Sub(k.UpdatedAt) < StaleProcessingThreshold {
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
		if err := json.Unmarshal(k.CustomMetadata, &raw); err != nil {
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
		// 用「读-改-写」整行更新（复用既有 repo 方法，不新增仓储接口）：
		// 只替换 CustomMetadata 一列，其余列原样带回。
		rec, err := s.repo.GetKnowledgeByID(ctx, tenantID, k.ID)
		if err != nil || rec == nil {
			logger.Warnf(ctx, "[heal] load for patch failed (knowledge=%s): %v", k.ID, err)
			continue
		}
		rec.CustomMetadata = types.JSON(patch)
		if err := s.repo.UpdateKnowledge(ctx, rec); err != nil {
			logger.Warnf(ctx, "[heal] stale processing patch failed (knowledge=%s): %v", k.ID, err)
			continue
		}
		logger.Infof(ctx,
			"[heal] stale processing healed: knowledge=%s status=processing→%s valid_invoices=%d idle=%s",
			k.ID, outcome, valid, now.Sub(k.UpdatedAt).Truncate(time.Minute))
		healed++
	}
	return healed
}
