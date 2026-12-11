package service

import (
	"strings"
	"testing"
)

// verticalText 生成「逐字符换行」的真实版式样本（与真机取证逐字对应）。
func verticalText(parts ...string) string {
	var b strings.Builder
	for _, p := range parts {
		for _, r := range p {
			b.WriteRune(r)
			b.WriteString("\n")
		}
	}
	return b.String()
}

// TestRound115_5_FoldedNoByDrawer 复刻真机版式：标签逐字换行 + 值分列在最后。
func TestRound115_5_FoldedNoByDrawer(t *testing.T) {
	// 与 /tmp/p0908.pdf 的文本层同构：标签全在前，值全在后。
	page := verticalText("电子发票（增值税专用发票）", "发票号码：", "开票日期：",
		"购买方信息", "名称：", "销售方信息", "开票人：") +
		"26507000000237186732" + "2026年09月08日" + "重庆星达铜业有限公司" +
		"91500227MA5U54AJ0A" + "中国电信股份有限公司璧山分公司" + "91500227903947393Q"

	got := extractFoldedInvoiceNo(page)
	if got != "26507000000237186732" {
		t.Fatalf("票号回填失败：want 26507000000237186732, got %q", got)
	}
}

// TestRound115_5_FoldedNoAdjacent 验证「值紧邻标签」的理想版式仍能命中。
func TestRound115_5_FoldedNoAdjacent(t *testing.T) {
	cases := []struct {
		name string
		text string
		want string
	}{
		{"全角冒号", "发票号码：26507000000351962607 开票日期：2026年12月05日", "26507000000351962607"},
		{"半角冒号", "发票号码:26507000000351962607", "26507000000351962607"},
		{"无冒号", "发票号码26507000000351962607", "26507000000351962607"},
		{"冒号后换行", "发票号码：\n26507000000351962607", "26507000000351962607"},
		{"8位传统票号", "发票号码：12345678", "12345678"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := extractFoldedInvoiceNo(c.text); got != c.want {
				t.Fatalf("want %q, got %q", c.want, got)
			}
		})
	}
}

// TestRound115_5_NoFalsePositive 验证不会把税号 / 账号误当票号。
func TestRound115_5_NoFalsePositive(t *testing.T) {
	// 只有税号与账号、没有票号标签：两条策略都不应命中。
	onlyTax := "91500227MA5U54AJ0A 91500227903947393Q 50050118370000000047"
	if got := extractFoldedInvoiceNo(onlyTax); got != "" {
		t.Fatalf("无票号标签时不得返回任何值，got %q", got)
	}

	// 有「开票人：」但后面跟的是 18 位税号（非 20 位）：策略 2 不得命中。
	wrongLen := "开票人：91500227903947393Q2026年09月08日"
	if got := extractFoldedInvoiceNo(wrongLen); got != "" {
		t.Fatalf("18 位数字不得被当作票号，got %q", got)
	}
}

// TestRound115_5_MultiPageNoCrossTalk 验证多页各自取号、不串号。
func TestRound115_5_MultiPageNoCrossTalk(t *testing.T) {
	pages := []string{
		verticalText("发票号码：", "开票人：") + "26507000000000000001" + "2026年01月08日",
		verticalText("发票号码：", "开票人：") + "26507000000000000002" + "2026年02月08日",
	}
	nos := make([]string, 0, len(pages))
	for _, p := range pages {
		nos = append(nos, extractFoldedInvoiceNo(p))
	}
	if nos[0] != "26507000000000000001" || nos[1] != "26507000000000000002" {
		t.Fatalf("多页票号串号：%v", nos)
	}
}

// TestRound115_5_FoldKeepsChinese 验证折叠不破坏中文（避免误删全角字符）。
func TestRound115_5_FoldKeepsChinese(t *testing.T) {
	got := foldedPDFText("发\n票\n号\n码\n：\n2\n6\n5\n0\n7\n")
	if got != "发票号码：26507" {
		t.Fatalf("折叠结果错误：%q", got)
	}
}

// TestRound115_5_FoldedDate 验证折叠版式下开票日期也能回填。
func TestRound115_5_FoldedDate(t *testing.T) {
	page := verticalText("发票号码：", "开票日期：", "开票人：") +
		"26507000000237186732" + "2026年09月08日" + "重庆星达铜业有限公司"
	folded := foldedPDFText(page)
	m := reFoldedInvoiceDate.FindStringSubmatch(folded)
	if len(m) < 4 {
		t.Fatalf("日期未命中：%q", folded)
	}
	got := m[1] + "-" + m[2] + "-" + m[3]
	if got != "2026-09-08" {
		t.Fatalf("want 2026-09-08, got %q", got)
	}
}

// TestRound115_5_DigitStemNotMistaken 验证「文件名主干就是票号」不被误判为误填。
//
// 真机反例（中国电信 4 份）：file_name = 26507000000237186732.pdf，
// 票号值恰好等于主干 —— 旧规则把它清空，导致 PDF 兜底补到的正确值被抹掉。
func TestRound115_5_DigitStemNotMistaken(t *testing.T) {
	const no = "26507000000237186732"
	// 主干是纯数字 20 位 → 相等不应被判为误填
	if v, changed := cleanInvoiceNoValue(no, no+".pdf"); changed || v != no {
		t.Fatalf("纯数字主干不应清空：got=%q changed=%v", v, changed)
	}
	// 对照：中文文件名主干 → 相等必须清空
	if v, changed := cleanInvoiceNoValue("2026.11月电费发票", "2026.11月电费发票.pdf"); !changed || v != "" {
		t.Fatalf("中文主干必须清空：got=%q changed=%v", v, changed)
	}
	// 对照：8 位纯数字主干同样放行
	if v, changed := cleanInvoiceNoValue("12345678", "12345678.pdf"); changed || v != "12345678" {
		t.Fatalf("8 位纯数字主干不应清空：got=%q changed=%v", v, changed)
	}
}
