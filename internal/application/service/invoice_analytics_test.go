package service

import (
	"testing"
)

// 第 116 轮：发票数据分析聚合的纯函数单测。
//
// 覆盖点：
//   ① 同比/环比除零安全（基期为 0 返回 nil，不产生 NaN/+Inf）
//   ② 金额口径切换（total / amount）
//   ③ 销售方按税号归并 + CR5 集中度
//   ④ 车牌月度矩阵（12 列对齐）
//   ⑤ 全分类月度矩阵含自定义分类
//   ⑥ 异常 4 分类检测
//   ⑦ 税率分桶（0.13 与 13 两种存法都归到 13%）

func mkRow(kid, cat, date string, total, amount, tax float64, seller, taxNo, plate string) invoiceFlatRow {
	return invoiceFlatRow{
		KnowledgeID: kid, Title: "t-" + kid, Category: cat, InvoiceDate: date,
		TotalAmount: total, Amount: amount, Tax: tax, HasTax: tax > 0,
		SellerName: seller, SellerTaxNo: taxNo, Plate: plate,
	}
}

func baseQuery() InvoiceAnalyticsQuery {
	return InvoiceAnalyticsQuery{StartDate: "2026-01-01", EndDate: "2026-12-31", Basis: "total"}
}

// ① 除零安全
func TestRound116GrowthAndRatioZeroBase(t *testing.T) {
	if growthPtr(100, 0) != nil {
		t.Fatal("基期为 0 时涨跌幅必须返回 nil（前端显示 --），不得返回 +Inf")
	}
	if ratioPtr(100, 0) != nil {
		t.Fatal("分母为 0 时占比必须返回 nil")
	}
	if v := growthPtr(150, 100); v == nil || *v != 50 {
		t.Fatalf("150 vs 100 应为 +50%%，实际 %v", v)
	}
	if v := growthPtr(50, 100); v == nil || *v != -50 {
		t.Fatalf("50 vs 100 应为 -50%%，实际 %v", v)
	}
}

// ② 金额口径
func TestRound116BasisSwitch(t *testing.T) {
	rows := []invoiceFlatRow{
		mkRow("k1", "油费发票", "2026-03-10", 113, 100, 13, "中石化", "TAX1", ""),
		mkRow("k2", "油费发票", "2026-03-20", 226, 200, 26, "中石化", "TAX1", ""),
	}
	q := baseQuery()
	rTotal := buildAnalyticsResult(rows, q)
	if rTotal.KPI.TotalAmount != 339 {
		t.Fatalf("价税合计口径应为 339，实际 %v", rTotal.KPI.TotalAmount)
	}
	q.Basis = "amount"
	rAmt := buildAnalyticsResult(rows, q)
	if rAmt.KPI.Amount != 300 {
		t.Fatalf("不含税口径 amount 应为 300，实际 %v", rAmt.KPI.Amount)
	}
	// 有效税率 = tax / amount
	if rAmt.KPI.EffectiveTaxRate == nil || *rAmt.KPI.EffectiveTaxRate <= 0 {
		t.Fatal("有效税率必须可算")
	}
}

// ③ 销售方税号归并 + CR5
func TestRound116SellerMergeAndCR5(t *testing.T) {
	rows := []invoiceFlatRow{
		// 同一税号、名称写法不同 → 必须归并为一条
		mkRow("k1", "油费发票", "2026-02-01", 100, 88, 12, "中石化重庆分公司", "TAX_A", ""),
		mkRow("k2", "油费发票", "2026-02-02", 200, 176, 24, "中国石化重庆", "TAX_A", ""),
		mkRow("k3", "办公费", "2026-02-03", 50, 44, 6, "某文具店", "TAX_B", ""),
		mkRow("k4", "办公费", "2026-02-04", 30, 26, 4, "某打印店", "TAX_C", ""),
	}
	res := buildAnalyticsResult(rows, baseQuery())
	if len(res.SellersTop) != 3 {
		t.Fatalf("同税号必须归并，期望 3 个销售方，实际 %d", len(res.SellersTop))
	}
	if res.SellersTop[0].TotalAmount != 300 {
		t.Fatalf("归并后第一名应为 300，实际 %v", res.SellersTop[0].TotalAmount)
	}
	// CR5：全部 3 家（<5）时集中度应为 100%
	if res.CR5Ratio == nil || *res.CR5Ratio != 100 {
		t.Fatalf("不足 5 家时 CR5 应为 100%%，实际 %v", res.CR5Ratio)
	}
}

