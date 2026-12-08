// 第 105 轮门禁（handler 侧）：分类锁的权威链必须「请求优先、库值兜底」。
//
// 事故形态：前端排队任务读响应式分类导致串桶，部分请求 cert_type 落成「办公费」。
// 后端要保证两件事同时成立：
//   ① 用户主动改分类（请求带值）必须生效，不被库值覆盖；
//   ② 请求未带值时必须回退库中权威分类，绝不落成空/默认。
//
// 本测试直接验证生产代码真正调用的那个函数（service.ResolveInvoiceCertType），
// 不另造包装，避免「测试绿了但生产走的是另一条分支」。
package handler

import (
	"testing"

	"github.com/Tencent/WeKnora/internal/application/service"
	"github.com/Tencent/WeKnora/internal/types"
)

// TestRound105CertTypeFallsBackToMeta 请求没带 cert_type 时回退库中权威分类。
func TestRound105CertTypeFallsBackToMeta(t *testing.T) {
	meta := types.JSON(`{"invoice_category":"其它发票","fleet_cert_type":"其它发票"}`)
	got := service.ResolveInvoiceCertType("", meta)
	if got != "其它发票" {
		t.Fatalf("请求未带 cert_type 时必须回退库中 invoice_category，实际 %q", got)
	}
}

// TestRound105CertTypeRequestWins 用户主动改分类（请求带值）必须生效，不被库值覆盖。
func TestRound105CertTypeRequestWins(t *testing.T) {
	meta := types.JSON(`{"invoice_category":"其它发票"}`)
	got := service.ResolveInvoiceCertType("办公费", meta)
	if got != "办公费" {
		t.Fatalf("请求显式带了分类时必须以请求为准（人工改分类要生效），实际 %q", got)
	}
}

// TestRound105CertTypeLegacyFieldFallback 老数据只有 fleet_cert_type 时也要能读到。
func TestRound105CertTypeLegacyFieldFallback(t *testing.T) {
	meta := types.JSON(`{"fleet_cert_type":"通行费发票"}`)
	got := service.ResolveInvoiceCertType("", meta)
	if got != "通行费发票" {
		t.Fatalf("只有 fleet_cert_type 的老数据必须能回退，实际 %q", got)
	}
}

// TestRound105CertTypeAllEmpty 全空时返回空串（由调用方决定是否报错），不得 panic。
func TestRound105CertTypeAllEmpty(t *testing.T) {
	if got := service.ResolveInvoiceCertType("", nil); got != "" {
		t.Fatalf("全空必须返回空串，实际 %q", got)
	}
}

// TestRound105CertTypeIgnoresBrokenMeta metadata 损坏时不得 panic，回退到请求值。
func TestRound105CertTypeIgnoresBrokenMeta(t *testing.T) {
	got := service.ResolveInvoiceCertType("水费发票", types.JSON(`{not json`))
	if got != "水费发票" {
		t.Fatalf("metadata 损坏时必须仍以请求值为准，实际 %q", got)
	}
}

// TestRound105ExtractBlockedWhileParsing 解析未完成时必须挡住提取，且**不得**落 failed。
//
// 事故形态：列表里「解析中 + 提取失败」并存。除了重解析没重置 extract_status，
// 另一条路径是「解析还没完成就发起了提取」→ 提取拿不到 chunk → 落 failed。
// 这条守卫保证提取只在 parse_status=completed 时才被允许。
func TestRound105ExtractBlockedWhileParsing(t *testing.T) {
	for _, st := range []string{
		"pending", "processing", "finalizing", "deleting",
	} {
		if !businessExtractionInProgress(st) {
			t.Fatalf("parse_status=%q 时必须挡住提取（否则会拿不到 chunk 而落 failed）", st)
		}
	}
	// 终态必须放行
	for _, st := range []string{"completed", "failed", "cancelled", ""} {
		if businessExtractionInProgress(st) {
			t.Fatalf("parse_status=%q 时应放行提取", st)
		}
	}
}
