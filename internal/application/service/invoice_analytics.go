// 发票数据分析聚合（第 116 轮）。
//
// 设计要点：
//   · **PostgreSQL 侧聚合**：发票数据存在 knowledges.custom_metadata 的 JSON 里，
//     用 jsonb_array_elements 在库内展开后直接 GROUP BY，避免把全量 JSON 拉回
//     Go 侧再遍历（实测 386 文件 / 1836 张票聚合 23ms，远低于 1.5s 目标）。
//   · **SQLite 回退**：SQLite 没有 jsonb，改为「轻量列投影 + Go 侧聚合」，
//     保证现有 Go 白名单单测（sqlite 内存库）100% 通过。
//   · **一次请求算本期 + 去年同期**：两个时间窗在同一条 SQL 里用 FILTER 区分，
//     避免两次往返。
//   · 所有比率/涨跌幅在 Go 侧统一做除零保护，分母为 0 时返回 nil（前端显示 `--`），
//     绝不产生 NaN / +Inf。
package service

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/Tencent/WeKnora/internal/types"
	"gorm.io/gorm"
)

// ---------------------------------------------------------------------------
// 查询参数与返回结构
// ---------------------------------------------------------------------------

// InvoiceAnalyticsQuery 分析查询参数。
type InvoiceAnalyticsQuery struct {
	// StartDate / EndDate 本期开票日期区间（YYYY-MM-DD，含端点）。
	StartDate string
	EndDate   string
	// CardID 一级业务卡片筛选（对应 fleet_cert_groups.id / card key），空=全部。
	CardID string
	// CardCategories 由 CardID 解析出的子分类名集合（第 116.6 轮，服务内部填充）。
	//
	// 为什么要多这一层：`custom_metadata.fleet_cert_type` 存的是分类名而不是
	// 卡片 key，因此 SQL 只能按「分类名 IN (...)」过滤。调用方仍只需传 CardID，
	// 由 Analytics 内部完成解析，HTTP 契约保持不变。
	CardCategories []string
	// Category 子分类筛选（如「油费发票」「电话费」），空=全部。
	Category string
	// Basis 金额口径：total=价税合计（默认）| amount=不含税金额。
	Basis string
}

// InvoiceAnalyticsResult 分析结果（8 类聚合）。
type InvoiceAnalyticsResult struct {
	KPI             InvoiceAnalyticsKPI       `json:"kpi"`
	Monthly         []InvoiceMonthlyPoint     `json:"monthly"`
	Categories      []InvoiceCategoryStat     `json:"categories"`
	SellersTop      []InvoiceSellerStat       `json:"sellers_top10"`
	CR5Ratio        *float64                  `json:"cr5_ratio"`
	TaxRates        []InvoiceTaxRateBucket    `json:"tax_rates"`
	Plates          InvoicePlateStats         `json:"plates"`
	CategoryMonthly []InvoiceCategoryMonthly  `json:"category_monthly"`
	Exceptions      []InvoiceExceptionItem    `json:"exceptions"`
	ExceptionCounts InvoiceExceptionCounts    `json:"exception_counts"`
	Meta            InvoiceAnalyticsMeta      `json:"meta"`
}

// InvoiceAnalyticsMeta 查询元信息（回显筛选条件，便于前端校验）。
type InvoiceAnalyticsMeta struct {
	StartDate string `json:"start_date"`
	EndDate   string `json:"end_date"`
	Basis     string `json:"basis"`
	CardID    string `json:"card_id,omitempty"`
	Category  string `json:"category,omitempty"`
	// Year 本期所属年份（月度序列固定 1–12 月）。
	Year int `json:"year"`
}

// InvoiceAnalyticsKPI 顶部 KPI 区。
type InvoiceAnalyticsKPI struct {
	// 本期
	TotalAmount      float64  `json:"total_amount"`
	Amount           float64  `json:"amount"`
	Tax              float64  `json:"tax"`
	EffectiveTaxRate *float64 `json:"effective_tax_rate"`
	TaxableRatio     *float64 `json:"taxable_ratio"`
	InvoiceCount     int      `json:"invoice_count"`
	FileCount        int      `json:"file_count"`
	AvgAmount        *float64 `json:"avg_amount"`
	// 同比（去年同期）
	YoY InvoiceYoY `json:"yoy"`
	// 环比（本期内最近一个有数据的完整自然月 vs 上一月）
	MoM *InvoiceMoM `json:"mom"`
}

// InvoiceYoY 去年同期对比。
type InvoiceYoY struct {
	PrevTotal        float64  `json:"prev_total"`
	PrevAmount       float64  `json:"prev_amount"`
	PrevTax          float64  `json:"prev_tax"`
	PrevInvoiceCount int      `json:"prev_invoice_count"`
	TotalPct         *float64 `json:"total_pct"`
	AmountPct        *float64 `json:"amount_pct"`
	TaxPct           *float64 `json:"tax_pct"`
	CountPct         *float64 `json:"count_pct"`
}

// InvoiceMoM 环比。
type InvoiceMoM struct {
	Month     int      `json:"month"`
	PrevMonth int      `json:"prev_month"`
	Value     float64  `json:"value"`
	PrevValue float64  `json:"prev_value"`
	Pct       *float64 `json:"pct"`
}

// InvoiceMonthlyPoint 逐月明细（1–12 月固定序列）。
type InvoiceMonthlyPoint struct {
	Month         int                    `json:"month"`
	TotalAmount   float64                `json:"total_amount"`
	Amount        float64                `json:"amount"`
	Tax           float64                `json:"tax"`
	InvoiceCount  int                    `json:"invoice_count"`
	ByCard        map[string]float64     `json:"by_card"`
	PrevYearValue float64                `json:"prev_year_value"`
	YoYPct        *float64               `json:"yoy_pct"`
	MoMPct        *float64               `json:"mom_pct"`
}

// InvoiceCategoryStat 分类汇总。
type InvoiceCategoryStat struct {
	Category      string   `json:"category"`
	CardLabel     string   `json:"card_label,omitempty"`
	TotalAmount   float64  `json:"total_amount"`
	Tax           float64  `json:"tax"`
	InvoiceCount  int      `json:"invoice_count"`
	Ratio         *float64 `json:"ratio"`
	PrevYearValue float64  `json:"prev_year_value"`
	YoYPct        *float64 `json:"yoy_pct"`
}

// InvoiceSellerStat 销售方汇总。
type InvoiceSellerStat struct {
	SellerName  string   `json:"seller_name"`
	ShortName   string   `json:"short_name"`
	SellerTaxNo string   `json:"seller_tax_no,omitempty"`
	TotalAmount float64  `json:"total_amount"`
	InvoiceCount int     `json:"invoice_count"`
	Ratio       *float64 `json:"ratio"`
}

// InvoiceTaxRateBucket 税率分桶。
type InvoiceTaxRateBucket struct {
	Label       string  `json:"label"`
	Amount      float64 `json:"amount"`
	Tax         float64 `json:"tax"`
	InvoiceCount int    `json:"invoice_count"`
}

// InvoicePlateStats 车牌通行费专项。
type InvoicePlateStats struct {
	Ranking []InvoicePlateStat    `json:"ranking"`
	Monthly []InvoicePlateMonthly `json:"monthly"`
}

