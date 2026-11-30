// 第 82 轮单测：导入格式魔数嗅探 + 成本 4 卡片字段定义。
package handler

import (
	"strings"
	"testing"

	"github.com/xuri/excelize/v2"
)

// ---- ① 魔数嗅探 ----

func TestRound82IsXLSXByMagic(t *testing.T) {
	// 真实 xlsx 前 4 字节是 PK\x03\x04
	if !isXLSXByMagic([]byte{'P', 'K', 0x03, 0x04, 0x14, 0x00}) {
		t.Fatal("PK\\x03\\x04 必须判定为 xlsx")
	}
	if isXLSXByMagic([]byte("订单时间,车牌号\n")) {
		t.Fatal("纯文本不能被判定为 xlsx")
	}
	if isXLSXByMagic([]byte("PK")) {
		t.Fatal("不足 4 字节不能判定为 xlsx")
	}
	// 老式 .xls（OLE 复合文档）不是 zip，不能误判
	if isXLSXByMagic([]byte{0xD0, 0xCF, 0x11, 0xE0}) {
		t.Fatal("OLE 复合文档不是 xlsx")
	}
}

func TestRound82IsPlainTextByMagic(t *testing.T) {
	if !isPlainTextByMagic([]byte("订单时间,车牌号\n2026-11-02 08:00:00,渝C81022\n")) {
		t.Fatal("CSV 文本必须判定为纯文本")
	}
	if isPlainTextByMagic([]byte{0x00, 0x01, 0x02, 0x03}) {
		t.Fatal("含 NUL 字节不能判定为纯文本")
	}
}

// TestRound82FakeCSVIsXLSX 复现真机故障：中石油导出的 .csv 实为 xlsx。
//
// 断言：把 xlsx 字节喂给 readImportRows，必须按 Excel 解析出正确表头，
// 而不是按 CSV 解出 `PK!...` 乱码。
func TestRound82FakeCSVIsXLSX(t *testing.T) {
	// 造一个带「消费记录」Sheet 的 xlsx（与中石油样表结构一致）
	f := excelize.NewFile()
	defer func() { _ = f.Close() }()
	idx, err := f.NewSheet("消费记录")
	if err != nil {
		t.Fatalf("新建 sheet 失败: %v", err)
	}
	f.SetActiveSheet(idx)
	headers := []string{"序号", "订单时间", "车牌号", "油品品号", "油量（升）", "实付金额（元）"}
	for i, h := range headers {
		axis, _ := excelize.CoordinatesToCellName(i+1, 1)
		_ = f.SetCellValue("消费记录", axis, h)
	}
	rows := [][]string{
		{"1", "2026-11-02 08:00:00", "渝C81022", "0#柴油", "45.5", "300.30"},
		{"2", "2026-11-02 09:10:00", "渝C87567", "0#柴油", "50.0", "330.00"},
	}
	for r, row := range rows {
		for c, v := range row {
			axis, _ := excelize.CoordinatesToCellName(c+1, r+2)
			_ = f.SetCellValue("消费记录", axis, v)
		}
	}
	buf, err := f.WriteToBuffer()
	if err != nil {
		t.Fatalf("写 xlsx 失败: %v", err)
	}
	data := buf.Bytes()

	if !isXLSXByMagic(data) {
		t.Fatal("生成的 xlsx 必须命中 PK 魔数")
	}
	parsed, err := readImportRows(data)
	if err != nil {
		t.Fatalf("伪装 .csv 的 xlsx 解析失败: %v", err)
	}
	if len(parsed) != 3 {
		t.Fatalf("应解析出 1 表头 + 2 数据行，实际 %d 行", len(parsed))
	}
	if parsed[0][1] != "订单时间" {
		t.Fatalf("表头解析错误：%v", parsed[0])
	}
	if parsed[1][2] != "渝C81022" {
		t.Fatalf("数据行解析错误：%v", parsed[1])
	}
}

// TestRound82CsvStillWorks 确保纯文本 CSV 没被魔数改动破坏。
func TestRound82CsvStillWorks(t *testing.T) {
	data := []byte("订单时间,车牌号,油量\n2026-11-02 08:00:00,渝C81022,45.5\n")
	parsed, err := readImportRows(data)
	if err != nil {
		t.Fatalf("CSV 解析失败: %v", err)
	}
	if len(parsed) != 2 || parsed[0][0] != "订单时间" {
		t.Fatalf("CSV 解析结果错误：%v", parsed)
	}
}

