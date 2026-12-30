package service

import (
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/Tencent/WeKnora/internal/types"
)

// 第 117-B12.8 轮：货运/多页同号电子发票金额、税额、价税合计偏差与跨页开票人丢失。
// 夹具取自真机 3 张问题票的 PDF 文本层原文（脱敏：仅保留票面业务字段）。

func round117B128Fixture(t *testing.T, name string) []*types.Chunk {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", "round117b128", name))
	require.NoError(t, err)
	text := strings.ReplaceAll(string(raw), "\r\n", "\n")
	return []*types.Chunk{{
		ChunkIndex:  0,
		ChunkType:   types.ChunkTypeText,
		Content:     text,
		IsEnabled:   true,
		KnowledgeID: "k-b128",
	}}
}

func round117B128Extract(t *testing.T, name string) *InvoiceExtractionResult {
	t.Helper()
	chunks := round117B128Fixture(t, name)
	out := ExtractInvoiceByRules(chunks, name)
	require.True(t, out.Hit, "规则必须命中 %s", name)
	require.NotNil(t, out.Result)
	// 走与落库一致的确定性后处理，验证票面合计不被明细/数学反算覆盖。
	OverlayDeterministicInvoiceFields(out.Result, chunks, name)
	ReconcileInvoicePartiesForPersist(out.Result.Invoices)
	return out.Result
}

func assertMoney(t *testing.T, p *float64, want float64, label string) {
	t.Helper()
	require.NotNil(t, p, "%s 不得为空", label)
	assert.InDelta(t, want, *p, 0.02, "%s 应与源 PDF 票面一致", label)
}

func TestRound117B128_SinglePageFreightFaceTotals(t *testing.T) {
	res := round117B128Extract(t, "freight_single.txt")
	require.Len(t, res.Invoices, 1, "单页货运票必须只产出 1 条记录")
	inv := res.Invoices[0]
	assert.Equal(t, "26127000000320621820", inv.InvoiceNo)
	assertMoney(t, inv.Amount, 2594.87, "金额")
	assertMoney(t, inv.Tax, 233.55, "税额")
	assertMoney(t, inv.TotalAmount, 2828.42, "价税合计")
	assert.Equal(t, "谢一宽", inv.Issuer)
	assert.Equal(t, "谢一宽", inv.Drawer)
	// 票面合计绝对优先：即使明细行被重建，也不得用Σitems覆盖合计行。
	assert.GreaterOrEqual(t, len(inv.Items), 14)
	issues := validateInvoiceExtraction(res, nil)
	for _, it := range issues {
		assert.NotEqual(t, "mismatch", it.Kind, "票面自洽时不应出现金额告警：%s", it.Detail)
	}
}

func TestRound117B128_MultipageSameNumber0407TailWins(t *testing.T) {
	res := round117B128Extract(t, "freight_2page_0407.txt")
	require.Len(t, res.Invoices, 1, "共2页 第1页/第2页 同号票必须合并为 1 条")
	inv := res.Invoices[0]
	assert.Equal(t, "26127000000163856450", inv.InvoiceNo)
	assert.Equal(t, "2026-04-07", inv.InvoiceDate)
	assertMoney(t, inv.Amount, 4733.47, "金额")
	assertMoney(t, inv.Tax, 426.00, "税额")
	assertMoney(t, inv.TotalAmount, 5159.47, "价税合计")
	assert.Equal(t, "谢一宽", inv.Issuer)
	assert.Equal(t, "谢一宽", inv.Drawer)
	assert.GreaterOrEqual(t, len(inv.Items), 22, "两页明细应按页序完整拼接")
}

func TestRound117B128_MultipageSameNumber0403NoHeadTotalRow(t *testing.T) {
	res := round117B128Extract(t, "freight_2page_0403.txt")
	require.Len(t, res.Invoices, 1, "共2页 第1页/第2页 同号票必须合并为 1 条")
	inv := res.Invoices[0]
	assert.Equal(t, "26127000000160393847", inv.InvoiceNo)
	assert.Equal(t, "2026-04-03", inv.InvoiceDate)
	assertMoney(t, inv.Amount, 7859.07, "金额")
	assertMoney(t, inv.Tax, 707.30, "税额")
	assertMoney(t, inv.TotalAmount, 8566.37, "价税合计")
	assert.Equal(t, "谢一宽", inv.Issuer)
	assert.Equal(t, "谢一宽", inv.Drawer)
	assert.GreaterOrEqual(t, len(inv.Items), 43, "两页明细应按页序完整拼接")
	assert.LessOrEqual(t, math.Abs(*inv.Amount+*inv.Tax-*inv.TotalAmount), 0.02)
}

// 防误合并：同一 PDF 里 2 张不同号电费票仍须拆为 2 条独立记录。
func TestRound117B128_DifferentNumbersNeverMerged(t *testing.T) {
	const doc = `电子发票（普通发票）
发票号码：26507000000351962606
开票日期：2026年11月05日
共2页 第1页
<table>
<tr><td colspan="2">*电力*电费</td><td>1</td><td>100.00</td><td>100.00</td><td>13%</td><td>13.00</td></tr>
<tr><td colspan="8">合计 ¥100.00 ¥13.00</td></tr>
<tr><td colspan="2">价税合计(大写)</td><td colspan="4">壹佰壹拾叁圆整 (小写)¥113.00</td></tr>
</table>
开票人：甲

电子发票（普通发票）
发票号码：26507000000351962607
开票日期：2026年11月05日
共2页 第2页
<table>
<tr><td colspan="2">*电力*电费</td><td>1</td><td>200.00</td><td>200.00</td><td>13%</td><td>26.00</td></tr>
<tr><td colspan="8">合计 ¥200.00 ¥26.00</td></tr>
<tr><td colspan="2">价税合计(大写)</td><td colspan="4">贰佰贰拾陆圆整 (小写)¥226.00</td></tr>
</table>
开票人：乙
`
	chunks := []*types.Chunk{{ChunkIndex: 0, ChunkType: types.ChunkTypeText, Content: doc, IsEnabled: true, KnowledgeID: "k-two"}}
	out := ExtractInvoiceByRules(chunks, "two_bills.pdf")
	require.True(t, out.Hit)
	require.Len(t, out.Result.Invoices, 2, "不同发票号绝不能误合并")
	assert.Equal(t, "26507000000351962606", out.Result.Invoices[0].InvoiceNo)
	assert.Equal(t, "26507000000351962607", out.Result.Invoices[1].InvoiceNo)
	assertMoney(t, out.Result.Invoices[0].TotalAmount, 113.00, "第1张价税合计")
	assertMoney(t, out.Result.Invoices[1].TotalAmount, 226.00, "第2张价税合计")
	assert.Equal(t, "甲", out.Result.Invoices[0].Issuer)
	assert.Equal(t, "乙", out.Result.Invoices[1].Issuer)
}
