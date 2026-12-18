package service

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/Tencent/WeKnora/internal/common"
	"github.com/Tencent/WeKnora/internal/infrastructure/docparser"
	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/models/chat"
	"github.com/Tencent/WeKnora/internal/types"
)

// invoiceExtractMaxContentRunes bounds the document text sent to the
// extraction model so the prompt stays inside a normal context window
// even for long PDFs.
const invoiceExtractMaxContentRunes = 24000

// invoiceExtractCallTimeout 单次模型调用的硬超时。
// 2026-10-17 实测：供应商偶发挂起连接（无响应、无错误返回），调用方无限等待，
// 提取任务永久停在 processing（CPU 0%、日志静默无任何 attempt 记录），
// UI 表现为"进度 100% 但永不返回"。有了超时，挂起转为错误 → 走重试/失败路径
// → 状态最终落 failed，UI 不再悬死。
const invoiceExtractCallTimeout = 5 * time.Minute

// withExtractCallTimeout 给单次模型调用包上硬超时。
func withExtractCallTimeout(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(ctx, invoiceExtractCallTimeout)
}

// InvoiceExtractionItem mirrors one invoice found in a document.
// Numeric fields use pointers so an unrecognized value stays null on the
// wire instead of being coerced to 0.
type InvoiceExtractionItem struct {
	InvoiceNo   string   `json:"invoice_no"`
	InvoiceCode string   `json:"invoice_code"`
	InvoiceDate string   `json:"invoice_date"`
	InvoiceType string   `json:"invoice_type"`
	TotalAmount *float64 `json:"total_amount"`
	Amount      *float64 `json:"amount"`
	Tax         *float64 `json:"tax"`
	TaxRate     *float64 `json:"tax_rate"`
	SellerName  string   `json:"seller_name"`
	SellerTaxNo string   `json:"seller_tax_no"`
	SellerAddr  string   `json:"seller_address"`
	SellerPhone string   `json:"seller_phone"`
	SellerBank  string   `json:"seller_bank"`
	SellerAcct  string   `json:"seller_account"`
	BuyerName   string   `json:"buyer_name"`
	BuyerTaxNo  string   `json:"buyer_tax_no"`
	BuyerAddr   string   `json:"buyer_address"`
	BuyerPhone  string   `json:"buyer_phone"`
	BuyerBank   string   `json:"buyer_bank"`
	BuyerAcct   string   `json:"buyer_account"`
	Issuer      string   `json:"issuer"`
	// Drawer 开票人的历史别名（与 issuer 同源同值）。
	//
	// 为什么要有两个键：早期提取链路里 drawer / issuer 两种写法都出现过，
	// 前端列表与详情抽屉各读一个 → 同一张票在两处显示不一致（第 25 轮问题 2）。
	// 现在由 fillInvoiceIssuer 同时写入两个键，读取侧任取其一都能拿到值。
	Drawer   string `json:"drawer,omitempty"`
	Remark   string `json:"remark"`
	Category string `json:"category"`
	// Tags 票内标签（历史提取结果里可能带）：参与列表关键词搜索与展示，
	// 与知识库文件级标签（knowledge_tags）合并后统一进 InvoiceRecord.Tags。
	Tags      []string                `json:"tags,omitempty"`
	Items     []InvoiceExtractionLine `json:"items"`
	VoidFlag  bool                    `json:"void_flag"`
	Duplicate bool                    `json:"duplicate"`
	// Fields 自定义动态字段扩展桶：用户自定义分类里没有标准存储位的字段
	// （如通行费发票的「车牌号」），提取时从模型返回 JSON 的未知 key 收集而来，
	// 随记录持久化并经列表/详情透传给前端动态列渲染。
	Fields map[string]any `json:"fields,omitempty"`
	// Page is the 1-based page/ordinal of the invoice inside its source file.
	// It is assigned by the backend (in extraction-result order) so the
	// floating toolbar can target a single page for re-extraction; legacy
	// records without it keep 0.
	// **它同时是删除接口的定位键**（delete-invoice-page?page=N），因此必须保持
	// 「1..N 连续序号」语义，不能改成物理页码。
	Page int `json:"page"`
	// PageNo is the **physical** 1-based page in the source PDF/file, resolved
	// from `Chunk.SourceLocators`. It equals Page when the parser reported no
	// positions (pure-text engines), so the frontend can always prefer PageNo
	// for preview jumps without losing the ordinal semantics of Page.
	PageNo int `json:"page_no,omitempty"`
	// AccountingPeriod 所属期（YYYY-MM，第 117-B12 轮内置字段）。
	//
	// 默认规则：水/电/气费 = 开票日期前一月；其余分类 = 开票当月；
	// 开票日期为空/非法时留空。用户手改后 AccountingPeriodLocked 置 true，
	// 重新提取必须原样保留。
	AccountingPeriod string `json:"accounting_period,omitempty"`
	// AccountingPeriodLocked 用户是否手动锁定所属期（true = 重提不得覆盖）。
	AccountingPeriodLocked bool `json:"accounting_period_locked,omitempty"`
}

// InvoiceExtractionLine is one goods/service line inside an invoice.
// 标准字段覆盖通用明细（name/qty/price/tax_rate）；分类特有的明细子列
// （如通行费 plate_no/vehicle_type/travel_from/travel_to，电费 spec/unit/
// amount/tax_amount）通过自定义 JSON 编解码收集进 Extra，随 items 行整体
// 持久化并透传前端动态列渲染。
type InvoiceExtractionLine struct {
	Name    string   `json:"name"`
	Spec    string   `json:"spec,omitempty"` // 规格型号（分类 items 子列键）
	Unit    string   `json:"unit,omitempty"`
	Qty     *float64 `json:"qty,omitempty"`
	Price   *float64 `json:"price,omitempty"`
	Amount  *float64 `json:"amount,omitempty"`
	TaxRate *float64 `json:"tax_rate,omitempty"`
	TaxAmt  *float64 `json:"tax_amount,omitempty"`
	// Extra 分类明细子列（业务语义 key，如 plate_no/vehicle_type/travel_from/
	// travel_to/spec 等）；JSON 序列化时与标准键合并输出，反序列化时收集未知键。
	Extra map[string]any `json:"-"`
}

// UnmarshalJSON 收集 items 行中不在标准键集合内的键（分类动态子列）到 Extra。
func (l *InvoiceExtractionLine) UnmarshalJSON(b []byte) error {
	type lineAlias InvoiceExtractionLine
	var base lineAlias
	if err := json.Unmarshal(b, &base); err != nil {
		return err
	}
	*l = InvoiceExtractionLine(base)
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(b, &raw); err != nil {
		return nil
	}
	std := map[string]bool{
		"name": true, "spec": true, "unit": true, "qty": true, "price": true,
		"amount": true, "tax_rate": true, "tax_amount": true,
	}
	for k, v := range raw {
		if std[k] {
			continue
		}
		if l.Extra == nil {
			l.Extra = map[string]any{}
		}
		var val any
		if err := json.Unmarshal(v, &val); err == nil {
			l.Extra[k] = val
		}
	}
	return nil
}

// MarshalJSON 将标准键与 Extra 动态子列合并输出，保证分类明细子字段随行落库。
func (l InvoiceExtractionLine) MarshalJSON() ([]byte, error) {
	m := map[string]any{
		"name": l.Name,
	}
	if l.Spec != "" {
		m["spec"] = l.Spec
	}
	if l.Unit != "" {
		m["unit"] = l.Unit
	}
	if l.Qty != nil {
		m["qty"] = l.Qty
	}
	if l.Price != nil {
		m["price"] = l.Price
	}
	if l.Amount != nil {
		m["amount"] = l.Amount
	}
	if l.TaxRate != nil {
		m["tax_rate"] = l.TaxRate
	}
	if l.TaxAmt != nil {
		m["tax_amount"] = l.TaxAmt
	}
	for k, v := range l.Extra {
		if _, dup := m[k]; !dup {
			m[k] = v
		}
	}
	return json.Marshal(m)
}

// InvoiceExtractionResult is the strict-JSON shape the model must return.
type InvoiceExtractionResult struct {
	Kind          string                  `json:"kind"` // "invoice" | "not_invoice"
	Invoices      []InvoiceExtractionItem `json:"invoices"`
	ExtractError  string                  `json:"extract_error"`
	FleetCertType string                  `json:"fleet_cert_type,omitempty"` // 上传/重提取时的归档分类打标，供后续重提取选规则兜底
	// ExtractIssues 字段级校验问题（error/warn）。此前只在服务内部记日志，前端完全
	// 看不到质量问题（"提取成功但号码为空"就是这种）。随结果透出后，前端详情页与
	// 提取测试对话框可直接展示。
	ExtractIssues []ExtractFieldIssue `json:"extract_issues,omitempty"`
	// PatchedByRegex 本次由后置正则补齐的字段名（去重），前端据此标注"值来源=正则"。
	PatchedByRegex []string `json:"patched_by_regex,omitempty"`
	// RegexPatches 补洞明细（字段/取值/来源），用于定位"这个值到底哪来的"。
	RegexPatches []RegexFieldPatch `json:"regex_patches,omitempty"`
}

// invoiceExtractionSystemPrompt instructs the model to return strict JSON
// with every invoice found in the document. The output schema is written
// inline so the model reproduces the keys verbatim; a separate schema pass
// would risk drifting from what the service expects.
const invoiceExtractionSystemPrompt = `你是一个专业的发票信息提取助手。你的任务是从文档文本中识别并提取所有发票的关键字段信息。

规则：
1. 只提取文本中真实存在的信息，不要编造任何字段。
2. 一份文档可能包含多张发票，请将全部发票提取到 invoices 数组中。
3. 同一张发票在文档中重复出现（复印件、多次贴票）时只提取一次，不要重复。
4. 如果文档内容与发票无关（如合同、协议、制度、清单等），kind 设为 "not_invoice"，invoices 返回空数组。
5. 金额字段 total_amount、amount、tax 使用数字类型，单位为元；无法识别时返回 null。
6. tax_rate（发票级）使用小数（如 3% 记为 0.03）；无法识别时返回 null。若发票包含多行明细且税率不同，发票级 tax_rate 取金额最大明细行（按票面「金额」列判定）的税率，其余税率在 items 各行分别保留。
7. invoice_date 使用 YYYY-MM-DD 格式；无法识别时返回空字符串。
8. 发票作废或冲红时，void_flag 设为 true。
9. items 为货物或应税劳务明细，无法识别时返回空数组。每行明细必须与票面明细表格的行一一对应、逐列对齐「项目名称、规格型号、单位、数量、单价、金额、税率、税额」八列：name 取项目名称，spec 只取票面「规格型号」列、该列为空时必须输出空字符串、严禁用单位列（unit）或其它列值填充，unit 取「单位」列，qty 取数量，price 取单价，amount 取票面「金额」列（不含税额），tax_amount 取「税额」列，tax_rate 取该行税率（小数，如 3% 记为 0.03）。严禁把税额填到金额、把行错位或把票面合计行当作明细行；可用勾稽关系自检：单价×数量≈金额、金额×税率≈税额，不一致时以票面各列原值为准。多行明细税率不同时，各行分别保留各自税率，不要合并、不要取平均。
10. 只返回严格的 JSON，不要包含任何其他文字、解释或 markdown 代码块标记。
11. 销售方/购买方字段：seller_name/buyer_name 为名称，seller_tax_no/buyer_tax_no 为统一社会信用代码，seller_address/buyer_address 为注册地址，seller_phone/buyer_phone 为电话，seller_bank/buyer_bank 为开户行，seller_account/buyer_account 为银行账号；无法识别时返回空字符串。
12. issuer 为开票人，remark 为备注/备注栏内容；无法识别时返回空字符串。
13. invoice_type 只从以下枚举中选择：专用发票、普通发票、医疗收据、财政收据、其它票据；含「通行费」或「电子发票」的票据一律归为「普通发票」（通行费电子发票均为增值税普通发票）；无法识别时返回空字符串。
14. category 为发票大分类，只从以下枚举中选择：通行费、办公费、差旅费、餐饮费、通讯费、加油费、住宿费、材料费、设备购置费、服务费、广告费、培训费、会议费、租赁费、其它。根据发票的商品或劳务名称、销方类型判断最匹配的一个大类；无法判定时用「其它」。
15. 如果发票包含车牌号、通行日期等运输信息（如 ETC 通行费发票），将车牌号、通行日期起止以「车牌号：XX；通行日期起：XX；通行日期止：XX」格式写入 remark 字段（与已有备注内容用分号拼接）；无则保持原样。
16. 原文中若出现形如 [Page 3] 的页码锚点，请为该锚点之后出现的发票输出 page_no（整数，取该锚点的数字）；没有任何锚点时省略 page_no 字段，不要猜测。
17. 发票级 total_amount/amount/tax 为价税合计/金额/税额（税额为全部明细税额之和）；无法识别时返回 null。

输出格式：
{"kind":"invoice","invoices":[{"invoice_no":"","invoice_code":"","invoice_date":"","invoice_type":"","page_no":0,"total_amount":0,"amount":0,"tax":0,"tax_rate":0,"seller_name":"","seller_tax_no":"","seller_address":"","seller_phone":"","seller_bank":"","seller_account":"","buyer_name":"","buyer_tax_no":"","buyer_address":"","buyer_phone":"","buyer_bank":"","buyer_account":"","issuer":"","remark":"","category":"","void_flag":false,"duplicate":false,"items":[{"name":"","qty":1,"price":0,"amount":0,"tax_rate":0,"tax_amount":0}]}]}`

// BuildInvoiceExtractionContent assembles the document text sent to the
// model, mirroring the auto-tag content builder: document name + summary
// first, then text/OCR chunks in reading order, bounded to a rune cap.
func BuildInvoiceExtractionContent(name, summary string, chunks []*types.Chunk) string {
	parts := make([]string, 0, len(chunks)+2)
	if name = strings.TrimSpace(name); name != "" {
		parts = append(parts, "Document name: "+name)
	}
	if summary = strings.TrimSpace(summary); summary != "" {
		parts = append(parts, "Existing summary: "+summary)
	}
	// 统一取数层：过滤 chunk 类型、去重相邻重复文本、二次归一 HTML 表格。
	if src := BuildExtractSourceText(chunks); strings.TrimSpace(src.Content) != "" {
		parts = append(parts, strings.TrimSpace(src.Content))
	}
	return sampleLongContent(strings.Join(parts, "\n\n"), invoiceExtractMaxContentRunes)
}

// ExtractInvoicesFromContent calls the configured chat model and parses its
// strict-JSON reply into an InvoiceExtractionResult. Callers decide how to
// persist the result.
func ExtractInvoicesFromContent(ctx context.Context, model chat.Chat, content string) (*InvoiceExtractionResult, error) {
	if strings.TrimSpace(content) == "" {
		return &InvoiceExtractionResult{Kind: "not_invoice", ExtractError: "no text content to extract"}, nil
	}
	userPrompt := "<document>\n" + content + "\n</document>"
	thinking := false
	callCtx, cancelCall := withExtractCallTimeout(types.WithLLMCallMetadata(ctx, "invoice_extract", ""))
	defer cancelCall()
	result, err := model.Chat(callCtx, []chat.Message{
		{Role: "system", Content: invoiceExtractionSystemPrompt},
		{Role: "user", Content: userPrompt},
	}, &chat.ChatOptions{Temperature: 0.1, MaxTokens: 0, Thinking: &thinking})
	if err != nil {
		return nil, fmt.Errorf("extract invoice fields: %w", err)
	}
	var parsed InvoiceExtractionResult
	if err := common.ParseLLMJsonResponse(result.Content, &parsed); err != nil {
		return nil, fmt.Errorf("parse invoice extraction response: %w", err)
	}
	return &parsed, nil
}

// buildInvoiceRuleSystemPrompt 在默认发票提示词基础上注入沙盒整体规则
// （invoice scope 提取规则：高级模板 + 字段口径）。输出结构契约（kind/invoices）
// 由默认提示词兜底，规则仅用于增强字段识别准确性。
// ============ 规则字段名归一化 ============
//
// 用户可在字段配置中用任意中文名定义字段（如「收据编号」「入账日期」），
// 模型按这些中文名输出 JSON key；而 InvoiceExtractionItem 的 json tag 是
// 固定英文（invoice_no/invoice_date/...），直接 Unmarshal 会把中文 key 全部
// 丢弃，导致"提取结果字段为空"。normalizeRuleFieldKeys 在解析前把模型输出
// 中命中的中文 key 映射回标准英文字段（含 items 明细与收款方式/审核等
// 无标准位的字段并入 remark），确保自定义分类（收据等）也能正常落盘。

// invoiceFieldAliases 中文别名 → 标准英文字段。匹配取"最长的包含命中的别名"，
// 例如字段名「价税合计金额」同时包含「金额」与「价税合计」，取后者 → total_amount。
var invoiceFieldAliases = []struct{ alias, target string }{
	{"收据编号", "invoice_no"},
	{"发票号码", "invoice_no"},
	{"发票号", "invoice_no"},
	{"单据编号", "invoice_no"},
	{"单据号码", "invoice_no"},
	{"流水号", "invoice_no"},
	{"票据编号", "invoice_no"},
	{"票号", "invoice_no"},
	{"号码", "invoice_no"},
	{"编号", "invoice_no"},
	{"发票代码", "invoice_code"},
	{"票据代码", "invoice_code"},
	{"代码", "invoice_code"},
	{"入账日期", "invoice_date"},
	{"开票日期", "invoice_date"},
	{"开票时间", "invoice_date"},
	{"单据日期", "invoice_date"},
	{"日期", "invoice_date"},
	{"发票类型", "invoice_type"},
	{"票据类型", "invoice_type"},
	{"类型", "invoice_type"},
	{"价税合计金额", "total_amount"},
	{"价税合计", "total_amount"},
	{"价税总额", "total_amount"},
	{"总金额", "total_amount"},
	{"总额", "total_amount"},
	{"总价", "total_amount"},
	{"总计", "total_amount"},
	{"合计金额", "total_amount"},
	{"合计", "total_amount"},
	{"不含税金额", "amount"},
	{"金额", "amount"},
	{"小计", "amount"},
	{"合计税额", "tax"},
	{"税额", "tax"},
	{"税金", "tax"},
	{"税率", "tax_rate"},
	{"交款单位", "buyer_name"},
	{"购买方名称", "buyer_name"},
	{"购方名称", "buyer_name"},
	{"买方名称", "buyer_name"},
	{"付款单位", "buyer_name"},
	{"付款方", "buyer_name"},
	{"客户名称", "buyer_name"},
	{"单位名称", "buyer_name"},
	{"购买方税号", "buyer_tax_no"},
	{"购方税号", "buyer_tax_no"},
	{"买方税号", "buyer_tax_no"},
	{"纳税人识别号", "buyer_tax_no"},
	{"销售方名称", "seller_name"},
	{"销方名称", "seller_name"},
	{"收款单位", "seller_name"},
	{"收款方", "seller_name"},
	{"卖方名称", "seller_name"},
	{"开票方名称", "seller_name"},
	{"销售方税号", "seller_tax_no"},
	{"销方税号", "seller_tax_no"},
	{"收款方税号", "seller_tax_no"},
	{"开票人", "issuer"},
	{"收款人", "issuer"},
	{"经办", "issuer"},
	{"收款方式", "remark"},
	{"收款事由", "remark"},
	{"用途", "remark"},
	{"事由", "remark"},
	{"摘要", "remark"},
	{"备注", "remark"},
	{"审核", "remark"},
	{"出纳", "remark"},
	{"财务主管", "remark"},
	// 提取状态：分类配置里的字段名是 extractStatus，模型常漂移成 parseStatus
	// （实测 435 条真实数据中 20 条如此、extractStatus 反而 0 条），
	// 导致前端按配置键 extractStatus 取值时该列渲染为空。
	{"parseStatus", "extractStatus"},
	{"parse_status", "extractStatus"},
	{"解析状态", "extractStatus"},
	{"提取状态", "extractStatus"},
}

