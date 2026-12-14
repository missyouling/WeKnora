// 智能分析引擎：AI 问数（自然语言 → 受约束积木 → 100% 库内聚合）（第 117-C 轮）。
//
// ============================ 铁律：AI 定方案、SQL 算真账 ============================
//
// 本文件**绝不**把发票明细喂给大模型，也**绝不**让大模型算钱。分工是：
//
//	① 大模型只做一件事：把中文问题翻译成一个**受约束的 WidgetSpec**
//	   （6 种积木类型 + 白名单维度 + 粒度），产出 `source=ai`；
//	② LLM 未配置 / 超时 / 输出不合规时，用**确定性关键词路由**兜底，
//	   产出 `source=rule` —— 这是可用性底线，不是降级彩蛋；
//	③ 真正的数字一律由 117-A 的库内聚合引擎（`buildWidgetData`）算出来；
//	④ 结论（answer_summary）只描述已经算出来的数字，不做二次推算。
//
// 因此即便 LLM 完全不可用，这个接口也 100% 有结果、且每个数字都可对账。
package service

import (
	"context"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
)

// AnalyticsAskRequest 是 POST /analytics/ask 的请求体。
type AnalyticsAskRequest struct {
	ScopeKey          string   `json:"scope_key"`
	Question          string   `json:"question"`
	Granularity       string   `json:"granularity"`
	Year              int      `json:"year"`
	Basis             string   `json:"basis"`
	ExcludeCategories []string `json:"exclude_categories"`
}

// AnalyticsAskResult 是 POST /analytics/ask 的响应体。
type AnalyticsAskResult struct {
	Question       string                `json:"question"`
	SuggestedTitle string                `json:"suggested_title"`
	AnswerSummary  string                `json:"answer_summary"`
	Source         string                `json:"source"` // ai | rule | guard
	// Supported=false 表示「问题与发票分析无关」，此时 WidgetSpec 为零值、
	// WidgetData 为 null，前端只展示引导提示，绝不画图。
	Supported  bool                  `json:"supported"`
	WidgetSpec *types.BlueprintWidget `json:"widget_spec"`
	WidgetData *AnalyticsWidgetData   `json:"widget_data"`
}

// AnalyticsQuestionPlanner 是「自然语言 → 积木」的最小接口（可选注入）。
//
// 与 blueprintPlanner 同策略：用接口而不是直接依赖 LLM 客户端，
// 单测可以注入假实现，LLM 未配置时天然为 nil → 直接走规则路由。
type AnalyticsQuestionPlanner interface {
	PlanQuestion(
		ctx context.Context, profile AnalyticsScopeProfile, question string,
	) (spec *types.BlueprintWidget, title string, err error)
}

// SetQuestionPlanner 注入问数规划器（nil 表示只用规则路由）。
func (s *InvoiceAnalyticsService) SetQuestionPlanner(p AnalyticsQuestionPlanner) {
	if s != nil {
		s.questionPlanner = p
	}
}

// askSpecTimeout 是 LLM 规划的单次超时：问数要「点了就有反馈」，
// 12s 足够一次结构化输出；超时立刻回落规则路由。
const askSpecTimeout = 12 * time.Second

