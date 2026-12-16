// 第 117-B10 轮 Go 单测：分期票据张数打通（报告「票据数」列全 0 的修复）。
//
// 覆盖：
//
//	① AnalyticsWidgetData 必须新增 Counts 字段（与 labels 同序承接每期张数）；
//	② 分期聚合 SQL 的 count(*) 必须被 buildPeriodCompare 读入 Counts；
//	③ period 模式的两条构造路径（直查 SQL / 复用缓存）都必须把 Counts 写进
//	   每行 Count 与合计 Count，否则报告与联动表还是 0。
//
// 本文件只做不依赖数据库的契约断言；真库张数由 d117b10 真机验收与 psql 双向锁定。
package service

import (
	"os"
	"strings"
	"testing"
)

func readSrc117B10(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("读取 %s 失败：%v", path, err)
	}
	return string(b)
}

// TestRound117B10_PeriodCountsField 锁定结构体字段与 SQL 列的承接关系。
func TestRound117B10_PeriodCountsField(t *testing.T) {
	engine := readSrc117B10(t, "invoice_analytics_v2_engine.go")

	// ① 结构体必须有 Counts 字段，且 JSON 名为 counts（前端按此取数）。
	if !strings.Contains(engine, "Counts []int") && !strings.Contains(engine, "Counts    []int") {
		t.Fatal("AnalyticsWidgetData 必须有 Counts []int 字段承接每期张数")
	}
	if !strings.Contains(engine, `json:"counts,omitempty"`) {
		t.Fatal("Counts 字段的 JSON 名必须是 counts")
	}

	// ② 分期聚合 SQL 必须继续算 count(*) AS cnt（数据源不能丢）。
	query := readSrc117B10(t, "invoice_analytics_v2_query.go")
	if !strings.Contains(query, "count(*) AS cnt") {
		t.Fatal("分期聚合 SQL 必须保留 count(*) AS cnt")
	}
	if !strings.Contains(query, "data.Counts[i] = row.Cnt") {
		t.Fatal("buildPeriodCompare 必须把每期 cnt 写进 Counts")
	}
}

// TestRound117B10_PeriodTableRowsCarryCount 锁定两条表构造路径都写 Count。
func TestRound117B10_PeriodTableRowsCarryCount(t *testing.T) {
	src := readSrc117B10(t, "invoice_analytics_v2_widgets.go")

	// 两条路径都要读 pc.Counts（直查 SQL 与复用缓存）。
	if n := strings.Count(src, "i < len(pc.Counts)"); n < 2 {
		t.Fatalf("两条 period 表构造路径都必须读 pc.Counts，实际命中 %d 处", n)
	}
	// 每行必须写 Count: cnt。
	if n := strings.Count(src, "Count: cnt,"); n < 2 {
		t.Fatalf("两条路径的每行都必须写 Count: cnt，实际命中 %d 处", n)
	}
	// 合计必须累加张数。
	if n := strings.Count(src, "sumCnt += cnt"); n < 2 {
		t.Fatalf("两条路径的合计都必须累加张数，实际命中 %d 处", n)
	}
	if n := strings.Count(src, "Count: sumCnt,"); n < 2 {
		t.Fatalf("两条路径的合计行都必须带 Count: sumCnt，实际命中 %d 处", n)
	}
}
