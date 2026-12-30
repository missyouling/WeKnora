// 智能分析：LLM 问数规划器（第 117-B4 轮新增）。
//
// ============================ 它只做一件事 ============================
//
// 把中文问题翻译成一个**受约束的 WidgetSpec**（积木类型 + 白名单维度 + 粒度），
// 绝不碰数字、绝不看发票明细。所有金额一律由库内聚合引擎算出（见 ask 文件头注释）。
//
// 为什么单独一个文件而不是塞进 ask：
//   本文件是**唯一**依赖 LLM 客户端的地方。ask 逻辑（门禁、精准解析、聚合、
//   结论生成）全是确定性的，可以脱离 LLM 单测；把 LLM 隔在这层之后，
//   单测就不需要 mock 任何网络调用。
package service

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"

	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/models/chat"
	"github.com/Tencent/WeKnora/internal/types"
)

// chatQuestionPlanner 用 chat.Chat 实现 AnalyticsQuestionPlanner。
type chatQuestionPlanner struct {
	model chat.Chat
}

// NewChatQuestionPlanner 构造问数规划器。model 为 nil 时返回 nil（调用方跳过注入）。
func NewChatQuestionPlanner(model chat.Chat) AnalyticsQuestionPlanner {
	if model == nil {
		return nil
	}
	return &chatQuestionPlanner{model: model}
}

// ChatModelResolver 按**调用时的上下文**解析一个可用的 chat 模型。
//
// 为什么必须是「调用时」而不是「构造时」（第 117-B4 轮真机事故）：
//   `NewBusinessExtractHandler` 在 DI 容器 `BuildContainer` 阶段执行，那时
//   进程还没有任何请求、`ctx` 里没有 `TenantIDContextKey`。而
//   `modelService.ListModels(ctx)` 内部走 `MustTenantIDFromContext` ——
//   缺少租户键时它**直接 panic**（不是返回 error）。
//
//   实测后果：后端启动 8 秒后 exit code 2，systemd 重启 242 次，
//   整个服务不可用。这比「问数退化为规则」严重得多。
//
// 现在改为：构造期只注入这个解析器（纯函数，不碰 ctx），
// 真正的取模型动作推迟到 `PlanQuestion` 被调用时 —— 那时 ctx 来自 HTTP 请求，
// 租户键一定在。
type ChatModelResolver func(ctx context.Context) (chat.Chat, error)

// lazyQuestionPlanner 延迟到首次真正提问时才解析模型。
//
// 缓存策略：解析成功后缓存模型实例（避免每次提问都查一遍模型列表）；
// 解析失败**不缓存**，下次提问重试 —— 用户可能刚在设置里配好了模型。
type lazyQuestionPlanner struct {
	resolve ChatModelResolver
	mu      sync.Mutex
	model   chat.Chat
}

// NewLazyQuestionPlanner 用解析器构造惰性问数规划器。
func NewLazyQuestionPlanner(resolve ChatModelResolver) AnalyticsQuestionPlanner {
	if resolve == nil {
		return nil
	}
	return &lazyQuestionPlanner{resolve: resolve}
}

// PlanQuestion 实现 AnalyticsQuestionPlanner：先解析模型，再委托给 chat 规划器。
func (p *lazyQuestionPlanner) PlanQuestion(
	ctx context.Context, profile AnalyticsScopeProfile, question string,
) (*types.BlueprintWidget, string, error) {
	model, err := p.resolveModel(ctx)
	if err != nil {
		return nil, "", err
	}
	inner := &chatQuestionPlanner{model: model}
	return inner.PlanQuestion(ctx, profile, question)
}

// resolveModel 取出（必要时解析并缓存）chat 模型。
//
// 抽出来给 PlanQuestion 与 PolishAnswer 共用：两者都需要「首次调用时
// 用请求上下文解析模型」，逻辑一致，复制会漂移。
func (p *lazyQuestionPlanner) resolveModel(ctx context.Context) (chat.Chat, error) {
	p.mu.Lock()
	model := p.model
	p.mu.Unlock()
	if model != nil {
		return model, nil
	}
	// 解析必须在**请求上下文**里做：这里才有租户键。
	m, err := p.resolve(ctx)
	if err != nil || m == nil {
		if err != nil {
			logger.Warnf(ctx, "[analytics-ask] chat model resolve failed: %v", err)
		}
		return nil, fmt.Errorf("chat model unavailable")
	}
	p.mu.Lock()
	p.model = m
	p.mu.Unlock()
	return m, nil
}