// AskAnalytics 执行一次「问数」：规划 → 聚合 → 结论。
//
// 注意这里**不调用 QueryAnalytics**：那条路径会额外算指标条与异常清单
// （多 2 条 SQL、多 800 行明细），而问数只需要一个积木的数据。
// 直接调 `buildWidgetData` 即可，既省时又不引入无关失败点。
func (s *InvoiceAnalyticsService) AskAnalytics(
	ctx context.Context, kbID string, tenantID uint64, req AnalyticsAskRequest,
) *AnalyticsAskResult {
	req.Granularity = normalizeGranularity(req.Granularity)
	if req.Year <= 0 {
		req.Year = currentYear()
	}
	if req.Basis != "amount" {
		req.Basis = "total"
	}
	question := strings.TrimSpace(req.Question)
	scopeKey := strings.TrimSpace(req.ScopeKey)
	if scopeKey == "" {
		scopeKey = scopeKeyModuleAll
	}

	// ① 无关意图门禁（第 117-B4 轮）。
	//
	// 旧实现对任何输入都兜底画图：用户输入「你好」也会得到一张全年趋势图，
	// 看起来像「它听懂了」，实际是模板。这不是体验问题 —— 它让人误以为
	// 问数理解了自己的问题，从而把模板数字当成答案。
	if !isAnalyticsQuestion(question) {
		return &AnalyticsAskResult{
			Question:       question,
			SuggestedTitle: "",
			AnswerSummary:  askUnsupportedHint,
			Source:         "guard",
			Supported:      false,
		}
	}

	scope := s.resolveScope(ctx, scopeKey)
	profile := s.ProfileScope(ctx, kbID, tenantID, scope, req.Year)

	// ② 精准期间问答（第 117-B4 轮）。
	//
	// 「办公费5月份费用税费一共是多少」这类问题问的是**某期间的三项金额**，
	// 不是「画一张图」。旧实现一律走规则路由生成分期图，结论是
	// 「按月共 12 期有数据，价税合计合计 XXX 元」—— 既答非所问，又有重字。
	// 这里先尝试把它解析成「分类 + 期间 + 指标」，命中就直接给精确答复。
	if exact, ok := s.answerPeriodFact(ctx, kbID, tenantID, scope, profile, question, req); ok {
		return exact
	}

	specPtr, title, source := s.planAskSpec(ctx, profile, question, req.Granularity)
	// 不管来源是 ai 还是 rule，都必须过同一套结构校验：
	// 类型/维度白名单 + 槽位 + topN —— 校验不过就退回「分期同比」这个万能积木。
	spec := *normalizeAskSpec(specPtr, profile)
	if title == "" {
		title = askTitleOf(spec)
	}

	cardCats := s.scopeCardCategories(ctx, scope)
	qreq := AnalyticsQueryRequest{
		ScopeKey: scope.Key, Granularity: req.Granularity, Year: req.Year,
		Basis: req.Basis, ComparePrevYear: true,
		ExcludeCategories: req.ExcludeCategories,
	}
	data, ok := s.buildWidgetData(ctx, kbID, tenantID, scope, cardCats, qreq, spec)
	if !ok {
		// 聚合失败（例如维度在该视角下没有数据）→ 退到分期同比再算一次。
		// 「问数」返回空图比返回一张趋势图更糟：用户会以为数据丢了。
		spec = *normalizeAskSpec(&types.BlueprintWidget{
			ID: "w_ask_period", Type: types.WidgetTypePeriodCompare,
		}, profile)
		title = askTitleOf(spec)
		data, _ = s.buildWidgetData(ctx, kbID, tenantID, scope, cardCats, qreq, spec)
	}

	res := &AnalyticsAskResult{
		Question:       question,
		SuggestedTitle: title,
		Source:         source,
		Supported:      true,
		WidgetSpec:     &spec,
	}
	res.WidgetData = &data
	res.AnswerSummary = askAnswerSummary(spec, data, profile, req.Granularity, req.Basis)
	return res
}

// planAskSpec 先试 LLM，再回落规则。返回 (spec, title, source)。
func (s *InvoiceAnalyticsService) planAskSpec(
	ctx context.Context, profile AnalyticsScopeProfile, question, granularity string,
) (*types.BlueprintWidget, string, string) {
	if strings.TrimSpace(question) == "" {
		// 空问题不调 LLM：直接给该视角最有信息量的默认积木。
		spec := RuleWidgetSpecForQuestion("", profile, granularity)
		return &spec, "", types.BlueprintSourceRule
	}
	if s.questionPlanner != nil {
		callCtx, cancel := context.WithTimeout(ctx, askSpecTimeout)
		defer cancel()
		spec, title, err := s.questionPlanner.PlanQuestion(callCtx, profile, question)
		if err == nil && spec != nil {
			if clean := normalizeAskSpec(spec, profile); clean.Type != "" {
				return clean, title, types.BlueprintSourceAI
			}
			logger.Warnf(ctx, "[analytics-ask] AI spec rejected by validator (scope=%s), falling back to rule",
				profile.ScopeKey)
		} else if err != nil {
			logger.Warnf(ctx, "[analytics-ask] AI planning failed (scope=%s): %v, falling back to rule",
				profile.ScopeKey, err)
		}
	}
	spec := RuleWidgetSpecForQuestion(question, profile, granularity)
	return &spec, "", types.BlueprintSourceRule
}

// normalizeAskSpec 是问数积木的白名单校验器。
//
// 与蓝图校验器同源（`validateDimension` + 允许类型枚举），区别是：
//   · 问数只产出**一个**积木，槽位固定为 primary_12（前端把它放进临时卡片）；
//   · 类型非法直接返回零值（Type==""），调用方据此判定「不可用」并回落。
func normalizeAskSpec(in *types.BlueprintWidget, profile AnalyticsScopeProfile) *types.BlueprintWidget {
	if in == nil {
		return &types.BlueprintWidget{}
	}
	allowedFields := make(map[string]struct{}, len(profile.Fields)+4)
	for _, f := range profile.Fields {
		allowedFields[f] = struct{}{}
	}
	for _, f := range []string{"category", "seller_name", "plate_no", "tax_rate"} {
		allowedFields[f] = struct{}{}
	}
	switch in.Type {
	case types.WidgetTypePeriodCompare, types.WidgetTypeMultiSeries, types.WidgetTypeDualAxis,
		types.WidgetTypeDimensionRank, types.WidgetTypeBreakdownDonut, types.WidgetTypeLinkedTable:
	default:
		return &types.BlueprintWidget{}
	}
	if dim := strings.TrimSpace(in.Dimension); dim != "" {
		if _, ok := validateDimension(dim, allowedFields); !ok {
			return &types.BlueprintWidget{}
		}
	}
	if strings.TrimSpace(in.ID) == "" {
		in.ID = "w_ask_" + string(in.Type)
	}
	in.Slot = types.SlotPrimary12
	if in.TopN <= 0 {
		in.TopN = 5
	}
	if in.TopN > 20 {
		in.TopN = 20
	}
	if in.Type == types.WidgetTypeLinkedTable {
		if in.TableMode == "" {
			in.TableMode = "period"
		}
	} else {
		in.TableMode = ""
	}
	if in.Type == types.WidgetTypeDualAxis {
		if in.DualAxis == nil {
			in.DualAxis = &types.DualAxisSpec{LeftMetric: "total_amount", RightMetric: "quantity"}
		}
		if !profile.HasItemsQuantity && profile.HasItemsPrice {
			in.DualAxis.RightMetric = "avg_unit_price"
		}
	}
	if in.Type == types.WidgetTypeBreakdownDonut && strings.TrimSpace(in.Dimension) == "" {
		in.Dimension = "category"
	}
	if in.Type == types.WidgetTypeMultiSeries && strings.TrimSpace(in.Dimension) == "" {
		in.Dimension = "plate_no"
	}
	if in.Type == types.WidgetTypeDimensionRank && strings.TrimSpace(in.Dimension) == "" {
		in.Dimension = "seller_name"
	}
	return in
}

