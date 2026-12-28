package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// 第 117-B12.3 轮 handler 侧单测：
//   ① 每分类「所属期取上月」初始种子（电/水/气/油/通行费/快递费 = 开，其余关）+
//      存量所属期对齐：跨年正确、锁定保留、开票日期非法保留原值、0 分类变动、幂等；
//   ② 切换开关保存：持久化 + 同步重算该分类未锁定记录 + 已锁定保留 + 0 分类变动；
//   ③ 规则实时读库（零硬编码分类名）；
//   ④ data_type=month 持久化（白名单不降级 + 所属期强制 month）；
//   ⑤ 重复命中定位信息（分类/文件名/开票日期/所属期）。

func r123InvoiceMeta(cat string, invoices []map[string]any) types.JSON {
	b, _ := json.Marshal(map[string]any{
		"kind":             "invoice",
		"invoice_category": cat,
		"invoices":         invoices,
	})
	return types.JSON(b)
}

func r123ReadMeta(t *testing.T, db *gorm.DB, id string) map[string]any {
	t.Helper()
	var k types.Knowledge
	require.NoError(t, db.Where("id = ?", id).First(&k).Error)
	out := map[string]any{}
	require.NoError(t, json.Unmarshal([]byte(k.CustomMetadata), &out))
	return out
}

func r123FirstInvoice(t *testing.T, m map[string]any) map[string]any {
	t.Helper()
	arr, ok := m["invoices"].([]any)
	require.True(t, ok && len(arr) > 0, "必须存在 invoices")
	inv, ok := arr[0].(map[string]any)
	require.True(t, ok)
	return inv
}

