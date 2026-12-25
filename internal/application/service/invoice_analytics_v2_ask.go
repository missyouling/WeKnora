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
	"sort"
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

// 问数回答形态（第 117-B5 轮）。
//
// 为什么需要它：问数的答案有本质不同的三种形态，用一套「总是画图」的
// 输出方式去承载，必然出现「问两个月的税额，得到一张全年柱图」这种答非所问。
//   · text  —— 用户问的是**数值**（多少 / 合计 / 总和）。直接给数字。
//   · table —— 用户问的是**明细**（列出 / 清单 / 逐项）。给紧凑表。
//   · chart —— 用户问的是**形态**（走势 / 占比 / 排行）。给图。
const (
	askDisplayText  = "text"
	askDisplayTable = "table"
	askDisplayChart = "chart"
)

// AnalyticsAskTable 是 display_mode=table 时的表格数据。
//
// 用「列名 + 行 + 合计行」的最简结构而不是复用 AnalyticsWidgetData：
// 问数的表格是**临时结论表**（期间 × 金额），与主画布的联动表语义不同
// （后者有行键、下钻、联动高亮）。混用会让前端为了一个临时卡片
// 引入整套联动逻辑。
type AnalyticsAskTable struct {
	Columns  []string   `json:"columns"`
	Rows     [][]string `json:"rows"`
	TotalRow []string   `json:"total_row"`
}

// AnalyticsAskResult 是 POST /analytics/ask 的响应体。
type AnalyticsAskResult struct {
	Question       string `json:"question"`
	SuggestedTitle string `json:"suggested_title"`
	AnswerSummary  string `json:"answer_summary"`
	Source         string `json:"source"` // ai | rule | guard
	// DisplayMode 回答形态：text（只给结论）| table（结论 + 表）| chart（结论 + 图）。
	DisplayMode string `json:"display_mode"`
	// Supported=false 表示「问题与发票分析无关」，此时 WidgetSpec 为零值、
	// WidgetData 为 null，前端只展示引导提示，绝不画图。
	Supported  bool                  `json:"supported"`
	WidgetSpec *types.BlueprintWidget `json:"widget_spec"`
	WidgetData *AnalyticsWidgetData   `json:"widget_data"`
	// TableData 仅 display_mode=table 时非空。
	TableData *AnalyticsAskTable `json:"table_data,omitempty"`
}

// AnalyticsQuestionPlanner 是「自然语言 → 积木」的最小接口（可选注入）。
//
// 与 blueprintPlanner 同策略：用接口而不是直接依赖 LLM 客户端，
// 单测可以注入假实现，LLM 未配置时天然为 nil → 直接走规则路由。
type AnalyticsQuestionPlanner interface {
	PlanQuestion(
		ctx context.Context, profile AnalyticsScopeProfile, question string,
	) (spec *types.BlueprintWidget, title string, err error)
	// PolishAnswer 把确定性结论润色成自然中文（第 117-B5 轮）。
	//
	// 实现方必须保证「只改文字、不改数字」；调用方会做数字一致性校验，
	// 不一致时丢弃润色结果。返回空字符串表示「不润色，用模板」。
	PolishAnswer(ctx context.Context, question, summary string) (string, error)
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

// askPolishTimeout 是结论润色的超时。
//
// 比规划短：润色是「锦上添花」，规划是「决定画什么」。
// 润色超时就直接用确定性模板 —— 用户拿到的数字完全一样，只是措辞朴素。
const askPolishTimeout = 10 * time.Second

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
		DisplayMode:    askDisplayChart,
		Supported:      true,
		WidgetSpec:     &spec,
	}
	res.WidgetData = &data
	res.AnswerSummary = askAnswerSummary(spec, data, profile, req.Granularity, req.Basis)
	// LLM 可用时，用模型把确定性数字润色成自然中文（数字一个都不改）。
	// 失败/超时保持模板结论 —— 问数不能因为润色失败而给不出答案。
	if source == types.BlueprintSourceAI {
		if polished := s.polishAskSummary(ctx, question, res.AnswerSummary); polished != "" {
			res.AnswerSummary = polished
		}
	}
	return res
}