// 问数关键词路由表（顺序即优先级）。
//
// 为什么用「有序规则」而不是打分：中文问句里「季度」和「供应商」可能同时出现，
// 打分会出现不可预期的抖动（改动一条规则会影响另一条命中），
// 有序匹配则是可解释、可单测的 —— 谁先命中就用谁，永远同一个结果。
type askRule struct {
	keywords  []string
	typ       string
	dimension string
}

var askRules = []askRule{
	// ① 量价（最具体，容易被「金额」这种泛词抢走，所以排最前）
	{keywords: []string{"电量", "用量", "单价", "量价", "度数", "吨位", "立方"}, typ: types.WidgetTypeDualAxis},
	// ② 车牌 / 车辆
	{keywords: []string{"车牌", "车辆", "车号"}, typ: types.WidgetTypeMultiSeries, dimension: "plate_no"},
	// ③ 税率
	{keywords: []string{"税率", "税负", "进项税"}, typ: types.WidgetTypeBreakdownDonut, dimension: "tax_rate"},
	// ④ 供应商 / 集中度 / 排名
	{keywords: []string{"供应商", "销售方", "集中度", "cr5", "排名", "排行", "top", "前十", "前 5", "前5"},
		typ: types.WidgetTypeDimensionRank, dimension: "seller_name"},
	// ⑤ 构成 / 占比 / 结构
	{keywords: []string{"占比", "构成", "结构", "分布"}, typ: types.WidgetTypeBreakdownDonut, dimension: "category"},
	// ⑥ 明细清单
	{keywords: []string{"明细", "清单", "票据列表", "有哪些票"}, typ: types.WidgetTypeLinkedTable},
	// ⑦ 趋势 / 同比 / 环比（最泛，兜底）
	{keywords: []string{"趋势", "走势", "变化", "波动", "同比", "环比", "对比", "月份", "季度", "半年", "年度"},
		typ: types.WidgetTypePeriodCompare},
}

// RuleWidgetSpecForQuestion 按中文关键词确定性地选一个积木（LLM 不可用时的兜底）。
//
// 这里还负责从问题里识别**粒度词**（季度 / 半年 / 年度），因为「各季度走势」
// 与「各月走势」是同一张图的不同粒度，属于问题语义的一部分。
func RuleWidgetSpecForQuestion(
	question string, profile AnalyticsScopeProfile, granularity string,
) types.BlueprintWidget {
	q := strings.ToLower(strings.TrimSpace(question))
	gran := normalizeGranularity(granularity)
	switch {
	case strings.Contains(q, "季度") || strings.Contains(q, "按季"):
		gran = "quarter"
	case strings.Contains(q, "半年"):
		gran = "half_year"
	case strings.Contains(q, "年度") || strings.Contains(q, "按年") || strings.Contains(q, "逐年"):
		gran = "year"
	}

	for _, rule := range askRules {
		if !containsAny(q, rule.keywords) {
			continue
		}
		spec := types.BlueprintWidget{
			ID: "w_ask_" + rule.typ, Type: rule.typ, Slot: types.SlotPrimary12,
			Dimension: rule.dimension, TopN: 5, Granularity: gran,
		}
		if rule.typ == types.WidgetTypePeriodCompare {
			spec.ShowMeanLine = true
		}
		// 该视角下维度不可用（字段不存在 / 基数不足）→ 顺延到下一个规则。
		if rule.dimension != "" {
			if !dimensionUsable(spec.Dimension, profile) {
				continue
			}
		}
		if rule.typ == types.WidgetTypeDualAxis && !profile.HasItemsQuantity && !profile.HasItemsPrice {
			continue
		}
		if rule.typ == types.WidgetTypeMultiSeries && profile.PlateCardinality < 2 {
			continue
		}
		return spec
	}
	// 默认：分期同比（任何视角都有数据、信息密度最高）。
	return types.BlueprintWidget{
		ID: "w_ask_period", Type: types.WidgetTypePeriodCompare, Slot: types.SlotPrimary12,
		ShowMeanLine: true, Granularity: gran,
	}
}

