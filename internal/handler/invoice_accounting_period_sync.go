package handler

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/Tencent/WeKnora/internal/application/service"
	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
	"gorm.io/gorm"
)

// 第 117-B12.3 轮：切换某分类「所属期取上月」开关后的同步批量重算。
//
// 铁律：
//   - 只改未锁定票（accounting_period_locked != true）的 accounting_period；
//   - 严禁改动分类、标签、文件名、金额等任何其它字段；
//   - 开票日期为空/非法的票保持空串；
//   - 重算完成后失效分析蓝图缓存（保留 pinned widgets，仅把 schema_hash 置空触发重算）。

const recalcInvoiceAPPostgresSQL = `
UPDATE knowledges k
SET custom_metadata = jsonb_set(k.custom_metadata, '{invoices}', (
  SELECT COALESCE(jsonb_agg(
    CASE
      WHEN LOWER(COALESCE(inv->>'accounting_period_locked','false')) = 'true' THEN inv
      WHEN COALESCE(inv->>'invoice_date','') ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' THEN
        jsonb_set(inv, '{accounting_period}', to_jsonb(
          CASE WHEN ? THEN to_char(to_date(inv->>'invoice_date','YYYY-MM-DD') - INTERVAL '1 month','YYYY-MM')
               ELSE substring(inv->>'invoice_date',1,7) END))
      ELSE inv
    END), '[]'::jsonb)
  FROM jsonb_array_elements((CASE WHEN jsonb_typeof(k.custom_metadata->'invoices')='array' THEN k.custom_metadata->'invoices' ELSE '[]'::jsonb END)) inv
))
WHERE k.deleted_at IS NULL
  AND k.custom_metadata IS NOT NULL
  AND COALESCE(k.custom_metadata->>'kind','') = 'invoice'
  AND jsonb_typeof(k.custom_metadata->'invoices') = 'array'
  AND (
    COALESCE(NULLIF(k.custom_metadata->>'invoice_category',''), NULLIF(k.custom_metadata->>'fleet_cert_type','')) = ?
    OR (
      COALESCE(NULLIF(k.custom_metadata->>'invoice_category',''), NULLIF(k.custom_metadata->>'fleet_cert_type','')) = ''
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements((CASE WHEN jsonb_typeof(k.custom_metadata->'invoices')='array' THEN k.custom_metadata->'invoices' ELSE '[]'::jsonb END)) x
        WHERE COALESCE(x->>'category','') = ?
      )
    )
  )`

// recalculateInvoiceAPForCategory 按分类当前开关重算其全部未锁定票的所属期。
// 返回被更新的知识记录数（不是票张数）。
func recalculateInvoiceAPForCategory(ctx context.Context, db *gorm.DB, category string, prevMonth bool) (int, error) {
	if db == nil {
		return 0, nil
	}
	category = strings.TrimSpace(category)
	if category == "" {
		return 0, nil
	}
	if db.Dialector != nil && db.Dialector.Name() == "postgres" {
		res := db.WithContext(ctx).Exec(recalcInvoiceAPPostgresSQL, prevMonth, category, category)
		if res.Error != nil {
			return 0, res.Error
		}
		return int(res.RowsAffected), nil
	}
	return recalcInvoiceAPGeneric(ctx, db, category, prevMonth)
}

// recalcInvoiceAPGeneric 是 SQLite / 其它方言的等价实现（单测与本地用）。
func recalcInvoiceAPGeneric(ctx context.Context, db *gorm.DB, category string, prevMonth bool) (int, error) {
	var rows []types.Knowledge
	if err := db.WithContext(ctx).
		Where("deleted_at IS NULL AND custom_metadata IS NOT NULL").
		Find(&rows).Error; err != nil {
		return 0, err
	}
	updated := 0
	for i := range rows {
		raw := map[string]any{}
		if err := json.Unmarshal(rows[i].CustomMetadata, &raw); err != nil {
			continue
		}
		if strings.TrimSpace(strOfAny(raw["kind"])) != "invoice" {
			continue
		}
		arr, ok := raw["invoices"].([]any)
		if !ok || len(arr) == 0 {
			continue
		}
		fileCat := strings.TrimSpace(strOfAny(raw["invoice_category"]))
		if fileCat == "" {
			fileCat = strings.TrimSpace(strOfAny(raw["fleet_cert_type"]))
		}
		changed := false
		for _, it := range arr {
			inv, ok := it.(map[string]any)
			if !ok {
				continue
			}
			cat := fileCat
			if cat == "" {
				cat = strings.TrimSpace(strOfAny(inv["category"]))
			}
			if cat != category {
				continue
			}
			if isTruthyAny(inv["accounting_period_locked"]) {
				continue
			}
			target := service.DefaultAccountingPeriod(strOfAny(inv["invoice_date"]), prevMonth)
			// 开票日期为空/非法 → 所属期保持原值（绝不凭空清空既有数据）
			if target == "" {
				continue
			}
			if strOfAny(inv["accounting_period"]) == target {
				continue
			}
			inv["accounting_period"] = target
			changed = true
		}
		if !changed {
			continue
		}
		buf, err := json.Marshal(raw)
		if err != nil {
			continue
		}
		if err := db.WithContext(ctx).Model(&types.Knowledge{}).
			Where("id = ?", rows[i].ID).
			Update("custom_metadata", string(buf)).Error; err != nil {
			return updated, err
		}
		updated++
	}
	return updated, nil
}

func strOfAny(v any) string {
	if v == nil {
		return ""
	}
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}

func isTruthyAny(v any) bool {
	switch t := v.(type) {
	case bool:
		return t
	case string:
		return strings.EqualFold(strings.TrimSpace(t), "true")
	}
	return false
}

// invalidateInvoiceAnalyticsBlueprintCache 失效分析蓝图布局缓存（保留固定卡片）。
func invalidateInvoiceAnalyticsBlueprintCache(ctx context.Context, db *gorm.DB) {
	if db == nil {
		return
	}
	if !db.Migrator().HasTable(&types.AnalyticsBlueprintRecord{}) {
		return
	}
	if err := db.WithContext(ctx).Exec("UPDATE da_analytics_blueprints SET schema_hash = ''").Error; err != nil {
		logger.Warnf(ctx, "invalidate analytics blueprint cache failed: %v", err)
	}
}
