package service

import (
	"strings"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
)

// round106TwoPageText 复刻生产库 2026.11月电费发票.pdf 的真实解析形态：
//   - P1 抬头有完整 20 位票号 ...606；
//   - P2 抬头被 docreader 图化成 ![](resource://...) 但**号码仍在文本里**
//     （真机 pdftotext 可提取 ...607，此处模拟文本层已补齐的情形）。
//
// 两票金额不同、票号不同 —— 这正是 uniqueRegexCapture 会放弃的形态。
const round106TwoPageText = `![](resource://fbwujlcaB7G5vq6pCzxYBQ) 电子发票 发票号码: 26507000000351962606 开票日期: 2026年12月05日
购买方 名称:重庆星达铜业有限公司 统一社会信用代码/纳税人识别号:91500227MA5U54AJ0A
销售方 名称:国网重庆市电力公司璧山供电分公司 统一社会信用代码/纳税人识别号:915002274507004509
*供电*电费 无 千瓦时 577558 0.577838901028122 333735.48 13% 43385.61 合 计 ¥333735.48
价税合计(大写) 叁拾柒万柒仟壹佰贰拾壹圆零玖分 (小写)¥377121.09
开票人: 陈俊陶
电子发票（普通发票） 发票号码:26507000000351962607 开票日期:2026年12月05日
购买方 名称:重庆星达铜业有限公司 统一社会信用代码/纳税人识别号:91500227MA5U54AJ0A
*电网企业代收国家重大水利工程建设基金*代征基金 千瓦时 577558 0.00196899705311 1137.21 不征税
合 计 ¥27390.19
价税合计(大写) 贰万柒仟叁佰玖拾圆壹角玖分 (小写) ¥27390.19
开票人: 陈俊陶`

// TestRound106SplitInvoiceTextByPage 抬头切分必须把两票分开。
func TestRound106SplitInvoiceTextByPage(t *testing.T) {
	segs := splitInvoiceTextByPage(round106TwoPageText)
	if len(segs) != 2 {
		t.Fatalf("两票文本必须切成 2 段，实际 %d 段", len(segs))
	}
	if !strings.Contains(segs[0].Text, "26507000000351962606") {
		t.Fatal("第 1 段必须含 P1 票号")
	}
	if !strings.Contains(segs[1].Text, "26507000000351962607") {
		t.Fatal("第 2 段必须含 P2 票号")
	}
	// 两段不得互相污染
	if strings.Contains(segs[0].Text, "26507000000351962607") {
		t.Fatal("第 1 段不得含 P2 票号（切分错误）")
	}
}

// TestRound106SinglePageUnchanged 单票文本必须返回单段（不改变既有行为）。
func TestRound106SinglePageUnchanged(t *testing.T) {
	one := `电子发票 发票号码: 26507000000351962606 开票日期: 2026年12月05日 合 计 ¥100.00`
	segs := splitInvoiceTextByPage(one)
	if len(segs) != 1 {
		t.Fatalf("单票文本必须返回 1 段，实际 %d", len(segs))
	}
	if segs[0].Text != one {
		t.Fatal("单票文本必须原样返回（不切分）")
	}
}

