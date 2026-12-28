package service

// 第 117-B12.4 轮（P0）：14 个「其它票据」子分类的概览计数与列表口径对齐。
//
// 事故背景：2026-12-26 旧版本启动迁移把 115 条已分类记录洗成旧分类
// （其它发票 / 办公费 / 快递费 / 通行费发票），前端卡片只统计当前启用子分类
// → 「其它票据」161 → 43、「办公用品」暂无数据。
//
// 本测锁两件事：
//  ① 14 个子分类各造真实记录，概览 ByCategory 计数必须等于对应子分类列表条数，
//     卡片总数（子分类计数之和）必须等于全部子分类票数之和；
//  ② 快速列表 SQL 对每一个子分类都能构造出正确的分类过滤（不漏自定义分类），
//     且聚合 SQL 不含任何写死的分类白名单。

import (
	"fmt"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
	"github.com/stretchr/testify/require"
)

// 前端/后端共用的 14 个「其它票据」子分类（顺序与实库 sort_order 一致）。
var r124MiscSubCats = []string{
	"办公用品", "办公设备", "快递费", "电话费", "房租费", "维保费", "福利费",
	"咨询服务", "广告费", "差旅费", "租赁费", "垃圾清运", "收据类", "其它",
}

var r124EnergyAndToll = []string{"电费发票", "水费发票", "气费发票", "油费发票", "通行费发票"}

func TestRound117B124_Misc14SubCategoriesOverviewAndFastList(t *testing.T) {
	enabled := append(append([]string{}, r124MiscSubCats...), r124EnergyAndToll...)
	items := make([]*types.Knowledge, 0, len(r124MiscSubCats))
	wantInvoices := map[string]int{}
	seq := 0
	for _, cat := range r124MiscSubCats {
		n := 1
		// 让「快递费」多一张，验证总计不等于分类个数（exact sum 而非固定 14）。
		if cat == "快递费" {
			n = 2
		}
		invs := make([]interface{}, 0, n)
		for j := 0; j < n; j++ {
			seq++
			invs = append(invs, map[string]interface{}{
				"invoice_no":   fmt.Sprintf("R124-%04d", seq),
				"invoice_date": "2026-11-05",
				"invoice_type": cat,
				"category":     cat,
				"total_amount": 100 + j,
			})
		}
		wantInvoices[cat] = n
		items = append(items, &types.Knowledge{
			ID: fmt.Sprintf("file-r124-%02d", seq), KnowledgeBaseID: "kb1", ParseStatus: "completed",
			CustomMetadata: mustBusinessJSON(t, map[string]interface{}{
				"kind": "invoice", "extract_status": "success",
				"invoice_category": cat, "fleet_cert_type": cat,
				"invoices": invs,
			}),
		})
	}

	svc := &BusinessExtractService{repo: &taxRateFakeRepo{items: items}}
	st, err := svc.InvoiceOverviewStats(catCtxV1(), "kb1", enabled)
	require.NoError(t, err)
	byCat := map[string]int{}
	for _, c := range st.ByCategory {
		byCat[c.Category] = c.Count
	}

	cardTotal := 0
	for _, cat := range r124MiscSubCats {
		res, err := svc.ListInvoiceRecords(catCtxV1(), "kb1", types.InvoiceListFilter{
			InvoiceType: cat, Page: 1, PageSize: 100, EnabledCategories: enabled,
		})
		require.NoError(t, err)
		require.Len(t, res.Data, wantInvoices[cat], "子分类 %s 列表条数必须等于实库票数", cat)
		require.Equal(t, wantInvoices[cat], byCat[cat],
			"概览分类计数必须与列表一致：%s", cat)

		// 快速列表 SQL：每个子分类都必须命中权威链过滤，且分类名进入参数。
		sqlText, args := invoiceListFastSQL(invoiceListFastQuery{
			KBID: "kb1", TenantID: 1, Category: cat, EnabledCategories: r124MiscSubCats,
		})
		require.Contains(t, sqlText,
			"COALESCE(NULLIF(k.custom_metadata->>'invoice_category',''), NULLIF(k.custom_metadata->>'fleet_cert_type','')) = $",
			"快速列表 SQL 必须按权威链过滤分类：%s", cat)
		foundArg := false
		for _, a := range args {
			if s, ok := a.(string); ok && s == cat {
				foundArg = true
				break
			}
		}
		require.True(t, foundArg, "快速列表 SQL 参数必须包含分类名：%s", cat)
		cardTotal += len(res.Data)
	}
	require.Equal(t, 15, cardTotal, "14 子分类合计票数必须等于各子分类列表条数之和")
	require.Equal(t, cardTotal, st.Total, "概览总数必须等于全部子分类票数之和")

	// 聚合 SQL 不得写死分类白名单（否则用户自建分类会掉出卡片桶）。
	aggSQL := buildInvoiceOverviewAggSQL()
	for _, cat := range r124MiscSubCats {
		require.NotContains(t, aggSQL, cat, "概览聚合 SQL 不得硬编码分类名：%s", cat)
	}
	require.Contains(t, aggSQL, "GROUP BY 1")
	require.Contains(t, aggSQL, "COALESCE(NULLIF(icat, ''), NULLIF(fct, ''), NULLIF(invcat, ''))")
}
