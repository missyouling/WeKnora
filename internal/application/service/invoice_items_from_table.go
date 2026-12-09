package service

import (
	"math"
	"regexp"
	"strings"
)

// 按「表格金额合计」回填明细（第 107 轮）。
//
// 事故背景（真机 `2026.11月电费发票.pdf`）：
//   第 106 轮为补 P2 票号，新增了「PDF 文本层按页补出整张缺失票」的能力
//   （`BuildInvoicesFromPDFSnapshots`）。它只填了形状确定的标量字段
//   —— 票号 / 代码 / 日期 / 价税合计 / 税率 / 购销方税号 —— 于是 P2 有了票号，
//   却**没有明细行、没有不含税金额、没有税额**，详情抽屉里「项目明细」整块消失。
//
// 为什么不用 PDF 文本层重建明细行：
//   `ledongthuc/pdf` 的第 2 页输出是**列优先流**（先整列扫完再下一列），
//   名称会被数字块拆成前后两段（`*电网企业代收国家重大水利` … `利工程建设基金*代征基金`），
//   按行重建的可靠性远低于已经结构化的来源。
//
// 为什么用「合计匹配」定位表格：
//   docreader 输出的 chunk 里，明细表是标准 `<tr><td>` 结构；一份文档可能有多张票的
//   表格，但**每张票的明细金额之和应当等于它的价税合计**（或等于不含税金额）。
//   实测 P2：1137.21 + 11551.16 + 3595.30 + 10817.74 + 288.78 = 27390.19，
//   与票面价税合计逐分相等 —— 这是确定性信号，不依赖页码，也不依赖票头（票头已被图化）。

// reHTMLTableBlock 抓取一个完整表格。
var reHTMLTableBlock = regexp.MustCompile(`(?is)<table[^>]*>(.*?)</table>`)

// reHTMLTableRow 抓取表格内的一行。
var reHTMLTableRow = regexp.MustCompile(`(?is)<tr[^>]*>(.*?)</tr>`)

// reHTMLTableCell 抓取单元格（含 colspan，仅用于切分，不做跨列推算）。
var reHTMLTableCell = regexp.MustCompile(`(?is)<t[dh][^>]*>(.*?)</t[dh]>`)

// reHTMLTagStrip 去标签（单元格文本清洗）。
var reHTMLTagStrip = regexp.MustCompile(`(?s)<[^>]+>`)

// htmlItemRow 一行可用的明细数据（金额是必填项，其余可空）。
type htmlItemRow struct {
	Name     string
	Unit     string
	Qty      *float64
	Price    *float64
	Amount   *float64
	TaxRate  *float64
	TaxAmt   *float64
	RawCells []string
}

// cleanHTMLCell 单元格纯文本化。
func cleanHTMLCell(s string) string {
	out := reHTMLTagStrip.ReplaceAllString(s, " ")
	out = strings.ReplaceAll(out, "&nbsp;", " ")
	out = strings.ReplaceAll(out, "&amp;", "&")
	out = strings.ReplaceAll(out, "&lt;", "<")
	out = strings.ReplaceAll(out, "&gt;", ">")
	return strings.Join(strings.Fields(out), " ")
}

// isNumericCell 判断单元格是否是可解析的数值（含千分位）。
func isNumericCell(s string) bool {
	if s == "" {
		return false
	}
	_, ok := parsePatchedNumber(s)
	return ok
}

