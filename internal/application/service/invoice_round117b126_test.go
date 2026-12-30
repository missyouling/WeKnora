// 第 117-B12.6 轮 Go 单测：电费「电量与金额」双轴 —— 发票管金额、市电账单管电量。
//
// 覆盖：
//
//	① 同一所属期 2 张电费发票 + 1 份市电账单：金额 = 两张发票之和、
//	   电量严格 = 1 份市电账单本期电量（绝不因 2 张票翻倍）、均价 = 总金额 / 电量；
//	② 按季 / 按年：先按月聚合再按目标周期求和，均价为周期加权均价；
//	③ 缺市电账单月份：电量为 0、均价为 0（安全不除零 / 无 NaN）；
//	④ 同月重复市电账单取 MAX（不重复累加）；
//	⑤ 生产 PostgreSQL SQL 契约：月度先聚合 + LEFT JOIN、防 jsonb ?、参数不越界；
//	⑥ 仅电费视角走市电电量口径（水/气/油与混合卡片不受影响）；
//	⑦ SQLite 方言兜底（无市电账单时电量安全回落 0）。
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

// r126TestDB 建一个只含 knowledges 最小列的内存 SQLite 库。
func r126TestDB(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "r126.db")), &gorm.Config{Logger: logger.Discard})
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

func r126Insert(t *testing.T, db *gorm.DB, id, kbID string, meta map[string]any) {
	t.Helper()
	raw, err := json.Marshal(meta)
	require.NoError(t, err)
	require.NoError(t, db.Exec(
		`INSERT INTO knowledges (id, tenant_id, knowledge_base_id, deleted_at, custom_metadata) VALUES (?, 1, ?, NULL, ?)`,
		id, kbID, string(raw),
	).Error)
}

// r126ElectricityFile 造一份电费发票文件（可含 1..n 张票）。
func r126ElectricityFile(invNo, date, ap string, amount float64) map[string]any {
	return map[string]any{
		"kind":             "invoice",
		"extract_status":   "success",
		"invoice_category": "电费发票",
		"fleet_cert_type":  "电费发票",
		"invoices": []any{map[string]any{
			"invoice_no":        invNo,
			"invoice_date":      date,
			"invoice_type":      "电费发票",
			"category":          "电费发票",
			"accounting_period": ap,
			"total_amount":      amount,
			"items":             []any{},
		}},
	}
}

// r126UtilityBill 造一份市电账单文件。
func r126UtilityBill(period string, kwh any) map[string]any {
	return map[string]any{
		"kind":            "utility_bill",
		"fleet_cert_type": "市电账单",
		"records": []any{map[string]any{
			"bill_period": period,
			"total_kwh":   kwh,
		}},
	}
}

func r126ElectricScope() AnalyticsScope {
	return AnalyticsScope{Key: "cat:电费发票", Type: "category", Category: "电费发票", Label: "电费发票"}
}

func r126DualWidget() types.BlueprintWidget {
	return types.BlueprintWidget{ID: "w_aux_dual", Type: types.WidgetTypeDualAxis, Slot: types.SlotAuxRight6}
}

// r126MainDB 主夹具：
//
//	2026-01：发票 1000.00（2 张各 500）+ 市电 500 kWh
//	2026-02：发票 3000.00（2 张各 1500）+ 市电 1500 kWh
//	2026-03：发票 682040.06（2 张：400000.06 + 282040.00）+ 市电 929130 kWh（1 份）
//	2026-04：发票 1000.00，无市电账单
func r126MainDB(t *testing.T) *gorm.DB {
	db := r126TestDB(t)
	r126Insert(t, db, "f-01a", "kb-inv", r126ElectricityFile("E-0101", "2026-01-08", "2026-01", 500))
	r126Insert(t, db, "f-01b", "kb-inv", r126ElectricityFile("E-0102", "2026-01-09", "2026-01", 500))
	r126Insert(t, db, "f-02a", "kb-inv", r126ElectricityFile("E-0201", "2026-02-08", "2026-02", 1500))
	r126Insert(t, db, "f-02b", "kb-inv", r126ElectricityFile("E-0202", "2026-02-09", "2026-02", 1500))
	r126Insert(t, db, "f-03a", "kb-inv", r126ElectricityFile("E-0301", "2026-03-05", "2026-03", 400000.06))
	r126Insert(t, db, "f-03b", "kb-inv", r126ElectricityFile("E-0302", "2026-03-06", "2026-03", 282040.00))
	r126Insert(t, db, "f-04a", "kb-inv", r126ElectricityFile("E-0401", "2026-04-05", "2026-04", 1000))
	r126Insert(t, db, "u-01", "kb-energy", r126UtilityBill("2026-01", 500))
	r126Insert(t, db, "u-02", "kb-energy", r126UtilityBill("2026-02", 1500))
	r126Insert(t, db, "u-03", "kb-energy", r126UtilityBill("2026-03", 929130))
	return db
}