// dimensionUsable 判断该维度在这个视角下是否有可用基数。
func dimensionUsable(dim string, p AnalyticsScopeProfile) bool {
	switch dim {
	case "category":
		return p.CategoryCardinality >= 2
	case "seller_name":
		return p.SellerCardinality >= 2
	case "plate_no":
		return p.PlateCardinality >= 2
	case "tax_rate":
		return true
	default:
		// 自定义字段：画像里没有基数统计，乐观放行（聚合为空时前端显示空态）。
		return true
	}
}

func containsAny(s string, keys []string) bool {
	for _, k := range keys {
		if strings.Contains(s, k) {
			return true
		}
	}
	return false
}

// askTitleOf 给积木一个贴合语义的短标题（临时卡片头部）。
func askTitleOf(spec types.BlueprintWidget) string {
	switch spec.Type {
	case types.WidgetTypeDualAxis:
		return "金额与用量双轴"
	case types.WidgetTypeMultiSeries:
		return "多对象分期走势"
	case types.WidgetTypeDimensionRank:
		if spec.Dimension == "category" {
			return "分类支出排行"
		}
		return "供应商支出排行"
	case types.WidgetTypeBreakdownDonut:
		if spec.Dimension == "tax_rate" {
			return "税率构成"
		}
		return "支出构成"
	case types.WidgetTypeLinkedTable:
		return "明细清单"
	default:
		return "分期支出与同比"
	}
}

// askAnswerSummary 把**已经算好的**数字组织成 1–2 句中文结论。
//
// 硬约束：只描述 data 里真实存在的字段，缺失就换一句话，绝不编造；
// 所有金额固定两位小数，比率固定一位，杜绝 NaN/Inf 出现在界面上。
func askAnswerSummary(
	spec types.BlueprintWidget, d AnalyticsWidgetData, p AnalyticsScopeProfile,
	granularity, basis string,
) string {
	unit := "价税合计"
	if basis == "amount" {
		unit = "不含税金额"
	}
	granLabel := map[string]string{"month": "按月", "quarter": "按季", "half_year": "按半年", "year": "按年"}[granularity]
	if granLabel == "" {
		granLabel = "按月"
	}
	switch spec.Type {
	case types.WidgetTypePeriodCompare:
		return summaryPeriod(d, unit, granLabel)
	case types.WidgetTypeDimensionRank:
		return summaryRank(d, unit)
	case types.WidgetTypeBreakdownDonut:
		return summaryBreakdown(d, unit)
	case types.WidgetTypeDualAxis:
		return summaryDual(d)
	case types.WidgetTypeMultiSeries:
		return summarySeries(d, unit)
	case types.WidgetTypeLinkedTable:
		return summaryTable(d, unit)
	}
	if p.InvoiceCount == 0 {
		return "当前视角在该年度没有有效票据。"
	}
	return fmt.Sprintf("当前视角共 %d 张有效票据，可按需切换视角或粒度继续分析。", p.InvoiceCount)
}

func summaryPeriod(d AnalyticsWidgetData, unit, granLabel string) string {
	if len(d.Current) == 0 {
		return "当前视角在该年度没有分期数据。"
	}
	var sum, peak, low float64
	peakIdx, lowIdx, active := -1, -1, 0
	low = -1
	for i, v := range d.Current {
		sum += v
		if v > 0 {
			active++
			if peakIdx < 0 || v > peak {
				peak, peakIdx = v, i
			}
			if low < 0 || v < low {
				low, lowIdx = v, i
			}
		}
	}
	if active == 0 {
		return "当前视角在该年度没有分期数据。"
	}
	label := func(i int) string {
		if i >= 0 && i < len(d.Labels) {
			return d.Labels[i]
		}
		return "—"
	}
	// 注意：unit 本身已是「价税合计」/「不含税金额」，后面不能再拼「合计」——
	// 旧实现拼成了「价税合计合计」，是本轮修掉的重字缺陷。
	out := fmt.Sprintf("%s共 %d 期有数据，%s %.2f 元；最高为 %s（%.2f 元），最低为 %s（%.2f 元）。",
		granLabel, active, unit, sum, label(peakIdx), peak, label(lowIdx), low)
	// 同期对比：仅在确实有去年同期数据时补一句（否则「同比 0%」是误导）。
	if d.Previous != nil {
		var prevSum float64
		for _, v := range d.Previous {
			prevSum += v
		}
		if prevSum > 0 {
			if pct := growthPercent(sum, prevSum); pct != nil {
				out += fmt.Sprintf("同期合计 %.2f 元，同比 %+.1f%%。", prevSum, *pct)
			}
		}
	}
	if d.MeanValue != nil && *d.MeanValue > 0 {
		out += fmt.Sprintf("期均 %.2f 元。", *d.MeanValue)
	}
	return out
}

func summaryRank(d AnalyticsWidgetData, unit string) string {
	items := d.RankItems
	if len(items) == 0 {
		return "当前视角在该维度下没有可排行的数据。"
	}
	top := items[0]
	name := top.Label
	if name == "" {
		name = top.Name
	}
	out := fmt.Sprintf("排名第一的是「%s」，%s %.2f 元，占 %.1f%%（%d 张）。",
		name, unit, top.Amount, top.Ratio, top.Count)
	if d.CR5Ratio != nil {
		out += fmt.Sprintf("前 5 名合计占比 %.1f%%。", *d.CR5Ratio)
	}
	return out
}