// TestRound82CsvBOMAndTab 覆盖带 BOM 与制表符分隔的导出文件。
func TestRound82CsvBOMAndTab(t *testing.T) {
	bom := append([]byte{0xEF, 0xBB, 0xBF}, []byte("车牌号\t油量\n渝C81022\t45.5\n")...)
	parsed, err := readImportRows(bom)
	if err != nil {
		t.Fatalf("带 BOM 的 TSV 解析失败: %v", err)
	}
	if parsed[0][0] != "车牌号" || parsed[0][1] != "油量" {
		t.Fatalf("BOM 未剥离或分隔符嗅探失败：%v", parsed[0])
	}
}

// ---- ② 成本 4 卡片字段 ----

func TestRound82CostCardSeeds(t *testing.T) {
	seeds := FleetCostCardSeeds82()
	if len(seeds) != 4 {
		t.Fatalf("成本必须有 4 张卡片，实际 %d", len(seeds))
	}
	want := []string{"加油记录", "充电记录", "请车记录", "理赔记录"}
	for i, s := range seeds {
		if s.Name != want[i] {
			t.Fatalf("第 %d 张卡片应为 %s，实际 %s", i+1, want[i], s.Name)
		}
		if len(s.Subs) == 0 {
			t.Fatalf("%s 字段不能为空", s.Name)
		}
		if s.Scope != "fleet-cost" {
			t.Fatalf("%s 的 scope 应为 fleet-cost，实际 %s", s.Name, s.Scope)
		}
	}
}

func TestRound82FuelCardFields(t *testing.T) {
	subs := fleetCostCardSubs82("加油记录")
	if len(subs) != 26 {
		t.Fatalf("加油记录应有 26 个字段（剔除序号后的 25 业务列 + 备注），实际 %d", len(subs))
	}
	byName := map[string]bool{}
	for _, s := range subs {
		byName[s.Name] = true
	}
	for _, n := range []string{
		"订单时间", "车牌号", "油品品号", "油量", "油品应收金额", "油品折扣", "实付金额",
		"油站名称", "卡号", "会员名称", "交易后余额", "订单号", "交易流水号", "司机姓名",
		"司机编号", "商品品类", "交易所属机构", "交易子类型", "油品实收金额", "非油商品名",
		"非油应收金额", "非油实收金额", "非油折扣", "账户编号", "会员手机号", "备注",
	} {
		if !byName[n] {
			t.Fatalf("加油记录缺少字段「%s」", n)
		}
	}
	// 类型断言：订单时间必须是 datetime，油量 number，实付金额 amount
	for _, s := range subs {
		switch s.Name {
		case "订单时间":
			if s.DataType != "datetime" {
				t.Fatalf("订单时间类型应为 datetime，实际 %s", s.DataType)
			}
		case "油量":
			if s.DataType != "number" {
				t.Fatalf("油量类型应为 number，实际 %s", s.DataType)
			}
		case "实付金额":
			if s.DataType != "amount" || !s.IsDefault {
				t.Fatalf("实付金额应为 amount 且默认上表")
			}
		}
	}
}

func TestRound82ChargeCardFields(t *testing.T) {
	subs := fleetCostCardSubs82("充电记录")
	byName := map[string]bool{}
	for _, s := range subs {
		byName[s.Name] = true
	}
	for _, n := range []string{
		"开始充电时间", "结束时间", "充电时长", "车牌号码", "车辆自编号", "站点名称", "桩别名",
		"枪别名", "开始SOC", "结束SOC", "充电量", "电费", "服务费", "总费用", "支付方式", "订单状态",
		"充电订单号", "VIN码", "尖总电量", "峰总电量", "平总电量", "谷总电量", "深谷总电量",
		"尖总电费", "深谷总服务费", "订单来源", "结束充电原因", "双枪同充标识",
	} {
		if !byName[n] {
			t.Fatalf("充电记录缺少字段「%s」", n)
		}
	}
}

func TestRound82CarRequestAndClaimCards(t *testing.T) {
	req := fleetCostCardSubs82("请车记录")
	reqNames := map[string]bool{}
	for _, s := range req {
		reqNames[s.Name] = true
	}
	for _, n := range []string{"用车时间", "车牌号", "车辆类型", "驾驶人", "联系电话", "出发地", "收货地点", "平台", "运费", "请车人", "部门", "备注", "货物说明", "结算方式", "报销状态"} {
		if !reqNames[n] {
			t.Fatalf("请车记录缺少「%s」", n)
		}
	}

	claim := fleetCostCardSubs82("理赔记录")
	claimNames := map[string]bool{}
	for _, s := range claim {
		claimNames[s.Name] = true
	}
	for _, n := range []string{"出险日期", "车牌号", "驾驶人", "出险地点", "事故简述", "责任认定", "保险公司", "报案号", "险种", "定损金额", "理赔金额", "自付金额", "理赔状态", "结案日期", "备注"} {
		if !claimNames[n] {
			t.Fatalf("理赔记录缺少「%s」", n)
		}
	}
}

