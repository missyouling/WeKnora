// 第 83 轮单测：两份真实样表的端到端解析验算。
//
// 输入就是用户提供的原始文件（复制到 testdata/）：
//   · testdata/fuel.csv   —— 消费明细_2026-11-02 (1).csv（PK 伪装 xlsx，Sheet「消费记录」）
//   · testdata/charge.xlsx —— 订单流水-2026-11-30 09_51_51.xlsx（Sheet「Sheet」）
//
// 断言口径与用户验收基线逐字对齐：
//   加油 21 条 / 油量 3411.27 / 应收 28567.42 / 折扣 276.03 / 实付 28291.39
//   充电 24 条 / 充电量 1562.941 / 电费 1001.37 / 服务费 0 / 总费用 1001.37
package handler

import (
	"os"
	"strconv"
	"strings"
	"testing"
)

// ---- 读取与数值工具 ----

func readSample83(t *testing.T, name string) [][]string {
	t.Helper()
	data, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Skipf("样表 testdata/%s 不存在，跳过端到端验算: %v", name, err)
	}
	rows, err := readImportRows(data)
	if err != nil {
		t.Fatalf("解析 testdata/%s 失败: %v", name, err)
	}
	return rows
}

func toFloat83(t *testing.T, s string) float64 {
	t.Helper()
	s = strings.TrimSpace(strings.ReplaceAll(s, ",", ""))
	if s == "" {
		return 0
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil {
		t.Fatalf("数值「%s」解析失败: %v", s, err)
	}
	return f
}

func approx83(a, b float64) bool {
	d := a - b
	return d < 0.02 && d > -0.02
}

// cell83 按字段名取列值（列名用归一后的表头匹配）。
func cell83(row []string, colOf map[string]int, name string) string {
	i, ok := colOf[name]
	if !ok || i < 0 || i >= len(row) {
		return ""
	}
	return strings.TrimSpace(row[i])
}

// ---- ① 加油记录：真实 21 条 ----

func TestRound83FuelSampleEndToEnd(t *testing.T) {
	rows := readSample83(t, "fuel.csv")
	if len(rows) < 2 {
		t.Fatalf("加油样表应有表头 + 数据，实际 %d 行", len(rows))
	}
	// 表头必须能被 4 卡片字段映射（序号列不应参与）
	fields := fleetCostCardSubs82("加油记录")
	mapped := mapImportHeaders82(fields, rows[0])
	colOf := map[string]int{}
	for idx, name := range mapped {
		colOf[name] = idx
	}
	// 关键列必须命中
	for _, need := range []string{"订单号", "订单时间", "车牌号", "油量", "油品应收金额", "油品折扣", "实付金额", "油站名称", "卡号", "会员名称", "交易后余额", "交易流水号", "司机姓名", "司机编号", "商品品类", "交易所属机构", "交易子类型", "油品实收金额", "非油商品名", "非油应收金额", "非油实收金额", "非油折扣", "账户编号", "会员手机号"} {
		if _, ok := colOf[need]; !ok {
			t.Fatalf("加油样表表头未能映射字段「%s」", need)
		}
	}

	data := rows[1:]
	if len(data) != 21 {
		t.Fatalf("加油样表应 21 条数据，实际 %d 条", len(data))
	}

	var qty, gross, disc, paid float64
	cars := map[string]bool{}
	badRows := []int{}
	for i, r := range data {
		q := toFloat83(t, cell83(r, colOf, "油量"))
		g := toFloat83(t, cell83(r, colOf, "油品应收金额"))
		d := toFloat83(t, cell83(r, colOf, "油品折扣"))
		p := toFloat83(t, cell83(r, colOf, "实付金额"))
		// 逐行勾稽：应收 - 折扣 == 实付
		if g-d-p > 0.01 || p-(g-d) > 0.01 {
			badRows = append(badRows, i+2)
		}
		qty += q
		gross += g
		disc += d
		paid += p
		if c := cell83(r, colOf, "车牌号"); c != "" {
			cars[c] = true
		}
	}
	if len(badRows) > 0 {
		t.Fatalf("加油样表逐行勾稽失败（应收-折扣!=实付）行号: %v", badRows)
	}
	if !approx83(qty, 3411.27) {
		t.Fatalf("油量合计应为 3411.27，实际 %.2f", qty)
	}
	if !approx83(gross, 28567.42) {
		t.Fatalf("油品应收金额合计应为 28567.42，实际 %.2f", gross)
	}
	if !approx83(disc, 276.03) {
		t.Fatalf("油品折扣合计应为 276.03，实际 %.2f", disc)
	}
	if !approx83(paid, 28291.39) {
		t.Fatalf("实付金额合计应为 28291.39，实际 %.2f", paid)
	}
	// 应收 - 折扣 == 实付（合计级也要成立）
	if !approx83(gross-disc, paid) {
		t.Fatalf("合计勾稽失败：%.2f - %.2f != %.2f", gross, disc, paid)
	}
	if len(cars) != 4 {
		t.Fatalf("加油样表应覆盖 4 辆车，实际 %d: %v", len(cars), cars)
	}
	for _, c := range []string{"渝C81022", "渝C87567", "渝D95256", "渝A75R1C"} {
		if !cars[c] {
			t.Fatalf("加油样表缺少车辆「%s」", c)
		}
	}
}

// TestRound83FuelLongNumberFidelity 长单号/卡号/司机编号必须逐位保真。
func TestRound83FuelLongNumberFidelity(t *testing.T) {
	rows := readSample83(t, "fuel.csv")
	fields := fleetCostCardSubs82("加油记录")
	mapped := mapImportHeaders82(fields, rows[0])
	colOf := map[string]int{}
	for idx, name := range mapped {
		colOf[name] = idx
	}
	order := cell83(rows[1], colOf, "订单号")
	if len(order) != 25 || order != "2610300919450006766218001" {
		t.Fatalf("订单号失真：%q（len=%d），期望 25 位 2610300919450006766218001", order, len(order))
	}
	if len(cell83(rows[1], colOf, "卡号")) != 16 {
		t.Fatalf("卡号应为 16 位，实际 %q", cell83(rows[1], colOf, "卡号"))
	}
	if len(cell83(rows[1], colOf, "司机编号")) != 17 {
		t.Fatalf("司机编号应为 17 位，实际 %q", cell83(rows[1], colOf, "司机编号"))
	}
	// 绝不能出现科学计数法
	for _, r := range rows[1:] {
		for _, name := range []string{"订单号", "卡号", "司机编号"} {
			v := cell83(r, colOf, name)
			if strings.Contains(v, "e+") || strings.Contains(v, "E+") || strings.Contains(v, "e-") || strings.Contains(v, "E-") {
				t.Fatalf("字段 %s 出现科学计数法: %q", name, v)
			}
		}
	}
	// 合并更新去重键必须唯一（21 条 21 个不同订单号）
	seen := map[string]bool{}
	for _, r := range rows[1:] {
		o := cell83(r, colOf, "订单号")
		if o == "" {
			continue
		}
		if seen[o] {
			t.Fatalf("订单号重复，合并更新会误合并: %s", o)
		}
		seen[o] = true
	}
	if len(seen) != 21 {
		t.Fatalf("应有 21 个唯一订单号，实际 %d", len(seen))
	}
}

// ---- ② 充电记录：真实 24 条 ----

func TestRound83ChargeSampleEndToEnd(t *testing.T) {
	rows := readSample83(t, "charge.xlsx")
	if len(rows) < 2 {
		t.Fatalf("充电样表应有表头 + 数据，实际 %d 行", len(rows))
	}
	fields := fleetCostCardSubs82("充电记录")
	mapped := mapImportHeaders82(fields, rows[0])
	colOf := map[string]int{}
	for idx, name := range mapped {
		colOf[name] = idx
	}
	for _, need := range []string{"充电订单号", "开始充电时间", "结束时间", "车牌号码", "站点名称", "开始SOC", "结束SOC", "充电量", "电费", "服务费", "总费用", "支付方式", "订单状态", "尖总电量", "深谷总电量", "深谷总服务费", "车辆自编号", "VIN码"} {
		if _, ok := colOf[need]; !ok {
			t.Fatalf("充电样表表头未能映射字段「%s」", need)
		}
	}

	data := rows[1:]
	if len(data) != 24 {
		t.Fatalf("充电样表应 24 条数据，实际 %d 条", len(data))
	}

	var kwh, fee, svc, total float64
	cars := map[string]bool{}
	for _, r := range data {
		kwh += toFloat83(t, cell83(r, colOf, "充电量"))
		fee += toFloat83(t, cell83(r, colOf, "电费"))
		svc += toFloat83(t, cell83(r, colOf, "服务费"))
		total += toFloat83(t, cell83(r, colOf, "总费用"))
		if c := cell83(r, colOf, "车牌号码"); c != "" {
			cars[c] = true
		}
	}
	if !approx83(kwh, 1562.941) {
		t.Fatalf("充电量合计应为 1562.941，实际 %.3f", kwh)
	}
	if !approx83(fee, 1001.37) {
		t.Fatalf("电费合计应为 1001.37，实际 %.2f", fee)
	}
	if !approx83(svc, 0) {
		t.Fatalf("服务费合计应为 0，实际 %.2f", svc)
	}
	if !approx83(total, 1001.37) {
		t.Fatalf("总费用合计应为 1001.37，实际 %.2f", total)
	}
	if !approx83(fee+svc, total) {
		t.Fatalf("合计勾稽失败：电费 + 服务费 != 总费用（%.2f + %.2f != %.2f）", fee, svc, total)
	}
	if len(cars) != 2 {
		t.Fatalf("充电样表应覆盖 2 辆车，实际 %d: %v", len(cars), cars)
	}
	for _, c := range []string{"川AE75938", "渝AAU0092"} {
		if !cars[c] {
			t.Fatalf("充电样表缺少车辆「%s」", c)
		}
	}
}

// TestRound83ChargeLongNumberFidelity 32 位充电订单号必须逐位保真。
func TestRound83ChargeLongNumberFidelity(t *testing.T) {
	rows := readSample83(t, "charge.xlsx")
	fields := fleetCostCardSubs82("充电记录")
	mapped := mapImportHeaders82(fields, rows[0])
	colOf := map[string]int{}
	for idx, name := range mapped {
		colOf[name] = idx
	}
	order := cell83(rows[1], colOf, "充电订单号")
	if len(order) != 32 || order != "38202610301793332804415646090800" {
		t.Fatalf("充电订单号失真：%q（len=%d）", order, len(order))
	}
	if n := len(cell83(rows[1], colOf, "充电卡号")); n != 18 {
		t.Fatalf("充电卡号应为 18 位，实际 %d（%q）", n, cell83(rows[1], colOf, "充电卡号"))
	}
	seen := map[string]bool{}
	for _, r := range rows[1:] {
		o := cell83(r, colOf, "充电订单号")
		if o == "" {
			continue
		}
		if seen[o] {
			t.Fatalf("充电订单号重复：%s", o)
		}
		seen[o] = true
		if strings.Contains(o, "e+") || strings.Contains(o, "E+") || strings.Contains(o, "e-") || strings.Contains(o, "E-") {
			t.Fatalf("充电订单号出现科学计数法: %q", o)
		}
	}
	if len(seen) != 24 {
		t.Fatalf("应有 24 个唯一充电订单号，实际 %d", len(seen))
	}
}

// TestRound83SheetSelection Sheet 名必须准确命中（消费记录 / Sheet）。
func TestRound83SheetSelection(t *testing.T) {
	// 两个文件都能解析出非空表头，说明 Sheet 选择正确
	fuel := readSample83(t, "fuel.csv")
	if len(fuel[0]) < 20 {
		t.Fatalf("加油样表表头列数异常（%d），Sheet 可能选错", len(fuel[0]))
	}
	charge := readSample83(t, "charge.xlsx")
	if len(charge[0]) < 40 {
		t.Fatalf("充电样表表头列数异常（%d），Sheet 可能选错", len(charge[0]))
	}
	// 首选列表必须包含这两个真实的 Sheet 名
	hasConsume, hasSheet := false, false
	for _, n := range xlsxPreferredSheets {
		if n == "消费记录" {
			hasConsume = true
		}
		if n == "Sheet" {
			hasSheet = true
		}
	}
	if !hasConsume || !hasSheet {
		t.Fatalf("xlsxPreferredSheets 必须含「消费记录」与「Sheet」，实际 %v", xlsxPreferredSheets)
	}
}