// invoiceLineFieldAliases 明细行字段的中文别名。
var invoiceLineFieldAliases = []struct{ alias, target string }{
	{"货物名称", "name"},
	{"服务名称", "name"},
	{"项目名称", "name"},
	{"名称", "name"},
	{"项目", "name"},
	{"数量", "qty"},
	{"单价", "price"},
	{"价格", "price"},
	{"金额", "price"},
	{"税率", "tax_rate"},
}

// mapAliasKey 在别名表里找"包含命中且别名最长"的目标字段；找不到返回空串。
func mapAliasKey(key string, aliases []struct{ alias, target string }) string {
	key = strings.TrimSpace(key)
	if key == "" {
		return ""
	}
	best, bestLen := "", 0
	for _, a := range aliases {
		if strings.Contains(key, a.alias) && len([]rune(a.alias)) > bestLen {
			best, bestLen = a.target, len([]rune(a.alias))
		}
	}
	return best
}

// invoiceStdFieldKeys 是 InvoiceExtractionItem 的全部标准 JSON 契约键。
// normalizeRuleFieldKeys 用它判定模型返回的未知 key（如自定义分类字段「车牌号」），
// 未知 key 收集进 fields 扩展桶，保证动态字段不丢、不误并入 remark。
var invoiceStdFieldKeys = map[string]bool{
	"invoice_no": true, "invoice_code": true, "invoice_date": true, "invoice_type": true,
	"total_amount": true, "amount": true, "tax": true, "tax_rate": true,
	"seller_name": true, "seller_tax_no": true, "seller_address": true, "seller_phone": true,
	"seller_bank": true, "seller_account": true,
	"buyer_name": true, "buyer_tax_no": true, "buyer_address": true, "buyer_phone": true,
	"buyer_bank": true, "buyer_account": true,
	"issuer": true, "remark": true, "category": true, "items": true,
	"void_flag": true, "duplicate": true, "page": true, "kind": true, "fields": true,
}

// normalizeRuleFieldKeys 把模型输出的 JSON 里命中规则字段名的中文 key 替换为
// 标准英文字段。只处理顶层 kind/invoices 与 invoices 元素、items 明细元素；
// 无法解析或无需替换时原样返回。
// cleanInvoiceNullStrings 把模型输出中字符串形式的 "null" 统一置空（递归到
// 对象与数组元素）。模型把"未找到"写成 "null" 是常见坏习惯，若不清洗会以
// 字符串形式落库并在前端展示为 null。解析失败时原样返回，交给上层处理。
func cleanInvoiceNullStrings(raw string) string {
	var root interface{}
	if err := json.Unmarshal([]byte(raw), &root); err != nil {
		return raw
	}
	var walk func(v interface{})
	walk = func(v interface{}) {
		switch n := v.(type) {
		case map[string]interface{}:
			for k, val := range n {
				if s, ok := val.(string); ok && strings.EqualFold(strings.TrimSpace(s), "null") {
					n[k] = ""
					continue
				}
				walk(val)
			}
		case []interface{}:
			for _, it := range n {
				walk(it)
			}
		}
	}
	walk(root)
	out, err := json.Marshal(root)
	if err != nil {
		return raw
	}
	return string(out)
}

func normalizeRuleFieldKeys(raw string, cfg *types.KbExtractConfig) string {
	if strings.TrimSpace(raw) == "" {
		return raw
	}
	// 字符串 "null" 清洗是通用健壮性处理（模型常把"未找到"写成 "null"），
	// 与业务字段配置无关，必须无条件执行：否则未配置提取字段的知识库会把
	// "null" 当作真实值落盘，前端列表直接显示 null。
	raw = cleanInvoiceNullStrings(raw)
	if cfg == nil || len(cfg.Fields) == 0 {
		return raw
	}
	var root map[string]interface{}
	if err := json.Unmarshal([]byte(raw), &root); err != nil {
		return raw
	}

	normalizeMap := func(m map[string]interface{}) {
		type kv struct{ k, target string }
		// 全量清洗：模型常把"未找到"写成字符串 "null"，统一置空（不落盘）。
		for k, v := range m {
			if s, ok := v.(string); ok && strings.EqualFold(strings.TrimSpace(s), "null") {
				m[k] = ""
			}
		}
		var moves []kv
		for k := range m {
			if t := mapAliasKey(k, invoiceFieldAliases); t != "" {
				moves = append(moves, kv{k, t})
			}
		}
		for _, mv := range moves {
			v := m[mv.k]
			// 无标准位的字段（收款方式/审核/出纳等）并入 remark，保留数据；
			// 值为空（模型未识别/清洗后为空）时跳过，避免出现"审核：；"。
			if mv.target == "remark" {
				if v == nil {
					delete(m, mv.k)
					continue
				}
				if s, ok := v.(string); ok && strings.TrimSpace(s) == "" {
					delete(m, mv.k)
					continue
				}
				line := fmt.Sprintf("%s：%v", mv.k, v)
				if cur, ok := m["remark"].(string); ok && strings.TrimSpace(cur) != "" {
					if !strings.Contains(cur, line) {
						m["remark"] = strings.TrimSpace(cur) + "；" + line
					}
				} else if s, ok := v.(string); ok && strings.TrimSpace(s) != "" {
					m["remark"] = line
				} else {
					m["remark"] = line
				}
			} else {
				m[mv.target] = v
			}
			delete(m, mv.k)
		}
		// 自定义动态字段收集（如通行费发票「车牌号」）：别名映射后仍不在标准契约键
		// 集合内的 key（含值为空串、非标量）归入 fields 扩展桶，随记录持久化。
		// 与 remark 并入策略不同：动态字段有独立列/编辑位，不能混进备注原文。
		for k, v := range m {
			if k == "fields" || k == "kind" || invoiceStdFieldKeys[k] {
				continue
			}
			fm, ok := m["fields"].(map[string]interface{})
			if !ok || fm == nil {
				fm = map[string]interface{}{}
				m["fields"] = fm
			}
			fm[k] = v
			delete(m, k)
		}
		// items 明细元素的中文 key 归一化。
		if items, ok := m["items"].([]interface{}); ok {
			for _, it := range items {
				im, ok := it.(map[string]interface{})
				if !ok {
					continue
				}
				var lineMoves []kv
				for k := range im {
					if t := mapAliasKey(k, invoiceLineFieldAliases); t != "" {
						lineMoves = append(lineMoves, kv{k, t})
					}
				}
				for _, mv := range lineMoves {
					im[mv.target] = im[mv.k]
					delete(im, mv.k)
				}
			}
		}
	}

	if invoices, ok := root["invoices"].([]interface{}); ok {
		for _, inv := range invoices {
			im, ok := inv.(map[string]interface{})
			if !ok {
				continue
			}
			normalizeMap(im)
		}
	}
	out, err := json.Marshal(root)
	if err != nil {
		return raw
	}
	return string(out)
}

// parseInvoiceRuleReply 在解析前先做规则字段名归一化，再反序列化为结果结构。
func parseInvoiceRuleReply(raw string, cfg *types.KbExtractConfig) (*InvoiceExtractionResult, error) {
	normalized := normalizeRuleFieldKeys(raw, cfg)
	var parsed InvoiceExtractionResult
	if err := common.ParseLLMJsonResponse(normalized, &parsed); err != nil {
		return nil, fmt.Errorf("parse invoice extraction response: %w", err)
	}
	return &parsed, nil
}

func buildInvoiceRuleSystemPrompt(cfg *types.KbExtractConfig) string {
	if cfg == nil {
		return invoiceExtractionSystemPrompt
	}
	hasTemplate := strings.TrimSpace(cfg.PromptTemplate) != ""
	hasFields := len(cfg.Fields) > 0
	if !hasTemplate && !hasFields {
		return invoiceExtractionSystemPrompt
	}
	var sb strings.Builder
	if hasTemplate {
		// 存量模板可能没有 {{fields_schema}} 插槽：先幂等补齐，
		// 否则用户配的字段规则在提示词里完全缺席（界面上只挂一条告警，提取静默降级）。
		r := strings.NewReplacer("{{fields_schema}}", BuildFieldsSchema(cfg.Fields))
		sb.WriteString(strings.TrimSpace(r.Replace(EnsureFieldsSchemaSlot(cfg.PromptTemplate))))
		sb.WriteString("\n\n")
	}
	if hasFields {
		sb.WriteString("提取要点（用户配置的字段口径，请按这些要点识别发票内容；输出结构仍严格按下方规则执行）:\n")
		for _, f := range cfg.Fields {
			n := strings.TrimSpace(f.Name)
			if n == "" || !f.Enabled {
				continue
			}
			parts := make([]string, 0, 2)
			if d := strings.TrimSpace(f.Desc); d != "" {
				parts = append(parts, "描述："+d)
			}
			if r := strings.TrimSpace(f.Rule); r != "" {
				parts = append(parts, "规则："+r)
			}
			line := "· " + n
			if len(parts) > 0 {
				line += "（" + strings.Join(parts, "；") + "）"
			}
			sb.WriteString(line + "\n")
		}
		sb.WriteString("\n")
		// 动态字段分离指令：关键业务信息（车牌号/通行日期等）常藏在备注中，
		// 必须按字段口径分离到对应的独立输出字段，而不是只汇总在备注里。
		sb.WriteString("分离要求：如果票面包含备注信息，请仔细分析备注内容，并按照上面的字段口径，将隐藏在备注中的关键数据（如车牌号、通行日期等）分离提取到对应的独立字段中输出；不要把这些数据只汇总在备注字段里。\n\n")
		// 明细行子列口径：分类字段配置里 items 字段的 SubFields（单一权威源，
		// 由 handler 从 categories.subs 注入），通行费/电费等分类的明细行因此
		// 按票面真实结构输出，而不是固定 name/qty/price/tax_rate 四键。
		if ins := invoiceItemsSubFieldsInstruction(cfg); ins != "" {
			sb.WriteString(ins + "\n\n")
		}
	}
	// 号码口径（通用防错）：票面上往往并排多个数字串（发票号码/机器编号/校验码/
	// 发票代码/密码区密文），模型很容易取错。实测 16 页通行费票据时，模型把
	// 『机器编号 499098302394』当成了 invoice_no，而真正的『发票号码 64869484』
	// 就在同一页——用户直接反馈"发票号码不正确"。
	sb.WriteString("号码口径（必须严格遵守）：invoice_no 只能取票面明确标注『发票号码』（含『发票号码:』『发票号』『No.』等写法）标签之后的数字串；" +
		"票面上的『机器编号』『校验码』『发票代码』『密码区』密文，以及任何没有明确标签的长数字串，一律不得写入 invoice_no。" +
		"若该张票面确实没有『发票号码』标签，invoice_no 输出空字符串，不要用其它数字顶替。\n\n")
	sb.WriteString(invoiceExtractionSystemPrompt)
	return sb.String()
}

// invoiceItemsSubFieldsInstruction 根据 cfg.Fields 中 items 字段的 SubFields
// 生成明细行提取指令：要求模型 items 每行按分类子列 key 输出（通行费/电费等
// 分类的票面明细结构不同），分类特有字段（车牌号/通行日期等）务必提取到
// 明细行对应键，而不是只写入 remark。无 items 子列口径时返回空串（保持
// 默认 name/qty/price/tax_rate 四键行为）。
func invoiceItemsSubFieldsInstruction(cfg *types.KbExtractConfig) string {
	if cfg == nil {
		return ""
	}
	var keys []string
	var labels []string
	var subRules []string
	for _, f := range cfg.Fields {
		if !f.Enabled || strings.TrimSpace(f.Name) == "" || f.Type != "items" {
			continue
		}
		for _, sf := range f.SubFields {
			k := strings.TrimSpace(sf.Key)
			// 子项启用开关：关掉的列既不进 Prompt，也不参与正则补洞。
			if k == "" || !sf.IsEnabled() {
				continue
			}
			keys = append(keys, k)
			lab := strings.TrimSpace(sf.Label)
			if lab == "" {
				lab = k
			}
			labels = append(labels, lab)
			// 子项级口径（规则面板「项目明细」展开区配置的自然语言规则）必须进 Prompt，
			// 否则用户为「车牌号」写的"取『车牌号码』栏，不含省份简称"这类要求完全不生效。
			if r := strings.TrimSpace(sf.Rule); r != "" {
				subRules = append(subRules, k+"（"+r+"）")
			}
		}
	}
	if len(keys) == 0 {
		return ""
	}
	// 举例键一律取自配置的 SubFields.Key，不再写死 plate_no/travel_from/travel_to：
	// 那些是通行费分类的历史硬编码，对其它分类（水电/合同等）是无效甚至误导的键名。
	example := keys[0]
	if len(keys) > 1 {
		example = strings.Join(keys[:min(len(keys), 3)], "/")
	}
	ins := fmt.Sprintf(
		"额外明细行规则：本分类发票的 items 明细行必须按以下子列键提取（键名严格使用）：%s（含义依次为：%s）。"+
			"每行明细都输出这些键；票面存在但无法识别的键输出 null 或空字符串。若票面明细含分类特有信息"+
			"（如本分类的 %s），必须提取到 items 行对应的键，不要只写入 remark。",
		strings.Join(keys, "/"), strings.Join(labels, "/"), example)
	if len(subRules) > 0 {
		ins += "子项口径：" + strings.Join(subRules, "；") + "。"
	}
	return ins
}

// ExtractInvoicesFromContentWithRules 与 ExtractInvoicesFromContent 相同，但支持注入
// 沙盒发票整体规则（高级模板与字段口径），规则为空时行为与默认版一致。
// 走默认 4 次尝试序列（流式 → 非流式 → 非流式+schema → 流式重试）。
func ExtractInvoicesFromContentWithRules(ctx context.Context, model chat.Chat, content string, cfg *types.KbExtractConfig) (*InvoiceExtractionResult, error) {
	return extractInvoicesWithRulesAttempts(ctx, model, content, cfg, nil)
}

// ExtractInvoicesWithRulesOnce 与 WithRules 相同，但**只尝试一次**模型调用。
//
// 专供分批提取的回退路径使用：Guided 调用失败时往往已经吃满一次长超时
// （实测 context deadline exceeded），若回退再叠加默认 4 次尝试，单批最坏耗时
// = 5（Guided 超时）+ 4×5（回退重试）= 25 分钟，批次串行后总时长可达 1~2 小时，
// 用户侧表现为"进度 100% 却迟迟不出结果"。回退只求"再试一把"。
func ExtractInvoicesWithRulesOnce(ctx context.Context, model chat.Chat, content string, cfg *types.KbExtractConfig) (*InvoiceExtractionResult, error) {
	return extractInvoicesWithRulesAttempts(ctx, model, content, cfg, SingleAttemptExtractAttempts())
}

// extractInvoicesWithRulesAttempts 是上面两个入口的共同实现。
// attempts 为 nil 时使用默认 4 次尝试序列。
func extractInvoicesWithRulesAttempts(ctx context.Context, model chat.Chat, content string, cfg *types.KbExtractConfig, attempts []ExtractAttempt) (*InvoiceExtractionResult, error) {
	if strings.TrimSpace(content) == "" {
		return &InvoiceExtractionResult{Kind: "not_invoice", ExtractError: "no text content to extract"}, nil
	}
	systemPrompt := buildInvoiceRuleSystemPrompt(cfg)
	userPrompt := "<document>\n" + content + "\n</document>"
	thinking := false
	messages := []chat.Message{
		{Role: "system", Content: systemPrompt},
		{Role: "user", Content: userPrompt},
	}
	baseOpts := &chat.ChatOptions{Temperature: 0.1, MaxTokens: 0, Thinking: &thinking}

	// 由用户配置的字段生成 JSON Schema，作为第 3 次尝试的强约束输出格式。
	// 无字段配置时 schema 为空，该次尝试退化为普通非流式调用（与改动前一致）。
	var schema json.RawMessage
	if cfg != nil && len(cfg.Fields) > 0 {
		if s := BuildFieldsSchema(cfg.Fields); s != "" {
			schema = json.RawMessage(s)
		}
	}

	if attempts == nil {
		attempts = DefaultExtractAttempts(schema)
	}

	// 走通用执行器：流式 → 非流式 → 非流式+schema 强约束 → 流式重试。
	// 之前是单次调用、解析失败即抛错，是"提取不出来"的主要来源；现在最多 4 次机会，
	// 且每步产出都先校验，成功即返回，不浪费后续 token。
	raw, err := RunExtractWithRetry(
		types.WithLLMCallMetadata(ctx, "invoice_extract", ""),
		model, messages, baseOpts, attempts,
		func(raw string) bool {
			_, perr := parseInvoiceRuleReply(raw, cfg)
			return perr == nil
		},
		func(lastRaw string, lastErr error) { logInvoiceReplyUnparsable(ctx, lastRaw, lastErr) },
	)
	if err != nil {
		return nil, fmt.Errorf("extract invoice fields: %w", err)
	}
	parsed, perr := parseInvoiceRuleReply(raw, cfg)
	if perr != nil {
		// 理论上不会走到这里（重试阶段已校验通过），保留兜底防止解析逻辑有副作用差异。
		logInvoiceReplyUnparsable(ctx, raw, perr)
		return nil, perr
	}

	// 质量闭环：确定性校验 → 有 error 级问题就带着问题清单自愈一次 → 择优保留。
	// 关键取舍：自愈结果只有在 error 级问题**严格减少**时才替换，绝不因为"再问了一次"
	// 就丢掉原本可用的数据——空结果比有瑕疵的结果更糟。
	issues := validateInvoiceExtraction(parsed, cfg)
	if countIssues(issues, issueSeverityError) > 0 {
		fixed, fixedIssues, rerr := repairInvoiceExtraction(
			types.WithLLMCallMetadata(ctx, "invoice_extract_repair", ""),
			model, messages, baseOpts, schema, cfg, raw, issues)
		switch {
		case rerr != nil:
			logger.Warnf(ctx, "invoice repair failed: %v", rerr)
		case countIssues(fixedIssues, issueSeverityError) < countIssues(issues, issueSeverityError):
			parsed, issues = fixed, fixedIssues
		default:
			logger.Warnf(ctx, "invoice repair did not reduce errors (%d → %d), keeping original",
				countIssues(issues, issueSeverityError), countIssues(fixedIssues, issueSeverityError))
		}
	}
	// 收尾：后置字段级正则补洞 → 问题清单透出（供前端展示）。
	// 补洞可能消掉 error（如号码原本为空），所以补完再重新校验一次，保证清单准确。
	// 与规则路径共用 FinalizeInvoiceRuleResult，保证两条路径的元数据口径一致。
	parsed.ExtractIssues = FinalizeInvoiceRuleResult(ctx, parsed, content, cfg)
	logExtractIssues(ctx, parsed.ExtractIssues)
	return parsed, nil
}