func r126Run(t *testing.T, db *gorm.DB, gran string) AnalyticsWidgetData {
	t.Helper()
	svc := &InvoiceAnalyticsService{db: db}
	req := AnalyticsQueryRequest{ScopeKey: "cat:电费发票", Year: 2026, Granularity: gran, Basis: "total"}
	data, ok := svc.buildDualAxis(context.Background(), "kb-inv", 1, r126ElectricScope(), nil, req, r126DualWidget())
	require.True(t, ok, "电费双轴必须返回数据")
	return data
}

func r126IdxLabel(t *testing.T, labels []string, want string) int {
	t.Helper()
	for i, l := range labels {
		if l == want {
			return i
		}
	}
	t.Fatalf("labels 中找不到 %q：%v", want, labels)
	return -1
}

func TestRound117B126_MonthTwoInvoicesOneUtilityNoDouble(t *testing.T) {
	db := r126MainDB(t)
	data := r126Run(t, db, "month")
	i := r126IdxLabel(t, data.Labels, "3月")
	require.InDelta(t, 682040.06, data.Current[i], 0.005, "金额必须等于两张电费发票之和")
	require.InDelta(t, 929130, data.Quantity[i], 0.005,
		"电量必须严格等于 1 份市电账单本期电量，绝不能因 2 张发票翻倍")
	require.NotEqual(t, 1858260.0, data.Quantity[i], "电量不得翻倍")
	require.InDelta(t, 0.7341, data.AvgUnitPrice[i], 0.00005, "均价 = 总金额 / 电量（4 位小数）")
	require.False(t, math.IsNaN(data.AvgUnitPrice[i]) || math.IsInf(data.AvgUnitPrice[i], 0))
}

func TestRound117B126_MissingUtilitySafeZero(t *testing.T) {
	db := r126MainDB(t)
	data := r126Run(t, db, "month")
	i := r126IdxLabel(t, data.Labels, "4月")
	require.InDelta(t, 1000, data.Current[i], 0.005, "缺市电账单不影响发票金额")
	require.Equal(t, 0.0, data.Quantity[i], "缺市电账单电量为 0")
	require.Equal(t, 0.0, data.AvgUnitPrice[i], "电量为 0 时均价为 0（安全不除零）")
	require.False(t, math.IsNaN(data.AvgUnitPrice[i]) || math.IsInf(data.AvgUnitPrice[i], 0))
}

func TestRound117B126_QuarterAndYearWeightedPrice(t *testing.T) {
	db := r126MainDB(t)

	// 按季：Q1 = 1月+2月+3月（先按月聚合再求和），均价为季度加权均价
	q := r126Run(t, db, "quarter")
	qi := r126IdxLabel(t, q.Labels, "Q1")
	wantQ1Amt := 1000 + 3000 + 682040.06
	wantQ1Kwh := 500 + 1500 + 929130.0
	require.InDelta(t, wantQ1Amt, q.Current[qi], 0.01, "Q1 金额应为 3 个月发票金额之和")
	require.InDelta(t, wantQ1Kwh, q.Quantity[qi], 0.01, "Q1 电量应为 3 个月市电电量之和")
	require.InDelta(t, math.Round(wantQ1Amt/wantQ1Kwh*10000)/10000, q.AvgUnitPrice[qi], 0.00005,
		"Q1 均价必须 = 季度总金额 / 季度总电量（加权均价）")
	q2 := r126IdxLabel(t, q.Labels, "Q2")
	require.InDelta(t, 1000, q.Current[q2], 0.01)
	require.Equal(t, 0.0, q.Quantity[q2])
	require.Equal(t, 0.0, q.AvgUnitPrice[q2])

	// 按年：2026 年合计
	y := r126Run(t, db, "year")
	yi := r126IdxLabel(t, y.Labels, "2026")
	wantAmt := wantQ1Amt + 1000
	wantKwh := wantQ1Kwh
	require.InDelta(t, wantAmt, y.Current[yi], 0.01, "年金额应为全部月份之和")
	require.InDelta(t, wantKwh, y.Quantity[yi], 0.01, "年电量应为全部月市电电量之和")
	require.InDelta(t, math.Round(wantAmt/wantKwh*10000)/10000, y.AvgUnitPrice[yi], 0.00005,
		"年综合均价必须 = 年总金额 / 年总电量")
}

