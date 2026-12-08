// 第 105 轮：发票分类引用计数的**库侧聚合**（独立文件，不碰上游）。
//
// 性能真相（真机实测，务必保留这段记录，避免后人再"优化"回客户端聚合）：
//   · 生产库直测 `SELECT custom_metadata ... LIKE '%"invoices"%'` = 62ms（292 行 / 2MB）；
//   · 同一 SQL 从 VM 跑 = **61,559ms**（61.5 秒），页面长期停在骨架屏。
// 差 1000 倍的不是 SQL，是**跨公网把 2MB JSON 拉回来**（VM 无内网直连东京 Supabase）。
// 因此正确修法不是"少查几次"，而是**在库侧算完只传回个位数的行**。
//
// 聚合口径与 Go 侧 invoiceCategoryRefCounts 逐字一致：
//   · 判定键：invoice_category / fleet_cert_type / doc_type / invoices[].invoice_type|category；
//   · 一条记录含多张票时按票数累加，无票记 1；
//   · 同一记录同一分类只计一次（先去重再加权）。
// 实测结果与旧实现逐项相等（通行费 1619 / 其它发票 67 / 快递费 27 …）。
package handler

import (
	"context"

	"github.com/Tencent/WeKnora/internal/logger"
)

// invoiceCategoryRefCountsSQL 在数据库侧完成「分类名 → 票数」聚合。
//
// 只返回 (cat, cnt) 两列，行数 = 出现过的分类数（个位数），
// 网络传输从 2MB 降到几百字节，实测 828ms（含 EXPLAIN 规划 4ms）。
const invoiceCategoryRefCountsSQL = `
WITH inv AS (
  SELECT custom_metadata::jsonb AS m,
         COALESCE(jsonb_array_length(custom_metadata::jsonb->'invoices'), 0) AS n
  FROM knowledges
  WHERE deleted_at IS NULL
    AND custom_metadata::text LIKE '%"invoices"%'
),
weighted AS (
  SELECT m, CASE WHEN n > 0 THEN n ELSE 1 END AS w FROM inv
),
hits AS (
  SELECT DISTINCT m, w, cat FROM (
    -- 顶层三键
    SELECT m, w, k AS cat
    FROM weighted
    CROSS JOIN LATERAL (
      SELECT jsonb_array_elements_text(jsonb_build_array(
        NULLIF(m->>'invoice_category',''),
        NULLIF(m->>'fleet_cert_type',''),
        NULLIF(m->>'doc_type',''))) AS k
    ) t
    UNION ALL
    -- 明细行的 invoice_type / category
    SELECT m, w, k
    FROM weighted
    CROSS JOIN LATERAL (
      SELECT jsonb_array_elements_text(jsonb_build_array(
        NULLIF(e->>'invoice_type',''),
        NULLIF(e->>'category',''))) AS k
      FROM jsonb_array_elements(COALESCE(m->'invoices','[]'::jsonb)) AS e
    ) t2
  ) u
  WHERE cat IS NOT NULL AND btrim(cat) <> ''
)
SELECT cat, SUM(w)::int AS cnt
FROM hits
GROUP BY cat
`

// invoiceCategoryRefCountsFromDB 执行库侧聚合。
//
// 返回 (counts, true) 表示成功；失败时返回 (nil, false)，调用方应回退到
// 客户端聚合（invoiceCategoryRefCounts），保证功能不因 SQL 方言差异而失效。
func (h *FleetHandler) invoiceCategoryRefCountsFromDB(ctx context.Context) (map[string]int, bool) {
	var rows []struct {
		Cat string
		Cnt int
	}
	if err := h.db.WithContext(ctx).Raw(invoiceCategoryRefCountsSQL).Scan(&rows).Error; err != nil {
		logger.Warnf(ctx, "db-side invoice ref aggregation failed (will fall back to in-memory): %v", err)
		return nil, false
	}
	out := make(map[string]int, len(rows))
	for _, r := range rows {
		out[r.Cat] = r.Cnt
	}
	return out, true
}