// patchFieldNames 提取补洞记录里的字段名（日志用）。
func patchFieldNames(patches []RegexFieldPatch) []string {
	out := make([]string, 0, len(patches))
	for _, p := range patches {
		out = append(out, p.Field)
	}
	return out
}

// logInvoiceReplyUnparsable 记录模型返回原文诊断信息，用于定位
// "parse invoice extraction response: unexpected end of JSON input" 根因
// （输出截断 / 空内容 / 非 JSON 包装）。
func logInvoiceReplyUnparsable(ctx context.Context, raw string, err error) {
	snippet := raw
	if len(snippet) > 400 {
		snippet = snippet[:400]
	}
	logger.Errorf(ctx, "invoice rule reply unparsable: content_len=%d head=%q err=%v", len(raw), snippet, err)
}

// ExtractInvoicesFromContentWithRulesGuided 与 ExtractInvoicesFromContentWithRules
// 相同，但允许注入一段提取引导（guide）。分批提取多发票合集时，模型可能因为
// 单批文本碎片化（模板噪音占比高、发票被跨 chunk 拆开）而把本批误判为
// not_invoice 导致整批发票丢失；guide 用于告知模型"本批是发票合集的一部分、
// 包含多张发票、必须全部提取"，显著降低误判率。
func ExtractInvoicesFromContentWithRulesGuided(ctx context.Context, model chat.Chat, content string, cfg *types.KbExtractConfig, guide string) (*InvoiceExtractionResult, error) {
	if strings.TrimSpace(content) == "" {
		return &InvoiceExtractionResult{Kind: "not_invoice", ExtractError: "no text content to extract"}, nil
	}
	systemPrompt := buildInvoiceRuleSystemPrompt(cfg)
	userPrompt := "<document>\n" + content + "\n</document>"
	if strings.TrimSpace(guide) != "" {
		userPrompt = strings.TrimSpace(guide) + "\n\n" + userPrompt
	}
	thinking := false
	callCtx, cancelCall := withExtractCallTimeout(types.WithLLMCallMetadata(ctx, "invoice_extract", ""))
	defer cancelCall()
	result, err := model.Chat(callCtx, []chat.Message{
		{Role: "system", Content: systemPrompt},
		{Role: "user", Content: userPrompt},
	}, &chat.ChatOptions{Temperature: 0.1, MaxTokens: 0, Thinking: &thinking})
	if err != nil {
		return nil, fmt.Errorf("extract invoice fields: %w", err)
	}
	var parsed *InvoiceExtractionResult
	if parsed, err = parseInvoiceRuleReply(result.Content, cfg); err != nil {
		logInvoiceReplyUnparsable(ctx, result.Content, err)
		return nil, err
	}
	// 分批路径（Guided）同样做后置正则补洞：本函数只负责单批，作用域天然正确，
	// 不会跨批串号。补洞后再做**本批**校验——问题清单随批结果透出，由 handler
	// 偏移下标后合并成整份结果的问题清单（否则真实的分批链路里永远看不到告警）。
	if patches := RegexFallbackInvoiceFields(parsed, content, cfg); len(patches) > 0 {
		logger.Infof(ctx, "invoice batch regex fallback patched %d field(s): %v", len(patches), patchFieldNames(patches))
	}
	parsed.ExtractIssues = validateInvoiceExtraction(parsed, cfg)
	return parsed, nil
}

// ExtractInvoicePageFromContentWithRules 单张发票重提取，支持注入沙盒规则。
func ExtractInvoicePageFromContentWithRules(ctx context.Context, model chat.Chat, content string, page int, cfg *types.KbExtractConfig) (*InvoiceExtractionResult, error) {
	if strings.TrimSpace(content) == "" {
		return &InvoiceExtractionResult{Kind: "not_invoice", ExtractError: "no text content to extract"}, nil
	}
	if page < 1 {
		return &InvoiceExtractionResult{Kind: "not_invoice", ExtractError: "invalid page number"}, nil
	}
	systemPrompt := buildInvoiceRuleSystemPrompt(cfg)
	userPrompt := fmt.Sprintf(
		"以下文档中包含多张发票。请只提取文档中的第 %d 张发票（发票按文档中出现的先后顺序从 1 开始编号）。invoices 数组只包含这一张发票，字段规则不变；若无法确定第 %d 张发票，invoices 返回空数组。\n<document>\n%s\n</document>",
		page, page, strings.TrimSpace(content))
	thinking := false
	callCtx, cancelCall := withExtractCallTimeout(types.WithLLMCallMetadata(ctx, "invoice_extract", ""))
	defer cancelCall()
	result, err := model.Chat(callCtx, []chat.Message{
		{Role: "system", Content: systemPrompt},
		{Role: "user", Content: userPrompt},
	}, &chat.ChatOptions{Temperature: 0.1, MaxTokens: 0, Thinking: &thinking})
	if err != nil {
		return nil, fmt.Errorf("extract invoice page: %w", err)
	}
	var parsed *InvoiceExtractionResult
	if parsed, err = parseInvoiceRuleReply(result.Content, cfg); err != nil {
		return nil, err
	}
	return parsed, nil
}

// ExtractInvoicePageFromContent asks the model to extract only the Nth invoice
// from the document text, keeping single-page re-extraction cheap (short
// output, only that invoice is replaced by the caller).
func ExtractInvoicePageFromContent(ctx context.Context, model chat.Chat, content string, page int) (*InvoiceExtractionResult, error) {
	if strings.TrimSpace(content) == "" {
		return &InvoiceExtractionResult{Kind: "not_invoice", ExtractError: "no text content to extract"}, nil
	}
	if page < 1 {
		return &InvoiceExtractionResult{Kind: "not_invoice", ExtractError: "invalid page number"}, nil
	}
	userPrompt := fmt.Sprintf(
		"以下文档中包含多张发票。请只提取文档中的第 %d 张发票（发票按文档中出现的先后顺序从 1 开始编号）。invoices 数组只包含这一张发票，字段规则不变；若无法确定第 %d 张发票，invoices 返回空数组。\n<document>\n%s\n</document>",
		page, page, strings.TrimSpace(content))
	thinking := false
	callCtx, cancelCall := withExtractCallTimeout(types.WithLLMCallMetadata(ctx, "invoice_extract", ""))
	defer cancelCall()
	result, err := model.Chat(callCtx, []chat.Message{
		{Role: "system", Content: invoiceExtractionSystemPrompt},
		{Role: "user", Content: userPrompt},
	}, &chat.ChatOptions{Temperature: 0.1, MaxTokens: 0, Thinking: &thinking})
	if err != nil {
		return nil, fmt.Errorf("extract invoice page: %w", err)
	}
	var parsed InvoiceExtractionResult
	if err := common.ParseLLMJsonResponse(result.Content, &parsed); err != nil {
		return nil, fmt.Errorf("parse invoice page response: %w", err)
	}
	parsed.ExtractIssues = validateInvoiceExtraction(&parsed, nil)
	return &parsed, nil
}

// InvoiceExtractionBatchSize 每批送入模型的 chunk 数上限。
//
// **关键前提：chunk ≠ 页**（2026-10-17 实测）。同一份 16 页通行费 PDF 被解析成
// **49 个 chunk**（约每页 3 个，票据排版碎片化）。因此按"页"估算批次大小必须除以约 3。
//
// 取 8 的依据（多轮实测收敛，约束其实是**输出长度**而非输入长度）：
//   - 太小的历史值 5（误以为 chunk≈页）→ 49 chunks 切成 10 批、每批仅 1.6 页，
//     总时长翻倍且单批内容过少导致漏提（16 张只出 6 张）。
//   - 过大（历史 64）→ 整篇 1 批，单批输出超长，供应商直接返回空 content。
//   - 12 / 16 / 24 chunk 在 items 子列（8 列）开启后均触到 5 分钟单批硬超时
//     ——每张票的输出体积随子列翻倍，瓶颈在输出而非输入。
//   - 8 chunk（约 4~5 张票）可稳定完成；配合并发 4，16 页文档约 3~4 分钟。
//
// 注：扁平/HTML 规则提取器命中时根本不走 LLM，本常量只影响兜底路径。
const InvoiceExtractionBatchSize = 8

// InvoiceRuleResultIncomplete 判断前置规则产出的发票是否「半残」——任何一张
// 缺核心字段即视为不完整。
//
// 为什么需要它：规则命中后调用方会直接短路跳过 LLM（见 knowledge_business.go
// 的 ruleOK 分支）。若规则只抓到发票号/价税合计却漏掉金额、税率、税额、购销方，
// 用户看到的就是「金额/税率/税额全是 -、购销方全空」的半成品，且因为短路而
// 永远等不到 LLM 补齐。调用方据此决定是否回退 LLM。
//
// 空结果返回 false（由调用方按 ruleOK=false 处理，不算半残）。
// ============ 购销方（购买方 / 销售方）归一与防颠倒守卫 ============
//
// 业务铁律：本系统收录的发票，购买方恒为本企业（重庆星达铜业有限公司）。
// 因此「销售方是我司」必然是解析把购销方写反了——PDF 竖排标签被打散时
// （如「购 销 买 名 称：A 售 名 称：B 方 方」）按出现顺序取值就会对调。
//
// 归一策略（确定性、零 token，两条提取链路共用）：
//  1. 税号优先于名称：名称易被 OCR 串行，税号是唯一标识；
//  2. seller 命中我司（名称含关键字或税号相等）且 buyer 不是我司 → 整体互换
//     名称/税号/地址/电话/开户行/账号六组字段；
//  3. buyer 税号是我司但名称不是 → 以税号为准纠正名称；
//  4. 购销方同名或同税号 → 从原文重新定位另一个主体，定位不到则清空重复的销售方，
//     绝不留「购销同名」的脏数据（同名会让列表/对账口径彻底失效）。
const (
	// ourCompanyName 是本公司（购买方）法定名称。
	ourCompanyName = "重庆星达铜业有限公司"
	// ourCompanyKeyword 用于「名称包含即认为是我司」的宽松匹配（全称可能带后缀）。
	ourCompanyKeyword = "星达铜业"
	// ourCompanyTaxNo 是本公司统一社会信用代码。
	ourCompanyTaxNo = "91500227MA5U54AJ0A"
)

// isOurCompany 判断名称或税号是否指向本公司。
func isOurCompany(name, taxNo string) bool {
	if strings.TrimSpace(taxNo) == ourCompanyTaxNo {
		return true
	}
	return strings.Contains(strings.ReplaceAll(name, " ", ""), ourCompanyKeyword)
}

// partyPair 是一侧的完整主体信息（名称/税号/地址/电话/开户行/账号）。
type partyPair struct {
	name, taxNo, addr, phone, bank, acct string
}

// reconcileInvoiceParties 用票面原文兜底补齐缺失的购销方，再跑一遍归一守卫。
//
// 为什么要「补」而不是「覆盖」：LLM 常常只漏一侧（如只有销售方），此时原文里
// 两个名称都在，补齐缺失侧即可；已有且正确的值一律不动，避免把识别对的结果
// 用粗粒度正则改坏（票面名称含空格/后缀时正则可能截断）。
func reconcileInvoiceParties(inv *InvoiceExtractionItem, srcText string) {
	if inv == nil {
		return
	}
	missingBuyer := strings.TrimSpace(inv.BuyerName) == ""
	missingSeller := strings.TrimSpace(inv.SellerName) == ""
	if (missingBuyer || missingSeller) && strings.TrimSpace(srcText) != "" {
		bName, bTax, sName, sTax := parsePartiesFromText(srcText)
		// 原文只能提供「两个名称」的相对顺序，无法保证属于当前这张票；
		// 仅当结果数量为 1 张时可安全用于补齐（多张票时禁用，防张冠李戴）。
		if bName != "" && sName != "" {
			if missingBuyer {
				inv.BuyerName, inv.BuyerTaxNo = bName, bTax
			}
			if missingSeller {
				inv.SellerName, inv.SellerTaxNo = sName, sTax
			}
		}
	}
	normalizeInvoiceParties(inv, srcText)
}

// normalizeInvoiceParties 归一单张票的购销方：纠正颠倒、纠正名称与税号不符、
// 拒绝购销同名。srcText 用于同名时从原文重新定位另一主体（可为空）。
func normalizeInvoiceParties(inv *InvoiceExtractionItem, srcText string) {
	if inv == nil {
		return
	}
	// 第 117-B12.2 轮：先清洗名称（防表头粘连 / HTML 残片 / 截断残段）。
	// 必须在「购销颠倒 / 同名判定」之前做：粘连的 buyer_name 会让
	// isOurCompany/sameParty 的相等比较失真。
	inv.BuyerName = CleanPartyDisplayName(inv.BuyerName)
	inv.SellerName = CleanPartyDisplayName(inv.SellerName)
	if srcText != "" {
		if partyNameLooksTruncated(inv.SellerName) {
			if full := RestoreTruncatedPartyName(srcText, inv.SellerName); full != "" {
				inv.SellerName = full
			}
		}
		if partyNameLooksTruncated(inv.BuyerName) {
			if full := RestoreTruncatedPartyName(srcText, inv.BuyerName); full != "" {
				inv.BuyerName = full
			}
		}
	}
	buyer := partyPair{inv.BuyerName, inv.BuyerTaxNo, inv.BuyerAddr, inv.BuyerPhone, inv.BuyerBank, inv.BuyerAcct}
	seller := partyPair{inv.SellerName, inv.SellerTaxNo, inv.SellerAddr, inv.SellerPhone, inv.SellerBank, inv.SellerAcct}

	// 1) 购销颠倒：销售方是我司而购买方不是 → 整体互换
	if isOurCompany(seller.name, seller.taxNo) && !isOurCompany(buyer.name, buyer.taxNo) {
		buyer, seller = seller, buyer
	}

	// 2) 购买方税号是我司但名称不对 → 以税号为准纠正名称
	if strings.TrimSpace(buyer.taxNo) == ourCompanyTaxNo && !strings.Contains(buyer.name, ourCompanyKeyword) {
		buyer.name = ourCompanyName
	}

	// 3) 购销同名/同税号：从原文重新定位另一个主体；定位不到则清空销售方重复值
	if sameParty(buyer, seller) {
		if alt := locateOtherParty(srcText, buyer.name); alt != nil {
			if strings.Contains(buyer.name, ourCompanyKeyword) || buyer.taxNo == ourCompanyTaxNo {
				seller = *alt
			} else if strings.Contains(alt.name, ourCompanyKeyword) || alt.taxNo == ourCompanyTaxNo {
				buyer = *alt
			} else {
				seller = *alt
			}
		} else {
			seller = partyPair{}
		}
	}

	inv.BuyerName, inv.BuyerTaxNo = buyer.name, buyer.taxNo
	inv.BuyerAddr, inv.BuyerPhone = buyer.addr, buyer.phone
	inv.BuyerBank, inv.BuyerAcct = buyer.bank, buyer.acct
	inv.SellerName, inv.SellerTaxNo = seller.name, seller.taxNo
	inv.SellerAddr, inv.SellerPhone = seller.addr, seller.phone
	inv.SellerBank, inv.SellerAcct = seller.bank, seller.acct
}

// sameParty 判断购销两侧是否为同一主体（名称相同，或税号非空且相同）。
func sameParty(a, b partyPair) bool {
	if an, bn := strings.TrimSpace(a.name), strings.TrimSpace(b.name); an != "" && an == bn {
		return true
	}
	if at, bt := strings.TrimSpace(a.taxNo), strings.TrimSpace(b.taxNo); at != "" && at == bt {
		return true
	}
	return false
}

// locateOtherParty 在原文中定位一个不同于 exclude 的主体（名称 + 就近税号）。
// 用于「购销同名」时找回被覆盖的那一侧。定位不到返回 nil（宁可清空也不猜）。
func locateOtherParty(srcText, exclude string) *partyPair {
	for _, p := range parseAllParties(srcText) {
		if p.name == "" || p.name == exclude {
			continue
		}
		return &p
	}
	return nil
}

// partyNameRe 匹配「名 称: xxx」「购买方：xxx」「销售方：xxx」等形态，
// 名称终止于空白/竖线/逗号。
var (
	partyNameRe = regexp.MustCompile(`(?:名\s*称|购\s*买\s*方|销\s*售\s*方)\s*[：:]\s*([^\s|，,]{2,60})`)
	partyTaxRe  = regexp.MustCompile(`(?:纳税人识别号|统一社会信用代码)\s*[/／]?\s*(?:纳税人识别号)?\s*[：:]\s*([0-9A-Z]{15,20})`)
)

// parseAllParties 从原文按出现顺序收集主体（名称 + 同序税号）。
func parseAllParties(srcText string) []partyPair {
	if strings.TrimSpace(srcText) == "" {
		return nil
	}
	// 先剥离 Markdown 强调符：docreader/MinerU 会把标签渲染成
	// 「名 称**:** A」「统一社会信用代码**/**纳税人识别号**:** X」，
	// 星号夹在标签与冒号之间，不剥离则正则完全失配（实测返回空）。
	clean := strings.ReplaceAll(srcText, "*", "")
	clean = strings.ReplaceAll(clean, "　", " ")
	names := partyNameRe.FindAllStringSubmatchIndex(clean, -1)
	taxes := partyTaxRe.FindAllStringSubmatchIndex(clean, -1)
	out := make([]partyPair, 0, len(names))
	for i, nm := range names {
		name := cleanPartyName(clean[nm[2]:nm[3]])
		if name == "" {
			continue
		}
		p := partyPair{name: name}
		// 税号按「同序配对」：第 i 个名称对应第 i 个税号（票面固定两栏）
		if i < len(taxes) {
			p.taxNo = clean[taxes[i][2]:taxes[i][3]]
		}
		out = append(out, p)
	}
	return out
}

// cleanPartyName 清洗名称：去掉 Markdown 强调符、冒号、残留的竖排标签字。
func cleanPartyName(s string) string {
	s = strings.ReplaceAll(s, "*", "")
	s = strings.TrimSpace(strings.Trim(s, "：:，,。"))
	s = strings.TrimSuffix(s, "方")
	s = strings.TrimSuffix(s, "信")
	s = strings.TrimSuffix(s, "息")
	return strings.TrimSpace(s)
}

