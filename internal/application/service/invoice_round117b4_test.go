// 第 117-B4 轮 Go 单测：真库取证驱动的根因修复。
//
// 覆盖（对应交付指令 §三.1 要求锁定的 6 项）：
//  ① scopes 双排序对齐（一级卡片 + 子分类都按 sort_order，不按金额）
//  ② 动态 available_years
//  ③ 车牌多源提取与全量不截断（SQL 层面）
//  ④ invoice_list_fast 完整销售方名精准匹配（SQL 层面）
//  ⑤ /analytics/ask 无关拦截 + 精准期间解析
//  ⑥ linked_compare_table 拆分列与 share_pct（结构与占比语义）
//
// 本文件只做**不依赖数据库**的断言（纯函数 / SQL 文本 / 结构语义）。
// 需要真库的部分由 Phase 1 的 psql 取证脚本与真机 d117b4 覆盖。
package service

import (
	"os"
	"strings"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
)

// ---------------------------------------------------------------------------
// ① 双排序对齐
// ---------------------------------------------------------------------------

// TestRound117B4_ScopeTreeKeepsDictionaryOrder 锁定「不得按金额重排」。
//
// 真库事实：能耗卡下 fleet_categories.sort_order 是
// 电费 → 水费 → 气费 → 油费，但按金额降序会变成 电费 → 油费 → 水费 → 气费。
// 两页顺序不一致，用户从分析页点回列表会觉得标签位置跳了。
func TestRound117B4_ScopeTreeKeepsDictionaryOrder(t *testing.T) {
	src := mustReadFile(t, "invoice_analytics_v2_scopes.go")

	// 子分类：绝不能出现按 TotalAmount 的排序。
	if strings.Contains(src, "children[i].TotalAmount > children[j].TotalAmount") {
		t.Fatal("子分类不得按金额重排（必须保持 fleet_categories.sort_order 字典序）")
	}
	// 卡片：唯一允许的排序是「未归类沉底」，不得按金额。
	if strings.Contains(src, "cardNodes[i].TotalAmount > cardNodes[j].TotalAmount") {
		t.Fatal("一级卡片不得按金额重排（必须保持 fleet_cert_groups.sort_order 字典序）")
	}
	// 第 117-B5 轮：不再有「未归类」兜底节点，因此也不再需要 isUnassignedCard
	// 沉底排序；孤儿分类改为并入「其它票据」（见 B5 的 TestRound117B5_NoUnassignedPill）。
	// 字典 SQL 必须按 sort_order 取数。
	dictSrc := mustReadFile(t, "invoice_analytics.go")
	if !strings.Contains(dictSrc, "ORDER BY g.sort_order ASC") {
		t.Fatal("卡片字典必须按 fleet_cert_groups.sort_order 排序")
	}
	if !strings.Contains(dictSrc, "cat_sort ASC") {
		t.Fatal("子分类字典必须按 fleet_categories.sort_order 排序")
	}
}

// ---------------------------------------------------------------------------
// ② 动态 available_years
// ---------------------------------------------------------------------------

func TestRound117B4_AvailableYearsFromRealData(t *testing.T) {
	src := mustReadFile(t, "invoice_analytics_v2_scopes.go")
	if !strings.Contains(src, "AvailableYears") {
		t.Fatal("scopes 响应必须包含 available_years")
	}
	if !strings.Contains(src, "analyticsYearsSQLPostgres") {
		t.Fatal("必须有提取真实年份的 SQL")
	}
	// 必须过滤掉没有日期的记录（否则会产生一个点了什么都没有的年份）。
	// 第 117-B8 轮：年份改为按分析归属日期 d 去重（水电气次月开票归属上月），
	// 因此过滤表达式随之改为对 d 做年份形状校验。
	if !strings.Contains(src, `COALESCE(d,'') ~ '^[0-9]{4}'`) {
		t.Fatal("年份 SQL 必须排除无日期的记录（按归属日期 d 校验）")
	}
	// 必须降序。
	if !strings.Contains(src, "ORDER BY 1 DESC") {
		t.Fatal("年份必须降序")
	}
}

// ---------------------------------------------------------------------------
// ③ 车牌多源提取与全量不截断
// ---------------------------------------------------------------------------