func TestRound117B123_SeedInitialFlagsAndResync(t *testing.T) {
	db := fleetPeriodTestDB(t)
	require.NoError(t, db.AutoMigrate(&daMigrationMark{}))

	// 三个分类：电费/快递费 = 初始开启取上月；办公用品 = 初始关闭取当月。
	// 电费 subs 的所属期故意写成 text（旧库形态），种子里应被纠正为 month。
	require.NoError(t, db.Create(&types.FleetCategory{
		ID: "cat-elec", Name: "电费发票", Scope: "invoice", SortOrder: 1,
		Subs: []types.FleetCategorySub{
			{Name: "invoiceDate", Label: "开票日期", Enabled: true, DataType: "date"},
			{Name: "accounting_period", Label: "所属期", Enabled: true, DataType: "text"},
		},
	}).Error)
	require.NoError(t, db.Create(&types.FleetCategory{
		ID: "cat-express", Name: "快递费", Scope: "invoice", SortOrder: 2,
		Subs: []types.FleetCategorySub{{Name: "accounting_period", Label: "所属期", Enabled: true, DataType: "month"}},
	}).Error)
	require.NoError(t, db.Create(&types.FleetCategory{
		ID: "cat-office", Name: "办公用品", Scope: "invoice", SortOrder: 3,
	}).Error)

	require.NoError(t, db.Create(&types.Knowledge{
		ID: "k1", TenantID: 1, KnowledgeBaseID: "kb", FileName: "a.pdf",
		CustomMetadata: r123InvoiceMeta("电费发票", []map[string]any{
			{"invoice_no": "A1", "invoice_date": "2026-01-08", "accounting_period": "", "accounting_period_locked": false},
		}),
	}).Error)
	require.NoError(t, db.Create(&types.Knowledge{
		ID: "k2", TenantID: 1, KnowledgeBaseID: "kb", FileName: "b.pdf",
		CustomMetadata: r123InvoiceMeta("快递费", []map[string]any{
			{"invoice_no": "B1", "invoice_date": "2026-01-08", "accounting_period": ""},
		}),
	}).Error)
	require.NoError(t, db.Create(&types.Knowledge{
		ID: "k3", TenantID: 1, KnowledgeBaseID: "kb", FileName: "c.pdf",
		CustomMetadata: r123InvoiceMeta("办公用品", []map[string]any{
			{"invoice_no": "C1", "invoice_date": "2026-01-08", "accounting_period": "1999-01"},
		}),
	}).Error)
	require.NoError(t, db.Create(&types.Knowledge{
		ID: "k4", TenantID: 1, KnowledgeBaseID: "kb", FileName: "d.pdf",
		CustomMetadata: r123InvoiceMeta("电费发票", []map[string]any{
			{"invoice_no": "D1", "invoice_date": "2026-01-08", "accounting_period": "2020-05", "accounting_period_locked": true},
		}),
	}).Error)
	require.NoError(t, db.Create(&types.Knowledge{
		ID: "k5", TenantID: 1, KnowledgeBaseID: "kb", FileName: "e.pdf",
		CustomMetadata: r123InvoiceMeta("电费发票", []map[string]any{
			{"invoice_no": "E1", "invoice_date": "", "accounting_period": "2024-01"},
		}),
	}).Error)

	h := &FleetHandler{db: db}
	st, err := h.DaSeedInvoiceAPPrevMonth117B123(context.Background())
	require.NoError(t, err)
	require.False(t, st.AlreadyRun)
	require.Equal(t, 3, st.Categories)
	require.Equal(t, 2, st.PrevOn, "电费发票 + 快递费 初始开启")

	// 初始开关
	for id, want := range map[string]bool{"cat-elec": true, "cat-express": true, "cat-office": false} {
		var c types.FleetCategory
		require.NoError(t, db.Where("id = ?", id).First(&c).Error)
		require.Equal(t, want, c.AccountingPeriodPrevMonth, "%s 初始开关", id)
	}
	// 所属期对齐（跨年：2026-01-08 → 2025-12；关闭分类 → 当月）
	m1 := r123ReadMeta(t, db, "k1")
	require.Equal(t, "2025-12", r123FirstInvoice(t, m1)["accounting_period"])
	require.Equal(t, "电费发票", m1["invoice_category"], "分类归属绝不得改变")
	require.Equal(t, "2025-12", r123FirstInvoice(t, r123ReadMeta(t, db, "k2"))["accounting_period"])
	m3 := r123ReadMeta(t, db, "k3")
	require.Equal(t, "2026-01", r123FirstInvoice(t, m3)["accounting_period"])
	require.Equal(t, "办公用品", m3["invoice_category"])
	// 已锁定原样保留
	require.Equal(t, "2020-05", r123FirstInvoice(t, r123ReadMeta(t, db, "k4"))["accounting_period"])
	// 非法/空开票日期 → 所属期保持原值（绝不清空已有数据）
	require.Equal(t, "2024-01", r123FirstInvoice(t, r123ReadMeta(t, db, "k5"))["accounting_period"])

	// 所属期字段类型被纠正为 month
	var elec types.FleetCategory
	require.NoError(t, db.Where("id = ?", "cat-elec").First(&elec).Error)
	foundMonth := false
	for _, s := range elec.Subs {
		if s.Name == "accounting_period" {
			foundMonth = true
			require.Equal(t, "month", s.DataType)
			require.True(t, s.Builtin)
		}
	}
	require.True(t, foundMonth)

	// 幂等：二次执行不重复改数据
	st2, err := h.DaSeedInvoiceAPPrevMonth117B123(context.Background())
	require.NoError(t, err)
	require.True(t, st2.AlreadyRun)
}

func TestRound117B123_ToggleSwitchRecalcAndZeroCategoryChange(t *testing.T) {
	db := fleetRenameTestDB(t)
	require.NoError(t, db.Create(&types.FleetCategory{
		ID: "cat-office", Name: "办公用品", Scope: "invoice", SortOrder: 1,
	}).Error)
	require.NoError(t, db.Create(&types.Knowledge{
		ID: "k1", TenantID: 1, KnowledgeBaseID: "kb", FileName: "a.pdf",
		CustomMetadata: r123InvoiceMeta("办公用品", []map[string]any{
			{"invoice_no": "A1", "invoice_date": "2026-01-08", "accounting_period": "2026-01"},
		}),
	}).Error)
	require.NoError(t, db.Create(&types.Knowledge{
		ID: "k2", TenantID: 1, KnowledgeBaseID: "kb", FileName: "b.pdf",
		CustomMetadata: r123InvoiceMeta("办公用品", []map[string]any{
			{"invoice_no": "A2", "invoice_date": "2026-01-08", "accounting_period": "2020-05", "accounting_period_locked": true},
		}),
	}).Error)

	r := fleetRenameRouter(t, db)
	// 开启「所属期取上月」→ 未锁定票重算为 2025-12，已锁定保留
	rec := putFleetCategoryRename(t, r, "cat-office", `{"accounting_period_prev_month":true}`)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	var cat types.FleetCategory
	require.NoError(t, db.Where("id = ?", "cat-office").First(&cat).Error)
	require.True(t, cat.AccountingPeriodPrevMonth)

	m1 := r123ReadMeta(t, db, "k1")
	require.Equal(t, "2025-12", r123FirstInvoice(t, m1)["accounting_period"])
	require.Equal(t, "办公用品", m1["invoice_category"], "切换开关不得改变分类归属")
	inv2 := r123FirstInvoice(t, r123ReadMeta(t, db, "k2"))
	require.Equal(t, "2020-05", inv2["accounting_period"], "已锁定原样保留")

	// 再切回关闭 → 回到开票当月
	rec = putFleetCategoryRename(t, r, "cat-office", `{"accounting_period_prev_month":false}`)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	m1 = r123ReadMeta(t, db, "k1")
	require.Equal(t, "2026-01", r123FirstInvoice(t, m1)["accounting_period"])
	require.Equal(t, "办公用品", m1["invoice_category"])
}