// parsePartiesFromText 从票面原文解析购买方/销售方（名称 + 税号）。
//
// 关键点：**购买方恒为第一个名称、销售方为第二个名称**。PDF 竖排标签被打散后
// 文本形如「购 销 买 名 称：A 售 名 称：B 方 方」，其中「购买」在前、「销售」在后，
// 名称顺序与语义顺序一致；按标签字面位置反查反而会被交错的「售」字误导。
func parsePartiesFromText(srcText string) (buyerName, buyerTax, sellerName, sellerTax string) {
	ps := parseAllParties(srcText)
	if len(ps) > 0 {
		buyerName, buyerTax = ps[0].name, ps[0].taxNo
	}
	if len(ps) > 1 {
		sellerName, sellerTax = ps[1].name, ps[1].taxNo
	}
	return
}

// invoiceDocFileName 尽力从 chunks 里取源文件名（用于票号清洗时排除「误填文件名」）。
// Chunk 本身不存文件名，只有 Knowledge 有；取不到时返回空串 —— 此时
// cleanInvoiceNoValue 仍会靠「汇总单/发票/电子」等中文描述词拦截，
// 只是少了「与文件名全等」这一条更严的判据。
func invoiceDocFileName(chunks []*types.Chunk) string {
	for _, c := range chunks {
		if c == nil || len(c.Metadata) == 0 {
			continue
		}
		var m struct {
			FileName string `json:"file_name"`
			Title    string `json:"title"`
		}
		if err := json.Unmarshal(c.Metadata, &m); err != nil {
			continue
		}
		if strings.TrimSpace(m.FileName) != "" {
			return strings.TrimSpace(m.FileName)
		}
		if strings.TrimSpace(m.Title) != "" {
			return strings.TrimSpace(m.Title)
		}
	}
	return ""
}

// cleanInvoiceNoValue 清洗单张票的发票号。
//
// 事故（真机 2026-10-20 第 91 行）：销方「中国铁路上海局集团」那张票的
// invoice_no 被填成文件名「通行费电子票据汇总单(发票).pdf」——分段切分时
// 把文件名误当票头。票号只有两种合法形态：20 位全电票号、8~12 位传统票号，
// 主体必为数字；任何以中文为主的值都不可能是票号。
//
// 规则：
//   - 与 fileName 或其主干（去扩展名）完全相同 → 拒绝；
//   - 含「汇总单」「发票」「电子」「增值税」等中文票据描述词 → 拒绝；
//   - 剥离 No./#/空格后必须仍有 ≥6 位连续数字，否则拒绝。
//
// 返回 (清洗后的值, 是否发生了清洗)。拒绝时返回空串，由调用方决定重抓或走 LLM。
func cleanInvoiceNoValue(no, fileName string) (string, bool) {
	raw := strings.TrimSpace(no)
	if raw == "" {
		return "", false
	}
	cleaned := raw
	// 与文件名（含扩展名 / 去扩展名主干）相等 → 一定是误填
	//
	// 第 115.5 轮修正：**纯数字的文件名主干不算误填**。
	//
	// 真机反例（中国电信 4 份）：这些文件的 file_name 就是票号本身
	// （`26507000000237186732.pdf`，上传时按票号命名）。此时「值 == 文件名主干」
	// 恰好是**正确的票号**，旧规则会把它当垃圾清空 —— 于是 PDF 文本层明明补到了
	// 正确值，紧接着就被这条规则抹掉（日志：patched 1 → post-fallback sanitized 1）。
	// 判据收紧为：只有「文件名主干**不是**纯数字」时，相等才算误填。
	if fn := strings.TrimSpace(fileName); fn != "" {
		if cleaned == fn {
			return "", true
		}
		stem := fn
		if i := strings.LastIndex(stem, "."); i > 0 {
			stem = stem[:i]
		}
		// 主干是纯数字（8/20 位票号形态）时，相等不构成「误填文件名」的证据。
		if cleaned == stem && !isPureDigitStem(stem) {
			return "", true
		}
	}
	// 含中文票据描述词 → 一定是文件名/标题而不是票号
	for _, w := range []string{"汇总单", "发票", "电子", "增值税", "票据", "明细", "清单", "报销"} {
		if strings.Contains(cleaned, w) {
			return "", true
		}
	}
	// 剥离去噪前缀后必须仍有足够长的数字串
	trimmed := strings.TrimLeft(cleaned, "No.#：: 　")
	if !invoiceNoDigitRunOK(trimmed) {
		return "", true
	}
	if trimmed != raw {
		return trimmed, true
	}
	return cleaned, false
}

// isPureDigitStem 判断文件名主干是否为纯数字（8 位纸票号 / 20 位全电票号形态）。
//
// 用于把「值 == 文件名主干」这条误填判据收窄：当主干本身就是票号时，
// 相等是**正确**的证据而不是误填的证据（真机中国电信 4 份即此形态）。
func isPureDigitStem(stem string) bool {
	s := strings.TrimSpace(stem)
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return len(s) == 8 || len(s) == 20
}

// invoiceNoDigitRunOK 判断值里是否存在 ≥6 位的连续数字串（票号主体）。
func invoiceNoDigitRunOK(v string) bool {
	run := 0
	for _, r := range v {
		if r >= '0' && r <= '9' {
			run++
			if run >= 6 {
				return true
			}
			continue
		}
		run = 0
	}
	return false
}

// ReconcileInvoicePartiesForPersist 是**落库前的最终一致性守门**，对整批发票执行：
//  1. 金额三件套自洽（amount + tax == total）；
//  2. 购销方未颠倒 / 未同名；
//  3. 缺失金额在无免税证据时不被补 0。
//
// 之所以要在持久化前再跑一遍：提取管线在 overlay 之后还有明细校验、归一、
// 分类优先等多道步骤，任一步重新推导金额都会把 overlay 的修正覆盖掉
// （真机 26507000000067486566 实测：overlay 已改成 1117.17/145.23，
// 落库前又被明细值改回 1269.91/165.09，导致 amount+tax≠total）。
func ReconcileInvoicePartiesForPersist(invs []InvoiceExtractionItem) {
	for i := range invs {
		// 票级税率缺失时先从明细补：税率是票的**内在属性**，比折扣前的税额可靠。
		// 不补的话会走「amount = total - tax」分支，把折扣前税额当真值
		// （真机 26507000000067486566 实测得到 1097.31/165.09，而票面合计是 1117.17/145.23）。
		if invs[i].TaxRate == nil {
			if r := dominantItemTaxRate(invs[i].Items); r != nil {
				invs[i].TaxRate = r
			}
		}
		reconcileInvoiceAmounts(&invs[i])
		normalizeInvoiceParties(&invs[i], "")
	}
}

// reconcileInvoiceAmounts 保证「金额 + 税额 == 价税合计」三者自洽。
//
// 事故（真机 26507000000067486566）：票面明细行是折扣**前**的 1269.91 / 165.09，
// 合计行是折扣**后**的 1117.17 / 145.23，价税合计 1262.40。模型取了明细行，
// 于是 amount+tax=1435 ≠ total=1262.40 —— 三个数字互相矛盾，对账直接错。
//
// 判定与修正（确定性）：
//   - 价税合计是票面最可靠的锚（「价税合计(小写)」唯一），保持不变；
//   - 当 |amount + tax - total| > 0.02 视为不自洽；
//   - 有税率时按税率从价税合计反推：amount = total / (1+rate)，tax = total - amount
//     （1262.40 / 1.13 = 1117.17，tax = 145.23 —— 与票面合计行一致）；
//   - 无税率但有税额时：amount = total - tax；
//   - 三者原本自洽则不触动任何值（避免误改正确数据）。
func reconcileInvoiceAmounts(inv *InvoiceExtractionItem) {
	if inv == nil || inv.TotalAmount == nil || *inv.TotalAmount <= 0 {
		return
	}
	total := *inv.TotalAmount
	var amount, tax float64
	hasAmount, hasTax := inv.Amount != nil, inv.Tax != nil
	if hasAmount {
		amount = *inv.Amount
	}
	if hasTax {
		tax = *inv.Tax
	}
	if hasAmount && hasTax && math.Abs(amount+tax-total) <= 0.02 {
		return // 已自洽
	}
	if inv.TaxRate != nil && *inv.TaxRate > 0 && *inv.TaxRate < 1 {
		amt := round2(total / (1 + *inv.TaxRate))
		amtTax := round2(total - amt)
		inv.Amount, inv.Tax = &amt, &amtTax
		return
	}
	if hasTax && total-tax >= 0 {
		amt := round2(total - tax)
		inv.Amount = &amt
	}
}

// invoiceTaxExemptEvidence 判断票面是否有「不征税 / 免税 / 零税率」证据。
//
// 为什么必须判证据：把「缺税额」一律当免税补 0 会静默改写正常应税发票
// （真机 26507000000067486566 的税额 145.23 曾被补成 0，属严重数据损坏）。
// 只有在票面确实标注免税时，`amount = total, tax = 0` 才是安全推断。
func invoiceTaxExemptEvidence(inv *InvoiceExtractionItem, srcText string) bool {
	if inv == nil {
		return false
	}
	if inv.TaxRate != nil && *inv.TaxRate == 0 {
		return true
	}
	for _, it := range inv.Items {
		if it.TaxRate != nil && *it.TaxRate == 0 {
			return true
		}
		if strings.Contains(it.Name, "不征税") || strings.Contains(it.Name, "免税") {
			return true
		}
	}
	for _, w := range []string{"不征税", "免税", "零税率", "不征收"} {
		if strings.Contains(srcText, w) {
			return true
		}
	}
	return false
}

// backfillInvoiceMath 用确定性数学关系补齐缺失的金额字段（纯后处理，不调模型）。
//
// 覆盖四类真机缺口：
//  1. 有金额+税额、缺税率 → tax_rate = round(tax/amount, 2)
//     （真机第 91 行：23.69 / 0.71 → 3%）；
//  2. 有价税合计+税额、缺金额 → amount = total - tax；
//  3. 只有价税合计且票面确为免税（taxExempt 为真）→ amount = total, tax = 0, rate = 0；
//  4. **正向补齐**：有金额+税率、税额或价税合计缺失 → tax = round(amount×rate, 2)、
//     total = round(amount+tax, 2)（真机 26507904440700023289：51.95×3% → 1.56 / 53.51）。
//
// 安全边界（宁缺毋滥，绝不写荒谬值）：
//   - 已有的值一律不被覆盖；
//   - 反算比例为负、或超过 100%（税率不可能 >13%，留足余量）→ 放弃补税率；
//   - total < tax 导致金额为负 → 放弃补金额；
//   - **缺税额且无免税证据时不猜 0**（宁可留空让质量面板标红，也不写错数）。
func backfillInvoiceMath(inv *InvoiceExtractionItem, taxExempt bool) {
	if inv == nil {
		return
	}
	// 1) 税率反算：需要金额与税额都 > 0
	if inv.TaxRate == nil && inv.Amount != nil && inv.Tax != nil {
		amt, tax := *inv.Amount, *inv.Tax
		if amt > 0 && tax >= 0 {
			rate := math.Round(tax/amt*100) / 100 // round 到 2 位小数
			if rate >= 0 && rate <= 1 {
				inv.TaxRate = &rate
			}
		}
	}
	// 3) 正向补齐：有金额 + 税率，但税额或价税合计缺失/为 0 → 按税率正算。
	//    真机 26507904440700023289：amount=51.95、tax_rate=3%，tax/total 全空，
	//    列表显示为「-」；正算得 tax=1.56、total=53.51。
	//    只补空值（nil 或 0），已有非零税额/合计一律不动。
	if inv.TaxRate != nil && *inv.TaxRate > 0 && *inv.TaxRate < 1 && inv.Amount != nil && *inv.Amount > 0 {
		if inv.Tax == nil || *inv.Tax == 0 {
			tax := round2(*inv.Amount * *inv.TaxRate)
			inv.Tax = &tax
		}
		if (inv.TotalAmount == nil || *inv.TotalAmount == 0) && inv.Tax != nil {
			total := round2(*inv.Amount + *inv.Tax)
			inv.TotalAmount = &total
		}
	}
	// 2) 金额反算
	if inv.Amount == nil && inv.TotalAmount != nil {
		total := *inv.TotalAmount
		if inv.Tax != nil {
			// 有税额：amount = total - tax（确定性，唯一正确解）
			if total > 0 && total-*inv.Tax >= 0 {
				amt := round2(total - *inv.Tax)
				inv.Amount = &amt
			}
		} else if taxExempt && total > 0 {
			// 仅免税票：amount = total，tax/税率补 0
			amt := round2(total)
			inv.Amount = &amt
			zero := 0.0
			inv.Tax = &zero
			if inv.TaxRate == nil {
				inv.TaxRate = &zero
			}
		}
	}
}

// round2 保留两位小数（金额精度）。
func round2(v float64) float64 {
	return math.Round(v*100) / 100
}

// SanitizeInvoiceNumbers 对提取结果做无条件票号清洗（中文文件名/描述词不得作为
// 票号），返回被清洗的张数。LLM 路径在 Normalize 之后立即调用——真机第 91 行
// （销方 中国铁路上海局集团）的 invoice_no 曾被填成文件名，就是这条路径漏洗。
func SanitizeInvoiceNumbers(invs []InvoiceExtractionItem, fileName string) int {
	return sanitizeInvoiceNo(invs, fileName, "")
}

// sanitizeInvoiceNo 对整批结果做发票号清洗（含从同文件其它票/原文兜底重抓）。
// 返回被清洗的张数，供调用方记 extract_issue。
func sanitizeInvoiceNo(invs []InvoiceExtractionItem, fileName, srcText string) int {
	cleaned := 0
	for i := range invs {
		if v, changed := cleanInvoiceNoValue(invs[i].InvoiceNo, fileName); changed {
			invs[i].InvoiceNo = v
			cleaned++
		}
	}
	return cleaned
}

// NewExtractMissingInvoicesIssue 提取张数少于原文票面锚点数时的告警。
//
// 为什么要暴露给用户：多页 PDF 漏提是**静默**的——列表看起来一切正常，只是少了
// 几张票。补提后仍缺时至少要让用户在质量面板看到「原文 6 张，只提到 4 张」，
// 而不是永远不知道。
func NewExtractMissingInvoicesIssue(missing, anchors int) ExtractFieldIssue {
	return ExtractFieldIssue{
		Index:    -1,
		Field:    "invoiceNo",
		Kind:     "missing",
		Detail:   fmt.Sprintf("原文共 %d 张发票锚点，仅提取到 %d 张，另有 %d 张未能提取（可能版式异常或扫描不清），建议复核源文件", anchors, anchors-missing, missing),
		Severity: issueSeverityWarn,
	}
}

// NewExtractInvoiceNoSanitizedIssue 票号被清洗（原值是中文文件名/描述词）时
// 的告警：提醒用户该票号码缺失、需要人工核对，而不是静默丢一个空号。
func NewExtractInvoiceNoSanitizedIssue(n int) ExtractFieldIssue {
	return ExtractFieldIssue{
		Index:    -1,
		Field:    "invoiceNo",
		Kind:     "missing",
		Detail:   fmt.Sprintf("%d 张发票的发票号疑似被误填为文件名/中文描述，已清洗为空，请人工核对票号", n),
		Severity: issueSeverityWarn,
	}
}

// NewExtractInvoiceItemsMismatchIssue 明细合计与票面金额/税额不一致时的告警。
//
// 为什么必须让用户看到：明细是「这张票买了什么」的唯一凭据，串页污染时列表
// 金额仍然是对的（金额来自票面合计行），只有点开浮窗/抽屉才会看到别页的明细。
// 若不提示，用户按明细做费用分摊会直接算错。
func NewExtractInvoiceItemsMismatchIssue(index int) ExtractFieldIssue {
	return ExtractFieldIssue{
		Index:    index,
		Field:    "items",
		Kind:     "mismatch",
		Detail:   "项目明细合计与票面金额/税额不一致（可能来自其它页），请核对源文件该页明细",
		Severity: issueSeverityWarn,
	}
}

// ---- 多标签表头格拆分（MinerU colspan 表头阻断明细行定位） ----
//
// 事故（真机 2026-10-20 P4，票号 26517905800800020367）：MinerU 把明细表头
// 的前 4 个标签挤进同一个 colspan=5 单元格，而数据行是 8 个独立单元格：
//
//	表头: <tr><td colspan="5">项目名称 车牌号 车辆类型 通行日期起</td>
//	      <td>通行日期止</td><td>金额</td><td>税率/征收率</td><td>税额</td></tr>
//	数据: <tr><td>*生产生活服务*通行费</td><td>渝A75R1C</td><td>客车</td>
//	      <td colspan="2">20260725</td>... <td>78.05</td><td>3%</td><td>2.34</td></tr>
//
// 表头 5 格 vs 数据 8 格，任何按格对齐的解析都会错位，于是车牌/金额/税率/税额
// 全部漏提，只剩票头（号码/日期/购销方）——表现为「有票号、金额全空」。
//
// 修复：把「colspan=N 且内容是多个已知明细标签拼接」的表头格拆成 N 个单标签格，
// 让表头与数据格一一对应。只动表头格；数据行的 colspan 结构原样保留
// （通行日期起止常跨两列，拆了反而错位）。

// tollHeaderLabels 是可出现在明细表头格里的标签（按票面从左到右的顺序无关，
// 拆分时按「最长匹配」贪心切分）。
var tollHeaderLabels = []string{
	"项目名称", "车牌号", "车辆类型", "通行日期起", "通行日期止",
	"金额", "税率/征收率", "税率", "税额",
}

// multiLabelHeaderTdRe 匹配带 colspan 的单个表头单元格。
var multiLabelHeaderTdRe = regexp.MustCompile(`(?is)<td\s+colspan\s*=\s*["']?([2-9]|\d{2,})["']?\s*>(.*?)</td>`)

// splitMultiLabelHeaderCells 把多标签表头格拆成等价的多个单标签格。
// 输入不含此类结构时原样返回（幂等）。
func splitMultiLabelHeaderCells(s string) string {
	if !strings.Contains(s, "<td") {
		return s
	}
	return multiLabelHeaderTdRe.ReplaceAllStringFunc(s, func(m string) string {
		sub := multiLabelHeaderTdRe.FindStringSubmatch(m)
		if len(sub) != 3 {
			return m
		}
		// sub[1] 是 colspan 值：≥2 才可能是多标签拼接（单列不参与判定）
		labels := splitTollHeaderLabels(sub[2])
		if len(labels) < 2 {
			return m // 单标签格（哪怕 colspan>1）不动，避免破坏跨列结构
		}
		var b strings.Builder
		for _, lb := range labels {
			b.WriteString("<td>")
			b.WriteString(lb)
			b.WriteString("</td>")
		}
		return b.String()
	})
}

// splitTollHeaderLabels 把一格里的多个标签按已知标签表贪心切分。
// 无法识别的剩余内容整体作为最后一个标签返回（宁可不拆坏，也不丢内容）。
func splitTollHeaderLabels(body string) []string {
	s := strings.TrimSpace(stripHTMLTags(body))
	if s == "" {
		return nil
	}
	var out []string
	for len(s) > 0 {
		matched := ""
		for _, lb := range tollHeaderLabels {
			if strings.HasPrefix(s, lb) {
				if len(lb) > len(matched) {
					matched = lb
				}
			}
		}
		if matched == "" {
			// 剩余部分不是已知标签开头：整体并入最后一个标签（保留内容）
			if len(out) > 0 {
				out[len(out)-1] += s
			} else {
				out = append(out, s)
			}
			return out
		}
		out = append(out, matched)
		s = strings.TrimSpace(s[len(matched):])
	}
	return out
}

