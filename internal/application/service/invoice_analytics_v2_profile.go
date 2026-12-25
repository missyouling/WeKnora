// 智能分析引擎：数据画像（Profiler）与规则蓝图生成器（第 117-A 轮）。
//
// ============================ 职责边界 ============================
//
// 本文件只做**确定性**的事，不调用 LLM：
//   · Profiler：读分类字段 schema + 一条轻量 SQL，算出「这个视角有什么特征」
//     （去重基数、最大占比、是否有数量/均价、是否跨年 …）；
//   · 规则生成器：按画像确定性地挑图表组合，保证 LLM 不可用时也能给出
//     **高质量**蓝图（而不是一个空壳）。
//
// 为什么必须要有规则兜底：LLM 会超时、会输出不合规 JSON、会被限流。
// 如果只有 AI 路径，那么「生成图文报告」「首次进入某视角」在 LLM 抖动时
// 就彻底不可用 —— 这是不可接受的可用性缺陷。
//
// ============================ 关键约束（来自真实事故） ============================
//
//  1. **基数 = 1 绝不生成环形图**。电话费只有 1 个供应商，环形图就是一个
//     100% 单色死环 —— 用户看不出任何信息。这类维度只能进排行表或不展示。
//  2. **单一分类占比 >= 50% 时提供「剔除该分类」开关**。全局视图里电费占
//     约 80%，不剔除的话月度走势完全被电费支配，看不出日常开支变化。
//  3. **有数量/均价才生成双轴图**。没有 items.quantity 的分类（如快递费）
//     生成双轴图会得到一条全 0 的右轴线。
package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/Tencent/WeKnora/internal/types"
	"gorm.io/gorm"
)

// AnalyticsScopeProfile 是某个分析视角的数据画像。
type AnalyticsScopeProfile struct {
	ScopeKey  string
	ScopeType string // module | card | category
	Title     string
	// Category 该视角对应的分类名（module 级为空）。
	Category string
	// CardID 该视角对应的一级卡片 id（category 级为空）。
	CardID string
	// Fields 该视角可见的字段（系统字段 + 自定义字段）。
	Fields []string
	// HasItemsQuantity 明细里是否存在有效的数量（items.quantity）。
	HasItemsQuantity bool
	// HasItemsPrice 明细里是否存在有效单价。
	HasItemsPrice bool
	// CategoryCardinality 分类去重基数（该视角下有多少个不同分类）。
	CategoryCardinality int
	// SellerCardinality 供应商去重基数。
	SellerCardinality int
	// PlateCardinality 车牌去重基数。
	PlateCardinality int
	// TopCategory 金额最大的分类名与占比（0~1）。
	TopCategory      string
	TopCategoryRatio float64
	// MonthSpan 有数据的月份数（用于判断是否值得画走势）。
	MonthSpan int
	// CrossYear 数据是否跨年。
	CrossYear bool
	// InvoiceCount 有效发票数。
	InvoiceCount int
	// HashOverride 非空时直接作为 SchemaHash 返回（第 117-A 轮性能修正）。
	//
	// 用途：`GetBlueprint` 已用「轻量 hash」做过缓存比对，命中失败后才走
	// 完整画像；此时应沿用同一份 hash 落库，否则「轻量 hash 写的记录」
	// 与「完整画像 hash 写的记录」会互相判为失效，形成永久重算。
	HashOverride string
}

// SchemaHash 基于「视角 + 字段集合」生成稳定哈希。
//
// 为什么要它：分类字段配置变化（新增/删除/改名一个字段）时，蓝图里绑定的
// 维度可能已经不存在。用哈希做版本戳，GET 时不一致即视为缓存失效、自动重算，
// 避免前端拿到引用了已删字段的蓝图后画出一片空白。
func (p AnalyticsScopeProfile) SchemaHash() string {
	if p.HashOverride != "" {
		return p.HashOverride
	}
	h := sha256.New()
	fmt.Fprintf(h, "scope=%s|type=%s|cat=%s|card=%s|qty=%t|price=%t|fields=",
		p.ScopeKey, p.ScopeType, p.Category, p.CardID, p.HasItemsQuantity, p.HasItemsPrice)
	fields := append([]string(nil), p.Fields...)
	sort.Strings(fields)
	h.Write([]byte(strings.Join(fields, ",")))
	return hex.EncodeToString(h.Sum(nil))[:32]
}