func TestRound117B123_RuleReadsDBDynamicNoHardcode(t *testing.T) {
	db := fleetPeriodTestDB(t)
	// 任意新分类名：规则必须来自库，而不是写死的电费/水费/气费
	require.NoError(t, db.Create(&types.FleetCategory{
		ID: "cat-custom", Name: "自定义分类X", Scope: "invoice",
		AccountingPeriodPrevMonth: true,
	}).Error)
	require.NoError(t, db.Create(&types.FleetCategory{
		ID: "cat-off", Name: "自定义分类Y", Scope: "invoice",
		AccountingPeriodPrevMonth: false,
	}).Error)
	m := loadInvoiceAPPrevMonthMap(context.Background(), db)
	require.True(t, m["自定义分类X"])
	require.False(t, m["自定义分类Y"])
	rule := invoiceAPRuleFromMap(m)
	require.True(t, rule.IsPrevMonth("自定义分类X"))
	require.False(t, rule.IsPrevMonth("自定义分类Y"))
	require.False(t, rule.IsPrevMonth("未配置分类"), "无配置默认取开票当月")
	var nilRule = invoiceAPRuleFromMap(loadInvoiceAPPrevMonthMap(context.Background(), nil))
	require.False(t, nilRule.IsPrevMonth("自定义分类X"), "nil db 时不得 panic 且默认 false")
}

func TestRound117B123_MonthTypePersistedAndNormalized(t *testing.T) {
	// ① 白名单包含 month（此前漏了它 → 保存后静默降级回 text）
	require.True(t, fleetSubDataTypes["month"], "fleetSubDataTypes 必须允许 month")
	sanitized, dropped := sanitizeFleetSubs([]types.FleetCategorySub{
		{Name: "accounting_period", Label: "所属期", DataType: "month"},
	})
	require.Zero(t, dropped)
	require.Equal(t, "month", sanitized[0].DataType, "保存入口不得把 month 降级为 text")

	// ② normalizeInvoiceCategorySubs 把 accounting_period 强制收敛为 month + builtin
	out, changed := normalizeInvoiceCategorySubs("invoice", []types.FleetCategorySub{
		{Name: "accounting_period", Label: "所属期", DataType: "text"},
	})
	require.True(t, changed)
	require.Equal(t, "month", out[0].DataType)
	require.True(t, out[0].Builtin)

	// ③ 新建分类的默认字段含 month 类型的 accounting_period
	subs := invoiceDefaultStandardSubs()
	found := false
	for _, s := range subs {
		if strings.TrimSpace(s.Name) == "accounting_period" {
			found = true
			require.Equal(t, "month", s.DataType)
			require.True(t, s.Builtin)
		}
	}
	require.True(t, found, "新建分类标准字段必须含所属期")
}

func TestRound117B123_DuplicateHitCarriesLocation(t *testing.T) {
	k := &types.Knowledge{
		ID: "k-dup", FileName: "2026年05月水费发票.pdf", ParseStatus: "completed",
		CustomMetadata: r123InvoiceMeta("水费发票", []map[string]any{
			{"invoice_no": "NO-1", "invoice_date": "2026-05-08", "accounting_period": "2026-04"},
		}),
	}
	r := types.SummarizeDuplicateRecovery(k)
	require.NotNil(t, r)
	require.True(t, r.Normal)
	require.Equal(t, "水费发票", r.Category)
	require.Equal(t, "2026年05月水费发票.pdf", r.FileName)
	require.Equal(t, "2026-05-08", r.InvoiceDate)
	require.Equal(t, "2026-04", r.AccountingPeriod)
}