// MergeInvoiceSupplement 把「补提结果」并入主结果：主结果优先，补提只填主结果
// 里没有的票号。
//
// 为什么不直接 append：补提是按页/按锚点单独调用的，同一张票可能被规则与模型
// 各提一次；不判重会出现「一份文件里两张一样的票」。无票号的补提结果无法判重，
// 一律丢弃（宁可少一张，也不写重复脏数据）；对应地，调用方在补提后仍会拿
// 锚点数复核，若仍缺会记 warning。
func MergeInvoiceSupplement(primary, supplement *InvoiceExtractionResult) *InvoiceExtractionResult {
	if primary == nil {
		return supplement
	}
	if supplement == nil || len(supplement.Invoices) == 0 {
		return primary
	}
	seen := make(map[string]struct{}, len(primary.Invoices))
	for _, inv := range primary.Invoices {
		if no := strings.TrimSpace(inv.InvoiceNo); no != "" {
			seen[no] = struct{}{}
		}
	}
	added := 0
	for _, inv := range supplement.Invoices {
		no := strings.TrimSpace(inv.InvoiceNo)
		if no == "" {
			continue
		}
		if _, dup := seen[no]; dup {
			continue
		}
		seen[no] = struct{}{}
		primary.Invoices = append(primary.Invoices, inv)
		added++
	}
	// 只并「结果级」问题（Index<0）：补提结果里的字段级 issue 下标是补提批局部
	// 的，直接搬过来会指到主结果的其它发票上。
	for _, issue := range supplement.ExtractIssues {
		if issue.Index < 0 {
			primary.ExtractIssues = append(primary.ExtractIssues, issue)
		}
	}
	if added > 0 && primary.ExtractError == "" {
		primary.ExtractError = supplement.ExtractError
	}
	return primary
}

func InvoiceRuleResultIncomplete(res *InvoiceExtractionResult) bool {
	if res == nil || len(res.Invoices) == 0 {
		return false
	}
	for _, inv := range res.Invoices {
		// 金额/税额/价税合计三者全空 → 票面金额整体没抓到
		if inv.Amount == nil && inv.Tax == nil && inv.TotalAmount == nil {
			return true
		}
		// 购销方名称与税号全空 → 票头/票尾整体没抓到
		if strings.TrimSpace(inv.BuyerName) == "" && strings.TrimSpace(inv.BuyerTaxNo) == "" {
			return true
		}
		if strings.TrimSpace(inv.SellerName) == "" && strings.TrimSpace(inv.SellerTaxNo) == "" {
			return true
		}
		// 半残票防护（真机 2026-10-20 P4）：只有价税合计、金额与税额全空的票，
		// 旧口径会判「完整」从而短路跳过 LLM，导致车牌号/金额/税率/税额永久缺失。
		// 有合计就必须有金额或税额，否则必须回退 LLM 补提。
		if inv.TotalAmount != nil && inv.Amount == nil && inv.Tax == nil {
			return true
		}
		// 缺发票号 / 缺开票日期 → 票头没拿全，同样不能短路
		if strings.TrimSpace(inv.InvoiceNo) == "" {
			return true
		}
		if strings.TrimSpace(inv.InvoiceDate) == "" {
			return true
		}
	}
	return false
}

// InvoiceExtractionBatch 一批待提取文本，及其在原文档中的位置。
// 记录 chunk 索引区间是为了**结果页码归位**：分批提取必须按批次索引与原始位置
// 严格归位，绝不能用无序并发 append（历史上出现过金额"张冠李戴"的错位事故）。
type InvoiceExtractionBatch struct {
	Content    string // 已拼装头部、可直接送模型的批文本
	StartIndex int    // 本批首个 chunk 的 ChunkIndex（0-based）
	EndIndex   int    // 本批最后一个 chunk 的 ChunkIndex
}

// BuildInvoiceExtractionBatches assembles the document text into independent
// batches (each carries the document name/summary header), so long
// multi-invoice documents extract reliably across several LLM calls. A batch
// is flushed when its accumulated content exceeds the rune cap (or when the
// chunk-count hard cap is hit), never earlier — this keeps related invoice
// fragments in the same call.
// InvoiceBatchBuildReport 是分批构建的完整产物：批次 + 是否发生时序采样。
//
// Sampled=true 代表有批次内容超过单批 rune 上限、被 sampleLongContent 的
// 「头60%+中20%+尾20%」策略截断——中段票会被静默丢弃。调用方必须把这条
// 事实变成一条 warn 级 extract_issue，否则用户只会看到「少了几张票」而无从解释。
type InvoiceBatchBuildReport struct {
	Batches   []InvoiceExtractionBatch
	Sampled   bool
	MaxRunes  int
	TotalChar int
}

func BuildInvoiceExtractionBatches(name, summary string, chunks []*types.Chunk, batchSize int) []InvoiceExtractionBatch {
	return BuildInvoiceExtractionBatchesWithReport(name, summary, chunks, batchSize).Batches
}

// BuildInvoiceExtractionBatchesWithReport 与 BuildInvoiceExtractionBatches 同源，
// 额外回报「是否发生采样截断」。
//
// 页码锚点：每个 chunk 若带 SourceLocators.Page，就在其正文前插入一行
// `[Page N]`（独立成行，不污染 Markdown 表格行的 ^| 锚定），让模型有能力
// 回报物理页码；无页码的引擎不插锚点，结果回退序号。
func BuildInvoiceExtractionBatchesWithReport(name, summary string, chunks []*types.Chunk, batchSize int) InvoiceBatchBuildReport {
	usable := ChunksForExtraction(chunks)
	// 调用方未显式指定时用每批上限（12 个 chunk ≈ 4 页）。
	// 注意 chunk ≠ 页，见 InvoiceExtractionBatchSize 的说明。
	if batchSize <= 0 {
		batchSize = InvoiceExtractionBatchSize
	}
	header := make([]string, 0, 2)
	if name = strings.TrimSpace(name); name != "" {
		header = append(header, "Document name: "+name)
	}
	if summary = strings.TrimSpace(summary); summary != "" {
		header = append(header, "Existing summary: "+summary)
	}
	headStr := strings.Join(header, "\n\n")

	report := InvoiceBatchBuildReport{MaxRunes: invoiceExtractMaxContentRunes}
	var batches []InvoiceExtractionBatch
	curParts := make([]string, 0, 64)
	curRunes := 0
	curStart, curEnd := -1, -1
	flush := func() {
		if len(curParts) == 0 {
			return
		}
		parts := make([]string, 0, len(curParts)+1)
		if headStr != "" {
			parts = append(parts, headStr)
		}
		parts = append(parts, curParts...)
		joined := strings.Join(parts, "\n\n")
		if len([]rune(joined)) > invoiceExtractMaxContentRunes {
			report.Sampled = true
		}
		batches = append(batches, InvoiceExtractionBatch{
			Content:    sampleLongContent(joined, invoiceExtractMaxContentRunes),
			StartIndex: curStart,
			EndIndex:   curEnd,
		})
		curParts = curParts[:0]
		curRunes = 0
		curStart, curEnd = -1, -1
	}
	for _, c := range usable {
		// 二次归一：历史 chunk / 样票临时解析可能绕过入库前的 NormalizeHTMLTables，
		// 裸 HTML 表格会让模型读成噪声。对已是 Markdown 的文本是幂等 no-op。
		part := strings.TrimSpace(docparser.NormalizeHTMLTables(c.Content))
		if part == "" {
			continue
		}
		if page := ChunkPage(c); page > 0 {
			part = extractPageMarker(page) + "\n" + part
		}
		report.TotalChar += len([]rune(part))
		r := len([]rune(part))
		// 主约束：chunk 数（≈页数）达上限即切批，控制单批发票张数与输出长度；
		// rune 上限保留为兜底，防止个别超长 chunk 撑爆单批。
		// 不按"越多越好"整批，是因为单批发票过多会让模型输出超长 → 供应商返回空 content。
		if curRunes > 0 && (len(curParts) >= batchSize || curRunes+r > invoiceExtractMaxContentRunes) {
			flush()
		}
		if curStart < 0 {
			curStart = c.ChunkIndex
		}
		curEnd = c.ChunkIndex
		curParts = append(curParts, part)
		curRunes += r
	}
	flush()
	if len(batches) == 0 {
		batches = []InvoiceExtractionBatch{{Content: "", StartIndex: 0, EndIndex: 0}}
	}
	report.Batches = batches
	return report
}

// NormalizeInvoiceExtractionResult cleans up a model reply: it guarantees a
// known kind, drops empty items, normalizes the in-file dedup guarantee and
// assigns the 1-based page ordinal to every kept invoice.
func NormalizeInvoiceExtractionResult(res *InvoiceExtractionResult) {
	if res == nil {
		return
	}
	if res.Kind != "not_invoice" {
		res.Kind = "invoice"
	}
	if len(res.Invoices) == 0 {
		return
	}
	dedup := make(map[string]struct{}, len(res.Invoices))
	kept := res.Invoices[:0]
	page := 0
	for _, inv := range res.Invoices {
		// 第 104 轮：票号守卫 —— 模型在多票文件里漏填第 2 张的 invoice_no 时，
		// 会把它填成文件名（`2026.11月电费发票.pdf`）或"第一张的号"。
		// 前者看着像真数据、实则是垃圾值（按票号搜索/打印/核对全失效），
		// 后者更危险（两票同号 → 去重逻辑会把其中一张**整条丢掉**）。
		// 判据：票号必须是纯数字；任何带字母/点号/扩展名的值一律清空，
		// 交给后置正则补洞或前端占位，绝不把文件名当票号用。
		inv.InvoiceNo = guardInvoiceNoShape(inv.InvoiceNo)
		key := inv.InvoiceNo
		if key != "" {
			if _, seen := dedup[key]; seen {
				continue // in-file duplicate: keep the first occurrence
			}
			dedup[key] = struct{}{}
		}
		// Invoice type is resolved by keyword priority (see
		// NormalizeInvoiceTypeFromTicket); empty stays empty (unrecognized).
		inv.InvoiceType = NormalizeInvoiceTypeFromTicket(inv.InvoiceType)
		// 规格型号兜底清洗：票面规格列为空时模型常把单位列误填到 spec，
		// 此时 spec 与 unit 文本相同，确定性清空 spec（spec≠unit 时保留）。
		cleanInvoiceItemSpec(inv.Items)
		// 列表税率列展示"金额最大项"的税率（Q2：多档税率在抽屉明细中逐项展示）。
		inv.TaxRate = dominantItemTaxRate(inv.Items)
		// 购销方归一：纠正颠倒 / 名称税号不符 / 购销同名（确定性守卫，无原文也生效）
		normalizeInvoiceParties(&inv, "")
		page++
		inv.Page = page
		// 物理页码：规则/LLM 已回填则保留；解析引擎没给位置信息时回退序号，
		// 让前端永远有一个可跳转的值（PageNo 缺失时会退化成 Page）。
		if inv.PageNo <= 0 {
			inv.PageNo = page
		}
		kept = append(kept, inv)
	}
	res.Invoices = kept
	// 字段补齐（第 24 轮）：车牌 / 开票人 / 金额四段交叉推算。
	// 放在这里而不是各规则内部，是因为规则（Line/MarkdownTable/FlatLayout/HTMLTable）
	// 与 LLM 四条路径、以及存量重提都必经本函数 —— 收口一次，全部受益。
	normalizeInvoiceExtras(res)
}

// guardInvoiceNoShape 校验票号形状，只放行纯数字的 8 位 / 20 位票号。
//
// 与 cleanInvoiceNoValue 的分工：后者是「与文件名/中文描述词比对」的语义清洗
// （需要 fileName 上下文），本函数是**纯形状守卫**，在 Normalize 阶段无条件执行，
// 兜住它覆盖不到的情形 —— 例如模型把票号填成 `2026.11月电费发票`（去扩展名的
// 主干，cleanInvoiceNoValue 能命中）或 `P1`、`第2张`、`见附件`（命中不了）。
//
// 事故形态（第 104 轮）：`2026.11月电费发票.pdf` 同文件 2 张票，P1 正确为
// 20 位全电票号，P2 的 invoice_no 落成空串 → 前端 `invoiceNo || fileName`
// 把**文件名**显示成发票号码。用户按票号搜索、打印、核对全部失效，
// 而且它看起来"像真数据"，比留空更有害。
//
// 判据是**形状**而不是黑名单：真实票号只有两种（20 位全电 / 8 位纸票），
// 全是数字。带扩展名、空格、字母、横线的值一律不是票号，直接清空，
// 让后置正则补洞或前端占位接手 —— 绝不伪造、也绝不留垃圾。
func guardInvoiceNoShape(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	// 去掉票面常见分隔（`2650 7000 0003 5196 2606`、`2650-7000-...`）
	s = strings.NewReplacer(" ", "", "\u00a0", "", "\u3000", "", "-", "", "—", "").Replace(s)
	if s == "" {
		return ""
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			// 含非数字 → 不是票号（文件名/备注/占位符），清空交由后续补洞
			return ""
		}
	}
	// 长度守卫：真实票号 8 位（纸票）或 20 位（全电）；其它长度多为误抓的
	// 日期/税号片段，留着会串号。
	if len(s) != 8 && len(s) != 20 {
		return ""
	}
	return s
}

// cleanInvoiceItemSpec 清理明细行规格型号：规格型号（spec）与单位（unit）
// 文本相同时，几乎必然是模型把单位误填到规格列（票面规格为空），此时清空
// spec；spec 与 unit 不同或其一为空时保持原值。
func cleanInvoiceItemSpec(items []InvoiceExtractionLine) {
	for i := range items {
		spec := strings.TrimSpace(items[i].Spec)
		unit := strings.TrimSpace(items[i].Unit)
		if spec != "" && unit != "" && spec == unit {
			items[i].Spec = ""
		}
	}
}

// dominantItemTaxRate 返回金额最大（price×qty）项目明细的税率；无有效项时返回 nil。
func dominantItemTaxRate(items []InvoiceExtractionLine) *float64 {
	var best *float64
	var bestAmt float64
	for _, it := range items {
		if it.TaxRate == nil {
			continue
		}
		amt := 0.0
		if it.Amount != nil {
			amt = *it.Amount
		} else if it.Price != nil {
			qty := 1.0
			if it.Qty != nil {
				qty = *it.Qty
			}
			amt = *it.Price * qty
		}
		if amt > bestAmt {
			bestAmt = amt
			best = it.TaxRate
		}
	}
	return best
}

// NormalizeInvoiceTypeFromTicket maps a raw ticket/type string onto the fixed
// enum by keyword priority:
//
//	含"通行费" → 普通发票（通行费电子发票均为增值税普通发票）
//	含"专用" → 专用发票
//	含"医疗" → 医疗收据
//	含"财政" → 财政收据
//	含"普通" → 普通发票（增值税普通发票 / 电子发票（普通发票）等）
//	否则     → 其它票据
//
// A blank input stays blank (model could not recognize a type).
func NormalizeInvoiceTypeFromTicket(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	switch {
	case strings.Contains(raw, "通行费"):
		return "普通发票"
	case strings.Contains(raw, "专用"):
		return "专用发票"
	case strings.Contains(raw, "医疗"):
		return "医疗收据"
	case strings.Contains(raw, "财政"):
		return "财政收据"
	case strings.Contains(raw, "普通"):
		return "普通发票"
	default:
		return "其它票据"
	}
}

// validInvoiceTypes is the fixed invoice type enum surfaced in the UI.
var validInvoiceTypes = map[string]struct{}{
	"专用发票": {},
	"普通发票": {},
	"医疗收据": {},
	"财政收据": {},
	"其它票据": {},
}

// InvoicesAllEmpty reports whether every invoice in the result is effectively
// blank (no identifier, date, type, amounts or parties). Used to guard against
// persisting a garbage/truncated model reply as a successful extraction.
func InvoicesAllEmpty(invs []InvoiceExtractionItem) bool {
	for _, inv := range invs {
		amt := inv.Amount != nil && *inv.Amount != 0
		total := inv.TotalAmount != nil && *inv.TotalAmount != 0
		if inv.InvoiceNo != "" || inv.InvoiceDate != "" || inv.InvoiceType != "" ||
			inv.SellerName != "" || inv.BuyerName != "" || amt || total {
			return false
		}
	}
	return true
}

// ============ 规则提取（系统生成的规整电子票据） ============
//
// 通行费电子票据汇总单（PDF）由固定模板渲染，文本层格式完全规整：每张发票
// 由「号码行」（发票号 日期 购买方税号 销售方名称 销售方税号 *项目*通行费
// 车牌 车型 通行日期起 金额 税率 税额）与「金额行」（¥金额 大写 开票人
// ¥价税合计 通行日期止 购买方名称 ¥税额）两行构成。模型在这种高模板噪音
// 长文本中常漏提（实测 18 张只提取 1~8 张），而正则规则可 100% 全量命中，
// 因此提取链路优先走规则、未命中才回退模型。

var (
	// invoiceHeadLineRe 匹配发票「号码行」。
	invoiceHeadLineRe = regexp.MustCompile(
		`^(\d{20})\s+(\d{4})年(\d{1,2})月(\d{1,2})日\s+([0-9A-Z]{15,20})\s+(.+?)([0-9A-Z]{15,20})\s+\*([^*]*)\*通行费\s+(\S+)\s+(\S+)\s+(\d{8})\s+([\d.]+)\s+(\d+(?:\.\d+)?%)\s+([\d.]+)\s*$`)
	// invoiceAmountLineRe 匹配发票「金额行」。
	invoiceAmountLineRe = regexp.MustCompile(
		`^¥([\d.]+)\s+(.+?)\s+(\S+)\s+¥([\d.]+)\s+(\d{8})\s+(.+?)\s+¥([\d.]+)\s*$`)
	// invoiceCompactLineRe 匹配 docreader 新输出的「单行紧凑」格式：号码段与
	// 金额段合并为同一行（旧模板为两行，PDF 文本层按行锚定）。分组布局 =
	// 号码段 1..14（与 invoiceHeadLineRe 一致）+ 金额段 15..21
	// （15=¥金额 16=大写 17=开票人 18=¥价税合计 19=通行日期止 20=购买方名称 21=¥税额）。
	invoiceCompactLineRe = regexp.MustCompile(
		`^(\d{20})\s+(\d{4})年(\d{1,2})月(\d{1,2})日\s+([0-9A-Z]{15,20})\s+(.+?)([0-9A-Z]{15,20})\s+\*([^*]*)\*通行费\s+(\S+)\s+(\S+)\s+(\d{8})\s+([\d.]+)\s+(\d+(?:\.\d+)?%)\s+([\d.]+)\s+¥([\d.]+)\s+(.+?)\s+(\S+)\s+¥([\d.]+)\s+(\d{8})\s+(.+?)\s+¥([\d.]+)\s*$`)
)