func TestRound117B126_DuplicateUtilityBillNotSummed(t *testing.T) {
	db := r126TestDB(t)
	r126Insert(t, db, "f-03", "kb-inv", r126ElectricityFile("E-0301", "2026-03-05", "2026-03", 682040.06))
	// 同一账单月两份市电账单（重复上传/新旧文件）：取 MAX，不累加
	r126Insert(t, db, "u-03a", "kb-energy", r126UtilityBill("2026-03", 929130))
	r126Insert(t, db, "u-03b", "kb-energy", r126UtilityBill("2026-03", 929130))
	data := r126Run(t, db, "month")
	i := r126IdxLabel(t, data.Labels, "3月")
	require.InDelta(t, 929130, data.Quantity[i], 0.005, "同月重复市电账单不得双倍累加")
	require.InDelta(t, 0.7341, data.AvgUnitPrice[i], 0.00005)
}

// TestRound117B126_SQLiteNoUtilityFallsBackZero 测试库没有任何市电账单时，
// 电费双轴仍可用（金额来自发票），电量安全回落 0、均价 0。
func TestRound117B126_SQLiteNoUtilityFallsBackZero(t *testing.T) {
	db := r126TestDB(t)
	r126Insert(t, db, "f-03", "kb-inv", r126ElectricityFile("E-0301", "2026-03-05", "2026-03", 682040.06))
	data := r126Run(t, db, "month")
	i := r126IdxLabel(t, data.Labels, "3月")
	require.InDelta(t, 682040.06, data.Current[i], 0.005)
	require.Equal(t, 0.0, data.Quantity[i])
	require.Equal(t, 0.0, data.AvgUnitPrice[i])
	require.False(t, math.IsNaN(data.AvgUnitPrice[i]) || math.IsInf(data.AvgUnitPrice[i], 0))
}

func TestRound117B126_ElectricityScopeOnly(t *testing.T) {
	require.True(t, isElectricityDualAxisScope(r126ElectricScope(), nil),
		"电费分类视角必须走市电电量口径")
	require.True(t, isElectricityDualAxisScope(
		AnalyticsScope{Type: "card", CardID: "x"}, []string{"电费发票"}), "单分类卡片按电费口径")
	for _, cat := range []string{"水费发票", "气费发票", "油费发票", "通行费发票"} {
		require.False(t, isElectricityDualAxisScope(
			AnalyticsScope{Type: "category", Category: cat}, nil), "%s 不得套用市电电量", cat)
	}
	require.False(t, isElectricityDualAxisScope(
		AnalyticsScope{Type: "card", CardID: "invoice-card-energy"},
		[]string{"电费发票", "水费发票", "气费发票", "油费发票"}),
		"能耗混合卡片不得把市电电量与水分/气量/油量混算")
	require.False(t, isElectricityDualAxisScope(AnalyticsScope{Type: "module"}, nil))
}

