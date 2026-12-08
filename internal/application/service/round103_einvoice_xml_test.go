// 第 103 轮门禁：中国数电发票 XML 的确定性解析 + 目标分类锁定 + 非数电回落。
//
// 需求逐条：
//  ① 标准数电 XML（<EInvoice> / <IssuItemInformation>）必须确定性解析出
//     表头全字段与**全部**明细行，金额/税额/税率零误差；
//  ② 分类一律以**用户上传时选择的分类**为准，XML 里的票种名称不得覆盖；
//  ③ 非数电 XML / 二进制 / 残缺结构必须返回 ErrNotEInvoiceXML，
//     由调用方回落文本/LLM 通道，绝不崩溃、绝不丢文件。
package service

import (
	"encoding/json"
	"errors"
	"testing"
)

const testEInvoiceXML = `<?xml version="1.0" encoding="UTF-8"?>
<EInvoice>
  <Header>
    <EIid>test-einvoice-103</EIid>
    <EInvoiceType>01</EInvoiceType>
    <GeneralOrSpecialVAT>
      <GeneralOrSpecialVATCode>01</GeneralOrSpecialVATCode>
      <GeneralOrSpecialVATName>电子发票（增值税专用发票）</GeneralOrSpecialVATName>
    </GeneralOrSpecialVAT>
    <SellerInformation>
      <SellerId>91500000MA5U1234XX</SellerId>
      <SellerName>重庆测试电力有限公司</SellerName>
    </SellerInformation>
    <BuyerInformation>
      <BuyerId>91500000MA5U9999YY</BuyerId>
      <BuyerName>重庆示例物流有限公司</BuyerName>
    </BuyerInformation>
    <BasicInformation>
      <TotalAmWithoutTax>1000.00</TotalAmWithoutTax>
      <TotalTaxAm>130.00</TotalTaxAm>
      <TotalTax-includedAmount>1130.00</TotalTax-includedAmount>
      <IssuDate>2026-12-01</IssuDate>
      <InvoiceNumber>26507000000103000001</InvoiceNumber>
      <Drawer>张开票</Drawer>
    </BasicInformation>
    <IssuItemInformation>
      <ItemName>电费</ItemName>
      <SpecMod>10kV</SpecMod>
      <MeaUnits>度</MeaUnits>
      <Quantity>5000</Quantity>
      <UnPrice>0.2</UnPrice>
      <Amount>1000.00</Amount>
      <TaxRate>13%</TaxRate>
      <ComTaxAm>130.00</ComTaxAm>
    </IssuItemInformation>
    <IssuItemInformation>
      <ItemName>基本电费</ItemName>
      <SpecMod>-</SpecMod>
      <MeaUnits>月</MeaUnits>
      <Quantity>1</Quantity>
      <UnPrice>300</UnPrice>
      <Amount>300.00</Amount>
      <TaxRate>13%</TaxRate>
      <ComTaxAm>39.00</ComTaxAm>
    </IssuItemInformation>
    <Remark>2026年11月电费</Remark>
  </Header>
</EInvoice>`

