// 智能分析引擎：视角树（scopes）与蓝图解析（第 117-A 轮）。
//
// ============================ 视角树是什么 ============================
//
// 117-B 的单页双栏工作台左侧是一条 192px 的导航树：
//
//	全局总览（module:all）
//	├─ 能耗发票（card:invoice-card-energy）
//	│   ├─ 电费发票（cat:电费发票）
//	│   ├─ 水费发票 …
//	├─ 通行费发票（card:invoice-card-toll）
//	└─ 其它票据（card:invoice-card-misc）
//	    └─ 电话费（cat:电话费）   ← 用户新建的自定义分类必须自动出现
//
// 后端一次返回整棵树（含每级金额/张数/占比），前端点击即切视角。
// 必须**动态**从分类字典构建，绝不能写死分类名 —— 否则用户新建「电话费」
// 后左侧树里看不到它（这是 116.5 轮踩过的同类问题）。
package service

import (
	"context"
	"fmt"
	"sort"
	"strconv"
	"strings"

	"github.com/Tencent/WeKnora/internal/types"
)

// AnalyticsScope 是视角树的一个节点。
type AnalyticsScope struct {
	// Key 视角键：module:all / card:{id} / cat:{name}
	Key string `json:"key"`
	// Type module | card | category
	Type string `json:"type"`
	// Label 展示名（分类名/卡片名）。
	Label string `json:"label"`
	// Category 该节点对应的分类名（card/module 级为空）。
	Category string `json:"category,omitempty"`
	// CardID 该节点对应的一级卡片 id（category 级为空）。
	CardID string `json:"card_id,omitempty"`
	// TotalAmount / InvoiceCount / Ratio 该节点的当期聚合。
	TotalAmount  float64 `json:"total_amount"`
	InvoiceCount int     `json:"invoice_count"`
	// Ratio 占全局金额的比例（0~1）。
	Ratio float64 `json:"ratio"`
	// Children 子节点（card 下挂 category；module 下挂 card）。
	Children []AnalyticsScope `json:"children,omitempty"`
}

// AnalyticsScopeTree 是 scopes 接口的返回体。
type AnalyticsScopeTree struct {
	Year  int     `json:"year"`
	Basis string  `json:"basis"`
	Total float64 `json:"total"`
	Count int     `json:"count"`
	// AvailableYears 库内真实有发票数据的年份（降序）。
	//
	// 第 117-B4 轮新增：前端年份下拉原先写死「今年 + 前 5 年」，
	// 用户能选到根本没有数据的年份，选完看到一屏空图。
	// 这里由 SQL 从真实发票日期去重提取 —— 只要某年有 ≥1 张发票就包含，
	// 无数据的年份绝不返回。
	AvailableYears []int            `json:"available_years"`
	Scopes         []AnalyticsScope `json:"scopes"`
}

// 视角键前缀。
const (
	scopeKeyModuleAll = "module:all"
	scopeKeyCardPfx   = "card:"
	scopeKeyCatPfx    = "cat:"
)

// BuildScopeKey 构造视角键。
func BuildScopeKey(typ, id string) string {
	switch typ {
	case "module":
		return scopeKeyModuleAll
	case "card":
		return scopeKeyCardPfx + id
	default:
		return scopeKeyCatPfx + id
	}
}

// ParseScopeKey 解析视角键为 (type, id)。
func ParseScopeKey(key string) (typ, id string) {
	key = strings.TrimSpace(key)
	switch {
	case key == scopeKeyModuleAll || key == "":
		return "module", ""
	case strings.HasPrefix(key, scopeKeyCardPfx):
		return "card", strings.TrimPrefix(key, scopeKeyCardPfx)
	case strings.HasPrefix(key, scopeKeyCatPfx):
		return "category", strings.TrimPrefix(key, scopeKeyCatPfx)
	}
	// 兼容直接传分类名/卡片名（前端历史上可能这么传）。
	return "category", key
}

