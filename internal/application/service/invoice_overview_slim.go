// 发票概览的「精简投影」读取（第 116.6 轮 P0 性能止血）。
//
// ============================ 根因（实测数据） ============================
//
// Phase 1 在 VM 上做的分段计时（Supabase ap-northeast-2 pooler，跨洋）：
//
//	SELECT 1                ×10 → 856ms（单次往返约 85ms）
//	仅取 id 列 321 行           → 196ms
//	仅取 custom_metadata 321 行 → 15.28s（传输 2.2MB，约 140KB/s）
//	psql 全列 SELECT *         → 1.41s（同库同账号，说明 SQL 本身不慢）
//
// 结论：`overview` 慢的不是 SQL、不是 GORM 反射、也不是连接池，而是
// **把 321 份完整的 custom_metadata（2.2MB）拖回 Go 内存**。跨洋链路的
// 有效带宽约 140KB/s，2.2MB 就是 15 秒级，与实测完全吻合。
//
// ============================ 解法 ============================
//
// 不改变任何业务口径（分类归属仍走 resolveInvoiceCategory，去重仍走
// dedupInvoiceRecords），只把**传输内容**压到聚合所需的最小集合：
// 每张票只取 5 个字段，且用 JSON **数组**而不是对象（省掉键名重复）。
//
// 实测体积：2.2MB → 112KB（缩小约 20 倍），预计 0.8s 量级。
//
// 为什么不用「纯 SQL 聚合」（更彻底）：
//   分类归属是三级权威链（invoice_category > fleet_cert_type >
//   票内 category），且要求「命中已启用分类名集合」才算数，还带
//   「其它票据」排除桶。把这套逻辑复刻进 SQL 会形成**第二份口径**，
//   一旦两侧漂移就会出现「卡片张数与列表行数不一致」——这正是历史上
//   反复出问题的点。因此选择「压缩传输 + 复用同一份 Go 聚合」，
//   以最小风险换到目标性能。
package service

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"time"

	"gorm.io/gorm"
)

// invoiceOverviewSlimRow 是精简投影的单文件行。
//
// Slim 是一个 JSON 数组的数组（每张票一个子数组），元素顺序固定：
//
//	[0] invoice_no   [1] invoice_date   [2] invoice_type
//	[3] total_amount（字符串，保留原始精度）  [4] category
//
// 用数组而非对象：321 个文件 × 平均 5.7 张票，对象形态每张票要多传
// 约 80 字节的键名，合计约 150KB —— 在 140KB/s 的链路上就是 1 秒。
type invoiceOverviewSlimRow struct {
	ID              string    `gorm:"column:id"`
	CreatedAt       time.Time `gorm:"column:created_at"`
	ParseStatus    string `gorm:"column:parse_status"`
	Kind           string `gorm:"column:kind"`
	ExtractStatus  string `gorm:"column:extract_status"`
	InvoiceCategory string `gorm:"column:invoice_category"`
	FleetCertType  string `gorm:"column:fleet_cert_type"`
	AutoDeletedCnt int    `gorm:"column:auto_deleted_count"`
	Slim           []byte `gorm:"column:slim"`
}

// invoiceOverviewSlimSQLPostgres 构造 PostgreSQL 侧的精简投影 SQL。
//
// 只投影聚合真正需要的字段，绝不出现 `SELECT *`、也不带 description /
// metadata / profile / last_faq_import_result 这些与概览无关的大列。
//
// 占位符用 `$1/$2` 而非 `?`：本查询走原生 `sql.DB.QueryContext`
// （绕开 GORM 的反射扫描），原生驱动不做 `?` 到 `$n` 的改写。
// 若误写成 `?`，PostgreSQL 会在第二个占位符处报
// `syntax error at or near "AND"`（本轮真机踩过）。
const invoiceOverviewSlimSQLPostgres = `
SELECT
  k.id::text AS id,
  k.created_at AS created_at,
  COALESCE(k.parse_status, '') AS parse_status,
  COALESCE(k.custom_metadata->>'kind', '') AS kind,
  COALESCE(k.custom_metadata->>'extract_status', '') AS extract_status,
  COALESCE(k.custom_metadata->>'invoice_category', '') AS invoice_category,
  COALESCE(k.custom_metadata->>'fleet_cert_type', '') AS fleet_cert_type,
  COALESCE((k.custom_metadata->>'auto_deleted_count')::int, 0) AS auto_deleted_count,
  COALESCE((
    SELECT jsonb_agg(jsonb_build_array(
      COALESCE(inv->>'invoice_no', ''),
      COALESCE(inv->>'invoice_date', ''),
      COALESCE(inv->>'invoice_type', ''),
      COALESCE(inv->>'total_amount', '0'),
      COALESCE(inv->>'category', '')
    ))
    FROM jsonb_array_elements((CASE WHEN jsonb_typeof(k.custom_metadata->'invoices')='array' THEN k.custom_metadata->'invoices' ELSE '[]'::jsonb END)) inv
  ), '[]'::jsonb)::text AS slim
FROM knowledges k
WHERE k.deleted_at IS NULL
  AND k.knowledge_base_id = $1
  AND k.tenant_id = $2
ORDER BY k.created_at ASC, k.id ASC`

