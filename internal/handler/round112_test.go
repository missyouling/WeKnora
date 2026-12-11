// 第 112 轮门禁：分时电表四时段（尖/峰/平/谷）创建 / 编辑 / 往返读取口径。
//
// 基准取自真库 2026-10「持睿工业分表1（CR-E001）」：
//
//	尖 1859→1898、峰 5525→5634、平 7411→7565、谷 7393→7538，倍率 200
//	总起度 22188 = 1859+5525+7411+7393
//	总止度 22635 = 1898+5634+7565+7538
//	总用电量 89,400 = (22635−22188) × 200
package handler

import (
	"testing"

	"github.com/Tencent/WeKnora/internal/application/service"
	"github.com/Tencent/WeKnora/internal/types"
)

// round112Item 构造一条与存量完全同形的分时明细。
func round112Item() types.UtilityMeterItem {
	return types.UtilityMeterItem{
		DeepPrev: 1859, DeepCurr: 1898,
		PeakPrev: 5525, PeakCurr: 5634,
		FlatPrev: 7411, FlatCurr: 7565,
		ValleyPrev: 7393, ValleyCurr: 7538,
		UnitPrice: 0,
	}
}

// TestRound112ComputeTimedItemUsage 分时明细落库口径：用量 = 四段之和 × 倍率。
func TestRound112ComputeTimedItemUsage(t *testing.T) {
	it := round112Item()
	computeMeterItem(&it, 200)
	if it.Usage != 89400 {
		t.Fatalf("分时用量必须是 89400，实际 %v", it.Usage)
	}
	// 分时表没有单一标准单价：金额只由补差等附加项构成，此处为 0
	if it.Amount != 0 {
		t.Fatalf("分时单价为 0 时金额应为 0，实际 %v", it.Amount)
	}
}

// TestRound112SubsidyNotInUsage 补差只进金额，不进用电量（显示与落库必须同口径）。
func TestRound112SubsidyNotInUsage(t *testing.T) {
	it := round112Item()
	it.Subsidy = -120.5
	computeMeterItem(&it, 200)
	if it.Usage != 89400 {
		t.Fatalf("补差不得改变用电量，实际 %v", it.Usage)
	}
	if it.Amount != -120.5 {
		t.Fatalf("补差必须计入金额，实际 %v", it.Amount)
	}
}

// TestRound112EditRecomputes 编辑（改止度）后用量随之变化，不是沿用旧值。
func TestRound112EditRecomputes(t *testing.T) {
	it := round112Item()
	it.DeepCurr = 1908 // 尖段多 10 度 → 多 2000 千瓦时
	computeMeterItem(&it, 200)
	if it.Usage != 91400 {
		t.Fatalf("改止度后用量应重算为 91400，实际 %v", it.Usage)
	}
}

// TestRound112NormalizeTimedReadings 四段 → 总起止度补齐，且幂等不覆盖已有值。
func TestRound112NormalizeTimedReadings(t *testing.T) {
	items := []types.UtilityMeterItem{round112Item()}
	if !service.NormalizeTimedMeterReadings(items, nil) {
		t.Fatal("四段有值时应当补齐起止度")
	}
	if items[0].StartReading != 22188 || items[0].EndReading != 22635 {
		t.Fatalf("起止度补齐错误：%v / %v", items[0].StartReading, items[0].EndReading)
	}
	// 第二次不再改动（已有非 0 值不覆盖用户手工填的总表读数）
	if service.NormalizeTimedMeterReadings(items, nil) {
		t.Fatal("已有起止度时不得再次改写")
	}
	if !service.TimedMeterUsageMatches(items[0].StartReading, items[0].EndReading, 200, 89400) {
		t.Fatal("(止度−起度)×倍率 必须等于用电量")
	}
}

// TestRound112TimedReadingReadPath 读取路径（历史记录不回填）也能算出正确的起止度。
func TestRound112TimedReadingReadPath(t *testing.T) {
	start, end, ok := service.TimedMeterReadingOf(round112Item())
	if !ok || start != 22188 || end != 22635 {
		t.Fatalf("读取路径起止度错误：ok=%v start=%v end=%v", ok, start, end)
	}
	// 全 0 的占位行不得伪造读数
	if _, _, ok := service.TimedMeterReadingOf(types.UtilityMeterItem{}); ok {
		t.Fatal("四段全 0 时不得认为有读数")
	}
}

// TestRound112NormalMeterUnaffected 普通表（只有总起止度）口径不变。
func TestRound112NormalMeterUnaffected(t *testing.T) {
	it := types.UtilityMeterItem{StartReading: 100, EndReading: 140, UnitPrice: 0.6}
	computeMeterItem(&it, 2)
	if it.Usage != 80 {
		t.Fatalf("普通表用量应为 (140−100)×2=80，实际 %v", it.Usage)
	}
	if it.Amount != 48 {
		t.Fatalf("普通表金额应为 80×0.6=48，实际 %v", it.Amount)
	}
}