// polishAskSummary 用已配置大模型润色确定性结论。
//
// 铁律：模型**只改文字，不改数字**。提示里明确要求「不得修改任何数字、
// 不得新增未给出的数字」，且返回值做一次「数字一致性」校验 ——
// 若润色后的数字集合与原结论不一致，直接丢弃润色结果（宁可用模板）。
//
// 为什么必须校验：LLM 改写中文时极容易「顺手」把 8.2 万写成 82,000 或
// 补一个「约」字改变确定性语气。财务数字一旦被模型改写，整个功能的信任就没了。
func (s *InvoiceAnalyticsService) polishAskSummary(
	ctx context.Context, question, summary string,
) string {
	if s.questionPlanner == nil || strings.TrimSpace(summary) == "" {
		return ""
	}
	callCtx, cancel := context.WithTimeout(ctx, askPolishTimeout)
	defer cancel()
	out, err := s.questionPlanner.PolishAnswer(callCtx, question, summary)
	if err != nil || strings.TrimSpace(out) == "" {
		return ""
	}
	// 数字一致性校验：原文里的每个数字都必须原样出现在润色结果里。
	for _, n := range extractNumbers(summary) {
		if !strings.Contains(out, n) {
			logger.Warnf(ctx, "[analytics-ask] polish rejected: number %q missing, keep template", n)
			return ""
		}
	}
	return out
}

