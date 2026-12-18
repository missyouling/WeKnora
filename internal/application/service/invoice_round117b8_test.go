// 第 117-B8 轮 Go 单测：水电气费归属月校准 + 去年同期对比修复。
//
// 覆盖：
//
//	① 水/电/气费「次月开票归属上月」的跨年边界（2026-01-05 → 2025-12-05、
//	   2026-11-05 → 2026-10-05），非水电气分类保持原始日期；
//	② 统一口径函数已接入 analyticsBaseCTE / scopes / available_years /
//	   profile / ask，drill-records 仍返回原始开票日期（d_raw）；
//	③ 去年同期 SQL 的 period_key 必须映射回本期年份（旧实现 2025-01 与
//	   2026-01 永不匹配 → prev_amt 恒为 0、表格同期全 0、主图无灰柱）。
//
// 本文件只做不依赖数据库的断言（纯函数 / SQL 文本契约）；真库数值由
// d117b8 真机验收与 psql 取证双向锁定。
package service

import (
	"fmt"
	"strings"
	"testing"
)

// ---------------------------------------------------------------------------
// ① 归属月回退 1 个月（含跨年）
// ---------------------------------------------------------------------------

func TestRound117B8_UtilityAccrualMonthShift(t *testing.T) {
	cases := []struct {
		cat  string
		in   string
		want string
	}{
		// 指令点名的两个跨年/跨月边界。
		{"电费发票", "2026-01-05", "2025-12-05"},
		{"电费发票", "2026-11-05", "2026-10-05"},
		// 水费 / 气费同规则。
		{"水费发票", "2026-01-31", "2025-12-31"},
		{"气费发票", "2026-03-31", "2026-02-28"},
		// 第 117-B12.1 轮：全分类统一回退一月（油费/通行费/办公费等同样回退）。
		{"油费发票", "2026-01-05", "2025-12-05"},
		{"通行费发票", "2026-01-05", "2025-12-05"},
		{"办公费", "2026-01-05", "2025-12-05"},
		// 非法/缺失日期原样返回，绝不能 panic 或改写成无意义日期。
		{"电费发票", "", ""},
		{"电费发票", "2026-1-5", "2026-1-5"},
	}
	for _, c := range cases {
		if got := analyticsShiftMonthBack(c.cat, c.in); got != c.want {
			t.Errorf("analyticsShiftMonthBack(%q,%q) = %q，期望 %q", c.cat, c.in, got, c.want)
		}
	}

	// SQL 表达式契约（第 117-B12.1 轮：全分类统一回退 1 个月，不再带分类条件）。
	eff := analyticsEffectiveDateSQL("d_raw", "cat", "ap")
	for _, want := range []string{
		"INTERVAL '1 month'", "to_date", "YYYY-MM-DD",
	} {
		if !strings.Contains(eff, want) {
			t.Fatalf("归属日期 SQL 缺少 %q：%s", want, eff)
		}
	}
	if strings.Contains(eff, "电费发票") {
		t.Fatalf("归属日期 SQL 不应再按分类分支（全分类统一回退）：%s", eff)
	}

	// 基础 CTE 必须同时保留原始日期 d_raw 与分析归属日期 d。
	cte := analyticsBaseCTE()
	for _, want := range []string{"AS d_raw", "AS d", "INTERVAL '1 month'"} {
		if !strings.Contains(cte, want) {
			t.Fatalf("analyticsBaseCTE 缺少 %q", want)
		}
	}

	// 同一口径函数必须被 scopes / available_years / profile / ask 复用。
	for _, f := range []string{
		"invoice_analytics_v2_scopes.go",
		"invoice_analytics_v2_profile.go",
		"invoice_analytics_v2_ask.go",
	} {
		src := mustReadFile(t, f)
		if !strings.Contains(src, "analyticsEffectiveDateSQL") {
			t.Fatalf("%s 未复用 analyticsEffectiveDateSQL（口径不一致）", f)
		}
	}

	// drill-records 仍返回原始开票日期（用户核对票面），但按 d 命中归属期。
	drill := mustReadFile(t, "invoice_analytics_v2_drill_report.go")
	if !strings.Contains(drill, "d_raw AS invoice_date") {
		t.Fatal("drill-records 必须返回原始开票日期 d_raw AS invoice_date")
	}
	if !strings.Contains(drill, "WHERE COALESCE(d,'') >= $3 AND COALESCE(d,'') <= $4") {
		t.Fatal("drill-records 必须按分析归属日期 d 过滤期间")
	}
}

// ---------------------------------------------------------------------------
// ② 去年同期对比：prev period_key 必须映射回本期年份
// ---------------------------------------------------------------------------

func TestRound117B8_PrevYearCompareNonZero(t *testing.T) {
	// 后缀表达式不能带年份，否则 prev 的 2025-01 永远 JOIN 不上 cur 的 2026-01。
	for _, gran := range []string{"month", "quarter", "half_year"} {
		cur := periodExprFor(gran)
		prev := periodSuffixExprFor(gran)
		if !strings.Contains(cur, "substring(d,1,4)") {
			t.Fatalf("cur 分期表达式必须带年份：%s", cur)
		}
		if strings.Contains(prev, "substring(d,1,4)") {
			t.Fatalf("prev 后缀表达式不得再取年份（否则同期恒 0）：%s", prev)
		}
		if !strings.Contains(prev, "substring(d,6,2)") {
			t.Fatalf("prev 后缀表达式必须仍按月份计算：%s", prev)
		}
	}
	if got := periodExprFor("month"); got != `(substring(d,1,4) || ('-' || substring(d,6,2)))` {
		t.Fatalf("month 分期表达式格式变化：%s", got)
	}
	if got := periodSuffixExprFor("year"); got != `''` {
		t.Fatalf("year 粒度后缀必须为空串：%s", got)
	}

	// 构造实际 SQL：prev CTE 必须用 substring($3,1,4) 映射到当前查询年。
	sqlText := fmt.Sprintf(analyticsPeriodAggSQL,
		analyticsBaseCTE(), "", periodExprFor("month"), periodSuffixExprFor("month"), "")
	if !strings.Contains(sqlText, "(substring($3,1,4) || ('-' || substring(d,6,2))) AS period_key") {
		t.Fatal("prev CTE 必须把去年同期映射到本期年份的 period_key（修复同期全 0）")
	}
	if !strings.Contains(sqlText, "COALESCE(p.amt, 0) AS prev_amt") {
		t.Fatal("必须输出 prev_amt（去年同期柱数据源）")
	}

	// 构建逻辑必须把 PrevAmt 写进 Previous[] 并据此算同比。
	src := mustReadFile(t, "invoice_analytics_v2_query.go")
	for _, want := range []string{
		"data.Previous[i] = analyticsRound(prevAmt)",
		"if prevAmt > 0 {",
		"data.YoYPcts[i] = growthPercent(cur, prevAmt)",
	} {
		if !strings.Contains(src, want) {
			t.Fatalf("buildPeriodCompare 缺少去年同期装配：%s", want)
		}
	}
}
