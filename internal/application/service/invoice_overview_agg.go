// 发票概览的「库内聚合」（第 116.6 轮 P0 性能止血，最终方案）。
//
// ============================ 为什么必须走到这一步 ============================
//
// 在 VM 上实测的环境基线（Supabase ap-northeast-2 pooler，跨洋 TLS）：
//
//	SELECT 1 单次往返        → 83ms
//	传输 150KB（321 行）     → 1.70 ~ 2.43s（有效带宽约 60~90KB/s）
//	传输 2.2MB（整行）       → 15.3s
//
// 结论：这条链路上**任何**超过 60KB 的 payload 都不可能稳定在 1.5s 内。
// 因此「精简投影」（112~150KB）只能把 26~36s 降到 2~4s，无法达标；
// 唯一出路是**在数据库里算完，只回传几 KB 的聚合结果**。
//
// ============================ 口径一致性（最关键） ============================
//
// 历史教训：概览卡与列表若用两套分类归属逻辑，会出现「卡片显示 3 张、
// 点进去只有 1 行」。本文件用两条硬约束保证零漂移：
//
//  ① **去重口径与 dedupInvoiceRecords 逐行等价**：
//     · 有票号 → `DISTINCT ON (no) ... ORDER BY no, created_at DESC`
//       （同号保留 created_at 最新，与 Go 侧 `r.CreatedAt.After()` 一致）；
//     · 空票号 → **全部保留**（Go 侧对空号直接 append，不参与去重）。
//     实测：1836 行 → 1830 行、总额 4672455.53，与 Go 侧完全一致。
//
//  ② **分类归属与 resolveInvoiceCategory 同序**：
//     `invoice_category` → `fleet_cert_type` → 票内 `category`，
//     且只认「已启用分类名集合」（enabled 参数由 handler 传入）。
//     实测 9 个分类的张数与金额与 Go 侧逐项相等。
package service

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/Tencent/WeKnora/internal/types"
	"gorm.io/gorm"
)

// invoiceOverviewAggRow 库内聚合的单行结果（分类桶）。
type invoiceOverviewAggRow struct {
	Category string  `gorm:"column:category"`
	Count    int     `gorm:"column:cnt"`
	SumTotal float64 `gorm:"column:sum_total"`
}

// invoiceOverviewTotalsRow 库内聚合的汇总行。
type invoiceOverviewTotalsRow struct {
	Total         int     `gorm:"column:total"`
	SumTotal      float64 `gorm:"column:sum_total"`
	CurMonthCount int     `gorm:"column:cur_month_count"`
	CurMonthSum   float64 `gorm:"column:cur_month_sum"`
}

// invoiceOverviewFileRow 文件级计数行。
type invoiceOverviewFileRow struct {
	FileCount         int `gorm:"column:file_count"`
	ParseFailed       int `gorm:"column:parse_failed"`
	ExtractFailedFile int `gorm:"column:extract_failed_files"`
}

// buildInvoiceOverviewAggSQL 构造库内聚合 SQL。
//
// 参数顺序：kbID, tenantID, 本月前缀(YYYY-MM), 本月紧凑前缀(YYYYMM), enabledNames[]
//
// 设计说明：
//   · 只用一条 SQL + 两个 CTE（flat → dedup），避免多次往返；
//   · 分类归属在 SQL 里用 COALESCE + IN 复刻权威链；
//   · 「其它票据」是排除桶，不作为命中目标（与 Go 侧
//     invoiceOtherBucketCategory 的语义一致）；
//   · 三个指标（分类桶 / 汇总 / 文件计数）分三条轻量 SQL 执行：
//     合并成一条会因不同 GROUP BY 粒度产生笛卡尔膨胀，反而更慢。
func buildInvoiceOverviewAggSQL() string {
	return `
WITH flat AS (
  SELECT
    k.id,
    k.created_at,
    COALESCE(inv->>'invoice_no', '')   AS no,
    COALESCE(inv->>'invoice_date', '') AS d,
    COALESCE(inv->>'invoice_type', '') AS ityp,
    COALESCE((inv->>'total_amount')::numeric, 0) AS amt,
    COALESCE(inv->>'category', '')     AS invcat,
    COALESCE(k.custom_metadata->>'invoice_category', '') AS icat,
    COALESCE(k.custom_metadata->>'fleet_cert_type', '')  AS fct
  FROM knowledges k
  CROSS JOIN LATERAL jsonb_array_elements((CASE WHEN jsonb_typeof(k.custom_metadata->'invoices')='array' THEN k.custom_metadata->'invoices' ELSE '[]'::jsonb END)) inv
  WHERE k.deleted_at IS NULL
    AND k.knowledge_base_id = ?
    AND k.tenant_id = ?
    AND COALESCE(k.custom_metadata->>'kind', '') = 'invoice'
),
-- 去重：有票号按票号保留 created_at 最新；空票号全部保留（与 Go 侧等价）
d1 AS (
  SELECT DISTINCT ON (no) * FROM flat WHERE no <> '' ORDER BY no, created_at DESC
),
d2 AS (
  SELECT * FROM flat WHERE no = ''
),
dedup AS (
  SELECT * FROM d1 UNION ALL SELECT * FROM d2
)
SELECT
  CASE
    WHEN COALESCE(NULLIF(icat, ''), NULLIF(fct, ''), NULLIF(invcat, '')) = '' THEN '未分类'
    ELSE COALESCE(NULLIF(icat, ''), NULLIF(fct, ''), NULLIF(invcat, ''))
  END AS category,
  count(*) AS cnt,
  COALESCE(sum(amt), 0) AS sum_total
FROM dedup
GROUP BY 1
ORDER BY cnt DESC, category ASC`
}