// cleanInvoiceTemplateNoise 逐行清洗电子票据文本中的模板噪音，返回有效行。
// 噪音来源：IDE 本地路径水印（localhost:63342...）、markdown 图片引用、
// 空表单模板标签（购销方信息/项目列/价税合计占位等）。
func cleanInvoiceTemplateNoise(content string) []string {
	noiseLines := map[string]struct{}{
		"开票日期：": {}, "购": {}, "买": {}, "方": {}, "信": {}, "息": {}, "名称：": {},
		"统一社会信用代码/纳税人识别号：": {}, "销": {}, "售": {},
		"项目名称 车牌号 车辆类型 通行日期起 通行日期止 金额 税率/征收率 税额": {},
		"合 计": {}, "价税合计（大写） （小写）": {}, "备": {}, "注": {}, "开票人:": {},
	}
	var out []string
	for _, line := range strings.Split(content, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if strings.Contains(line, "localhost:63342") || strings.HasPrefix(line, "![") {
			continue
		}
		if _, noise := noiseLines[line]; noise {
			continue
		}
		out = append(out, line)
	}
	return out
}

// parsePercentToFloat 将 "3%" / "9%" 解析为 0.03 / 0.09；解析失败返回 nil。
func parsePercentToFloat(s string) *float64 {
	s = strings.TrimSuffix(strings.TrimSpace(s), "%")
	f, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return nil
	}
	f = f / 100
	return &f
}

// parseAmountToFloat 解析金额字符串；解析失败返回 nil。
func parseAmountToFloat(s string) *float64 {
	f, err := strconv.ParseFloat(strings.TrimSpace(s), 64)
	if err != nil {
		return nil
	}
	return &f
}

// invoiceHeadStartRe 锚定号码行起始（20 位发票号 + 开票日期）。长销售方名称
// 会被 PDF 文本层折断到后续行，因此起始识别不要求整行完整，完整字段由
// ExtractInvoicesByLineRules 跨行合并后再用 invoiceHeadLineRe 解析。
var invoiceHeadStartRe = regexp.MustCompile(`^\d{20}\s+\d{4}年\d{1,2}月\d{1,2}日(?:\s|$)`)

// headJoinMaxLines 限制号码行跨行合并最多向下吞并的行数，防止失控吞掉后续发票。
const headJoinMaxLines = 6

// lineHead / lineAmt 携带物理行号，供「物理窗口 + 金额锚点」配对使用。
type lineHead struct {
	m         []string
	startLine int // 起始行（含）
	endLine   int // 结束行（含，跨行合并后可能大于 startLine）
}

type lineAmt struct {
	m        []string
	line     int
	consumed bool
}

// cjkSpaceRe 匹配两个中文字符之间的空白。PDF 文本层会在词内断行（如长公司名
// 「…公路运营管理一分公司」在「管」后折断），跨行合并时引入的空格对中文词内
// 断点属于伪空格，需要剔除；正常字段间空格两侧不会都是中文。
var cjkSpaceRe = regexp.MustCompile(`(\p{Han})\s+(\p{Han})`)

// joinCJKWords 消除中文字符之间因 PDF 断行产生的伪空格（循环处理连续断点）。
func joinCJKWords(s string) string {
	for {
		next := cjkSpaceRe.ReplaceAllString(s, "$1$2")
		if next == s {
			return s
		}
		s = next
	}
}

// buildInvoiceFromHead 用号码行捕获组构造发票（号码行本身已含金额/税率/税额/
// 车牌/车型/通行日期起/购销方税号），价税合计等金额行字段留待配对后补充。
// 明细行 items 携带完整通行费字段（plate_no/vehicle_type/travel_from/amount/
// tax_rate/tax_amount），供详情抽屉按分类子列自适应回显。
func buildInvoiceFromHead(m []string) InvoiceExtractionItem {
	// 日期补零统一为 YYYY-MM-DD（m[2]=年 m[3]=月 m[4]=日），避免 "2026-1-5" 导致字符串排序错序
	year, _ := strconv.Atoi(m[2])
	month, _ := strconv.Atoi(m[3])
	day, _ := strconv.Atoi(m[4])
	plate := strings.TrimSpace(m[9])
	vehicleType := strings.TrimSpace(m[10])
	passStart := strings.TrimSpace(m[11])
	amount := parseAmountToFloat(m[12])
	taxRate := parsePercentToFloat(m[13])
	tax := parseAmountToFloat(m[14])
	inv := InvoiceExtractionItem{
		InvoiceNo:   m[1],
		InvoiceDate: fmt.Sprintf("%04d-%02d-%02d", year, month, day),
		InvoiceType: "普通发票", // 通行费电子发票均为增值税普通发票
		SellerName:  joinCJKWords(strings.TrimSpace(m[6])),
		SellerTaxNo: m[7],
		BuyerTaxNo:  m[5],
		Category:    "通行费发票", // 与上传分类名一致，供列表「细分分类」筛选精准命中
		Amount:      amount,
		Tax:         tax,
		TaxRate:     taxRate,
		Remark:      fmt.Sprintf("车牌号：%s；通行日期起：%s", plate, passStart),
	}
	// 车牌号写入动态字段扩展桶：行规则路径不经过 normalizeRuleFieldKeys（那是 LLM
	// JSON 输出的清洗路径），这里与 LLM 路径的口径对齐——自定义分类字段（如通行费
	// 发票「车牌号」）以分类 subs 的中文名作为 key 落入 fields 桶，前端列表/编辑
	// 抽屉的动态列才能读到底层数据（否则车牌号只存在于 remark，独立列恒为空）。
	if plate != "" {
		inv.Fields = map[string]any{"车牌号": plate}
	}
	if it := strings.TrimSpace(m[8]); it != "" {
		line := InvoiceExtractionLine{Name: it, Amount: amount, TaxRate: taxRate, TaxAmt: tax}
		extra := map[string]any{}
		if plate != "" {
			extra["plate_no"] = plate
		}
		if vehicleType != "" {
			extra["vehicle_type"] = vehicleType
		}
		if passStart != "" {
			extra["travel_from"] = passStart
		}
		if len(extra) > 0 {
			line.Extra = extra
		}
		inv.Items = []InvoiceExtractionLine{line}
	}
	return inv
}

// fillInvoiceFromAmt 用金额行捕获组补充价税合计/购买方名称/开票人/通行日期止，
// 并以金额行的金额/税额为准（与号码行互相校验）。plate/passStart 来自号码行。
func fillInvoiceFromAmt(inv *InvoiceExtractionItem, m []string, plate, passStart string) {
	inv.Issuer = m[3]
	inv.BuyerName = strings.TrimSpace(m[6])
	inv.TotalAmount = parseAmountToFloat(m[4])
	if m[1] != "" {
		inv.Amount = parseAmountToFloat(m[1])
	}
	if m[7] != "" {
		inv.Tax = parseAmountToFloat(m[7])
	}
	passEnd := strings.TrimSpace(m[5])
	if passEnd != "" {
		inv.Remark = fmt.Sprintf("车牌号：%s；通行日期起：%s；通行日期止：%s", plate, passStart, passEnd)
		// 明细行补通行日期止（号码行构造时已有车牌/车型/通行起）
		if len(inv.Items) > 0 {
			if inv.Items[0].Extra == nil {
				inv.Items[0].Extra = map[string]any{}
			}
			inv.Items[0].Extra["travel_to"] = passEnd
		}
	}
	// 号码行缺失时（孤立金额行兜底路径不调用本函数，直接构造）plate 可能为空；
	// 兜底写入车牌号到 fields 桶，保持与 buildInvoiceFromHead 口径一致。
	if p := strings.TrimSpace(plate); p != "" {
		if inv.Fields == nil {
			inv.Fields = map[string]any{"车牌号": p}
		} else if _, ok := inv.Fields["车牌号"]; !ok {
			inv.Fields["车牌号"] = p
		}
	}
}

// ExtractInvoicesByLineRules 按「号码行+金额行」固定格式从电子票据文本中
// 提取全部发票。返回 (result, true) 表示规则命中（invoices 非空）；返回
// (nil, false) 表示未命中该格式，调用方应回退模型提取。
//
// 解析为流式两遍扫描，每张发票的数据物理隔离，杜绝串行错位：
//  1. 号码行支持跨行合并（PDF 文本层会在长销售方名称处断行，整行正则会漏页）；
//  2. 金额行按六元组去重（分块 overlap 会让同一金额行在相邻 chunk 各出现一次）；
//  3. 配对以「物理窗口内金额相等」为锚点，不再用两个独立数组的下标配对；
//  4. 有金额行无号码行时输出部分发票兜底，保证一张不漏。
func ExtractInvoicesByLineRules(content string) (*InvoiceExtractionResult, bool) {
	if strings.TrimSpace(content) == "" {
		return nil, false
	}
	lines := cleanInvoiceTemplateNoise(content)

	// 单行紧凑格式优先（docreader 新输出：号码段 + 金额段合并为同一行）。
	// 识别特征：行首 20 位发票号 + 开票日期 + 双税号 + *通行费 + 内嵌 ¥金额段。
	// 命中则 100% 确定性命中，无需 LLM 兜底；未命中再回退旧「两行式」逻辑，
	// 保证旧模板文件不受影响。
	var compactInvoices []InvoiceExtractionItem
	compactSeen := make(map[string]struct{})
	for _, ln := range lines {
		m := invoiceCompactLineRe.FindStringSubmatch(ln)
		if m == nil {
			continue
		}
		inv := buildInvoiceFromHead(m) // m[1..14] 布局与 invoiceHeadLineRe 一致
		// 金额段补充（15=¥金额 17=开票人 18=¥价税合计 19=通行日期止 20=购买方名称 21=¥税额）
		inv.Issuer = m[17]
		inv.BuyerName = strings.TrimSpace(m[20])
		inv.TotalAmount = parseAmountToFloat(m[18])
		if v := strings.TrimSpace(m[15]); v != "" {
			inv.Amount = parseAmountToFloat(v)
		}
		if v := strings.TrimSpace(m[21]); v != "" {
			inv.Tax = parseAmountToFloat(v)
		}
		if end := strings.TrimSpace(m[19]); end != "" {
			inv.Remark = fmt.Sprintf("车牌号：%s；通行日期起：%s；通行日期止：%s", m[9], m[11], end)
			// 明细行补通行日期止（号码段构造时已有车牌/车型/通行起）
			if len(inv.Items) > 0 {
				if inv.Items[0].Extra == nil {
					inv.Items[0].Extra = map[string]any{}
				}
				inv.Items[0].Extra["travel_to"] = end
			}
		}
		// chunk overlap 去重：发票号/车牌/通行起止/金额/税额六元组身份键。
		key := strings.Join([]string{m[1], m[9], m[11], m[19], m[12], m[14]}, "|")
		if _, dup := compactSeen[key]; dup {
			continue
		}
		compactSeen[key] = struct{}{}
		compactInvoices = append(compactInvoices, inv)
	}
	if len(compactInvoices) > 0 {
		return &InvoiceExtractionResult{Kind: "invoice", Invoices: compactInvoices}, true
	}

	var heads []lineHead
	var amts []lineAmt
	amtSeen := make(map[string]struct{})
	for i := 0; i < len(lines); i++ {
		ln := lines[i]
		if invoiceHeadStartRe.MatchString(ln) {
			// 跨行合并：从起始行向下累积（最多 headJoinMaxLines 行），每合并
			// 一行就尝试完整匹配，成功后消费这些行。
			joined := ln
			m := invoiceHeadLineRe.FindStringSubmatch(joined)
			j := i
			for m == nil && j-i < headJoinMaxLines && j+1 < len(lines) {
				next := lines[j+1]
				// 不跨越下一张发票的号码行或金额行
				if invoiceHeadStartRe.MatchString(next) || invoiceAmountLineRe.MatchString(next) {
					break
				}
				j++
				joined += " " + strings.TrimSpace(next)
				m = invoiceHeadLineRe.FindStringSubmatch(joined)
			}
			if m != nil {
				heads = append(heads, lineHead{m: m, startLine: i, endLine: j})
				i = j
				continue
			}
			// 合并失败：起始行只是巧合的 20 位数字噪音，不消费后续行，继续扫描
		}
		if am := invoiceAmountLineRe.FindStringSubmatch(ln); am != nil {
			// 分块 overlap 去重：重叠产生的金额行完全相同，用金额/开票人/价税
			// 合计/通行日期止/购买方/税额六元组作为身份键。
			key := strings.Join([]string{am[1], am[3], am[4], am[5], am[6], am[7]}, "|")
			if _, dup := amtSeen[key]; !dup {
				amtSeen[key] = struct{}{}
				amts = append(amts, lineAmt{m: am, line: i})
			}
		}
	}
	if len(heads) == 0 {
		return nil, false
	}

	res := &InvoiceExtractionResult{Kind: "invoice"}
	for hi, h := range heads {
		inv := buildInvoiceFromHead(h.m)
		// 物理窗口：本发票号码行结束 ~ 下一张发票号码行起始之间。
		windowEnd := len(lines)
		if hi+1 < len(heads) {
			windowEnd = heads[hi+1].startLine
		}
		var matched *lineAmt
		for ai := range amts {
			a := &amts[ai]
			if a.consumed || a.line < h.endLine || a.line > windowEnd {
				continue
			}
			if a.m[1] == h.m[12] { // 金额锚点：金额行不含税金额 == 号码行金额
				matched = a
				break
			}
		}
		// 窗口内未命中（物理顺序异常的防御）→ 全局按金额锚点兜底
		if matched == nil {
			for ai := range amts {
				a := &amts[ai]
				if !a.consumed && a.m[1] == h.m[12] {
					matched = a
					break
				}
			}
		}
		if matched != nil {
			fillInvoiceFromAmt(&inv, matched.m, h.m[9], h.m[11])
			matched.consumed = true
		}
		res.Invoices = append(res.Invoices, inv)
	}
	// 孤立金额行兜底：号码行缺失/无法识别时，金额行仍代表一张真实发票，
	// 输出部分发票（金额/价税合计/购买方/开票人有值），绝不因号码行失配而漏页。
	for ai := range amts {
		a := &amts[ai]
		if a.consumed {
			continue
		}
		amount := parseAmountToFloat(a.m[1])
		tax := parseAmountToFloat(a.m[7])
		inv := InvoiceExtractionItem{
			InvoiceType: "普通发票",
			Category:    "通行费发票",
			Issuer:      a.m[3],
			BuyerName:   strings.TrimSpace(a.m[6]),
			Amount:      amount,
			TotalAmount: parseAmountToFloat(a.m[4]),
			Tax:         tax,
			Remark:      "通行日期止：" + a.m[5],
		}
		// 明细行补一条通行费占位（金额/税额有值），保证详情抽屉明细区有行可编辑回显。
		if amount != nil {
			inv.Items = []InvoiceExtractionLine{{Name: "通行费", Amount: amount, TaxAmt: tax}}
		}
		res.Invoices = append(res.Invoices, inv)
		a.consumed = true
	}
	return res, true
}

// ExtractInvoicesByLineRulesFromChunks 将 text/OCR chunks 按页序拼接后执行
// 规则提取。返回 (result, true) 表示规则命中；否则 (nil, false)。
func ExtractInvoicesByLineRulesFromChunks(chunks []*types.Chunk) (*InvoiceExtractionResult, bool) {
	src := BuildExtractSourceText(chunks)
	if strings.TrimSpace(src.Content) == "" {
		return nil, false
	}
	res, ok := ExtractInvoicesByLineRules(src.Content)
	if ok && res != nil {
		// 规则按出现顺序产出，用发票号在原文中的位置反查物理页码。
		AssignPhysicalPages(src, res.Invoices)
	}
	return res, ok
}

// ============ 规则提取（Markdown 表格模板，invoice2.html 渲染） ============
//
// 新版 docreader 对电子票据汇总单按 HTML 模板（invoice2.html）渲染后，文本层
// 输出为 Markdown 表格（而非旧的纯文本「号码行 + ¥金额行」）：
//
//	发票号码：<20位> 通行费电子发票（普通发票） 开票日期：<日期>
//	购 销 买 名称：<买方> 售 名称：<卖方> 方 方
//	|||<买方税号>|||||<卖方税号>||
//	|项目名称|车牌号|车辆类型|通行日期起||通行日期止|金额|税率/征收率|税额|
//	|<项目>|<车牌>|<车型>|<通行起>||<通行止>|<金额>|<税率>|<税额>|
//
// 该模板下中文名称/大写金额常因 PDF 嵌入字体缺少 ToUnicode 而乱码，但税号、
// 车牌、通行日期、金额、税率、税额均为 ASCII，可 100% 确定性提取。

var (
	// mdTaxRowRe 匹配「税号行」：|||<买方税号>|||||<卖方税号>||
	mdTaxRowRe = regexp.MustCompile(
		`^\|\|\|([0-9A-Z]{15,20})\|\|\|\|\|([0-9A-Z]{15,20})\|\|\s*$`)
	// mdDataRowRe 匹配每张发票的表格「数据行」（表头行因通行起位置非 8 位
	// 数字而天然被排除）：
	// |项目|车牌|车型|通行起||通行止|金额|税率|税额|
	mdDataRowRe = regexp.MustCompile(
		`^\|([^|]*)\|([^|]*)\|([^|]*)\|(\d{8})\|\|(\d{8})\|([\d.]+)\|(\d+(?:\.\d+)?%)\|([\d.]+)\|\s*$`)
	// mdInvoiceNoRe 抓取「发票号码：<20位>」；汇总单通常仅首张渲染号码。
	mdInvoiceNoRe = regexp.MustCompile(`发票号码[：:]\s*(\d{20})`)
	// mdIssuerRe 抓取开票人（仅当不含乱码替换字符时采用）。
	mdIssuerRe = regexp.MustCompile(`开票人\s*[:：]\s*(\S+)`)
)

// mdDateFromCompact 将 8 位紧凑日期（20260902）转为 YYYY-MM-DD；非法返回空。
func mdDateFromCompact(s string) string {
	s = strings.TrimSpace(s)
	if len(s) != 8 {
		return ""
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return ""
		}
	}
	return fmt.Sprintf("%s-%s-%s", s[:4], s[4:6], s[6:8])
}

// mdCleanText 去除 PDF 文本层乱码替换字符并裁剪；若结果含替换字符或为空，
// 返回空串，表示该字段在文本层不可用。
func mdCleanText(s string) string {
	s = strings.TrimSpace(s)
	if s == "" || strings.ContainsRune(s, '\ufffd') {
		return ""
	}
	return s
}