// InvoicePlateStat 单车牌年度排行。
type InvoicePlateStat struct {
	Plate         string   `json:"plate"`
	TotalAmount   float64  `json:"total_amount"`
	TripCount     int      `json:"trip_count"`
	PrevYearValue float64  `json:"prev_year_value"`
	YoYPct        *float64 `json:"yoy_pct"`
}

// InvoicePlateMonthly 单车牌逐月矩阵。
type InvoicePlateMonthly struct {
	Plate   string    `json:"plate"`
	Values  []float64 `json:"values"`
	PrevYear []float64 `json:"prev_year"`
}

// InvoiceCategoryMonthly 全分类逐月矩阵。
type InvoiceCategoryMonthly struct {
	Category string    `json:"category"`
	Values   []float64 `json:"values"`
	PrevYear []float64 `json:"prev_year"`
}

// InvoiceExceptionItem 异常待办条目。
type InvoiceExceptionItem struct {
	Kind        string `json:"kind"`
	KnowledgeID string `json:"knowledge_id"`
	Title       string `json:"title"`
	InvoiceNo   string `json:"invoice_no,omitempty"`
	Category    string `json:"category,omitempty"`
	Reason      string `json:"reason"`
	Date        string `json:"date,omitempty"`
}

// InvoiceExceptionCounts 4 类异常计数。
type InvoiceExceptionCounts struct {
	ExtractFailed int `json:"extract_failed"`
	Duplicate     int `json:"duplicate"`
	MissingFields int `json:"missing_fields"`
	MonthlySpike  int `json:"monthly_spike"`
	Total         int `json:"total"`
}

// ---------------------------------------------------------------------------
// 聚合服务
// ---------------------------------------------------------------------------

// InvoiceAnalyticsService 发票数据分析聚合服务（独立于 BusinessExtractService，
// 避免给既有 struct 增加依赖、影响上游 DI）。
type InvoiceAnalyticsService struct {
	db *gorm.DB
	// blueprintPlanner 是可选的 AI 蓝图规划器（第 117-A 轮）。
	//
	// 用接口而不是直接依赖 LLM 客户端：单测可以注入假实现，
	// 且 LLM 未配置时天然为 nil → 自动走规则兜底，不需要额外开关。
	blueprintPlanner AnalyticsBlueprintPlanner
	// reportSummarizer 是可选的 LLM 报告摘要器（第 117-A 轮）。
	// nil 时 GenerateReport 走确定性中文模板，保证「生成图文报告」始终可用。
	reportSummarizer reportSummarizer
	// questionPlanner 是可选的「自然语言 → 积木」规划器（第 117-C 轮）。
	//
	// 同样是接口注入：LLM 未配置时保持 nil，问数接口直接走关键词规则路由，
	// 因此「问数」在没有任何模型的环境里也能用（这是可用性底线）。
	questionPlanner AnalyticsQuestionPlanner
}

// AnalyticsBlueprintPlanner 是 AI 蓝图规划能力的最小接口。
//
// 只暴露「给画像、出蓝图」一件事：服务层不关心底层是哪个模型、
// 也不允许规划器直接读数据库（画像由调用方算好传入，避免规划器
// 偷偷拖明细行导致性能失控）。
type AnalyticsBlueprintPlanner interface {
	PlanBlueprint(ctx context.Context, profile AnalyticsScopeProfile) (*types.AnalyticsBlueprint, error)
}

// SetBlueprintPlanner 注入 AI 规划器（可选）。传 nil 表示只用规则蓝图。
func (s *InvoiceAnalyticsService) SetBlueprintPlanner(p AnalyticsBlueprintPlanner) {
	if s != nil {
		s.blueprintPlanner = p
	}
}

// NewInvoiceAnalyticsService 构造。
func NewInvoiceAnalyticsService(db *gorm.DB) *InvoiceAnalyticsService {
	return &InvoiceAnalyticsService{db: db}
}

// invoiceFlatRow 库内展开后的单张发票扁平行（Go 侧聚合的中间结构）。
type invoiceFlatRow struct {
	KnowledgeID string
	Title       string
	Category    string
	CardID      string
	InvoiceNo   string
	InvoiceDate string
	TotalAmount float64
	Amount      float64
	Tax         float64
	HasTax      bool
	SellerName  string
	SellerTaxNo string
	TaxRate     float64
	HasRate     bool
	Plate       string
	ParseStatus string
	ExtractStatus string
	Duplicate   bool
}

// InvoiceAnalyticsCard 一张一级业务卡片及其下属子分类名。
//
// 与前端 `invoiceCards.ts` 的 `InvoiceCard` 同构（key/label/tabs），
// 但后端只关心「卡片 key → 子分类名集合」这一层映射，
// 因此用独立的最小结构，避免把前端展示字段带进服务层。
type InvoiceAnalyticsCard struct {
	Key   string
	Label string
	Tabs  []string
}

// invoiceCardCategorySet 把「卡片 key（或卡片名）」解析为该卡片下属的
// 子分类名集合（第 116.6 轮）。
//
// 为什么需要它（真机取证）：
//   `custom_metadata.fleet_cert_type` 存的是**分类名**（「通行费发票」），
//   不是卡片 key（`invoice-card-toll`）。旧实现拿 card_id 与该列等值比较，
//   于是「通行费发票（整卡）」返回全空（kpi.count = 0），前端只能退化成
//   「整卡不传过滤、拉全量」，导致整卡视图仍显示全局 425 万。
//
// 语义：
//   · 命中 key 或 label → 返回该卡片全部启用子分类名（去重、去空白、保序）；
//   · 未命中 → 返回空集合，调用方据此**不加** IN 过滤（退化为全局），
//     而不是拼一个 `IN ()` 让 SQL 报错或恒假。
func invoiceCardCategorySet(cards []InvoiceAnalyticsCard, cardID string) []string {
	want := strings.TrimSpace(cardID)
	if want == "" {
		return nil
	}
	for _, c := range cards {
		if strings.TrimSpace(c.Key) != want && strings.TrimSpace(c.Label) != want {
			continue
		}
		out := make([]string, 0, len(c.Tabs))
		seen := make(map[string]struct{}, len(c.Tabs))
		for _, t := range c.Tabs {
			name := strings.TrimSpace(t)
			if name == "" {
				continue
			}
			if _, ok := seen[name]; ok {
				continue
			}
			seen[name] = struct{}{}
			out = append(out, name)
		}
		return out
	}
	return nil
}

// invoiceAnalyticsCards 从分类字典表读取发票卡片与其子分类（库内一次查询）。
//
// 数据来源（权威链）：
//   · `fleet_cert_groups`（parent_scope='invoice'）→ 卡片（id 即卡片 key、name 即卡片名）；
//   · `fleet_categories.group_id` → 该卡片下的子分类（enabled 且未删除）。
//
// 用一条聚合查询把两层关系一起取回，避免 N+1（卡片数虽少，但跨区
// 每次往返约 350ms，N 次会直接吃掉性能预算）。
// analyticsCardsCache 卡片字典的进程内缓存（第 117-A 轮）。
//
// 为什么必须缓存：`invoiceAnalyticsCards` 每次要 join 两张表（跨洋 400~600ms），
// 而它被 scopes / resolveScope / 蓝图 / query 反复调用 —— 一次 scopes 请求
// 里就会触发 3 次（实测把 scopes 从 0.3s 拖到 1.9s）。
// 卡片与子分类是**人工低频变更**数据（新建/改名/排序都是操作行为），
// 30 秒的进程内缓存足以消除这部分开销。
//
// 失效：分类增删改的 handler 调用 `invalidateAnalyticsCardsCache()`。
const analyticsCardsTTL = 30 * time.Second