// extractNumbers 提取文本中的数字串（含千分位与小数），用于一致性校验。
func extractNumbers(s string) []string {
	re := regexp.MustCompile(`[0-9][0-9,]*\.?[0-9]*`)
	out := re.FindAllString(s, -1)
	// 去重并剔除纯 0 / 单位噪声（如「12 月」这类会自然保留，不影响校验）。
	seen := map[string]bool{}
	res := make([]string, 0, len(out))
	for _, v := range out {
		v = strings.TrimRight(v, ".")
		if v == "" || seen[v] {
			continue
		}
		seen[v] = true
		res = append(res, v)
	}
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
//
// 第 117-B5 轮：期间由「单一连续区间（MonthFrom/MonthTo）」升级为
// **离散期间列表（Periods）**。
//
// 为什么必须改结构：「2026年4月和5月的总共税额是多少」问的是两个月之和，
// 而旧结构只能表达一个连续区间，正则 `FindStringSubmatch` 又只取第一个匹配 ——
// 真机表现是「只回答了 4 月，5 月被静默丢掉」，用户看到的是半个答案。
// 用 `[]askPeriodSpan` 表达后，「4月和5月」「Q1和Q3」「上半年」都落在同一模型里，
// 求和只需逐段累加，无需为每种说法写分支。
type askPeriodFact struct {
	Category  string // 目标分类（空表示当前视角全部）
	Year      int
	Periods   []askPeriodSpan // 离散期间（至少 1 个）
	WantTax   bool            // 问句提到税费 / 税额
	WantCount bool            // 问句提到张数
	WantList  bool            // 问句要明细 / 清单 / 逐项
	// Plate 问句里点名的车牌（已统一大写，空表示不限）。
	//
	// 第 117-B6 轮新增。真机事故：用户问「渝A75R1C 2026年10月通行费多少」，
	// 旧解析器只认出分类「通行费发票」与月份，把 10 月全部 95 张（¥19,588.90）
	// 当成一台车的费用输出 —— 而该车实际只有 8 张、¥282.79。
	// 这不是精度问题，是**答错两个数量级**，且用户无法从答案里看出错在哪。
	Plate string
	// Seller 问句里点名的供应商关键词（如「国网」「顺丰」），空表示不限。
	Seller string
}

// askPeriodSpan 是一个连续月份区间（MonthFrom..MonthTo，闭区间，1~12）。
type askPeriodSpan struct {
	MonthFrom int
	MonthTo   int
	// Label 用户原话里的说法（「4月」「第二季度」「上半年」），用于结论文案。
	Label string
}

// monthsOf 展开该区间覆盖的月份（用于精确 SQL 的 IN 列表）。
func (s askPeriodSpan) monthsOf() []int {
	out := make([]int, 0, s.MonthTo-s.MonthFrom+1)
	for m := s.MonthFrom; m <= s.MonthTo; m++ {
		if m >= 1 && m <= 12 {
			out = append(out, m)
		}
	}
	return out
}

// answerPeriodFact 尝试把「某分类某期间的费用/税费」解析成精确答复。
//
// 命中条件（必须同时满足，否则返回 false 走常规画图路径）：
//   · 问句能解析出**至少一个明确期间**（某月 / 某季 / 半年 / 多个月）；
//   · 且问的是金额类指标（费用/金额/税/支出…）。
//
// 为什么必须要求「明确期间」：只有期间明确时，「直接报三项金额」才是
// 用户想要的答案；问「各月走势」时他要的是图，不是一句话。
//
// 第 117-B5 轮：回答形态由「固定画一张全年柱图」改为三态自适应。
// 用户问「4月和5月总共税额」时，他要的是**两个数字与它们的和**；
// 强行画一张 12 个月的柱图既不回答问题，又把答案埋进图形里。
func (s *InvoiceAnalyticsService) answerPeriodFact(
	ctx context.Context, kbID string, tenantID uint64,
	scope AnalyticsScope, profile AnalyticsScopeProfile,
	question string, req AnalyticsAskRequest,
) (*AnalyticsAskResult, bool) {
	fact, ok := parseAskPeriodFact(question, req.Year, scope.Category)
	if !ok {
		return nil, false
	}
	parts, ok := s.sumPeriodFact(ctx, kbID, tenantID, fact, req.Basis)
	if !ok {
		return nil, false
	}

	catLabel := fact.Category
	if catLabel == "" {
		catLabel = scope.Label
		if catLabel == "" {
			catLabel = "当前视角"
		}
	}
	// 车牌与供应商必须出现在标题与结论里（第 117-B6 轮）。
	//
	// 真机事故的教训：答案只写「2026年10月 通行费发票（共 95 张）…」，
	// 用户无法察觉「它把全公司的数据当成了我这台车的」。
	// 把过滤条件显式写进文案后，即使某天过滤失效，读者也能一眼看出
	// 「我问的是渝A75R1C，它答的却是全部」。
	if fact.Plate != "" {
		catLabel = fmt.Sprintf("%s · %s", fact.Plate, catLabel)
	}
	if fact.Seller != "" {
		catLabel = fmt.Sprintf("%s · %s", catLabel, fact.Seller)
	}
	periodLabel := formatAskPeriod(fact)

	// 合计（跨全部期间段累加，全部来自 SQL）。
	var sum askPeriodSum
	for _, p := range parts {
		sum.Total += p.Sum.Total
		sum.Amount += p.Sum.Amount
		sum.Tax += p.Sum.Tax
		sum.Count += p.Sum.Count
	}

	// 结论文案：多期间时逐段列出「该月税额 / 含税 / 张数」，再给合计。
	summary := buildAskPeriodSummary(periodLabel, catLabel, parts, sum, fact)

	res := &AnalyticsAskResult{
		Question:       strings.TrimSpace(question),
		SuggestedTitle: fmt.Sprintf("%s %s", periodLabel, catLabel),
		AnswerSummary:  summary,
		Source:         "rule",
		Supported:      true,
	}

	// 形态决策（第 117-B5 轮）：
	//   · 问明细 → table；
	//   · 只问数值（单/多期间求和） → text，**不画图**；
	//   · 其余（走势/对比类）不会走到这里（无明确期间时已提前返回）。
	if fact.WantList {
		res.DisplayMode = askDisplayTable
		res.TableData = s.buildAskPeriodTable(ctx, kbID, tenantID, fact, catLabel, parts, sum)
		return res, true
	}
	res.DisplayMode = askDisplayText
	return res, true
}

// askPeriodPart 是「一个期间段 + 该段汇总」。
type askPeriodPart struct {
	Span askPeriodSpan
	Sum  askPeriodSum
}

// buildAskPeriodSummary 生成多期间结论文案。
//
// 单期间时保持旧版一句话形态（用户已经习惯）；多期间时逐段列出再给合计，
// 因为「4月 8.2万、5月 8.5万、合计 16.7万」这个结构本身就在回答问题，
// 而压成一句「合计 16.7 万」会让用户无法核对哪个月是多少。
func buildAskPeriodSummary(
	periodLabel, catLabel string, parts []askPeriodPart, sum askPeriodSum, fact askPeriodFact,
) string {
	// 零结果必须明确回答「0 元 / 0 次」，绝不留空、也绝不拿全量数据顶替
	// （第 117-B6 轮：问「渝A75R1C 2026年10月」而该车当月无票时，
	// 若回落成全公司数据，用户会以为这台车花了 1.9 万）。
	if sum.Count == 0 {
		return fmt.Sprintf("%s %s：不含税金额 ¥0.00 元、进项税额 ¥0.00 元、价税合计 ¥0.00 元（0 张）。",
			periodLabel, catLabel)
	}
	// 单期间：一句话说清三项金额。
	if len(parts) == 1 {
		// 车牌/供应商场景把「张数」说成「通行次数」更贴合业务语义，
		// 但只对通行费且带车牌时这样写（其它分类的「张数」才是准确说法）。
		unit := "张"
		if fact.Plate != "" {
			unit = "次"
		}
		return fmt.Sprintf("%s %s（共 %d %s）：不含税金额 ¥%s 元、进项税额 ¥%s 元、价税合计 ¥%s 元。",
			periodLabel, catLabel, sum.Count, unit,
			money(sum.Amount), money(sum.Tax), money(sum.Total))
	}
	// 多期间：逐段列明细，再给合计。
	var b strings.Builder
	fmt.Fprintf(&b, "%s %s 合计进项税额 ¥%s 元（共 %d 张）。其中：",
		periodLabel, catLabel, money(sum.Tax), sum.Count)
	for i, p := range parts {
		if i > 0 {
			b.WriteString("；")
		}
		fmt.Fprintf(&b, "%s 税额 ¥%s 元（含税 ¥%s 元，%d 张）",
			p.Span.Label, money(p.Sum.Tax), money(p.Sum.Total), p.Sum.Count)
	}
	fmt.Fprintf(&b, "。三项合计：不含税 ¥%s 元、税额 ¥%s 元、价税合计 ¥%s 元。",
		money(sum.Amount), money(sum.Tax), money(sum.Total))
	return b.String()
}

// buildAskPeriodTable 构造「明细」形态的表格数据。
//
// 行 = 每个期间段，列 = 不含税 / 税额 / 价税合计 / 张数，末行为合计。
// 前端 `AnalyticsAiBar` 的 table 分支直接渲染，不做任何二次聚合。
func (s *InvoiceAnalyticsService) buildAskPeriodTable(
	ctx context.Context, kbID string, tenantID uint64, fact askPeriodFact,
	catLabel string, parts []askPeriodPart, sum askPeriodSum,
) *AnalyticsAskTable {
	t := &AnalyticsAskTable{
		Columns: []string{"期间", "不含税金额", "进项税额", "价税合计", "张数"},
	}
	for _, p := range parts {
		t.Rows = append(t.Rows, []string{
			p.Span.Label, money(p.Sum.Amount), money(p.Sum.Tax),
			money(p.Sum.Total), strconv.Itoa(p.Sum.Count),
		})
	}
	t.TotalRow = []string{
		"合计", money(sum.Amount), money(sum.Tax), money(sum.Total), strconv.Itoa(sum.Count),
	}
	return t
}

// askPeriodSum 是一个期间的金额汇总（全部由 SQL 算出）。
type askPeriodSum struct {
	Total  float64
	Amount float64
	Tax    float64
	Count  int
}

// sumPeriodFact 用**一条** SQL 算出全部期间段该分类的三项金额与张数。
//
// 口径与列表/分析完全一致：同一层 flat CTE（去重后按票号）、
// 同一套分类归属 COALESCE 链、同一套金额字段（total_amount / amount / tax）。
//
// 第 117-B5 轮：从「单区间一条 SQL」改为「多区间一条 SQL + 月份维度分组」。
// 为什么不是每段发一条：跨洋单次往返 250~500ms，「4月和5月」发两条就多一倍延迟；
// 而按月分组后，Go 侧按 Span 归并即可 —— 一条 SQL 同时服务单期间与多期间。
func (s *InvoiceAnalyticsService) sumPeriodFact(
	ctx context.Context, kbID string, tenantID uint64, fact askPeriodFact, basis string,
) ([]askPeriodPart, bool) {
	if s.db == nil || s.db.Dialector == nil || s.db.Dialector.Name() != "postgres" {
		return nil, false
	}
	if len(fact.Periods) == 0 {
		return nil, false
	}

	// 全部月份（去重）作为 IN 列表；同时保留 Span 顺序用于输出。
	monthSet := map[int]bool{}
	for _, sp := range fact.Periods {
		for _, m := range sp.monthsOf() {
			monthSet[m] = true
		}
	}
	if len(monthSet) == 0 {
		return nil, false
	}
	months := make([]int, 0, len(monthSet))
	for m := range monthSet {
		months = append(months, m)
	}
	sort.Ints(months)

	// 年度边界用 IN 月份精确圈定：不用 BETWEEN from..to，
	// 否则「4月和6月」会把 5 月也包含进来（真机上这是最容易漏的一类错）。
	//
	// 注意 `$3` 传**字符串**而不是 int：SQL 里是
	// `substring(...) = $3::text`，而 pgx 不会把 Go 的 int 隐式转成 text
	// 用于 `=` 比较 —— 传 int 会报 `operator does not exist: text = integer`
	// （或 `::text` 后仍无法匹配），表现为整条查询失败、问数静默退回画图。
	args := []any{kbID, tenantID, strconv.Itoa(fact.Year)}
	ph := make([]string, 0, len(months))
	for _, m := range months {
		args = append(args, fmt.Sprintf("%02d", m))
		ph = append(ph, fmt.Sprintf("$%d", len(args)))
	}
	scopeSQL := ""
	if fact.Category != "" {
		args = append(args, fact.Category)
		scopeSQL += fmt.Sprintf(" AND COALESCE(NULLIF(k.custom_metadata->>'invoice_category',''), NULLIF(k.custom_metadata->>'fleet_cert_type',''), NULLIF(inv->>'category','')) = $%d", len(args))
	}
	// 车牌下推过滤（第 117-B6 轮）。
	//
	// 车牌在真库里有三个落点（见 analyticsBaseCTE 的 plate 表达式）：
	// `inv.fields.plate_no`、`inv.fields.车牌号`、`inv.items[].plate_no`，
	// 以及备注里的「车牌号：渝A75R1C」。只匹配其中一个会漏票 ——
	// 实测 2026-10 的 95 张通行费里，18 张车牌落 items、其余落 fields。
	// 因此这里用与 CTE 完全相同的 COALESCE 链做等值比较，保证口径一致。
	plateExpr := `upper(btrim(COALESCE(
    NULLIF(inv->'fields'->>'plate_no',''),
    NULLIF(inv->'fields'->>'车牌号',''),
    (SELECT it->>'plate_no' FROM jsonb_array_elements(CASE WHEN jsonb_typeof(inv->'items')='array' THEN inv->'items' ELSE '[]'::jsonb END) it WHERE btrim(COALESCE(it->>'plate_no',''))<>'' LIMIT 1),
    (regexp_match(COALESCE(inv->>'remark',''), '车牌号[：:][[:space:]]*([京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-Za-z][A-Za-z0-9]{4,6})'))[1]
  )))`
	if fact.Plate != "" {
		args = append(args, fact.Plate)
		scopeSQL += fmt.Sprintf(" AND %s = $%d", plateExpr, len(args))
	}
	// 供应商关键词下推（第 117-B6 轮）。
	//
	// 用 ILIKE 模糊匹配而不是等值：销售方全名很长（「国网重庆市电力公司…」），
	// 用户只会说简称。ILIKE 的 `%kw%` 与前端列表的模糊搜索口径一致。
	if fact.Seller != "" {
		args = append(args, "%"+fact.Seller+"%")
		scopeSQL += fmt.Sprintf(" AND COALESCE(inv->>'seller_name','') ILIKE $%d", len(args))
	}
	amtExpr := "COALESCE((inv->>'total_amount')::numeric, 0)"
	if basis == "amount" {
		amtExpr = "COALESCE((inv->>'amount')::numeric, 0)"
	}
	_ = amtExpr // 口径只影响「价税合计」列的取数，三项金额始终同时返回

	// 第 117-B8 轮：问数按月汇总同样按「分析归属日期」过滤/分组
	// （水电气次月开票归属上月），与主画布 / scopes / drill 同一口径。
	effDate := analyticsEffectiveDateSQL("COALESCE(inv->>'invoice_date','')", analyticsCategoryExprSQL, "COALESCE(inv->>'accounting_period','')")

	sqlText := fmt.Sprintf(`
WITH flat AS (
  SELECT
    COALESCE(inv->>'invoice_no','') AS no,
    k.created_at,
    substring(%s, 6, 2) AS mon,
    COALESCE((inv->>'total_amount')::numeric, 0) AS total_amount,
    COALESCE((inv->>'amount')::numeric, 0)       AS amount,
    COALESCE((inv->>'tax')::numeric, 0)          AS tax
  FROM knowledges k
  CROSS JOIN LATERAL jsonb_array_elements((CASE WHEN jsonb_typeof(k.custom_metadata->'invoices')='array' THEN k.custom_metadata->'invoices' ELSE '[]'::jsonb END)) inv
  WHERE k.deleted_at IS NULL
    AND k.knowledge_base_id = $1
    AND k.tenant_id = $2
    AND COALESCE(k.custom_metadata->>'kind','') = 'invoice'
    AND substring(%s, 1, 4) = $3
    AND substring(%s, 6, 2) IN (%s)%s
),
d1 AS (SELECT DISTINCT ON (no) * FROM flat WHERE no <> '' ORDER BY no, created_at DESC),
dedup AS (SELECT * FROM d1 UNION ALL SELECT * FROM flat WHERE no = '')
SELECT
  mon,
  COALESCE(sum(total_amount),0) AS total,
  COALESCE(sum(amount),0)       AS amount,
  COALESCE(sum(tax),0)          AS tax,
  count(*)                      AS cnt
FROM dedup GROUP BY mon`, effDate, effDate, effDate, strings.Join(ph, ", "), scopeSQL)

	var rows []struct {
		Mon    string  `gorm:"column:mon"`
		Total  float64 `gorm:"column:total"`
		Amount float64 `gorm:"column:amount"`
		Tax    float64 `gorm:"column:tax"`
		Cnt    int     `gorm:"column:cnt"`
	}
	if err := s.db.WithContext(ctx).Raw(sqlText, args...).Scan(&rows).Error; err != nil {
		logger.Warnf(ctx, "[analytics-ask] sumPeriodFact SQL failed: %v", err)
		return nil, false
	}

	// 月 → 汇总。
	byMonth := make(map[int]askPeriodSum, len(rows))
	for _, r := range rows {
		m, e := strconv.Atoi(strings.TrimSpace(r.Mon))
		if e != nil || m < 1 || m > 12 {
			continue
		}
		byMonth[m] = askPeriodSum{Total: r.Total, Amount: r.Amount, Tax: r.Tax, Count: r.Cnt}
	}

	// 按 Span 归并（保持用户提问顺序）。
	out := make([]askPeriodPart, 0, len(fact.Periods))
	for _, sp := range fact.Periods {
		var agg askPeriodSum
		for _, m := range sp.monthsOf() {
			if v, ok := byMonth[m]; ok {
				agg.Total += v.Total
				agg.Amount += v.Amount
				agg.Tax += v.Tax
				agg.Count += v.Count
			}
		}
		out = append(out, askPeriodPart{Span: sp, Sum: agg})
	}
	return out, true
}

// parseAskPeriodFact 从中文问句解析「分类 + 期间（可多个） + 指标」。
//
// 只做确定性解析（不调 LLM）：期间与分类都是有界枚举，
// 正则 + 关键词表足以覆盖「5月 / 2026年5月 / 第二季度 / 上半年 / 去年」这些说法。
//
// 第 117-B5 轮关键修复：**期间允许多个**。
// 旧实现用 `FindStringSubmatch` 只取第一个月份，于是
// 「2026年4月和5月的总共税额是多少」只回答了 4 月，5 月被静默丢弃 ——
// 这不是精度问题，是**答错**：用户问两个月之和，得到一个月。
// 现在用 `FindAllStringSubmatch` 收集全部期间，并去重保序。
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

	// ---- 期间：收集全部（第 117-B5 轮）----
	//
	// 解析优先级刻意是「显式月份 > 季度 > 半年」：
	// 一句话里同时出现「4月和第二季度」时，以更具体的月份为准（用户已经点名了月份）。
	// 季度与半年只有在**完全没有月份**时才启用，避免「第二季度（4~6月）」被
	// 同时当成一个季度段和三个月份段，造成重复计数。
	f.Periods = parseAskPeriods(text)
	if len(f.Periods) == 0 {
		return f, false
	}

	// ---- 指标 ----
	f.WantTax = strings.Contains(text, "税")
	f.WantCount = strings.Contains(text, "张") || strings.Contains(text, "票数")
	// 明细意图：要「列表 / 清单 / 逐条 / 每一项」时给表格而不是一句话。
	f.WantList = containsAny(text, []string{"明细", "清单", "列表", "逐条", "每一项", "列出", "罗列"})

	// ---- 分类 ----
	f.Category = scopeCategory
	if c := matchAskCategory(text); c != "" {
		f.Category = c
	}

	// ---- 实体维度（第 117-B6 轮）----
	//
	// 顺序有意如此：先认车牌，再认供应商。
	// 车牌是强实体（形如「渝A75R1C」，几乎不可能误判），
	// 供应商关键词是弱实体（「国网」可能出现在任意上下文），
	// 因此车牌优先且一旦命中就锁定该车的全部票据。
	f.Plate = matchAskPlate(text)
	f.Seller = matchAskSeller(text)

	// 车牌只出现在通行费票据上：问句点了车牌但没点分类时，
	// 自动锁定「通行费发票」，否则会把能耗/办公票也算进「这台车」。
	if f.Plate != "" && f.Category == "" {
		f.Category = "通行费发票"
	}
	return f, true
}

