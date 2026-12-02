// 第 84 轮：市电账单「上期电量」按账期自愈补全。
//
// 背景：17 份市电账单的 prev_kwh 全部落库为 0（早期提取管线把「无则 0」
// 当成了默认值写死），列表因此整列显示 0 —— 用户无法判断本月用电是涨是跌。
//
// 正确口径（已用真实数据验证）：
//   prev(N) = total_kwh(N-1)          —— 同户号按账期排序的上一期本期电量
//   (623932 - 596168) / 596168 = 4.66% —— 与库里的 mom_change 4.66% 精确吻合
//
// 首期没有上一期，退回用 mom_change 反推：prev = total / (1 + mom/100)。
//
// 为什么放在**读取时**而不是写库迁移：
//   ① 新导入的账单同样需要正确的上期电量，写库迁移只管一次；
//   ② 用户手工改某期本期电量后，下一期的上期电量必须跟着变 —— 只有动态算
//      才不会出现「改了 9 月、10 月的上期还是旧值」的错位。
package service

import (
	"sort"
	"strconv"
	"strings"

	"github.com/Tencent/WeKnora/internal/types"
)

// prevKwhGroupKey 同一户号的账单才互为上下期（不同户号/不同公司不能互算）。
func prevKwhGroupKey(r types.UtilityBillRecord) string {
	acct := strings.TrimSpace(r.Item.AccountNo)
	if acct != "" {
		return "acct:" + acct
	}
	// 没有户号时退回收据抬头 + 供电单位，避免把两家公司的账单串成一条时间线
	name := strings.TrimSpace(r.Item.AccountName)
	org := strings.TrimSpace(r.Item.SupplyUnit)
	if name != "" || org != "" {
		return "org:" + name + "|" + org
	}
	// 都没有（极端情况）：按文件归属，至少不会跨文件误算
	return "kb:" + r.KnowledgeID
}

// parsePercent84 解析 mom_change（"-9.29%" / "4.66" / "-0.5"），返回百分比数值。
func parsePercent84(raw string) (float64, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 0, false
	}
	s = strings.TrimSuffix(s, "%")
	s = strings.ReplaceAll(s, ",", "")
	v, err := strconv.ParseFloat(strings.TrimSpace(s), 64)
	if err != nil {
		return 0, false
	}
	return v, true
}

// fillPrevKwhFromPeriods 就地补全 prev_kwh（只补 0/缺失，绝不覆盖已有真实值）。
//
// 入参 records 必须已按账期排序（调用方在 sort.SliceStable 之后调用）。
func fillPrevKwhFromPeriods(records []types.UtilityBillRecord) {
	if len(records) == 0 {
		return
	}
	// 分组下标（保持原顺序）
	groups := make(map[string][]int, 8)
	for i := range records {
		k := prevKwhGroupKey(records[i])
		groups[k] = append(groups[k], i)
	}
	for _, idxs := range groups {
		// 组内按账期升序，保证「上一条 = 上一期」
		sort.SliceStable(idxs, func(a, b int) bool {
			return records[idxs[a]].Item.BillPeriod < records[idxs[b]].Item.BillPeriod
		})
		var prevTotal float64
		prevKnown := false
		for _, i := range idxs {
			cur := &records[i]
			if cur.Item.PrevKwh == 0 {
				switch {
				case prevKnown && prevTotal > 0:
					// ① 有上一期真实本期电量 → 直接取它（最准）
					cur.Item.PrevKwh = prevTotal
				default:
					// ② 首期：用环比反推（mom = (cur-prev)/prev → prev = cur/(1+mom/100)）
					if pct, ok := parsePercent84(cur.Item.MomChange); ok && pct > -100 {
						base := 1 + pct/100
						if base > 0.0001 && cur.Item.TotalKwh > 0 {
							cur.Item.PrevKwh = round2Kwh84(cur.Item.TotalKwh / base)
						}
					}
				}
			}
			// 无论本期 prev 是否原本就有值，都为下一期准备「本轮本量」
			if cur.Item.TotalKwh > 0 {
				prevTotal = cur.Item.TotalKwh
				prevKnown = true
			}
		}
	}
}

// round2Kwh84 保留两位小数（电量单位 kWh，两位足够且与列表展示一致）。
// 不复用上游的 round2：同包已存在同名函数，重名会导致整包编译失败。
func round2Kwh84(v float64) float64 {
	if v >= 0 {
		return float64(int64(v*100+0.5)) / 100
	}
	return float64(int64(v*100-0.5)) / 100
}