// analyticsScopesSQL 一条 SQL 算出「分类 → 金额/张数」当期聚合。
//
// 参数：kbID, tenantID, from, to
// 输出：每个分类一行（含空分类归「未分类」）。
// 卡片层级在 Go 侧按分类字典聚合（卡片数很少，且归属关系只在字典里）。
var analyticsScopesSQLPostgres = fmt.Sprintf(`
WITH flat AS (
  SELECT
    %s AS cat,
    %s AS d,
    COALESCE((inv->>'total_amount')::numeric, 0) AS amt
  FROM knowledges k
  CROSS JOIN LATERAL jsonb_array_elements((CASE WHEN jsonb_typeof(k.custom_metadata->'invoices')='array' THEN k.custom_metadata->'invoices' ELSE '[]'::jsonb END)) inv
  WHERE k.deleted_at IS NULL
    AND k.knowledge_base_id = $1
    AND k.tenant_id = $2
    AND COALESCE(k.custom_metadata->>'kind','') = 'invoice'
)
SELECT
  CASE WHEN COALESCE(cat,'') = '' THEN '未分类' ELSE cat END AS category,
  count(*) AS cnt,
  COALESCE(sum(amt), 0) AS sum_total
FROM flat
WHERE d >= $3 AND d <= $4
GROUP BY 1
ORDER BY 3 DESC, 1 ASC`,
	analyticsCategoryExprSQL,
	analyticsEffectiveDateSQL("COALESCE(inv->>'invoice_date','')", analyticsCategoryExprSQL, "COALESCE(inv->>'accounting_period','')"),
)

// analyticsYearsSQLPostgres 提取库内真实有数据的年份（降序）。
//
// 只看「有发票日期」的记录：没有日期的票无法归入任何年份，
// 让它参与年份列表只会产生一个点了什么都没有的选项。
//
// 第 117-B8 轮：按分析归属日期取年份（水电气次月开票归属上月），
// 否则 2026-01 的电费票会让 2025 年被误判成「无数据」。
var analyticsYearsSQLPostgres = fmt.Sprintf(`
WITH flat AS (
  SELECT
    %s AS cat,
    COALESCE(inv->>'invoice_date','') AS d_raw,
    COALESCE(inv->>'accounting_period','') AS ap
  FROM knowledges k
  CROSS JOIN LATERAL jsonb_array_elements((CASE WHEN jsonb_typeof(k.custom_metadata->'invoices')='array' THEN k.custom_metadata->'invoices' ELSE '[]'::jsonb END)) inv
  WHERE k.deleted_at IS NULL
    AND k.knowledge_base_id = $1
    AND k.tenant_id = $2
    AND COALESCE(k.custom_metadata->>'kind','') = 'invoice'
),
eff AS (
  SELECT %s AS d FROM flat
)
SELECT DISTINCT substring(d, 1, 4) AS y
FROM eff
WHERE COALESCE(d,'') ~ '^[0-9]{4}'
ORDER BY 1 DESC`,
	analyticsCategoryExprSQL,
	analyticsEffectiveDateSQL("d_raw", "cat", "ap"),
)

// analyticsScopesRow 是 scopes SQL 的单行。
type analyticsScopesRow struct {
	Category   string  `gorm:"column:category"`
	Count      int     `gorm:"column:cnt"`
	SumTotal   float64 `gorm:"column:sum_total"`
}