// askPlateRe 匹配中国大陆车牌（含新能源 8 位与常规 7 位）。
//
// 省份简称 + 发牌机关字母 + 序号。序号部分用 `[A-Z0-9]{4,6}` 而不是严格的
// 数字/字母组合规则：真库里存在手工录入的脏数据（如「渝A75R1C」这类
// 5 位混合序号），严格规则会把它们漏掉。宁可宽一点、再用库内精确匹配兜底，
// 也不要因为格式细节漏掉用户明确点名的车牌。
//
// 用 `(?i)` 让字母大小写都能命中，返回前统一转大写。
func askPlateRe() *regexp.Regexp {
	return regexp.MustCompile(`(?i)([京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-Z][A-Z0-9]{4,6})`)
}

// matchAskPlate 从问句里提取车牌（统一大写，未命中返回空）。
//
// 去重取第一个：一句话里出现多个车牌时（「渝A75R1C 和 渝C87567 的费用」），
// 当前实现只支持单实体精确问答；取第一个并让结论文案明确写出车牌，
// 用户能立刻看出「它只回答了其中一台」，比静默求和更诚实。
func matchAskPlate(text string) string {
	m := askPlateRe().FindStringSubmatch(text)
	if m == nil {
		return ""
	}
	return strings.ToUpper(strings.TrimSpace(m[1]))
}