// ExtractInvoicesByMarkdownTableRules 按 Markdown 表格模板从电子票据文本中
// 提取全部发票。税号行总在其数据行之前（可能跨 chunk：税号行在 chunk 末尾、
// 数据行在下一 chunk 开头），逐行扫描时以「最近一个税号行」配对其后第一个
// 数据行。返回 (result, true) 表示命中（数据行非空）；否则 (nil, false)。
//
// docHint 为来源 knowledge 短标识，用于为缺失发票号生成全局唯一占位，
// 避免 Normalize 按发票号去重时跨文件冲突。
func ExtractInvoicesByMarkdownTableRules(content, docHint string) (*InvoiceExtractionResult, bool) {
	if strings.TrimSpace(content) == "" {
		return nil, false
	}
	// 预收集全部发票号码（按出现顺序），通常仅首张有。
	var headNos []string
	for _, m := range mdInvoiceNoRe.FindAllStringSubmatch(content, -1) {
		headNos = append(headNos, m[1])
	}

	var (
		invoices  []InvoiceExtractionItem
		seen      = make(map[string]struct{})
		buyerTax  string
		sellerTax string
	)
	for _, raw := range strings.Split(content, "\n") {
		ln := strings.TrimSpace(raw)
		if ln == "" {
			continue
		}
		if tx := mdTaxRowRe.FindStringSubmatch(ln); tx != nil {
			buyerTax = tx[1]
			sellerTax = tx[2]
			continue
		}
		d := mdDataRowRe.FindStringSubmatch(ln)
		if d == nil {
			continue
		}
		plate := mdCleanText(d[2])
		vehicleType := mdCleanText(d[3])
		passStart := d[4]
		passEnd := d[5]
		amount := parseAmountToFloat(d[6])
		taxRate := parsePercentToFloat(d[7])
		tax := parseAmountToFloat(d[8])
		// 身份键去重（防 chunk overlap 重复数据行）。
		ident := strings.Join([]string{plate, passStart, passEnd, d[6], d[8]}, "|")
		if _, dup := seen[ident]; dup {
			continue
		}
		seen[ident] = struct{}{}

		idx := len(invoices) + 1
		// 发票号：取预收集号码的第 idx 个，缺失则生成唯一占位。
		no := ""
		if idx <= len(headNos) {
			no = headNos[idx-1]
		}
		if no == "" {
			no = fmt.Sprintf("TMP-%s-%02d", docHint, idx)
		}
		// 开票日期在该模板下常乱码，用通行日期起兜底。
		date := mdDateFromCompact(passStart)
		// 价税合计 = 金额 + 税额（小写价税合计在文本层乱码）。
		var total *float64
		if amount != nil && tax != nil {
			t := *amount + *tax
			total = &t
		}
		// 开票人：仅在不含乱码时采用。
		issuer := ""
		if im := mdIssuerRe.FindStringSubmatch(ln); im != nil {
			issuer = mdCleanText(im[1])
		}
		remark := fmt.Sprintf("车牌号：%s；通行日期起：%s；通行日期止：%s", plate, passStart, passEnd)

		inv := InvoiceExtractionItem{
			InvoiceNo:   no,
			InvoiceDate: date,
			InvoiceType: "普通发票", // 通行费电子发票均为增值税普通发票
			Category:    "通行费发票",
			BuyerTaxNo:  buyerTax,
			SellerTaxNo: sellerTax,
			Amount:      amount,
			Tax:         tax,
			TaxRate:     taxRate,
			TotalAmount: total,
			Issuer:      issuer,
			Remark:      remark,
		}
		if plate != "" {
			inv.Fields = map[string]any{"车牌号": plate}
		}
		// 明细行携带完整通行费字段（项目名称/车牌号/车辆类型/通行日期起止/金额/税率/税额），
		// 供详情抽屉按分类子列自适应回显；车牌号同时保留 fields 桶兼容列表动态列。
		line := InvoiceExtractionLine{Name: "通行费", Amount: amount, TaxRate: taxRate, TaxAmt: tax}
		extra := map[string]any{}
		if plate != "" {
			extra["plate_no"] = plate
		}
		if vehicleType != "" {
			extra["vehicle_type"] = vehicleType
		}
		if passStart != "" {
			extra["travel_from"] = passStart
		}
		if passEnd != "" {
			extra["travel_to"] = passEnd
		}
		if len(extra) > 0 {
			line.Extra = extra
		}
		inv.Items = []InvoiceExtractionLine{line}
		invoices = append(invoices, inv)
	}

	if len(invoices) == 0 {
		return nil, false
	}
	return &InvoiceExtractionResult{Kind: "invoice", Invoices: invoices}, true
}

// ExtractInvoicesByMarkdownTableRulesFromChunks 将 text/OCR chunks 按页序
// 拼接后执行 Markdown 表格规则提取。
func ExtractInvoicesByMarkdownTableRulesFromChunks(chunks []*types.Chunk, docHint string) (*InvoiceExtractionResult, bool) {
	src := BuildExtractSourceText(chunks)
	if strings.TrimSpace(src.Content) == "" {
		return nil, false
	}
	res, ok := ExtractInvoicesByMarkdownTableRules(src.Content, docHint)
	if ok && res != nil {
		AssignPhysicalPages(src, res.Invoices)
	}
	return res, ok
}

// ---- 扁平格式确定性覆盖层 ----
//
// 背景：LLM 对"票面上并排的多个数字串"判断不可靠——实测把『机器编号
// 499098302394』当成了 invoice_no，而真正的『发票号码 64869484』就在同页。
// 该层不改动 LLM 的语义字段（购销方/地址/开户行等），只用票面明确标签做
// 确定性覆盖：发票号码 + 明细数据行里的车牌号/车辆类型/通行日期起止。

var (
	// flatInvoiceNoLabelRe 只认明确标签，不含『机器编号』『校验码』。
	flatInvoiceNoLabelRe = regexp.MustCompile(`发票号码\s*[:：]\s*(\d{6,20})`)
	// flatItemRowRe 匹配明细数据行（docreader 输出的固定结构）：
	//   *经营租赁*通行费 渝C87567 货车 20251024 20251024 93.32 9% 8.40
	//   └项目名称        └车牌   └车型 └通行起  └通行止 └金额 └税率 └税额
	flatItemRowRe = regexp.MustCompile(
		`(\*[^\s]+\*\S*)\s+([京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-Za-z0-9]{4,8})\s+(\S{1,8})\s+(\d{8})\s+(\d{8})\s+([\d.]+)\s+(\d+(?:\.\d+)?%)\s+([\d.]+)`)
)

// OverlayDeterministicInvoiceFields 用文本中的确定性信息覆盖 LLM 结果的易错字段：
//   - invoice_no：只取『发票号码』标签值，杜绝误取机器编号/校验码；
//   - invoice_no 清洗：拒绝中文文件名/中文票据描述词（真机第 91 行曾被填成
//     「通行费电子票据汇总单(发票).pdf」）；
//   - items 子列：车牌号 / 车辆类型 / 通行日期起止（票面数据行结构固定）。
//
// 覆盖条件（保守）：文本识别出的张数与结果张数**完全相等**才按序覆盖；否则一律
// 不动——张数不一致时按序对齐必然错位，宁可让用户复核，也不能把 A 票的号码写到
// B 票上（历史上踩过"张冠李戴"）。返回覆盖的张数。
//
// 无论是否发生号码覆盖，都会执行发票号清洗 + 金额数学反算（确定性后处理，
// 零 token），保证「文件名不会变成票号」「只有合计的票能补出金额/税率」。
func OverlayDeterministicInvoiceFields(res *InvoiceExtractionResult, chunks []*types.Chunk, fileName string) int {
	if res == nil || res.Kind == "not_invoice" || len(res.Invoices) == 0 {
		return 0
	}
	src := BuildExtractSourceText(chunks)
	full := src.Content
	// 物理页码与「张数是否对齐」无关：按发票号在原文中的位置逐张回填，
	// 即使下面因张数不一致而跳过号码覆盖，页码仍然是可信的。
	AssignPhysicalPages(src, res.Invoices)

	// 数学反算（确定性后处理，零 token）：在号码覆盖判定**之前**执行 ——
	// 它只按票内已有的 amount/tax/total 推导缺失项，不涉及跨票对齐，
	// 因此没有「张冠李戴」风险，且对 count-mismatch 提前返回的路径同样有益
	// （LLM 路径常见的「只有价税合计」半残票靠它补齐金额/税率）。
	for i := range res.Invoices {
		backfillInvoiceMath(&res.Invoices[i], invoiceTaxExemptEvidence(&res.Invoices[i], full))
		// 金额自洽守卫：明细行折扣前 vs 合计行折扣后会破坏 amount+tax==total，
		// 以价税合计为锚按税率反推（真机 26507000000067486566）。
		reconcileInvoiceAmounts(&res.Invoices[i])
		// 四元强校验（第 27 轮）：税率必须由「金额 × 标准档 == 税额」验证。
		// 放在覆盖层里而不是只放落库前，是因为规则路径也会经过这里 ——
		// 一条规则调用就能把「3% 标成 9% 档」的票当场纠回来。
		ReconcileInvoiceFinancials(&res.Invoices[i])
		// 购销方归一 + 原文兜底：LLM 与规则都可能把购销方写反/写成同名
		// （PDF 竖排标签被打散时尤为常见），这里用确定性守卫纠正；
		// 某一侧缺失时用票面原文补齐，已有正确值不被覆盖。
		reconcileInvoiceParties(&res.Invoices[i], full)
	}

	nos := flatInvoiceNoLabelRe.FindAllStringSubmatch(full, -1)
	if len(nos) != len(res.Invoices) {
		return 0
	}
	// 明细行覆盖必须**按物理页码配对**（第 27 轮根因修复）。
	//
	// 旧实现：rows := flatItemRowRe.FindAllStringSubmatch(full) 然后 rows[i] -> invoices[i]。
	// 它假设「全文明细行数 == 发票数且顺序一一对应」，只对**纯扁平版式**成立。
	// 真机 19 页汇总单里只有第 12、14 页的明细能被扁平正则命中（其余页是一格一列
	// 的 HTML 表格），于是 rows[0]=第 12 页的 2.62、rows[1]=第 14 页的 6.45 被写进了
	// 第 1、2 张票 —— 列表金额是 198.09，浮窗/抽屉明细却是 6.45 的串页事故。
	//
	// 新规则：每行按其在原文中的字节偏移反查物理页码，只回填给**同页**的发票；
	// 同页出现两行以上视为歧义（可能一页两票），一律不动。无页码信息时退回
	// 「行数 == 发票数」的严格 1:1，绝不按下标硬套。
	rows := flatItemRowRe.FindAllStringSubmatch(full, -1)
	rowIdx := flatItemRowRe.FindAllStringSubmatchIndex(full, -1)
	// 只有「页码能区分发票」时才按页配对：19 页 19 票 = P1..P19，一页一票。
	// 纯扁平版式（无 locator、靠票面页眉推页码）常把多张票推成同一页，此时
	// 页码无法区分发票，退回「行数 == 发票数」的严格 1:1（下面 cases）。
	usePagePairing := invoicePagesDistinct(res.Invoices)
	rowByPage := map[int]int{}
	ambiguousPage := map[int]bool{}
	if usePagePairing {
		for i, loc := range rowIdx {
			page := src.PageAt(loc[0])
			if page <= 0 {
				continue
			}
			if _, dup := rowByPage[page]; dup {
				ambiguousPage[page] = true
				continue
			}
			rowByPage[page] = i
		}
	}
	oneToOne := len(rows) == len(res.Invoices)
	overlaid := 0
	for i := range res.Invoices {
		res.Invoices[i].InvoiceNo = strings.TrimSpace(nos[i][1])
		overlaid++
		var row *[]string
		switch {
		case usePagePairing:
			page := invoicePageOf(&res.Invoices[i])
			if idx, ok := rowByPage[page]; ok && !ambiguousPage[page] {
				row = &rows[idx]
			}
		case oneToOne:
			row = &rows[i]
		}
		if row == nil {
			continue
		}
		// 已有明细且自洽时不覆盖：覆盖层的职责是「补缺」，不是「重写已正确的值」。
		if len(res.Invoices[i].Items) > 0 && !InvoiceItemsAmountMismatch(&res.Invoices[i]) {
			continue
		}
		applyFlatItemRow(&res.Invoices[i], *row)
	}
	// 用每页原文重建明细：把上面「不敢覆盖」的空缺按页内唯一数据行补齐，
	// 同时纠正在旧版本里已经被写串的明细（幂等，已一致则不写）。
	ReconcileInvoiceItemsWithSource(res.Invoices, src)
	// 票号清洗只作用于**已按序覆盖后**的号码：count 不一致时按上面的约定
	// 一律不动任何字段（防止把 A 票的号码写到 B 票上），那条路径连清洗也不做，
	// 由 InvoiceRuleResultIncomplete 判「缺票号」回退 LLM 补提。
	if n := sanitizeInvoiceNo(res.Invoices, fileName, full); n > 0 {
		res.ExtractIssues = append(res.ExtractIssues, NewExtractInvoiceNoSanitizedIssue(n))
	}
	return overlaid
}

// applyFlatItemRow 把数据行回填到明细行（m 见 flatItemRowRe 的分组）。
func applyFlatItemRow(inv *InvoiceExtractionItem, m []string) {
	if inv == nil || len(m) < 9 {
		return
	}
	if len(inv.Items) == 0 {
		inv.Items = []InvoiceExtractionLine{{}}
	}
	line := &inv.Items[0]
	if line.Extra == nil {
		line.Extra = map[string]any{}
	}
	if v := strings.TrimSpace(m[1]); v != "" {
		line.Name = v
	}
	line.Extra["plate_no"] = strings.TrimSpace(m[2])
	line.Extra["vehicle_type"] = strings.TrimSpace(m[3])
	if v := mdDateFromCompact(m[4]); v != "" {
		line.Extra["travel_from"] = v
	}
	if v := mdDateFromCompact(m[5]); v != "" {
		line.Extra["travel_to"] = v
	}
	if v := parseAmountToFloat(m[6]); v != nil {
		line.Amount = v
	}
	if v := parsePercentToFloat(m[7]); v != nil {
		line.TaxRate = v
	}
	if v := parseAmountToFloat(m[8]); v != nil {
		line.TaxAmt = v
	}
}

// flatSegmentAnchorRe 票段锚点：docreader 对每张票都会输出「发票代码: X」，
// 以此为界把一个 chunk 里的多张票切成独立段，避免跨票串号。
var flatSegmentAnchorRe = regexp.MustCompile(`发票代码\s*[:：]\s*(\d{10,12})`)

// flatInvoiceNoAnchorRe 是**数电发票**（无「发票代码」）的分段锚点。
//
// 为什么必须补这个锚点（第 116.5 轮真机事故）：
//   数电发票（全面数字化电子发票）自 2021 年起取消了「发票代码」，票面只有
//   「发票号码」。而 `ExtractInvoicesByFlatLayout` 原来只用「发票代码」切段，
//   于是这类文档 `FindAllStringSubmatchIndex` 返回 0 次 → 整条确定性规则失配
//   → 回退 LLM → 该版式下 LLM 漏提票号（实测 `中国电信电话费20250806.pdf`
//   价税合计 892.80、开票人曾永勤，票号恒为 `--`）。
//
// 安全边界：只在**全文完全没有「发票代码」**时才启用本锚点。含代码的旧版式
// 继续走代码锚点，行为零变化 —— 避免「发票号码」偶然出现在说明文字里造成误切段。
var flatInvoiceNoAnchorRe = regexp.MustCompile(`发票号码\s*[:：]\s*(\d{6,20})`)

// flatDateLineRe 抓取「开票日期: 2025年11月04日」。
var flatDateLineRe = regexp.MustCompile(`开票日期\s*[:：]\s*(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日`)

// flatTitleRe 抓取票种标题（docreader 用 markdown 高亮包裹，如
// `# <u>重庆增值税电子普通发票</u>`）。
var flatTitleRe = regexp.MustCompile(`<u>\s*([^<]+?)\s*</u>`)

// ExtractInvoicesByFlatLayout 从 docreader 票据文本中**确定性**解析全部发票，
// 不依赖大模型。返回 (result, true) 表示命中该格式。
//
// 为什么需要它：LLM 在"每张票 8 个子列 × 多张"的输出量下极不稳定（实测 16 页
// 票据即使缩到 8 chunk/批仍会触发 5 分钟超时），且会把『机器编号』当成发票号。
// 该格式的票面结构固定（号码/代码/日期独立成行、明细行字段顺序固定），
// 正则可以 100% 命中，毫秒级完成。
//
// 命中判据：至少解析出 1 张且**每张都有明确发票号码**；号码缺失的段直接跳过
// （宁可漏也不猜——票面上并排的机器编号/校验码极易被误当号码）。
func ExtractInvoicesByFlatLayout(content string) (*InvoiceExtractionResult, bool) {
	if strings.TrimSpace(content) == "" {
		return nil, false
	}
	// 分段锚点：优先「发票代码」（含代码的旧版式），
	// 全文无代码时才回退到「发票号码」（数电发票，第 116.5 轮）。
	locs := flatSegmentAnchorRe.FindAllStringSubmatchIndex(content, -1)
	if len(locs) == 0 {
		locs = flatInvoiceNoAnchorRe.FindAllStringSubmatchIndex(content, -1)
	}
	if len(locs) == 0 {
		return nil, false
	}
	invs := make([]InvoiceExtractionItem, 0, len(locs))
	for i, loc := range locs {
		start := loc[0]
		end := len(content)
		if i+1 < len(locs) {
			end = locs[i+1][0]
		}
		seg := content[start:end]
		inv, ok := parseFlatInvoiceSegment(seg)
		if !ok {
			continue
		}
		inv.Page = len(invs) + 1
		invs = append(invs, inv)
	}
	if len(invs) == 0 {
		return nil, false
	}
	return &InvoiceExtractionResult{Kind: "invoice", Invoices: invs}, true
}

