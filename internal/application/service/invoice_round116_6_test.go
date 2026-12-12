package service

import (
	"strings"
	"testing"
)

// 第 116.6 轮：三项 P0 止血的单测。
//
// 本文件只锁「行为契约」，不测性能数字（性能由 VM 上的
// d116_6.mjs 与 curl 实测把关）：
//   ① buildExceptions 绝不输出「出现 1 次」这种自相矛盾的告警；
//   ② card_id 到子分类集合的映射（供 SQL IN 过滤）；
//   ③ 轻量僵尸 processing 探测的 SQL 语义（只命中真卡死行）。

// ---------------------------------------------------------------------------
// ① buildExceptions：严格 count >= 2
// ---------------------------------------------------------------------------

// TestRound116_6DuplicateNeverReportsOnce 锁死「出现 1 次」不再出现。
//
// 真实事故（Phase 1 取证）：库里有 4 个票号在全库仅出现 1 次，但
// `invoices[].duplicate` 被历史流程打了 true，旧实现只判 `r.Duplicate`
// 就认定重复，于是输出「票号 xxx 出现 1 次，疑似重复入账」——
// 提示语自己就证明了这不是重复。
func TestRound116_6DuplicateNeverReportsOnce(t *testing.T) {
	// 单条记录，票号唯一，但带历史 duplicate 标记。
	cur := []invoiceFlatRow{
		{
			KnowledgeID: "k1", Title: "a.pdf", InvoiceNo: "26502000001704831166",
			InvoiceDate: "2026-08-25", TotalAmount: 8745, Duplicate: true,
		},
	}
	items, counts := buildExceptions(cur, cur)

	if counts.Duplicate != 0 {
		t.Fatalf("单次出现的票号不得计入重复：counts.Duplicate=%d", counts.Duplicate)
	}
	for _, it := range items {
		if it.Kind != "duplicate" {
			continue
		}
		t.Fatalf("单次出现的票号不得产生 duplicate 项：%+v", it)
	}
	// 兜底：任何条目的 Reason 都不允许出现「出现 1 次」。
	for _, it := range items {
		if strings.Contains(it.Reason, "出现 1 次") {
			t.Fatalf("不得输出「出现 1 次」：%s", it.Reason)
		}
	}
}

// TestRound116_6DuplicateReportsExactCount 锁死「出现 N 次」与实际命中条数一致。
func TestRound116_6DuplicateReportsExactCount(t *testing.T) {
	cur := []invoiceFlatRow{
		{KnowledgeID: "k1", Title: "a.pdf", InvoiceNo: "25502000000054142968", InvoiceDate: "2025-05-22", TotalAmount: 8745, Duplicate: true},
		{KnowledgeID: "k2", Title: "b.pdf", InvoiceNo: "25502000000054142968", InvoiceDate: "2025-05-22", TotalAmount: 8745, Duplicate: true},
		{KnowledgeID: "k3", Title: "c.pdf", InvoiceNo: "25502000000054142968", InvoiceDate: "2025-05-22", TotalAmount: 8745},
	}
	items, counts := buildExceptions(cur, cur)

	if counts.Duplicate != 1 {
		t.Fatalf("同票号 3 条应只产出 1 条重复告警：counts.Duplicate=%d", counts.Duplicate)
	}
	var dup *InvoiceExceptionItem
	for i := range items {
		if items[i].Kind == "duplicate" {
			dup = &items[i]
			break
		}
	}
	if dup == nil {
		t.Fatal("同票号 3 条必须产出 duplicate 告警")
	}
	if !strings.Contains(dup.Reason, "出现 3 次") {
		t.Fatalf("文案次数必须与实际命中条数一致（期望「出现 3 次」）：%s", dup.Reason)
	}
}

// TestRound116_6DuplicateIgnoresEmptyInvoiceNo 空票号不参与重复判定。
func TestRound116_6DuplicateIgnoresEmptyInvoiceNo(t *testing.T) {
	cur := []invoiceFlatRow{
		{KnowledgeID: "k1", Title: "a.pdf", InvoiceNo: "", InvoiceDate: "2026-01-01", TotalAmount: 100, Duplicate: true},
		{KnowledgeID: "k2", Title: "b.pdf", InvoiceNo: "", InvoiceDate: "2026-01-02", TotalAmount: 200, Duplicate: true},
	}
	_, counts := buildExceptions(cur, cur)
	if counts.Duplicate != 0 {
		t.Fatalf("空票号不得计入重复：%d", counts.Duplicate)
	}
}

// ---------------------------------------------------------------------------
// ② card_id → 子分类集合
// ---------------------------------------------------------------------------

