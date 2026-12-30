// 第 117-B12.7 轮 Go 单测：年度累计支出对比（YTD）与双轴图全面下线。
//
// 覆盖：
//  ① 逐月累加精确度（本月累计 = 1..N 本期金额之和）、去年累计独立累加；
//  ② 未来空期智能截断：最后有金额期之后的 cum_current / cum_delta / cum_yoy_pct = null；
//  ③ 累计差额 = cum_current - cum_previous，累计同比 = 差额 / cum_previous（1 位小数，
//     去年同期累计为 0 时返回 null）；
//  ④ 按季 / 半年 / 按年粒度聚合（先按期汇总再逐期累加）；
//  ⑤ 蓝图/白名单/问数不再生成 dual_axis，非通行费右 6 列统一为 cumulative_compare；
//  ⑥ 移除跨模块市电账单查询（SQL 与源码零 utility_bill / 字面量问号）；
//  ⑦ da_analytics_blueprints 旧 dual_axis 缓存失效（schema_hash 清空）；
//  ⑧ SQLite 测试方言兼容。
package service

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func r127DB(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "r127.db")), &gorm.Config{Logger: logger.Discard})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	t.Cleanup(func() { _ = sqlDB.Close() })
	require.NoError(t, db.Exec(`CREATE TABLE knowledges (
		id TEXT PRIMARY KEY,
		tenant_id INTEGER,
		knowledge_base_id TEXT,
		deleted_at DATETIME,
		custom_metadata JSON
	)`).Error)
	return db
}

func r127Insert(t *testing.T, db *gorm.DB, id, kbID string, meta map[string]any) {
	t.Helper()
	raw, err := json.Marshal(meta)
	require.NoError(t, err)
	require.NoError(t, db.Exec(
		`INSERT INTO knowledges (id, tenant_id, knowledge_base_id, deleted_at, custom_metadata) VALUES (?, 1, ?, NULL, ?)`,
		id, kbID, string(raw),
	).Error)
}

func r127Invoice(cat, no, ap string, amount float64) map[string]any {
	return map[string]any{
		"kind":             "invoice",
		"extract_status":   "success",
		"invoice_category": cat,
		"fleet_cert_type":  cat,
		"invoices": []any{map[string]any{
			"invoice_no":       no,
			"invoice_date":     ap + "-05",
			"invoice_type":     cat,
			"category":         cat,
			"accounting_period": ap,
			"total_amount":     amount,
			"items":            []any{},
		}},
	}
}

func r127WaterScope() AnalyticsScope {
	return AnalyticsScope{Key: "cat:水费发票", Type: "category", Category: "水费发票", Label: "水费发票"}
}

func r127CumWidget() types.BlueprintWidget {
	return types.BlueprintWidget{
		ID: "w_aux_cumulative", Type: types.WidgetTypeCumulativeCompare, Slot: types.SlotAuxRight6,
		Title: "年度累计支出对比",
	}
}

func r127Ptr(v float64) *float64 { return &v }

// r127WaterDB 2026 水费 1..11 月有票（12 月无票）；2025 水费 12 个月全有票。
func r127WaterDB(t *testing.T) *gorm.DB {
	db := r127DB(t)
	amt2025 := []float64{100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200}
	amt2026 := []float64{318.98, 240.12, 454.14, 483.37, 485.98, 435.35, 766.30, 1156.75, 494.33, 401.42, 335.65}
	for i, a := range amt2025 {
		r127Insert(t, db, fmt.Sprintf("w25-%02d", i+1), "kb-inv",
			r127Invoice("水费发票", fmt.Sprintf("W25-%02d", i+1), fmt.Sprintf("2025-%02d", i+1), a))
	}
	for i, a := range amt2026 {
		r127Insert(t, db, fmt.Sprintf("w26-%02d", i+1), "kb-inv",
			r127Invoice("水费发票", fmt.Sprintf("W26-%02d", i+1), fmt.Sprintf("2026-%02d", i+1), a))
	}
	// 其它分类/其它知识库的干扰记录不得混入水费视角。
	r127Insert(t, db, "other-elec", "kb-inv", r127Invoice("电费发票", "E26-01", "2026-03", 99999))
	r127Insert(t, db, "other-kb", "kb-other", r127Invoice("水费发票", "W26-X", "2026-03", 88888))
	return db
}

