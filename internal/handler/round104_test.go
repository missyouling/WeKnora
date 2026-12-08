// 第 104 轮门禁：历史记录 scope 必须能保存提取配置（不再 400）。
//
// 前端「历史记录设置 → 高级模式 → 恢复默认模板 → 保存」走的 scope 是
// `invoice-history`。读取路径（isBusinessCategoryScope / businessScopes）早已放行，
// 但写入侧的 validateExtractScope 白名单漏了它 —— 表现为「能读到旧配置、一保存就
// 400 scope 必须是 …」，用户改的规则与高级 Prompt 全部丢失且重启不可恢复。
package handler

import (
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
)

// TestRound104ExtractScopeAcceptsInvoiceHistory 历史记录 scope 必须通过写入侧校验。
func TestRound104ExtractScopeAcceptsInvoiceHistory(t *testing.T) {
	if !validateExtractScope("invoice-history") {
		t.Fatal("invoice-history 必须是合法 scope：历史记录设置的提取规则与高级 Prompt " +
			"保存走它，漏放行会让保存直接 400、用户配置全部丢失")
	}
	// 既有 scope 不得回归
	for _, s := range []string{
		types.FleetCategoryScopeVehicle, types.FleetCategoryScopeDriver,
		types.FleetCategoryScopeMaintain, types.FleetCategoryScopeInvoice,
		"contract", "regulation", "award_punish", EnergyScope,
	} {
		if !validateExtractScope(s) {
			t.Fatalf("既有 scope %q 不得被移除", s)
		}
	}
	// 未知 scope 仍必须拒绝（不能放宽成「什么都收」）
	for _, s := range []string{"unknown", "invoice_history", "INVOICE", "invoice-history "} {
		if validateExtractScope(s) {
			t.Fatalf("非法 scope %q 不得通过校验", s)
		}
	}
}

// TestRound104InvoiceHistoryScopeIsBusinessScope 读写两条路径必须对 invoice-history 一致。
//
// 事故根因就是「读放行、写不放行」的口径分裂。这里把两处一起锁死，
// 以后再加 scope 时若只改一处，本用例立刻红灯。
func TestRound104InvoiceHistoryScopeIsBusinessScope(t *testing.T) {
	const scope = "invoice-history"
	if !isBusinessCategoryScope(scope) {
		t.Fatal("读取路径必须把 invoice-history 视为业务 scope")
	}
	if !validateExtractScope(scope) {
		t.Fatal("写入路径必须接受 invoice-history，否则读写口径分裂")
	}
}