// loadInvoiceOverviewSlimPostgres 执行精简投影查询（仅 PostgreSQL）。
//
// 用原生 `database/sql` 而不是 GORM 的 `Raw().Scan()`：
// GORM 会为每一行做反射字段映射（321 行 × 8 列），在跨洋链路上把
// 1.2s 的传输额外拖到 1.7s。原生 Scan 直接落到局部变量，省掉这层开销。
func loadInvoiceOverviewSlimPostgres(
	ctx context.Context, db *gorm.DB, kbID string, tenantID uint64,
) ([]invoiceOverviewSlimRow, error) {
	sqlDB, err := db.DB()
	if err != nil {
		return nil, fmt.Errorf("invoice overview slim: get sql.DB: %w", err)
	}
	rows, err := sqlDB.QueryContext(ctx, invoiceOverviewSlimSQLPostgres, kbID, tenantID)
	if err != nil {
		return nil, fmt.Errorf("invoice overview slim query: %w", err)
	}
	defer rows.Close()

	out := make([]invoiceOverviewSlimRow, 0, 384)
	for rows.Next() {
		var r invoiceOverviewSlimRow
		if err := rows.Scan(
			&r.ID, &r.CreatedAt, &r.ParseStatus, &r.Kind,
			&r.ExtractStatus, &r.InvoiceCategory, &r.FleetCertType,
			&r.AutoDeletedCnt, &r.Slim,
		); err != nil {
			return nil, fmt.Errorf("invoice overview slim scan: %w", err)
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("invoice overview slim rows: %w", err)
	}
	return out, nil
}

// invoiceMetadataFromSlim 把精简投影还原成 invoiceMetadata，供既有聚合逻辑复用。
//
// 只填聚合会用到的字段；items / seller_name 等明细字段留空 ——
// 概览统计从不读它们（那是列表与详情抽屉的事）。
func invoiceMetadataFromSlim(row invoiceOverviewSlimRow) invoiceMetadata {
	meta := invoiceMetadata{
		Kind:             row.Kind,
		ExtractStatus:    row.ExtractStatus,
		InvoiceCategory:  row.InvoiceCategory,
		FleetCertType:    row.FleetCertType,
		AutoDeletedCount: row.AutoDeletedCnt,
	}
	if len(row.Slim) == 0 {
		return meta
	}
	var raw [][]string
	if err := json.Unmarshal(row.Slim, &raw); err != nil {
		return meta
	}
	meta.Invoices = make([]InvoiceExtractionItem, 0, len(raw))
	for _, f := range raw {
		// 防御：字段数不足的行直接跳过（投影格式一旦变更会被这里挡住，
		// 而不是 panic 越界）。
		if len(f) < 5 {
			continue
		}
		item := InvoiceExtractionItem{
			InvoiceNo:   f[0],
			InvoiceDate: f[1],
			InvoiceType: f[2],
			Category:    f[4],
		}
		// total_amount 以字符串传回，避免 JSON number 的精度抖动；
		// 解析失败按 nil 处理（与原逻辑「金额缺失不计入」一致）。
		if v, err := parseInvoiceAmountPtr(f[3]); err == nil {
			item.TotalAmount = v
		}
		meta.Invoices = append(meta.Invoices, item)
	}
	return meta
}

// parseInvoiceAmountPtr 解析投影回传的金额字符串。
//
// 空串 / 非数字 → nil（表示「金额缺失」，与 JSON 里 total_amount 缺键等价）。
// 为什么不用 encoding/json 直接解 number：JSONB 的 numeric 在 jsonb_build_array
// 里会以字符串形式出现（`COALESCE(inv->>'total_amount','0')` 取的是文本），
// 直接按 float64 解析字符串会失败。
func parseInvoiceAmountPtr(s string) (*float64, error) {
	if s == "" {
		return nil, nil
	}
	v, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return nil, nil
	}
	return &v, nil
}