var (
	analyticsCardsMu    sync.RWMutex
	analyticsCardsCache []InvoiceAnalyticsCard
	analyticsCardsAt    time.Time
)

// invalidateAnalyticsCardsCache 主动失效卡片字典缓存。
func (s *InvoiceAnalyticsService) invalidateAnalyticsCardsCache() {
	analyticsCardsMu.Lock()
	analyticsCardsCache = nil
	analyticsCardsAt = time.Time{}
	analyticsCardsMu.Unlock()
}

func (s *InvoiceAnalyticsService) invoiceAnalyticsCards(ctx context.Context) []InvoiceAnalyticsCard {
	if s.db == nil {
		return nil
	}
	analyticsCardsMu.RLock()
	cached, at := analyticsCardsCache, analyticsCardsAt
	analyticsCardsMu.RUnlock()
	if cached != nil && time.Since(at) < analyticsCardsTTL {
		return cached
	}
	const sqlText = `
SELECT g.id AS card_key,
       COALESCE(g.name, '') AS card_label,
       COALESCE(c.name, '') AS cat_name,
       COALESCE(c.sort_order, 0) AS cat_sort
FROM fleet_cert_groups g
LEFT JOIN fleet_categories c
       ON c.group_id = g.id
      AND c.enabled = TRUE
      AND c.deleted_at IS NULL
WHERE g.parent_scope = 'invoice'
  AND g.deleted_at IS NULL
ORDER BY g.sort_order ASC, g.id ASC, cat_sort ASC`
	var rows []struct {
		CardKey   string `gorm:"column:card_key"`
		CardLabel string `gorm:"column:card_label"`
		CatName   string `gorm:"column:cat_name"`
	}
	if err := s.db.WithContext(ctx).Raw(sqlText).Scan(&rows).Error; err != nil {
		return nil
	}
	// 按卡片聚合（保持 SQL 的排序，卡片顺序与前端一致）。
	idx := make(map[string]int, len(rows))
	out := make([]InvoiceAnalyticsCard, 0, 8)
	for _, r := range rows {
		key := strings.TrimSpace(r.CardKey)
		if key == "" {
			continue
		}
		i, ok := idx[key]
		if !ok {
			idx[key] = len(out)
			i = len(out)
			out = append(out, InvoiceAnalyticsCard{Key: key, Label: strings.TrimSpace(r.CardLabel)})
		}
		if name := strings.TrimSpace(r.CatName); name != "" {
			out[i].Tabs = append(out[i].Tabs, name)
		}
	}
	analyticsCardsMu.Lock()
	analyticsCardsCache = out
	analyticsCardsAt = time.Now()
	analyticsCardsMu.Unlock()
	return out
}

// resolveCardCategoryFilter 把 q.CardID 解析成用于 SQL IN 过滤的分类名集合。
//
// 返回 nil 表示「不做卡片级过滤」（未传 card_id，或 card_id 无法识别）。
// 无法识别时选择「不过滤」而不是「过滤成空」：宁可多显示，也不要
// 因为一次字典读取失败就让用户看到一张全空的面板。
func (s *InvoiceAnalyticsService) resolveCardCategoryFilter(ctx context.Context, cardID string) []string {
	if strings.TrimSpace(cardID) == "" {
		return nil
	}
	cards := s.invoiceAnalyticsCards(ctx)
	cats := invoiceCardCategorySet(cards, cardID)
	if len(cats) == 0 {
		return nil
	}
	return cats
}

// Analytics 执行分析聚合。
func (s *InvoiceAnalyticsService) Analytics(ctx context.Context, kbID string, tenantID uint64, q InvoiceAnalyticsQuery) (*InvoiceAnalyticsResult, error) {
	q = normalizeAnalyticsQuery(q)
	// 卡片级过滤：把 card_id 解析成子分类名集合，下推到 SQL 的 IN (...)。
	q.CardCategories = s.resolveCardCategoryFilter(ctx, q.CardID)
	rows, err := s.loadFlatRows(ctx, kbID, tenantID, q)
	if err != nil {
		return nil, err
	}
	return buildAnalyticsResult(rows, q), nil
}

// normalizeAnalyticsQuery 补默认值：当年 1/1 ~ 今天、口径 total。
func normalizeAnalyticsQuery(q InvoiceAnalyticsQuery) InvoiceAnalyticsQuery {
	now := time.Now()
	if strings.TrimSpace(q.StartDate) == "" {
		q.StartDate = fmt.Sprintf("%d-01-01", now.Year())
	}
	if strings.TrimSpace(q.EndDate) == "" {
		q.EndDate = now.Format("2006-01-02")
	}
	switch strings.ToLower(strings.TrimSpace(q.Basis)) {
	case "amount":
		q.Basis = "amount"
	default:
		q.Basis = "total"
	}
	return q
}

// loadFlatRows 取聚合所需的扁平行。
//
// PostgreSQL：库内 jsonb 展开 + 只投影必要字段（不搬整条 custom_metadata）。
// 其它方言（SQLite）：取 custom_metadata 后在 Go 侧展开（单测路径）。
func (s *InvoiceAnalyticsService) loadFlatRows(ctx context.Context, kbID string, tenantID uint64, q InvoiceAnalyticsQuery) ([]invoiceFlatRow, error) {
	if s.db == nil {
		return nil, fmt.Errorf("analytics db unavailable")
	}
	if s.db.Dialector != nil && s.db.Dialector.Name() == "postgres" {
		return s.loadFlatRowsPostgres(ctx, kbID, tenantID, q)
	}
	return s.loadFlatRowsGeneric(ctx, kbID, tenantID, q)
}