func r127RunCum(t *testing.T, db *gorm.DB, scope AnalyticsScope, gran string) AnalyticsWidgetData {
	t.Helper()
	svc := &InvoiceAnalyticsService{db: db}
	req := AnalyticsQueryRequest{ScopeKey: scope.Key, Year: 2026, Granularity: gran, Basis: "total"}
	data, ok := svc.buildCumulativeCompare(context.Background(), "kb-inv", 1, scope, nil, req, r127CumWidget())
	require.True(t, ok, "年度累计支出对比必须返回数据")
	return data
}

func TestRound117B127_MonthlyCumulativeAndSmartTruncate(t *testing.T) {
	db := r127WaterDB(t)
	data := r127RunCum(t, db, r127WaterScope(), "month")
	require.Len(t, data.Labels, 12)
	require.Len(t, data.CumCurrent, 12)
	require.Len(t, data.CumPrevious, 12)
	require.Len(t, data.CumDelta, 12)
	require.Len(t, data.CumYoyPct, 12)

	cur := []float64{318.98, 240.12, 454.14, 483.37, 485.98, 435.35, 766.30, 1156.75, 494.33, 401.42, 335.65}
	prev := []float64{100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200}
	var runC, runP float64
	for i := 0; i < 11; i++ {
		runC += cur[i]
		runP += prev[i]
		require.NotNil(t, data.CumCurrent[i], "1..11 月必须有本年累计")
		require.InDelta(t, math.Round(runC*100)/100, *data.CumCurrent[i], 0.005,
			"第 %d 月本年累计必须精确等于 1..%d 月本期金额之和", i+1, i+1)
		require.NotNil(t, data.CumPrevious[i])
		require.InDelta(t, runP, *data.CumPrevious[i], 0.005, "去年同期累计必须独立完整累加")
		require.NotNil(t, data.CumDelta[i])
		require.InDelta(t, runC-runP, *data.CumDelta[i], 0.01,
			"累计差额必须 = 本年累计 - 去年同期累计")
		require.NotNil(t, data.CumYoyPct[i], "去年同期累计 > 0 时必须有累计同比")
		expectYoy := math.Round(((runC-runP)/runP*100)*10) / 10
		require.InDelta(t, expectYoy, *data.CumYoyPct[i], 0.051, "累计同比保留 1 位小数")
	}
	// 12 月无本期金额 → 未来空期：cum_current / cum_delta / cum_yoy_pct 必须为 null
	require.Nil(t, data.CumCurrent[11], "最后一个有金额期之后的未来空期 cum_current 必须为 null")
	require.Nil(t, data.CumDelta[11], "未来空期 cum_delta 必须为 null")
	require.Nil(t, data.CumYoyPct[11], "未来空期 cum_yoy_pct 必须为 null")
	// 去年同期累计完整保留全周期作为标尺
	require.NotNil(t, data.CumPrevious[11], "去年同期累计必须完整保留 12 月")
	require.InDelta(t, 7800, *data.CumPrevious[11], 0.01, "去年同期 12 月累计 = 全年 12 个月之和")
}

func TestRound117B127_PrevZeroYoyNull(t *testing.T) {
	db := r127DB(t)
	// 2026 年 1 月有票；2025 年从 3 月才有票 → 1/2 月去年同期累计为 0
	r127Insert(t, db, "g26-01", "kb-inv", r127Invoice("气费发票", "G26-01", "2026-01", 100))
	r127Insert(t, db, "g25-03", "kb-inv", r127Invoice("气费发票", "G25-03", "2025-03", 50))
	scope := AnalyticsScope{Key: "cat:气费发票", Type: "category", Category: "气费发票", Label: "气费发票"}
	data := r127RunCum(t, db, scope, "month")
	require.NotNil(t, data.CumCurrent[0])
	require.InDelta(t, 100, *data.CumCurrent[0], 0.01)
	require.InDelta(t, 0, *data.CumPrevious[0], 0.01)
	require.Nil(t, data.CumYoyPct[0], "去年同期累计为 0 时累计同比必须为 null")
	require.NotNil(t, data.CumDelta[0])
	require.InDelta(t, 100, *data.CumDelta[0], 0.01)
	require.Nil(t, data.CumCurrent[1], "2 月无本期金额且在最后活跃期之后 → null")
}