// parseFlatInvoiceSegment 解析单张票段。返回 false 表示该段缺少发票号码（不可靠）。
func parseFlatInvoiceSegment(seg string) (InvoiceExtractionItem, bool) {
	var inv InvoiceExtractionItem
	if m := flatInvoiceNoLabelRe.FindStringSubmatch(seg); len(m) > 1 {
		inv.InvoiceNo = strings.TrimSpace(m[1])
	}
	if inv.InvoiceNo == "" {
		return inv, false
	}
	if m := flatSegmentAnchorRe.FindStringSubmatch(seg); len(m) > 1 {
		inv.InvoiceCode = strings.TrimSpace(m[1])
	}
	if m := flatDateLineRe.FindStringSubmatch(seg); len(m) > 3 {
		inv.InvoiceDate = mdDateFromCompact(fmt.Sprintf("%s%02d%02d",
			m[1], atoiOrZero(m[2]), atoiOrZero(m[3])))
	}
	if m := flatTitleRe.FindStringSubmatch(seg); len(m) > 1 {
		inv.InvoiceType = NormalizeInvoiceTypeFromTicket(strings.TrimSpace(m[1]))
	}
	// 明细行：一张通行费票通常只有一个通行区间。
	// 优先级：HTML「标签+数值同格」（MinerU API）→ 纯文本布局（docreader）
	// → HTML「一格一值」（老 OCR 引擎），前者与列序解耦，最稳。
	if labels, ok := htmlItemRowByLabels(seg); ok {
		applyHTMLItemLabels(&inv, labels)
	} else if m := flatItemRowRe.FindStringSubmatch(seg); len(m) > 8 {
		applyFlatItemRow(&inv, m)
	} else if vals := htmlTableDataRow(seg); len(vals) > 0 {
		applyHTMLItemRow(&inv, vals)
	}
	if len(inv.Items) > 0 {
		line := inv.Items[0]
		if line.Amount != nil {
			inv.Amount = line.Amount
		}
		if line.TaxAmt != nil {
			inv.Tax = line.TaxAmt
		}
		// 税率此前漏回填：明细行解析出 TaxRate 但发票级 tax_rate 恒为 nil，
		// 列表「税率」列因此全空（实测 27 张通行费票无一例外）。
		if line.TaxRate != nil {
			inv.TaxRate = line.TaxRate
		}
		if inv.Amount != nil && inv.Tax != nil {
			total := *inv.Amount + *inv.Tax
			inv.TotalAmount = &total
		}
	}
	// 价税合计以票面「(小写) ¥101.72」为准（比按明细相加更可靠，能覆盖汇总口径）。
	if m := flatHTMLTotalRe.FindStringSubmatch(seg); len(m) > 1 {
		if v := parseAmountToFloat(strings.ReplaceAll(m[1], ",", "")); v != nil {
			inv.TotalAmount = v
		}
	}
	// 购销方 / 开票人（HTML 单元格内的固定标签）
	applyFlatParties(&inv, seg)
	return inv, true
}

// atoiOrZero 解析小整数（年月日），非法返回 0。
func atoiOrZero(s string) int {
	n := 0
	for _, r := range strings.TrimSpace(s) {
		if r < '0' || r > '9' {
			return 0
		}
		n = n*10 + int(r-'0')
	}
	return n
}

// ExtractInvoicesByFlatLayoutFromChunks 拼接文本类 chunk 后按扁平布局规则解析。
// chunk 边界可能切开单张票，但按顺序拼接后内容连续，按「发票代码」切段即可复原。
func ExtractInvoicesByFlatLayoutFromChunks(chunks []*types.Chunk) (*InvoiceExtractionResult, bool) {
	src := BuildExtractSourceText(chunks)
	if strings.TrimSpace(src.Content) == "" {
		return nil, false
	}
	res, ok := ExtractInvoicesByFlatLayout(src.Content)
	if ok && res != nil {
		AssignPhysicalPages(src, res.Invoices)
	}
	return res, ok
}

// ---- HTML 表格行解析（OCR 解析引擎的输出格式） ----
//
// paddleocr_vl_cloud 输出的票面是标准 HTML 表格：
//
//	<tr><td>…通行费</td><td>渝C87567</td><td>货车</td><td>20251024</td><td>20251024</td>
//	    <td>93.32</td><td>9%</td><td>8.40</td></tr>
//
// 与纯文本布局（docreader）字段顺序一致，但分隔符不同，需要单独解析。
var (
	flatHTMLTrRe = regexp.MustCompile(`(?is)<tr[^>]*>(.*?)</tr>`)
	flatHTMLTdRe = regexp.MustCompile(`(?is)<td[^>]*>(.*?)</td>`)
	// flatHTMLTotalRe 抓价税合计小写金额：<td colspan=7>…(小写) ¥101.72</td>
	flatHTMLTotalRe = regexp.MustCompile(`(?is)小写\D{0,4}([\d,]+(?:\.\d+)?)`)
)

// stripHTMLTags 去掉内联标签与实体，保留可见文本。
func stripHTMLTags(s string) string {
	s = regexp.MustCompile(`(?is)<[^>]+>`).ReplaceAllString(s, "")
	s = strings.NewReplacer("&lt;", "<", "&gt;", ">", "&amp;", "&", "&quot;", `"`, "&nbsp;", " ").Replace(s)
	return strings.TrimSpace(s)
}

// plateLike 判断是否像车牌（省份简称开头的 6~8 位）。
func plateLike(s string) bool {
	const prov = "京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼"
	r := []rune(s)
	if len(r) < 6 || len(r) > 9 {
		return false
	}
	return strings.ContainsRune(prov, r[0])
}

// isCompact8Date 判断 8 位紧凑日期。
func isCompact8Date(s string) bool {
	if len(s) != 8 {
		return false
	}
	for _, c := range s {
		if c < '0' || c > '9' {
			return false
		}
	}
	return true
}

// htmlTableDataRow 从票段中找出明细数据行（项目/车牌/车型/通行起/通行止/金额/税率/税额）。
// 仅适用于「一格一值」的表格；MinerU 输出的「标签+数值同格」走 htmlItemRowByLabels。
func htmlTableDataRow(seg string) []string {
	for _, tr := range flatHTMLTrRe.FindAllStringSubmatch(seg, -1) {
		cells := flatHTMLTdRe.FindAllStringSubmatch(tr[1], -1)
		if len(cells) < 8 {
			continue
		}
		vals := make([]string, 0, len(cells))
		for _, c := range cells {
			vals = append(vals, stripHTMLTags(c[1]))
		}
		// 数据行特征：第 2 列像车牌、第 4/5 列是 8 位日期。
		if plateLike(vals[1]) && isCompact8Date(vals[3]) && isCompact8Date(vals[4]) {
			return vals
		}
	}
	return nil
}

// MinerU 明细行是「标签 + 数值」合并进同一个单元格：
//
//	<td>车牌号渝C12345</td><td>类型货车</td><td>通行日期起20250505</td>
//	<td>通行日期止20250528</td><td>金额234.25</td><td>税率3%</td><td>税额7.03</td>
//
// 位置式解析（htmlTableDataRow 要求纯车牌/纯日期）会全部失配 → 明细行为空 →
// 金额/税率/税额丢失、只剩价税合计。这里改为**按标签取值**，与列序解耦，
// 同时兼容「金额158.51¥158.51」「税额14.27¥14.27」这类重复数值。
// 每个标签都**锚定单元格开头**：MinerU 把它们各自放进独立 <td>，
// 锚定可避免「类型货车通行日期起…」这种跨标签贪婪吞字。
var (
	htmlLabelPlateRe  = regexp.MustCompile(`^\s*车\s*牌\s*号\s*[:：]?\s*(.+?)\s*$`)
	htmlLabelVehRe    = regexp.MustCompile(`^\s*类\s*型\s*[:：]?\s*(.+?)\s*$`)
	htmlLabelFromRe   = regexp.MustCompile(`^\s*通\s*行\s*日\s*期\s*起\s*[:：]?\s*(\d{8})`)
	htmlLabelToRe     = regexp.MustCompile(`^\s*通\s*行\s*日\s*期\s*止\s*[:：]?\s*(\d{8})`)
	htmlLabelAmountRe = regexp.MustCompile(`^\s*金\s*额\s*[:：]?\s*[¥￥]?\s*([\d,]+(?:\.\d+)?)`)
	htmlLabelRateRe   = regexp.MustCompile(`^\s*税\s*率\s*[:：]?\s*(\d+(?:\.\d+)?)\s*%`)
	htmlLabelTaxRe    = regexp.MustCompile(`^\s*税\s*额\s*[:：]?\s*[¥￥]?\s*([\d,]+(?:\.\d+)?)`)
	// 明细行里的项目名前缀与合并进来的「合计」字样
	htmlItemNamePrefixRe = regexp.MustCompile(`^\s*项\s*目\s*名\s*称\s*[:：]?\s*`)
	htmlItemNameTotalRe  = regexp.MustCompile(`\s*合\s*计\s*$`)
)

// htmlItemLabelValues 是标签驱动的明细行取值结果（空串表示该标签未出现）。
type htmlItemLabelValues struct {
	Name    string
	Plate   string
	Vehicle string
	From    string
	To      string
	Amount  string
	Rate    string
	Tax     string
}

// htmlItemRowByLabels 在票段中定位明细行并按标签取值。
// 命中判据：同一 <tr> 内同时出现车牌与「通行日期起」，且至少出现金额或税额之一。
// 逐**单元格**匹配标签，避免跨格贪婪吞字。
func htmlItemRowByLabels(seg string) (htmlItemLabelValues, bool) {
	// 表头多标签格拆分（MinerU colspan 表头）：不拆的话表头 5 格 / 数据 8 格
	// 永远对不齐，车牌/金额/税率/税额全漏提。幂等，普通表格原样返回。
	seg = splitMultiLabelHeaderCells(seg)
	for _, tr := range flatHTMLTrRe.FindAllStringSubmatch(seg, -1) {
		var cells []string
		for _, c := range flatHTMLTdRe.FindAllStringSubmatch(tr[1], -1) {
			cells = append(cells, stripHTMLTags(c[1]))
		}
		if len(cells) == 0 {
			continue
		}
		var vals htmlItemLabelValues
		for _, cell := range cells {
			if vals.Plate == "" {
				vals.Plate = firstSub(htmlLabelPlateRe, cell)
			}
			if vals.Vehicle == "" {
				vals.Vehicle = firstSub(htmlLabelVehRe, cell)
			}
			if vals.From == "" {
				vals.From = firstSub(htmlLabelFromRe, cell)
			}
			if vals.To == "" {
				vals.To = firstSub(htmlLabelToRe, cell)
			}
			if vals.Amount == "" {
				vals.Amount = firstSub(htmlLabelAmountRe, cell)
			}
			if vals.Rate == "" {
				vals.Rate = firstSub(htmlLabelRateRe, cell)
			}
			if vals.Tax == "" {
				vals.Tax = firstSub(htmlLabelTaxRe, cell)
			}
		}
		if vals.Plate == "" || vals.From == "" || (vals.Amount == "" && vals.Tax == "") {
			continue
		}
		// 项目名：取该行第一个非空单元格（MinerU 把「项目名称」标签与商品名、
		// 甚至「合计」一起塞进这一格）。
		for _, cell := range cells {
			if strings.TrimSpace(cell) == "" {
				continue
			}
			name := htmlItemNamePrefixRe.ReplaceAllString(cell, "")
			name = htmlItemNameTotalRe.ReplaceAllString(name, "")
			vals.Name = strings.TrimSpace(name)
			break
		}
		return vals, true
	}
	return htmlItemLabelValues{}, false
}

// applyHTMLItemLabels 把标签驱动解析出的明细行回填到发票。
func applyHTMLItemLabels(inv *InvoiceExtractionItem, vals htmlItemLabelValues) {
	if inv == nil {
		return
	}
	if len(inv.Items) == 0 {
		inv.Items = []InvoiceExtractionLine{{}}
	}
	line := &inv.Items[0]
	if line.Extra == nil {
		line.Extra = map[string]any{}
	}
	if vals.Name != "" {
		line.Name = strings.TrimSpace(strings.NewReplacer("^", "", "{{*}}", "*", " $", "", "$", "").Replace(vals.Name))
	}
	if vals.Plate != "" {
		line.Extra["plate_no"] = vals.Plate
		// 车牌同时写入发票级 fields，供列表动态列直接读取
		if inv.Fields == nil {
			inv.Fields = map[string]any{}
		}
		if _, exists := inv.Fields["plate_no"]; !exists {
			inv.Fields["plate_no"] = vals.Plate
		}
	}
	if vals.Vehicle != "" {
		line.Extra["vehicle_type"] = vals.Vehicle
	}
	if v := mdDateFromCompact(vals.From); v != "" {
		line.Extra["travel_from"] = v
	}
	if v := mdDateFromCompact(vals.To); v != "" {
		line.Extra["travel_to"] = v
	}
	if v := parseAmountToFloat(strings.ReplaceAll(vals.Amount, ",", "")); v != nil {
		line.Amount = v
	}
	if v := parsePercentToFloat(vals.Rate); v != nil {
		line.TaxRate = v
	}
	if v := parseAmountToFloat(strings.ReplaceAll(vals.Tax, ",", "")); v != nil {
		line.TaxAmt = v
	}
}

// applyHTMLItemRow 把 HTML 表格数据行回填到明细行。
// vals = [项目, 车牌, 车型, 通行起, 通行止, 金额, 税率, 税额]
func applyHTMLItemRow(inv *InvoiceExtractionItem, vals []string) {
	if inv == nil || len(vals) < 8 {
		return
	}
	if len(inv.Items) == 0 {
		inv.Items = []InvoiceExtractionLine{{}}
	}
	line := &inv.Items[0]
	if line.Extra == nil {
		line.Extra = map[string]any{}
	}
	// 项目名里 OCR 会带入 ^ {{*}} 之类的标记，清洗为「*经营租赁*通行费」。
	name := strings.NewReplacer("^", "", "{{*}}", "*", " $", "", "$", "").Replace(vals[0])
	line.Name = strings.TrimSpace(name)
	line.Extra["plate_no"] = vals[1]
	line.Extra["vehicle_type"] = vals[2]
	if v := mdDateFromCompact(vals[3]); v != "" {
		line.Extra["travel_from"] = v
	}
	if v := mdDateFromCompact(vals[4]); v != "" {
		line.Extra["travel_to"] = v
	}
	if v := parseAmountToFloat(strings.TrimSpace(vals[5])); v != nil {
		line.Amount = v
	}
	// 税率/税额：免税票的税率列字面写「不征税/免税/零税率」，税额列往往是 OCR
	// 乱码。这类票税额本来就应为 0 —— 留空会让列表显示「-」，与「未提取到」混淆。
	rateStr := strings.TrimSpace(vals[6])
	if v := parsePercentToFloat(rateStr); v != nil {
		line.TaxRate = v
	} else if taxExemptRe.MatchString(rateStr) {
		zero := 0.0
		line.TaxRate = &zero
	}
	taxStr := strings.TrimSpace(vals[7])
	if v := parseAmountToFloat(taxStr); v != nil {
		line.TaxAmt = v
	} else if taxExemptRe.MatchString(taxStr) || (line.TaxRate != nil && *line.TaxRate == 0) {
		zero := 0.0
		line.TaxAmt = &zero
	}
}

// 购销方单元格：<td>购买方</td><td colspan=3>名 称：X\n纳税人识别号：Y\n地 址、电 话：Z\n开户行及账号：W</td>
//
// MinerU API 的两处差异（实测 27 张通行费票）：
//  1. 标签内可能夹空格：「购 买 方」「销 售 方」「名 称」「纳 税 人 识 别 号」；
//  2. 一个单元格内**没有任何换行**，四个字段首尾相连：
//     名 称:X纳税人识别号:Y地址、电话:Z开户行及账号:W
//     因此名称不能用 [^\n\\]+ 直接吃到行尾，必须在下一个标签处收住。
var (
	flatPartyCellRe = regexp.MustCompile(`(?is)<td>\s*(购\s*买\s*方|销\s*售\s*方)\s*</td>\s*<td[^>]*>(.*?)</td>`)
	// 名称：非贪婪吃到下一个标签（纳税人识别号 / 地址电话 / 开户行账号）或串尾
	flatNameLikeRe  = regexp.MustCompile(`名\s*称\s*[:：]\s*(.+?)(?:纳\s*税\s*人\s*识\s*别\s*号|地\s*址|开\s*户\s*行|$)`)
	flatTaxNoLikeRe = regexp.MustCompile(`纳\s*税\s*人\s*识\s*别\s*号\s*[:：]\s*([0-9A-Z]{15,20})`)
	flatAddrPhoneRe = regexp.MustCompile(`地\s*址、\s*电\s*话\s*[:：]\s*(.+?)(?:开\s*户\s*行|$)`)
	flatBankAcctRe  = regexp.MustCompile(`开\s*户\s*行\s*及\s*账\s*号\s*[:：]\s*(.+?)$`)
	flatIssuerCell  = regexp.MustCompile(`开票人\s*[:：]\s*([^\s<\\]+)`)
	flatPhoneTailRe = regexp.MustCompile(`\s*((?:\d{3,4}-\d{7,8}(?:-\d{1,6})?)|(?:1\d{10}))\s*$`)
	flatAcctTailRe  = regexp.MustCompile(`\s*(\d{10,25})\s*$`)
	// taxExemptRe 免税/不征税标记：命中即视为税率 0%、税额 0
	taxExemptRe = regexp.MustCompile(`不征税|免税|零税率|不征收`)
)

// cleanLiteralEscapes 清掉 MinerU 偶尔输出的**字面量**转义序列（`\n` `\t` `\r`）。
// 这些不是真换行，而是两个字符，会污染「购销方名称」等字段（实测出现
// 「重庆通渝科技有限公司\n」）。真换行不在处理范围。
func cleanLiteralEscapes(s string) string {
	for _, esc := range []string{`\r\n`, `\r`, `\n`, `\t`, `\\`} {
		s = strings.ReplaceAll(s, esc, " ")
	}
	return strings.TrimSpace(strings.Join(strings.Fields(s), " "))
}

// firstSub 返回第一个捕获组（无匹配返回空串）。
func firstSub(re *regexp.Regexp, s string) string {
	if m := re.FindStringSubmatch(s); len(m) > 1 {
		return strings.TrimSpace(m[1])
	}
	return ""
}

// splitTrailing 把「正文 + 尾部电话/账号」拆开（地址电话、开户行账号共用）。
func splitTrailing(s string, tail *regexp.Regexp) (head, tailVal string) {
	s = strings.TrimSpace(s)
	if m := tail.FindStringSubmatch(s); len(m) > 1 {
		return strings.TrimSpace(strings.TrimSuffix(s, m[0])), m[1]
	}
	return s, ""
}

// applyFlatParties 回填购买方/销售方/开票人。OCR 与 docreader 的 HTML 表格里，
// 购销方信息集中在单元格内按「名 称 / 纳税人识别号 / 地 址、电 话 / 开户行及账号」
// 四行排列，可用固定标签确定性解析。
func applyFlatParties(inv *InvoiceExtractionItem, seg string) {
	if inv == nil {
		return
	}
	for _, m := range flatPartyCellRe.FindAllStringSubmatch(seg, -1) {
		body := m[2]
		name := cleanLiteralEscapes(firstSub(flatNameLikeRe, body))
		taxNo := firstSub(flatTaxNoLikeRe, body)
		addr, phone := splitTrailing(cleanLiteralEscapes(firstSub(flatAddrPhoneRe, body)), flatPhoneTailRe)
		bank, account := splitTrailing(cleanLiteralEscapes(firstSub(flatBankAcctRe, body)), flatAcctTailRe)
		// 标签可能带空格（「购 买 方」），先归一再去空格判断方向
		if strings.Contains(strings.ReplaceAll(m[1], " ", ""), "购买") {
			inv.BuyerName, inv.BuyerTaxNo = name, taxNo
			inv.BuyerAddr, inv.BuyerPhone = addr, phone
			inv.BuyerBank, inv.BuyerAcct = bank, account
		} else {
			inv.SellerName, inv.SellerTaxNo = name, taxNo
			inv.SellerAddr, inv.SellerPhone = addr, phone
			inv.SellerBank, inv.SellerAcct = bank, account
		}
	}
	if inv.Issuer == "" {
		inv.Issuer = firstSub(flatIssuerCell, seg)
	}
}