// ④ 车牌月度矩阵
func TestRound116PlateMonthlyMatrix(t *testing.T) {
	rows := []invoiceFlatRow{
		mkRow("k1", "通行费发票", "2026-01-15", 100, 88, 12, "高速", "", "渝A12345"),
		mkRow("k2", "通行费发票", "2026-03-15", 200, 176, 24, "高速", "", "渝A12345"),
		mkRow("k3", "通行费发票", "2026-02-15", 50, 44, 6, "高速", "", "渝B67890"),
	}
	res := buildAnalyticsResult(rows, baseQuery())
	if len(res.Plates.Ranking) != 2 {
		t.Fatalf("应有 2 个车牌，实际 %d", len(res.Plates.Ranking))
	}
	if res.Plates.Ranking[0].Plate != "渝A12345" || res.Plates.Ranking[0].TotalAmount != 300 {
		t.Fatalf("第一名应为渝A12345/300，实际 %+v", res.Plates.Ranking[0])
	}
	// 月度矩阵必须 12 列且落在正确月份
	var m1 *InvoicePlateMonthly
	for i := range res.Plates.Monthly {
		if res.Plates.Monthly[i].Plate == "渝A12345" {
			m1 = &res.Plates.Monthly[i]
		}
	}
	if m1 == nil || len(m1.Values) != 12 {
		t.Fatal("车牌月度矩阵必须 12 列")
	}
	if m1.Values[0] != 100 || m1.Values[2] != 200 || m1.Values[1] != 0 {
		t.Fatalf("月份落位错误：%v", m1.Values)
	}
}

// ⑤ 全分类月度矩阵含自定义分类
func TestRound116CategoryMonthlyIncludesCustom(t *testing.T) {
	rows := []invoiceFlatRow{
		mkRow("k1", "油费发票", "2026-05-01", 100, 88, 12, "a", "", ""),
		mkRow("k2", "电话费", "2026-05-02", 30, 26, 4, "电信", "", ""), // 自定义分类
		mkRow("k3", "电话费", "2026-08-02", 70, 62, 8, "电信", "", ""),
	}
	res := buildAnalyticsResult(rows, baseQuery())
	var phone *InvoiceCategoryMonthly
	for i := range res.CategoryMonthly {
		if res.CategoryMonthly[i].Category == "电话费" {
			phone = &res.CategoryMonthly[i]
		}
	}
	if phone == nil {
		t.Fatal("自定义分类「电话费」必须出现在全分类月度矩阵")
	}
	if len(phone.Values) != 12 || phone.Values[4] != 30 || phone.Values[7] != 70 {
		t.Fatalf("电话费月度落位错误：%v", phone.Values)
	}
	// 分类汇总也必须覆盖
	found := false
	for _, c := range res.Categories {
		if c.Category == "电话费" {
			found = true
		}
	}
	if !found {
		t.Fatal("分类汇总必须覆盖自定义分类")
	}
}

// ⑥ 异常 4 分类
func TestRound116ExceptionsFourKinds(t *testing.T) {
	rows := []invoiceFlatRow{
		// 缺票号 + 金额 0
		{KnowledgeID: "k1", Title: "坏票", Category: "办公费", InvoiceDate: "2026-04-01"},
		// 重复票号
		{KnowledgeID: "k2", Title: "重复1", Category: "办公费", InvoiceDate: "2026-04-02", InvoiceNo: "NO123", TotalAmount: 10},
		{KnowledgeID: "k3", Title: "重复2", Category: "办公费", InvoiceDate: "2026-04-03", InvoiceNo: "NO123", TotalAmount: 10},
		// 提取失败
		{KnowledgeID: "k4", Title: "失败文件", ExtractStatus: "failed", InvoiceDate: "2026-04-04", TotalAmount: 5},
	}
	res := buildAnalyticsResult(rows, baseQuery())
	if res.ExceptionCounts.MissingFields < 1 {
		t.Fatalf("应检出字段缺失，实际 %+v", res.ExceptionCounts)
	}
	if res.ExceptionCounts.Duplicate < 1 {
		t.Fatalf("应检出重复票号，实际 %+v", res.ExceptionCounts)
	}
	if res.ExceptionCounts.ExtractFailed < 1 {
		t.Fatalf("应检出提取失败，实际 %+v", res.ExceptionCounts)
	}
	if res.ExceptionCounts.Total != res.ExceptionCounts.ExtractFailed+
		res.ExceptionCounts.Duplicate+res.ExceptionCounts.MissingFields+
		res.ExceptionCounts.MonthlySpike {
		t.Fatal("Total 必须等于四类之和")
	}
}