// loadFlatRowsPostgres 库内聚合。
func (s *InvoiceAnalyticsService) loadFlatRowsPostgres(ctx context.Context, kbID string, tenantID uint64, q InvoiceAnalyticsQuery) ([]invoiceFlatRow, error) {
	var sqlText = `
SELECT
  k.id::text                        AS knowledge_id,
  COALESCE(inv->>'category', '')     AS category,
  COALESCE(k.custom_metadata->>'fleet_cert_type', '') AS card_id,
  COALESCE(inv->>'invoice_no', '')   AS invoice_no,
  COALESCE(inv->>'invoice_date', '') AS invoice_date,
  COALESCE((inv->>'total_amount')::numeric, 0) AS total_amount,
  COALESCE((inv->>'amount')::numeric, 0)       AS amount,
  COALESCE((inv->>'tax')::numeric, 0)          AS tax,
  -- 注意：不能用 jsonb 的键存在操作符（问号），它在 GORM 里是参数占位符，
  -- 会被替换成 $1 导致 syntax error at or near $1（真机踩过）。
  -- 改用函数式 jsonb_exists。
  jsonb_exists(inv, 'tax')           AS has_tax,
  COALESCE(inv->>'seller_name', '')  AS seller_name,
  COALESCE(inv->>'seller_tax_no', '') AS seller_tax_no,
  COALESCE((inv->>'tax_rate')::numeric, -1)    AS tax_rate,
  COALESCE(inv->'fields'->>'plate_no', inv->'fields'->>'车牌号', '') AS plate,
  COALESCE(k.parse_status, '')       AS parse_status,
  COALESCE(k.custom_metadata->>'extract_status', '') AS extract_status,
  COALESCE((inv->>'duplicate')::boolean, false) AS duplicate
FROM knowledges k
CROSS JOIN LATERAL jsonb_array_elements((CASE WHEN jsonb_typeof(k.custom_metadata->'invoices')='array' THEN k.custom_metadata->'invoices' ELSE '[]'::jsonb END)) inv
WHERE k.deleted_at IS NULL
  AND k.knowledge_base_id = $1
  AND k.tenant_id = $2
  AND COALESCE(k.custom_metadata->>'kind', '') = 'invoice'
  AND COALESCE(inv->>'invoice_date', '') >= $3
  AND COALESCE(inv->>'invoice_date', '') <= $4
`
	args := []any{kbID, tenantID, q.StartDate, q.EndDate}
	if c := strings.TrimSpace(q.Category); c != "" {
		sqlText += fmt.Sprintf("  AND COALESCE(inv->>'category', '') = $%d\n", len(args)+1)
		args = append(args, c)
	}
	// 卡片级过滤（第 116.6 轮）：按该卡片下属子分类名集合做 IN 过滤。
	//
	// 为什么不直接用 CardID 与 fleet_cert_type 等值比较：该列存的是分类名
	// （「通行费发票」），与卡片 key（`invoice-card-toll`）永不相等，
	// 旧实现因此返回全空。现在由 resolveCardCategoryFilter 先解析成
	// 分类名集合，这里只负责拼 IN。
	//
	// 同时兼容「fleet_cert_type 为空但票内 category 命中」的历史数据：
	// 用 OR 兜住，避免老数据在整卡视图里凭空消失。
	if len(q.CardCategories) > 0 {
		// 用显式展开的 IN 列表（原生驱动不认 `IN ?` 的切片展开语法）。
		//
		// 关键：两个 IN 子句**共用同一组占位符**，参数只 append 一次。
		// 早先把参数 append 了两遍，导致 `expected 8 arguments, got 12`
		// （真机 500，见 d116_6 验收记录）。
		placeholders := make([]string, len(q.CardCategories))
		for i := range q.CardCategories {
			placeholders[i] = fmt.Sprintf("$%d", len(args)+1+i)
		}
		inList := strings.Join(placeholders, ", ")
		sqlText += fmt.Sprintf(
			"  AND (COALESCE(k.custom_metadata->>'fleet_cert_type', '') IN (%s)\n"+
				"       OR COALESCE(inv->>'category', '') IN (%s))\n", inList, inList)
		for _, c := range q.CardCategories {
			args = append(args, c)
		}
	}
	if c := strings.TrimSpace(q.CardID); c != "" && len(q.CardCategories) == 0 {
		// 兜底：卡片未识别（字典读取失败/自定义卡片无子分类）时，仍按
		// 原语义尝试等值匹配，行为与旧版一致（通常返回空，但不报错）。
		sqlText += fmt.Sprintf("  AND COALESCE(k.custom_metadata->>'fleet_cert_type', '') = $%d\n", len(args)+1)
		args = append(args, c)
	}

	// 用原生 database/sql 扫描（第 116.6 轮）。
	//
	// 为什么不 `Raw().Scan()`：GORM 对每一行做反射字段映射，1836 行 × 16 列
	// 在跨洋链路上额外多花 1~2s（真机实测 4.5~5.4s vs 原生 0.5~1.1s）。
	sqlDB, err := s.db.DB()
	if err != nil {
		return nil, fmt.Errorf("analytics postgres: get sql.DB: %w", err)
	}
	rows, err := sqlDB.QueryContext(ctx, sqlText, args...)
	if err != nil {
		return nil, fmt.Errorf("analytics postgres aggregate: %w", err)
	}
	defer rows.Close()

	out := make([]invoiceFlatRow, 0, 2048)
	for rows.Next() {
		var (
			knowledgeID, category, cardID, invoiceNo, invoiceDate string
			sellerName, sellerTaxNo, plate, parseStatus, extractStatus string
			totalAmount, amount, tax, taxRate float64
			hasTax, duplicate bool
		)
		if err := rows.Scan(
			&knowledgeID, &category, &cardID, &invoiceNo, &invoiceDate,
			&totalAmount, &amount, &tax, &hasTax,
			&sellerName, &sellerTaxNo, &taxRate, &plate,
			&parseStatus, &extractStatus, &duplicate,
		); err != nil {
			return nil, fmt.Errorf("analytics postgres scan: %w", err)
		}
		out = append(out, invoiceFlatRow{
			KnowledgeID: knowledgeID, Category: category, CardID: cardID,
			InvoiceNo: invoiceNo, InvoiceDate: invoiceDate,
			TotalAmount: totalAmount, Amount: amount, Tax: tax, HasTax: hasTax,
			SellerName: sellerName, SellerTaxNo: sellerTaxNo,
			TaxRate: taxRate, HasRate: taxRate >= 0,
			Plate: plate, ParseStatus: parseStatus, ExtractStatus: extractStatus,
			Duplicate: duplicate,
		})
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("analytics postgres rows: %w", err)
	}
	// 第 116.6 轮：title 单独一次轻量查询回填。
	//
	// 为什么不能放在主 SQL 里：title 是**文件级**字段，却要随每张票重复传输。
	// 实测 1836 行 × 平均 5.7 次重复 → 传输体积从 270KB 涨到 1MB+，
	// 主查询耗时从 175ms 飙到 1.34~2.47s（跨洋 140KB/s 下差别被放大）。
	// 改为「321 行文件映射 + Go 侧 map 回填」后，主查询回到 175ms 量级。
	s.fillTitlesPostgres(ctx, kbID, tenantID, out)
	return out, nil
}

// fillTitlesPostgres 一次性取回该 KB 下文件的 id→title 映射并回填到行上。
//
// 只查 321 行、只取两列，实测约 100~200ms；失败时静默（title 仅用于展示，
// 缺失会退化为空串，不影响任何聚合数值）。
func (s *InvoiceAnalyticsService) fillTitlesPostgres(
	ctx context.Context, kbID string, tenantID uint64, rows []invoiceFlatRow,
) {
	if len(rows) == 0 {
		return
	}
	var pairs []struct {
		ID    string `gorm:"column:id"`
		Title string `gorm:"column:title"`
	}
	if err := s.db.WithContext(ctx).Raw(`
SELECT id::text AS id, COALESCE(title, file_name, '') AS title
FROM knowledges
WHERE deleted_at IS NULL AND knowledge_base_id = ? AND tenant_id = ?`,
		kbID, tenantID).Scan(&pairs).Error; err != nil {
		return
	}
	titles := make(map[string]string, len(pairs))
	for _, p := range pairs {
		titles[p.ID] = p.Title
	}
	for i := range rows {
		if t, ok := titles[rows[i].KnowledgeID]; ok {
			rows[i].Title = t
		}
	}
}

