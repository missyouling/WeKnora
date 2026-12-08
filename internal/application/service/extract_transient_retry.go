// 第 105 轮：提取任务的**普通失败自动重试**策略（独立文件，不碰上游）。
//
// 与 extract_rate_limit.go 的分工必须说清楚，否则两套重试会互相打架：
//
//	| 维度 | 本文件（普通失败） | extract_rate_limit.go（限流） |
//	|---|---|---|
//	| 触发条件 | 非限流的技术性失败（网络抖动、JSON 解析异常、供应商 5xx） | HTTP 429 / 1302 / rate limit / 限流 |
//	| 重试次数 | 最多 3 次 | 最多 6 次（不占本文件的次数） |
//	| 退避序列 | 3s → 6s → 12s | 3/6/12/24/45/45s + 抖动 |
//	| 位置 | 提取任务外层（整份失败后重跑） | 单次模型调用内层（原地重发同一策略） |
//
// 为什么必须分两套：限流是「供应商让你慢一点」，密集重试只会把配额打得更死
// （真机实测：10 页文件补提 16 页直接把供应商配额打爆）；而普通失败是
// 「这一次运气不好」，短间隔重试就能自愈。若混用一套，要么限流被轰炸，
// 要么普通失败等 45 秒才有第二次机会。
package service

import (
	"context"
	"time"

	"github.com/Tencent/WeKnora/internal/logger"
)

const (
	// maxExtractTransientRetries 普通失败的最大自动重试次数（不含首次尝试）。
	maxExtractTransientRetries = 3
	// extractTransientBaseDelay 首次退避基数：3s → 6s → 12s（指数翻倍）。
	extractTransientBaseDelay = 3 * time.Second
)

// extractTransientSleep 退避睡眠（测试可替换为记录型桩函数，避免真等 21 秒）。
var extractTransientSleep = func(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return nil
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

// ExtractTransientBackoff 返回第 attempt 次（0 基）普通失败重试的退避时长。
// 序列：3s、6s、12s（attempt 越界时按上限 12s 处理）。
func ExtractTransientBackoff(attempt int) time.Duration {
	if attempt < 0 {
		attempt = 0
	}
	if attempt >= maxExtractTransientRetries {
		attempt = maxExtractTransientRetries - 1
	}
	return extractTransientBaseDelay << attempt
}

// MaxExtractTransientRetries 暴露重试上限（供测试与上层日志使用）。
func MaxExtractTransientRetries() int { return maxExtractTransientRetries }

// RunWithTransientRetry 在**普通失败**时按 3s→6s→12s 重试 fn，最多 3 次。
//
// 铁律（与限流分流）：
//   - fn 返回的 err 若被 IsExtractRateLimitError 判定为限流 → **立即停止本层重试**
//     并原样返回。限流的长冷却由内层 sleepRateLimitBackoff 负责（30s 级），
//     本层再叠 3s 短重试只会把 429 打得更密，正是真机事故的成因。
//   - ctx 取消 → 立即返回 ctx.Err()，不做无意义等待。
//   - 全部重试耗尽 → 返回最后一次的错误（调用方据此落 failed 终态）。
//
// 返回值 second 为实际消耗的重试次数（0 表示首次即成功），供日志与状态展示。
func RunWithTransientRetry(
	ctx context.Context,
	label string,
	fn func(ctx context.Context) error,
) (err error, retries int) {
	for attempt := 0; ; attempt++ {
		err = fn(ctx)
		if err == nil {
			return nil, attempt
		}
		if ctx.Err() != nil {
			return ctx.Err(), attempt
		}
		// 限流：交给内层长冷却机制，本层绝不叠加短重试
		if IsExtractRateLimitError(err) {
			logger.Warnf(ctx, "%s: rate limited, delegating to long cooldown (no short retry): %v", label, err)
			return err, attempt
		}
		if attempt >= maxExtractTransientRetries {
			logger.Warnf(ctx, "%s: exhausted %d transient retries, last error: %v", label, maxExtractTransientRetries, err)
			return err, attempt
		}
		delay := ExtractTransientBackoff(attempt)
		logger.Warnf(ctx, "%s: transient failure (attempt %d/%d), retrying in %s: %v",
			label, attempt+1, maxExtractTransientRetries, delay, err)
		if serr := extractTransientSleep(ctx, delay); serr != nil {
			return serr, attempt
		}
	}
}