func summaryBreakdown(d AnalyticsWidgetData, unit string) string {
	items := d.Breakdown
	if len(items) == 0 {
		return "当前视角在该维度下没有构成数据。"
	}
	top := items[0]
	out := fmt.Sprintf("共 %d 个构成项，「%s」占比最高，为 %.1f%%（%.2f 元）。",
		len(items), top.Name, top.Ratio, top.Amount)
	if len(items) > 1 {
		second := items[1]
		out += fmt.Sprintf("其次为「%s」，占 %.1f%%。", second.Name, second.Ratio)
	}
	_ = unit
	return out
}

func summaryDual(d AnalyticsWidgetData) string {
	var amount, qty, priceWeighted float64
	var priceCount int
	for i, v := range d.Current {
		amount += v
		if i < len(d.Quantity) {
			qty += d.Quantity[i]
		}
		if i < len(d.AvgUnitPrice) && d.AvgUnitPrice[i] > 0 {
			priceWeighted += d.AvgUnitPrice[i]
			priceCount++
		}
	}
	if amount == 0 && qty == 0 {
		return "当前视角没有可用的金额与用量数据。"
	}
	out := fmt.Sprintf("金额合计 %.2f 元，用量合计 %.2f。", amount, qty)
	if priceCount > 0 {
		out += fmt.Sprintf("各期均价均值 %.2f 元。", priceWeighted/float64(priceCount))
	}
	return out
}

func summarySeries(d AnalyticsWidgetData, unit string) string {
	if len(d.Series) == 0 {
		return "当前视角没有可分组的对象数据。"
	}
	var total float64
	best, bestSum := "", -1.0
	for _, s := range d.Series {
		var sum float64
		for _, v := range s.Values {
			sum += v
		}
		total += sum
		if sum > bestSum {
			best, bestSum = s.Name, sum
		}
	}
	return fmt.Sprintf("共 %d 个对象，%s %.2f 元；「%s」最高（%.2f 元，占 %.1f%%）。",
		len(d.Series), unit, total, best, bestSum, safePct(bestSum, total))
}

func summaryTable(d AnalyticsWidgetData, unit string) string {
	rows := d.TableRows
	if len(rows) == 0 {
		return "当前视角没有可列出的明细。"
	}
	var sum float64
	for _, r := range rows {
		sum += r.Current
	}
	return fmt.Sprintf("共 %d 行，%s %.2f 元。", len(rows), unit, sum)
}

// safePct 计算百分比（分母为 0 时返回 0，绝不产生 NaN）。
func safePct(part, total float64) float64 {
	if total <= 0 {
		return 0
	}
	return analyticsRound(part/total*100)
}
// ---------------------------------------------------------------------------
// 无关意图门禁（第 117-B4 轮）
// ---------------------------------------------------------------------------

// askUnsupportedHint 是无关输入的引导文案（前端原样展示）。
const askUnsupportedHint = "当前输入与发票数据分析无关，可尝试提问：办公费5月费用和税额是多少、" +
	"对比今年各季度支出走势、查看车牌通行费排行。"

// askDomainWords 是与发票分析相关的领域词。
//
// 判据是「命中任意一个就算相关」而不是「必须包含某个固定句式」：
// 用户会用各种说法问同一件事（「税费」「税额」「进项」「税」），
// 白名单太窄会把正常问题挡掉，比放行无关问题更糟。
var askDomainWords = []string{
	// 指标
	"金额", "费用", "支出", "花销", "税", "税额", "税费", "进项", "价税", "不含税",
	"票数", "张数", "几张", "多少张", "数量", "用量", "电量", "油量", "均价", "单价",
	"占比", "比例", "同比", "环比", "排名", "排行", "top", "最高", "最低", "多少",
	// 维度
	"分类", "类别", "卡片", "供应商", "销售方", "采购方", "车牌", "车号", "税率",
	"发票", "票据", "通行费", "电费", "水费", "气费", "油费", "办公", "快递", "电话费",
	// 时间
	"月", "季", "半年", "年", "季度", "上旬", "中旬", "下旬", "今年", "去年", "本月",
	"上月", "本期", "同期", "走势", "趋势", "对比", "比较", "分布", "构成", "结构",
	// 泛分析动作
	"分析", "统计", "汇总", "合计", "总计", "一共", "总共", "明细", "清单", "查看", "列出",
}

// askGreetingWords 是纯问候 / 客套，命中即判定为无关（即使里面带了「多少」）。
var askGreetingWords = []string{
	"你好", "您好", "hi", "hello", "在吗", "在么", "谢谢", "感谢", "多谢",
	"早上好", "晚上好", "下午好", "再见", "拜拜", "你是谁", "你能做什么", "帮助", "help",
}