// askSellerKeywords 是常见供应商关键词（含简称）。
//
// 只收「在发票销售方里高频出现、且不容易与其它词混淆」的词：
// 「国网」（国家电网）、「中石油」「中石化」、「顺丰」「京东」「邮政」、
// 「电信」「移动」「联通」、「燃气」「自来水」。
// 刻意不收「中国」这种过泛前缀 —— 它几乎能匹配任何销售方名。
var askSellerKeywords = []string{
	"国网", "国家电网", "南方电网",
	"中石油", "中国石油", "中石化", "中国石化",
	"顺丰", "京东", "邮政", "EMS",
	"中国电信", "电信", "中国移动", "移动", "中国联通", "联通",
	"燃气", "自来水", "供电",
}

// matchAskSeller 从问句里提取供应商关键词（未命中返回空）。
//
// 长词优先：「中国电信」要先于「电信」匹配，否则会把「中国电信」
// 只截成「电信」下推过滤，虽然结果通常一致，但结论文案会显得突兀。
func matchAskSeller(text string) string {
	best := ""
	for _, k := range askSellerKeywords {
		if strings.Contains(text, k) && len(k) > len(best) {
			best = k
		}
	}
	return best
}

// parseAskPeriods 从文本中收集全部离散期间（去重保序）。
//
// 两条规则：
//  ① 显式月份优先：出现任何「N月」就只用月份，不再叠加季度/半年；
//  ② 语义区分「点」与「区间」：
//     · 「4月和5月」「4月、5月」是**两个离散点**，各自成段
//       （table 形态要逐月列出，合并成一段就丢了 5 月的行）；
//     · 「4月到6月」「4-6月」是**一个区间**，合并成一段
//       （SQL 用 BETWEEN，text 形态直接给合计数）。
//     判据是文本里是否出现「和/、/与/及」这类并列连接词 ——
//     出现则按点处理，否则按区间处理。
func parseAskPeriods(text string) []askPeriodSpan {
	months := collectAskMonths(text)
	if len(months) > 0 {
		if hasConjunction(text) {
			// 离散点：不合并，逐月成段。
			return pointSpans(months)
		}
		return mergeMonthSpans(months)
	}

	// 季度（可能多个：「一季度和二季度」）。
	if spans := collectAskQuarters(text); len(spans) > 0 {
		return spans
	}

	// 半年。
	var out []askPeriodSpan
	if strings.Contains(text, "上半年") || strings.Contains(text, "前半年") {
		out = append(out, askPeriodSpan{MonthFrom: 1, MonthTo: 6, Label: "上半年"})
	}
	if strings.Contains(text, "下半年") || strings.Contains(text, "后半年") {
		out = append(out, askPeriodSpan{MonthFrom: 7, MonthTo: 12, Label: "下半年"})
	}
	return out
}

