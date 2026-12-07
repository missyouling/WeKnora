// 第 99 轮门禁：市电账单「2026-11」线损 / 输配电量电费提取缺失修复。
//
// 真实事故：`2026.11月电费账单.pdf` 的 fee_items 只落库 19 行，缺
//   (2)上网环节线损费用   —— 票面 9976.78
//   (3)输配电量电费 四段  —— 票面 6407.84 / 28695.55 / 28132.04 / 13724.29
// 导致详情页「账单概况」这两项全 0，本期电费落库 314854.99（票面 404511.28）。
//
// 根因：费用明细的确定性还原（ParseUtilityFeeRows + ApplyParsedUtilityFeeRows）
// 只挂在「上传时提取」链路，存量回填 BackfillUtilityBillDetails 从未调用它。
//
// 本测试用**该账单的 14 个 chunk 原文片段**固化解析结果，锁死：
//   ① 线损与输配四段必须被还原出真实数值；
//   ② 43 行合计 + 容量电费 + 力调电费 == 票面本期电费 404511.28；
//   ③ 存量回填（ApplyParsedUtilityFeeRows）在「grand_total 是脏值」时仍必须采纳。
package service

import (
	"math"
	"strings"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
)

// bill202611Text 2026-11 电费账单与费用明细相关的原文片段（取自真实 chunk）。
const bill202611Text = `账单概况单位：千瓦时、千伏安（千瓦）、元用能分析
(1)市场化购电费 262717.55 其中： 零售交易电费 251039.97
(2)上网环节线损费用 9976.78
(3)输配电费 120959.72 其中： 输配电量电费 76959.72 输配容量电费 2000 44000
(4)系统运行费 17664.88 其中： 抽水蓄能容量电费 5110.42 上网环节线损代理采购损益
||(1)市场化购电费|零售交易电费||||尖峰 峰 平 谷||26435 118381 185690 238393||0.436 0.436 0.436 0.436|11525.66 51614.12 80960.84 103939.35|
||(1)市场化购电费|中长期偏差回收返还（用户） 中长期超额申报费用返还（用户） 零售交易发电侧收益返还电费 零售损益分摊电费||||平 平 平 平||0 0 0 0||0 0 0 0|-6545.79 -104.35 -5245.34 -9240.62|
||(2)上网环节线损费|零售损益分摊电费 上网环节线损费用||||平 平||0 568899||0 0.017537|-9240.62 9976.78|
||(3)输配电量电费|零售输配电费||||峰 平||118381 185690||0.2424 0.1515|28695.55 28132.04|
||(3)输配电量电费|零售输配电费||||尖峰 谷||26435 238393||0.2424 0.05757|6407.84 13724.29|
||(4)系统运行费用|燃气机组容量电费 电价交叉补贴新增损益 其他系统运行费用|新能源机制差价分摊电费 上网环节线损代理采购损益|||平 平 平 平 平||568899 568899 568899 568899 568899||0.020809 -0.005369 -0.035705 0.00244 0.01119|11838.22 -3054.42 -20312.54 1388.11 6365.98|
||(4)系统运行费用|抽水蓄能容量电费 辅助服务费用 煤电容量电费||||平 平 平||568899 568899 568899||0.008983 0 0.028703|5110.42 0 16329.11|
||(6)政府性基金及附加|农网还贷 国家重大水利工程建设基金 库区移民基金 可再生能源附加 小型水库移民后期扶持资金（地方）||||平 平 平 平 平||568899 568899 568899 568899 568899||0.02 0.001969 0.006225 0.019 0.0005|11377.98 1120.16 3541.4 10809.08 284.45|
||(5)目录电费|基础电费||||平||8659||0.500306|4332.15|
||(6)政府性基金及附加|小型水库移民后期扶持资金（地方） 农网还贷 可再生能源附加 国家重大水利工程建设基金 库区移民基金||||平 平 平 平 平||8659 8659 8659 8659 8659||0.0005 0.02 0.001 0.001969 0.006225|4.33 173.18 8.66 17.05 53.9|
输配容（需）量电费 功率因数调整电费 需量值 0 需量电价 0 输配需量电费 0 功率因数实际值 0.97 功率因数标准 0.9 调整系数-0.0075 月每千伏安用电量 0 折扣需量电费 0 参与调整有功电量 577558 参与调整无功电量 141743 容量 2000 容量电价 22 输配容量电费 44000 参与调整电费金额 362172.52 功率因数调整电费 -2716.31`

