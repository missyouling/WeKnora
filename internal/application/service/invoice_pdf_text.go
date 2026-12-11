package service

import (
	"bytes"
	"context"
	"fmt"
	"regexp"
	"strings"

	"github.com/ledongthuc/pdf"
)

// PDF 文本层票号兜底（第 106 轮）。
//
// 为什么需要它（真机取证）：
//   2026.11月电费发票.pdf 的 P2 抬头区域被 docreader 的版面分析判成图片，
//   输出成了 `![](resource://Q18p...) 开票日期: 2026年12月05日` ——
//   「电子发票（普通发票）」标题与「发票号码: 26507000000351962607」整段丢失。
//   生产库 `chunks` 表里搜 26507000000351962607 的结果是 **count = 0**，
//   也就是说票号从未进入解析文本，任何基于 chunk 文本的正则都补不到。
//
//   而用 pdftotext 直接读同一个 PDF 的第 2 页，能完整提取到
//   `发票号码:26507000000351962607` —— **票号在 PDF 文本层是存在的**。
//
// 修复口径：
//   只在「解析文本里该票片段没有任何 20 位票号」时，才回源读 PDF 文本层；
//   只补 invoiceNo / invoiceCode 两个形状确定的字段（其它字段宁可空着，
//   不猜）。这样既不动 docreader，也不改上游解析链路，属于纯增量兜底。

// rePDFInvoiceNoLabel 在 PDF 原始文本层里锚定「发票号码」标签。
//
// PDF 文本层不像 Markdown 那样规整：标签与数字之间可能有 0~4 个非字母数字字符
// （空格、全角冒号、换行），实测形态为 `发票号码:26507000000351962607`。
var rePDFInvoiceNoLabel = regexp.MustCompile(
	`发票号码[^0-9A-Za-z]{0,6}([0-9]{8,24})`,
)

// rePDFInvoiceCodeLabel 发票代码（10~12 位，数电票通常没有）。
var rePDFInvoiceCodeLabel = regexp.MustCompile(
	`发票代码[^0-9]{0,6}([0-9]{10,12})`,
)

// pdfPageTexts 从 PDF 字节流按页提取纯文本。
//
// 返回的切片下标 0 对应第 1 页。任何解析错误都返回 error，
// 由调用方决定降级（绝不能因为兜底失败而让整次提取失败）。
func pdfPageTexts(raw []byte) ([]string, error) {
	if len(raw) == 0 {
		return nil, fmt.Errorf("empty pdf")
	}
	reader, err := pdf.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		return nil, fmt.Errorf("open pdf: %w", err)
	}
	total := reader.NumPage()
	if total <= 0 {
		return nil, fmt.Errorf("pdf has no page")
	}
	out := make([]string, 0, total)
	for i := 1; i <= total; i++ {
		page := reader.Page(i)
		if page.V.IsNull() {
			out = append(out, "")
			continue
		}
		// 字体 map 传 nil：ledongthuc/pdf 在 nil 时用内置编码回退，
		// 对中文 PDF 会把字形映射成占位符 —— 但**数字是 ASCII**，
		// 票号提取不依赖中文字形，因此这里够用。
		text, perr := page.GetPlainText(nil)
		if perr != nil {
			out = append(out, "")
			continue
		}
		out = append(out, text)
	}
	return out, nil
}

// pdfInvoiceNosByPage 提取每页的票号（下标 0 = 第 1 页）。
//
// 一页里可能有多个票号（少数排版），此时该页取**第一个**：
// 与「一页一票」的常规口径一致，多值场景交给模型，不在这里猜。
func pdfInvoiceNosByPage(raw []byte) (map[int]string, error) {
	pages, err := pdfPageTexts(raw)
	if err != nil {
		return nil, err
	}
	out := make(map[int]string, len(pages))
	for i, text := range pages {
		if strings.TrimSpace(text) == "" {
			continue
		}
		if m := rePDFInvoiceNoLabel.FindStringSubmatch(text); len(m) > 1 {
			out[i+1] = strings.TrimSpace(m[1])
			continue
		}
		// 第 115.5 轮：标签与值「分列输出」版式的兜底。
		//
		// 真机 4 份中国电信发票的文本层是逐字符换行、标签全在前、值全在后
		// （`发\n票\n号\n码\n：\n开\n票\n日\n期\n：…` 然后是 `2650…2026年09月08日…`），
		// 上面那条「标签邻接」正则必然匹配不到。折叠换行后按位置重新锚定。
		// 只在标签策略失败时执行，不改变既有命中行为。
		if no := extractFoldedInvoiceNo(text); no != "" {
			out[i+1] = no
		}
	}
	return out, nil
}

// PDFInvoicePageSnapshot 一页 PDF 文本层里能确定性读出的票面要素。
//
// 只收「形状确定」的字段（号码 / 代码 / 日期 / 价税合计 / 税额 / 税率 /
// 购销方税号），不做语义猜测 —— 补出来的记录必须是可信的最小集，
// 剩余字段留空让用户手工补，比塞错值安全。
type PDFInvoicePageSnapshot struct {
	PageNo       int
	InvoiceNo    string
	InvoiceCode  string
	InvoiceDate  string
	TotalAmount  float64
	HasTotal     bool
	TaxAmount    float64
	HasTax       bool
	TaxRate      float64
	HasTaxRate   bool
	BuyerTaxNo   string
	SellerTaxNo  string
	BuyerName    string
	SellerName   string
}