// PolishAnswer 实现 AnalyticsQuestionPlanner.PolishAnswer。
func (p *lazyQuestionPlanner) PolishAnswer(
	ctx context.Context, question, summary string,
) (string, error) {
	model, err := p.resolveModel(ctx)
	if err != nil {
		return "", err
	}
	inner := &chatQuestionPlanner{model: model}
	return inner.PolishAnswer(ctx, question, summary)
}

// askPlanPrompt 是给模型的系统提示。
//
// 三条硬约束写死在提示里（并在代码侧再校验一遍，双重保险）：
//   1. 只输出 JSON，不要解释；
//   2. 维度只能从给定白名单里选；
//   3. 不许编造数字 —— 模型根本不需要算数，它只选「用哪种图」。
const askPlanPrompt = `你是发票数据分析的「查询规划器」。用户会用中文提问，你要把它翻译成一个图表规格。

只输出一行 JSON，不要任何解释、不要 markdown 代码块。格式：
{"type":"<类型>","dimension":"<维度或空>","title":"<不超过12字的中文标题>"}

type 只能取以下之一：
- period_compare      分期金额走势（问「各月/各季/走势/趋势/对比」时用）
- dimension_rank      维度排行（问「排行/排名/前几/最多/供应商」时用）
- breakdown_donut     构成占比（问「占比/构成/结构/分布」时用）
- multi_series_trend  多对象走势（问「车牌对比/各分类走势」时用）
- cumulative_compare   年度累计支出对比（问「累计/年度累计/YTD」时用）
- linked_compare_table 明细表（问「明细/清单/列表」时用）

dimension 只能取以下之一（不适用就填空字符串）：
category / seller_name / plate_no / tax_rate

规则：
- 问句里出现具体金额、税额、张数的「数值型提问」，用 period_compare 或 linked_compare_table；
- 不要输出任何数字、不要编造金额；
- title 用中文，简短，不要带引号。`

// PlanQuestion 调用 LLM 把问题翻译成积木规格。
//
// 返回 error 表示「本模型这次不可用」，调用方会回落规则路由 ——
// 因此这里的任何异常都不应让接口失败。
func (p *chatQuestionPlanner) PlanQuestion(
	ctx context.Context, profile AnalyticsScopeProfile, question string,
) (*types.BlueprintWidget, string, error) {
	if p == nil || p.model == nil {
		return nil, "", fmt.Errorf("question planner not configured")
	}
	user := fmt.Sprintf("当前视角：%s（类型 %s）。可用维度：%s。\n用户问题：%s",
		profile.Title, profile.ScopeType, strings.Join(askAllowedDims(profile), ", "), question)

	resp, err := p.model.Chat(ctx, []chat.Message{
		{Role: "system", Content: askPlanPrompt},
		{Role: "user", Content: user},
	}, &chat.ChatOptions{Temperature: 0, MaxTokens: 200})
	if err != nil {
		return nil, "", err
	}
	raw := ""
	if resp != nil {
		raw = strings.TrimSpace(resp.Content)
	}
	if raw == "" {
		return nil, "", fmt.Errorf("empty completion")
	}
	spec, title, err := parseAskPlanJSON(raw)
	if err != nil {
		logger.Warnf(ctx, "[analytics-ask] unparsable LLM plan: %v raw=%q", err, truncateAskLog(raw, 200))
		return nil, "", err
	}
	return spec, title, nil
}

// askAllowedDims 列出该视角可用的维度（提示模型不要瞎选）。
func askAllowedDims(profile AnalyticsScopeProfile) []string {
	dims := []string{"category", "seller_name", "tax_rate"}
	if profile.PlateCardinality >= 2 {
		dims = append(dims, "plate_no")
	}
	return dims
}

// askPolishPrompt 是结论润色的系统提示。
//
// 三条硬约束（代码侧还会做数字一致性校验，双重保险）：
//  1. 只改措辞，**不得修改任何数字**，不得新增原结论里没有的数字；
//  2. 不得添加推测、评价、建议（财务结论只陈述事实）；
//  3. 一到三句话，中文，不要 markdown、不要列表符号。
const askPolishPrompt = `你是财务数据分析助手。用户会给你「问题」和「已由数据库精确算出的结论」。
请把这个结论改写得更自然、更易读，但必须严格遵守：

1. 绝对不能修改任何数字（金额、张数、百分比、年月），也不能新增原结论里没有的数字。
2. 不要添加推测、评价、建议、寒暄。只陈述结论本身。
3. 输出一到三句中文，不要 markdown、不要列表符号、不要重复问题。
4. 只输出改写后的文字，不要任何解释。`