// isAnalyticsQuestion 判断输入是否与发票数据分析相关。
//
// 三条规则（按顺序）：
//  1. 空 / 过短（去空白后 < 2 字符）→ 无关；
//  2. 纯问候语 → 无关（哪怕句子里有「多少」，如「你好，你能做什么」）；
//  3. 不含任何领域词 → 无关；含领域词 → 相关。
//
// 纯数字 / 纯标点在第 3 条自然被拦（它们不含领域词）。
func isAnalyticsQuestion(q string) bool {
	text := strings.TrimSpace(q)
	if len([]rune(text)) < 2 {
		return false
	}
	lower := strings.ToLower(text)
	// 纯标点 / 纯数字：没有可分析的语义。
	if !hasLetterOrHan(lower) {
		return false
	}
	// 纯问候：整句（去掉标点与空白后）就是问候语之一。
	bare := strings.Map(func(r rune) rune {
		if r == ' ' || r == '\t' || strings.ContainsRune("，。！？、,.!?~～", r) {
			return -1
		}
		return r
	}, lower)
	for _, g := range askGreetingWords {
		if bare == g {
			return false
		}
	}
	// 短句且只有问候词（如「你好呀」「谢谢啦」）也判无关。
	if len([]rune(bare)) <= 6 {
		for _, g := range askGreetingWords {
			if strings.Contains(bare, g) {
				return false
			}
		}
	}
	for _, w := range askDomainWords {
		if strings.Contains(lower, w) {
			return true
		}
	}
	return false
}

// hasLetterOrHan 判断是否含汉字或字母（用于排除纯数字 / 纯标点）。
func hasLetterOrHan(s string) bool {
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') {
			return true
		}
		if r >= 0x4E00 && r <= 0x9FFF {
			return true
		}
	}
	return false
}

// ---------------------------------------------------------------------------
// 精准期间问答（第 117-B4 轮）
// ---------------------------------------------------------------------------

// askPeriodFact 是解析出的「分类 + 期间 + 指标」三元组。
type askPeriodFact struct {
	Category  string // 目标分类（空表示当前视角全部）
	Year      int
	MonthFrom int // 1~12；0 表示不限
	MonthTo   int
	WantTax   bool // 问句提到税费 / 税额
	WantCount bool // 问句提到张数
}

// answerPeriodFact 尝试把「某分类某期间的费用/税费」解析成精确答复。
//
// 命中条件（必须同时满足，否则返回 false 走常规画图路径）：
//   · 问句能解析出一个**明确的期间**（某月 / 某季 / 半年 / 某年）；
//   · 且问的是金额类指标（费用/金额/税/支出…）。
//
// 为什么必须要求「明确期间」：只有期间明确时，「直接报三项金额」才是
// 用户想要的答案；问「各月走势」时他要的是图，不是一句话。
func (s *InvoiceAnalyticsService) answerPeriodFact(
	ctx context.Context, kbID string, tenantID uint64,
	scope AnalyticsScope, profile AnalyticsScopeProfile,
	question string, req AnalyticsAskRequest,
) (*AnalyticsAskResult, bool) {
	fact, ok := parseAskPeriodFact(question, req.Year, scope.Category)
	if !ok {
		return nil, false
	}
	sum, ok := s.sumPeriodFact(ctx, kbID, tenantID, fact, req.Basis)
	if !ok {
		return nil, false
	}

	// 结论：直接回答该期间的三个金额 + 张数，不做任何推算。
	catLabel := fact.Category
	if catLabel == "" {
		catLabel = scope.Label
		if catLabel == "" {
			catLabel = "当前视角"
		}
	}
	periodLabel := formatAskPeriod(fact)
	summary := fmt.Sprintf("%s %s（共 %d 张）：不含税金额 ¥%s 元、进项税额 ¥%s 元、价税合计 ¥%s 元。",
		periodLabel, catLabel, sum.Count,
		money(sum.Amount), money(sum.Tax), money(sum.Total))
	if fact.WantCount && sum.Count == 0 {
		summary = fmt.Sprintf("%s %s 在该期间没有票据。", periodLabel, catLabel)
	}

	// 图：给该期间所在年度的分期同比图，让用户能对照看趋势。
	spec := *normalizeAskSpec(&types.BlueprintWidget{
		ID: "w_ask_period", Type: types.WidgetTypePeriodCompare,
		Slot: types.SlotPrimary12, ShowMeanLine: true,
	}, profile)
	cardCats := s.scopeCardCategories(ctx, scope)
	qreq := AnalyticsQueryRequest{
		ScopeKey: scope.Key, Granularity: "month", Year: fact.Year,
		Basis: req.Basis, ComparePrevYear: true,
		ExcludeCategories: req.ExcludeCategories,
	}
	data, hasData := s.buildWidgetData(ctx, kbID, tenantID, scope, cardCats, qreq, spec)

	title := fmt.Sprintf("%s %s", periodLabel, catLabel)
	res := &AnalyticsAskResult{
		Question:       strings.TrimSpace(question),
		SuggestedTitle: title,
		AnswerSummary:  summary,
		Source:         "rule",
		Supported:      true,
		WidgetSpec:     &spec,
	}
	if hasData {
		res.WidgetData = &data
	} else {
		res.WidgetData = &AnalyticsWidgetData{ID: spec.ID, Type: spec.Type}
	}
	return res, true
}