// analyticsScopeSQL 生成「视角画像」的聚合 SQL（PostgreSQL，100% 库内）。
//
// 参数：kbID, tenantID, year
// 输出单行：发票数 / 分类基数 / 供应商基数 / 车牌基数 / 最大分类及其金额 /
//           有数据月份数 / 是否有数量 / 是否有单价 / 是否跨年。
//
// 注意：分类归属用与 resolveInvoiceCategory 同序的 COALESCE 链，
// 且排除排除桶「其它票据」，保证画像口径与列表/概览一致。
// 第 117-B8 轮：WHERE 与 month_span/year_span 均按分析归属日期 d 统计
// （水电气次月开票归属上月），与 scopes / query / drill / ask 同一口径。
const analyticsScopeSQLPostgres = `
WITH base AS (
  SELECT
    %s AS cat,
    COALESCE(inv->>'seller_name','') AS seller,
    COALESCE(
      NULLIF(upper(btrim(COALESCE(inv->'fields'->>'plate_no', inv->'fields'->>'车牌号',''))), ''),
      NULLIF(upper(btrim(COALESCE((
        SELECT it->>'plate_no'
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(inv->'items')='array' THEN inv->'items' ELSE '[]'::jsonb END) it
        WHERE btrim(COALESCE(it->>'plate_no','')) <> ''
        LIMIT 1
      ), ''))), ''),
      NULLIF(upper(btrim(COALESCE((
        SELECT (regexp_match(COALESCE(inv->>'remark',''),
          '车牌号[：:][[:space:]]*([京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-Za-z][A-Za-z0-9]{4,6})'))[1]
      ), ''))), ''),
      ''
    ) AS plate,
    COALESCE(inv->>'invoice_date','') AS d_raw,
    -- 第 117-B12 轮：所属期（分析归属日期优先读它）
    COALESCE(inv->>'accounting_period','') AS ap,
    COALESCE((inv->>'total_amount')::numeric, 0) AS amt,
    inv->'items' AS items
  FROM knowledges k
  CROSS JOIN LATERAL jsonb_array_elements((CASE WHEN jsonb_typeof(k.custom_metadata->'invoices')='array' THEN k.custom_metadata->'invoices' ELSE '[]'::jsonb END)) inv
  WHERE k.deleted_at IS NULL
    AND k.knowledge_base_id = $1
    AND k.tenant_id = $2
    AND COALESCE(k.custom_metadata->>'kind','') = 'invoice'
),
dated AS (
  SELECT base.*, %s AS d FROM base
),
flat AS (
  SELECT * FROM dated
  WHERE d >= $3 AND d <= $4%s
),
catagg AS (
  SELECT COALESCE(NULLIF(cat,''), '未分类') AS c, sum(amt) AS s
  FROM flat GROUP BY 1
)
SELECT
  (SELECT count(*) FROM flat) AS invoice_count,
  (SELECT count(DISTINCT COALESCE(NULLIF(cat,''),'未分类')) FROM flat) AS cat_card,
  (SELECT count(DISTINCT seller) FROM flat WHERE seller <> '') AS seller_card,
  (SELECT count(DISTINCT plate) FROM flat WHERE plate <> '') AS plate_card,
  (SELECT COALESCE(sum(s),0) FROM catagg) AS grand_total,
  (SELECT c FROM catagg ORDER BY s DESC, c ASC LIMIT 1) AS top_cat,
  (SELECT COALESCE(s,0) FROM catagg ORDER BY s DESC, c ASC LIMIT 1) AS top_cat_amount,
  (SELECT count(DISTINCT substring(d,1,7)) FROM flat WHERE length(d) >= 7) AS month_span,
  (SELECT count(DISTINCT substring(d,1,4)) FROM flat WHERE length(d) >= 4) AS year_span,
  EXISTS (
    SELECT 1 FROM flat f, LATERAL jsonb_array_elements(COALESCE(f.items,'[]'::jsonb)) it
    WHERE COALESCE((it->>'qty')::numeric, 0) > 0
  ) AS has_qty,
  EXISTS (
    SELECT 1 FROM flat f, LATERAL jsonb_array_elements(COALESCE(f.items,'[]'::jsonb)) it
    WHERE COALESCE((it->>'price')::numeric, 0) > 0
  ) AS has_price
`

