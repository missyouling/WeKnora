// 第 105 轮门禁：普通失败重试与限流退避必须**严格分流**。
//
// 混用一套的后果（真机实证）：
//   · 限流被短重试轰炸 → 供应商配额打爆，整批文件全部 failed；
//   · 普通失败等 45s 才有第二次机会 → 用户看着「提取中」干等。
package service

import (
	"context"
	"errors"
	"testing"
	"time"
)

// stubTransientSleep 把真实睡眠替换成「只记录时长」，让测试瞬时完成。
func stubTransientSleep(t *testing.T) *[]time.Duration {
	t.Helper()
	var slept []time.Duration
	orig := extractTransientSleep
	extractTransientSleep = func(ctx context.Context, d time.Duration) error {
		slept = append(slept, d)
		return nil
	}
	t.Cleanup(func() { extractTransientSleep = orig })
	return &slept
}

// TestRound105TransientRetryThreeTimes 普通失败最多自动重试 3 次。
func TestRound105TransientRetryThreeTimes(t *testing.T) {
	slept := stubTransientSleep(t)
	calls := 0
	boom := errors.New("upstream 502 bad gateway")

	err, retries := RunWithTransientRetry(context.Background(), "test", func(context.Context) error {
		calls++
		return boom
	})

	if err == nil {
		t.Fatal("一直失败时必须返回错误（调用方据此落 failed 终态）")
	}
	// 首次 + 3 次重试 = 4 次调用
	if calls != 4 {
		t.Fatalf("普通失败应调用 1+3=4 次，实际 %d 次", calls)
	}
	if retries != maxExtractTransientRetries {
		t.Fatalf("retries 应为 %d，实际 %d", maxExtractTransientRetries, retries)
	}
	// 退避序列必须是 3s → 6s → 12s
	want := []time.Duration{3 * time.Second, 6 * time.Second, 12 * time.Second}
	if len(*slept) != len(want) {
		t.Fatalf("退避次数应为 %d，实际 %d（%v）", len(want), len(*slept), *slept)
	}
	for i, d := range want {
		if (*slept)[i] != d {
			t.Fatalf("第 %d 次退避应为 %s，实际 %s", i+1, d, (*slept)[i])
		}
	}
}

// TestRound105TransientRetrySucceedsOnSecondTry 第二次成功即停止，不浪费重试。
func TestRound105TransientRetrySucceedsOnSecondTry(t *testing.T) {
	stubTransientSleep(t)
	calls := 0
	err, retries := RunWithTransientRetry(context.Background(), "test", func(context.Context) error {
		calls++
		if calls == 2 {
			return nil
		}
		return errors.New("temporary json unmarshal error")
	})
	if err != nil {
		t.Fatalf("第二次成功后不应再返回错误，实际 %v", err)
	}
	if calls != 2 || retries != 1 {
		t.Fatalf("应在第 2 次成功（calls=2, retries=1），实际 calls=%d retries=%d", calls, retries)
	}
}

// TestRound105RateLimitSkipsTransientRetry 限流必须**立即停止**本层短重试。
//
// 这是本轮最关键的一条：429 走内层长冷却（30s 级），外层再叠 3s 短重试
// 会把限流打得更死（真机：配额被彻底打爆）。
func TestRound105RateLimitSkipsTransientRetry(t *testing.T) {
	slept := stubTransientSleep(t)
	calls := 0
	rateErr := errors.New("HTTP 429 too many requests: rate limit exceeded")

	err, retries := RunWithTransientRetry(context.Background(), "test", func(context.Context) error {
		calls++
		return rateErr
	})

	if !errors.Is(err, rateErr) {
		t.Fatalf("限流错误必须原样返回（交给内层长冷却），实际 %v", err)
	}
	if calls != 1 {
		t.Fatalf("限流时不得短重试，应只调用 1 次，实际 %d 次", calls)
	}
	if retries != 0 {
		t.Fatalf("限流时 retries 必须为 0，实际 %d", retries)
	}
	if len(*slept) != 0 {
		t.Fatalf("限流时不得做本层退避，实际睡了 %v", *slept)
	}
}

// TestRound105RateLimitChineseHints 中文限流文案同样识别（供应商常返回中文）。
func TestRound105RateLimitChineseHints(t *testing.T) {
	stubTransientSleep(t)
	calls := 0
	_, _ = RunWithTransientRetry(context.Background(), "test", func(context.Context) error {
		calls++
		return errors.New("请求频率超限，请稍后再试")
	})
	if calls != 1 {
		t.Fatalf("中文限流文案也必须走「不短重试」分支，实际调用 %d 次", calls)
	}
}

// TestRound105TransientRetryHonorsContextCancel ctx 取消后立即停止，不做无意义等待。
func TestRound105TransientRetryHonorsContextCancel(t *testing.T) {
	stubTransientSleep(t)
	ctx, cancel := context.WithCancel(context.Background())
	calls := 0
	_, _ = RunWithTransientRetry(ctx, "test", func(c context.Context) error {
		calls++
		if calls == 2 {
			cancel()
		}
		return errors.New("temporary failure")
	})
	if calls > 3 {
		t.Fatalf("ctx 取消后必须尽快停止，实际调用 %d 次", calls)
	}
}

// TestRound105TransientBackoffSequence 退避序列可被上层独立查询（供日志/前端展示）。
func TestRound105TransientBackoffSequence(t *testing.T) {
	cases := map[int]time.Duration{
		0: 3 * time.Second,
		1: 6 * time.Second,
		2: 12 * time.Second,
		9: 12 * time.Second, // 越界按上限
	}
	for in, want := range cases {
		if got := ExtractTransientBackoff(in); got != want {
			t.Fatalf("ExtractTransientBackoff(%d) 应为 %s，实际 %s", in, want, got)
		}
	}
}