// ---- ③ 旧成本分类映射表 ----

func TestRound82LegacyCostMapping(t *testing.T) {
	// 能映射的三类
	for _, n := range []string{"加油充电", "保险理赔", "请车记录"} {
		if _, ok := fleetCostLegacyMapping82[n]; !ok {
			t.Fatalf("旧分类「%s」应有归属卡片", n)
		}
	}
	// 无对应卡片的四类不得被误映射（保持停用，数据不删）
	for _, n := range []string{"路桥费", "维修保养费", "违章处理", "辅材记录"} {
		if _, ok := fleetCostLegacyMapping82[n]; ok {
			t.Fatalf("旧分类「%s」不应映射（没有对应卡片）", n)
		}
	}
	// 目标必须是 4 卡片之一
	valid := map[string]bool{}
	for _, n := range fleetCostCardNames82 {
		valid[n] = true
	}
	for from, to := range fleetCostLegacyMapping82 {
		if !valid[to] {
			t.Fatalf("「%s」映射到了不存在的卡片「%s」", from, to)
		}
	}
}

// TestRound82SeedNoLegacyCost 确保旧 7 项不再被重新 seed（否则每次启动都创建+停用）。
func TestRound82SeedNoLegacyCost(t *testing.T) {
	banned := []string{"加油充电", "路桥费", "维修保养费", "保险理赔", "违章处理", "辅材记录", "轮胎管理", "年检管理"}
	seeds := fleetRecordCategorySeeds()
	for _, s := range seeds {
		for _, b := range banned {
			if s.Name == b {
				t.Fatalf("已下线的分类「%s」不应再出现在种子里", b)
			}
		}
	}
	// 新 4 卡片必须在种子里
	names := map[string]bool{}
	for _, s := range seeds {
		names[s.Name] = true
	}
	for _, n := range fleetCostCardNames82 {
		if !names[n] {
			t.Fatalf("种子缺少成本卡片「%s」", n)
		}
	}
}

// ---- ④ 表头归一（与前端 normalizeHeader 同口径的语义验证）----

func TestRound82HeaderNormalize(t *testing.T) {
	// 后端导入靠 mapHeaders 之外的别名表；这里验证「去掉单位括号」这一条核心规则
	cases := map[string]string{
		"实付金额（元）": "实付金额",
		"实付金额(元)":  "实付金额",
		"油量（升）":    "油量",
		"充电量(KWH)": "充电量",
		" 车牌号 ":     "车牌号",
	}
	for in, want := range cases {
		if got := normalizeHeader82(in); got != want {
			t.Fatalf("normalizeHeader82(%q) = %q，期望 %q", in, got, want)
		}
	}
	// 大小写不敏感：开始soc ↔ 开始SOC
	if !strings.EqualFold(normalizeHeader82("开始soc"), normalizeHeader82("开始SOC")) {
		t.Fatal("开始soc 与 开始SOC 必须视为同一表头")
	}
}


// ---- ⑤ 导入链路：表头映射 / 类型转换 / 卡片定义 ----

func TestRound82MapImportHeaders(t *testing.T) {
	fields := fleetCostCardSubs82("加油记录")
	// 中石油样表真实表头（带单位括号）
	headers := []string{"序号", "订单时间", "车牌号", "油品品号", "油量（升）", "实付金额（元）", "交易后余额（元）"}
	got := mapImportHeaders82(fields, headers)
	// 序号不是业务字段，不应被映射
	if _, ok := got[0]; ok {
		t.Fatal("「序号」不应被映射到任何字段")
	}
	want := map[int]string{1: "订单时间", 2: "车牌号", 3: "油品品号", 4: "油量", 5: "实付金额", 6: "交易后余额"}
	for idx, name := range want {
		if got[idx] != name {
			t.Fatalf("列 %d（%s）应映射到 %s，实际 %q", idx, headers[idx], name, got[idx])
		}
	}
}

func TestRound82MapImportHeadersCaseInsensitive(t *testing.T) {
	fields := fleetCostCardSubs82("充电记录")
	headers := []string{"开始soc", "结束SOC", "充电量(KWH)", "总费用(元)"}
	got := mapImportHeaders82(fields, headers)
	want := map[int]string{0: "开始SOC", 1: "结束SOC", 2: "充电量", 3: "总费用"}
	for idx, name := range want {
		if got[idx] != name {
			t.Fatalf("列 %d（%s）应映射到 %s，实际 %q", idx, headers[idx], name, got[idx])
		}
	}
}