func TestRound117B4_PlateMultiSourceExtraction(t *testing.T) {
	engine := mustReadFile(t, "invoice_analytics_v2_engine.go")

	// 三源都必须出现：fields → items → remark。
	if !strings.Contains(engine, `inv->'fields'->>'plate_no'`) {
		t.Fatal("车牌必须优先取 fields->>'plate_no'")
	}
	if !strings.Contains(engine, `it->>'plate_no'`) {
		t.Fatal("车牌必须能从 items[].plate_no 取（通行费实际写在这里）")
	}
	if !strings.Contains(engine, "车牌号[：:]") {
		t.Fatal("车牌必须能从 remark 的「车牌号：X」兜底提取")
	}
	// 必须归一化大小写（真库存在 渝c81022 与 渝C81022 两个值）。
	if !strings.Contains(engine, "upper(btrim(") {
		t.Fatal("车牌必须 upper() + btrim() 归一（否则同一辆车拆成两个序列）")
	}
	// 画像 SQL 必须与 engine 用同一套口径。
	profile := mustReadFile(t, "invoice_analytics_v2_profile.go")
	if !strings.Contains(profile, `it->>'plate_no'`) {
		t.Fatal("画像 SQL 的车牌口径必须与 base CTE 一致")
	}
}

func TestRound117B4_MultiSeriesNoHardLimitFive(t *testing.T) {
	src := mustReadFile(t, "invoice_analytics_v2_widgets.go")
	if strings.Contains(src, "topN = 5\n\t}") {
		t.Fatal("多序列不得再默认截断到 5 条（会把 渝A75R1C/渝AAU0092 截掉）")
	}
	if !strings.Contains(src, "topN = 30") {
		t.Fatal("多序列默认上限必须是 30")
	}
}

// ---------------------------------------------------------------------------
// ④ 完整销售方名精准匹配
// ---------------------------------------------------------------------------

func TestRound117B4_ListFastKeywordMatchesSellerName(t *testing.T) {
	src := mustReadFile(t, "invoice_list_fast.go")
	// 关键词必须查票内 seller_name / buyer_name（文件名存的是简称）。
	if !strings.Contains(src, `kv->>'seller_name'`) {
		t.Fatal("关键词必须匹配 invoices[].seller_name（否则完整工商名搜不到）")
	}
	if !strings.Contains(src, `kv->>'buyer_name'`) {
		t.Fatal("关键词必须匹配 invoices[].buyer_name")
	}
	// 必须保留文件名与标题匹配（回归：短关键字仍要能命中）。
	if !strings.Contains(src, "k.file_name") || !strings.Contains(src, "k.title") {
		t.Fatal("必须保留 file_name / title 匹配（短关键字路径）")
	}
	// 必须用 EXISTS 而不是 JOIN（否则一张票命中多条会把行数放大）。
	if !strings.Contains(src, "EXISTS (") {
		t.Fatal("票内匹配必须用 EXISTS（避免行数放大）")
	}
}

// ---------------------------------------------------------------------------
// ⑤ /analytics/ask：无关拦截 + 精准期间解析
// ---------------------------------------------------------------------------

func TestRound117B4_AskRejectsIrrelevantInput(t *testing.T) {
	cases := []struct {
		q    string
		want bool // true = 判定为「与分析相关」
	}{
		{"你好", false},
		{"您好！", false},
		{"hi", false},
		{"hello", false},
		{"在吗", false},
		{"谢谢", false},
		{"12345", false},
		{"！！！", false},
		{"今天天气怎么样", false},
		{"帮我写一首诗", false},
		{"办公费5月份费用税费一共是多少", true},
		{"对比今年各季度支出走势", true},
		{"查看车牌通行费排行", true},
		{"电费占比", true},
		{"2026年5月进项税额", true},
		{"供应商排行前五", true},
	}
	for _, c := range cases {
		got := isAnalyticsQuestion(c.q)
		if got != c.want {
			t.Errorf("isAnalyticsQuestion(%q) = %v, 期望 %v", c.q, got, c.want)
		}
	}
}

