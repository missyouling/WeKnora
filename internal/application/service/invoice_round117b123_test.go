package service

import (
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
	"github.com/stretchr/testify/require"
)

// 第 117-B12.3 轮 service 侧单测：
//   ① 列表快速 SQL 关键词下推覆盖知识库标签（搜索「礼品」可命中）；
//   ② 兜底路径 invoiceRecordMatchKeyword 同样命中 Tags；
//   ③ 分析归属 SQL 按分类配置兜底，且零硬编码分类名。

func TestRound117B123_FastSQLKeywordMatchesTags(t *testing.T) {
	q := invoiceListFastQuery{
		KBID:     "kb1",
		TenantID: 1,
		Category: "电费发票",
		Keyword:  "礼品",
		EnabledCategories: []string{"电费发票", "办公用品"},
	}
	sqlText, args := invoiceListFastSQL(q)
	require.Contains(t, sqlText, "knowledge_tag_relations ktr", "必须匹配知识库标签关联表")
	require.Contains(t, sqlText, "knowledge_tags kt", "必须匹配标签表")
	require.Contains(t, sqlText, "jsonb_array_elements_text", "必须兼容 custom_metadata 内嵌标签数组")
	require.NotContains(t, sqlText, "custom_metadata ? 'tags'", "禁用 jsonb ? 运算符")
	// 关键词参数必须是小写化的 %礼品%（索引由参数表决定，不写死下标）
	require.Contains(t, args, "%礼品%")

	// 占位符不得越界（$n 下标必须在 args 范围内）
	re := regexp.MustCompile(`\$(\d+)`)
	for _, m := range re.FindAllStringSubmatch(sqlText, -1) {
		n, err := strconv.Atoi(m[1])
		require.NoError(t, err)
		require.LessOrEqual(t, n, len(args), "占位符 $%d 超出参数数量 %d", n, len(args))
	}
}

func TestRound117B123_FallbackKeywordMatchesTags(t *testing.T) {
	rec := types.InvoiceRecord{KnowledgeID: "k1", FileName: "a.pdf", Tags: []string{"礼品", "办公"}}
	require.True(t, invoiceRecordMatchKeyword(rec, "礼品"), "兜底关键词匹配必须覆盖 Tags")
	require.False(t, invoiceRecordMatchKeyword(rec, "差旅"))
}

func TestRound117B123_AnalyticsEffectiveDateNoHardcodedCategory(t *testing.T) {
	expr := analyticsEffectiveDateSQL("k.custom_metadata->>'invoice_date'",
		analyticsCategoryExprSQL, "k.custom_metadata->>'accounting_period'")
	require.Contains(t, expr, "accounting_period_prev_month", "兜底必须读分类配置")
	require.Contains(t, expr, "fleet_categories", "配置来源必须是 fleet_categories")
	for _, name := range []string{"电费发票", "水费发票", "气费发票", "通行费发票", "快递费"} {
		require.NotContains(t, expr, name, "分析 SQL 不得硬编码分类名：%s", name)
	}
	// 所属期合法时优先直接使用，不得二次回退
	require.True(t, strings.Contains(expr, "THEN COALESCE(k.custom_metadata->>'accounting_period','') || '-01'"))
}
