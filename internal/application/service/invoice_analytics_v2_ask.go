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
	Question       string               `json:"question"`
	SuggestedTitle string               `json:"suggested_title"`
	AnswerSummary  string               `json:"answer_summary"`
	Source         string               `json:"source"` // ai | rule
	WidgetSpec     types.BlueprintWidget `json:"widget_spec"`
	WidgetData     *AnalyticsWidgetData  `json:"widget_data"`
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

	scope := s.resolveScope(ctx, scopeKey)
	profile := s.ProfileScope(ctx, kbID, tenantID, scope, req.Year)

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
		WidgetSpec:     spec,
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
	out := fmt.Sprintf("%s共 %d 期有数据，%s合计 %.2f 元；最高为 %s（%.2f 元），最低为 %s（%.2f 元）。",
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
	return fmt.Sprintf("共 %d 个对象，%s合计 %.2f 元；「%s」最高（%.2f 元，占 %.1f%%）。",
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
	return fmt.Sprintf("共 %d 行，%s合计 %.2f 元。", len(rows), unit, sum)
}

// safePct 计算百分比（分母为 0 时返回 0，绝不产生 NaN）。
func safePct(part, total float64) float64 {
	if total <= 0 {
		return 0
	}
	return analyticsRound(part/total*100)
}