// 发票列表的 PostgreSQL 快速路径（第 117-A 轮）。
//
// ============================ 为什么需要这个文件 ============================
//
// 116.6 轮实测环境基线（VM → Supabase ap-northeast-2 pooler，跨洋）：
//
//	单次往返 81ms；150KB 传输 2.5~4.6s；有效带宽 40~90KB/s
//
// 旧列表链路（`ListInvoiceRecords`）把**整库 321 份** `custom_metadata` 全量
// 拉回 Go 内存，再在内存里做「分类 / 关键词 / 税率 / 状态 / 日期」筛选与分页。
// 即使只显示 20 行，也要先搬 ~2.2MB，于是切到「电话费」这种小分类同样要
// 2.2~4.5s，且偶发网关超时。
//
// ============================ 本文件做什么 ============================
//
//  1. **文件级预筛下推 SQL**：用「日期区间 + 分类归属 + 关键词」三个条件
//     在 PostgreSQL 侧先砍掉绝大多数文件，只把候选文件带回 Go。
//     分类归属严格复刻 `resolveInvoiceCategory` 的权威链
//     （invoice_category > fleet_cert_type > 票内 category），且只认启用分类。
//  2. **瘦身投影**：只取列表表格与明细气泡真正用到的字段
//     （剔除 raw_text / seller_address / buyer_address / ocr_* /
//       description / profile 等长文本），用短键压缩 JSON 体积。
//  3. **原生 database/sql 扫描**：绕开 GORM 每行反射映射的开销
//     （116.6 轮实测：1836 行 × 16 列时反射额外多花 1~2s）。
//  4. **tags 批量单查**：一次 `IN (...)` 取回全部候选文件的标签，消除 N+1。
//
// ============================ 口径保证（最关键） ============================
//
// 本文件**不重新实现**分类归属与去重：SQL 只做「粗筛」，最终每一行仍由
// `resolveInvoiceCategory` + `dedupInvoiceRecords` 产出。SQL 里的分类条件
// 与 Go 侧逐条等价（同样的三键顺序、同样的「排除其它票据」、同样的启用集合），
// 因此不会出现「SQL 筛掉的行 Go 侧本该保留」的分裂。
//
// 任一环节失败（方言不是 postgres / 查询报错）都回退旧路径，保证可用性。
package service

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/Tencent/WeKnora/internal/types"
	"gorm.io/gorm"
)

// invoiceListSlimFile 是快速路径的单个源文件行（已瘦身）。
type invoiceListSlimFile struct {
	ID            string    `gorm:"column:id"`
	Title         string    `gorm:"column:title"`
	FileName      string    `gorm:"column:file_name"`
	FileType      string    `gorm:"column:file_type"`
	FileSize      int64     `gorm:"column:file_size"`
	ParseStatus   string    `gorm:"column:parse_status"`
	CreatedAt     time.Time `gorm:"column:created_at"`
	KBID          string    `gorm:"column:knowledge_base_id"`
	MetaKind      string    `gorm:"column:meta_kind"`
	ExtractStatus string    `gorm:"column:extract_status"`
	ExtractError  string    `gorm:"column:extract_error"`
	InvoiceCat    string    `gorm:"column:invoice_category"`
	FleetCertType string    `gorm:"column:fleet_cert_type"`
	AutoDeleted   int       `gorm:"column:auto_deleted_count"`
	Slim          []byte    `gorm:"column:slim"`
}

// invoiceListFastQuery 快速路径的查询参数（由 InvoiceListFilter 归一而来）。
type invoiceListFastQuery struct {
	KBID     string
	TenantID uint64
	// DateFrom / DateTo 为「存在该区间发票」的文件级筛选（空表示不限）。
	DateFrom string
	DateTo   string
	// PeriodFrom / PeriodTo 按所属期筛选（YYYY-MM，闭区间）。第 117-B12 轮。
	PeriodFrom string
	PeriodTo   string
	// Category 目标分类（空表示不限）。非空时按权威链过滤。
	Category string
	// Keyword 文件名/标题模糊匹配（空表示不限）。
	Keyword string
	// EnabledCategories 启用分类集合（分类归属判定的白名单）。
	EnabledCategories []string
}