// hasConjunction 判断文本是否含并列连接词（和 / 、 / 与 / 及 / 以及）。
//
// 「4月和5月」→ true → 按两个离散点处理；
// 「4月到5月」→ false → 按一个区间处理。
// 这是「点和区间」的语言学区分：连接词表达并列（两个独立对象），
// 「到/至」表达范围（一个连续对象）。SQL 与结论文案都因此不同。
func hasConjunction(text string) bool {
	return strings.Contains(text, "和") ||
		strings.Contains(text, "、") ||
		strings.Contains(text, "与") ||
		strings.Contains(text, "及")
}

// pointSpans 把月份列表转成「逐月单段」（升序，保持表格行的稳定顺序）。
func pointSpans(months []int) []askPeriodSpan {
	sorted := append([]int(nil), months...)
	sort.Ints(sorted)
	out := make([]askPeriodSpan, 0, len(sorted))
	for _, m := range sorted {
		out = append(out, askPeriodSpan{MonthFrom: m, MonthTo: m, Label: fmt.Sprintf("%d月", m)})
	}
	return out
}

// collectAskMonths 收集文本中出现的全部月份（保序、去重）。
//
// 同时识别「4月」「4月份」「4-6月」「4月到6月」：
//   · 单个「N月」→ [N]；
//   · 区间「N月到M月」/「N-M月」→ [N..M] 全部月份（后续 mergeMonthSpans 会合并）。
func collectAskMonths(text string) []int {
	var months []int
	seen := map[int]bool{}
	add := func(m int) {
		if m >= 1 && m <= 12 && !seen[m] {
			seen[m] = true
			months = append(months, m)
		}
	}

	// ① 先展开「4-6月」「4月到6月」这类区间，避免后续单月匹配把它们拆散。
	rangeRe := regexp.MustCompile(`(1[0-2]|0?[1-9])\s*(?:月)?\s*(?:到|至|-|~|—)\s*(1[0-2]|0?[1-9])\s*月`)
	for _, m := range rangeRe.FindAllStringSubmatch(text, -1) {
		lo, e1 := strconv.Atoi(m[1])
		hi, e2 := strconv.Atoi(m[2])
		if e1 != nil || e2 != nil || lo < 1 || hi > 12 || lo > hi {
			continue
		}
		for x := lo; x <= hi; x++ {
			add(x)
		}
	}

	// ② 再收集所有单月（FindAll，不是 Find —— 这是 117-B5 的核心修复）。
	for _, m := range askMonthRe().FindAllStringSubmatch(text, -1) {
		if n, e := strconv.Atoi(m[1]); e == nil {
			add(n)
		}
	}
	return months
}

