package service

import (
	"context"
	"strings"
	"testing"
)

// TestRound106PDFInvoiceNoRegex PDF 文本层票号正则必须能命中真实形态。
//
// 真机形态（pdftotext 输出）：`发票号码:26507000000351962607`（无空格、半角冒号）
// 也有 `发票号码: 26507000000351962606`（有空格）。
func TestRound106PDFInvoiceNoRegex(t *testing.T) {
	cases := []struct {
		text string
		want string
	}{
		{"电子发票（普通发票）  发票号码:26507000000351962607", "26507000000351962607"},
		{"发票号码: 26507000000351962606 开票日期: 2026年12月05日", "26507000000351962606"},
		{"发票号码：26507000000351962608", "26507000000351962608"},
		{"发票号码 26507000000351962609 开票日期", "26507000000351962609"},
	}
	for _, c := range cases {
		m := rePDFInvoiceNoLabel.FindStringSubmatch(c.text)
		if len(m) < 2 {
			t.Fatalf("必须命中票号：%q", c.text)
		}
		if m[1] != c.want {
			t.Fatalf("票号提取错误：want %q got %q（原文 %q）", c.want, m[1], c.text)
		}
	}
}

// TestRound106PDFInvoiceNoRegexNoFalsePositive 正则不得把普通数字当票号。
func TestRound106PDFInvoiceNoRegexNoFalsePositive(t *testing.T) {
	// 没有「发票号码」标签的裸数字不应命中
	if m := rePDFInvoiceNoLabel.FindStringSubmatch("合计金额 12345678 元"); len(m) >= 2 {
		t.Fatalf("无标签时不得命中，实际 %v", m)
	}
}

// TestRound106FillInvoiceNosFromPDFEmptyInput 空输入必须安全返回 nil。
func TestRound106FillInvoiceNosFromPDFEmptyInput(t *testing.T) {
	if p := FillInvoiceNosFromPDF(context.Background(), nil, []byte("x")); p != nil {
		t.Fatalf("空 records 必须返回 nil，实际 %+v", p)
	}
	recs := NewGenericRecords([]InvoiceExtractionItem{{InvoiceNo: ""}})
	if p := FillInvoiceNosFromPDF(context.Background(), recs, nil); p != nil {
		t.Fatalf("空 pdf 必须返回 nil，实际 %+v", p)
	}
	// 非法 PDF 字节必须安全失败（不 panic、返回 nil）
	if p := FillInvoiceNosFromPDF(context.Background(), recs, []byte("not a pdf")); p != nil {
		t.Fatalf("非法 PDF 必须返回 nil，实际 %+v", p)
	}
}

// TestRound106FillInvoiceNosNeverOverwrites 已有票号绝不能被 PDF 文本层覆盖。
func TestRound106FillInvoiceNosNeverOverwrites(t *testing.T) {
	recs := NewGenericRecords([]InvoiceExtractionItem{
		{PageNo: 1, InvoiceNo: "MODEL_GIVEN_VALUE"},
	})
	// 用非法 PDF：即使能解析也不应触碰已有值
	FillInvoiceNosFromPDF(context.Background(), recs, []byte("not a pdf"))
	v, _ := recs[0].textValue("invoice_no")
	if strings.TrimSpace(v) != "MODEL_GIVEN_VALUE" {
		t.Fatalf("已有票号被覆盖：%q", v)
	}
}

// TestRound106PDFPageTextsRejectsGarbage 非 PDF 输入必须返回 error 而非 panic。
func TestRound106PDFPageTextsRejectsGarbage(t *testing.T) {
	if _, err := pdfPageTexts([]byte("garbage bytes")); err == nil {
		t.Fatal("非 PDF 字节必须返回 error")
	}
	if _, err := pdfPageTexts(nil); err == nil {
		t.Fatal("空字节必须返回 error")
	}
}