// analyticsScopeRow 是画像 SQL 的单行结果。
type analyticsScopeRow struct {
	InvoiceCount  int     `gorm:"column:invoice_count"`
	CatCard       int     `gorm:"column:cat_card"`
	SellerCard    int     `gorm:"column:seller_card"`
	PlateCard     int     `gorm:"column:plate_card"`
	GrandTotal    float64 `gorm:"column:grand_total"`
	TopCat        string  `gorm:"column:top_cat"`
	TopCatAmount  float64 `gorm:"column:top_cat_amount"`
	MonthSpan     int     `gorm:"column:month_span"`
	YearSpan      int     `gorm:"column:year_span"`
	HasQty        bool    `gorm:"column:has_qty"`
	HasPrice      bool    `gorm:"column:has_price"`
}

// ProfileScope 计算某个视角的数据画像。
//
// 一条 SQL 拿到全部统计特征（不做 N 次查询）；字段列表来自分类字典（内存）。
// 失败时返回一个「最小可用画像」（只有 scope 信息），规则生成器会退化为
// 最保守的蓝图（分期同比 + 分类对比表），保证页面永不空白。
func (s *InvoiceAnalyticsService) ProfileScope(
	ctx context.Context, kbID string, tenantID uint64, scope AnalyticsScope, year int,
) AnalyticsScopeProfile {
	p := AnalyticsScopeProfile{
		ScopeKey:  scope.Key,
		ScopeType: scope.Type,
		Title:     scope.Label,
		Category:  scope.Category,
		CardID:    scope.CardID,
	}
	// 字段集合：来自分类字典（该视角下的分类字段配置）。
	p.Fields = s.scopeFieldNames(ctx, scope)

	if s.db == nil || s.db.Dialector == nil || s.db.Dialector.Name() != "postgres" {
		return p
	}
	from := fmt.Sprintf("%d-01-01", year)
	to := fmt.Sprintf("%d-12-31", year)
	// 视角过滤（第 117-B4 轮 P0 修复）。
	//
	// 旧实现这里**没传 scope 过滤**，只按 kb + 租户 + 年份统计 ——
	// 于是「油费发票」「快递费」这些单分类视角拿到的仍是**全库画像**：
	// 分类基数 = 全库分类数（≥2）、TopCategory 恒为电费、TopCategoryRatio 恒 ≥0.5。
	// 后果就是单分类视角也下发「剔除电费」开关，且蓝图按全库特征生成。
	var row analyticsScopeRow
	scopeSQL, scopeArgs := scopeFilterForCard(scope, s.scopeCardCategories(ctx, scope), nil, 4)
	args := []any{kbID, tenantID, from, to}
	args = append(args, scopeArgs...)
	sqlText := fmt.Sprintf(analyticsScopeSQLPostgres,
		analyticsCategoryExprSQL,
		analyticsEffectiveDateSQL("d_raw", "cat", "ap"),
		scopeSQL)
	if err := s.db.WithContext(ctx).
		Raw(sqlText, args...).
		Scan(&row).Error; err != nil {
		return p
	}
	p.InvoiceCount = row.InvoiceCount
	p.CategoryCardinality = row.CatCard
	p.SellerCardinality = row.SellerCard
	p.PlateCardinality = row.PlateCard
	p.MonthSpan = row.MonthSpan
	p.CrossYear = row.YearSpan > 1
	p.HasItemsQuantity = row.HasQty
	p.HasItemsPrice = row.HasPrice
	p.TopCategory = strings.TrimSpace(row.TopCat)
	if row.GrandTotal > 0 {
		p.TopCategoryRatio = row.TopCatAmount / row.GrandTotal
	}
	return p
}

// scopeFieldNames 取该视角下可见的字段名集合（系统字段 + 自定义字段 + items 子列）。
// invoiceCategoriesCache 发票分类字典的进程内缓存（第 117-A 轮）。
//
// 为什么必须缓存：`fleet_categories` 查询实测 221~400ms（跨洋），而
// `scopeFieldNames` 在 blueprint / query / scopes 里被反复调用 ——
// 一次 blueprint 请求就要 2 次（lightSchemaHash + 校验器）。
// 分类字段配置是人工低频变更数据，30 秒缓存足以消除这部分开销。
var (
	invoiceCatsMu    sync.RWMutex
	invoiceCatsCache []types.FleetCategory
	invoiceCatsAt    time.Time
)