// ⑦ 税率分桶（0.13 与 13 两种存法）
func TestRound116TaxRateBuckets(t *testing.T) {
	r13a := mkRow("k1", "办公费", "2026-06-01", 113, 100, 13, "a", "", "")
	r13a.TaxRate, r13a.HasRate = 0.13, true
	r13b := mkRow("k2", "办公费", "2026-06-02", 109, 100, 9, "b", "", "")
	r13b.TaxRate, r13b.HasRate = 9, true // 整数百分比写法
	buckets := buildTaxRateBuckets([]invoiceFlatRow{r13a, r13b})
	var b13, b9 *InvoiceTaxRateBucket
	for i := range buckets {
		switch buckets[i].Label {
		case "13%":
			b13 = &buckets[i]
		case "9%":
			b9 = &buckets[i]
		}
	}
	if b13 == nil || b13.InvoiceCount != 1 {
		t.Fatalf("0.13 必须归入 13%% 桶，实际 %+v", b13)
	}
	if b9 == nil || b9.InvoiceCount != 1 {
		t.Fatalf("9 必须归入 9%% 桶，实际 %+v", b9)
	}
}

// ⑧ 去年同期窗口（shiftYear）
func TestRound116PrevYearWindow(t *testing.T) {
	if got := shiftYear("2026-01-01", -1); got != "2025-01-01" {
		t.Fatalf("shiftYear 错误：%s", got)
	}
	// 闰日落到 2/28
	if got := shiftYear("2024-02-29", -1); got != "2023-02-28" {
		t.Fatalf("闰日回退错误：%s", got)
	}
	// 同比：本期 2026 有 300，去年 2025 有 100 → +200%
	rows := []invoiceFlatRow{
		mkRow("k1", "办公费", "2026-03-01", 300, 265, 35, "a", "", ""),
		mkRow("k2", "办公费", "2025-03-01", 100, 88, 12, "a", "", ""),
	}
	res := buildAnalyticsResult(rows, baseQuery())
	if res.KPI.YoY.PrevTotal != 100 {
		t.Fatalf("去年同期应为 100，实际 %v", res.KPI.YoY.PrevTotal)
	}
	if res.KPI.YoY.TotalPct == nil || *res.KPI.YoY.TotalPct != 200 {
		t.Fatalf("同比应为 +200%%，实际 %v", res.KPI.YoY.TotalPct)
	}
}

// ⑨ 月度序列固定 1–12
func TestRound116MonthlyFixedTwelve(t *testing.T) {
	rows := []invoiceFlatRow{mkRow("k1", "办公费", "2026-11-01", 10, 9, 1, "a", "", "")}
	res := buildAnalyticsResult(rows, baseQuery())
	if len(res.Monthly) != 12 {
		t.Fatalf("月度序列必须固定 12 项，实际 %d", len(res.Monthly))
	}
	if res.Monthly[0].Month != 1 || res.Monthly[11].Month != 12 {
		t.Fatal("月度序列必须 1..12 连续")
	}
	if res.Monthly[10].TotalAmount != 10 {
		t.Fatalf("11 月金额落位错误：%v", res.Monthly[10].TotalAmount)
	}
}

// ⑩ 空数据不 panic
func TestRound116EmptyRows(t *testing.T) {
	res := buildAnalyticsResult(nil, baseQuery())
	if res == nil {
		t.Fatal("空数据必须返回非 nil 结构")
	}
	if res.KPI.InvoiceCount != 0 || len(res.Monthly) != 12 {
		t.Fatal("空数据时 KPI 为 0、月度仍应 12 项")
	}
	if res.KPI.YoY.TotalPct != nil {
		t.Fatal("空数据同比必须为 nil")
	}
}
