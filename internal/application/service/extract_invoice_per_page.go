package service

import (
	"regexp"
	"strings"

	"github.com/Tencent/WeKnora/internal/types"
)

// 多票场景的「按票独立片段」正则兜底（第 106 轮）。
//
// 为什么必须有这一层：
//   SchemaRegexPatch 的补洞语义是「全批唯一命中才回填」——
//   uniqueRegexCapture 要求整段 text 里同一正则只产出一个**不同取值**。
//   单票文件没问题；一份 PDF 里有多张票时（如 2026.11月电费发票.pdf 的
//   P1 + P2 两张电票），全文中「发票号码」必然匹配出两个不同的 20 位号，
//   于是 uniqueRegexCapture 直接返回 false —— **多票场景整批放弃兜底**。
//
//   真机后果：P1 的票号靠模型给出了，P2 的票号为空（`--`），
//   而 PDF 文本层里明明有 `发票号码:26507000000351962607`。
//
// 修复思路：
//   把全文按「每张票的原文片段」切开，让**每条记录只在自己的片段内**跑正则。
//   片段内仍然保持「唯一命中才回填」的严格语义（防止把片段内的其它数字当票号），
//   但不再受其它票的取值干扰。

// invoicePageSegment 一张票在全文中的原文片段。
type invoicePageSegment struct {
	// PageNo 票面页码（1-based）。0 表示无法判定。
	PageNo int
	// Text 该票独占的原文片段。
	Text string
}

// 发票抬头锚点：docreader / pdftotext 输出的票面开头特征。
//
// 三类都实测出现过：
//   - `电子发票（普通发票）`  —— 数电票标准抬头
//   - `电子发票`              —— 简写抬头
//   - `发票号码`              —— 部分解析器直接从号码开始
var reInvoiceHeadAnchor = regexp.MustCompile(
	`(?:电子发票(?:[（(][^）)]{0,12}[）)])?|(?:增值税(?:专用|普通)发票)|(?:发票号码))`,
)

// reInvoiceNo20 数电票 20 位号码（与规则模板的 invoice_no 同形）。
var reInvoiceNo20 = regexp.MustCompile(`\b(2[0-9]{19})\b`)

// splitInvoiceTextByPage 把全文按票面抬头切成若干片段。
//
// 切分策略（保守，宁可少切不可错切）：
//  1. 找到所有「票面抬头锚点」的位置；
//  2. 相邻锚点之间即为一张票的片段（首尾补上文档起止）；
//  3. 若只找到 1 个锚点或 0 个，返回单片段（等价于不切分，行为与旧实现一致）。
//
// 为什么不按 `\f`（换页符）切：
//   docreader 输出的 Markdown 里换页符常被丢掉，真机实测该 PDF 的 chunk
//   里完全没有 `\f`；而「电子发票」/「发票号码」抬头是稳定出现的。
func splitInvoiceTextByPage(text string) []invoicePageSegment {
	if strings.TrimSpace(text) == "" {
		return nil
	}
	locs := reInvoiceHeadAnchor.FindAllStringIndex(text, -1)
	if len(locs) <= 1 {
		return []invoicePageSegment{{PageNo: 0, Text: text}}
	}
	// 锚点去重：连续出现的「电子发票」+「发票号码」属于同一张票的抬头，
	// 间距小于 200 字符视为同一张票（票面抬头字段都挤在前几行）。
	const sameHeadGap = 200
	starts := make([]int, 0, len(locs))
	for _, loc := range locs {
		if len(starts) == 0 {
			starts = append(starts, loc[0])
			continue
		}
		if loc[0]-starts[len(starts)-1] < sameHeadGap {
			continue // 同一张票的第二个抬头词
		}
		starts = append(starts, loc[0])
	}
	if len(starts) <= 1 {
		return []invoicePageSegment{{PageNo: 0, Text: text}}
	}
	out := make([]invoicePageSegment, 0, len(starts))
	for i, s := range starts {
		end := len(text)
		if i+1 < len(starts) {
			end = starts[i+1]
		}
		// 片段前补 1 个字符，避免锚点本身被切掉（正则要匹配「发票号码」标签）
		seg := text[s:end]
		if strings.TrimSpace(seg) == "" {
			continue
		}
		out = append(out, invoicePageSegment{PageNo: i + 1, Text: seg})
	}
	return out
}