// TestRound117B126_PostgresSQLContract 锁定生产 SQL 的业务不变量：
// 月度先聚合（inv_m / util_m）→ LEFT JOIN 按月对齐 → 外层周期聚合；绝不先展开明细再 SUM。
func TestRound117B126_PostgresSQLContract(t *testing.T) {
	sqlText := fmt.Sprintf(analyticsDualAxisElectricitySQL,
		analyticsBaseCTE(), " AND cat = $5", periodSuffixExprForCol("month", "ym"))

	for _, want := range []string{
		"inv_m AS (",
		"substring(d,1,7) AS ym",
		"util_m AS (",
		"r->>'bill_period' AS ym",
		"r->>'total_kwh'",
		"MAX(",
		"LEFT JOIN util_m u ON u.ym = i.ym",
		"tenant_id = $2",
		"fleet_cert_type','') = '市电账单'",
		"kind','') = 'utility_bill'",
		"deleted_at IS NULL",
		"jsonb_typeof(k.custom_metadata->'records')='array'",
		"substring(COALESCE(r->>'bill_period',''),1,4) = substring($3,1,4)",
		"ROUND(COALESCE(sum(amt), 0) / sum(kwh), 4)",
		"ELSE 0 END AS price",
	} {
		require.Contains(t, sqlText, want, "电费双轴 SQL 缺少契约：%s", want)
	}
	// 防翻倍关键：不得再对发票明细做 LATERAL 展开、不得用 sum(DISTINCT total_amount)
	require.NotContains(t, sqlText, "jsonb_array_elements(COALESCE(s.items", "不得先展开发票明细再聚合金额/电量")
	require.NotContains(t, sqlText, "sum(DISTINCT total_amount)", "金额必须按月度发票逐张 SUM")
	require.NotContains(t, sqlText, "custom_metadata ?", "禁用 jsonb ? 运算符")
	// GORM Raw 会把字面量 `?` 当成绑定占位符（正则里的 `?` 曾被替换成参数，kwh 恒 0）
	require.NotContains(t, sqlText, "?", "SQL 内不得出现字面量问号（GORM Raw 占位符冲突）")
	require.Contains(t, sqlText, "GROUP BY 1", "同月多条记录必须在库内聚合成唯一月度值")

	// 占位符 $1..$4 + 视角 $5 均须在参数范围内（不越界）
	re := regexp.MustCompile(`\$(\d+)`)
	for _, m := range re.FindAllStringSubmatch(sqlText, -1) {
		n, err := strconv.Atoi(m[1])
		require.NoError(t, err)
		require.LessOrEqual(t, n, 5, "占位符 $%d 超出参数范围", n)
	}

	// 非电费渠道仍必须走原 SQL（不得影响水/气/油/混合视角）
	widgetsSrc := mustReadFile(t, "invoice_analytics_v2_widgets.go")
	require.Contains(t, widgetsSrc, "analyticsDualAxisSQL", "必须保留原双轴 SQL")
	require.Contains(t, widgetsSrc, "if electric {", "必须按电费视角分支选择 SQL")
	require.Contains(t, widgetsSrc, "buildElectricityDualAxisFallback", "必须保留 SQLite 兼容兜底")
	require.Contains(t, widgetsSrc, "analyticsRound4(rows[idx].Price)", "电费均价必须 4 位小数")
	require.NotContains(t, widgetsSrc, "jsonb ?", "禁用 jsonb ?")
}

func TestRound117B126_Round4Helper(t *testing.T) {
	require.InDelta(t, 0.7341, analyticsRound4(0.7340632), 1e-9)
	require.InDelta(t, 0.7004, analyticsRound4(0.7003795), 1e-9)
	require.InDelta(t, 0.7720, analyticsRound4(481647.91/623932), 1e-9)
	require.Equal(t, 0.0, analyticsRound4(0))
}

func TestRound117B126_AssembleUsesWeightedPriceNotNull(t *testing.T) {
	// 纯装配函数：跨月加权（不是各月均价的简单平均）
	data := assembleElectricityDualAxisData(
		r126DualWidget(), "quarter", 2026,
		map[string]float64{"2026-01": 100, "2026-02": 300},
		map[string]float64{"2026-01": 100, "2026-02": 100},
	)
	qi := r126IdxLabel(t, data.Labels, "Q1")
	require.InDelta(t, 400, data.Current[qi], 0.01)
	require.InDelta(t, 200, data.Quantity[qi], 0.01)
	require.InDelta(t, 2.0, data.AvgUnitPrice[qi], 0.0001, "加权均价 = 400/200=2.0")
	require.False(t, strings.Contains(fmt.Sprintf("%v", data.AvgUnitPrice), "NaN"))
}