// parseHTMLItemRow 尝试把一行单元格解析成明细行。
//
// 判定（保守，宁可漏也不误填）：
//  1. 首格必须是「项目名称」形态 —— 以 `*` 开头（增值税票的项目名规范），
//     或含「代征基金 / 电费 / 水费 / 通行费」等明确业务词；
//  2. 至少有一个可解析的金额单元格；
//  3. 名称格不得是表头词（项目名称 / 合计 / 价税合计）。
//
// 列位不写死：按「从左到右第一个数值格 = 数量或单价起点」推断，
// 金额取**最后一个宽高数值**之前的那个 —— 因为不同票种的列数不同
// （电费 6 列、通行费 8 列），写死下标必然在另一种票上错位。
func parseHTMLItemRow(cells []string) (htmlItemRow, bool) {
	row := htmlItemRow{RawCells: cells}
	if len(cells) < 3 {
		return row, false
	}
	name := strings.TrimSpace(cells[0])
	if name == "" {
		return row, false
	}
	// 表头/合计行排除
	for _, bad := range []string{"项目名称", "合 计", "合计", "价税合计", "小计", "费用组成"} {
		if strings.Contains(name, bad) {
			return row, false
		}
	}
	// 名称必须像业务项目：`*xx*yy` 形态，或含明确业务词
	looksItem := strings.HasPrefix(name, "*") ||
		strings.Contains(name, "电费") || strings.Contains(name, "水费") ||
		strings.Contains(name, "气费") || strings.Contains(name, "油费") ||
		strings.Contains(name, "通行费") || strings.Contains(name, "基金") ||
		strings.Contains(name, "代征") || strings.Contains(name, "服务费")
	if !looksItem {
		return row, false
	}
	row.Name = name

	// 依次收集数值格（保留所属单元格下标），并记录税率格位置。
	//
	// 为什么必须记「位置」而不只是数值序列：不同票种列数不同，
	// 单看数值个数无法区分「数量+单价+金额」（不征税票）与「金额+税额」（普通票）。
	// 税率格是天然分界：它之前的最后一个数是金额，之后的第一个数是税额。
	type numPos struct {
		v    float64
		cell int
	}
	nums := make([]numPos, 0, 4)
	rateCell := -1
	for i := 1; i < len(cells); i++ {
		c := strings.TrimSpace(cells[i])
		if c == "" {
			continue
		}
		// 税率：13% / 9% / 3% / 不征税 / 免税
		if strings.Contains(c, "%") {
			if v, ok := parsePatchedNumber(strings.ReplaceAll(c, "%", "")); ok {
				row.TaxRate = &v
				rateCell = i
			}
			continue
		}
		if c == "不征税" || c == "免税" || c == "不征收" {
			zero := 0.0
			row.TaxRate = &zero
			rateCell = i
			continue
		}
		if !isNumericCell(c) {
			if row.Unit == "" && len([]rune(c)) <= 6 {
				row.Unit = c
			}
			continue
		}
		// 一个单元格里可能塞了多个数（`colspan` 合并「数量 单价」是常见排版）：
		//   <td colspan="2">577558 0.00196899705311</td>
		// 必须逐个拆出来，否则会被 `parsePatchedNumber` 去掉空格后拼成一个
		// 荒谬的大数（5775580.001968997…），导致整张表的合计完全对不上。
		parts := strings.Fields(c)
		allNum := len(parts) > 1
		if allNum {
			for _, p := range parts {
				if !isNumericCell(p) {
					allNum = false
					break
				}
			}
		}
		if allNum {
			for _, p := range parts {
				if v, ok := parsePatchedNumber(p); ok {
					nums = append(nums, numPos{v: v, cell: i})
				}
			}
			continue
		}
		if v, ok := parsePatchedNumber(c); ok {
			nums = append(nums, numPos{v: v, cell: i})
		}
	}
	if len(nums) == 0 {
		return row, false
	}

	// 金额 / 税额定位（见上方注释：税率格是分界）
	amountAt := -1
	taxAt := -1
	if rateCell >= 0 {
		for i := range nums {
			if nums[i].cell < rateCell {
				amountAt = i
			}
		}
		for i := range nums {
			if nums[i].cell > rateCell {
				taxAt = i
				break
			}
		}
	}
	if amountAt < 0 {
		amountAt = len(nums) - 1 // 无税率格（或税率格在所有数值之前）：最后一个数是金额
	}
	row.Amount = floatPtrCopy(nums[amountAt].v)
	if taxAt >= 0 {
		row.TaxAmt = floatPtrCopy(nums[taxAt].v)
	}
	// 金额之前的数值按「数量、单价」解释（够两个才取，避免把税额当单价）
	before := make([]float64, 0, 2)
	for i := 0; i < amountAt; i++ {
		if i == taxAt {
			continue
		}
		before = append(before, nums[i].v)
	}
	if len(before) >= 2 {
		row.Qty = floatPtrCopy(before[0])
		row.Price = floatPtrCopy(before[1])
	} else if len(before) == 1 {
		row.Qty = floatPtrCopy(before[0])
	}
	return row, true
}

func floatPtrCopy(v float64) *float64 { return &v }

