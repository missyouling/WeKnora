// 第 104 轮门禁：多票提取的票号与序号语义。
//
// 事故形态：`2026.11月电费发票.pdf` 同一文件 2 张票，P1 正确为 20 位全电票号，
// P2 的 invoice_no 落成空串；前端 `invoiceNo || fileName` 于是把**文件名**显示成
// 发票号码 —— 用户按票号搜索/打印/核对全部失效，而且看起来"像真数据"。
package service

import "testing"

// TestRound104MultiInvoiceNoNeverFallsBackToFileName 多票场景票号不得被文件名顶替。
func TestRound104MultiInvoiceNoNeverFallsBackToFileName(t *testing.T) {
	const fileName = "2026.11月电费发票.pdf"
	const realNo = "26507000000351962606"

	res := &InvoiceExtractionResult{
		Kind: "invoice",
		Invoices: []InvoiceExtractionItem{
			{InvoiceNo: realNo, Page: 1, PageNo: 1},
			{InvoiceNo: "", Page: 2, PageNo: 2},
		},
	}
	NormalizeInvoiceExtractionResult(res)

	for i, inv := range res.Invoices {
		if inv.InvoiceNo == fileName {
			t.Fatalf("第 %d 张票的发票号码被填成了文件名 %q", i+1, fileName)
		}
		if i == 1 && inv.InvoiceNo == realNo {
			t.Fatalf("第 %d 张票串用了第一张的票号 %q", i+1, realNo)
		}
		for _, r := range inv.InvoiceNo {
			if r < '0' || r > '9' {
				t.Fatalf("第 %d 张票的发票号码 %q 含非数字字符", i+1, inv.InvoiceNo)
			}
		}
	}
	// 模型未给出的票号必须保持空（前端显示占位），绝不伪造
	if res.Invoices[1].InvoiceNo != "" {
		t.Fatalf("模型未给出的票号必须保持空串，实际 %q", res.Invoices[1].InvoiceNo)
	}
}

// TestRound104OrdinalIsCompleteInvoiceNotPhysicalPage 序号 = 完整发票次序。
//
// 一张发票的项目明细跨 2~3 页 PDF 时仍只是 1 条记录、只占 1 个序号：
// Page 是完整发票序号（前端 P1/P2 用它），PageNo 是物理起始页（预览/打印定位用它）。
func TestRound104OrdinalIsCompleteInvoiceNotPhysicalPage(t *testing.T) {
	res := &InvoiceExtractionResult{
		Kind: "invoice",
		Invoices: []InvoiceExtractionItem{
			{InvoiceNo: "26507000000000000001", PageNo: 1}, // 完整发票 1：跨第 1~3 页
			{InvoiceNo: "26507000000000000002", PageNo: 4}, // 完整发票 2：从第 4 页起
		},
	}
	NormalizeInvoiceExtractionResult(res)

	if res.Invoices[0].Page != 1 {
		t.Fatalf("第一张完整发票序号必须是 1，实际 %d", res.Invoices[0].Page)
	}
	if res.Invoices[1].Page != 2 {
		t.Fatalf("第二张完整发票序号必须是 2（不是物理页 4），实际 %d", res.Invoices[1].Page)
	}
	if res.Invoices[0].PageNo != 1 || res.Invoices[1].PageNo != 4 {
		t.Fatalf("物理起始页必须保留：%d / %d", res.Invoices[0].PageNo, res.Invoices[1].PageNo)
	}
}

// TestRound104SingleInvoiceAcrossPagesKeepsOneRecord 跨页单票仍是 1 条记录。
func TestRound104SingleInvoiceAcrossPagesKeepsOneRecord(t *testing.T) {
	res := &InvoiceExtractionResult{
		Kind: "invoice",
		Invoices: []InvoiceExtractionItem{
			{InvoiceNo: "26507000000000000009", PageNo: 1}, // 单张完整发票，物理占 3 页
		},
	}
	NormalizeInvoiceExtractionResult(res)
	if len(res.Invoices) != 1 {
		t.Fatalf("跨页单票必须仍是 1 条记录，实际 %d", len(res.Invoices))
	}
	if res.Invoices[0].Page != 1 {
		t.Fatalf("唯一一张票序号为 1，实际 %d", res.Invoices[0].Page)
	}
}

// TestRound104EmptyInvoiceNoIsNotFabricated 空票号不得被任何兜底逻辑填成非数字。
func TestRound104EmptyInvoiceNoIsNotFabricated(t *testing.T) {
	res := &InvoiceExtractionResult{
		Kind: "invoice",
		Invoices: []InvoiceExtractionItem{
			{InvoiceNo: "", InvoiceType: "电费发票", PageNo: 2, TotalAmount: floatPtr(27390.19)},
		},
	}
	NormalizeInvoiceExtractionResult(res)
	if len(res.Invoices) != 1 {
		t.Fatalf("单票必须保留，实际 %d", len(res.Invoices))
	}
	if got := res.Invoices[0].InvoiceNo; got != "" {
		t.Fatalf("空票号必须保持空串，实际 %q", got)
	}
}

func floatPtr(v float64) *float64 { return &v }
