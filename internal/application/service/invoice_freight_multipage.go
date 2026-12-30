// 第 117-B12.8 轮：货运/多页同号电子发票合并与「票面合计绝对优先」。
//
// 两个真机事故驱动本文件：
//
//  1. 同一张跨页电子发票（页眉 `共2页 第1页` / `共2页 第2页`，票号相同）
//     被分段锚点按「发票号码」切成 2~3 个片段，产出多条同号记录：首页只带
//     部分明细求和，尾页的「价税合计（小写）」与「开票人」被单独成条或丢失。
//  2. 单页十几行货运电子发票在「合计」与「价税合计」之间夹着「运输工具信息」
//     子表，明细行残缺求和（如 2380.61/214.26）覆盖了票面合计行
//     （2594.87/233.55，价税合计 2828.42）。
//
// 修复口径：
//   - 相邻页面相同非空发票号码（或 `共N页 第X页` 且同号）合并为一个发票单元；
//     不同发票号一律不合并（2 张不同号电费票仍拆为 2 条）。
//   - 票面「合 计」行与「价税合计（小写）」第一优先；三者勾稽误差 <= 0.02 时
//     绝对锁定，严禁被明细行求和覆盖；仅在票面确实缺失合计行时才回退明细求和。
//   - 尾页权威取值：价税合计、开票人、备注优先取最后一页；明细按页序完整拼接。
package service

import (
	"math"
	"regexp"
	"strings"
)

const freightFaceTolerance = 0.02

var (
	// freightFaceHejiRe 票面「合 计 ¥金额 ¥税额」行（允许「合 计」中间空格）。
	freightFaceHejiRe = regexp.MustCompile(`合\s*计\s*[¥￥]?\s*([\d,]+\.\d{2})\s*[¥￥]?\s*([\d,]+\.\d{2})`)
	// freightFaceTotalRe 票面「(小写)¥价税合计」。
	freightFaceTotalRe = regexp.MustCompile(`[（(]\s*小写\s*[)）]\s*[¥￥]?\s*([\d,]+\.\d{2})`)
	// freightDetailRowRe 货运费用明细行（项目/单位/数量/单价/金额/税率/税额）。
	freightDetailRowRe = regexp.MustCompile(
		`(?is)\*[^<]*运输费</td>\s*<td[^>]*>[^<]*</td>\s*<td[^>]*>[^<]*</td>` +
			`\s*<td[^>]*>([\d,]+\.\d{2})</td>\s*<td[^>]*>([\d,]+\.\d{2})</td>` +
			`\s*<td[^>]*>(\d+(?:\.\d+)?)%</td>\s*<td[^>]*>([\d,]+\.\d{2})</td>`)
	// freightMultipageMarkRe 跨页票页眉「共2页 第1页」。
	freightMultipageMarkRe = regexp.MustCompile(`共\s*(\d+)\s*页\s*第\s*(\d+)\s*页`)
)

type freightInvoiceUnit struct {
	No     string
	Start  int
	End    int
	PageNo int
}

// freightFaceValues 从票面原文提取的权威三元组与开票人。
type freightFaceValues struct {
	Amount      *float64
	Tax         *float64
	TotalAmount *float64
	TaxRate     *float64
	Issuer      string
	Items       []InvoiceExtractionLine
	Matched     bool
}

