package service

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/Tencent/WeKnora/internal/models/chat"
	"github.com/Tencent/WeKnora/internal/types"
)

// InvoiceRuleKind 规则提取命中的格式类型（仅用于日志与诊断）。
type InvoiceRuleKind string

const (
	InvoiceRuleKindNone          InvoiceRuleKind = ""
	InvoiceRuleKindLine          InvoiceRuleKind = "line"
	InvoiceRuleKindMarkdownTable InvoiceRuleKind = "markdown_table"
	InvoiceRuleKindFlat          InvoiceRuleKind = "flat"
	// InvoiceRuleKindHTMLTable 覆盖 MinerU HTML 表格版汇总单（第 23 轮 issue 4）。
	InvoiceRuleKindHTMLTable InvoiceRuleKind = "html_table"
	// InvoiceRuleKindFuel 覆盖成品油增值税专用发票（第 24 轮任务二）。
	//
	// 独立成一条规则而不是扩展 HTMLTable：成品油票的明细是 9 列固定列序
	// （项目名称/规格型号/单位/数量/单价/金额/税率/税额）且有折扣行与跨行括号，
	// 与通行费票（车牌/车型/通行日期）的列语义完全不同。
	InvoiceRuleKindFuel InvoiceRuleKind = "fuel"
)

// InvoiceRuleOutcome 是三套确定性前置规则的统一产物。
//
// 抽出来的目的（2026-10-19 审查 P0-2）：沙箱测试与正式提取此前有各自的
// 「规则 → LLM」编排，导致沙箱看不到规则短路、内容上限也不同（120000 bytes
// vs 24000 runes），出现「沙箱通过、生产失败」。现在两边都调用本函数。
type InvoiceRuleOutcome struct {
	Result *InvoiceExtractionResult
	Hit    bool
	Kind   InvoiceRuleKind
	// IncompleteCount / Total 用于半残守卫：
	//   全部缺核心字段（IncompleteCount == Total）→ 调用方回退 LLM；
	//   部分缺 → 保留结果并记 warning。
	IncompleteCount int
	Total           int
}

// AllIncomplete 判断命中结果是否「整批都缺核心字段」（应回退 LLM）。
func (o InvoiceRuleOutcome) AllIncomplete() bool {
	return o.Hit && o.Total > 0 && o.IncompleteCount >= o.Total
}

// shouldSupplementWithHTML 判断「规则张数不足时是否该用 HTML 规则结果替换」。
//
// 三个条件缺一不可：
//   - 有锚点（没有锚点就无法判断「应该有多少张」，此时不补足，保持原行为）；
//   - 当前张数少于锚点（已经够了就不必再解析一次）；
//   - HTML 规则确实能提更多（否则替换没收益，还可能把 FlatLayout 已读对的
//     字段改坏 —— 例如 FlatLayout 能读跨行备注，HTML 规则读不到）。
func shouldSupplementWithHTML(current, anchors, htmlCount int) bool {
	if anchors <= 0 {
		return false
	}
	if current >= anchors {
		return false
	}
	return htmlCount > current
}

