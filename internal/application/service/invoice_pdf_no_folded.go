// 第 115.5 轮 P0：数电发票「标签与值分列输出」版式的票号回填。
//
// 根因取证（真机 4 份中国电信发票，2026-01-08 / 06-05 / 07-08 / 09-08）：
//
// 这 4 份 PDF 的文本层把**每个字符都单独成行**，且标签与值彻底分列：
//
//	电\n子\n发\n票\n…\n发\n票\n号\n码\n：\n开\n票\n日\n期\n：\n…\n开\n票\n人\n：
//	265070000002371867322026年09月08日重庆星达铜业有限公司…
//
// 即「发票号码：」这个标签后面紧跟的是**其余全部标签**，真正的票号值
// 出现在所有标签之后。任何形如 `发票号码[^0-9]{0,6}(\d{8,24})` 的
// 「标签邻接」正则都必然失败 —— 这解释了为什么第 106 轮的 PDF 兜底
// 对这批文件完全无效，而其它厂商（如电费发票）能补上。
//
// 本文件提供两条确定性策略，按可靠性从高到低：
//  1. 折叠版式 + 标签锚定：把换行折叠成空串后，用「发票号码：」定位，
//     若其后紧跟 8~24 位数字则直接取；否则退到策略 2。
//  2. 折叠版式 + 位置推断：折叠后票号值位于「开票人：」之后，
//     形态为「20 位数字 + 年月日」，用该形态锁定。
//
// 安全边界（与既有 pdfInvoiceNosByPage 一致，不放宽）：
//   - 只在票号为空时补，绝不覆盖已有值；
//   - 只接受 8~24 位纯数字（数电票固定 20 位，传统票 8 位）；
//   - 与同页其它数字（税号 18 位、账号、日期）必须能区分开。
package service

import (
	"regexp"
	"strings"
)

// foldedPDFText 把 PDF 文本层里的换行与多余空白折叠掉，便于按「字符位置」匹配。
//
// 为什么是「折叠成空串」而不是「折叠成空格」：
// 这 4 份文件是逐字符换行，若换成空格会得到 `发 票 号 码 ：`，
// 仍然无法与 `发票号码` 字面匹配。折叠成空串才能还原成 `发票号码：`。
func foldedPDFText(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		switch r {
		case '\n', '\r', '\t', ' ', '\u00a0', '\u3000':
			continue
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// 折叠文本上的票号锚点。
//
// 兼容三种真实形态：
//   - `发票号码：26507000000237186732`（值紧邻标签，最理想）
//   - `发票号码:26507000000237186732`（半角冒号）
//   - `发票号码26507000000237186732`（无冒号，个别版式）
var reFoldedInvoiceNoLabel = regexp.MustCompile(`发票号码[:：]?([0-9]{8,24})`)

// 折叠文本上的「位置推断」锚点：`开票人：` 之后紧跟 `20位票号 + 年月日`。
//
// 为什么用 20 位而不是 8~24 位：这个位置后面还会跟税号（18 位）等长数字，
// 放宽到 8 位会把税号误当票号。数电票固定 20 位，用 20 位最安全。
// 同时要求紧跟 `YYYY年`，进一步排除「20 位纯数字但不是票号」的极端情况。
var reFoldedInvoiceNoByDrawer = regexp.MustCompile(`开票人[:：]?([0-9]{20})([0-9]{4})年`)

// reFoldedInvoiceDate 在折叠文本里定位开票日期。
//
// 与票号同源问题：`开票日期：` 标签与值被其它标签隔开，邻接正则失效。
// 数电票「一页一票」，因此取页内第一个 `YYYY年MM月DD日` 是确定且安全的。
var reFoldedInvoiceDate = regexp.MustCompile(`([0-9]{4})年([0-9]{1,2})月([0-9]{1,2})日`)

// extractFoldedInvoiceNo 在折叠文本上按两条策略取票号，取不到返回空串。
func extractFoldedInvoiceNo(rawText string) string {
	folded := foldedPDFText(rawText)
	if folded == "" {
		return ""
	}
	if m := reFoldedInvoiceNoLabel.FindStringSubmatch(folded); len(m) > 1 {
		if no := strings.TrimSpace(m[1]); no != "" {
			return no
		}
	}
	if m := reFoldedInvoiceNoByDrawer.FindStringSubmatch(folded); len(m) > 2 {
		no, year := strings.TrimSpace(m[1]), strings.TrimSpace(m[2])
		// 年份做一次合理性校验：数电票不会早于 2015 年（全面数字化起点）也不会晚于 2100。
		if no != "" && year >= "2015" && year <= "2100" {
			return no
		}
	}
	return ""
}