// 各字段在 PDF 文本层里的锚点正则。
//
// PDF 文本层与 Markdown 的差别：标签与值常被换行拆开（`发票号码:\n2650...`），
// 因此所有锚点都用 `\s{0,8}` 容忍换行与空格。
var (
	rePDFInvoiceCode = regexp.MustCompile(`发票代码[^0-9]{0,8}([0-9]{10,12})`)
	rePDFInvoiceDate = regexp.MustCompile(`开票日期[^0-9]{0,8}([0-9]{4})\s*[-/年]\s*([0-9]{1,2})\s*[-/月]\s*([0-9]{1,2})`)
	// 价税合计：优先「（小写）¥xxx」，其次「合计 ¥xxx」。
	rePDFTotalSmall = regexp.MustCompile(`[（(]\s*小写\s*[）)]\s*[¥￥]?\s*([0-9][0-9,]*\.?[0-9]{0,2})`)
	rePDFTotalSum   = regexp.MustCompile(`合\s*计\s*[¥￥]\s*([0-9][0-9,]*\.?[0-9]{0,2})`)
	rePDFTaxRate    = regexp.MustCompile(`([0-9]{1,2}(?:\.[0-9]+)?)\s*%`)
	rePDFBuyerTaxNo = regexp.MustCompile(`(?:购买方|购方|买方)[\s\S]{0,160}?([0-9A-HJ-NPQRTUWXY]{18})`)
	rePDFSellerTaxNo = regexp.MustCompile(`(?:销售方|销方|卖方)[\s\S]{0,160}?([0-9A-HJ-NPQRTUWXY]{18})`)
)

// parsePDFInvoicePage 从单页文本层解析票面要素。
//
// 返回 ok=false 表示「这页看起来不是发票页」（没有发票号码锚点）——
// 封面/说明页/账单页都会被排除，避免凭空造出假发票。
func parsePDFInvoicePage(pageNo int, text string) (PDFInvoicePageSnapshot, bool) {
	snap := PDFInvoicePageSnapshot{PageNo: pageNo}
	if strings.TrimSpace(text) == "" {
		return snap, false
	}
	if m := rePDFInvoiceNoLabel.FindStringSubmatch(text); len(m) > 1 {
		snap.InvoiceNo = strings.TrimSpace(m[1])
	}
	// 第 115.5 轮：与 pdfInvoiceNosByPage 同一套折叠兜底。
	// 少了这一步，「标签与值分列输出」的版式在快照侧仍判为「不是发票页」，
	// 于是「补整张缺失票」这条路径对这类文件永远不生效。
	if snap.InvoiceNo == "" {
		snap.InvoiceNo = extractFoldedInvoiceNo(text)
	}
	if snap.InvoiceNo == "" {
		return snap, false // 没有票号锚点：不是发票页
	}
	if m := rePDFInvoiceCode.FindStringSubmatch(text); len(m) > 1 {
		snap.InvoiceCode = strings.TrimSpace(m[1])
	}
	if m := rePDFInvoiceDate.FindStringSubmatch(text); len(m) > 3 {
		snap.InvoiceDate = fmt.Sprintf("%s-%02d-%02d", m[1], atoiLoose(m[2]), atoiLoose(m[3]))
	}
	// 第 115.5 轮：日期同样受「标签与值分列输出」影响。
	// 折叠文本里 `开票日期：` 之后紧跟的往往不是日期（其它标签插在中间），
	// 因此这里按「折叠文本中的第一个 YYYY年MM月DD日」兜底 —— 数电票一页一票，
	// 页内只会有一个开票日期，位置推断是安全的。
	if snap.InvoiceDate == "" {
		if m := reFoldedInvoiceDate.FindStringSubmatch(foldedPDFText(text)); len(m) > 3 {
			snap.InvoiceDate = fmt.Sprintf("%s-%02d-%02d", m[1], atoiLoose(m[2]), atoiLoose(m[3]))
		}
	}
	// 价税合计：小写优先（更精确），回退到「合计 ¥」
	if m := rePDFTotalSmall.FindStringSubmatch(text); len(m) > 1 {
		if v, ok := parsePatchedNumber(m[1]); ok {
			snap.TotalAmount, snap.HasTotal = v, true
		}
	}
	if !snap.HasTotal {
		if m := rePDFTotalSum.FindStringSubmatch(text); len(m) > 1 {
			if v, ok := parsePatchedNumber(m[1]); ok {
				snap.TotalAmount, snap.HasTotal = v, true
			}
		}
	}
	if m := rePDFTaxRate.FindStringSubmatch(text); len(m) > 1 {
		if v, ok := parsePatchedNumber(m[1]); ok && v > 0 && v <= 100 {
			snap.TaxRate, snap.HasTaxRate = v/100, true
		}
	}
	if m := rePDFBuyerTaxNo.FindStringSubmatch(text); len(m) > 1 {
		snap.BuyerTaxNo = strings.TrimSpace(m[1])
	}
	if m := rePDFSellerTaxNo.FindStringSubmatch(text); len(m) > 1 {
		snap.SellerTaxNo = strings.TrimSpace(m[1])
	}
	return snap, true
}