const invoiceCatsTTL = 30 * time.Second

// loadInvoiceCategoriesCached 取启用的发票分类（带 30s 缓存）。
func (s *InvoiceAnalyticsService) loadInvoiceCategoriesCached(ctx context.Context) []types.FleetCategory {
	if s.db == nil {
		return nil
	}
	invoiceCatsMu.RLock()
	cached, at := invoiceCatsCache, invoiceCatsAt
	invoiceCatsMu.RUnlock()
	if cached != nil && time.Since(at) < invoiceCatsTTL {
		return cached
	}
	var cats []types.FleetCategory
	if err := s.db.WithContext(ctx).
		Where("tenant_id = 0 AND scope = ? AND enabled = TRUE AND deleted_at IS NULL",
			types.FleetCategoryScopeInvoice).
		Find(&cats).Error; err != nil {
		return cached // 失败时回退过期缓存
	}
	invoiceCatsMu.Lock()
	invoiceCatsCache = cats
	invoiceCatsAt = time.Now()
	invoiceCatsMu.Unlock()
	return cats
}

func (s *InvoiceAnalyticsService) scopeFieldNames(ctx context.Context, scope AnalyticsScope) []string {
	seen := map[string]struct{}{}
	out := make([]string, 0, 24)
	add := func(n string) {
		n = strings.TrimSpace(n)
		if n == "" {
			return
		}
		if _, ok := seen[n]; ok {
			return
		}
		seen[n] = struct{}{}
		out = append(out, n)
	}
	// 系统字段（所有发票分类共有）。
	for _, n := range []string{
		"invoiceNo", "invoiceDate", "invoiceType", "totalAmount", "amount", "tax",
		"taxRate", "sellerName", "sellerTaxNo", "buyerName", "buyerTaxNo",
		"issuer", "remark", "category",
	} {
		add(n)
	}
	if s.db == nil {
		return out
	}
	// 自定义字段：只取该视角相关分类的 subs（走 30s 缓存）。
	all := s.loadInvoiceCategoriesCached(ctx)
	cats := all
	if scope.Category != "" {
		filtered := make([]types.FleetCategory, 0, 1)
		for _, c := range all {
			if strings.TrimSpace(c.Name) == scope.Category {
				filtered = append(filtered, c)
			}
		}
		cats = filtered
	}
	for _, c := range cats {
		for _, sub := range c.Subs {
			if !sub.Enabled {
				continue
			}
			add(sub.Name)
			for _, sf := range sub.SubFields {
				// 明细子列的 Key 是业务语义键（plate_no/qty/price…），
				// 正是自定义维度筛选与排行的绑定目标。
				add(sf.Key)
			}
		}
	}
	return out
}