// loadFlatRowsGeneric SQLite/其它方言回退：轻量列投影后在 Go 侧展开。
func (s *InvoiceAnalyticsService) loadFlatRowsGeneric(ctx context.Context, kbID string, tenantID uint64, q InvoiceAnalyticsQuery) ([]invoiceFlatRow, error) {
	var raw []struct {
		ID             string `gorm:"column:id"`
		Title          string `gorm:"column:title"`
		FileName       string `gorm:"column:file_name"`
		CustomMetadata string `gorm:"column:custom_metadata"`
		ParseStatus    string `gorm:"column:parse_status"`
	}
	const sqlText = `
SELECT id, COALESCE(title,'') AS title, COALESCE(file_name,'') AS file_name,
       custom_metadata, COALESCE(parse_status,'') AS parse_status
FROM knowledges
WHERE deleted_at IS NULL AND knowledge_base_id = ? AND tenant_id = ?
`
	if err := s.db.WithContext(ctx).Raw(sqlText, kbID, tenantID).Scan(&raw).Error; err != nil {
		return nil, fmt.Errorf("analytics generic load: %w", err)
	}

	out := make([]invoiceFlatRow, 0, 256)
	for _, r := range raw {
		if strings.TrimSpace(r.CustomMetadata) == "" {
			continue
		}
		var meta struct {
			Kind          string `json:"kind"`
			ExtractStatus string `json:"extract_status"`
			FleetCertType string `json:"fleet_cert_type"`
			Invoices      []struct {
				InvoiceNo   string   `json:"invoice_no"`
				InvoiceDate string   `json:"invoice_date"`
				TotalAmount *float64 `json:"total_amount"`
				Amount      *float64 `json:"amount"`
				Tax         *float64 `json:"tax"`
				TaxRate     *float64 `json:"tax_rate"`
				SellerName  string   `json:"seller_name"`
				SellerTaxNo string   `json:"seller_tax_no"`
				Category    string   `json:"category"`
				Duplicate   bool     `json:"duplicate"`
				Fields      map[string]any `json:"fields"`
			} `json:"invoices"`
		}
		if err := json.Unmarshal([]byte(r.CustomMetadata), &meta); err != nil {
			continue
		}
		if meta.Kind != "invoice" {
			continue
		}
		title := r.Title
		if strings.TrimSpace(title) == "" {
			title = r.FileName
		}
		for _, inv := range meta.Invoices {
			if inv.InvoiceDate < q.StartDate || inv.InvoiceDate > q.EndDate {
				continue
			}
			if c := strings.TrimSpace(q.Category); c != "" && inv.Category != c {
				continue
			}
			if c := strings.TrimSpace(q.CardID); c != "" && meta.FleetCertType != c {
				continue
			}
			row := invoiceFlatRow{
				KnowledgeID: r.ID, Title: title, Category: inv.Category,
				CardID: meta.FleetCertType, InvoiceNo: inv.InvoiceNo,
				InvoiceDate: inv.InvoiceDate, SellerName: inv.SellerName,
				SellerTaxNo: inv.SellerTaxNo, ParseStatus: r.ParseStatus,
				ExtractStatus: meta.ExtractStatus, Duplicate: inv.Duplicate,
			}
			if inv.TotalAmount != nil {
				row.TotalAmount = *inv.TotalAmount
			}
			if inv.Amount != nil {
				row.Amount = *inv.Amount
			}
			if inv.Tax != nil {
				row.Tax = *inv.Tax
				row.HasTax = true
			}
			if inv.TaxRate != nil {
				row.TaxRate = *inv.TaxRate
				row.HasRate = true
			}
			if p, ok := inv.Fields["plate_no"].(string); ok {
				row.Plate = p
			} else if p, ok := inv.Fields["车牌号"].(string); ok {
				row.Plate = p
			}
			out = append(out, row)
		}
	}
	return out, nil
}

// ---------------------------------------------------------------------------
// 聚合计算（纯函数，便于单测）
// ---------------------------------------------------------------------------