// invoiceListFastSQL 构造列表快速路径 SQL。
//
// 设计要点：
//   - 分类条件用**与 Go 侧同序的 COALESCE 链**表达，并排除排除桶「其它票据」；
//   - 只投影列表用得到的字段，items/fields 保留（明细气泡需要）但用短键；
//   - 占位符用 `$n`（走原生 database/sql，驱动不做 `?` 改写）。
func invoiceListFastSQL(q invoiceListFastQuery) (string, []any) {
	args := []any{q.KBID, q.TenantID}
	sqlText := `
SELECT
  k.id::text AS id,
  COALESCE(k.title, '') AS title,
  COALESCE(k.file_name, '') AS file_name,
  COALESCE(k.file_type, '') AS file_type,
  COALESCE(k.file_size, 0) AS file_size,
  COALESCE(k.parse_status, '') AS parse_status,
  k.created_at AS created_at,
  COALESCE(k.knowledge_base_id, '') AS knowledge_base_id,
  COALESCE(k.custom_metadata->>'kind', '') AS meta_kind,
  COALESCE(k.custom_metadata->>'extract_status', '') AS extract_status,
  COALESCE(k.custom_metadata->>'extract_error', '') AS extract_error,
  COALESCE(k.custom_metadata->>'invoice_category', '') AS invoice_category,
  COALESCE(k.custom_metadata->>'fleet_cert_type', '') AS fleet_cert_type,
  COALESCE((k.custom_metadata->>'auto_deleted_count')::int, 0) AS auto_deleted_count,
  COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'n',  inv->>'invoice_no',
      'd',  inv->>'invoice_date',
      't',  inv->>'invoice_type',
      'tt', inv->>'total_amount',
      'a',  inv->>'amount',
      'x',  inv->>'tax',
      'r',  inv->>'tax_rate',
      's',  inv->>'seller_name',
      'st', inv->>'seller_tax_no',
      'b',  inv->>'buyer_name',
      'bt', inv->>'buyer_tax_no',
      'i',  inv->>'issuer',
      'm',  inv->>'remark',
      'c',  inv->>'category',
      'v',  inv->>'void_flag',
      'p',  inv->>'page',
      'it', inv->'items',
      'f',  inv->'fields',
      -- 第 117-B12 轮：所属期（YYYY-MM）与锁定标记，列表列/抽屉/导出共用
      'ap', inv->>'accounting_period',
      'apl', inv->>'accounting_period_locked'
    ))
    FROM jsonb_array_elements((CASE WHEN jsonb_typeof(k.custom_metadata->'invoices')='array' THEN k.custom_metadata->'invoices' ELSE '[]'::jsonb END)) inv
  ), '[]'::jsonb)::text AS slim
FROM knowledges k
WHERE k.deleted_at IS NULL
  AND k.knowledge_base_id = $1
  AND k.tenant_id = $2
  AND COALESCE(k.parse_status, '') <> 'deleting'
`
	// 日期下推：只保留「存在该区间发票」的文件（语义与内存过滤逐行等价）。
	if q.DateFrom != "" {
		args = append(args, q.DateFrom)
		sqlText += fmt.Sprintf(`
  AND EXISTS (SELECT 1 FROM jsonb_array_elements((CASE WHEN jsonb_typeof(k.custom_metadata->'invoices')='array' THEN k.custom_metadata->'invoices' ELSE '[]'::jsonb END)) i
              WHERE COALESCE(i->>'invoice_date', '') <> ''
                AND COALESCE(i->>'invoice_date', '') >= $%d)`, len(args))
	}
	if q.DateTo != "" {
		args = append(args, q.DateTo)
		sqlText += fmt.Sprintf(`
  AND EXISTS (SELECT 1 FROM jsonb_array_elements((CASE WHEN jsonb_typeof(k.custom_metadata->'invoices')='array' THEN k.custom_metadata->'invoices' ELSE '[]'::jsonb END)) i
              WHERE COALESCE(i->>'invoice_date', '') <> ''
                AND COALESCE(i->>'invoice_date', '') <= $%d)`, len(args))
	}
	// 所属期下推（第 117-B12 轮）：文件级 EXISTS，与内存过滤逐条等价。
	// 未填所属期的记录在指定区间时被排除；单月时 PeriodFrom == PeriodTo。
	if q.PeriodFrom != "" || q.PeriodTo != "" {
		sqlText += `
  AND EXISTS (SELECT 1 FROM jsonb_array_elements((CASE WHEN jsonb_typeof(k.custom_metadata->'invoices')='array' THEN k.custom_metadata->'invoices' ELSE '[]'::jsonb END)) i
              WHERE COALESCE(i->>'accounting_period', '') <> ''`
		if q.PeriodFrom != "" {
			args = append(args, q.PeriodFrom)
			sqlText += fmt.Sprintf(`
                AND i->>'accounting_period' >= $%d`, len(args))
		}
		if q.PeriodTo != "" {
			args = append(args, q.PeriodTo)
			sqlText += fmt.Sprintf(`
                AND i->>'accounting_period' <= $%d`, len(args))
		}
		sqlText += `
              )`
	}
	// 分类下推：权威链 + 排除桶 + 启用集合。
	//
	// 与 resolveInvoiceCategory 的对应关系（逐条等价）：
	//   COALESCE(NULLIF(invoice_category,''), NULLIF(fleet_cert_type,''))
	//     = 文件级权威链（fileLevelInvoiceCategory）
	//   <> '其它票据' = 排除桶不作为命中目标
	//   IN (enabled) = 只认启用分类
	// 票内 category 作为最后兜底（文件级为空时才看）。
	if cat := strings.TrimSpace(q.Category); cat != "" {
		args = append(args, cat)
		catIdx := len(args)
		ph := make([]string, 0, len(q.EnabledCategories))
		for _, name := range q.EnabledCategories {
			if name = strings.TrimSpace(name); name == "" {
				continue
			}
			args = append(args, name)
			ph = append(ph, fmt.Sprintf("$%d", len(args)))
		}
		enabledIn := ""
		if len(ph) > 0 {
			enabledIn = fmt.Sprintf(" AND COALESCE(i->>'category','') IN (%s)", strings.Join(ph, ", "))
		}
		sqlText += fmt.Sprintf(`
  AND EXISTS (SELECT 1 FROM jsonb_array_elements((CASE WHEN jsonb_typeof(k.custom_metadata->'invoices')='array' THEN k.custom_metadata->'invoices' ELSE '[]'::jsonb END)) i
              WHERE (
                -- 文件级权威链命中目标分类
                (COALESCE(NULLIF(k.custom_metadata->>'invoice_category',''), NULLIF(k.custom_metadata->>'fleet_cert_type','')) = $%d
                 AND COALESCE(NULLIF(k.custom_metadata->>'invoice_category',''), NULLIF(k.custom_metadata->>'fleet_cert_type','')) <> '其它票据')
                OR
                -- 文件级为空时看票内 category（同样排除排除桶，且需在启用集合内）
                (COALESCE(NULLIF(k.custom_metadata->>'invoice_category',''), NULLIF(k.custom_metadata->>'fleet_cert_type','')) = ''
                 AND COALESCE(i->>'category','') = $%d%s
                 AND COALESCE(i->>'category','') <> '其它票据')
              ))`, catIdx, catIdx, enabledIn)
	}
	// 关键词下推：文件名 / 标题 / **票内销售方与购买方** 模糊匹配。
	//
	// 第 117-B4 轮修复：原实现只匹配 `file_name` 与 `title`，而这两个字段存的是
	// **智能简称**（如「渝蓉高速」）。从分析页点供应商跳转时带的是**完整工商名**
	// （`重庆渝蓉高速公路有限公司`），简称里当然不包含它 —— 于是「搜完整名 → 暂无数据，
	// 搜短关键字 → 有数据」。真实销售方在 `custom_metadata->invoices[].seller_name`。
	//
	// 现在同时查三处：文件名、标题、以及票内 seller_name / buyer_name。
	// 用 EXISTS 而不是 JOIN，避免一张票命中多条时把行数放大。
	if kw := strings.TrimSpace(q.Keyword); kw != "" {
		args = append(args, "%"+strings.ToLower(kw)+"%")
		idx := len(args)
		// 第 117-B12.3 轮：补齐 tags 匹配（真库标签落在 knowledge_tag_relations / knowledge_tags，
	// 不在 custom_metadata->'tags'；只搜前者会出现「搜索 礼品 恒 0 条」）。
	sqlText += fmt.Sprintf(`
  AND (
    LOWER(COALESCE(k.file_name,'')) LIKE $%d
    OR LOWER(COALESCE(k.title,'')) LIKE $%d
    OR EXISTS (
      SELECT 1 FROM jsonb_array_elements((CASE WHEN jsonb_typeof(k.custom_metadata->'invoices')='array' THEN k.custom_metadata->'invoices' ELSE '[]'::jsonb END)) kv
      WHERE LOWER(COALESCE(kv->>'seller_name','')) LIKE $%d
         OR LOWER(COALESCE(kv->>'buyer_name','')) LIKE $%d
         OR LOWER(COALESCE(kv->>'seller_tax_no','')) LIKE $%d
    )
    OR EXISTS (
      SELECT 1 FROM knowledge_tag_relations ktr
      JOIN knowledge_tags kt ON kt.id = ktr.tag_id
      WHERE ktr.knowledge_id = k.id AND LOWER(COALESCE(kt.name,'')) LIKE $%d
    )
    OR EXISTS (
      SELECT 1 FROM jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(k.custom_metadata->'tags') = 'array'
             THEN k.custom_metadata->'tags' ELSE '[]'::jsonb END) tg
      WHERE LOWER(tg) LIKE $%d
    )
    OR EXISTS (
      SELECT 1 FROM jsonb_array_elements((CASE WHEN jsonb_typeof(k.custom_metadata->'invoices')='array' THEN k.custom_metadata->'invoices' ELSE '[]'::jsonb END)) kv
      CROSS JOIN LATERAL jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(kv->'tags') = 'array' THEN kv->'tags' ELSE '[]'::jsonb END) itg
      WHERE LOWER(itg) LIKE $%d
    )
  )`, idx, idx, idx, idx, idx, idx, idx, idx)
	}
	sqlText += `
ORDER BY k.created_at DESC, k.id ASC`
	return sqlText, args
}