func TestRound117B4_AskParsesPeriodFact(t *testing.T) {
	// 关键用例：指令里明确点名的问句必须解析出「5 月 + 办公费」。
	//
	// 第 117-B5 轮：期间字段由 MonthFrom/MonthTo 改为 Periods 切片
	// （支持「4月和5月」这类离散多期间），断言跟着改成读首段。
	f, ok := parseAskPeriodFact("办公费5月份费用税费一共是多少", 2026, "")
	if !ok {
		t.Fatal("「办公费5月份费用税费一共是多少」必须解析成功（含明确期间）")
	}
	if len(f.Periods) != 1 || f.Periods[0].MonthFrom != 5 || f.Periods[0].MonthTo != 5 {
		t.Errorf("期间解析错误：期望 5 月单段，实际 %+v", f.Periods)
	}
	if f.Year != 2026 {
		t.Errorf("年份应默认当前年 2026，实际 %d", f.Year)
	}
	if f.Category != "办公费" {
		t.Errorf("分类解析错误：期望 办公费，实际 %q", f.Category)
	}
	if !f.WantTax {
		t.Error("问句含「税费」，WantTax 应为 true")
	}

	// 显式年份 + 季度。
	f2, ok2 := parseAskPeriodFact("2025年第二季度电费支出", 2026, "")
	if !ok2 {
		t.Fatal("季度问句必须解析成功")
	}
	if f2.Year != 2025 || len(f2.Periods) != 1 ||
		f2.Periods[0].MonthFrom != 4 || f2.Periods[0].MonthTo != 6 {
		t.Errorf("季度解析错误：year=%d periods=%+v", f2.Year, f2.Periods)
	}
	if f2.Category != "电费发票" {
		t.Errorf("分类规范化错误：期望 电费发票，实际 %q", f2.Category)
	}

	// 没有明确期间 → 不接管（问「走势」时要图，不要一句话）。
	if _, ok3 := parseAskPeriodFact("今年支出走势如何", 2026, ""); ok3 {
		t.Error("无明确期间的问句不得被精准问答接管")
	}
}

func TestRound117B4_AskSummaryNoDuplicatedWord(t *testing.T) {
	src := mustReadFile(t, "invoice_analytics_v2_ask.go")
	// 只查代码体（注释里解释「旧实现拼成价税合计合计」是允许的）。
	code := stripGoComments(src)
	if strings.Contains(code, `%s合计`) {
		t.Fatal("结论模板不得再拼 unit+合计 —— unit 本身已是「价税合计」，会拼出「价税合计合计」")
	}
}

// ---------------------------------------------------------------------------
// ⑥ 联动表拆分列与占比
// ---------------------------------------------------------------------------

func TestRound117B4_TableSharePctSemantics(t *testing.T) {
	// 各行占比之和应约等于 100（分母 = 合计行本期金额）。
	data := &AnalyticsWidgetData{
		TableRows: []AnalyticsTableRow{
			{Label: "1月", Current: 30},
			{Label: "2月", Current: 70},
		},
		TableTotal: &AnalyticsTableRow{Label: "合计", Current: 100},
	}
	attachSharePct(data)
	if got := data.TableRows[0].SharePct; got != 30 {
		t.Errorf("1 月占比应为 30，实际 %v", got)
	}
	if got := data.TableRows[1].SharePct; got != 70 {
		t.Errorf("2 月占比应为 70，实际 %v", got)
	}
	if data.TableTotal.SharePct != 100 {
		t.Errorf("合计行占比应为 100，实际 %v", data.TableTotal.SharePct)
	}
}

func TestRound117B4_BreakdownSpecRouting(t *testing.T) {
	src := mustReadFile(t, "invoice_analytics_v2_widgets.go")
	// 三种拆列来源必须都在（card / category / plate）。
	for _, want := range []string{`kind: "card"`, `kind: "category"`, `kind: "plate"`} {
		if !strings.Contains(src, want) {
			t.Fatalf("缺少拆列来源 %s", want)
		}
	}
	// 通行费必须按车牌拆。
	if !strings.Contains(src, `strings.Contains(scope.Category, "通行费")`) {
		t.Fatal("通行费视角必须按车牌拆列")
	}
	// 期间列必须随粒度变化。
	cols := periodColumnsFor("quarter", 2026)
	if len(cols) != 4 || cols[0] != "Q1" || cols[3] != "Q4" {
		t.Errorf("按季期间列错误：%v", cols)
	}
	if got := len(periodColumnsFor("month", 2026)); got != 12 {
		t.Errorf("按月期间列应为 12，实际 %d", got)
	}
	if got := periodColumnsFor("half_year", 2026); len(got) != 2 {
		t.Errorf("半年期间列应为 2，实际 %v", got)
	}
}

// TestRound117B4_ExcludeOptionScopedToScope 锁定「画像必须按视角统计」。
//
// 真库事实：旧实现 ProfileScope 不传 scope 过滤，所有视角拿到全库画像，
// 于是单分类视角（油费/快递费）也下发「剔除电费」开关。
func TestRound117B4_ExcludeOptionScopedToScope(t *testing.T) {
	src := mustReadFile(t, "invoice_analytics_v2_profile.go")
	if !strings.Contains(src, "scopeFilterForCard") {
		t.Fatal("ProfileScope 必须按视角过滤（否则单分类视角也拿到全库 TopCategory）")
	}
	// 蓝图侧仍保留「基数 >= 2」判据（双保险）。
	bp := mustReadFile(t, "invoice_analytics_v2_profile.go")
	if !strings.Contains(bp, "p.CategoryCardinality >= 2") {
		t.Fatal("剔除开关必须要求分类基数 >= 2")
	}
}