// ExtractInvoiceByRules 依次尝试三套确定性规则：Line → MarkdownTable → FlatLayout，
// 并做半残统计。
//
// 顺序不可调换：Line 覆盖旧纯文本「号码行+金额行」；MarkdownTable 覆盖 invoice2.html
// 模板；FlatLayout 覆盖 docreader 常见的扁平布局。三者都是毫秒级、无模型调用。
// LLM 只在前两套都不命中（或整批半残）时才被调用。
func ExtractInvoiceByRules(chunks []*types.Chunk, docHint string) InvoiceRuleOutcome {
	out := InvoiceRuleOutcome{}
	if res, ok := ExtractInvoicesByLineRulesFromChunks(chunks); ok {
		out.Result, out.Hit, out.Kind = res, true, InvoiceRuleKindLine
	}
	if !out.Hit {
		if res, ok := ExtractInvoicesByMarkdownTableRulesFromChunks(chunks, docHint); ok {
			out.Result, out.Hit, out.Kind = res, true, InvoiceRuleKindMarkdownTable
		}
	}
	if !out.Hit {
		if res, ok := ExtractInvoicesByFlatLayoutFromChunks(chunks); ok {
			out.Result, out.Hit, out.Kind = res, true, InvoiceRuleKindFlat
		}
	}
	// 成品油专票（第 24 轮任务二）：**必须排在三套通用规则之前**。
	//
	// 理由：成品油票的明细表是 9 列固定列序 + 折扣行 + 跨行括号，
	// 三套通用规则（Line/MarkdownTable/FlatLayout）按「名称在前、金额在后」
	// 猜列位，会把 `车用柴油(VI)` 当规格型号、`0#柴油` 当单位（真机列错位），
	// 且折扣行会被当成「名称=负数金额」的垃圾行。
	// 它们即使「命中」也是错的结果，比不命中更糟 —— 所以本规则优先。
	if !out.Hit {
		if res, ok := ExtractInvoicesByFuelRulesFromChunks(chunks); ok {
			out.Result, out.Hit, out.Kind = res, true, InvoiceRuleKindFuel
		}
	}
	// HTML 表格版（MinerU 新输出）放最后：它只认「发票号码：」段落 + HTML 数据行，
	// 与前两套的判据不重叠，但放最后可以保证更精确的旧格式仍优先命中。
	if !out.Hit {
		if res, ok := ExtractInvoicesByHTMLTableRulesFromChunks(chunks); ok {
			out.Result, out.Hit, out.Kind = res, true, InvoiceRuleKindHTMLTable
		}
	}
	if !out.Hit || out.Result == nil {
		return out
	}
	// 第 117-B12.8 轮：跨页同号合并 + 票面「合 计」绝对优先（须在张数统计之前）。
	ApplyFreightMultipageAndFaceTotals(out.Result, BuildExtractSourceText(chunks))
	// **张数不足时用 HTML 规则补足**（第 24 轮任务二）。
	//
	// 真机事故：一页一票的通行费汇总单（`22d87e28`）被 FlatLayout 命中，
	// 但只提到 21 张，而原文锚点有 24 个 —— 于是上层判「rule result shorter
	// than anchors」→ 转 LLM 补提 → 撞模型限流 429，整份文档的
	// extract_status 卡在 processing，金额/车牌全丢。
	//
	// FlatLayout 对「整行压进一个 colspan 格」的形态天然弱（它按行锚点找金额行，
	// 合并格会让锚点与数据行错位）；而 HTML 规则正是为这种形态写的。
	// 因此这里在「张数不足」时**再跑一次 HTML 规则**，若能补到更多张就换用它 ——
	// 仍然是纯确定性、零 token，比转 LLM 稳得多。
	//
	// 只在张数确实更少时才替换：FlatLayout 对某些旧格式的字段覆盖更好
	//（比如它能读到跨行的备注），无脑替换会把已经正确的字段改坏。
	anchors := CountInvoiceAnchors(chunks)
	if len(out.Result.Invoices) < anchors {
		// 先跑一遍 HTML 规则看它能不能提更多（纯确定性、零 token）
		htmlRes, htmlOK := ExtractInvoicesByHTMLTableRulesFromChunks(chunks)
		htmlCount := 0
		if htmlOK && htmlRes != nil {
			htmlCount = len(htmlRes.Invoices)
		}
		if shouldSupplementWithHTML(len(out.Result.Invoices), anchors, htmlCount) {
			out.Result, out.Kind = htmlRes, InvoiceRuleKindHTMLTable
		}
	}
	out.Total = len(out.Result.Invoices)
	for _, inv := range out.Result.Invoices {
		if InvoiceRuleResultIncomplete(&InvoiceExtractionResult{
			Kind: "invoice", Invoices: []InvoiceExtractionItem{inv},
		}) {
			out.IncompleteCount++
		}
	}
	return out
}

// InvoiceRuleIncompleteNotice 生成半残提示文案（部分缺字段时写进 extract_error，
// 全部缺时由调用方回退 LLM，不使用该文案）。
func InvoiceRuleIncompleteNotice(incomplete, total int) string {
	if incomplete <= 0 || total <= 0 {
		return ""
	}
	return "规则提取有 " + itoa(incomplete) + "/" + itoa(total) + " 张票字段不完整（可能票面格式变化），建议复核"
}

// InvoiceSamplingNotice 生成「文档超长被采样」的提示文案。
// 采样策略保留头 60% + 中 20% + 尾 20%，中段被跳过的部分可能含发票。
func InvoiceSamplingNotice(maxRunes int) string {
	return "文档超出单批上限（" + itoa(maxRunes) + " 字），已按时序采样后送模型，中段内容可能被跳过、可能遗漏部分票据，建议分段核查"
}

// NewExtractSamplingIssue 生成「文档超长被采样」的 warn 级质量问题条目。
//
// Index = -1 表示结果级问题（不针对某一张票），与现有 issues 语义一致；
// 前端 ExtractQualityPanel 按 severity 渲染为黄色告警。
func NewExtractSamplingIssue(maxRunes int) ExtractFieldIssue {
	return ExtractFieldIssue{
		Index:    -1,
		Field:    "",
		Kind:     "truncated",
		Detail:   InvoiceSamplingNotice(maxRunes),
		Severity: issueSeverityWarn,
	}
}