// ApplyFreightMultipageAndFaceTotals 在规则结果产出后统一执行跨页合并与票面合计锁定。
// 返回合并掉的重复记录数（0 表示没有合并，仅做票面合计校验）。
func ApplyFreightMultipageAndFaceTotals(res *InvoiceExtractionResult, src ExtractSourceText) int {
	if res == nil || res.Kind != "invoice" || len(res.Invoices) == 0 {
		return 0
	}
	units := freightInvoiceUnits(src.Content)
	if len(units) == 0 {
		return 0
	}
	// 按发票号原文顺序给记录分组：连续同号锚点已由 freightInvoiceUnits 合并，
	// 因此「原文单元数 < 记录数」即说明规则按重复号码切出了多条。
	removed := 0
	merged := make([]InvoiceExtractionItem, 0, len(units))
	idx := 0
	for u, unit := range units {
		groupEnd := idx
		for groupEnd < len(res.Invoices) && res.Invoices[groupEnd].InvoiceNo == unit.No {
			groupEnd++
		}
		if groupEnd == idx {
			// 记录与原文单元错位：保守保留，不猜测归属。
			if idx < len(res.Invoices) {
				merged = append(merged, res.Invoices[idx])
				idx++
			}
			continue
		}
		base := res.Invoices[idx]
		if groupEnd-idx > 1 {
			removed += groupEnd - idx - 1
			// 开票人/日期/页码等取组内首个非空值，尾页权威值由票面提取覆盖。
			for j := idx + 1; j < groupEnd; j++ {
				if base.InvoiceDate == "" {
					base.InvoiceDate = res.Invoices[j].InvoiceDate
				}
				if base.InvoiceType == "" {
					base.InvoiceType = res.Invoices[j].InvoiceType
				}
				if base.PageNo < res.Invoices[j].PageNo {
					base.PageNo = res.Invoices[j].PageNo
				}
			}
		}
		base.Page = u + 1
		text := ""
		if unit.Start >= 0 && unit.End <= len(src.Content) && unit.End > unit.Start {
			text = src.Content[unit.Start:unit.End]
		}
		if text != "" {
			applyFreightFaceValues(&base, text)
		}
		merged = append(merged, base)
		idx = groupEnd
	}
	for ; idx < len(res.Invoices); idx++ {
		merged = append(merged, res.Invoices[idx])
	}
	res.Invoices = merged
	return removed
}

// freightInvoiceUnits 把原文按「发票号码」锚点切成发票单元：
// 连续相同发票号归为同一单元（跨页同号），不同号才切分。
func freightInvoiceUnits(content string) []freightInvoiceUnit {
	locs := flatInvoiceNoAnchorRe.FindAllStringSubmatchIndex(content, -1)
	if len(locs) == 0 {
		return nil
	}
	units := make([]freightInvoiceUnit, 0, len(locs))
	for _, loc := range locs {
		no := strings.TrimSpace(content[loc[2]:loc[3]])
		if no == "" {
			continue
		}
		if len(units) > 0 && units[len(units)-1].No == no {
			continue // 同号续页，归入同一张票
		}
		units = append(units, freightInvoiceUnit{No: no, Start: loc[0]})
	}
	for i := range units {
		if i+1 < len(units) {
			units[i].End = units[i+1].Start
		} else {
			units[i].End = len(content)
		}
	}
	return units
}

// applyFreightFaceValues 对货运/多页票应用「票面合计绝对优先」与尾页权威取值。
// 非货运版式直接返回，绝不改动其它业务（如通行费汇总单）已有行为。
func applyFreightFaceValues(inv *InvoiceExtractionItem, text string) {
	if inv == nil || !isFreightFaceLayout(text) {
		return
	}
	vals := extractFreightFaceValues(text)
	if !vals.Matched {
		return
	}
	if vals.Amount != nil {
		inv.Amount = vals.Amount
	}
	if vals.Tax != nil {
		inv.Tax = vals.Tax
	}
	if vals.TotalAmount != nil {
		inv.TotalAmount = vals.TotalAmount
	}
	if vals.TaxRate != nil {
		inv.TaxRate = vals.TaxRate
	}
	if vals.Issuer != "" {
		inv.Issuer = vals.Issuer
		inv.Drawer = vals.Issuer
	}
	if len(vals.Items) > 0 {
		inv.Items = vals.Items
	}
}

func isFreightFaceLayout(text string) bool {
	return strings.Contains(text, "货物运输费") &&
		(strings.Contains(text, "运输工具") || freightFaceHejiRe.MatchString(text) || freightMultipageMarkRe.MatchString(text))
}

