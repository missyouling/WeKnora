// 第 103 轮：中国数电发票（全电发票）XML 的**确定性**解析。
//
// 为什么必须自己做，而不是交给 docreader：
//   · 国家税务总局的数电发票交换格式就是 XML（<EInvoice> / <IssuItemInformation>），
//     字段是结构化的、语义明确，没有任何「识别」的不确定性；
//   · 真机实测 docreader 对 `.xml` 直接返回 `Unsupported file type: xml`
//     （它只内置 pdf/docx/pptx/xlsx/图片等文档解析器），走它必然解析失败；
//   · 走 LLM 提取则是把「已经确定的数字」重新猜一遍 —— 金额、税额、税率、发票号码
//     这类字段一旦猜错，对账链路全错，且单文件要花几秒到几十秒。
//
// 因此这里做纯函数式的直接映射：毫秒级、零 OCR 误差、可单测。
// 非数电 XML（结构不匹配 / 缺关键节点）返回 ErrNotEInvoiceXML，调用方回落到
// 既有的文本/LLM 通道，绝不因为「看起来像 XML」就当成发票处理。
package service

import (
	"bytes"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// ErrNotEInvoiceXML 表示这份 XML 不是可识别的数电发票（或缺少关键节点）。
var ErrNotEInvoiceXML = errors.New("not a recognizable china e-invoice xml")

// InvoiceExtractSourceXML 标记「本记录由数电 XML 确定性解析而来」。
//
// 为什么需要这个标记：docreader 不支持 xml，通用解析链路一定会把它判失败，
// 而失败路径会顺手把 custom_metadata 改写成 extract_status=failed —— 于是
// 「已经精确解析出全部字段」的记录会被改回「提取失败」。有了这个标记，
// 提取入口可以识别出「这是权威值，别再覆盖」，从根本上止住回退。
const InvoiceExtractSourceXML = "e-invoice-xml"

// IsDeterministicInvoiceMeta 判断元数据是否来自确定性解析（不可被 LLM 覆盖）。
func IsDeterministicInvoiceMeta(raw []byte) bool {
	if len(raw) == 0 {
		return false
	}
	var probe struct {
		ExtractSource string `json:"extract_source"`
	}
	if err := json.Unmarshal(raw, &probe); err != nil {
		return false
	}
	return probe.ExtractSource == InvoiceExtractSourceXML
}

// EInvoiceXMLItem 是 XML 里的一条明细行（<IssuItemInformation>）。
type EInvoiceXMLItem struct {
	Name    string   `json:"name"`
	Spec    string   `json:"spec,omitempty"`
	Unit    string   `json:"unit,omitempty"`
	Qty     *float64 `json:"qty,omitempty"`
	Price   *float64 `json:"price,omitempty"`
	Amount  *float64 `json:"amount,omitempty"`
	TaxRate *float64 `json:"tax_rate,omitempty"`
	TaxAmt  *float64 `json:"tax_amount,omitempty"`
}

// EInvoiceXMLDocument 是一张数电发票的确定性解析结果。
type EInvoiceXMLDocument struct {
	InvoiceNo   string            `json:"invoice_no"`
	InvoiceDate string            `json:"invoice_date"`
	InvoiceType string            `json:"invoice_type"`
	Amount      *float64          `json:"amount,omitempty"`
	Tax         *float64          `json:"tax,omitempty"`
	TotalAmount *float64          `json:"total_amount,omitempty"`
	BuyerName   string            `json:"buyer_name"`
	BuyerTaxNo  string            `json:"buyer_tax_no"`
	SellerName  string            `json:"seller_name"`
	SellerTaxNo string            `json:"seller_tax_no"`
	Issuer      string            `json:"issuer"`
	Remark      string            `json:"remark"`
	Items       []EInvoiceXMLItem `json:"items"`
}

// xmlAnyNode 是「按本地名取值」用的通用节点。
//
// 为什么不直接 unmarshal 成固定 struct：数电 XML 的实际形态有好几种包装
// （<EInvoice><Header>…</Header></EInvoice>、直接 <EInvoice>…</EInvoice>、
// 以及各地方税务平台的命名空间前缀）。固定 struct 一旦包装层不同就全空。
// 这里只认「本地名」（忽略命名空间），并保留出现顺序，兼容性最好。
type xmlAnyNode struct {
	XMLName xml.Name
	Content string       `xml:",chardata"`
	Nodes   []xmlAnyNode `xml:",any"`
}

// walk 深度优先收集指定本地名的节点内容（按出现顺序）。
func (n *xmlAnyNode) collect(name string, out *[]*xmlAnyNode) {
	if strings.EqualFold(n.XMLName.Local, name) {
		*out = append(*out, n)
	}
	for i := range n.Nodes {
		n.Nodes[i].collect(name, out)
	}
}

// textOf 取节点自身的直接文本（去空白）。数电 XML 的叶子节点直接就是值。
func (n *xmlAnyNode) textOf() string {
	return strings.TrimSpace(n.Content)
}

// firstText 在整棵子树里按顺序找第一个「本地名匹配且非空」的文本。
//
// 值可能挂在多层包装下（<BasicInformation><InvoiceNumber>），也可能是
// 带属性的叶子，因此统一走广度收集 + 取第一个非空值。
func (root *xmlAnyNode) firstText(name string) string {
	var hits []*xmlAnyNode
	root.collect(name, &hits)
	for _, h := range hits {
		if v := h.textOf(); v != "" {
			return v
		}
	}
	return ""
}

// parseAmount 解析金额文本；"1,130.00" / "¥1130.00" / "1130" 都能吃。
// 空串或不可解析返回 nil（表示「该字段 XML 里没有」，不要伪造 0）。
func parseAmount(raw string) *float64 {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil
	}
	s = strings.NewReplacer(",", "", "，", "", "¥", "", "￥", "", " ", "").Replace(s)
	v, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return nil
	}
	return &v
}

