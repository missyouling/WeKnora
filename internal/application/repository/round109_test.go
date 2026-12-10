package repository

import (
	"strings"
	"testing"
)

// TestRound109InvoiceDatePushdownPostgres 日期范围必须下推到 SQL（只取含该区间发票的文档）。
func TestRound109InvoiceDatePushdownPostgres(t *testing.T) {
	clause, args := InvoiceDatePushdownClause("postgres", "2026-11-09", "2026-12-09")
	if clause == "" {
		t.Fatal("Postgres 上必须生成下推条件")
	}
	if !strings.Contains(clause, "jsonb_array_elements") {
		t.Fatalf("必须展开 invoices 数组做存在性判定，实际：%s", clause)
	}
	if !strings.Contains(clause, "invoice_date") {
		t.Fatalf("必须按 invoice_date 过滤，实际：%s", clause)
	}
	if len(args) != 2 || args[0] != "2026-11-09" || args[1] != "2026-12-09" {
		t.Fatalf("参数必须是 [from, to]，实际 %v", args)
	}
}

// TestRound109InvoiceDatePushdownSingleSided 只给一端时只拼那一端。
func TestRound109InvoiceDatePushdownSingleSided(t *testing.T) {
	clause, args := InvoiceDatePushdownClause("postgres", "2026-11-09", "")
	if clause == "" || len(args) != 1 {
		t.Fatalf("单端也必须下推，实际 clause=%q args=%v", clause, args)
	}
	if strings.Contains(clause, "<=") {
		t.Fatalf("没有上界时不得出现 <= 条件：%s", clause)
	}
	clause2, args2 := InvoiceDatePushdownClause("postgres", "", "2026-12-09")
	if clause2 == "" || len(args2) != 1 || !strings.Contains(clause2, "<=") {
		t.Fatalf("仅上界时必须只出现 <= 条件，实际 %q %v", clause2, args2)
	}
}

// TestRound109InvoiceDatePushdownEmpty 无日期条件时绝不能生成任何子句（否则会静默丢行）。
func TestRound109InvoiceDatePushdownEmpty(t *testing.T) {
	for _, tc := range [][2]string{{"", ""}, {"  ", " "}} {
		clause, args := InvoiceDatePushdownClause("postgres", tc[0], tc[1])
		if clause != "" || len(args) != 0 {
			t.Fatalf("空日期不得下推，实际 clause=%q args=%v", clause, args)
		}
	}
}

// TestRound109InvoiceDatePushdownNonPostgres 非 Postgres（测试用 SQLite）必须跳过，
// 否则会拼出 SQLite 不认识的 jsonb 函数让整条查询报错。
func TestRound109InvoiceDatePushdownNonPostgres(t *testing.T) {
	clause, args := InvoiceDatePushdownClause("sqlite", "2026-11-09", "2026-12-09")
	if clause != "" || len(args) != 0 {
		t.Fatalf("SQLite 上不得下推，实际 clause=%q args=%v", clause, args)
	}
}