// PDFInvoiceSnapshots 按页解析出所有「看起来是发票」的票面要素。
func PDFInvoiceSnapshots(raw []byte) ([]PDFInvoicePageSnapshot, error) {
	pages, err := pdfPageTexts(raw)
	if err != nil {
		return nil, err
	}
	out := make([]PDFInvoicePageSnapshot, 0, len(pages))
	for i, text := range pages {
		if snap, ok := parsePDFInvoicePage(i+1, text); ok {
			out = append(out, snap)
		}
	}
	return out, nil
}

// BuildInvoicesFromPDFSnapshots 用 PDF 票面要素补出**整张缺失**的发票记录。
//
// 场景（真机 2026.11月电费发票.pdf）：
//   PDF 有 2 页 2 张票，但 P2 抬头被 docreader 图化，chunk 里没有它的任何痕迹，
//   LLM 只提取出 1 张 —— 此时「补票号」无从下手（记录都不存在），
//   只能按 PDF 文本层把缺失的那张**整条补出来**。
//
// 判定与安全边界：
//   - 只补「PDF 里存在、但已有记录里没有该票号」的页；
//   - 只补形状确定的字段（号码/代码/日期/价税合计/税率/购销方税号）；
//   - 已有记录的票号集合作为白名单，绝不重复补；
//   - 补出来的记录标记 Source=pdf_text，供前端/日志区分。
func BuildInvoicesFromPDFSnapshots(
	existing []InvoiceExtractionItem,
	snaps []PDFInvoicePageSnapshot,
) []InvoiceExtractionItem {
	if len(snaps) == 0 {
		return nil
	}
	have := make(map[string]struct{}, len(existing))
	for i := range existing {
		if s := strings.TrimSpace(existing[i].InvoiceNo); s != "" {
			have[s] = struct{}{}
		}
	}
	out := make([]InvoiceExtractionItem, 0, len(snaps))
	for _, s := range snaps {
		if _, dup := have[s.InvoiceNo]; dup {
			continue // 已有这张票
		}
		item := InvoiceExtractionItem{
			PageNo:      s.PageNo,
			Page:        s.PageNo,
			InvoiceNo:   s.InvoiceNo,
			InvoiceCode: s.InvoiceCode,
			InvoiceDate: s.InvoiceDate,
			BuyerTaxNo:  s.BuyerTaxNo,
			SellerTaxNo: s.SellerTaxNo,
		}
		if s.HasTotal {
			v := s.TotalAmount
			item.TotalAmount = &v
		}
		if s.HasTaxRate {
			v := s.TaxRate
			item.TaxRate = &v
		}
		out = append(out, item)
	}
	return out
}

// FillInvoiceNosFromPDF 用 PDF 文本层补齐缺失的票号（多票场景按页对齐）。
// 参数：
//   - records：本次提取出的发票记录（会就地写入缺失的 invoice_no）
//   - raw：原始 PDF 字节
//
// 返回：实际补齐的补洞明细（Index 为 records 下标）。
//
// 安全边界（三条都不能放宽）：
//  1. 只补**空**票号，绝不覆盖模型已给出的值；
//  2. 只在该记录对应页确实提取到票号时才写；
//  3. 补出来的值若已属于同批另一条记录 → 放弃（防重复/错位）。
func FillInvoiceNosFromPDF(
	ctx context.Context,
	records []GenericExtractRecord,
	raw []byte,
) []RegexFieldPatch {
	if len(records) == 0 || len(raw) == 0 {
		return nil
	}
	nos, err := pdfInvoiceNosByPage(raw)
	if err != nil || len(nos) == 0 {
		return nil
	}
	patches := make([]RegexFieldPatch, 0, len(records))
	used := make(map[string]struct{}, len(records))
	// 先收集已填票号，供重复值拦截
	for i := range records {
		if v, ok := records[i].textValue("invoice_no"); ok {
			if s := strings.TrimSpace(v); s != "" {
				used[s] = struct{}{}
			}
		}
	}
	for i := range records {
		if v, ok := records[i].textValue("invoice_no"); ok && strings.TrimSpace(v) != "" {
			continue // 已有值：绝不覆盖
		}
		page := recordPageNo(&records[i])
		if page <= 0 {
			// 没有页码的记录按序号对页（模型输出顺序通常与票面顺序一致）
			page = i + 1
		}
		no, ok := nos[page]
		if !ok || no == "" {
			continue
		}
		if _, dup := used[no]; dup {
			continue // 该票号已被同批另一条占用
		}
		if !records[i].setString("invoice_no", no) {
			continue
		}
		used[no] = struct{}{}
		patches = append(patches, RegexFieldPatch{
			Index: i, Field: "invoice_no", Value: no, Source: regexPatchSourcePDFText,
		})
	}
	if len(patches) == 0 {
		return nil
	}
	return patches
}