// parseTaxRate 解析税率；数电 XML 常见 "13%" / "0.13" / "13"。
//
// 项目口径统一成**百分数**（详情抽屉「税率」输入 9 表示 9%），因此：
//   - "13%" → 13
//   - "0.13" → 13（小于 1 视为小数税率）
//   - "13"   → 13
func parseTaxRate(raw string) *float64 {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil
	}
	s = strings.NewReplacer("%", "", "％", "", " ", "").Replace(s)
	v, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return nil
	}
	if v > 0 && v < 1 {
		v = v * 100
	}
	// 抹掉浮点残留（0.13*100 = 13.000000000000002）
	v = float64(int64(v*10000+0.5)) / 10000
	return &v
}

// normDate 把 20261201 / 2026-12-01 / 2026/12/01 / 2026年12月01日 统一成
// YYYY-MM-DD。识别不了就原样返回（不丢信息，交给上层判断）。
func normDate(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	digits := strings.Map(func(r rune) rune {
		if r >= '0' && r <= '9' {
			return r
		}
		return -1
	}, s)
	if len(digits) >= 8 {
		y, m, d := digits[0:4], digits[4:6], digits[6:8]
		if y != "0000" {
			return fmt.Sprintf("%s-%s-%s", y, m, d)
		}
	}
	return s
}