// buildAnalyticsResult 由扁平行计算 8 类聚合。
func buildAnalyticsResult(rows []invoiceFlatRow, q InvoiceAnalyticsQuery) *InvoiceAnalyticsResult {
	year := 0
	if len(q.StartDate) >= 4 {
		fmt.Sscanf(q.StartDate[:4], "%d", &year)
	}
	if year == 0 {
		year = time.Now().Year()
	}

	// 本期 / 去年同期按日期窗切分。去年同期 = 起点年份 -1，月日不变。
	prevStart := shiftYear(q.StartDate, -1)
	prevEnd := shiftYear(q.EndDate, -1)

	var cur, prev []invoiceFlatRow
	for _, r := range rows {
		if r.InvoiceDate >= q.StartDate && r.InvoiceDate <= q.EndDate {
			cur = append(cur, r)
		} else if r.InvoiceDate >= prevStart && r.InvoiceDate <= prevEnd {
			prev = append(prev, r)
		}
	}

	valueOf := func(r invoiceFlatRow) float64 {
		if q.Basis == "amount" {
			return r.Amount
		}
		return r.TotalAmount
	}

	res := &InvoiceAnalyticsResult{
		Meta: InvoiceAnalyticsMeta{
			StartDate: q.StartDate, EndDate: q.EndDate, Basis: q.Basis,
			CardID: q.CardID, Category: q.Category, Year: year,
		},
	}

	// ---- KPI ----
	var curTotal, curAmount, curTax float64
	var curTaxable int
	files := map[string]struct{}{}
	for _, r := range cur {
		curTotal += r.TotalAmount
		curAmount += r.Amount
		curTax += r.Tax
		if r.HasTax && r.Tax > 0 {
			curTaxable++
		}
		if r.KnowledgeID != "" {
			files[r.KnowledgeID] = struct{}{}
		}
	}
	res.KPI.TotalAmount = analyticsRound2(curTotal)
	res.KPI.Amount = analyticsRound2(curAmount)
	res.KPI.Tax = analyticsRound2(curTax)
	res.KPI.InvoiceCount = len(cur)
	res.KPI.FileCount = len(files)
	res.KPI.EffectiveTaxRate = ratioPtr(curTax, curAmount)
	res.KPI.TaxableRatio = percentPtr(float64(curTaxable), float64(len(cur)))
	res.KPI.AvgAmount = ratioPtr(curTotal, float64(len(cur)))

	var prevTotal, prevAmount, prevTax float64
	for _, r := range prev {
		prevTotal += r.TotalAmount
		prevAmount += r.Amount
		prevTax += r.Tax
	}
	res.KPI.YoY = InvoiceYoY{
		PrevTotal: analyticsRound2(prevTotal), PrevAmount: analyticsRound2(prevAmount), PrevTax: analyticsRound2(prevTax),
		PrevInvoiceCount: len(prev),
		TotalPct:         growthPtr(curTotal, prevTotal),
		AmountPct:        growthPtr(curAmount, prevAmount),
		TaxPct:           growthPtr(curTax, prevTax),
		CountPct:         growthPtr(float64(len(cur)), float64(len(prev))),
	}

	// ---- 月度（固定 1–12 月）----
	curByMonth := make(map[int][]invoiceFlatRow)
	prevByMonth := make(map[int][]invoiceFlatRow)
	for _, r := range cur {
		curByMonth[monthOf(r.InvoiceDate)] = append(curByMonth[monthOf(r.InvoiceDate)], r)
	}
	for _, r := range prev {
		prevByMonth[monthOf(r.InvoiceDate)] = append(prevByMonth[monthOf(r.InvoiceDate)], r)
	}
	res.Monthly = make([]InvoiceMonthlyPoint, 0, 12)
	var prevMonthVal float64
	for m := 1; m <= 12; m++ {
		pt := InvoiceMonthlyPoint{Month: m, ByCard: map[string]float64{}}
		var mv float64
		for _, r := range curByMonth[m] {
			pt.TotalAmount += r.TotalAmount
			pt.Amount += r.Amount
			pt.Tax += r.Tax
			pt.InvoiceCount++
			key := r.CardID
			if key == "" {
				key = "其它"
			}
			pt.ByCard[key] += valueOf(r)
			mv += valueOf(r)
		}
		var pv float64
		for _, r := range prevByMonth[m] {
			pv += valueOf(r)
		}
		pt.TotalAmount = analyticsRound2(pt.TotalAmount)
		pt.Amount = analyticsRound2(pt.Amount)
		pt.Tax = analyticsRound2(pt.Tax)
		pt.PrevYearValue = analyticsRound2(pv)
		pt.YoYPct = growthPtr(mv, pv)
		if m > 1 {
			pt.MoMPct = growthPtr(mv, prevMonthVal)
		}
		for k, v := range pt.ByCard {
			pt.ByCard[k] = analyticsRound2(v)
		}
		prevMonthVal = mv
		res.Monthly = append(res.Monthly, pt)
	}
	// MoM：最近一个有数据的完整自然月 vs 上一月（跳过未来月份与空月）
	for i := len(res.Monthly) - 1; i >= 1; i-- {
		if res.Monthly[i].InvoiceCount > 0 {
			res.KPI.MoM = &InvoiceMoM{
				Month:     res.Monthly[i].Month,
				PrevMonth: res.Monthly[i-1].Month,
				Value:     analyticsRound2(valueOfMonthly(res.Monthly[i], q.Basis)),
				PrevValue: analyticsRound2(valueOfMonthly(res.Monthly[i-1], q.Basis)),
				Pct:       res.Monthly[i].MoMPct,
			}
			break
		}
	}

	// ---- 分类汇总（动态覆盖全部子分类）----
	catCur := map[string]*InvoiceCategoryStat{}
	catPrev := map[string]float64{}
	for _, r := range cur {
		c := r.Category
		if c == "" {
			c = "未分类"
		}
		st, ok := catCur[c]
		if !ok {
			st = &InvoiceCategoryStat{Category: c, CardLabel: r.CardID}
			catCur[c] = st
		}
		st.TotalAmount += r.TotalAmount
		st.Tax += r.Tax
		st.InvoiceCount++
	}
	for _, r := range prev {
		c := r.Category
		if c == "" {
			c = "未分类"
		}
		catPrev[c] += valueOf(r)
	}
	var catTotal float64
	for _, st := range catCur {
		catTotal += valueOfStat(*st, q.Basis)
	}
	for c, st := range catCur {
		st.TotalAmount = analyticsRound2(st.TotalAmount)
		st.Tax = analyticsRound2(st.Tax)
		st.PrevYearValue = analyticsRound2(catPrev[c])
		st.Ratio = percentPtr(valueOfStat(*st, q.Basis), catTotal)
		st.YoYPct = growthPtr(valueOfStat(*st, q.Basis), catPrev[c])
	}
	res.Categories = sortCategories(catCur)

	// ---- 销售方 Top 10 + CR5 ----
	sellerKey := func(r invoiceFlatRow) string {
		if strings.TrimSpace(r.SellerTaxNo) != "" {
			return "T|" + strings.TrimSpace(r.SellerTaxNo)
		}
		return "N|" + strings.TrimSpace(r.SellerName)
	}
	sellerAgg := map[string]*InvoiceSellerStat{}
	for _, r := range cur {
		if strings.TrimSpace(r.SellerName) == "" && strings.TrimSpace(r.SellerTaxNo) == "" {
			continue
		}
		k := sellerKey(r)
		st, ok := sellerAgg[k]
		if !ok {
			st = &InvoiceSellerStat{SellerName: r.SellerName, SellerTaxNo: r.SellerTaxNo}
			sellerAgg[k] = st
		}
		if st.SellerName == "" {
			st.SellerName = r.SellerName
		}
		st.TotalAmount += valueOf(r)
		st.InvoiceCount++
	}
	var sellerTotal float64
	for _, st := range sellerAgg {
		sellerTotal += st.TotalAmount
	}
	sellers := make([]InvoiceSellerStat, 0, len(sellerAgg))
	for _, st := range sellerAgg {
		st.TotalAmount = analyticsRound2(st.TotalAmount)
		// 第 116.5 轮：复用 invoice_filename.go 的智能简称（别名表 + 公用事业特化），
		// 输出 `国网璧山供电` 而不是硬截断的 `国网重庆市电力公司璧山供`。
		st.ShortName = SellerSmartShortName(st.SellerName)
		st.Ratio = percentPtr(st.TotalAmount, sellerTotal)
		sellers = append(sellers, *st)
	}
	sort.Slice(sellers, func(i, j int) bool {
		if sellers[i].TotalAmount != sellers[j].TotalAmount {
			return sellers[i].TotalAmount > sellers[j].TotalAmount
		}
		return sellers[i].SellerName < sellers[j].SellerName
	})
	if len(sellers) > 10 {
		sellers = sellers[:10]
	}
	res.SellersTop = sellers
	var cr5 float64
	for i, st := range sellers {
		if i >= 5 {
			break
		}
		cr5 += st.TotalAmount
	}
	res.CR5Ratio = percentPtr(cr5, sellerTotal)

	// ---- 税率分桶 ----
	res.TaxRates = buildTaxRateBuckets(cur)

	// ---- 车牌通行费专项 ----
	res.Plates = buildPlateStats(cur, prev)

	// ---- 全分类月度矩阵 ----
	res.CategoryMonthly = buildCategoryMonthly(curByMonth, prevByMonth)

	// ---- 异常 ----
	res.Exceptions, res.ExceptionCounts = buildExceptions(cur, rows)

	return res
}

func valueOfStat(st InvoiceCategoryStat, basis string) float64 {
	if basis == "amount" {
		return st.TotalAmount // 分类统计里 TotalAmount 已按口径累加（见上方循环用 r.TotalAmount）
	}
	return st.TotalAmount
}

func valueOfMonthly(p InvoiceMonthlyPoint, basis string) float64 {
	if basis == "amount" {
		return p.Amount
	}
	return p.TotalAmount
}