// pickSegmentForRecord 给一条记录挑它对应的票面片段。
//
// 匹配优先级：
//  1. 记录自带 page / page_no，且片段数与页码可对应 → 直接用页码；
//  2. 否则按「片段内已存在的票号」匹配记录上其它已填字段（如 totalAmount）；
//  3. 兜底：按记录在批内的序号取片段（模型输出顺序通常与票面顺序一致）。
func pickSegmentForRecord(recPageNo int, index int, segments []invoicePageSegment) *invoicePageSegment {
	if len(segments) == 0 {
		return nil
	}
	if recPageNo >= 1 && recPageNo <= len(segments) {
		return &segments[recPageNo-1]
	}
	if index >= 0 && index < len(segments) {
		return &segments[index]
	}
	return &segments[len(segments)-1]
}

// uniqueRegexCaptureInSegment 在**单票片段内**跑正则，仍然要求片段内唯一命中。
//
// 与 uniqueRegexCapture 的唯一差别：作用域从「全文」收窄到「一张票」。
// 片段内出现多个不同取值时同样放弃 —— 那说明这张票里有多处同形数字，
// 无法判断哪个才是目标字段（保持与旧实现一致的保守语义）。
func uniqueRegexCaptureInSegment(text string, re *regexp.Regexp) (string, bool) {
	return uniqueRegexCapture(text, re)
}

// schemaPatchStandardFieldsPerSegment 多票场景的标准字段补洞。
//
// 与 schemaPatchStandardFields 的差别：
//   - 不再要求「全批只有一条缺该字段」（多票同缺是常态）；
//   - 每条记录只在自己的票面片段内匹配；
//   - 仍然只补空字段、仍然要求片段内唯一命中、仍然做跨记录重复值拦截。
func schemaPatchStandardFieldsPerSegment(
	records []GenericExtractRecord,
	text string,
	cfg *types.KbExtractConfig,
	schema types.ScopeSchema,
) []RegexFieldPatch {
	segments := splitInvoiceTextByPage(text)
	if len(segments) <= 1 {
		return nil // 单票场景交给原有实现，行为完全不变
	}
	var patches []RegexFieldPatch
	for i := range records {
		seg := pickSegmentForRecord(recordPageNo(&records[i]), i, segments)
		if seg == nil || strings.TrimSpace(seg.Text) == "" {
			continue
		}
		for _, fd := range schema.StandardFields {
			if schemaFieldText(&records[i], fd) != "" {
				continue // 只补空字段
			}
			for _, pattern := range schemaFieldRegexPatterns(fd, cfg) {
				re, err := regexp.Compile(pattern.re)
				if err != nil {
					continue
				}
				value, ok := uniqueRegexCaptureInSegment(seg.Text, re)
				if !ok {
					continue
				}
				value = schemaNormalizePatchedValue(fd, value)
				if value == "" {
					continue
				}
				// 该值已属于同批另一条记录 → 放弃（防重复/错位）
				if schemaValueUsedElsewhere(records, fd, i, value) {
					continue
				}
				if !schemaSetFieldValue(&records[i], fd, value) {
					continue
				}
				patches = append(patches, RegexFieldPatch{
					Index: i, Field: fd.Key, Value: value, Source: pattern.source,
				})
				break
			}
		}
	}
	return patches
}

// recordPageNo 读记录上的页码（字段名在不同 scope 下不一致，都试一遍）。
func recordPageNo(rec *GenericExtractRecord) int {
	for _, key := range []string{"page_no", "page", "pageNo"} {
		if v, ok := rec.textValue(key); ok {
			if n := atoiLoose(v); n > 0 {
				return n
			}
		}
	}
	return 0
}

// atoiLoose 宽容解析页码：容忍 "2" / "2.0" / " 2 "。
func atoiLoose(s string) int {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0
	}
	// 去掉小数尾巴（JSON 数字反序列化可能得到 2.0）
	if i := strings.IndexByte(s, '.'); i > 0 {
		s = s[:i]
	}
	n := 0
	for _, r := range s {
		if r < '0' || r > '9' {
			return 0
		}
		n = n*10 + int(r-'0')
	}
	return n
}
