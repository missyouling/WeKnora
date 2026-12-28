package handler

// 第 117-B12.4 轮（P0）：启动迁移封杀回归。
//
// 2026-12-26 16:56–16:57 另一旧版本实例启动，旧版 DaMigrateInvoiceSubTabs97 把
// 115 条已分类记录改写为旧分类（其它发票 86 / 办公费 27 / 快递费 1 / 通行费 1），
// 导致「其它票据」161 → 43、「办公用品」暂无数据。
//
// 本测锁定：模拟后端反复重启（3 轮）运行全部历史迁移，所有分类条数与每条记录
// 的分类归属必须 0 变化，且三个封杀/一次性标记必须落库。

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
	"github.com/stretchr/testify/require"
)

func TestRound117B124_StartupMigrationsNeverRewriteClassifiedRecords(t *testing.T) {
	db := fleetPeriodTestDB(t)
	require.NoError(t, db.AutoMigrate(&types.KnowledgeBase{}, &daMigrationMark{}))
	require.NoError(t, db.Create(&types.KnowledgeBase{
		ID: "kb-r124", TenantID: 1, Name: "日常事务-发票",
	}).Error)

	// 19 个启用分类（14 个其它票据子分类 + 能耗 4 + 通行费）+ 3 个旧分类，
	// 覆盖所有「可能被旧迁移按关键词改判」的形态。
	allCats := []string{
		"办公用品", "办公设备", "快递费", "电话费", "房租费", "维保费", "福利费",
		"咨询服务", "广告费", "差旅费", "租赁费", "垃圾清运", "收据类", "其它",
		"电费发票", "水费发票", "气费发票", "油费发票", "通行费发票",
		"普通发票", "专用发票", "其它票据",
	}
	type rec struct {
		id  string
		cat string
	}
	recs := make([]rec, 0, len(allCats))
	for i, cat := range allCats {
		id := fmt.Sprintf("k-r124-%02d", i)
		raw, _ := json.Marshal(map[string]any{
			"kind":             "invoice",
			"extract_status":   "success",
			"invoice_category": cat,
			"fleet_cert_type":  cat,
			"invoices": []any{map[string]any{
				"invoice_no":   fmt.Sprintf("R124-NO-%02d", i),
				"invoice_date": "2026-11-08",
				"invoice_type": cat,
				"category":     cat,
				"seller_name":  "重庆高速集团有限公司",
				"total_amount": 100,
				"items":        []any{map[string]any{"name": "快递服务费"}},
			}},
		})
		require.NoError(t, db.Create(&types.Knowledge{
			ID: id, TenantID: 1, KnowledgeBaseID: "kb-r124",
			FileName: fmt.Sprintf("r124-%02d.pdf", i), ParseStatus: "completed",
			CustomMetadata: types.JSON(raw),
		}).Error)
		recs = append(recs, rec{id: id, cat: cat})
	}

	// 读取四个分类键，保证四键同步且未被改写。
	readKeys := func(id string) [4]string {
		var k types.Knowledge
		require.NoError(t, db.Where("id = ?", id).First(&k).Error)
		var meta invoiceMetaForMigration
		require.NoError(t, json.Unmarshal(k.CustomMetadata, &meta))
		var itype, icat string
		if len(meta.Invoices) > 0 {
			itype, _ = meta.Invoices[0]["invoice_type"].(string)
			icat, _ = meta.Invoices[0]["category"].(string)
		}
		return [4]string{meta.InvoiceCategory, meta.FleetCertType, itype, icat}
	}
	before := map[string][4]string{}
	for _, r := range recs {
		before[r.id] = readKeys(r.id)
		require.Equal(t, [4]string{r.cat, r.cat, r.cat, r.cat}, before[r.id], "夹具初始四键必须一致")
	}

	h := &FleetHandler{db: db}
	// 模拟后端反复重启 3 轮：每轮按真实启动顺序执行三个历史分类迁移。
	for round := 0; round < 3; round++ {
		if _, err := h.DaMigrateInvoiceSubTabs97(context.Background()); err != nil {
			t.Fatalf("round %d migrate97: %v", round, err)
		}
		if _, err := h.DaFixTollCategory101(context.Background()); err != nil {
			t.Fatalf("round %d tollfix101: %v", round, err)
		}
		if _, err := h.DaFixInvoice117B122(context.Background()); err != nil {
			t.Fatalf("round %d fix117b122: %v", round, err)
		}
		for _, r := range recs {
			if got := readKeys(r.id); got != before[r.id] {
				t.Errorf("round %d: %s 分类被改写 %v → %v", round, r.id, before[r.id], got)
			}
		}
	}

	// 分类条数（按文件级 invoice_category）与重启前完全一致。
	countByCat := func() map[string]int {
		var rows []struct {
			Cat string
			N   int
		}
		require.NoError(t, db.Raw(
			`SELECT COALESCE(json_extract(custom_metadata, '$.invoice_category'), '') AS cat, count(*) AS n
			 FROM knowledges WHERE deleted_at IS NULL AND knowledge_base_id = ? GROUP BY 1`, "kb-r124",
		).Scan(&rows).Error)
		out := map[string]int{}
		for _, r := range rows {
			out[r.Cat] = r.N
		}
		return out
	}
	wantCounts := map[string]int{}
	for _, c := range allCats {
		wantCounts[c] = 1
	}
	require.Equal(t, wantCounts, countByCat(), "反复重启后全部分类条数必须 0 变化")

	// 不可逆封杀标记必须落库。
	for _, key := range []string{
		invoiceSubTabsSealedMark97,
		invoiceTollFixSealedMark101,
		daFixInvoice117B122Mark,
	} {
		var mark daMigrationMark
		require.NoError(t, db.Where(`"key" = ?`, key).First(&mark).Error, "缺少标记 %s", key)
	}
}