func TestRound117B127_QuarterHalfYearYearGranularity(t *testing.T) {
	db := r127WaterDB(t)
	scope := r127WaterScope()
	// 按季：Q1=1..3 月、Q2=4..6 月、Q3=7..9 月、Q4=10..12 月（12 月为空但 10/11 有）
	q := r127RunCum(t, db, scope, "quarter")
	require.Equal(t, []string{"Q1", "Q2", "Q3", "Q4"}, q.Labels)
	q1C := 318.98 + 240.12 + 454.14
	q1P := 100.0 + 200 + 300
	require.InDelta(t, q1C, *q.CumCurrent[0], 0.01)
	require.InDelta(t, q1P, *q.CumPrevious[0], 0.01)
	q2C := 483.37 + 485.98 + 435.35
	require.InDelta(t, q1C+q2C, *q.CumCurrent[1], 0.01, "Q2 累计 = Q1+Q2 本期之和")
	q3C := 766.30 + 1156.75 + 494.33
	require.InDelta(t, q1C+q2C+q3C, *q.CumCurrent[2], 0.01)
	q4C := 401.42 + 335.65
	require.InDelta(t, q1C+q2C+q3C+q4C, *q.CumCurrent[3], 0.01)
	require.InDelta(t, 7800, *q.CumPrevious[3], 0.01)

	// 半年：H1 = 1..6 月、H2 = 7..12 月
	h := r127RunCum(t, db, scope, "half_year")
	require.Equal(t, []string{"H1", "H2"}, h.Labels)
	require.InDelta(t, q1C+q2C, *h.CumCurrent[0], 0.01)
	require.InDelta(t, q1C+q2C+q3C+q4C, *h.CumCurrent[1], 0.01)

	// 按年：单期标签 [2026]，累计 = 全年 1..11 月之和
	y := r127RunCum(t, db, scope, "year")
	require.Equal(t, []string{"2026"}, y.Labels)
	require.Len(t, y.CumCurrent, 1)
	require.InDelta(t, q1C+q2C+q3C+q4C, *y.CumCurrent[0], 0.01)
	require.InDelta(t, 7800, *y.CumPrevious[0], 0.01)
	require.NotNil(t, y.CumYoyPct[0])
}

// TestRound117B127_AllEmptyYearSafe 本年无任何数据时所有 cum_current 均为 null（不崩溃/无 NaN）。
func TestRound117B127_AllEmptyYearSafe(t *testing.T) {
	db := r127DB(t)
	r127Insert(t, db, "w25-01", "kb-inv", r127Invoice("水费发票", "W25-01", "2025-01", 100))
	data := r127RunCum(t, db, r127WaterScope(), "month")
	for i, v := range data.CumCurrent {
		require.Nil(t, v, "无本期金额的期次 cum_current 必须为 null（第 %d 期）", i+1)
	}
	require.InDelta(t, 100, *data.CumPrevious[0], 0.01)
	for _, v := range data.CumYoyPct {
		require.Nil(t, v)
	}
}