// TestRound116_6CardCategorySet 锁死卡片 id 到子分类名集合的映射契约。
//
// 背景（真机取证）：`custom_metadata.fleet_cert_type` 存的是**分类名**
// （如「通行费发票」），不是卡片 key（`invoice-card-toll`）。旧实现拿
// card_id 直接与该列等值比较 → 全空。现在改为「先把 card_id 解析成该卡片
// 下属启用子分类名集合，再用 IN (...) 过滤」。
func TestRound116_6CardCategorySet(t *testing.T) {
	cards := []InvoiceAnalyticsCard{
		{Key: "invoice-card-energy", Label: "能耗发票", Tabs: []string{"电费发票", "水费发票", "气费发票", "油费发票"}},
		{Key: "invoice-card-toll", Label: "通行费发票", Tabs: []string{"通行费发票"}},
		{Key: "invoice-card-misc", Label: "其它票据", Tabs: []string{"办公费", "快递费", "电话费"}},
	}

	got := invoiceCardCategorySet(cards, "invoice-card-energy")
	want := []string{"电费发票", "水费发票", "气费发票", "油费发票"}
	if len(got) != len(want) {
		t.Fatalf("能耗卡应解析出 %d 个子分类，实得 %v", len(want), got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("能耗卡子分类顺序/内容不符：want=%v got=%v", want, got)
		}
	}

	// 单子分类卡片
	toll := invoiceCardCategorySet(cards, "invoice-card-toll")
	if len(toll) != 1 || toll[0] != "通行费发票" {
		t.Fatalf("通行费卡应只解析出「通行费发票」，实得 %v", toll)
	}

	// 未知卡片 → 空集合（调用方据此不加 IN 过滤，退化为全局）
	if s := invoiceCardCategorySet(cards, "invoice-card-nope"); len(s) != 0 {
		t.Fatalf("未知卡片应返回空集合，实得 %v", s)
	}

	// 也接受直接传分类名（前端历史上可能传过分类名）：
	// 命中 label 时返回该卡片全部子分类。
	byLabel := invoiceCardCategorySet(cards, "能耗发票")
	if len(byLabel) != 4 {
		t.Fatalf("按 label 解析应得到 4 个子分类，实得 %v", byLabel)
	}
}

// TestRound116_6CardCategorySetDedupAndTrim 去重与去空白。
func TestRound116_6CardCategorySetDedupAndTrim(t *testing.T) {
	cards := []InvoiceAnalyticsCard{
		{Key: "c1", Label: "L1", Tabs: []string{" 甲 ", "甲", "", "乙"}},
	}
	got := invoiceCardCategorySet(cards, "c1")
	if len(got) != 2 {
		t.Fatalf("应去重去空后剩 2 个，实得 %v", got)
	}
	if got[0] != "甲" || got[1] != "乙" {
		t.Fatalf("应保持顺序并去除首尾空白，实得 %v", got)
	}
}

// ---------------------------------------------------------------------------
// ③ 轻量僵尸 processing 探测
// ---------------------------------------------------------------------------

// TestRound116_6StaleProbeSQLIsLightweight 锁死「自愈不再走全量遍历」。
//
// 旧实现把自愈挂在 overview 的分页循环里，对每页 1000 条完整记录逐条
// JSON 解析，再对命中行做 GetKnowledgeByID + UpdateKnowledge（两次跨公网
// 往返）。新实现必须只用一条带条件的 SQL 精准命中，且不接收 knowledges 切片。
func TestRound116_6StaleProbeSQLIsLightweight(t *testing.T) {
	sqlText, args := buildStaleProcessingProbeSQL("kb-1", 10000, StaleProcessingThreshold)
	if !strings.Contains(sqlText, "extract_status") {
		t.Fatalf("探测 SQL 必须按 extract_status 过滤：%s", sqlText)
	}
	if !strings.Contains(sqlText, "processing") {
		t.Fatalf("探测 SQL 必须命中 processing：%s", sqlText)
	}
	// 必须有 updated_at 阈值条件（否则会把刚进 processing 的正常任务也收敛）
	if !strings.Contains(sqlText, "updated_at") {
		t.Fatalf("探测 SQL 必须带 updated_at 阈值：%s", sqlText)
	}
	// 必须是 LIMIT 限制的轻量查询
	if !strings.Contains(strings.ToUpper(sqlText), "LIMIT") {
		t.Fatalf("探测 SQL 必须有 LIMIT 上限：%s", sqlText)
	}
	if len(args) < 3 {
		t.Fatalf("探测 SQL 应绑定 kbID / tenantID / 阈值三个以上参数，实得 %v", args)
	}
}

// TestRound116_6StaleOutcomeDecision 收敛终态判定不变（回归保护）。
func TestRound116_6StaleOutcomeDecision(t *testing.T) {
	if got := staleProcessingOutcome(2); got != "success" {
		t.Fatalf("有有效发票应收敛为 success，实得 %s", got)
	}
	if got := staleProcessingOutcome(0); got != "failed" {
		t.Fatalf("无有效发票应收敛为 failed，实得 %s", got)
	}
}