// BuildScopeTree 构建完整视角树。
//
// 结构：module:all（全局）→ 每张启用卡片（card:{id}）→ 该卡片下的每个启用子分类。
// 卡片与子分类的归属关系来自 `fleet_cert_groups` + `fleet_categories`（权威源），
// 金额/张数来自一条聚合 SQL。两者在 Go 侧合并（卡片数量很少，合并成本可忽略）。
func (s *InvoiceAnalyticsService) BuildScopeTree(
	ctx context.Context, kbID string, tenantID uint64, year int, basis string,
) (*AnalyticsScopeTree, error) {
	if basis != "amount" {
		basis = "total"
	}
	tree := &AnalyticsScopeTree{Year: year, Basis: basis}

	// 1. 分类级聚合（一条 SQL）。
	catStats := map[string]analyticsScopesRow{}
	if s.db != nil && s.db.Dialector != nil && s.db.Dialector.Name() == "postgres" {
		from := fmt.Sprintf("%d-01-01", year)
		to := fmt.Sprintf("%d-12-31", year)
		var rows []analyticsScopesRow
		if err := s.db.WithContext(ctx).
			Raw(analyticsScopesSQLPostgres, kbID, tenantID, from, to).
			Scan(&rows).Error; err != nil {
			return nil, fmt.Errorf("analytics scopes: %w", err)
		}
		for _, r := range rows {
			catStats[r.Category] = r
		}
	}

	// 2. 卡片与子分类字典（权威归属）。
	cards := s.invoiceAnalyticsCards(ctx)

	// 3. 合并成树。
	var grand float64
	var grandCount int
	for _, st := range catStats {
		grand += st.SumTotal
		grandCount += st.Count
	}
	tree.Total = grand
	tree.Count = grandCount

	// 真实有数据的年份（第 117-B4 轮）。失败不阻断：前端会退化为「只显示当前年份」。
	if s.db != nil && s.db.Dialector != nil && s.db.Dialector.Name() == "postgres" {
		var years []string
		if err := s.db.WithContext(ctx).
			Raw(analyticsYearsSQLPostgres, kbID, tenantID).
			Scan(&years).Error; err == nil {
			for _, y := range years {
				if n, e := strconv.Atoi(strings.TrimSpace(y)); e == nil && n > 0 {
					tree.AvailableYears = append(tree.AvailableYears, n)
				}
			}
		}
	}
	if len(tree.AvailableYears) == 0 {
		// 兜底：至少包含当前查询年份，避免下拉为空。
		tree.AvailableYears = []int{year}
	}

	allNode := AnalyticsScope{
		Key: scopeKeyModuleAll, Type: "module", Label: "全局总览",
		TotalAmount: grand, InvoiceCount: grandCount, Ratio: 1,
	}

	// 已知分类集合（用于判断哪些分类已挂到卡片下）。
	assigned := map[string]struct{}{}
	cardNodes := make([]AnalyticsScope, 0, len(cards))
	for _, c := range cards {
		if strings.TrimSpace(c.Key) == "" {
			continue
		}
		node := AnalyticsScope{
			Key: scopeKeyCardPfx + c.Key, Type: "card",
			Label: c.Label, CardID: c.Key,
		}
		children := make([]AnalyticsScope, 0, len(c.Tabs))
		for _, tab := range c.Tabs {
			name := strings.TrimSpace(tab)
			if name == "" {
				continue
			}
			assigned[name] = struct{}{}
			st := catStats[name]
			child := AnalyticsScope{
				Key: scopeKeyCatPfx + name, Type: "category",
				Label: name, Category: name, CardID: c.Key,
				TotalAmount: st.SumTotal, InvoiceCount: st.Count,
			}
			if grand > 0 {
				child.Ratio = st.SumTotal / grand
			}
			node.TotalAmount += child.TotalAmount
			node.InvoiceCount += child.InvoiceCount
			children = append(children, child)
		}
		// 子分类**保持字典顺序**（第 117-B4 轮修复）。
		//
		// 旧实现这里按金额降序重排，于是能耗卡下变成「电费 → 油费 → 水费 → 气费」，
		// 而业务页的二级方块标签是 fleet_categories.sort_order 的顺序
		// （电费 → 水费 → 气费 → 油费）。同一组分类在两页顺序不同，
		// 用户从分析页点回列表时会觉得「标签位置跳了」。
		// 字典 SQL 已按 sort_order 排好，这里绝不能再重排。
		node.Children = children
		if grand > 0 {
			node.Ratio = node.TotalAmount / grand
		}
		cardNodes = append(cardNodes, node)
	}

	// 4. 兜底：库里有数据、但分类不在任何卡片下的（历史脏数据 / 已删分类）。
	//
	// 第 117-B5 轮：**不再新建「未归类」胶囊**，改为并入「其它票据」卡片。
	//
	// 真库取证（2026 年）：9 个分类值不在 fleet_categories 字典里 ——
	// 「其它发票」65 张 / 181,266.35 元、「水电发票」8 张 / 1,393,316.66 元、
	// 「租赁费」335,415.92 元、「通行费」28,469.89 元等。它们是历史遗留的分类值
	// （字典里只有 10 个启用分类，而库里出现过 18 个值）。
	//
	// 旧实现把这些金额全塞进 `card:unassigned`「未归类」节点，于是顶部多出一个
	// **顶部大卡里根本没有的胶囊**「未归类 18.1万」：用户点它能看到数据，
	// 但在业务页找不到对应卡片，只能怀疑「是不是多算了一笔」。
	//
	// 现在的归属规则与 `cardCaseExpr` 的 SQL 兜底完全一致（都归「其它票据」），
	// 保证「视角树上的卡片金额」与「按卡片拆分的表格列」是同一套口径。
	orphanTotal := 0.0
	orphanCount := 0
	for _, name := range sortedCategoryNames(catStats) {
		if _, ok := assigned[name]; ok {
			continue
		}
		st := catStats[name]
		if st.Count == 0 {
			continue
		}
		orphanTotal += st.SumTotal
		orphanCount += st.Count
	}
	if orphanCount > 0 {
		if i := indexOfFallbackCard(cardNodes); i >= 0 {
			// 并入「其它票据」：金额与张数都加上，占比随之更新。
			cardNodes[i].TotalAmount += orphanTotal
			cardNodes[i].InvoiceCount += orphanCount
			if grand > 0 {
				cardNodes[i].Ratio = cardNodes[i].TotalAmount / grand
			}
		} else {
			// 极端情况：字典里一张卡片都没有（空库/字典损坏）。
			// 此时仍要给金额一个落点，否则「全局总额 != 各卡片之和」。
			cardNodes = append(cardNodes, AnalyticsScope{
				Key: scopeKeyCardPfx + "unassigned", Type: "card", Label: "其它票据",
				TotalAmount: orphanTotal, InvoiceCount: orphanCount,
			})
			if grand > 0 {
				cardNodes[len(cardNodes)-1].Ratio = orphanTotal / grand
			}
		}
	}

	allNode.Children = cardNodes
	tree.Scopes = []AnalyticsScope{allNode}
	return tree, nil
}