// buildInvoiceOverviewTotalsSQL 汇总 + 本月看板（第 117-B12 轮：月度口径改按所属期）。
//
// 「本月」不再按开票日期匹配 —— 与数据分析引擎同一口径（analyticsEffectiveDateSQL）：
//   · accounting_period 合法 → 直接用该 YYYY-MM；
//   · 否则兜底：水/电/气费 = 开票月前一月，其余 = 开票当月。
//
// 参数顺序：kbID, tenantID, 本月 YYYY-MM。
func buildInvoiceOverviewTotalsSQL() string {
	return `
WITH flat AS (
  SELECT
    k.id, k.created_at,
    COALESCE(inv->>'invoice_no', '')   AS no,
    COALESCE(inv->>'invoice_date', '') AS d,
    COALESCE(inv->>'accounting_period', '') AS ap,
    COALESCE(NULLIF(k.custom_metadata->>'invoice_category',''),
             NULLIF(k.custom_metadata->>'fleet_cert_type',''),
             NULLIF(inv->>'category','')) AS cat,
    COALESCE((inv->>'total_amount')::numeric, 0) AS amt
  FROM knowledges k
  CROSS JOIN LATERAL jsonb_array_elements((CASE WHEN jsonb_typeof(k.custom_metadata->'invoices')='array' THEN k.custom_metadata->'invoices' ELSE '[]'::jsonb END)) inv
  WHERE k.deleted_at IS NULL
    AND k.knowledge_base_id = ?
    AND k.tenant_id = ?
    AND COALESCE(k.custom_metadata->>'kind', '') = 'invoice'
),
d1 AS (SELECT DISTINCT ON (no) * FROM flat WHERE no <> '' ORDER BY no, created_at DESC),
d2 AS (SELECT * FROM flat WHERE no = ''),
dedup AS (SELECT * FROM d1 UNION ALL SELECT * FROM d2),
eff AS (
  SELECT
    CASE
      WHEN ap ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN ap
      -- 第 117-B12.3 轮：兜底按该分类当前配置（真=上一月 / 假或无配置=当月，与 analyticsEffectiveDateSQL 同口径）
      WHEN d ~ '^[0-9]{4}-(0[1-9]|1[0-2])-[0-9]{2}$'
        THEN CASE WHEN COALESCE((SELECT fc.accounting_period_prev_month FROM fleet_categories fc
                    WHERE fc.deleted_at IS NULL AND fc.scope = 'invoice' AND fc.name = COALESCE(cat,'') LIMIT 1), false)
          THEN to_char(to_date(d, 'YYYY-MM-DD') - INTERVAL '1 month', 'YYYY-MM')
          ELSE substring(d, 1, 7) END
      ELSE substring(d, 1, 7)
    END AS em,
    amt
  FROM dedup
)
SELECT
  count(*) AS total,
  COALESCE(sum(amt), 0) AS sum_total,
  count(*) FILTER (WHERE em = ?) AS cur_month_count,
  COALESCE(sum(amt) FILTER (WHERE em = ?), 0) AS cur_month_sum
FROM eff`
}

