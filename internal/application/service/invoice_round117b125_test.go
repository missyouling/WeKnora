package service

// 第 117-B12.5 轮后端单测：详情保存所属期锁定收窄 + 多页票所属期一致。

import (
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/require"
)

func round117b125Rule(prev map[string]bool) AccountingPeriodRule {
	return func(category string) bool { return prev[category] }
}

func round117b125MetaJSON(t *testing.T, meta *InvoiceCustomMetadata) []byte {
	t.Helper()
	b, err := json.Marshal(meta)
	require.NoError(t, err)
	return b
}

func round117b125Inv(no, date, ap string, locked bool, page int) InvoiceExtractionItem {
	return InvoiceExtractionItem{
		InvoiceNo: no, InvoiceDate: date, InvoiceType: "电费发票", Category: "电费发票",
		AccountingPeriod: ap, AccountingPeriodLocked: locked, Page: page,
	}
}

func TestRound117B125_ReconcileEditOtherFieldNeverLocks(t *testing.T) {
	rule := round117b125Rule(map[string]bool{"电费发票": true})
	prev := &InvoiceCustomMetadata{
		Kind: "invoice", InvoiceCategory: "电费发票", FleetCertType: "电费发票",
		Invoices: []InvoiceExtractionItem{round117b125Inv("E1", "2026-11-04", "2026-10", false, 1)},
	}
	prevJSON := round117b125MetaJSON(t, prev)

	// 仅改开票人（所属期原样 2026-10，未锁定）→ 不得被锁
	next := &InvoiceCustomMetadata{
		Kind: "invoice", InvoiceCategory: "电费发票", FleetCertType: "电费发票",
		Invoices: []InvoiceExtractionItem{{
			InvoiceNo: "E1", InvoiceDate: "2026-11-04", InvoiceType: "电费发票", Category: "电费发票",
			AccountingPeriod: "2026-10", AccountingPeriodLocked: false, Page: 1, Issuer: "陈俊陶",
		}},
	}
	st := ReconcileInvoiceAccountingPeriodsOnSave(next, prevJSON, rule)
	require.Equal(t, "2026-10", next.Invoices[0].AccountingPeriod)
	require.False(t, next.Invoices[0].AccountingPeriodLocked, "仅改其它字段绝不得误锁")
	require.Equal(t, 0, st.Locked)
}

func TestRound117B125_ReconcileManualNonDefaultLocksAndBackUnlocks(t *testing.T) {
	rule := round117b125Rule(map[string]bool{"电费发票": true})
	prev := &InvoiceCustomMetadata{
		Kind: "invoice", InvoiceCategory: "电费发票", FleetCertType: "电费发票",
		Invoices: []InvoiceExtractionItem{round117b125Inv("E2", "2026-11-04", "2026-10", false, 1)},
	}
	prevJSON := round117b125MetaJSON(t, prev)

	// 手动改成非默认值（当月 2026-11，规则默认是上月 2026-10）→ 锁定
	manual := &InvoiceCustomMetadata{
		Kind: "invoice", InvoiceCategory: "电费发票", FleetCertType: "电费发票",
		Invoices: []InvoiceExtractionItem{round117b125Inv("E2", "2026-11-04", "2026-11", false, 1)},
	}
	ReconcileInvoiceAccountingPeriodsOnSave(manual, prevJSON, rule)
	require.True(t, manual.Invoices[0].AccountingPeriodLocked, "手动非默认值必须锁定")
	require.Equal(t, "2026-11", manual.Invoices[0].AccountingPeriod)

	// 再改回分类默认值 2026-10 → 必须自动解锁
	back := &InvoiceCustomMetadata{
		Kind: "invoice", InvoiceCategory: "电费发票", FleetCertType: "电费发票",
		Invoices: []InvoiceExtractionItem{round117b125Inv("E2", "2026-11-04", "2026-10", true, 1)},
	}
	ReconcileInvoiceAccountingPeriodsOnSave(back, round117b125MetaJSON(t, manual), rule)
	require.False(t, back.Invoices[0].AccountingPeriodLocked, "改回默认规则值必须自动解锁")
	require.Equal(t, "2026-10", back.Invoices[0].AccountingPeriod)

	// 前端误传 locked=true 但值等于默认 → 后端兜底强制 false
	mis := &InvoiceCustomMetadata{
		Kind: "invoice", InvoiceCategory: "电费发票", FleetCertType: "电费发票",
		Invoices: []InvoiceExtractionItem{round117b125Inv("E2", "2026-11-04", "2026-10", true, 1)},
	}
	ReconcileInvoiceAccountingPeriodsOnSave(mis, prevJSON, rule)
	require.False(t, mis.Invoices[0].AccountingPeriodLocked, "值等于默认规则值时后端必须清掉误锁")
}