// TestRound99Bill202611FeeRowsParsed 票面原文必须能还原线损与输配四段。
func TestRound99Bill202611FeeRowsParsed(t *testing.T) {
	rows := ParseUtilityFeeRows(bill202611Text)
	if len(rows) == 0 {
		t.Fatal("2026-11 账单原文必须能还原出费用明细行")
	}

	var lineLoss, transSum float64
	transSegs := map[string]float64{}
	for _, r := range rows {
		switch {
		case strings.Contains(r.Category, "上网环节线损"):
			lineLoss += r.Fee
		case strings.Contains(r.Category, "输配电量电费"):
			transSum += r.Fee
			transSegs[r.Period] = r.Fee
		}
	}
	// ① 线损：票面 9976.78（同组还有一行 -9240.62 的零售损益分摊，
	//    它属于 (1) 类，由费用组成字典归位，不得混进线损）
	if math.Abs(lineLoss-9976.78) > 0.02 {
		t.Fatalf("上网环节线损费必须还原为 9976.78，实际 %.2f", lineLoss)
	}
	// ② 输配四段：票面 6407.84 / 28695.55 / 28132.04 / 13724.29
	wantSegs := map[string]float64{"尖峰": 6407.84, "峰": 28695.55, "平": 28132.04, "谷": 13724.29}
	for period, want := range wantSegs {
		if math.Abs(transSegs[period]-want) > 0.02 {
			t.Fatalf("输配电量电费 %s 段必须为 %.2f，实际 %.2f", period, want, transSegs[period])
		}
	}
	if math.Abs(transSum-76959.72) > 0.05 {
		t.Fatalf("输配电量电费四段合计必须为 76959.72，实际 %.2f", transSum)
	}
}

// TestRound99Bill202611TotalMatchesPrint 分项合计必须等于票面「本期电费 404511.28」。
func TestRound99Bill202611TotalMatchesPrint(t *testing.T) {
	rows := ParseUtilityFeeRows(bill202611Text)
	var sum float64
	for _, r := range rows {
		sum += r.Fee
	}
	// 票面：本期电费 404511.28 = 明细 363227.59 + 容量 44000 + 力调 -2716.31
	total := math.Round((sum+44000-2716.31)*100) / 100
	if math.Abs(total-404511.28) > 0.05 {
		t.Fatalf("明细合计 + 容量 + 力调必须等于票面 404511.28，实际 %.2f（明细 %.2f）", total, sum)
	}
}

// TestRound99ApplyAdoptsWhenGrandTotalIsDirty 存量回填场景：
// grand_total 落库是脏值（314854.99）时，重建仍必须被采纳。
//
// 旧实现用 item.GrandTotal 算对账 target，脏值导致 diff 89656 远超容差；
// 它还有一条旁路「模型行数不足解析行数一半时强行采纳」，只要既有行数够多
// （真机 19 行 vs 43 行 = 44%，刚好越过 50% 门槛的边界）就会直接放弃 ——
// 这正是 2026-11 账单修不好的直接原因。本用例刻意把既有行数堆到 20 条，
// 让旁路失效，从而真正锁住「对账口径必须自洽」这个修复点。
func TestRound99ApplyAdoptsWhenGrandTotalIsDirty(t *testing.T) {
	item := &types.UtilityBillExtractionItem{
		GrandTotal:     314854.99, // 脏值（票面真值 404511.28）
		CapacityFee:    44000,
		PfAdjustAmount: -2716.31,
	}
	// 20 条既有明细（> 解析行数的一半），使旧实现的旁路失效
	for i := 0; i < 20; i++ {
		item.FeeItems = append(item.FeeItems, types.UtilityBillFeeItem{
			Category: "(1)市场化购电费", Name: "零售交易电费", Period: "平",
			Qty: 1000, Rate: 0.436, Fee: 436, BillFee: 436,
		})
	}
	rows := ParseUtilityFeeRows(bill202611Text)
	if !ApplyParsedUtilityFeeRows(item, rows) {
		t.Fatal("grand_total 为脏值时，票面能完整还原的行必须被采纳（否则存量账单永远修不好）")
	}
	if len(item.FeeItems) < 30 {
		t.Fatalf("采纳后 fee_items 应为 30 行以上，实际 %d", len(item.FeeItems))
	}
	var lineLoss float64
	for _, f := range item.FeeItems {
		if strings.Contains(f.Category, "上网环节线损") {
			lineLoss += f.Fee
		}
	}
	if math.Abs(lineLoss-9976.78) > 0.02 {
		t.Fatalf("采纳后线损必须为 9976.78，实际 %.2f", lineLoss)
	}
	// 归一总额：分项之和必须回到票面 404511.28
	ReconcileUtilityBillTotals(item)
	if math.Abs(item.GrandTotal-404511.28) > 0.05 {
		t.Fatalf("总额必须归一到 404511.28，实际 %.2f", item.GrandTotal)
	}
}

// TestRound99ApplyRejectsGarbage 反例：票面行数不足（<8）或与任何口径都对不上时不得覆盖。
func TestRound99ApplyRejectsGarbage(t *testing.T) {
	item := &types.UtilityBillExtractionItem{
		GrandTotal: 1000,
		FeeItems: []types.UtilityBillFeeItem{
			{Category: "(1)市场化购电费", Name: "零售交易电费", Fee: 1000, BillFee: 1000},
		},
	}
	rows := []ParsedFeeRow{
		{Category: "(1)市场化购电费", Name: "零售交易电费", Fee: 10},
		{Category: "(1)市场化购电费", Name: "零售交易电费", Fee: 10},
	}
	if ApplyParsedUtilityFeeRows(item, rows) {
		t.Fatal("行数不足 8 条时不得覆盖既有明细")
	}
	if len(item.FeeItems) != 1 {
		t.Fatalf("拒绝采纳时不得改动 fee_items，实际 %d", len(item.FeeItems))
	}
}