// collectHTMLItemRows 从一个 `<table>` 块里收集所有可用明细行。
func collectHTMLItemRows(tableHTML string) []htmlItemRow {
	rows := reHTMLTableRow.FindAllStringSubmatch(tableHTML, -1)
	out := make([]htmlItemRow, 0, len(rows))
	for _, r := range rows {
		cellsRaw := reHTMLTableCell.FindAllStringSubmatch(r[1], -1)
		if len(cellsRaw) < 3 {
			continue
		}
		cells := make([]string, 0, len(cellsRaw))
		for _, c := range cellsRaw {
			cells = append(cells, cleanHTMLCell(c[1]))
		}
		if row, ok := parseHTMLItemRow(cells); ok {
			out = append(out, row)
		}
	}
	return out
}

// moneyEqual 金额比较：按分取整后相等（容忍浮点误差）。
func moneyEqual(a, b float64) bool {
	return int64(math.Round(a*100)) == int64(math.Round(b*100))
}

// FillInvoiceItemsByTableTotal 用「表格明细金额合计 == 票面合计」定位并回填明细。
//
// 适用对象：**明细为空**的发票记录（第 106 轮 PDF 兜底补出来的那张票就是这种）。
//
// 匹配规则（依次尝试，取第一个命中的表格，且该表格不能被已用满）：
//  1. 行金额之和 == 该票 `total_amount`（价税合计口径，电费票实证成立）；
//  2. 行金额之和 == 该票 `amount`（不含税金额口径，增值税票常见）。
//
// 命中后同时补齐：
//   - `items`  ：逐行 Name/Unit/Qty/Price/Amount/TaxRate/TaxAmt；
//   - `amount` ：行金额之和（回填为不含税金额）；
//   - `tax`    ：行税额之和（票面「不征税」时税率 0、税额 0）。
//
// 安全边界：只补**空**明细；同一张表不得分配给两张票；匹配不上就原样返回。
func FillInvoiceItemsByTableTotal(invoices []InvoiceExtractionItem, fullText string) int {
	if len(invoices) == 0 || strings.TrimSpace(fullText) == "" {
		return 0
	}
	// 先收集所有候选表格及其行
	tables := reHTMLTableBlock.FindAllStringSubmatch(fullText, -1)
	if len(tables) == 0 {
		return 0
	}
	type tableInfo struct {
		rows   []htmlItemRow
		sumAmt float64
		used   bool
	}
	infos := make([]tableInfo, 0, len(tables))
	for _, t := range tables {
		rows := collectHTMLItemRows(t[1])
		if len(rows) == 0 {
			continue
		}
		sum := 0.0
		ok := true
		for _, r := range rows {
			if r.Amount == nil {
				ok = false
				break
			}
			sum += *r.Amount
		}
		if !ok {
			continue
		}
		infos = append(infos, tableInfo{rows: rows, sumAmt: sum})
	}
	if len(infos) == 0 {
		return 0
	}

	filled := 0
	for i := range invoices {
		inv := &invoices[i]
		if len(inv.Items) > 0 {
			continue // 已有明细：不动
		}
		var hit *tableInfo
		for ti := range infos {
			if infos[ti].used {
				continue
			}
			if inv.TotalAmount != nil && moneyEqual(infos[ti].sumAmt, *inv.TotalAmount) {
				hit = &infos[ti]
				break
			}
			if inv.Amount != nil && moneyEqual(infos[ti].sumAmt, *inv.Amount) {
				hit = &infos[ti]
				break
			}
		}
		if hit == nil {
			continue
		}
		hit.used = true
		lines := make([]InvoiceExtractionLine, 0, len(hit.rows))
		sumTax := 0.0
		hasTax := false
		for _, r := range hit.rows {
			line := InvoiceExtractionLine{Name: r.Name, Amount: r.Amount, TaxRate: r.TaxRate, TaxAmt: r.TaxAmt}
			if r.Unit != "" {
				line.Unit = r.Unit
			}
			if r.Qty != nil {
				line.Qty = r.Qty
			}
			if r.Price != nil {
				line.Price = r.Price
			}
			lines = append(lines, line)
			if r.TaxAmt != nil {
				sumTax += *r.TaxAmt
				hasTax = true
			}
		}
		inv.Items = lines
		// 不含税金额：行金额合计。
		// **必须 roundMoney**：5 个两位小数逐项相加会产生浮点尾差
		// （实测 27390.189999999995），落库后金额列显示成 27390.189999999995，
		// 与票面 27390.19 不等 —— 财务数据必须精确到分。
		amt := roundMoney(hit.sumAmt)
		inv.Amount = &amt
		if hasTax {
			tax := roundMoney(sumTax)
			inv.Tax = &tax
		} else if inv.Tax == nil {
			zero := 0.0
			inv.Tax = &zero
		}
		filled++
	}
	return filled
}