// PolishAnswer 用模型润色确定性结论（只改文字，不改数字）。
//
// 返回空字符串表示「不润色」：调用方会保留模板结论。
// 这里不做数字校验 —— 校验在调用方（`polishAskSummary`）统一做，
// 因为那是「是否采用」的决策点，放在决策处更不容易漏。
func (p *chatQuestionPlanner) PolishAnswer(
	ctx context.Context, question, summary string,
) (string, error) {
	if p == nil || p.model == nil {
		return "", fmt.Errorf("question planner not configured")
	}
	user := fmt.Sprintf("问题：%s\n已算出的结论：%s", question, summary)
	resp, err := p.model.Chat(ctx, []chat.Message{
		{Role: "system", Content: askPolishPrompt},
		{Role: "user", Content: user},
	}, &chat.ChatOptions{Temperature: 0, MaxTokens: 300})
	if err != nil {
		return "", err
	}
	if resp == nil {
		return "", fmt.Errorf("empty completion")
	}
	return strings.TrimSpace(resp.Content), nil
}

// PlanQuestion 实现 AnalyticsQuestionPlanner。

// parseAskPlanJSON 解析模型输出。
//
// 容错三件事（模型经常不听话）：
//   · 输出被 markdown 代码块包住 → 剥掉围栏；
//   · 前后有多余说明文字 → 截取第一个 { 到最后一个 }；
//   · 类型名用了别名（如 "trend" / "rank"）→ 归一。
func parseAskPlanJSON(raw string) (*types.BlueprintWidget, string, error) {
	text := strings.TrimSpace(raw)
	text = strings.TrimPrefix(text, "```json")
	text = strings.TrimPrefix(text, "```")
	text = strings.TrimSuffix(text, "```")
	text = strings.TrimSpace(text)
	if i := strings.Index(text, "{"); i > 0 {
		text = text[i:]
	}
	if j := strings.LastIndex(text, "}"); j >= 0 && j < len(text)-1 {
		text = text[:j+1]
	}

	var out struct {
		Type      string `json:"type"`
		Dimension string `json:"dimension"`
		Title     string `json:"title"`
	}
	if err := json.Unmarshal([]byte(text), &out); err != nil {
		return nil, "", err
	}
	typ := normalizeAskWidgetType(out.Type)
	if typ == "" {
		return nil, "", fmt.Errorf("unsupported widget type %q", out.Type)
	}
	spec := &types.BlueprintWidget{
		ID:        "w_ask_" + typ,
		Type:      typ,
		Slot:      types.SlotPrimary12,
		Dimension: strings.TrimSpace(out.Dimension),
		TopN:      5,
	}
	if typ == types.WidgetTypePeriodCompare {
		spec.ShowMeanLine = true
	}
	return spec, strings.TrimSpace(out.Title), nil
}

// normalizeAskWidgetType 把模型可能给出的别名归一到 6 种标准类型。
func normalizeAskWidgetType(t string) string {
	switch strings.ToLower(strings.TrimSpace(t)) {
	case "period_compare", "period", "trend", "line", "bar", "走势", "趋势":
		return types.WidgetTypePeriodCompare
	case "dimension_rank", "rank", "ranking", "排行", "排名":
		return types.WidgetTypeDimensionRank
	case "breakdown_donut", "donut", "pie", "breakdown", "占比", "构成":
		return types.WidgetTypeBreakdownDonut
	case "multi_series_trend", "multi_series", "series", "多序列":
		return types.WidgetTypeMultiSeries
	case "cumulative_compare", "cumulative", "ytd", "累计", "年度累计":
		return types.WidgetTypeCumulativeCompare
	case "linked_compare_table", "table", "list", "明细", "表格":
		return types.WidgetTypeLinkedTable
	}
	return ""
}

// truncateAskLog 截断日志里的模型原文（避免一条 4KB 的输出刷满日志）。
//
// 名字带 Ask 前缀：本包已有一个同名的 truncateForLog（workspace 系列在用），
// 不能重名。
func truncateAskLog(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "…"
}