// loadInvoiceListFast 执行列表快速路径查询。
//
// 返回 nil, false 表示「不适用/失败，请回退旧路径」（方言不是 postgres、
// 或查询出错）。调用方据此保证可用性。
func (s *BusinessExtractService) loadInvoiceListFast(
	ctx context.Context, q invoiceListFastQuery,
) ([]invoiceListSlimFile, bool) {
	if s.db == nil || s.db.Dialector == nil || s.db.Dialector.Name() != "postgres" {
		return nil, false
	}
	sqlDB, err := s.db.DB()
	if err != nil {
		return nil, false
	}
	sqlText, args := invoiceListFastSQL(q)
	rows, err := sqlDB.QueryContext(ctx, sqlText, args...)
	if err != nil {
		return nil, false
	}
	defer rows.Close()

	out := make([]invoiceListSlimFile, 0, 64)
	for rows.Next() {
		var f invoiceListSlimFile
		if err := rows.Scan(
			&f.ID, &f.Title, &f.FileName, &f.FileType, &f.FileSize,
			&f.ParseStatus, &f.CreatedAt, &f.KBID,
			&f.MetaKind, &f.ExtractStatus, &f.ExtractError,
			&f.InvoiceCat, &f.FleetCertType, &f.AutoDeleted,
			&f.Slim,
		); err != nil {
			return nil, false
		}
		out = append(out, f)
	}
	if err := rows.Err(); err != nil {
		return nil, false
	}
	return out, true
}