// ExtractInvoiceForSandbox 以**与正式提取完全一致的管线**跑一次发票提取：
//
//	规则（Line → MarkdownTable → FlatLayout，含半残守卫）
//	→ 未命中/整批半残才回退 LLM（同一分批器、同一引导语）
//	→ Normalize + 确定性覆盖 + 物理页码
//	→ FinalizeInvoiceRuleResult（日期归一 + 必填校验 + 正则补洞）
//
// 沙箱此前走的是 `ExtractFleetDocumentFromContent`（map 视图、120000 bytes、
// 无前置规则、无分类锁定），与生产管线差异极大 —— "沙箱通过"并不能预测
// 正式提取的表现。改为调用本函数后，两边共用同一份实现。
//
// model 为 nil 时只跑规则（沙箱可据此验证"规则能否覆盖该票面"）。
func ExtractInvoiceForSandbox(
	ctx context.Context,
	model chat.Chat,
	chunks []*types.Chunk,
	cfg *types.KbExtractConfig,
	docHint string,
) (*InvoiceExtractionResult, error) {
	outcome := ExtractInvoiceByRules(chunks, docHint)
	var res *InvoiceExtractionResult
	sampledIssue := (*ExtractFieldIssue)(nil)
	switch {
	case outcome.Hit && !outcome.AllIncomplete():
		res = outcome.Result
		res.ExtractError = InvoiceRuleIncompleteNotice(outcome.IncompleteCount, outcome.Total)
	case model == nil:
		res = &InvoiceExtractionResult{Kind: "invoice"}
	default:
		report := BuildInvoiceExtractionBatchesWithReport("", "", chunks, 0)
		parts := make([]*InvoiceExtractionResult, 0, len(report.Batches))
		for i, batch := range report.Batches {
			content := strings.TrimSpace(batch.Content)
			if content == "" {
				continue
			}
			guide := "重要提示：以下文本是文档的第 " + itoa(i+1) + "/" + itoa(len(report.Batches)) +
				" 批内容，请逐张提取本批中出现的全部发票，一张都不可遗漏。"
			part, err := ExtractInvoicesFromContentWithRulesGuided(ctx, model, content, cfg, guide)
			if err != nil {
				return nil, err
			}
			parts = append(parts, part)
		}
		res = MergeInvoiceResults(parts)
		if report.Sampled {
			issue := NewExtractSamplingIssue(report.MaxRunes)
			sampledIssue = &issue
		}
	}
	if res == nil {
		res = &InvoiceExtractionResult{Kind: "invoice"}
	}

	src := BuildExtractSourceText(chunks)
	NormalizeInvoiceExtractionResult(res)
	OverlayDeterministicInvoiceFields(res, chunks, invoiceDocFileName(chunks))
	// 与规则/LLM 收尾同源：日期归一 + 必填 + 配置级正则补洞。
	// Finalize 会用重新校验的结果**覆盖** res.ExtractIssues，因此采样告警
	// 必须在它之后追加，否则会被吞掉。
	FinalizeInvoiceRuleResult(ctx, res, src.Content, cfg)
	if sampledIssue != nil {
		res.ExtractIssues = append(res.ExtractIssues, *sampledIssue)
	}
	return res, nil
}

// InvoiceSandboxFields 把一张发票压成「配置字段名 → 值」的 map，供沙箱响应复用
// 既有的 fields/missing 渲染逻辑。
//
// 键名必须落在**配置空间**（camelCase，如 invoiceNo）：发票结构体的 JSON tag 是
// snake_case（invoice_no），而测试弹窗按配置字段名取值、判缺失 —— 若直接把
// marshal 结果下发，所有字段都会键不匹配，被误报成"未提取到"。
// 归一用 canonicalFieldKey（与 ValidateGenericExtraction 同一把尺子）。
func InvoiceSandboxFields(item InvoiceExtractionItem, fields []types.ExtractFieldConfig) map[string]any {
	raw, err := json.Marshal(item)
	if err != nil {
		return map[string]any{}
	}
	src := map[string]any{}
	if err := json.Unmarshal(raw, &src); err != nil {
		return map[string]any{}
	}
	byCanon := make(map[string]any, len(src))
	for k, v := range src {
		byCanon[canonicalFieldKey(k)] = v
	}
	out := make(map[string]any, len(fields))
	for _, f := range fields {
		if v, ok := byCanon[canonicalFieldKey(f.Name)]; ok {
			out[f.Name] = v
		}
	}
	return out
}

// MergeInvoiceResults 把多批结果合并成一份（按发票号去重，保留首次出现）。
//
// 与 handler 内的合并逻辑同源：并发批次写入预分配切片后，必须由主 goroutine
// 顺序合并，保证发票顺序与文档顺序一致（历史事故：并发 append 导致页码错位）。
func MergeInvoiceResults(parts []*InvoiceExtractionResult) *InvoiceExtractionResult {
	merged := &InvoiceExtractionResult{Kind: "invoice"}
	seen := make(map[string]struct{})
	for _, part := range parts {
		if part == nil {
			continue
		}
		if part.ExtractError != "" && merged.ExtractError == "" {
			merged.ExtractError = part.ExtractError
		}
		for _, inv := range part.Invoices {
			no := strings.TrimSpace(inv.InvoiceNo)
			if no != "" {
				if _, dup := seen[no]; dup {
					continue
				}
				seen[no] = struct{}{}
			}
			merged.Invoices = append(merged.Invoices, inv)
		}
	}
	return merged
}