// BuildRuleBlueprint 按画像确定性地生成蓝图（LLM 不可用时的兜底）。
//
// 生成规则（每条都对应一类真实数据形态）：
//
//	module（全局）：
//	  primary_12  period_compare（+ 若 TopCategoryRatio >= 0.5 带剔除开关 + 均值线）
//	  table_12    linked_compare_table(period)
//	  aux_left_6  dimension_rank(category)
//	  aux_right_6 dimension_rank(seller_name) 或 breakdown_donut(tax_rate)
//	card（一级卡片，多子分类）：
//	  primary_12  period_compare
//	  table_12    linked_compare_table(category)  ← 子分类对比
//	  aux_left_6  breakdown_donut(category)（基数 2..12 才生成）
//	  aux_right_6 dimension_rank(seller_name)
//	category（单个子分类）：
//	  primary_12  period_compare（+ 均值线）
//	  table_12    linked_compare_table(period)
//	  aux_left_6  dimension_rank(seller_name)  或 dual_axis（有数量/均价时）
//	  aux_right_6 breakdown_donut(tax_rate)    或 dimension_rank(plate_no)
//
// 硬约束（必须在这里也守一遍，不能只依赖 AI 校验器）：
//   · 基数 = 1 的维度绝不生成 donut（100% 单色死环无信息量）；
//   · 没有数量/均价绝不生成 dual_axis（右轴线会全 0）。
func BuildRuleBlueprint(p AnalyticsScopeProfile) types.AnalyticsBlueprint {
	bp := types.AnalyticsBlueprint{
		ScopeKey:   p.ScopeKey,
		ScopeType:  p.ScopeType,
		Title:      p.Title,
		SchemaHash: p.SchemaHash(),
		Source:     types.BlueprintSourceRule,
	}
	if bp.Title == "" {
		bp.Title = "数据分析"
	}

	// 主图：分期同比（所有视角通用，信息密度最高）。
	primary := types.BlueprintWidget{
		ID: "w_primary_period", Type: types.WidgetTypePeriodCompare,
		Slot: types.SlotPrimary12, Title: bp.Title + "分期支出与同比",
		ShowMeanLine: true,
	}
	// 单一分类占比过高时给「剔除该分类」开关（全局视图里电费约占 80%）。
	if p.TopCategoryRatio >= 0.5 && p.TopCategory != "" && p.CategoryCardinality >= 2 {
		primary.ExcludeTopOption = &types.ExcludeTopOption{
			Category: p.TopCategory,
			Label:    "剔除" + p.TopCategory + "看日常",
		}
	}
	bp.Widgets = append(bp.Widgets, primary)

	// 联动表：与主图 1:1 对齐。
	switch p.ScopeType {
	case "card":
		bp.Widgets = append(bp.Widgets, types.BlueprintWidget{
			ID: "w_table_category", Type: types.WidgetTypeLinkedTable,
			Slot: types.SlotTable12, Title: "子分类对比表",
			TableMode: "category", DrillDimension: "category",
		})
	default:
		bp.Widgets = append(bp.Widgets, types.BlueprintWidget{
			ID: "w_table_period", Type: types.WidgetTypeLinkedTable,
			Slot: types.SlotTable12, Title: "分期对比表",
			TableMode: "period", DrillDimension: "category",
		})
	}

	// 左辅助位：优先「有意义的构成/排行」。
	leftFilled := false
	if p.ScopeType == "module" || p.ScopeType == "card" {
		// 分类构成：仅当基数在 2..12（避免 1 项死环、避免 20 项糊成一团）。
		if p.CategoryCardinality >= 2 && p.CategoryCardinality <= 12 {
			bp.Widgets = append(bp.Widgets, types.BlueprintWidget{
				ID: "w_aux_cat_donut", Type: types.WidgetTypeBreakdownDonut,
				Slot: types.SlotAuxLeft6, Title: "分类构成", Dimension: "category",
			})
			leftFilled = true
		} else {
			bp.Widgets = append(bp.Widgets, types.BlueprintWidget{
				ID: "w_aux_cat_rank", Type: types.WidgetTypeDimensionRank,
				Slot: types.SlotAuxLeft6, Title: "分类支出排行", Dimension: "category", TopN: 10,
			})
			leftFilled = true
		}
	}

	// 右辅助位优先级（第 117-A 轮修正）：
	//   **有量价语义 → 双轴优先；否则车牌多折线；否则供应商排行**。
	//
	// 判据是「该视角是否真的有 qty/price 语义」，而不是「有没有车牌」：
	//   · 电费/水费/气费/油费：明细里有用量与单价 → 双轴图信息量最高
	//     （能看出「单价涨了还是用量涨了」），必须优先；
	//   · 通行费：`items` 里没有 qty/price 的概念（一次通行一个金额），
	//     但 `plate_no` 维度信息量极高 → 车牌多折线优先。
	// 旧实现一律让车牌优先，导致电费视角丢掉了最有价值的量价双轴。
	rightFilled := false
	// ① 通行费视角 → 车牌多折线优先。
	//
	// 判据必须是**分类名**而不是「plate 基数 ≥ 2」：
	// 实测电费票据里也有一小部分带 plate 字段（如充电桩电费），
	// 只看基数会让电费视角误抢车牌图、丢掉最有价值的量价双轴。
	// 「是否通行费」才是「车牌是本视角核心维度」的准确信号。
	isToll := p.Category == "通行费发票" || p.CardID == "invoice-card-toll"
	if isToll && p.PlateCardinality >= 2 {
		bp.Widgets = append(bp.Widgets, types.BlueprintWidget{
			ID: "w_aux_plate", Type: types.WidgetTypeMultiSeries,
			Slot: types.SlotAuxRight6, Title: "各车牌支出走势", Dimension: "plate_no", TopN: 5,
		})
		rightFilled = true
	}
	// ② 有量价语义 → 双轴（电费/水费/气费/油费的核心看点）。
	if !rightFilled && (p.HasItemsQuantity || p.HasItemsPrice) {
		spec := &types.DualAxisSpec{LeftMetric: "total_amount", RightMetric: "quantity"}
		if !p.HasItemsQuantity && p.HasItemsPrice {
			spec.RightMetric = "avg_unit_price"
		}
		bp.Widgets = append(bp.Widgets, types.BlueprintWidget{
			ID: "w_aux_dual", Type: types.WidgetTypeDualAxis,
			Slot: types.SlotAuxRight6, Title: "金额与用量双轴", DualAxis: spec,
		})
		rightFilled = true
	}
	// ③ 仍空 → 供应商排行。
	if !rightFilled && p.SellerCardinality >= 2 {
		bp.Widgets = append(bp.Widgets, types.BlueprintWidget{
			ID: "w_aux_seller", Type: types.WidgetTypeDimensionRank,
			Slot: types.SlotAuxRight6, Title: "供应商支出 Top 10", Dimension: "seller_name", TopN: 10,
		})
		rightFilled = true
	}
	// 左位没填（category 视角）→ 用供应商排行或税率构成补齐。
	if !leftFilled {
		if p.SellerCardinality >= 2 {
			bp.Widgets = append(bp.Widgets, types.BlueprintWidget{
				ID: "w_aux_seller", Type: types.WidgetTypeDimensionRank,
				Slot: types.SlotAuxLeft6, Title: "供应商支出 Top 10", Dimension: "seller_name", TopN: 10,
			})
			leftFilled = true
		} else if p.InvoiceCount > 0 {
			// 单供应商（如电话费）：不画死环，改画税率构成（通常有 6%/9% 多档）。
			bp.Widgets = append(bp.Widgets, types.BlueprintWidget{
				ID: "w_aux_tax", Type: types.WidgetTypeBreakdownDonut,
				Slot: types.SlotAuxLeft6, Title: "税率构成", Dimension: "tax_rate",
			})
			leftFilled = true
		}
	}
	// 右位仍空 → 补税率构成或分期表（保证 4 格对称，不出现半空布局）。
	if !rightFilled {
		bp.Widgets = append(bp.Widgets, types.BlueprintWidget{
			ID: "w_aux_tax2", Type: types.WidgetTypeBreakdownDonut,
			Slot: types.SlotAuxRight6, Title: "税率构成", Dimension: "tax_rate",
		})
	}

	bp.InsightPromptHint = ruleInsightHint(p)
	bp.RecommendedQuestions = ruleRecommendedQuestions(p)
	return bp
}