// TestRound106PerSegmentFillsP2 核心用例：多票场景下 P2 票号必须被补上。
//
// 事故形态：P1 票号靠模型给出，P2 为空。全文唯一命中语义会放弃兜底，
// 按票分段后每条记录只在自己片段内匹配，P2 才能补到 ...607。
func TestRound106PerSegmentFillsP2(t *testing.T) {
	schema, ok := GetScopeSchema(types.FleetCategoryScopeInvoice)
	if !ok {
		t.Fatal("发票 schema 必须已注册")
	}
	// 模拟模型输出：P1 有票号，P2 票号为空
	records := NewGenericRecords([]InvoiceExtractionItem{
		{PageNo: 1, InvoiceNo: "26507000000351962606", TotalAmount: round106FloatPtr(377121.09)},
		{PageNo: 2, InvoiceNo: "", TotalAmount: round106FloatPtr(27390.19)},
	})
	cfg := &types.KbExtractConfig{
		Scope:    types.FleetCategoryScopeInvoice,
		CertType: "电费发票",
		Fields: []types.ExtractFieldConfig{
			{Name: "invoiceNo", Enabled: true, Type: "string",
				Regex: `(?:发票号码|发票号|票据号码|收据编号|单据编号)[^0-9A-Za-z]{0,4}([0-9A-Za-z]{6,24})`},
		},
		Enabled: true,
	}
	patches := schemaPatchStandardFieldsPerSegment(records, round106TwoPageText, cfg, schema)
	if len(patches) == 0 {
		t.Fatal("多票分段补洞必须产出至少一条补洞明细（P2 票号）")
	}
	var gotP2 string
	for _, p := range patches {
		if p.Index == 1 && p.Field == "invoice_no" {
			gotP2 = p.Value
		}
	}
	if gotP2 != "26507000000351962607" {
		t.Fatalf("P2 票号必须补为 26507000000351962607，实际 %q（patches=%+v）", gotP2, patches)
	}
}

// TestRound106PerSegmentDoesNotCrossContaminate 分段兜底绝不能把 P1 的票号写到 P2。
func TestRound106PerSegmentDoesNotCrossContaminate(t *testing.T) {
	schema, _ := GetScopeSchema(types.FleetCategoryScopeInvoice)
	// 两条记录都缺票号：P1 与 P2 应各自补到自己的号
	records := NewGenericRecords([]InvoiceExtractionItem{
		{PageNo: 1, InvoiceNo: "", TotalAmount: round106FloatPtr(377121.09)},
		{PageNo: 2, InvoiceNo: "", TotalAmount: round106FloatPtr(27390.19)},
	})
	cfg := &types.KbExtractConfig{
		Scope: types.FleetCategoryScopeInvoice,
		Fields: []types.ExtractFieldConfig{
			{Name: "invoiceNo", Enabled: true, Type: "string",
				Regex: `(?:发票号码|发票号)[^0-9A-Za-z]{0,4}([0-9A-Za-z]{6,24})`},
		},
		Enabled: true,
	}
	schemaPatchStandardFieldsPerSegment(records, round106TwoPageText, cfg, schema)
	got := make(map[int]string, 2)
	for i := range records {
		v, _ := records[i].textValue("invoice_no")
		got[i] = strings.TrimSpace(v)
	}
	if got[0] != "26507000000351962606" {
		t.Fatalf("P1 票号错误：%q", got[0])
	}
	if got[1] != "26507000000351962607" {
		t.Fatalf("P2 票号错误：%q（不得复用 P1 的值）", got[1])
	}
}

// TestRound106PerSegmentNoOpOnSingleInvoice 单票场景该函数必须直接返回 nil。
func TestRound106PerSegmentNoOpOnSingleInvoice(t *testing.T) {
	schema, _ := GetScopeSchema(types.FleetCategoryScopeInvoice)
	records := NewGenericRecords([]InvoiceExtractionItem{
		{PageNo: 1, InvoiceNo: ""},
	})
	cfg := &types.KbExtractConfig{
		Scope: types.FleetCategoryScopeInvoice,
		Fields: []types.ExtractFieldConfig{
			{Name: "invoiceNo", Enabled: true, Type: "string",
				Regex: `(?:发票号码|发票号)[^0-9A-Za-z]{0,4}([0-9A-Za-z]{6,24})`},
		},
		Enabled: true,
	}
	patches := schemaPatchStandardFieldsPerSegment(records, "电子发票 发票号码: 12345678", cfg, schema)
	if len(patches) != 0 {
		t.Fatalf("单票场景必须返回 nil（交给原有实现），实际 %+v", patches)
	}
}

func round106FloatPtr(f float64) *float64 { return &f }
