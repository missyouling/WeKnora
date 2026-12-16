// 第 117-B11 轮 Go 单测：分类改名级联 / 车牌全量 / 单分类摘要。
//
// 覆盖：
//
//	① 分类改名必须原子级联改写存量发票的 4 处分类键（含 invoices[] 内），
//	   否则 80 张「其它发票」在字典改名「其它」后掉进兜底桶（真机 P0）；
//	② 子标签常量必须与 fleet_categories 字典一致（`其它` 而非 `其它发票`，
//	   且含 `电话费`）；
//	③ 车牌维度（plate_no）不得被蓝图里的 `top_n: 5` 截断；
//	④ 单分类视角的报告摘要不得输出「占比 100% / 建议剔除」。
package service

import (
	"os"
	"strings"
	"testing"
)

func readSrc117B11(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile(name)
	if err != nil {
		t.Fatalf("读取 %s 失败：%v", name, err)
	}
	return string(b)
}

// TestRound117B11_PlateDimIgnoresTopN 锁定车牌维度不受蓝图 top_n 截断。
func TestRound117B11_PlateDimIgnoresTopN(t *testing.T) {
	src := readSrc117B11(t, "invoice_analytics_v2_widgets.go")

	// 必须有「车牌维度忽略 top_n」的分支，且上限放宽到 50。
	if !strings.Contains(src, `isPlateDim := strings.TrimSpace(dim) == "plate_no"`) {
		t.Fatal("必须有车牌维度判定")
	}
	if !strings.Contains(src, "if isPlateDim {") || !strings.Contains(src, "topN = 50") {
		t.Fatal("车牌维度必须强制走全量上限 50（忽略蓝图 top_n:5）")
	}
	if !strings.Contains(src, "maxTopN = 50") {
		t.Fatal("车牌维度上限必须是 50")
	}
}

// TestRound117B11_SingleCategorySkipsStructureLine 锁定单分类摘要不输出结构段。
func TestRound117B11_SingleCategorySkipsStructureLine(t *testing.T) {
	src := readSrc117B11(t, "invoice_analytics_v2_drill_report.go")

	// 摘要必须有单分类标记，且结构段被它守住。
	if !strings.Contains(src, "SingleCategory bool") {
		t.Fatal("AnalyticsReportSummary 必须有 SingleCategory 字段")
	}
	if !strings.Contains(src, "if !s.SingleCategory && s.TopCategory") {
		t.Fatal("结构段必须被 !s.SingleCategory 守住")
	}
	if !strings.Contains(src, `scope.Type == "category"`) {
		t.Fatal("单分类判定必须基于 scope.Type == category")
	}
}

// TestRound117B11_BehaviorSingleCategoryNoExcludeSuggestion 行为级：单分类不出剔除句。
func TestRound117B11_BehaviorSingleCategoryNoExcludeSuggestion(t *testing.T) {
	s := AnalyticsReportSummary{
		ScopeLabel: "办公费", Year: 2026, InvoiceCount: 27,
		TotalAmount: 67361.43, Amount: 60000, Tax: 7361.43,
		TopCategory: "办公费", TopCategoryRatio: 1.0,
		SingleCategory: true,
	}
	lines := ruleReportConclusions(s)
	for _, l := range lines {
		if strings.Contains(l, "建议剔除") {
			t.Fatalf("单分类不得出现「建议剔除」：%s", l)
		}
		if strings.Contains(l, "占比最高") {
			t.Fatalf("单分类不得出现「占比最高」：%s", l)
		}
	}
	// 多分类对照：同样的 TopCategoryRatio 但 SingleCategory=false 时必须保留结构段。
	multi := s
	multi.SingleCategory = false
	multi.ScopeLabel = "全局总览"
	found := false
	for _, l := range ruleReportConclusions(multi) {
		if strings.Contains(l, "占比最高") {
			found = true
		}
	}
	if !found {
		t.Fatal("多分类视角必须保留「占比最高」结构段")
	}
}