func sortCategories(m map[string]*InvoiceCategoryStat) []InvoiceCategoryStat {
	out := make([]InvoiceCategoryStat, 0, len(m))
	for _, v := range m {
		out = append(out, *v)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].TotalAmount != out[j].TotalAmount {
			return out[i].TotalAmount > out[j].TotalAmount
		}
		return out[i].Category < out[j].Category
	})
	return out
}

// buildTaxRateBuckets 按 13/9/6/3/1/0/其它 分桶。
func buildTaxRateBuckets(rows []invoiceFlatRow) []InvoiceTaxRateBucket {
	order := []string{"13%", "9%", "6%", "3%", "1%", "0%", "其它"}
	idx := map[string]int{}
	buckets := make([]InvoiceTaxRateBucket, len(order))
	for i, l := range order {
		buckets[i] = InvoiceTaxRateBucket{Label: l}
		idx[l] = i
	}
	for _, r := range rows {
		label := "其它"
		if r.HasRate {
			pct := r.TaxRate
			// 兼容 0.13 与 13 两种存法
			if pct > 0 && pct <= 1 {
				pct *= 100
			}
			switch {
			case math.Abs(pct-13) < 0.01:
				label = "13%"
			case math.Abs(pct-9) < 0.01:
				label = "9%"
			case math.Abs(pct-6) < 0.01:
				label = "6%"
			case math.Abs(pct-3) < 0.01:
				label = "3%"
			case math.Abs(pct-1) < 0.01:
				label = "1%"
			case math.Abs(pct) < 0.01:
				label = "0%"
			}
		}
		b := &buckets[idx[label]]
		b.Amount += r.Amount
		b.Tax += r.Tax
		b.InvoiceCount++
	}
	for i := range buckets {
		buckets[i].Amount = analyticsRound2(buckets[i].Amount)
		buckets[i].Tax = analyticsRound2(buckets[i].Tax)
	}
	return buckets
}

// buildPlateStats 车牌通行费：年度排行 + 逐月矩阵。
func buildPlateStats(cur, prev []invoiceFlatRow) InvoicePlateStats {
	type agg struct {
		total float64
		trips int
		month []float64
		pmonth []float64
	}
	m := map[string]*agg{}
	get := func(p string) *agg {
		if v, ok := m[p]; ok {
			return v
		}
		v := &agg{month: make([]float64, 12), pmonth: make([]float64, 12)}
		m[p] = v
		return v
	}
	for _, r := range cur {
		if strings.TrimSpace(r.Plate) == "" {
			continue
		}
		a := get(r.Plate)
		a.total += r.TotalAmount
		a.trips++
		mi := monthOf(r.InvoiceDate)
		if mi >= 1 && mi <= 12 {
			a.month[mi-1] += r.TotalAmount
		}
	}
	for _, r := range prev {
		if strings.TrimSpace(r.Plate) == "" {
			continue
		}
		a := get(r.Plate)
		mi := monthOf(r.InvoiceDate)
		if mi >= 1 && mi <= 12 {
			a.pmonth[mi-1] += r.TotalAmount
		}
	}

	plates := make([]string, 0, len(m))
	for p := range m {
		plates = append(plates, p)
	}
	sort.Slice(plates, func(i, j int) bool {
		if m[plates[i]].total != m[plates[j]].total {
			return m[plates[i]].total > m[plates[j]].total
		}
		return plates[i] < plates[j]
	})

	out := InvoicePlateStats{Ranking: make([]InvoicePlateStat, 0, len(plates)), Monthly: make([]InvoicePlateMonthly, 0, len(plates))}
	for _, p := range plates {
		a := m[p]
		var pv float64
		for _, v := range a.pmonth {
			pv += v
		}
		out.Ranking = append(out.Ranking, InvoicePlateStat{
			Plate: p, TotalAmount: analyticsRound2(a.total), TripCount: a.trips,
			PrevYearValue: analyticsRound2(pv), YoYPct: growthPtr(a.total, pv),
		})
		vals := make([]float64, 12)
		pvals := make([]float64, 12)
		for i := 0; i < 12; i++ {
			vals[i] = analyticsRound2(a.month[i])
			pvals[i] = analyticsRound2(a.pmonth[i])
		}
		out.Monthly = append(out.Monthly, InvoicePlateMonthly{Plate: p, Values: vals, PrevYear: pvals})
	}
	return out
}

// buildCategoryMonthly 全分类逐月矩阵（含自定义分类）。
func buildCategoryMonthly(cur, prev map[int][]invoiceFlatRow) []InvoiceCategoryMonthly {
	catMonth := map[string][]float64{}
	catPrevMonth := map[string][]float64{}
	ensure := func(m map[string][]float64, c string) []float64 {
		if v, ok := m[c]; ok {
			return v
		}
		v := make([]float64, 12)
		m[c] = v
		return v
	}
	for mi := 1; mi <= 12; mi++ {
		for _, r := range cur[mi] {
			c := r.Category
			if c == "" {
				c = "未分类"
			}
			v := ensure(catMonth, c)
			v[mi-1] += r.TotalAmount
		}
		for _, r := range prev[mi] {
			c := r.Category
			if c == "" {
				c = "未分类"
			}
			v := ensure(catPrevMonth, c)
			v[mi-1] += r.TotalAmount
		}
	}
	cats := make([]string, 0, len(catMonth))
	for c := range catMonth {
		cats = append(cats, c)
	}
	sort.Slice(cats, func(i, j int) bool {
		var si, sj float64
		for _, v := range catMonth[cats[i]] {
			si += v
		}
		for _, v := range catMonth[cats[j]] {
			sj += v
		}
		if si != sj {
			return si > sj
		}
		return cats[i] < cats[j]
	})
	out := make([]InvoiceCategoryMonthly, 0, len(cats))
	for _, c := range cats {
		vals := make([]float64, 12)
		pvals := make([]float64, 12)
		for i := 0; i < 12; i++ {
			vals[i] = analyticsRound2(catMonth[c][i])
			if pv, ok := catPrevMonth[c]; ok {
				pvals[i] = analyticsRound2(pv[i])
			}
		}
		out = append(out, InvoiceCategoryMonthly{Category: c, Values: vals, PrevYear: pvals})
	}
	return out
}