// TestRound103ParseStandardEInvoiceXML 标准数电 XML 表头 + 多明细确定性解析。
func TestRound103ParseStandardEInvoiceXML(t *testing.T) {
	doc, err := ParseChinaEInvoiceXML([]byte(testEInvoiceXML))
	if err != nil {
		t.Fatalf("解析标准数电 XML 失败: %v", err)
	}
	if doc.InvoiceNo != "26507000000103000001" {
		t.Fatalf("发票号码错误: %q", doc.InvoiceNo)
	}
	if doc.InvoiceDate != "2026-12-01" {
		t.Fatalf("开票日期应归一为 YYYY-MM-DD，实际 %q", doc.InvoiceDate)
	}
	if doc.BuyerName != "重庆示例物流有限公司" || doc.BuyerTaxNo != "91500000MA5U9999YY" {
		t.Fatalf("购买方信息错误: %q / %q", doc.BuyerName, doc.BuyerTaxNo)
	}
	if doc.SellerName != "重庆测试电力有限公司" || doc.SellerTaxNo != "91500000MA5U1234XX" {
		t.Fatalf("销售方信息错误: %q / %q", doc.SellerName, doc.SellerTaxNo)
	}
	if doc.Issuer != "张开票" {
		t.Fatalf("开票人错误: %q", doc.Issuer)
	}
	if doc.Remark != "2026年11月电费" {
		t.Fatalf("备注错误: %q", doc.Remark)
	}
	// 金额必须精确（确定性解析的核心价值：零误差）
	if doc.Amount == nil || *doc.Amount != 1000 {
		t.Fatalf("金额应为 1000，实际 %v", doc.Amount)
	}
	if doc.Tax == nil || *doc.Tax != 130 {
		t.Fatalf("税额应为 130，实际 %v", doc.Tax)
	}
	if doc.TotalAmount == nil || *doc.TotalAmount != 1130 {
		t.Fatalf("价税合计应为 1130，实际 %v", doc.TotalAmount)
	}
	// 两条明细都要在，且字段完整
	if len(doc.Items) != 2 {
		t.Fatalf("明细行应为 2 条，实际 %d", len(doc.Items))
	}
	first := doc.Items[0]
	if first.Name != "电费" || first.Spec != "10kV" || first.Unit != "度" {
		t.Fatalf("首行基本信息错误: %+v", first)
	}
	if first.Qty == nil || *first.Qty != 5000 {
		t.Fatalf("首行数量应为 5000，实际 %v", first.Qty)
	}
	if first.Price == nil || *first.Price != 0.2 {
		t.Fatalf("首行单价应为 0.2，实际 %v", first.Price)
	}
	if first.TaxRate == nil || *first.TaxRate != 13 {
		t.Fatalf("首行税率应为 13（百分数），实际 %v", first.TaxRate)
	}
	if first.TaxAmt == nil || *first.TaxAmt != 130 {
		t.Fatalf("首行税额应为 130，实际 %v", first.TaxAmt)
	}
	if doc.Items[1].Name != "基本电费" || doc.Items[1].Amount == nil || *doc.Items[1].Amount != 300 {
		t.Fatalf("第二行错误: %+v", doc.Items[1])
	}
}

// TestRound103FlatAndDecimalTaxRate 扁平结构 + 小数税率 + 带千分位金额。
func TestRound103FlatAndDecimalTaxRate(t *testing.T) {
	flat := `<?xml version="1.0" encoding="UTF-8"?>
<GeneralOrSpecialVAT>
  <InvoiceNumber>26507000000103000002</InvoiceNumber>
  <IssuDate>20261202</IssuDate>
  <TotalTax-includedAmount>1,130.00</TotalTax-includedAmount>
  <BuyerName>某公司</BuyerName>
  <SellerName>某电力公司</SellerName>
  <IssuItemInformation>
    <ItemName>电费</ItemName>
    <TaxRate>0.13</TaxRate>
    <ComTaxAm>130</ComTaxAm>
  </IssuItemInformation>
</GeneralOrSpecialVAT>`
	doc, err := ParseChinaEInvoiceXML([]byte(flat))
	if err != nil {
		t.Fatalf("扁平结构解析失败: %v", err)
	}
	if doc.InvoiceNo != "26507000000103000002" {
		t.Fatalf("发票号码错误: %q", doc.InvoiceNo)
	}
	if doc.InvoiceDate != "2026-12-02" {
		t.Fatalf("紧凑日期应归一为 2026-12-02，实际 %q", doc.InvoiceDate)
	}
	if doc.TotalAmount == nil || *doc.TotalAmount != 1130 {
		t.Fatalf("带千分位金额应解析为 1130，实际 %v", doc.TotalAmount)
	}
	if len(doc.Items) != 1 || doc.Items[0].TaxRate == nil || *doc.Items[0].TaxRate != 13 {
		t.Fatalf("小数税率 0.13 应归一为 13，实际 %+v", doc.Items)
	}
}