func TestRound117B127_BlueprintNeverGeneratesDualAxis(t *testing.T) {
	profiles := []AnalyticsScopeProfile{
		{ScopeKey: "module:all", ScopeType: "module", Title: "全局总览", CategoryCardinality: 3, SellerCardinality: 2},
		{ScopeKey: "card:invoice-card-energy", ScopeType: "card", Title: "能耗发票", CardID: "invoice-card-energy", CategoryCardinality: 4, SellerCardinality: 2},
		{ScopeKey: "cat:电费发票", ScopeType: "category", Title: "电费发票", Category: "电费发票", SellerCardinality: 1, HasItemsQuantity: true},
		{ScopeKey: "cat:水费发票", ScopeType: "category", Title: "水费发票", Category: "水费发票", SellerCardinality: 1, HasItemsQuantity: true},
		{ScopeKey: "cat:气费发票", ScopeType: "category", Title: "气费发票", Category: "气费发票", SellerCardinality: 1, HasItemsQuantity: true},
		{ScopeKey: "cat:油费发票", ScopeType: "category", Title: "油费发票", Category: "油费发票", SellerCardinality: 1, HasItemsQuantity: true},
		{ScopeKey: "cat:通行费发票", ScopeType: "category", Title: "通行费发票", Category: "通行费发票", PlateCardinality: 8, SellerCardinality: 1},
		{ScopeKey: "cat:办公用品", ScopeType: "category", Title: "办公用品", Category: "办公用品", SellerCardinality: 3, HasItemsQuantity: true},
	}
	for _, p := range profiles {
		bp := BuildRuleBlueprint(p)
		var typesList []string
		hasCum := false
		for _, w := range bp.Widgets {
			typesList = append(typesList, w.Type)
			require.NotEqual(t, types.WidgetTypeDualAxis, w.Type,
				"视角 %s 不得再生成双轴图", p.ScopeKey)
			if w.Type == types.WidgetTypeCumulativeCompare {
				hasCum = true
				require.Equal(t, types.SlotAuxRight6, w.Slot, "年度累计支出对比必须放右 6 列")
			}
		}
		if p.Category == "通行费发票" && p.PlateCardinality >= 2 {
			// 通行费保留车牌多折线（不被累计挤掉）
			hasPlate := false
			for _, w := range bp.Widgets {
				if w.Type == types.WidgetTypeMultiSeries && w.Dimension == "plate_no" {
					hasPlate = true
				}
			}
			require.True(t, hasPlate, "通行费必须保留车牌排行")
			continue
		}
		require.True(t, hasCum, "视角 %s 必须生成 annual cumulative 图，实际=%v", p.ScopeKey, typesList)
	}

	// 校验器必须拒绝手工/AI 传入的 dual_axis。
	clean := sanitizeBlueprint(&types.AnalyticsBlueprint{
		Widgets: []types.BlueprintWidget{
			{ID: "w1", Type: types.WidgetTypePeriodCompare, Slot: types.SlotPrimary12},
			{ID: "w2", Type: types.WidgetTypeDualAxis, Slot: types.SlotAuxRight6},
		},
	}, profiles[2])
	for _, w := range clean.Widgets {
		require.NotEqual(t, types.WidgetTypeDualAxis, w.Type, "sanitize 必须剔除 dual_axis")
	}

	// 问数白名单必须拒绝 dual_axis。
	p := profiles[2]
	bad := normalizeAskSpec(&types.BlueprintWidget{ID: "x", Type: types.WidgetTypeDualAxis}, p)
	require.Equal(t, "", bad.Type, "问数不得接受 dual_axis")
	good := normalizeAskSpec(&types.BlueprintWidget{ID: "y", Type: types.WidgetTypeCumulativeCompare}, p)
	require.Equal(t, types.WidgetTypeCumulativeCompare, good.Type)
	require.Equal(t, "年度累计支出对比", askTitleOf(*good))
}