// ruleInsightHint 给「图文报告」用的视角化提示词锚点。
func ruleInsightHint(p AnalyticsScopeProfile) string {
	switch p.ScopeType {
	case "module":
		return "关注全局支出结构、月度波动与异常票据；若单一分类占比过高，需提示剔除后看日常开支。"
	case "card":
		return "关注该卡片下各子分类的占比与走势差异，指出增长最快的子分类与异常月份。"
	default:
		if p.SellerCardinality <= 1 {
			return "该分类供应商单一，重点分析分期波动与单价变化，不要强调供应商集中度。"
		}
		return "关注该分类的供应商集中度（CR5）、分期波动与税率结构。"
	}
}

// ruleRecommendedQuestions 生成 3 条贴合视角的中文分析问句。
func ruleRecommendedQuestions(p AnalyticsScopeProfile) []string {
	name := p.Title
	if name == "" {
		name = "当前视角"
	}
	out := []string{
		fmt.Sprintf("%s今年各月支出趋势如何？哪个月波动最大？", name),
		fmt.Sprintf("%s的主要支出构成是什么？占比最高的是哪一类？", name),
	}
	if p.SellerCardinality >= 2 {
		out = append(out, fmt.Sprintf("%s的供应商集中度如何？前 5 家占了多少？", name))
	} else if p.HasItemsQuantity {
		out = append(out, fmt.Sprintf("%s的用量与金额是否同步变化？单价有无上涨？", name))
	} else {
		out = append(out, fmt.Sprintf("%s有哪些异常票据需要复核？", name))
	}
	return out
}

// 编译期断言：确保 gorm 仍被引用（ProfileScope 用 Raw/Scan）。
var _ = (*gorm.DB)(nil)
