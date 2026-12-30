package handler

// 第 117-B12.5 轮 handler 单测：分类设置保存时（无论开关是否变化）补齐空所属期。

import (
	"net/http"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
	"github.com/stretchr/testify/require"
)

func TestRound117B125_CategorySaveBackfillsEmptyAccountingPeriodWithoutSwitchChange(t *testing.T) {
	db := fleetRenameTestDB(t)
	require.NoError(t, db.Create(&types.FleetCategory{
		ID: "cat-elec", Name: "电费发票", Scope: "invoice", SortOrder: 1,
		AccountingPeriodPrevMonth: true,
	}).Error)
	// 文件1：空所属期（有合法开票日期）→ 保存分类设置（未带开关字段）也必须补齐为 2026-11
	require.NoError(t, db.Create(&types.Knowledge{
		ID: "k-empty", TenantID: 1, KnowledgeBaseID: "kb", FileName: "a.pdf",
		CustomMetadata: r123InvoiceMeta("电费发票", []map[string]any{
			{"invoice_no": "A1", "invoice_date": "2026-12-05", "accounting_period": ""},
		}),
	}).Error)
	// 文件2：既有合法手动覆盖（非默认 + 锁定）→ 必须原样保留
	require.NoError(t, db.Create(&types.Knowledge{
		ID: "k-locked", TenantID: 1, KnowledgeBaseID: "kb", FileName: "b.pdf",
		CustomMetadata: r123InvoiceMeta("电费发票", []map[string]any{
			{"invoice_no": "B1", "invoice_date": "2026-12-05", "accounting_period": "2026-09", "accounting_period_locked": true},
		}),
	}).Error)

	r := fleetRenameRouter(t, db)
	// 只带 enabled（不带 accounting_period_prev_month）：开关未切换，也必须补齐空所属期
	rec := putFleetCategoryRename(t, r, "cat-elec", `{"enabled":true}`)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	inv1 := r123FirstInvoice(t, r123ReadMeta(t, db, "k-empty"))
	require.Equal(t, "2026-11", inv1["accounting_period"], "分类设置保存必须补齐空所属期（按分类开关=上月）")
	require.NotEqual(t, true, inv1["accounting_period_locked"], "自动补齐不得置锁定")

	inv2 := r123FirstInvoice(t, r123ReadMeta(t, db, "k-locked"))
	require.Equal(t, "2026-09", inv2["accounting_period"], "既有合法手动覆盖不得被覆盖")
	require.Equal(t, true, inv2["accounting_period_locked"], "既有锁定保留")

	// 分类归属 0 变动
	require.Equal(t, "电费发票", r123ReadMeta(t, db, "k-empty")["invoice_category"])
	require.Equal(t, "电费发票", r123ReadMeta(t, db, "k-locked")["invoice_category"])
}