// sortedCategoryNames 返回排序后的分类名（稳定输出，便于调试与快照对比）。
func sortedCategoryNames(m map[string]analyticsScopesRow) []string {
	names := make([]string, 0, len(m))
	for name := range m {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

// indexOfFallbackCard 找「其它票据」卡片的索引（找不到返回 -1）。
//
// 匹配顺序：先按名字含「其它 / 其他」，再退到最后一个非「历史记录」卡片。
// 为什么不写死 key：卡片 id 是租户数据（`invoice-card-misc`），
// 换个租户/重建字典就可能变；按语义匹配更稳。
func indexOfFallbackCard(nodes []AnalyticsScope) int {
	for i, n := range nodes {
		if strings.Contains(n.Label, "其它") || strings.Contains(n.Label, "其他") {
			return i
		}
	}
	// 退路：最后一个不是「历史记录」的卡片。
	for i := len(nodes) - 1; i >= 0; i-- {
		if !strings.Contains(nodes[i].Label, "历史") {
			return i
		}
	}
	return -1
}

// resolveScope 把视角键解析成完整描述（供 Profiler / 蓝图使用）。
func (s *InvoiceAnalyticsService) resolveScope(ctx context.Context, key string) AnalyticsScope {
	typ, id := ParseScopeKey(key)
	sc := AnalyticsScope{Key: key, Type: typ}
	switch typ {
	case "module":
		sc.Key = scopeKeyModuleAll
		sc.Label = "全局总览"
	case "card":
		sc.CardID = id
		sc.Label = id
		// 只取一次字典（有 30s 缓存），避免同一请求内多次跨洋查询。
		cards := s.invoiceAnalyticsCards(ctx)
		for _, c := range cards {
			if c.Key == id {
				sc.Label = c.Label
				break
			}
		}
	default:
		sc.Category = id
		sc.Label = id
		// 找它归属的卡片（供卡片级联动使用）。
		cards := s.invoiceAnalyticsCards(ctx)
		for _, c := range cards {
			for _, tab := range c.Tabs {
				if strings.TrimSpace(tab) == id {
					sc.CardID = c.Key
					break
				}
			}
		}
	}
	return sc
}

// 编译期断言：确保 types 仍被引用（后续扩展用）。
var _ = types.FleetCategory{}