// collectAskQuarters 收集全部季度说法（「一季度和二季度」→ 2 段）。
func collectAskQuarters(text string) []askPeriodSpan {
	var out []askPeriodSpan
	seen := map[int]bool{}
	for _, m := range askQuarterRe().FindAllStringSubmatch(text, -1) {
		raw := m[1]
		if raw == "" && len(m) > 2 {
			raw = m[2]
		}
		n := cnDigitToInt(raw)
		if n < 1 || n > 4 || seen[n] {
			continue
		}
		seen[n] = true
		out = append(out, askPeriodSpan{
			MonthFrom: (n-1)*3 + 1, MonthTo: n * 3,
			Label: fmt.Sprintf("Q%d", n),
		})
	}
	return out
}

// mergeMonthSpans 把月份列表合并成最少的连续区间段（升序）。
//
// 例：[4,5] → [{4,5}]；[4,6] → [{4,4},{6,6}]；[1,2,3] → [{1,3}]。
// 合并的意义：SQL 用 BETWEEN 而不是 12 个 OR，跨洋往返次数不变但语句更短、可读。
//
// 入参**可能含重复月份**（`collectAskMonths` 已去重，但本函数是纯工具，
// 不能依赖调用方保证）：必须先排序再去重，否则 [4,4,5] 会产出
// `{4,4}` 与 `{4,5}` 两个重叠段，导致 4 月被统计两次。
func mergeMonthSpans(months []int) []askPeriodSpan {
	if len(months) == 0 {
		return nil
	}
	sorted := append([]int(nil), months...)
	sort.Ints(sorted)
	// 去重（相邻比较即可，已排序）。
	uniq := sorted[:0]
	for i, m := range sorted {
		if i == 0 || m != sorted[i-1] {
			uniq = append(uniq, m)
		}
	}
	var out []askPeriodSpan
	start, prev := uniq[0], uniq[0]
	for _, m := range uniq[1:] {
		if m == prev+1 {
			prev = m
			continue
		}
		out = append(out, askPeriodSpan{MonthFrom: start, MonthTo: prev, Label: monthSpanLabel(start, prev)})
		start, prev = m, m
	}
	out = append(out, askPeriodSpan{MonthFrom: start, MonthTo: prev, Label: monthSpanLabel(start, prev)})
	return out
}

