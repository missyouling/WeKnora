package handler

import (
	"context"
	"io"
	"strings"

	"github.com/Tencent/WeKnora/internal/application/service"
	"github.com/Tencent/WeKnora/internal/logger"
)

// 发票 PDF 文本层票号兜底（第 106 轮）。
//
// 事故取证（生产库 + 真机）：
//   2026.11月电费发票.pdf 有 P1/P2 两张电票。docreader 的版面分析把 P2 抬头
//   判成图片，输出成 `![](resource://Q18p...) 开票日期: 2026年12月05日` ——
//   「电子发票（普通发票）」标题与「发票号码: 26507000000351962607」整段丢失。
//   生产库 `chunks` 里搜 26507000000351962607 的结果是 **count = 0**。
//
//   但用 pdftotext 直接读同一个 PDF 的第 2 页，能完整拿到
//   `发票号码:26507000000351962607` —— 票号在 **PDF 文本层是存在的**。
//
// 所以：任何基于 chunk 文本的正则都补不到这个值，必须回源读 PDF。
//
// 安全边界：
//   - 只在「有记录缺 invoice_no」时才读文件（零额外 IO）；
//   - 只补 invoice_no（形状确定：8~24 位数字），其它字段宁可空着；
//   - 绝不覆盖模型已给出的值；同一票号不得写进两条记录；
//   - 任何读取/解析失败都只记日志，绝不让整次提取失败。

// fillInvoiceNosFromPDFText 用 PDF 文本层补齐缺失票号**与整张缺失的票**。
//
// 返回补齐后的记录切片（未改动时原样返回，调用方必须用返回值）。
//
// 为什么需要补整张票（真机 2026.11月电费发票.pdf）：
//   PDF 有 2 页 2 张电票，但 P2 抬头被 docreader 的版面分析判成图片，
//   chunk 里连票号都没有 —— LLM 只提取出 P1 一张。此时「补票号」无从下手
//   （那条记录根本不存在），必须按 PDF 文本层把缺失的整张票补出来。
//
// fileName 由调用方传入（knowledge.FileName）：先用它做**零 IO 快筛**，
// 非 PDF 直接返回，避免为了判断格式而白取一次远端文件。
//
// fullText 是本次提取所依据的全文（第 107 轮新增）：补出整张票之后，
// 还要用「表格金额合计 == 票面合计」把明细行与不含税金额补回去 ——
// 否则 P2 只有票号没有明细，详情抽屉的「项目明细」整块消失。
func (h *BusinessExtractHandler) fillInvoiceNosFromPDFText(
	ctx context.Context,
	kbID, knowledgeID, fileName, fullText string,
	invoices []service.InvoiceExtractionItem,
) []service.InvoiceExtractionItem {
	// 零 IO 快筛：非 PDF 没有文本层可读，直接返回
	if !isPDFFileName(fileName) {
		logger.Infof(ctx, "invoice pdf-text fallback: skip non-pdf (knowledge=%s fileName=%q)", knowledgeID, fileName)
		return invoices
	}

	file, name, err := h.kgService.GetKnowledgeFile(ctx, knowledgeID)
	if err != nil || file == nil {
		logger.Warnf(ctx, "invoice pdf-text fallback: open file failed knowledge=%s err=%v", knowledgeID, err)
		return invoices
	}
	defer file.Close()
	// 兜底再判一次：knowledge.FileName 与存储里的实际文件名可能不一致
	if !isPDFFileName(name) {
		return invoices
	}
	raw, readErr := io.ReadAll(file)
	if readErr != nil || len(raw) == 0 {
		logger.Warnf(ctx, "invoice pdf-text fallback: read file failed knowledge=%s err=%v", knowledgeID, readErr)
		return invoices
	}

	// ① 补整张缺失的票（抬头被图化 → 记录根本不存在）
	//
	// 第 115.5 轮修正：**先尝试原地回填已有记录的票号，再考虑新增整票**。
	//
	// 真机根因（中国电信 4 份）：LLM 已经把这张票的金额/税额/明细都提出来了，
	// 只是 invoice_no 被清洗成空。旧顺序下「补整票」的白名单按票号匹配，
	// 空票号匹配不到 → 判定为「这张票不存在」→ 追加一条只含票号的重复记录。
	// 结果库里有两条同票记录：一条有明细没票号、一条有票号没明细。
	//
	// 新顺序：先按页把票号回填到「票号为空但已有内容」的记录上；
	// 回填后仍未被占用的票号，才作为「整张缺失」补出来。
	snaps, snapErr := service.PDFInvoiceSnapshots(raw)
	if snapErr == nil && len(snaps) > 0 {
		// ①-a 原地回填：把 PDF 页里的票号补到已有记录的对应位置上。
		records := service.NewGenericRecords(invoices)
		patches := service.FillInvoiceNosFromPDF(ctx, records, raw)
		for _, p := range patches {
			if p.Index < 0 || p.Index >= len(invoices) || p.Field != "invoice_no" {
				continue
			}
			invoices[p.Index].InvoiceNo = p.Value
		}
		if len(patches) > 0 {
			logger.Infof(ctx, "invoice pdf-text fallback: patched %d invoice_no in place (knowledge=%s kb=%s)",
				len(patches), knowledgeID, kbID)
		}
		// ①-b 补整张缺失的票：此时已有记录的票号已回填，白名单能正确识别
		// 「哪些票号已经存在」，不会再为同一张票重复追加记录。
		if added := service.BuildInvoicesFromPDFSnapshots(invoices, snaps); len(added) > 0 {
			invoices = append(invoices, added...)
			logger.Infof(ctx, "invoice pdf-text fallback: added %d whole invoice(s) from pdf text (knowledge=%s kb=%s)",
				len(added), knowledgeID, kbID)
		}
	}

	// ② 补已有记录的缺失票号（记录在、号为空）—— 已在 ①-a 完成，此处不再重复执行。
	//
	// 第 115.5 轮：原实现把「补整票」放在「补票号」之前，导致空票号的已有记录
	// 匹配不到白名单而被重复追加。现在两件事合并到 ① 内按正确顺序执行，
	// 这里只保留明细回填。

	// ③ 用「表格明细金额合计 == 票面合计」回填明细行与不含税金额 / 税额（第 107 轮）。
	//
	// 为什么必须有这一步：②补出来的整张票只有标量字段。真机 P2 因此缺 5 行
	// 代征基金明细，详情抽屉「项目明细」整块消失。明细在本轮之前没有任何
	// 补全路径（LLM 没看到这张票，正则也不产 items）。
	if n := service.FillInvoiceItemsByTableTotal(invoices, fullText); n > 0 {
		logger.Infof(ctx, "invoice items fallback: filled %d invoice(s) from html table totals (knowledge=%s)",
			n, knowledgeID)
	}
	return invoices
}

// isPDFFileName 按扩展名判定 PDF（大小写不敏感）。
func isPDFFileName(name string) bool {
	n := strings.ToLower(strings.TrimSpace(name))
	return strings.HasSuffix(n, ".pdf")
}