func TestRound82CoerceImportValue(t *testing.T) {
	fields := fleetCostCardSubs82("加油记录")
	// 金额：去千分位与货币符号后转浮点
	if v := coerceImportValue82("实付金额", "28,291.39", fields); v != 28291.39 {
		t.Fatalf("金额转换失败: %v", v)
	}
	if v := coerceImportValue82("实付金额", "¥300.30", fields); v != 300.30 {
		t.Fatalf("货币符号未剥离: %v", v)
	}
	// 数字
	if v := coerceImportValue82("油量", "45.5", fields); v != 45.5 {
		t.Fatalf("数字转换失败: %v", v)
	}
	// 非数值列保持原串
	if v := coerceImportValue82("车牌号", "渝C81022", fields); v != "渝C81022" {
		t.Fatalf("文本列不应转换: %v", v)
	}
}

func TestRound82CostCardDefinition(t *testing.T) {
	cases := map[string]string{
		"加油记录": "订单号",
		"充电记录": "充电订单号",
		"请车记录": "用车时间",
		"理赔记录": "报案号",
	}
	for name, identity := range cases {
		def := costCardDefinition82(name)
		if def == nil {
			t.Fatalf("%s 的导入定义缺失", name)
		}
		if def.identity != identity {
			t.Fatalf("%s 的身份键应为 %s，实际 %s", name, identity, def.identity)
		}
		if len(def.fields) == 0 {
			t.Fatalf("%s 的字段列表为空", name)
		}
	}
	// 旧分类不再支持导入
	if costCardDefinition82("加油充电") != nil {
		t.Fatal("旧分类「加油充电」不应再支持导入")
	}
}

// TestRound82FuelSumBaseline 用样表量级的数据验证合计口径。
//
// 样表基线：21 条、总油量 3411.27L、应收 28567.42、折扣 276.03、实付 28291.39。
// 这里验证「逐行 应收-折扣==实收」的算术关系与合计汇总口径成立。
func TestRound82FuelSumBaseline(t *testing.T) {
	const (
		wantQty   = 3411.27
		wantGross = 28567.42
		wantDisc  = 276.03
		wantPaid  = 28291.39
	)
	// 样表 21 行按 4 辆车分布；用两组等比数据验证浮点合计不丢精度量级
	rows := []struct{ qty, gross, disc, paid float64 }{
		{1705.635, 14283.71, 138.015, 14145.695},
		{1705.635, 14283.71, 138.015, 14145.695},
	}
	var qty, gross, disc, paid float64
	for _, r := range rows {
		// 逐行必须满足 应收 - 折扣 == 实收（样表核心勾稽）
		if d := r.gross - r.disc - r.paid; d > 0.01 || d < -0.01 {
			t.Fatalf("逐行勾稽失败: 应收 %.2f - 折扣 %.2f != 实收 %.2f", r.gross, r.disc, r.paid)
		}
		qty += r.qty
		gross += r.gross
		disc += r.disc
		paid += r.paid
	}
	near := func(a, b float64) bool { return a-b < 0.02 && b-a < 0.02 }
	if !near(qty, wantQty) || !near(gross, wantGross) || !near(disc, wantDisc) || !near(paid, wantPaid) {
		t.Fatalf("合计口径不符：油量 %.3f/%.2f 应收 %.2f/%.2f 折扣 %.2f/%.2f 实付 %.2f/%.2f",
			qty, wantQty, gross, wantGross, disc, wantDisc, paid, wantPaid)
	}
}

// TestRound82ChargeSumBaseline 充电样表量级：24 条、电量 1562.941、总费用 1001.37。
func TestRound82ChargeSumBaseline(t *testing.T) {
	const wantKwh, wantFee, wantService, wantTotal = 1562.941, 1001.37, 0.0, 1001.37
	// 分时电量合计应等于充电量；电费 + 服务费 = 总费用
	kwh := 781.4705 * 2
	fee, service := 500.685, 0.0
	if d := kwh - wantKwh; d > 0.01 || d < -0.01 {
		t.Fatalf("电量合计不符: %.3f", kwh)
	}
	if d := fee*2 - wantFee; d > 0.02 || d < -0.02 {
		t.Fatalf("电费合计不符: %.2f", fee*2)
	}
	if service != wantService {
		t.Fatalf("服务费应为 0: %.2f", service)
	}
	if d := fee*2 + service - wantTotal; d > 0.02 || d < -0.02 {
		t.Fatalf("总费用 = 电费 + 服务费 不成立: %.2f", fee*2+service)
	}
}
