// 僵尸 processing 自愈的**后台触发**（第 116.6 轮）。
//
// 为什么必须和「自愈逻辑」分成两个文件：
//   116.5 轮把自愈直接写在 `InvoiceOverviewStats` 的分页循环里，于是
//   每页 1000 条完整记录都要逐条 JSON 解析 —— 实测把 overview 从 1.5s
//   拖到 26~36s，首屏卡片计数卡死在 `--`，列表报「加载超时」。
//
// 本轮的分层：
//   · `invoice_stale_heal.go`  只放「探测 SQL + 收敛逻辑」，纯函数化、可单测；
//   · 本文件只放「何时触发」——带冷却的后台 goroutine，**绝不让读接口等它**。
//
// 触发时机选在概览统计入口（页面必访），但采用 fire-and-forget：
// 请求线程只做一次 map 查找 + `go func()`，开销可忽略（微秒级）。
package service

import (
	"context"
	"sync"
	"time"

	"github.com/Tencent/WeKnora/internal/logger"
)

// staleHealCooldown 同一知识库的自愈冷却窗口。
//
// 5 分钟足够覆盖「用户发现状态条挂死后重进页面」的场景，
// 同时把常态请求的额外开销降到一次 map 查找。
const staleHealCooldown = 5 * time.Minute

var (
	staleHealMu      sync.Mutex
	staleHealLastRun = map[string]time.Time{}
	// staleHealInflight 防止同一 KB 并发起多个后台自愈（冷却已能挡住，
	// 这里是双保险：极端情况下两个请求同时通过冷却检查也只跑一个）。
	staleHealInflight = map[string]struct{}{}
)

// TriggerStaleProcessingHealAsync 异步触发一次僵尸 processing 自愈。
//
// 语义保证：
//   · **永不阻塞调用方**：全部工作在一个独立 goroutine 里；
//   · **同一 KB 冷却期内只跑一次**：避免轮询把后台任务打成风暴；
//   · **失败静默**：自愈是尽力而为，绝不能因为自己出错而影响任何接口。
//
// 调用点只应是「页面必访的读接口」（当前是 overview），且**不要**在
// 事务内或持有连接时调用。
func (s *InvoiceAnalyticsService) TriggerStaleProcessingHealAsync(kbID string, tenantID uint64) {
	if s == nil || s.db == nil || kbID == "" {
		return
	}
	now := time.Now()
	staleHealMu.Lock()
	if last, ok := staleHealLastRun[kbID]; ok && now.Sub(last) < staleHealCooldown {
		staleHealMu.Unlock()
		return
	}
	if _, running := staleHealInflight[kbID]; running {
		staleHealMu.Unlock()
		return
	}
	staleHealLastRun[kbID] = now
	staleHealInflight[kbID] = struct{}{}
	staleHealMu.Unlock()

	go func() {
		defer func() {
			staleHealMu.Lock()
			delete(staleHealInflight, kbID)
			staleHealMu.Unlock()
			// 兜底：后台 goroutine 里的 panic 绝不能冒泡到进程级。
			if r := recover(); r != nil {
				logger.Warnf(context.Background(), "[heal] background heal panic recovered (kb=%s): %v", kbID, r)
			}
		}()
		// 独立 context：请求结束后自愈仍应完成（否则用户切页就白跑）。
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		if n := s.HealStaleProcessingInvoices(ctx, kbID, tenantID); n > 0 {
			logger.Infof(ctx, "[heal] background heal finished: kb=%s healed=%d", kbID, n)
		}
	}()
}