// ParseChinaEInvoiceXML 确定性解析一中国数电发票 XML。
//
// 兼容的最小节点集（任一即可判定为「像数电票」）：
//   - 发票号码：InvoiceNumber（部分平台用 EIid / InvoiceNo）
//   - 明细行：IssuItemInformation（数电票固定节点名）
//
// 返回 ErrNotEInvoiceXML 表示「不是数电 XML」——调用方必须回落到原有通道，
// 不能当成解析失败报给用户。
func ParseChinaEInvoiceXML(data []byte) (*EInvoiceXMLDocument, error) {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 {
		return nil, ErrNotEInvoiceXML
	}
	// 只处理真正的 XML 文本：二进制（PDF/图片被误命名 .xml）直接回落。
	if trimmed[0] != '<' {
		return nil, ErrNotEInvoiceXML
	}
	var root xmlAnyNode
	dec := xml.NewDecoder(bytes.NewReader(trimmed))
	// 不接管 CharsetReader：数电 XML 规范要求 UTF-8。遇到 GBK 等异常声明时
	// Decode 会返回错误 → 走 ErrNotEInvoiceXML 回落，而不是把乱码当字段值。
	if err := dec.Decode(&root); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrNotEInvoiceXML, err)
	}

	doc := &EInvoiceXMLDocument{
		InvoiceNo:   firstNonEmpty(root.firstText("InvoiceNumber"), root.firstText("InvoiceNo"), root.firstText("EIid")),
		InvoiceDate: normDate(root.firstText("IssuDate")),
		InvoiceType: firstNonEmpty(root.firstText("GeneralOrSpecialVATName"), root.firstText("InvoiceTypeName"), root.firstText("EInvoiceTypeName")),
		Amount:      parseAmount(root.firstText("TotalAmWithoutTax")),
		Tax:         parseAmount(root.firstText("TotalTaxAm")),
		TotalAmount: parseAmount(firstNonEmpty(root.firstText("TotalTax-includedAmount"), root.firstText("TotalTaxIncludedAmount"))),
		BuyerName:   firstNonEmpty(root.firstText("BuyerName"), root.firstText("Buyer")),
		BuyerTaxNo:  firstNonEmpty(root.firstText("BuyerId"), root.firstText("BuyerTaxNo"), root.firstText("BuyerTaxID")),
		SellerName:  firstNonEmpty(root.firstText("SellerName"), root.firstText("Seller")),
		SellerTaxNo: firstNonEmpty(root.firstText("SellerId"), root.firstText("SellerTaxNo"), root.firstText("SellerTaxID")),
		Issuer:      firstNonEmpty(root.firstText("Drawer"), root.firstText("Issuer")),
		Remark:      root.firstText("Remark"),
	}

	// 明细行：数电票固定用 IssuItemInformation；部分平台嵌套在 <IssuItemInformations> 下，
	// collect 会连子孙一起收，两种都能命中。
	var itemNodes []*xmlAnyNode
	root.collect("IssuItemInformation", &itemNodes)
	for _, it := range itemNodes {
		name := firstNonEmpty(it.firstText("ItemName"), it.firstText("ItemNames"), it.firstText("GoodsName"))
		if name == "" {
			continue
		}
		doc.Items = append(doc.Items, EInvoiceXMLItem{
			Name:    name,
			Spec:    firstNonEmpty(it.firstText("SpecMod"), it.firstText("Specification")),
			Unit:    firstNonEmpty(it.firstText("MeaUnits"), it.firstText("Unit")),
			Qty:     parseAmount(it.firstText("Quantity")),
			Price:   parseAmount(it.firstText("UnPrice")),
			Amount:  parseAmount(it.firstText("Amount")),
			TaxRate: parseTaxRate(it.firstText("TaxRate")),
			TaxAmt:  parseAmount(it.firstText("ComTaxAm")),
		})
	}

	// 判定门槛：必须有发票号码或至少一条明细，否则不认为这是数电票。
	// 阈值定得低是刻意的 —— 只要结构对，哪怕字段不全也应走确定性通道
	// （后续 RevalidateInvoiceIssues 会把缺字段标出来），而不是回落到 LLM 再猜一遍。
	if doc.InvoiceNo == "" && len(doc.Items) == 0 {
		return nil, ErrNotEInvoiceXML
	}
	return doc, nil
}

// BuildInvoiceMetadataFromXML 把解析结果组装成项目统一的发票元数据。
//
// 分类铁律（第 101 轮）：`category` 一律取**用户上传时选择的分类**，
// XML 里的票种名称只写进 invoiceType，绝不反过来覆盖用户的选择。
func BuildInvoiceMetadataFromXML(doc *EInvoiceXMLDocument, category string) InvoiceCustomMetadata {
	category = strings.TrimSpace(category)
	item := InvoiceExtractionItem{
		InvoiceNo:   doc.InvoiceNo,
		InvoiceDate: doc.InvoiceDate,
		InvoiceType: firstNonEmpty(doc.InvoiceType, category),
		Amount:      doc.Amount,
		Tax:         doc.Tax,
		TotalAmount: doc.TotalAmount,
		BuyerName:   doc.BuyerName,
		BuyerTaxNo:  doc.BuyerTaxNo,
		SellerName:  doc.SellerName,
		SellerTaxNo: doc.SellerTaxNo,
		Issuer:      doc.Issuer,
		Drawer:      doc.Issuer,
		Remark:      doc.Remark,
		Category:    category,
		// 单文件单票：页码恒为 1（XML 没有「页」的概念）。
		// Page 是删除接口的定位键（必须 1..N 连续），PageNo 是物理页码，两者同值。
		Page:   1,
		PageNo: 1,
	}
	if len(doc.Items) > 0 {
		lines := make([]InvoiceExtractionLine, 0, len(doc.Items))
		for _, it := range doc.Items {
			lines = append(lines, InvoiceExtractionLine{
				Name:    it.Name,
				Spec:    it.Spec,
				Unit:    it.Unit,
				Qty:     it.Qty,
				Price:   it.Price,
				Amount:  it.Amount,
				TaxRate: it.TaxRate,
				TaxAmt:  it.TaxAmt,
			})
		}
		item.Items = lines
	}
	return InvoiceCustomMetadata{
		Kind:            "invoice",
		Invoices:        []InvoiceExtractionItem{item},
		ExtractStatus:   "success",
		ExtractSource:   InvoiceExtractSourceXML,
		FleetCertType:   category,
		InvoiceCategory: category,
		Issuer:          doc.Issuer,
		Drawer:          doc.Issuer,
	}
}

// firstNonEmpty 返回第一个非空值（去空白后）。
func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if s := strings.TrimSpace(v); s != "" {
			return s
		}
	}
	return ""
}