func TestRound117B125_ReconcileFillsEmptyAndKeepsGenuineLockedOverride(t *testing.T) {
	rule := round117b125Rule(map[string]bool{"电费发票": true})

	// 空所属期 + 合法日期 → 自动补齐分类默认值（电费=上月）且不锁
	empty := &InvoiceCustomMetadata{
		Kind: "invoice", InvoiceCategory: "电费发票", FleetCertType: "电费发票",
		Invoices: []InvoiceExtractionItem{round117b125Inv("E3", "2026-12-05", "", false, 1)},
	}
	ReconcileInvoiceAccountingPeriodsOnSave(empty, nil, rule)
	require.Equal(t, "2026-11", empty.Invoices[0].AccountingPeriod)
	require.False(t, empty.Invoices[0].AccountingPeriodLocked)

	// 清空 → 回到默认值并解锁
	cleared := &InvoiceCustomMetadata{
		Kind: "invoice", InvoiceCategory: "电费发票", FleetCertType: "电费发票",
		Invoices: []InvoiceExtractionItem{round117b125Inv("E4", "2026-11-04", "", true, 1)},
	}
	ReconcileInvoiceAccountingPeriodsOnSave(cleared, nil, rule)
	require.Equal(t, "2026-10", cleared.Invoices[0].AccountingPeriod)
	require.False(t, cleared.Invoices[0].AccountingPeriodLocked)

	// 既有合法手动覆盖（非默认值 + 已锁定 + 本次未改）→ 原样保留
	prev := &InvoiceCustomMetadata{
		Kind: "invoice", InvoiceCategory: "电费发票", FleetCertType: "电费发票",
		Invoices: []InvoiceExtractionItem{round117b125Inv("E5", "2026-11-04", "2026-09", true, 1)},
	}
	keep := &InvoiceCustomMetadata{
		Kind: "invoice", InvoiceCategory: "电费发票", FleetCertType: "电费发票",
		Invoices: []InvoiceExtractionItem{round117b125Inv("E5", "2026-11-04", "2026-09", true, 1)},
	}
	ReconcileInvoiceAccountingPeriodsOnSave(keep, round117b125MetaJSON(t, prev), rule)
	require.True(t, keep.Invoices[0].AccountingPeriodLocked)
	require.Equal(t, "2026-09", keep.Invoices[0].AccountingPeriod)

	// 无合法开票日期 → 不伪造、不锁定
	noDate := &InvoiceCustomMetadata{
		Kind: "invoice", InvoiceCategory: "电费发票", FleetCertType: "电费发票",
		Invoices: []InvoiceExtractionItem{round117b125Inv("E6", "", "", false, 1)},
	}
	ReconcileInvoiceAccountingPeriodsOnSave(noDate, nil, rule)
	require.Equal(t, "", noDate.Invoices[0].AccountingPeriod)
	require.False(t, noDate.Invoices[0].AccountingPeriodLocked)
}

func TestRound117B125_MultiPageSamePDFAlignsBothInvoices(t *testing.T) {
	rule := round117b125Rule(map[string]bool{"电费发票": true})
	meta := &InvoiceCustomMetadata{
		Kind: "invoice", InvoiceCategory: "电费发票", FleetCertType: "电费发票",
		Invoices: []InvoiceExtractionItem{
			round117b125Inv("M1", "2026-11-04", "2026-10", true, 1), // 误锁在默认值
			round117b125Inv("M2", "2026-11-04", "2026-10", false, 2),
		},
	}
	ReconcileInvoiceAccountingPeriodsOnSave(meta, nil, rule)
	require.Equal(t, "2026-10", meta.Invoices[0].AccountingPeriod)
	require.Equal(t, "2026-10", meta.Invoices[1].AccountingPeriod)
	require.Equal(t, meta.Invoices[0].AccountingPeriod, meta.Invoices[1].AccountingPeriod,
		"同一多页 PDF 同开票日期两张票按开关同步后所属期必须一致")
	require.False(t, meta.Invoices[0].AccountingPeriodLocked)
	require.False(t, meta.Invoices[1].AccountingPeriodLocked)
}

func TestRound117B125_EmptyFileLevelCategoryFallsBackToInvoiceCategory(t *testing.T) {
	rule := round117b125Rule(map[string]bool{"电费发票": true})
	meta := &InvoiceCustomMetadata{
		Kind: "invoice", // 文件级分类为空（历史汇总文件）→ 用票级「电费发票」判定规则
		Invoices: []InvoiceExtractionItem{{
			InvoiceNo: "F1", InvoiceDate: "2026-12-05", InvoiceType: "电费发票", Category: "电费发票",
			AccountingPeriod: "", AccountingPeriodLocked: false, Page: 1,
		}},
	}
	ReconcileInvoiceAccountingPeriodsOnSave(meta, nil, rule)
	require.Equal(t, "2026-11", meta.Invoices[0].AccountingPeriod,
		"文件级分类为空必须回落到票级分类读取开关（电费取上月）")
}