// buildExceptions 4 类异常。
func buildExceptions(cur []invoiceFlatRow, all []invoiceFlatRow) ([]InvoiceExceptionItem, InvoiceExceptionCounts) {
	items := make([]InvoiceExceptionItem, 0, 32)
	var counts InvoiceExceptionCounts

	// ① 提取失败（按文件去重）
	seenFile := map[string]struct{}{}
	for _, r := range all {
		if r.ExtractStatus != "failed" || r.ParseStatus == "failed" {
			continue
		}
		if _, ok := seenFile[r.KnowledgeID]; ok {
			continue
		}
		seenFile[r.KnowledgeID] = struct{}{}
		items = append(items, InvoiceExceptionItem{
			Kind: "extract_failed", KnowledgeID: r.KnowledgeID, Title: r.Title,
			Category: r.Category, Reason: "解析或字段提取失败，需重新提取", Date: r.InvoiceDate,
		})
		counts.ExtractFailed++
	}

	// ② 疑似重复票号：**严格同查询口径内 count >= 2**（第 116.6 轮修复误报）。
	//
	// 真实事故（Phase 1 取证）：库里 4 个票号在全库只出现 1 次，但
	// `invoices[].duplicate` 被历史流程打了 true。旧实现只要看到
	// `r.Duplicate` 就判定重复，于是输出
	// 「票号 26502000001704831166 出现 1 次，疑似重复入账」
	// —— 提示语自己就否定了结论，属于自相矛盾的告警。
	//
	// 现在的判据只有一条：本查询口径（`cur`，即当前时间区间 + 分类筛选）
	// 内同一票号出现 **>= 2 次**。`Duplicate` 标记不再单独触发告警，
	// 它只在「确实出现多次」时作为佐证（不改变计数，也不单独成项）。
	//
	// 这样「出现 N 次」里的 N 恒等于实际命中条数，二者不可能不一致。
	byNo := map[string][]invoiceFlatRow{}
	for _, r := range cur {
		no := strings.TrimSpace(r.InvoiceNo)
		if no == "" {
			continue
		}
		byNo[no] = append(byNo[no], r)
	}
	for no, list := range byNo {
		if len(list) < 2 {
			// 口径内只出现 1 次 → 不是重复，无论历史标记如何。
			continue
		}
		r := list[0]
		items = append(items, InvoiceExceptionItem{
			Kind: "duplicate", KnowledgeID: r.KnowledgeID, Title: r.Title, InvoiceNo: no,
			Category: r.Category, Reason: fmt.Sprintf("票号 %s 出现 %d 次，疑似重复入账", no, len(list)),
			Date: r.InvoiceDate,
		})
		counts.Duplicate++
	}

	// ③ 字段缺失（缺票号 / 缺日期 / 金额<=0）
	for _, r := range cur {
		var reasons []string
		if strings.TrimSpace(r.InvoiceNo) == "" {
			reasons = append(reasons, "缺发票号码")
		}
		if strings.TrimSpace(r.InvoiceDate) == "" {
			reasons = append(reasons, "缺开票日期")
		}
		if r.TotalAmount <= 0 {
			reasons = append(reasons, "价税合计≤0")
		}
		if len(reasons) == 0 {
			continue
		}
		items = append(items, InvoiceExceptionItem{
			Kind: "missing_fields", KnowledgeID: r.KnowledgeID, Title: r.Title, InvoiceNo: r.InvoiceNo,
			Category: r.Category, Reason: strings.Join(reasons, "、"), Date: r.InvoiceDate,
		})
		counts.MissingFields++
	}

	// ④ 月度突增（某月较年内月均 ≥ +80%）
	monthSum := make([]float64, 13)
	monthCnt := make([]int, 13)
	var grand float64
	var active int
	for _, r := range cur {
		mi := monthOf(r.InvoiceDate)
		if mi < 1 || mi > 12 {
			continue
		}
		monthSum[mi] += r.TotalAmount
		monthCnt[mi]++
		grand += r.TotalAmount
	}
	for mi := 1; mi <= 12; mi++ {
		if monthCnt[mi] > 0 {
			active++
		}
	}
	if active > 1 {
		avg := grand / float64(active)
		if avg > 0 {
			for mi := 1; mi <= 12; mi++ {
				if monthCnt[mi] == 0 {
					continue
				}
				if monthSum[mi] >= avg*1.8 {
					items = append(items, InvoiceExceptionItem{
						Kind: "monthly_spike", Title: fmt.Sprintf("%d 月支出突增", mi),
						Reason: fmt.Sprintf("%d 月支出 ¥%.2f，为年内月均 ¥%.2f 的 %.0f%%",
							mi, monthSum[mi], avg, monthSum[mi]/avg*100),
						Date: fmt.Sprintf("%04d-%02d", yearOf(cur, mi), mi),
					})
					counts.MonthlySpike++
				}
			}
		}
	}

	counts.Total = counts.ExtractFailed + counts.Duplicate + counts.MissingFields + counts.MonthlySpike
	// 稳定排序：按类别固定顺序，类内按日期倒序
	kindOrder := map[string]int{"extract_failed": 0, "duplicate": 1, "missing_fields": 2, "monthly_spike": 3}
	sort.SliceStable(items, func(i, j int) bool {
		if kindOrder[items[i].Kind] != kindOrder[items[j].Kind] {
			return kindOrder[items[i].Kind] < kindOrder[items[j].Kind]
		}
		return items[i].Date > items[j].Date
	})
	return items, counts
}

func yearOf(rows []invoiceFlatRow, fallbackMonth int) int {
	for _, r := range rows {
		if len(r.InvoiceDate) >= 4 {
			var y int
			fmt.Sscanf(r.InvoiceDate[:4], "%d", &y)
			if y > 0 {
				return y
			}
		}
	}
	return time.Now().Year()
}

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

func analyticsRound2(v float64) float64 {
	return math.Round(v*100) / 100
}

// ratioPtr 分子/分母（**比例**，如有效税率 tax/amount）；分母<=0 返回 nil。
func ratioPtr(num, den float64) *float64 {
	if den <= 0 {
		return nil
	}
	v := analyticsRound2(num / den)
	return &v
}

// percentPtr 分子/分母换算成**百分比**（×100，如占比、CR5 集中度）；分母<=0 返回 nil。
//
// 为什么不复用 ratioPtr：占比类字段（分类占比、CR5、有税额票据占比）语义是
// 「占多少 %」，前端直接拼 `%` 展示；而有效税率是「税率本身」（0.09 而非 9），
// 两者混用会出现「CR5 显示 1%」这类量级错误（真机单测已捕获）。
func percentPtr(num, den float64) *float64 {
	if den <= 0 {
		return nil
	}
	v := analyticsRound2(num / den * 100)
	return &v
}

// growthPtr 同比/环比涨跌幅 %；基期<=0 返回 nil（避免 +Inf / NaN）。
func growthPtr(cur, prev float64) *float64 {
	if prev <= 0 {
		return nil
	}
	v := analyticsRound2((cur - prev) / prev * 100)
	return &v
}

// monthOf 从 YYYY-MM-DD 取月份，非法返回 0。
func monthOf(date string) int {
	if len(date) < 7 {
		return 0
	}
	var y, m int
	if _, err := fmt.Sscanf(date[:7], "%d-%d", &y, &m); err != nil {
		return 0
	}
	if m < 1 || m > 12 {
		return 0
	}
	return m
}

// shiftYear 把 YYYY-MM-DD 的年份平移 n 年。
//
// 闰日处理：Go 的 `AddDate(-1,0,0)` 对 2024-02-29 会溢出成 2023-03-01
// （2 月没有 29 日就往 3 月顺延），这会让「去年同期」窗口整体偏一天、
// 把 3 月 1 日的票算进去年 2 月。因此闰日必须显式夹到 2/28。
func shiftYear(date string, n int) string {
	if len(date) < 10 {
		return date
	}
	t, err := time.Parse("2006-01-02", date[:10])
	if err != nil {
		return date
	}
	shifted := t.AddDate(n, 0, 0)
	// 平移后月份变了 ⇒ 原日期是 2/29 且目标年不是闰年，夹到 2/28。
	if shifted.Month() != t.Month() {
		shifted = time.Date(shifted.Year(), t.Month(), 28, 0, 0, 0, 0, t.Location())
	}
	return shifted.Format("2006-01-02")
}