// extractFreightFaceValues 按优先级提取票面权威金额：
//
//  1. 「合 计」行金额 + 税额 + 「(小写)」价税合计，三者勾稽通过即绝对锁定；
//  2. 票面无合计行时，用全部费用明细行求和与「(小写)」价税合计勾稽；
//  3. 明细求和与价税合计不勾稽时，按明细税率从价税合计反推，绝不用残缺明细求和。
func extractFreightFaceValues(text string) freightFaceValues {
	var out freightFaceValues
	// 开票人：尾页权威，取最后一个非空命中。
	issuers := flatIssuerCell.FindAllStringSubmatch(text, -1)
	for i := len(issuers) - 1; i >= 0; i-- {
		name := strings.TrimSpace(issuers[i][1])
		if name != "" && !strings.ContainsAny(name, "<>\\：:") {
			out.Issuer = name
			break
		}
	}
	// 价税合计：尾页权威，取最后一个「(小写)」金额。
	totals := freightFaceTotalRe.FindAllStringSubmatch(text, -1)
	if len(totals) > 0 {
		out.TotalAmount = parseAmountToFloat(strings.ReplaceAll(totals[len(totals)-1][1], ",", ""))
	}
	// 明细行按页序完整拼接（只收费用行，运输工具信息子表不混入金额明细）。
	rows := freightDetailRowRe.FindAllStringSubmatch(text, -1)
	sumAmount, sumTax := 0.0, 0.0
	rateSeen := -1.0
	rateConsistent := true
	for _, m := range rows {
		amt := parseAmountToFloat(strings.ReplaceAll(m[1], ",", ""))
		tax := parseAmountToFloat(strings.ReplaceAll(m[4], ",", ""))
		rate := parsePercentToFloat(m[3])
		if amt == nil || tax == nil {
			continue
		}
		out.Items = append(out.Items, InvoiceExtractionLine{
			Name:    "*运输服务*货物运输费",
			Amount:  amt,
			TaxRate: rate,
			TaxAmt:  tax,
		})
		sumAmount += *amt
		sumTax += *tax
		if rate != nil {
			if rateSeen >= 0 && math.Abs(*rate-rateSeen) > 1e-6 {
				rateConsistent = false
			}
			rateSeen = *rate
		}
	}
	if !freightFaceHejiRe.MatchString(text) && len(out.Items) == 0 {
		return out
	}
	out.Matched = true
	if rateSeen > 0 && rateConsistent {
		out.TaxRate = &rateSeen
	}
	// 第一优先级：票面「合 计」行。
	if m := freightFaceHejiRe.FindStringSubmatch(text); len(m) > 2 {
		faceAmt := parseAmountToFloat(strings.ReplaceAll(m[1], ",", ""))
		faceTax := parseAmountToFloat(strings.ReplaceAll(m[2], ",", ""))
		if faceAmt != nil && faceTax != nil {
			// 勾稽守卫：票面合计与价税合计自洽时绝对锁定，禁止被明细求和覆盖。
			ok := out.TotalAmount == nil ||
				math.Abs(round2(*faceAmt+*faceTax)-*out.TotalAmount) <= freightFaceTolerance
			if ok {
				out.Amount = faceAmt
				out.Tax = faceTax
				if out.TotalAmount == nil {
					total := round2(*faceAmt + *faceTax)
					out.TotalAmount = &total
				}
				if out.TaxRate == nil && *faceAmt > 0 {
					r := round2(*faceTax / *faceAmt)
					out.TaxRate = &r
				}
				return out
			}
		}
	}
	// 第二优先级：全部费用明细之和与票面价税合计勾稽。
	if len(out.Items) > 0 {
		sumA, sumT := round2(sumAmount), round2(sumTax)
		ok := out.TotalAmount != nil && math.Abs(sumA+sumT-*out.TotalAmount) <= freightFaceTolerance
		if ok {
			out.Amount, out.Tax = &sumA, &sumT
			return out
		}
		// 第三优先级：按明细税率从价税合计反推，绝不用残缺明细求和。
		if out.TotalAmount != nil && out.TaxRate != nil && *out.TaxRate > 0 && *out.TaxRate < 1 {
			amt := round2(*out.TotalAmount / (1 + *out.TaxRate))
			tax := round2(*out.TotalAmount - amt)
			out.Amount, out.Tax = &amt, &tax
			return out
		}
		if out.TotalAmount == nil {
			out.Amount, out.Tax = &sumA, &sumT
			total := round2(sumA + sumT)
			out.TotalAmount = &total
		}
	}
	return out
}
