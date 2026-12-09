package service

import (
	"strings"
	"testing"
)

// 第 107 轮：按「表格合计 == 票面合计」回填明细。
//
// 事故形态（真机 2026.11月电费发票.pdf P2）：
//   第 106 轮 PDF 兜底补出整张 P2 票时只写了 invoice_no / total_amount 等标量，
//   items 为空 → 详情抽屉「项目明细」整块消失。
//   而 chunk 里其实有完整的 5 行代征基金表格，金额合计 27390.19 与票面价税合计
//   逐分相等 —— 这是确定性信号。

// round107P2Table 复刻生产库 chunk 里 P2 明细表的真实 HTML 形态。
const round107P2Table = `<table>
<tr><td colspan="8">项目名称 规格型号 单位 数量 单价 金额 税率/征收率 税额</td></tr>
<tr><td colspan="2">*电网企业代收国家重大水利工程建设基金*代征基金</td><td>千瓦时</td><td colspan="2">577558 0.00196899705311</td><td>1137.21</td><td>不征税</td><td></td></tr>
<tr><td colspan="2">*电网企业代收农网还贷资金*代征基金</td><td>千瓦时</td><td colspan="2">577558 0.02</td><td>11551.16</td><td>不征税</td><td></td></tr>
<tr><td colspan="2">*电网企业代收水库移民后期扶持基金*代征基金(大中型水库)</td><td>千瓦时</td><td colspan="2">577558 0.00622500251057</td><td>3595.30</td><td>不征税</td><td></td></tr>
<tr><td colspan="2">*电网企业代收可再生能源发展基金*代征基金</td><td>千瓦时</td><td colspan="2">577558 0.018730136194114</td><td>10817.74</td><td>不征税</td><td></td></tr>
<tr><td colspan="2">*电网企业代收水库移民后期扶持基金*代征基金(小型水库)</td><td>千瓦时</td><td colspan="2">577558 0.000500001731428</td><td>288.78</td><td>不征税</td><td></td></tr>
<tr><td colspan="5">合 计</td><td colspan="3">¥27390.19</td></tr>
</table>`

// TestRound107FillItemsByTableTotal P2 的 5 行明细必须被回填，且金额/税额正确。
func TestRound107FillItemsByTableTotal(t *testing.T) {
	total := 27390.19
	invoices := []InvoiceExtractionItem{
		{PageNo: 1, InvoiceNo: "26507000000351962606", TotalAmount: floatPtr107(377121.09)},
		// P2：第 106 轮补出来的形态 —— 有票号、有价税合计，但明细为空
		{PageNo: 2, InvoiceNo: "26507000000351962607", TotalAmount: &total},
	}
	n := FillInvoiceItemsByTableTotal(invoices, round107P2Table)
	if n != 1 {
		t.Fatalf("必须回填 1 张票的明细，实际 %d", n)
	}
	p2 := invoices[1]
	if len(p2.Items) != 5 {
		t.Fatalf("P2 必须有 5 行明细，实际 %d", len(p2.Items))
	}
	sum := 0.0
	for _, it := range p2.Items {
		if it.Amount == nil {
			t.Fatalf("明细行金额不得为空：%+v", it)
		}
		sum += *it.Amount
		if it.Name == "" || !strings.Contains(it.Name, "代征基金") {
			t.Fatalf("明细行名称错误：%q", it.Name)
		}
		if it.Unit != "千瓦时" {
			t.Fatalf("明细行单位错误：%q", it.Unit)
		}
	}
	if !moneyEqual(sum, 27390.19) {
		t.Fatalf("明细金额合计必须为 27390.19，实际 %.2f", sum)
	}
	// 不含税金额 = 行金额合计（不征税票：amount == total）
	if p2.Amount == nil || !moneyEqual(*p2.Amount, 27390.19) {
		t.Fatalf("P2 不含税金额错误：%v", p2.Amount)
	}
	// 税额：不征税 → 0
	if p2.Tax == nil || !moneyEqual(*p2.Tax, 0) {
		t.Fatalf("P2 税额应为 0，实际 %v", p2.Tax)
	}
	// P1 已有明细集合外，不该被这张表污染
	if len(invoices[0].Items) != 0 {
		t.Fatalf("P1 明细合计不匹配时不得被回填，实际 %d 行", len(invoices[0].Items))
	}
}