// TestRound106ParsePDFInvoicePage PDF 页解析必须读出票面要素。
func TestRound106ParsePDFInvoicePage(t *testing.T) {
	// 模拟 pdftotext 的真实形态：标签与值被换行拆开
	text := `电子发票（普通发票）
发票号码:26507000000351962607
开票日期:2026年12月05日
购买方 名称:重庆星达铜业有限公司 统一社会信用代码/纳税人识别号:91500227MA5U54AJ0A
销售方 名称:国网重庆市电力公司璧山供电分公司 统一社会信用代码/纳税人识别号:915002274507004509
合   计   ¥27390.19
价税合计（大写）（小写）¥27390.19
税率/征收率 13%`
	snap, ok := parsePDFInvoicePage(2, text)
	if !ok {
		t.Fatal("必须识别为发票页")
	}
	if snap.PageNo != 2 {
		t.Fatalf("页码错误：%d", snap.PageNo)
	}
	if snap.InvoiceNo != "26507000000351962607" {
		t.Fatalf("票号错误：%q", snap.InvoiceNo)
	}
	if snap.InvoiceDate != "2026-12-05" {
		t.Fatalf("日期错误：%q", snap.InvoiceDate)
	}
	if !snap.HasTotal || snap.TotalAmount != 27390.19 {
		t.Fatalf("价税合计错误：%v %v", snap.HasTotal, snap.TotalAmount)
	}
	if snap.BuyerTaxNo != "91500227MA5U54AJ0A" {
		t.Fatalf("购方税号错误：%q", snap.BuyerTaxNo)
	}
	if snap.SellerTaxNo != "915002274507004509" {
		t.Fatalf("销方税号错误：%q", snap.SellerTaxNo)
	}
}

// TestRound106ParsePDFInvoicePageRejectsNonInvoice 非发票页必须被排除。
func TestRound106ParsePDFInvoicePageRejectsNonInvoice(t *testing.T) {
	if _, ok := parsePDFInvoicePage(1, "电费账单 账单周期 户号 5001654065328 本期电费 404511.28元"); ok {
		t.Fatal("无票号锚点的账单页不得被当成发票页")
	}
	if _, ok := parsePDFInvoicePage(1, ""); ok {
		t.Fatal("空页不得被当成发票页")
	}
}

// TestRound106BuildInvoicesFromPDFSnapshots 缺失的整张票必须被补出来。
//
// 事故形态：PDF 有 2 张票，LLM 只提到 P1（P2 抬头被图化）。
func TestRound106BuildInvoicesFromPDFSnapshots(t *testing.T) {
	existing := []InvoiceExtractionItem{
		{PageNo: 1, InvoiceNo: "26507000000351962606"},
	}
	snaps := []PDFInvoicePageSnapshot{
		{PageNo: 1, InvoiceNo: "26507000000351962606", HasTotal: true, TotalAmount: 377121.09},
		{PageNo: 2, InvoiceNo: "26507000000351962607", HasTotal: true, TotalAmount: 27390.19,
			InvoiceDate: "2026-12-05"},
	}
	added := BuildInvoicesFromPDFSnapshots(existing, snaps)
	if len(added) != 1 {
		t.Fatalf("必须补出 1 张缺失票，实际 %d", len(added))
	}
	if added[0].InvoiceNo != "26507000000351962607" {
		t.Fatalf("补出的票号错误：%q", added[0].InvoiceNo)
	}
	if added[0].TotalAmount == nil || *added[0].TotalAmount != 27390.19 {
		t.Fatal("补出的价税合计错误")
	}
	if added[0].PageNo != 2 {
		t.Fatalf("补出的页码错误：%d", added[0].PageNo)
	}
}

// TestRound106BuildInvoicesNoDuplicate 已有票号不得被重复补。
func TestRound106BuildInvoicesNoDuplicate(t *testing.T) {
	existing := []InvoiceExtractionItem{
		{PageNo: 1, InvoiceNo: "26507000000351962606"},
		{PageNo: 2, InvoiceNo: "26507000000351962607"},
	}
	snaps := []PDFInvoicePageSnapshot{
		{PageNo: 1, InvoiceNo: "26507000000351962606"},
		{PageNo: 2, InvoiceNo: "26507000000351962607"},
	}
	if added := BuildInvoicesFromPDFSnapshots(existing, snaps); len(added) != 0 {
		t.Fatalf("两张票都已存在时不得补任何票，实际补了 %d 张", len(added))
	}
}

// TestRound106BuildInvoicesEmptySnapshots 空快照必须安全返回 nil。
func TestRound106BuildInvoicesEmptySnapshots(t *testing.T) {
	if got := BuildInvoicesFromPDFSnapshots(nil, nil); got != nil {
		t.Fatalf("空快照必须返回 nil，实际 %v", got)
	}
}