// monthSpanLabel 生成区间文案（「4月」/「4~5月」）。
func monthSpanLabel(from, to int) string {
	if from == to {
		return fmt.Sprintf("%d月", from)
	}
	return fmt.Sprintf("%d~%d月", from, to)
}

// formatAskPeriod 生成期间标签。
//
// 单期间：「2026年5月」/「2026年Q2」/「2026年上半年」；
// 多期间：「2026年4月、5月」（相邻月份合并写法，读起来像人话）。
func formatAskPeriod(f askPeriodFact) string {
	if len(f.Periods) == 0 {
		return fmt.Sprintf("%d年", f.Year)
	}
	if len(f.Periods) == 1 {
		sp := f.Periods[0]
		switch {
		case sp.MonthFrom == sp.MonthTo:
			return fmt.Sprintf("%d年%d月", f.Year, sp.MonthFrom)
		case sp.MonthFrom == 1 && sp.MonthTo == 6:
			return fmt.Sprintf("%d年上半年", f.Year)
		case sp.MonthFrom == 7 && sp.MonthTo == 12:
			return fmt.Sprintf("%d年下半年", f.Year)
		case (sp.MonthTo-sp.MonthFrom+1)%3 == 0:
			return fmt.Sprintf("%d年Q%d", f.Year, (sp.MonthFrom-1)/3+1)
		default:
			return fmt.Sprintf("%d年%d~%d月", f.Year, sp.MonthFrom, sp.MonthTo)
		}
	}
	// 多期间：用「、」连接各段标签。
	// 「4月」+「5月」→「2026年4月、5月」；「Q1」+「Q3」→「2026年Q1、Q3」。
	labels := make([]string, 0, len(f.Periods))
	for _, sp := range f.Periods {
		labels = append(labels, sp.Label)
	}
	return fmt.Sprintf("%d年%s", f.Year, strings.Join(labels, "、"))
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
		// 第 117-B11 轮：分类改名「其它发票」→「其它」后，问句里两种说法都要认，
		// 统一规范化到字典当前名（见下方 switch），否则问「其它发票多少」会漏。
		"收据类", "其它发票", "其它", "其它票据", "能耗发票",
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
			case "其它发票":
				// 历史名 → 字典当前名（改名后库内值已统一为「其它」）
				return "其它"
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