// TestRound107FillItemsSkipsWhenAlreadyPresent 已有明细的记录绝不覆盖。
func TestRound107FillItemsSkipsWhenAlreadyPresent(t *testing.T) {
	total := 27390.19
	existing := InvoiceExtractionLine{Name: "*人工填写*", Amount: floatPtr107(27390.19)}
	invoices := []InvoiceExtractionItem{
		{PageNo: 2, InvoiceNo: "X", TotalAmount: &total, Items: []InvoiceExtractionLine{existing}},
	}
	if n := FillInvoiceItemsByTableTotal(invoices, round107P2Table); n != 0 {
		t.Fatalf("已有明细时不得回填，实际 %d", n)
	}
	if len(invoices[0].Items) != 1 || invoices[0].Items[0].Name != "*人工填写*" {
		t.Fatalf("已有明细被改写：%+v", invoices[0].Items)
	}
}

// TestRound107FillItemsNoMatchNoWrite 合计对不上时一律不写（防串票）。
func TestRound107FillItemsNoMatchNoWrite(t *testing.T) {
	other := 999.99
	invoices := []InvoiceExtractionItem{
		{PageNo: 3, InvoiceNo: "Y", TotalAmount: &other},
	}
	if n := FillInvoiceItemsByTableTotal(invoices, round107P2Table); n != 0 {
		t.Fatalf("合计不匹配时不得回填，实际 %d", n)
	}
	if len(invoices[0].Items) != 0 {
		t.Fatalf("不匹配时不得写入明细：%+v", invoices[0].Items)
	}
}

// TestRound107TableUsedOnce 同一张表不得分配给两张票。
func TestRound107TableUsedOnce(t *testing.T) {
	total := 27390.19
	invoices := []InvoiceExtractionItem{
		{PageNo: 1, InvoiceNo: "A", TotalAmount: &total},
		{PageNo: 2, InvoiceNo: "B", TotalAmount: &total},
	}
	n := FillInvoiceItemsByTableTotal(invoices, round107P2Table)
	if n != 1 {
		t.Fatalf("一张表只能分配给一张票，实际回填 %d", n)
	}
}

// TestRound107ParseHTMLItemRowRejectsHeader 表头/合计行不得被当成明细。
func TestRound107ParseHTMLItemRowRejectsHeader(t *testing.T) {
	cases := [][]string{
		{"项目名称", "规格型号", "单位", "数量", "单价", "金额", "税率", "税额"},
		{"合 计", "27390.19"},
		{"价税合计(大写)", "贰万柒仟叁佰玖拾圆壹角玖分"},
	}
	for _, c := range cases {
		if _, ok := parseHTMLItemRow(c); ok {
			t.Fatalf("不得把表头/合计行当明细：%v", c)
		}
	}
}

// TestRound107ParseHTMLItemRowTollLike 通行费形态（列更多）也必须能解析。
func TestRound107ParseHTMLItemRowTollLike(t *testing.T) {
	cells := []string{
		"*经营租赁*通行费", "无", "次", "1", "93.32", "93.32", "9%", "7.71",
	}
	row, ok := parseHTMLItemRow(cells)
	if !ok {
		t.Fatal("通行费行必须能解析")
	}
	if row.Amount == nil || !moneyEqual(*row.Amount, 93.32) {
		t.Fatalf("通行费金额错误：%v", row.Amount)
	}
	if row.TaxAmt == nil || !moneyEqual(*row.TaxAmt, 7.71) {
		t.Fatalf("通行费税额错误：%v", row.TaxAmt)
	}
	if row.TaxRate == nil || *row.TaxRate != 9 {
		t.Fatalf("通行费税率错误：%v", row.TaxRate)
	}
}

func floatPtr107(v float64) *float64 { return &v }

// TestRound107ItemsAmountRoundedToCent 明细金额合计必须精确到分（无浮点尾差）。
//
// 真机事故：5 个两位小数逐项相加得到 27390.189999999995，落库后金额列
// 与票面 27390.19 不等。
func TestRound107ItemsAmountRoundedToCent(t *testing.T) {
	total := 27390.19
	invoices := []InvoiceExtractionItem{
		{PageNo: 2, InvoiceNo: "26507000000351962607", TotalAmount: &total},
	}
	FillInvoiceItemsByTableTotal(invoices, round107P2Table)
	if invoices[0].Amount == nil {
		t.Fatal("不含税金额必须被回填")
	}
	if got := *invoices[0].Amount; got != 27390.19 {
		t.Fatalf("不含税金额必须是精确 27390.19，实际 %v（存在浮点尾差）", got)
	}
}
