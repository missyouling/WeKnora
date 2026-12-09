package handler

import (
	"strings"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
)

// invoiceStandardSubs 复刻生产库里发票分类的 subs 字段集
// （办公费 / 快递费 / 其它发票 / 收据类 四类的字段完全一致）。
func round106StandardSubs() []types.FleetCategorySub {
	names := []string{
		"invoiceNo", "invoiceCode", "invoiceDate", "totalAmount", "amount",
		"tax", "taxRate", "buyerName", "buyerTaxNo", "sellerName",
		"sellerTaxNo", "issuer", "remark", "items", "tags", "extractStatus",
	}
	out := make([]types.FleetCategorySub, 0, len(names))
	for _, n := range names {
		out = append(out, types.FleetCategorySub{Name: n, Enabled: true, DataType: "text"})
	}
	return out
}

// TestRound106RuleTemplateOfficeExpress 办公费 / 快递费必须命中模板并产出正则。
//
// 事故形态（生产库实证）：这两类 any_regex = 0，而字段集与「收据类」
// （any_regex = 8）完全相同 —— 差异只在分类名不在任何 Keywords 里，
// matchInvoiceRuleTemplate 恒返回 nil，于是 defaultInvoiceRuleFields
// 里 `if tpl != nil` 恒不成立，正则永远为空。
func TestRound106RuleTemplateOfficeExpress(t *testing.T) {
	subs := round106StandardSubs()
	for _, name := range []string{"办公费", "快递费", "其它发票", "其他发票", "收据类"} {
		tpl := matchInvoiceRuleTemplate(name, subs)
		if tpl == nil {
			t.Fatalf("分类「%s」必须命中规则模板（当前 nil → 正则全空）", name)
		}
		fields := defaultInvoiceRuleFields(name, subs)
		if len(fields) == 0 {
			t.Fatalf("分类「%s」必须产出规则底稿", name)
		}
		regexN := 0
		for _, f := range fields {
			if strings.TrimSpace(f.Regex) != "" {
				regexN++
			}
		}
		if regexN == 0 {
			t.Fatalf("分类「%s」必须至少有一条正则（当前 0 条 → 前端显示「未配置」）", name)
		}
		// 发票号码必须有正则（最核心的字段）
		var noRegex string
		for _, f := range fields {
			if canonicalSubFieldKey(f.Name) == canonicalSubFieldKey("invoiceNo") {
				noRegex = f.Regex
			}
		}
		if strings.TrimSpace(noRegex) == "" {
			t.Fatalf("分类「%s」的 invoiceNo 必须有正则", name)
		}
	}
}

// TestRound106RuleTemplateDoesNotOverreach 类型校验不能被放宽成「见名就套」。
//
// 反向守卫：分类名叫「办公费」但 subs 里连 invoiceNo 都没有（用户删光了字段），
// 说明它只是名字像，不该套任何模板。
func TestRound106RuleTemplateDoesNotOverreach(t *testing.T) {
	subs := []types.FleetCategorySub{
		{Name: "随便一个字段", Enabled: true, DataType: "text"},
	}
	if tpl := matchInvoiceRuleTemplate("办公费", subs); tpl != nil {
		t.Fatalf("subs 无核心字段时必须判定不匹配，实际命中 %q", tpl.Key)
	}
	if tpl := matchInvoiceRuleTemplate("其它发票", subs); tpl != nil {
		t.Fatalf("subs 无核心字段时必须判定不匹配，实际命中 %q", tpl.Key)
	}
}

// TestRound106RuleTemplateTollStillStrict 通行费仍需三核心字段（回归守卫）。
func TestRound106RuleTemplateTollStillStrict(t *testing.T) {
	subs := round106StandardSubs()
	// 只有 invoiceNo + totalAmount，缺 plate_no → 不能套通行费
	if tpl := matchInvoiceRuleTemplate("通行费发票", subs); tpl != nil && tpl.Key == "toll" {
		t.Fatal("缺车牌号时不得套通行费模板")
	}
	// 补齐车牌号后才应命中 toll
	full := append(subs, types.FleetCategorySub{Name: "plate_no", Enabled: true, DataType: "text"})
	tpl := matchInvoiceRuleTemplate("通行费发票", full)
	if tpl == nil || tpl.Key != "toll" {
		t.Fatalf("三核心字段齐全时必须命中 toll，实际 %v", tpl)
	}
}

// TestRound106InvoiceNoRegexMatchesDigitalInvoice 票号正则必须能命中 20 位数电票号。
func TestRound106InvoiceNoRegexMatchesDigitalInvoice(t *testing.T) {
	re := invoiceFieldRegexBySemantic["invoice_no"]
	if strings.TrimSpace(re) == "" {
		t.Fatal("invoice_no 必须有正则")
	}
	// 只验证正则字符串形状可用（编译在业务层做）
	if !strings.Contains(re, "发票号码") {
		t.Fatalf("invoice_no 正则必须锚定「发票号码」标签，实际 %q", re)
	}
	if !strings.Contains(re, "{6,24}") {
		t.Fatalf("invoice_no 正则必须容纳 20 位数电票号，实际 %q", re)
	}
}
