package repository

import "strings"

// InvoiceDatePushdownClause 把发票开票日期范围下推到 SQL（第 109 轮）。
//
// 背景：`ListInvoiceRecords` 原本把知识库下**全部**文档的 custom_metadata 拉回
// 内存再按发票逐条筛日期。近一月区间真实只命中十几份文档，却要先搬回整个知识库
// （200+ 份、含 issues/drawer 等大字段），跨区 Supabase 下这就是数秒到数十秒的
// 差距 —— 也是 `/invoices` 偶发 500 的直接来源（连接被长查询占满 → 后续请求排队）。
//
// 语义等价性：内存过滤对「开票日期不在区间内」的记录一律丢弃，包括那些只能产出
// 文件级占位行的文档（占位行 InvoiceDate 为空）。因此 SQL 侧只要保留
// 「存在一张开票日期落在区间的发票」的文档，最终输出与全量拉取后过滤**逐行一致**，
// 不会丢任何本应出现的记录。
//
// 方言差异：`jsonb_array_elements` 只有 Postgres 有；单测用的 SQLite 直接跳过下推
// （退回内存过滤，结果仍等价，只是慢）。
func InvoiceDatePushdownClause(dialect, from, to string) (string, []any) {
	if !strings.EqualFold(strings.TrimSpace(dialect), "postgres") {
		return "", nil
	}
	from, to = strings.TrimSpace(from), strings.TrimSpace(to)
	if from == "" && to == "" {
		return "", nil
	}
	conds := []string{
		// 空日期不是合法开票日期，一律不参与区间命中。
		"COALESCE(inv->>'invoice_date', '') <> ''",
	}
	args := make([]any, 0, 2)
	if from != "" {
		conds = append(conds, "COALESCE(inv->>'invoice_date', '') >= ?")
		args = append(args, from)
	}
	if to != "" {
		conds = append(conds, "COALESCE(inv->>'invoice_date', '') <= ?")
		args = append(args, to)
	}
	clause := "EXISTS (SELECT 1 FROM jsonb_array_elements(" +
		"COALESCE(custom_metadata->'invoices', '[]'::jsonb)) AS inv WHERE " +
		strings.Join(conds, " AND ") + ")"
	return clause, args
}