// TestRound117B123_SubTabMigrationProtectsCustomCategories 锁定「存量回填不得改判
// 已分类发票」：用户自建且启用的分类必须原样跳过，只有旧分类才做迁移。
func TestRound117B123_SubTabMigrationProtectsCustomCategories(t *testing.T) {
	db := fleetPeriodTestDB(t)
	require.NoError(t, db.AutoMigrate(&types.KnowledgeBase{}))
	require.NoError(t, db.Create(&types.KnowledgeBase{
		ID: "kb-inv", Name: "日常事务-发票", Type: "document",
	}).Error)
	// 用户自建分类（启用）
	require.NoError(t, db.Create(&types.FleetCategory{
		ID: "cat-rent", Name: "房租费", Scope: "invoice", Enabled: true,
	}).Error)
	// 旧分类定义（迁移后应被软删）
	for _, n := range InvoiceLegacyCategories {
		require.NoError(t, db.Create(&types.FleetCategory{
			ID: "seed-invoice-" + n, Scope: "invoice", Name: n, Enabled: true,
		}).Error)
	}
	customMeta, _ := json.Marshal(map[string]any{
		"kind": "invoice", "invoice_category": "房租费", "fleet_cert_type": "房租费",
		"invoices": []map[string]any{{"invoice_no": "R1", "invoice_type": "房租费", "category": "房租费",
			"seller_name": "两山建设", "items": []map[string]any{{"name": "房屋"}}}},
	})
	legacyMeta, _ := json.Marshal(map[string]any{
		"kind": "invoice", "invoice_category": "其它票据", "fleet_cert_type": "其它票据",
		"invoices": []map[string]any{{"invoice_no": "L1", "invoice_type": "其它票据", "category": "其它票据",
			"seller_name": "顺丰速运", "items": []map[string]any{{"name": "快递服务费"}}}},
	})
	require.NoError(t, db.Create(&types.Knowledge{
		ID: "k-rent", TenantID: 1, KnowledgeBaseID: "kb-inv", FileName: "房租.pdf",
		ParseStatus: "completed", CustomMetadata: types.JSON(customMeta),
	}).Error)
	require.NoError(t, db.Create(&types.Knowledge{
		ID: "k-legacy", TenantID: 1, KnowledgeBaseID: "kb-inv", FileName: "快递.pdf",
		ParseStatus: "completed", CustomMetadata: types.JSON(legacyMeta),
	}).Error)

	h := &FleetHandler{db: db}
	_, err := h.DaMigrateInvoiceSubTabs97(context.Background())
	require.NoError(t, err)

	// 用户自建分类记录：四个键原样保留，不得改判
	m1 := r123ReadMeta(t, db, "k-rent")
	require.Equal(t, "房租费", m1["invoice_category"], "用户自建分类不得被迁移改判")
	require.Equal(t, "房租费", m1["fleet_cert_type"])
	inv1 := r123FirstInvoice(t, m1)
	require.Equal(t, "房租费", inv1["invoice_type"])
	require.Equal(t, "房租费", inv1["category"])
	// 第 117-B12.4 轮：启动迁移已永久封杀，旧分类记录也一律不得自动改写
	m2 := r123ReadMeta(t, db, "k-legacy")
	require.Equal(t, "其它票据", m2["invoice_category"], "已分类记录（含旧分类）不得被启动迁移改写")
}

// TestRound117B123_DuplicateHitCarriesLocationForNotInvoice 非票据/提取失败分支同样
// 必须带出归属分类（旧实现早退导致冲突框归属分类为空）。
func TestRound117B123_DuplicateHitCarriesLocationForNotInvoice(t *testing.T) {
	raw, _ := json.Marshal(map[string]any{
		"kind": "not_invoice", "invoice_category": "收据类", "fleet_cert_type": "收据类",
		"invoices": nil,
	})
	r := types.SummarizeDuplicateRecovery(&types.Knowledge{
		ID: "k-not-inv", FileName: "r123.pdf", ParseStatus: "completed", CustomMetadata: types.JSON(raw),
	})
	require.NotNil(t, r)
	require.False(t, r.CanReextract)
	require.Equal(t, "收据类", r.Category, "非票据分支也必须展示归属分类")
	require.Equal(t, "r123.pdf", r.FileName)
}
