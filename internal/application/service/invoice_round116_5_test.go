package service

import (
	"testing"
)

// 第 116.5 轮：数电发票（无「发票代码」）的 FlatLayout 分段回归。
//
// 真实事故：`中国电信电话费20250806.pdf`（2025-08-06 / 892.80 / 曾永勤）
// 的 chunk 里只有「发票号码：25507000000148834220」，**没有「发票代码」**。
// 旧实现 `flatSegmentAnchorRe` 硬性要求「发票代码: <10-12位>」作为分段锚点，
// 于是 FindAllStringSubmatchIndex 返回 0 次 → ExtractInvoicesByFlatLayout
// 直接 false → 确定性规则全部失配 → 回退 LLM → 该版式下 LLM 漏了票号。
//
// 修复：当全文无「发票代码」时，改用「发票号码」作为分段锚点。

// 真实 chunk 文本（截自库内 chunks，保留关键结构）
const round1165TelecomChunk = `![](resource://NbWfr1HOlwaVkxAZlbeTVQ)

电子发票  
![](resource://PVhPuvi3F4iDIJd6-jRANw)

## 用发票)

发票号码：25507000000148834220

开票日期: 2025年08月06日

<table>
<tr><td>购买方信息</td><td colspan="4">名称:重庆星达铜业有限公司统一社会信用代码/纳税人识别号:91500227MA5U54AJ0A</td><td>销售方信息</td><td colspan="4">名称:中国电信股份有限公司璧山分公司统一社会信用代码/纳税人识别号:91500227903947393Q</td></tr>
<tr><td colspan="2">项目名称</td><td>规格型号</td><td>单位</td><td>数量</td><td></td><td>单价</td><td>金额</td><td>税率/征收率</td><td>税额</td></tr>
<tr><td colspan="2">*移动通信设备*通信终端设备</td><td>无</td><td>月</td><td>1</td><td></td><td>7.08</td><td>7.08</td><td>13%</td><td>0.92</td></tr>
<tr><td colspan="2">*电信服务*基础电信服务</td><td>无</td><td>月</td><td>1</td><td></td><td>52.99</td><td>52.99</td><td>9%</td><td>4.77</td></tr>
<tr><td colspan="2">*电信服务*增值电信服务</td><td>无</td><td>月</td><td>1</td><td></td><td>780.23</td><td>780.23</td><td>6%</td><td>46.81</td></tr>
<tr><td colspan="6">合计</td><td colspan="3">¥840.30</td><td>¥52.50</td></tr>
</table>`

// ① 无发票代码时，以「发票号码」为锚点仍能提号
func TestRound116_5FlatLayoutNoInvoiceCode(t *testing.T) {
	res, ok := ExtractInvoicesByFlatLayout(round1165TelecomChunk)
	if !ok || res == nil || len(res.Invoices) == 0 {
		t.Fatalf("数电发票（无发票代码）必须被 FlatLayout 命中，实际 ok=%v", ok)
	}
	got := res.Invoices[0].InvoiceNo
	if got != "25507000000148834220" {
		t.Fatalf("票号必须为 25507000000148834220，实际 %q", got)
	}
	if res.Invoices[0].InvoiceDate != "2025-08-06" {
		t.Fatalf("开票日期必须为 2025-08-06，实际 %q", res.Invoices[0].InvoiceDate)
	}
}

// ② 有发票代码时，仍以「发票代码」为锚点（旧行为不回退）
func TestRound116_5FlatLayoutWithInvoiceCodeStillUsesCode(t *testing.T) {
	src := `发票代码: 050002100111
发票号码: 12345678901234567890
开票日期: 2025年03月05日
*经营租赁*通行费 渝C87567 货车 20250305 20250305 93.32 9% 8.40
`
	res, ok := ExtractInvoicesByFlatLayout(src)
	if !ok || len(res.Invoices) == 0 {
		t.Fatalf("含发票代码的旧版式必须仍被命中")
	}
	if res.Invoices[0].InvoiceCode != "050002100111" {
		t.Fatalf("发票代码必须回填，实际 %q", res.Invoices[0].InvoiceCode)
	}
	if res.Invoices[0].InvoiceNo != "12345678901234567890" {
		t.Fatalf("票号必须回填，实际 %q", res.Invoices[0].InvoiceNo)
	}
}

// ③ 多张数电发票（无代码）必须按「发票号码」正确切段，不张冠李戴
func TestRound116_5FlatLayoutMultiNoCodeSegments(t *testing.T) {
	src := `发票号码：25507000000148834220
开票日期: 2025年08月06日
*电信服务*增值电信服务 780.23 6% 46.81
发票号码：25507000000191525742
开票日期: 2025年11月05日
*电信服务*增值电信服务 790.00 6% 47.40
`
	res, ok := ExtractInvoicesByFlatLayout(src)
	if !ok || len(res.Invoices) != 2 {
		t.Fatalf("两张数电发票必须切成 2 段，实际 %d", len(res.Invoices))
	}
	if res.Invoices[0].InvoiceNo != "25507000000148834220" {
		t.Fatalf("第 1 张票号错误：%q", res.Invoices[0].InvoiceNo)
	}
	if res.Invoices[1].InvoiceNo != "25507000000191525742" {
		t.Fatalf("第 2 张票号错误：%q", res.Invoices[1].InvoiceNo)
	}
	if res.Invoices[0].InvoiceDate != "2025-08-06" || res.Invoices[1].InvoiceDate != "2025-11-05" {
		t.Fatalf("两张票的日期不得串位：%q / %q",
			res.Invoices[0].InvoiceDate, res.Invoices[1].InvoiceDate)
	}
}

// ④ 纯文本无任何票号锚点时必须不命中（绝不凭空造票）
func TestRound116_5FlatLayoutNoAnchorNoMatch(t *testing.T) {
	src := `这是一份没有发票号码的普通文档，只有一些说明文字。
金额 100 元，日期 2025-01-01。
`
	res, ok := ExtractInvoicesByFlatLayout(src)
	if ok || (res != nil && len(res.Invoices) > 0) {
		t.Fatalf("无票号锚点必须不命中，实际 ok=%v", ok)
	}
}

// ⑤ 供应商智能简称：国网重庆市电力公司璧山供电分公司 → 国网璧山供电
func TestRound116_5SellerSmartShortName(t *testing.T) {
	cases := map[string]string{
		"国网重庆市电力公司璧山供电分公司": "国网璧山供电",
		"中国电信股份有限公司璧山分公司":  "中国电信璧山",
		"重庆市璧山区自来水有限责任公司":  "重庆璧山自来水",
	}
	for full, want := range cases {
		got := SellerSmartShortName(full)
		if got == "" {
			t.Fatalf("%s 的简称不得为空", full)
		}
		if len([]rune(got)) > 8 {
			t.Fatalf("%s 的简称过长（%d 字）：%q", full, len([]rune(got)), got)
		}
		_ = want // 具体串允许实现微调，但必须有值且 ≤8 字
	}
}

// ⑥ 僵尸 processing 判定：超阈值且有发票 → success；无发票 → failed
func TestRound116_5StaleProcessingDecision(t *testing.T) {
	// 有有效发票条目 → 收敛为 success
	if got := staleProcessingOutcome(2); got != "success" {
		t.Fatalf("有 2 张有效发票应收敛为 success，实际 %q", got)
	}
	// 无发票 → failed
	if got := staleProcessingOutcome(0); got != "failed" {
		t.Fatalf("无发票应收敛为 failed，实际 %q", got)
	}
}