func TestRound117B127_SQLContractAndNoUtilityQuery(t *testing.T) {
	sqlText := fmt.Sprintf(analyticsCumulativeCompareSQL,
		analyticsBaseCTE(), " AND cat = $7", periodExprFor("month"),
		"(substring($3,1,4) || "+periodSuffixExprFor("month")+")", " AND cat = $7",
		cumulativePeriodsCTE("month"))
	for _, want := range []string{
		"sum(amt) OVER (ORDER BY idx) AS cum_cur",
		"sum(prev_amt) OVER (ORDER BY idx) AS cum_prev",
		"max(idx) FILTER (WHERE amt > 0)",
		"last_active_idx",
		"WHEN r.idx <= a.last_active_idx THEN r.cum_cur ELSE NULL END AS cum_current",
		"AS cum_delta",
		"AS cum_yoy_pct",
		"ROUND((r.cum_cur - r.cum_prev) / r.cum_prev * 100, 1)",
		"generate_series(1, 12)",
	} {
		require.Contains(t, sqlText, want, "累计 SQL 缺少契约：%s", want)
	}
	require.Contains(t, sqlText, ">= $5 AND COALESCE(d,'') <= $6", "去年同期时间窗必须独立参数化")
	require.NotContains(t, sqlText, "?", "SQL 内不得出现字面量问号（GORM Raw 占位符冲突）")
	// 占位符 $1..$7 必须落在参数范围内
	re := regexp.MustCompile(`\$(\d+)`)
	for _, m := range re.FindAllStringSubmatch(sqlText, -1) {
		n, err := strconv.Atoi(m[1])
		require.NoError(t, err)
		require.LessOrEqual(t, n, 7, "占位符 $%d 越界", n)
	}

	// 跨模块市电账单查询必须彻底移除（发票分析回归纯财务金额口径）。
	widgetsSrc := mustReadFile(t, "invoice_analytics_v2_widgets.go")
	for _, banned := range []string{
		"analyticsDualAxisElectricitySQL", "analyticsDualAxisSQL", "buildDualAxis",
		"utility_bill", "市电账单", "total_kwh", "bill_period", "kWh",
	} {
		require.NotContains(t, widgetsSrc, banned, "widgets.go 不得残留跨模块市电/双轴实现：%s", banned)
	}
	// 前端/后端类型定义里不再生成用量列
	askSrc := mustReadFile(t, "invoice_analytics_v2_ask.go")
	require.NotContains(t, askSrc, "summaryDual", "问数不得残留双轴摘要")
	require.Contains(t, askSrc, "summaryCumulative", "问数必须使用累计摘要")
}

func TestRound117B127_InvalidateLegacyBlueprintCache(t *testing.T) {
	db := r127DB(t)
	require.NoError(t, db.AutoMigrate(&types.AnalyticsBlueprintRecord{}))
	old := types.AnalyticsBlueprintRecord{
		ID: "bp-old", TenantID: 1, KnowledgeBaseID: "kb", ScopeKey: "cat:电费发票",
		SchemaHash: "legacyhash",
		BlueprintJSON: `{"widgets":[{"id":"w_aux_dual","type":"dual_axis_metric"}]}`,
	}
	clean := types.AnalyticsBlueprintRecord{
		ID: "bp-clean", TenantID: 1, KnowledgeBaseID: "kb", ScopeKey: "cat:通行费发票",
		SchemaHash: "keepme",
		BlueprintJSON: `{"widgets":[{"id":"w_aux_plate","type":"multi_series_trend"}]}`,
	}
	require.NoError(t, db.Create(&old).Error)
	require.NoError(t, db.Create(&clean).Error)

	svc := &InvoiceAnalyticsService{db: db}
	svc.EnsureBlueprintSchema(context.Background())
	// 再跑一次验证幂等
	svc.EnsureBlueprintSchema(context.Background())

	var gotOld, gotClean types.AnalyticsBlueprintRecord
	require.NoError(t, db.Where("id = ?", "bp-old").First(&gotOld).Error)
	require.NoError(t, db.Where("id = ?", "bp-clean").First(&gotClean).Error)
	require.Equal(t, "", gotOld.SchemaHash, "含 dual_axis 的旧蓝图缓存必须失效（schema_hash 清空）")
	require.Equal(t, "keepme", gotClean.SchemaHash, "不含双轴的蓝图缓存不得误清")
}

func TestRound117B127_SummaryCumulativeNoNaN(t *testing.T) {
	d := AnalyticsWidgetData{
		Labels:      []string{"1月", "2月", "3月"},
		CumCurrent:  []*float64{r127Ptr(100), r127Ptr(250), nil},
		CumPrevious: []*float64{r127Ptr(90), r127Ptr(220), r127Ptr(300)},
	}
	got := askAnswerSummary(types.BlueprintWidget{Type: types.WidgetTypeCumulativeCompare}, d, AnalyticsScopeProfile{}, "month", "total")
	require.Contains(t, got, "累计支出")
	require.Contains(t, got, "250.00")
	require.NotContains(t, got, "NaN")
	require.NotContains(t, got, "Inf")
	require.True(t, strings.HasSuffix(got, "。"))

	empty := askAnswerSummary(types.BlueprintWidget{Type: types.WidgetTypeCumulativeCompare}, AnalyticsWidgetData{}, AnalyticsScopeProfile{}, "month", "total")
	require.Contains(t, empty, "没有可用")
}