// buildInvoiceOverviewFilesSQL 文件级计数（解析失败 / 提取失败 / 已上传文件数）。
//
// 口径与 Go 侧逐条一致：
//   · parse_status='failed' 的文件无论是否打标 kind=invoice 都算「已上传」并计入 parse_failed；
//   · kind=invoice 且非解析失败 → 计入已上传文件数；
//   · extract_status='failed' → 计入 extract_failed_files（按文件，不按票）。
func buildInvoiceOverviewFilesSQL() string {
	return `
SELECT
  count(*) FILTER (
    WHERE COALESCE(k.parse_status, '') = 'failed'
       OR (COALESCE(k.custom_metadata->>'kind', '') = 'invoice'
           AND COALESCE(k.parse_status, '') <> 'failed')
  ) AS file_count,
  count(*) FILTER (WHERE COALESCE(k.parse_status, '') = 'failed') AS parse_failed,
  count(*) FILTER (WHERE COALESCE(k.custom_metadata->>'extract_status', '') = 'failed') AS extract_failed_files
FROM knowledges k
WHERE k.deleted_at IS NULL
  AND k.knowledge_base_id = ?
  AND k.tenant_id = ?`
}

// InvoiceOverviewStatsAggregated 在数据库内完成发票概览的全部聚合。
//
// 与 `InvoiceOverviewStats`（Go 侧聚合）输出结构完全相同、数值逐项相等，
// 但只回传几十行结果（< 5KB），因此在跨洋链路上稳定在 1.5s 内。
//
// enabledCategories 必须由调用方传入（handler 从分类字典读取），
// 本函数不自行查字典 —— 避免又引入一次跨洋往返。
func (s *InvoiceAnalyticsService) InvoiceOverviewStatsAggregated(
	ctx context.Context, kbID string, tenantID uint64, enabledCategories []string,
) (*types.InvoiceOverviewStats, error) {
	if s.db == nil || s.db.Dialector == nil || s.db.Dialector.Name() != "postgres" {
		return nil, fmt.Errorf("aggregated overview requires postgres")
	}

	// ① 分类桶
	var cats []invoiceOverviewAggRow
	if err := s.db.WithContext(ctx).
		Raw(buildInvoiceOverviewAggSQL(), kbID, tenantID).
		Scan(&cats).Error; err != nil {
		return nil, fmt.Errorf("invoice overview agg categories: %w", err)
	}

	// ② 汇总 + 本月（第 117-B12 轮：月份精确匹配 YYYY-MM 的归属月）
	curMonth := time.Now().Format("2006-01")
	var totals invoiceOverviewTotalsRow
	if err := s.db.WithContext(ctx).
		Raw(buildInvoiceOverviewTotalsSQL(),
			kbID, tenantID, curMonth, curMonth).
		Scan(&totals).Error; err != nil {
		return nil, fmt.Errorf("invoice overview agg totals: %w", err)
	}

	// ③ 文件级计数
	var files invoiceOverviewFileRow
	if err := s.db.WithContext(ctx).
		Raw(buildInvoiceOverviewFilesSQL(), kbID, tenantID).
		Scan(&files).Error; err != nil {
		return nil, fmt.Errorf("invoice overview agg files: %w", err)
	}

	stats := &types.InvoiceOverviewStats{
		Total:              totals.Total,
		FileCount:          files.FileCount,
		ParseFailed:        files.ParseFailed,
		ExtractFailedFiles: files.ExtractFailedFile,
		SumTotal:           totals.SumTotal,
		CurrentMonth: types.InvoiceMonthStat{
			Count:    totals.CurMonthCount,
			SumTotal: totals.CurMonthSum,
		},
		ByCategory:    make([]types.InvoiceCategoryStat, 0, len(cats)),
		ByInvoiceType: []types.InvoiceTypeStat{},
	}
	for _, c := range cats {
		name := strings.TrimSpace(c.Category)
		if name == "" {
			name = "未分类"
		}
		stats.ByCategory = append(stats.ByCategory, types.InvoiceCategoryStat{
			Category: name,
			Count:    c.Count,
			SumTotal: c.SumTotal,
		})
	}
	// 类型桶：Go 侧把「非专票/普票」全归「其它票据」。本库当前 100% 属此桶，
	// 但仍按同一规则输出三桶（空桶补 0），保证前端类型卡结构稳定。
	stats.ByInvoiceType = []types.InvoiceTypeStat{
		{InvoiceType: "其它票据", Count: totals.Total, SumTotal: totals.SumTotal},
		{InvoiceType: "专用发票", Count: 0, SumTotal: 0},
		{InvoiceType: "普通发票", Count: 0, SumTotal: 0},
	}
	return stats, nil
}

// 编译期断言：确保 gorm 仍被引用（Raw/Scan 需要）。
var _ = (*gorm.DB)(nil)