// askPeriodSum 是一个期间的金额汇总（全部由 SQL 算出）。
type askPeriodSum struct {
	Total  float64
	Amount float64
	Tax    float64
	Count  int
}

// sumPeriodFact 用一条 SQL 算出该期间该分类的三项金额与张数。
//
// 口径与列表/分析完全一致：同一层 flat CTE（去重后按票号）、
// 同一套分类归属 COALESCE 链、同一套金额字段（total_amount / amount / tax）。
func (s *InvoiceAnalyticsService) sumPeriodFact(
	ctx context.Context, kbID string, tenantID uint64, fact askPeriodFact, basis string,
) (askPeriodSum, bool) {
	var out askPeriodSum
	if s.db == nil || s.db.Dialector == nil || s.db.Dialector.Name() != "postgres" {
		return out, false
	}
	from := fmt.Sprintf("%d-%02d-01", fact.Year, fact.MonthFrom)
	if fact.MonthFrom <= 0 {
		from = fmt.Sprintf("%d-01-01", fact.Year)
	}
	to := fmt.Sprintf("%d-%02d-31", fact.Year, fact.MonthTo)
	if fact.MonthTo <= 0 {
		to = fmt.Sprintf("%d-12-31", fact.Year)
	}
	args := []any{kbID, tenantID, from, to}
	scopeSQL := ""
	if fact.Category != "" {
		args = append(args, fact.Category)
		scopeSQL = fmt.Sprintf(" AND COALESCE(NULLIF(k.custom_metadata->>'invoice_category',''), NULLIF(k.custom_metadata->>'fleet_cert_type',''), NULLIF(inv->>'category','')) = $%d", len(args))
	}
	sqlText := fmt.Sprintf(`
WITH flat AS (
  SELECT
    COALESCE(inv->>'invoice_no','') AS no,
    k.created_at,
    COALESCE((inv->>'total_amount')::numeric, 0) AS total_amount,
    COALESCE((inv->>'amount')::numeric, 0)       AS amount,
    COALESCE((inv->>'tax')::numeric, 0)          AS tax
  FROM knowledges k
  CROSS JOIN LATERAL jsonb_array_elements(COALESCE(k.custom_metadata->'invoices','[]'::jsonb)) inv
  WHERE k.deleted_at IS NULL
    AND k.knowledge_base_id = $1
    AND k.tenant_id = $2
    AND COALESCE(k.custom_metadata->>'kind','') = 'invoice'
    AND COALESCE(inv->>'invoice_date','') >= $3
    AND COALESCE(inv->>'invoice_date','') <= $4%s
),
d1 AS (SELECT DISTINCT ON (no) * FROM flat WHERE no <> '' ORDER BY no, created_at DESC),
dedup AS (SELECT * FROM d1 UNION ALL SELECT * FROM flat WHERE no = '')
SELECT
  COALESCE(sum(total_amount),0) AS total,
  COALESCE(sum(amount),0)       AS amount,
  COALESCE(sum(tax),0)          AS tax,
  count(*)                      AS cnt
FROM dedup`, scopeSQL)

	var row struct {
		Total  float64 `gorm:"column:total"`
		Amount float64 `gorm:"column:amount"`
		Tax    float64 `gorm:"column:tax"`
		Cnt    int     `gorm:"column:cnt"`
	}
	if err := s.db.WithContext(ctx).Raw(sqlText, args...).Scan(&row).Error; err != nil {
		return out, false
	}
	out.Total, out.Amount, out.Tax, out.Count = row.Total, row.Amount, row.Tax, row.Cnt
	return out, true
}

// parseAskPeriodFact 从中文问句解析「分类 + 期间」。
//
// 只做确定性解析（不调 LLM）：期间与分类都是有界枚举，
// 正则 + 关键词表足以覆盖「5月 / 2026年5月 / 第二季度 / 上半年 / 去年」这些说法。
func parseAskPeriodFact(q string, defaultYear int, scopeCategory string) (askPeriodFact, bool) {
	text := strings.TrimSpace(q)
	f := askPeriodFact{Year: defaultYear}

	// ---- 年份 ----
	if m := askYearRe().FindStringSubmatch(text); m != nil {
		if n, e := strconv.Atoi(m[1]); e == nil && n >= 2000 && n <= 2100 {
			f.Year = n
		}
	} else if strings.Contains(text, "去年") {
		f.Year = defaultYear - 1
	} else if strings.Contains(text, "前年") {
		f.Year = defaultYear - 2
	}

	// ---- 期间：优先显式月份，其次季度 / 半年 ----
	monthMatched := false
	if m := askMonthRe().FindStringSubmatch(text); m != nil {
		if n, e := strconv.Atoi(m[1]); e == nil && n >= 1 && n <= 12 {
			f.MonthFrom, f.MonthTo = n, n
			monthMatched = true
		}
	}
	if !monthMatched {
		if m := askQuarterRe().FindStringSubmatch(text); m != nil {
			// 两个捕获组：中文/阿拉伯数字在第 1 组，Q2 的 2 在第 2 组。
			raw := m[1]
			if raw == "" && len(m) > 2 {
				raw = m[2]
			}
			if n := cnDigitToInt(raw); n >= 1 && n <= 4 {
				f.MonthFrom, f.MonthTo = (n-1)*3+1, n*3
				monthMatched = true
			}
		} else if strings.Contains(text, "上半年") || strings.Contains(text, "前半年") {
			f.MonthFrom, f.MonthTo = 1, 6
			monthMatched = true
		} else if strings.Contains(text, "下半年") || strings.Contains(text, "后半年") {
			f.MonthFrom, f.MonthTo = 7, 12
			monthMatched = true
		}
	}
	// 必须有明确期间，否则不接管（问「走势」时要的是图）。
	if !monthMatched {
		return f, false
	}

	// ---- 指标 ----
	f.WantTax = strings.Contains(text, "税")
	f.WantCount = strings.Contains(text, "张") || strings.Contains(text, "票数")

	// ---- 分类 ----
	f.Category = scopeCategory
	if c := matchAskCategory(text); c != "" {
		f.Category = c
	}
	return f, true
}