// TestRound103CategoryLockedByUser 分类以用户选择为准，票种名称只进 invoice_type。
func TestRound103CategoryLockedByUser(t *testing.T) {
	doc, err := ParseChinaEInvoiceXML([]byte(testEInvoiceXML))
	if err != nil {
		t.Fatalf("解析失败: %v", err)
	}
	meta := BuildInvoiceMetadataFromXML(doc, "油费发票")
	if meta.InvoiceCategory != "油费发票" || meta.FleetCertType != "油费发票" {
		t.Fatalf("分类必须锁定为用户选择值，实际 %q / %q", meta.InvoiceCategory, meta.FleetCertType)
	}
	if len(meta.Invoices) != 1 {
		t.Fatalf("应产出 1 张票，实际 %d", len(meta.Invoices))
	}
	inv := meta.Invoices[0]
	if inv.Category != "油费发票" {
		t.Fatalf("票级分类必须锁定，实际 %q", inv.Category)
	}
	// 票种名称来自 XML，不应被分类覆盖
	if inv.InvoiceType != "电子发票（增值税专用发票）" {
		t.Fatalf("发票类型应取 XML 票种名称，实际 %q", inv.InvoiceType)
	}
	if meta.ExtractStatus != "success" {
		t.Fatalf("确定性解析必须直接标记提取成功，实际 %q", meta.ExtractStatus)
	}
	// 明细行要能序列化进 invoices[].items（前端动态列与详情子表都读它）
	raw, err := json.Marshal(meta)
	if err != nil {
		t.Fatalf("序列化失败: %v", err)
	}
	var round map[string]any
	if err := json.Unmarshal(raw, &round); err != nil {
		t.Fatalf("反序列化失败: %v", err)
	}
	invs, _ := round["invoices"].([]any)
	if len(invs) != 1 {
		t.Fatalf("序列化后 invoices 数量错误: %v", invs)
	}
	items, _ := invs[0].(map[string]any)["items"].([]any)
	if len(items) != 2 {
		t.Fatalf("序列化后 items 数量应为 2，实际 %v", items)
	}
	if items[0].(map[string]any)["name"] != "电费" {
		t.Fatalf("明细行名称丢失: %v", items[0])
	}
}

// TestRound103NonEInvoiceFallsBack 非数电 XML / 二进制 / 空内容一律回落。
func TestRound103NonEInvoiceFallsBack(t *testing.T) {
	cases := map[string][]byte{
		"普通配置 XML":  []byte(`<?xml version="1.0"?><config><a>1</a></config>`),
		"二进制被改名":     {0x25, 0x50, 0x44, 0x46, 0x2D}, // %PDF-
		"空文件":        {},
		"纯文本":        []byte("这不是 XML"),
		"结构残缺(无关键字段)": []byte(`<EInvoice><Header><Foo>bar</Foo></Header></EInvoice>`),
	}
	for name, data := range cases {
		if _, err := ParseChinaEInvoiceXML(data); !errors.Is(err, ErrNotEInvoiceXML) {
			t.Fatalf("%s：必须回落（ErrNotEInvoiceXML），实际 err=%v", name, err)
		}
	}
}

// TestRound103MissingOptionalFieldsDoNotFakeZero 缺失字段保持 nil，不伪造 0。
func TestRound103MissingOptionalFieldsDoNotFakeZero(t *testing.T) {
	doc, err := ParseChinaEInvoiceXML([]byte(`<EInvoice><InvoiceNumber>123</InvoiceNumber></EInvoice>`))
	if err != nil {
		t.Fatalf("只有发票号码也应可解析（结构合法）：%v", err)
	}
	if doc.Amount != nil || doc.Tax != nil || doc.TotalAmount != nil {
		t.Fatalf("XML 没有的金额字段必须为 nil，不得伪造成 0：%v %v %v", doc.Amount, doc.Tax, doc.TotalAmount)
	}
}