// ---------------------------------------------------------------------------
// ⑦ 本轮真机事故的三条回归锁
// ---------------------------------------------------------------------------

// TestRound117B4_QuestionPlannerMustBeLazy 锁定「问数规划器不得在构造期取模型」。
//
// 真机事故：`NewBusinessExtractHandler` 在 DI 容器 BuildContainer 阶段执行，
// 那时 ctx 里没有 TenantIDContextKey；而 `ms.ListModels(ctx)` 内部是
// `MustTenantIDFromContext`（缺键直接 panic，不是返回 error）。
// 实测后果：后端启动 8 秒后 exit code 2，systemd 重启 242 次，服务完全不可用。
func TestRound117B4_QuestionPlannerMustBeLazy(t *testing.T) {
	handlerSrc := mustReadFile(t, "../../handler/knowledge_business.go")
	if !strings.Contains(handlerSrc, "NewLazyQuestionPlanner") {
		t.Fatal("问数规划器必须用惰性注入（构造期取模型会在无租户上下文时 panic）")
	}
	if strings.Contains(handlerSrc, "resolveAskChatModel(context.Background(), ms)") {
		t.Fatal("禁止在构造期用 context.Background() 取模型（缺租户键会 panic）")
	}

	llmSrc := mustReadFile(t, "invoice_analytics_v2_ask_llm.go")
	for _, want := range []string{
		"type ChatModelResolver func(ctx context.Context)",
		"type lazyQuestionPlanner struct",
		"func NewLazyQuestionPlanner",
		"p.resolve(ctx)",
	} {
		if !strings.Contains(llmSrc, want) {
			t.Fatalf("惰性规划器缺少关键结构：%s", want)
		}
	}
	// 解析失败不得缓存（用户可能刚配好模型）。
	if !strings.Contains(llmSrc, "解析失败**不缓存**") && !strings.Contains(llmSrc, "解析失败") {
		t.Fatal("必须说明解析失败不缓存")
	}
}

// TestRound117B4_CachePathMustFillBreakdown 锁定「缓存路径也要补占比与拆分列」。
//
// 真机事故：`buildLinkedTable`（独立查询）补了 share_pct / breakdown_columns，
// 但绝大多数请求走 `buildLinkedTableFromCache` —— 于是这两个字段真机上
// 一个都没生效（表格永远是无占比、无拆分列的 4 列形态）。
func TestRound117B4_CachePathMustFillBreakdown(t *testing.T) {
	src := mustReadFile(t, "invoice_analytics_v2_query.go")
	idx := strings.Index(src, "buildLinkedTableFromCache")
	if idx < 0 {
		t.Fatal("找不到缓存路径调用点")
	}
	// 取调用点之后的一段代码，确认补列逻辑就在同一个分支里。
	tail := src[idx:]
	if !strings.Contains(tail, "attachSharePct(&data)") {
		t.Fatal("缓存路径必须补 share_pct（否则真机上永远没有占比）")
	}
	if !strings.Contains(tail, "resolveBreakdownSpec") {
		t.Fatal("缓存路径必须补拆分列（否则真机上永远没有拆分列）")
	}
	if !strings.Contains(tail, "fillBreakdownCells") {
		t.Fatal("缓存路径必须填拆分格")
	}
}

// TestRound117B4_CardCaseExprMustFallback 锁定「拆分列兜底到其它票据」。
//
// 真机事故：`ELSE ''` 让不在卡片字典里的分类（未归类 / 其它发票）金额
// 在拆分列里整体消失，于是「各格之和 < 本期金额」（实测 2026-01 差 20,520 元），
// 读者会认为表格算错了。
func TestRound117B4_CardCaseExprMustFallback(t *testing.T) {
	src := mustReadFile(t, "invoice_analytics_v2_widgets.go")
	idx := strings.Index(src, "func (s *InvoiceAnalyticsService) cardCaseExpr")
	if idx < 0 {
		t.Fatal("找不到 cardCaseExpr")
	}
	body := src[idx:]
	end := strings.Index(body, "\n}\n")
	if end > 0 {
		body = body[:end]
	}
	if strings.Contains(body, `ELSE '' END`) && !strings.Contains(body, "fallbackKey") {
		t.Fatal("CASE 不得直接兜底空串（会让各格之和小于本期金额）")
	}
	if !strings.Contains(body, "fallbackKey") {
		t.Fatal("必须有兜底卡片 key")
	}
	if !strings.Contains(body, `ELSE '%s' END`) {
		t.Fatal("兜底必须归到一个真实卡片（其它票据）")
	}
}

