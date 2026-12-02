// 第 84 轮单测：市电账单「上期电量」自愈补全。
package service

import (
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
)

func mkBill84(period string, total, prev float64, mom, acct string) types.UtilityBillRecord {
	return types.UtilityBillRecord{
		Item: types.UtilityBillExtractionItem{
			BillPeriod: period,
			TotalKwh:   total,
			PrevKwh:    prev,
			MomChange:  mom,
			AccountNo:  acct,
		},
	}
}

// TestRound84FillPrevKwhRealData 用真实 17 期数据验证：prev = 上一期 total。
func TestRound84FillPrevKwhRealData(t *testing.T) {
	// 真机库里的 17 期（账期升序），prev 全部为 0
	real := []struct {
		period string
		total  float64
		mom    string
	}{
		{"2025-06", 711127, "-9.29%"},
		{"2025-07", 980637, "37.9%"},
		{"2025-08", 1057957, "7.88%"},
		{"2025-09", 980997, "-7.27%"},
		{"2025-10", 922046, "-6.01%"},
		{"2025-11", 947169, "2.72%"},
		{"2025-12", 931681, "-1.64%"},
		{"2026-01", 727456, "-21.92%"},
		{"2026-02", 367510, "-49.48%"},
		{"2026-03", 929130, "152.82%"},
		{"2026-04", 737241, "-20.65%"},
		{"2026-05", 666074, "-9.65%"},
		{"2026-06", 645874, "-3.03%"},
		{"2026-07", 655058, "1.42%"},
		{"2026-08", 555617, "-15.18%"},
		{"2026-09", 596168, "7.3%"},
		{"2026-10", 623932, "4.66%"},
	}
	recs := make([]types.UtilityBillRecord, 0, len(real))
	for _, r := range real {
		recs = append(recs, mkBill84(r.period, r.total, 0, r.mom, "5001654065328"))
	}
	fillPrevKwhFromPeriods(recs)

	// 断言 1：2026-10 的上期电量 == 2026-09 的本期电量
	want := map[string]float64{
		"2025-07": 711127,
		"2025-12": 947169,
		"2026-01": 931681,
		"2026-02": 727456,
		"2026-09": 555617,
		"2026-10": 596168,
	}
	byPeriod := map[string]types.UtilityBillRecord{}
	for _, r := range recs {
		byPeriod[r.Item.BillPeriod] = r
	}
	for p, exp := range want {
		got := byPeriod[p].Item.PrevKwh
		if got != exp {
			t.Fatalf("%s 上期电量应为 %.0f，实际 %.0f", p, exp, got)
		}
	}

	// 断言 2：除首期外全部非 0
	for i, r := range recs {
		if i == 0 {
			continue
		}
		if r.Item.PrevKwh <= 0 {
			t.Fatalf("%s 上期电量仍为 0", r.Item.BillPeriod)
		}
	}

	// 断言 3：用补全后的 prev 重算环比，必须与库里的 mom_change 吻合（±0.02%）
	for i := 1; i < len(recs); i++ {
		cur, prev := recs[i].Item.TotalKwh, recs[i].Item.PrevKwh
		if prev <= 0 {
			continue
		}
		gotPct := (cur - prev) / prev * 100
		expPct, ok := parsePercent84(recs[i].Item.MomChange)
		if !ok {
			continue
		}
		d := gotPct - expPct
		if d < -0.02 || d > 0.02 {
			t.Fatalf("%s 环比不吻合：用 prev 算出 %.2f%%，库里 %.2f%%",
				recs[i].Item.BillPeriod, gotPct, expPct)
		}
	}

	// 断言 4：首期无上一期 → 用 mom 反推（711127 / (1-9.29%) ≈ 783956）
	first := recs[0].Item.PrevKwh
	if first <= 700000 || first >= 900000 {
		t.Fatalf("首期上期电量应由环比反推，实际 %.2f", first)
	}
}

// TestRound84FillPrevKwhKeepsExisting 已有真实 prev 不得被覆盖。
func TestRound84FillPrevKwhKeepsExisting(t *testing.T) {
	recs := []types.UtilityBillRecord{
		mkBill84("2026-08", 555617, 0, "-15.18%", "A"),
		mkBill84("2026-09", 596168, 555617, "7.3%", "A"),
		mkBill84("2026-10", 623932, 0, "4.66%", "A"),
	}
	fillPrevKwhFromPeriods(recs)
	if recs[1].Item.PrevKwh != 555617 {
		t.Fatalf("已有 prev 被覆盖：%.0f", recs[1].Item.PrevKwh)
	}
	if recs[2].Item.PrevKwh != 596168 {
		t.Fatalf("2026-10 prev 应补为 596168，实际 %.0f", recs[2].Item.PrevKwh)
	}
}

// TestRound84FillPrevKwhIsolatesAccounts 不同户号不得互相成为上下期。
func TestRound84FillPrevKwhIsolatesAccounts(t *testing.T) {
	recs := []types.UtilityBillRecord{
		mkBill84("2026-09", 1000, 0, "", "A"),
		mkBill84("2026-09", 9000, 0, "", "B"),
		mkBill84("2026-10", 1100, 0, "10%", "A"),
		mkBill84("2026-10", 9900, 0, "10%", "B"),
	}
	fillPrevKwhFromPeriods(recs)
	for _, r := range recs {
		if r.Item.BillPeriod != "2026-10" {
			continue
		}
		if r.Item.AccountNo == "A" && r.Item.PrevKwh != 1000 {
			t.Fatalf("户号 A 的 prev 应为 1000，实际 %.0f", r.Item.PrevKwh)
		}
		if r.Item.AccountNo == "B" && r.Item.PrevKwh != 9000 {
			t.Fatalf("户号 B 的 prev 应为 9000，实际 %.0f", r.Item.PrevKwh)
		}
	}
}

// TestRound84ParsePercent 环比解析。
func TestRound84ParsePercent(t *testing.T) {
	cases := map[string]float64{"-9.29%": -9.29, "37.9%": 37.9, "4.66": 4.66, "": 0}
	for in, want := range cases {
		got, ok := parsePercent84(in)
		if in == "" {
			if ok {
				t.Fatalf("空串不应解析成功")
			}
			continue
		}
		if !ok || got != want {
			t.Fatalf("parsePercent84(%q) = %v,%v 期望 %v", in, got, ok, want)
		}
	}
}