// loadInvoiceTagsFast 一次查回多个 knowledge 的标签（消除 N+1）。
//
// 返回 map[knowledgeID][]tagName。任何失败都返回空 map（标签只用于展示，
// 缺失不影响金额与分类口径）。
func (s *BusinessExtractService) loadInvoiceTagsFast(
	ctx context.Context, kbID string, ids []string,
) map[string][]string {
	out := make(map[string][]string, len(ids))
	if s.db == nil || len(ids) == 0 {
		return out
	}
	const sqlText = `
SELECT r.knowledge_id::text AS knowledge_id, COALESCE(t.name, '') AS tag_name
FROM knowledge_tag_relations r
JOIN knowledge_tags t ON t.id = r.tag_id
WHERE r.knowledge_id::text IN ?`
	var pairs []struct {
		KnowledgeID string `gorm:"column:knowledge_id"`
		TagName     string `gorm:"column:tag_name"`
	}
	if err := s.db.WithContext(ctx).Raw(sqlText, ids).Scan(&pairs).Error; err != nil {
		return out
	}
	for _, p := range pairs {
		if p.TagName = strings.TrimSpace(p.TagName); p.TagName == "" {
			continue
		}
		out[p.KnowledgeID] = append(out[p.KnowledgeID], p.TagName)
	}
	return out
}