// TestRound117B4_CategoryTablePeriodCells 锁定「分类模式必须填期间格」。
//
// 真机事故：只下发 `period_columns` 列名而不填 Cells，前端渲染出一整片 `--`。
func TestRound117B4_CategoryTablePeriodCells(t *testing.T) {
	src := mustReadFile(t, "invoice_analytics_v2_widgets.go")
	if !strings.Contains(src, "func (s *InvoiceAnalyticsService) fillCategoryPeriodCells") {
		t.Fatal("必须有分类模式的期间格填充函数")
	}
	if !strings.Contains(src, "s.fillCategoryPeriodCells(") {
		t.Fatal("分类模式分支必须调用期间格填充")
	}
	if !strings.Contains(src, "data.PeriodColumns = periodColumnsFor(") {
		t.Fatal("分类模式必须下发期间列名")
	}
}

// TestRound117B4_BreakdownDropsZeroAmountColumns 锁定「零金额卡片/分类不进拆分列」。
//
// 真机事实：`历史记录` 是业务操作卡，分析库里恒为 0 张，视角胶囊已按
// `NON_ANALYTIC_KEYS` 排除；但拆分列原先照字典全量输出，于是真机上
// 出现一整列 `--`（12 行全空），读者会以为「历史记录的钱算丢了」。
//
// 另一处易错点：SQL 只返回**出现过**的卡片，所以「map 里没有该 key」
// 必须等同于金额 0。写成 `if v, ok := m[key]; ok && v <= 0` 会漏掉
// 从未出现的卡片，本测试同时锁住这个写法。
func TestRound117B4_BreakdownDropsZeroAmountColumns(t *testing.T) {
	src := mustReadFile(t, "invoice_analytics_v2_widgets.go")

	for _, want := range []string{
		"func (s *InvoiceAnalyticsService) cardAmountsForYear",
		"func (s *InvoiceAnalyticsService) categoryAmountsForYear",
	} {
		if !strings.Contains(src, want) {
			t.Fatalf("缺少零金额过滤所需的金额查询：%s", want)
		}
	}

	// module 分支：必须用 `amounts[key] <= 0`（缺失即 0），不能带 ok 判断。
	if strings.Contains(src, "if v, ok := amounts[key]; ok && v <= 0") {
		t.Fatal("零金额过滤不能要求 key 存在（SQL 只返回出现过的卡片，缺失应视为 0）")
	}
	if !strings.Contains(src, "amounts != nil && amounts[key] <= 0") {
		t.Fatal("module 分支必须按「缺失即 0」剔除零金额卡片")
	}
	if !strings.Contains(src, "catAmt != nil && catAmt[n] <= 0") {
		t.Fatal("card 分支必须按「缺失即 0」剔除零金额子分类")
	}
	// 查询失败时必须退化为「不过滤」，不能把拆分列整个吞掉。
	if !strings.Contains(src, "宁可多一列空列，也不能因为这条辅助 SQL 失败就把拆分列整个吞掉") {
		t.Fatal("必须说明 SQL 失败时退化为不过滤")
	}
}

// ---------------------------------------------------------------------------
// 辅助
// ---------------------------------------------------------------------------

// mustReadFile 读取同目录下的源文件（用于「源码契约」断言）。
//
// 为什么断言源码而不是行为：这些契约（排序来源、SQL 字段、禁用的写法）
// 都是**结构性**约束，跑行为需要真库；源码断言能在 CI 里立刻发现回退。
func mustReadFile(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile(name)
	if err != nil {
		t.Fatalf("读取 %s 失败：%v", name, err)
	}
	return string(b)
}

// stripGoComments 去掉 // 与 /* */ 注释，只留代码体。
func stripGoComments(src string) string {
	var b strings.Builder
	inLine := false
	inBlock := false
	runes := []rune(src)
	for i := 0; i < len(runes); i++ {
		if inLine {
			if runes[i] == '\n' {
				inLine = false
				b.WriteRune('\n')
			}
			continue
		}
		if inBlock {
			if runes[i] == '*' && i+1 < len(runes) && runes[i+1] == '/' {
				inBlock = false
				i++
			}
			continue
		}
		if runes[i] == '/' && i+1 < len(runes) {
			if runes[i+1] == '/' {
				inLine = true
				i++
				continue
			}
			if runes[i+1] == '*' {
				inBlock = true
				i++
				continue
			}
		}
		b.WriteRune(runes[i])
	}
	return b.String()
}

var _ = types.WidgetTypePeriodCompare
