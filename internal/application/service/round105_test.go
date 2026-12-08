// 第 105 轮门禁：状态机互斥（重解析必须重置 extract_status）+ 分类锁补强。
//
// 事故形态（生产实证）：列表里同时出现「解析状态=解析中」与「提取状态=提取失败」。
// 根因：resetKnowledgeForReparse 只重置 parse_status 与 error_message，
// **没有动 custom_metadata 里的 extract_status** —— 上一轮的「提取失败」红字
// 就一直挂在新一轮解析旁边，用户以为「刚上传就失败了」。
package service

import (
	"encoding/json"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
)

// TestRound105ReparseResetsExtractStatus 重解析必须把 extract_status 打回 pending
// 并清空旧报错，否则「解析中 + 提取失败」并存。
func TestRound105ReparseResetsExtractStatus(t *testing.T) {
	// 上一轮留下的脏状态：提取失败 + 中文报错
	meta := types.JSON(`{"extract_status":"failed","extract_error":"模型调用超时",` +
		`"invoices":[{"invoice_no":"26507000000038233077"}],"invoice_category":"其它发票"}`)
	k := &types.Knowledge{
		ParseStatus:  types.ParseStatusCompleted,
		ErrorMessage: "",
		Metadata:     meta,
	}
	kb := &types.KnowledgeBase{}

	resetKnowledgeForReparse(k, kb)

	if k.ParseStatus != types.ParseStatusPending {
		t.Fatalf("parse_status 必须是 pending，实际 %v", k.ParseStatus)
	}
	// 关键断言：extract_status 必须被重置
	raw, _ := json.Marshal(k.Metadata)
	var m map[string]interface{}
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatalf("metadata 解析失败: %v", err)
	}
	if got := m["extract_status"]; got != "pending" {
		t.Fatalf("重解析后 extract_status 必须是 pending（否则「解析中+提取失败」并存），实际 %v", got)
	}
	if got := m["extract_error"]; got != "" {
		t.Fatalf("重解析后 extract_error 必须清空，实际 %v", got)
	}
	// 分类必须原样保留（用户上传时选的分类不能因重解析丢失）
	if got := m["invoice_category"]; got != "其它发票" {
		t.Fatalf("重解析不得丢失 invoice_category，实际 %v", got)
	}
}

// TestRound105ReparseKeepsInvoicesUntilReextract 重解析不得清空 invoices：
// 提取要等解析完成才跑，中间这段列表仍需展示上一次的票面数据。
func TestRound105ReparseKeepsInvoicesUntilReextract(t *testing.T) {
	meta := types.JSON(`{"extract_status":"success",` +
		`"invoices":[{"invoice_no":"26502000001019828281"}]}`)
	k := &types.Knowledge{ParseStatus: types.ParseStatusCompleted, Metadata: meta}
	resetKnowledgeForReparse(k, &types.KnowledgeBase{})

	raw, _ := json.Marshal(k.Metadata)
	var m map[string]interface{}
	_ = json.Unmarshal(raw, &m)
	arr, ok := m["invoices"].([]interface{})
	if !ok || len(arr) != 1 {
		t.Fatalf("重解析期间 invoices 必须保留（等解析完成后才被新结果覆盖），实际 %v", m["invoices"])
	}
}

// TestRound105ReparseOnEmptyMetadata 没有 metadata 时不得 panic（老数据/新建行）。
func TestRound105ReparseOnEmptyMetadata(t *testing.T) {
	k := &types.Knowledge{ParseStatus: types.ParseStatusCompleted}
	resetKnowledgeForReparse(k, &types.KnowledgeBase{})
	if k.ParseStatus != types.ParseStatusPending {
		t.Fatalf("空 metadata 也必须把 parse_status 置 pending")
	}
}