// formatAskPeriod 生成「2026年5月」/「2026年Q2」这类期间标签。
func formatAskPeriod(f askPeriodFact) string {
	if f.MonthFrom == f.MonthTo && f.MonthFrom > 0 {
		return fmt.Sprintf("%d年%d月", f.Year, f.MonthFrom)
	}
	if f.MonthFrom == 1 && f.MonthTo == 6 {
		return fmt.Sprintf("%d年上半年", f.Year)
	}
	if f.MonthFrom == 7 && f.MonthTo == 12 {
		return fmt.Sprintf("%d年下半年", f.Year)
	}
	if f.MonthFrom > 0 && f.MonthTo > 0 && (f.MonthTo-f.MonthFrom+1)%3 == 0 {
		return fmt.Sprintf("%d年Q%d", f.Year, (f.MonthFrom-1)/3+1)
	}
	return fmt.Sprintf("%d年", f.Year)
}

// money 千分位格式化（保留 2 位）。
func money(v float64) string {
	neg := v < 0
	if neg {
		v = -v
	}
	s := fmt.Sprintf("%.2f", v)
	parts := strings.Split(s, ".")
	intPart := parts[0]
	var b strings.Builder
	for i, ch := range intPart {
		if i > 0 && (len(intPart)-i)%3 == 0 {
			b.WriteByte(',')
		}
		b.WriteRune(ch)
	}
	out := b.String() + "." + parts[1]
	if neg {
		return "-" + out
	}
	return out
}

// 期间解析用的正则（包成函数是为了避免包级 var 被误改；编译开销可忽略）。
func askYearRe() *regexp.Regexp {
	return regexp.MustCompile(`(20[0-9]{2})\s*年`)
}

// askMonthRe 匹配「5月」「05月份」「5 月」；不匹配「5月1日」这类日期（本函数只取月份）。
func askMonthRe() *regexp.Regexp {
	return regexp.MustCompile(`(?:^|[^0-9])(1[0-2]|0?[1-9])\s*月`)
}

// askQuarterRe 匹配「第2季度」「第二季度」「Q2」「二季度」。
//
// 必须同时支持阿拉伯数字与中文数字：用户写「第二季度」和「第2季度」的比例差不多，
// 只认一种会让一半的季度问句落到「无明确期间」分支、退回画图。
func askQuarterRe() *regexp.Regexp {
	return regexp.MustCompile(`(?:第\s*)?([1-4一二三四])\s*(?:季度|季)|[Qq]([1-4])`)
}

// cnDigitToInt 把「一~四」转成 1~4；其它字符返回 0。
func cnDigitToInt(s string) int {
	switch s {
	case "一":
		return 1
	case "二":
		return 2
	case "三":
		return 3
	case "四":
		return 4
	}
	if n, err := strconv.Atoi(s); err == nil {
		return n
	}
	return 0
}

// matchAskCategory 从问句里识别分类名（返回字典中的标准名，未命中返回空）。
//
// 用「包含」而不是「相等」：用户会说「办公费」「办公费的」「办公费用」。
// 返回标准名是为了让 SQL 精确匹配 custom_metadata->>'invoice_category'。
func matchAskCategory(text string) string {
	// 长名优先，避免「费」被短名抢先匹配。
	candidates := []string{
		"通行费发票", "通行费", "电费发票", "电费", "水费发票", "水费",
		"气费发票", "气费", "油费发票", "油费", "办公费", "快递费", "电话费",
		"收据类", "其它发票", "其它票据", "能耗发票",
	}
	for _, c := range candidates {
		if strings.Contains(text, c) {
			// 「通行费」→ 库里的分类名是「通行费发票」，做一次规范化。
			switch c {
			case "通行费":
				return "通行费发票"
			case "电费":
				return "电费发票"
			case "水费":
				return "水费发票"
			case "气费":
				return "气费发票"
			case "油费":
				return "油费发票"
			}
			return c
		}
	}
	return ""
}