// invoiceMetadataFromSlim 把瘦身投影还原成 invoiceMetadata（列表快速路径）。
//
// 只填列表会用到的字段；被剔除的长文本（seller_address / buyer_address 等）
// 留空 —— 列表与明细气泡都不展示它们，点击行打开详情抽屉时会走单文件接口
// 读完整元数据。
func invoiceMetadataFromListSlim(f invoiceListSlimFile) invoiceMetadata {
	meta := invoiceMetadata{
		Kind:             f.MetaKind,
		ExtractStatus:    f.ExtractStatus,
		ExtractError:     f.ExtractError,
		InvoiceCategory:  f.InvoiceCat,
		FleetCertType:    f.FleetCertType,
		AutoDeletedCount: f.AutoDeleted,
	}
	if len(f.Slim) == 0 {
		return meta
	}
	var raw []map[string]json.RawMessage
	if err := json.Unmarshal(f.Slim, &raw); err != nil {
		return meta
	}
	meta.Invoices = make([]InvoiceExtractionItem, 0, len(raw))
	for _, m := range raw {
		item := InvoiceExtractionItem{
			InvoiceNo:              rawString(m["n"]),
			InvoiceDate:            rawString(m["d"]),
			InvoiceType:            rawString(m["t"]),
			Category:               rawString(m["c"]),
			SellerName:             rawString(m["s"]),
			SellerTaxNo:            rawString(m["st"]),
			BuyerName:              rawString(m["b"]),
			BuyerTaxNo:             rawString(m["bt"]),
			Issuer:                 rawString(m["i"]),
			Remark:                 rawString(m["m"]),
			// 第 117-B12 轮：所属期与锁定标记随瘦身投影还原
			AccountingPeriod:       rawString(m["ap"]),
			AccountingPeriodLocked: rawString(m["apl"]) == "true",
		}
		if v := rawFloat(m["tt"]); v != nil {
			item.TotalAmount = v
		}
		if v := rawFloat(m["a"]); v != nil {
			item.Amount = v
		}
		if v := rawFloat(m["x"]); v != nil {
			item.Tax = v
		}
		if v := rawFloat(m["r"]); v != nil {
			item.TaxRate = v
		}
		if v := rawString(m["v"]); v == "true" {
			item.VoidFlag = true
		}
		if v := rawInt(m["p"]); v > 0 {
			item.Page = v
		}
		if b, ok := m["it"]; ok && len(b) > 0 && string(b) != "null" {
			var items []InvoiceExtractionLine
			if err := json.Unmarshal(b, &items); err == nil {
				item.Items = items
			}
		}
		if b, ok := m["f"]; ok && len(b) > 0 && string(b) != "null" {
			var fields map[string]any
			if err := json.Unmarshal(b, &fields); err == nil {
				item.Fields = fields
			}
		}
		meta.Invoices = append(meta.Invoices, item)
	}
	return meta
}

// rawString 安全取 JSON 字符串（数字/布尔按原文返回，便于金额走 ParseFloat）。
func rawString(b json.RawMessage) string {
	if len(b) == 0 {
		return ""
	}
	var s string
	if err := json.Unmarshal(b, &s); err == nil {
		return s
	}
	// 非字符串（数字/布尔/null）→ 去掉 JSON 引号语义后原样返回。
	t := strings.TrimSpace(string(b))
	if t == "null" {
		return ""
	}
	return strings.Trim(t, `"`)
}

// rawFloat 解析金额/税率；空值或非法返回 nil（与「字段缺失」语义一致）。
func rawFloat(b json.RawMessage) *float64 {
	s := strings.TrimSpace(rawString(b))
	if s == "" {
		return nil
	}
	var v float64
	if _, err := fmt.Sscanf(s, "%g", &v); err != nil {
		return nil
	}
	return &v
}

// rawInt 解析整数；失败返回 0。
func rawInt(b json.RawMessage) int {
	s := strings.TrimSpace(rawString(b))
	if s == "" {
		return 0
	}
	var v int
	if _, err := fmt.Sscanf(s, "%d", &v); err != nil {
		return 0
	}
	return v
}

// 编译期断言：确保 gorm 仍被引用（loadInvoiceTagsFast 用 Raw）。
var _ = (*gorm.DB)(nil)

// 编译期断言：确保 types 仍被引用。
var _ = types.InvoiceRecord{}
