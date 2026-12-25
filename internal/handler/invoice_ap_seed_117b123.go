package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
)

// 第 117-B12.3 轮：每分类「所属期取上月」初始种子 + 存量所属期对齐（一次性，幂等）。
//
// 这是**初始配置**：只在标记不存在时执行一次；之后用户在设置抽屉里随时开关，
// 开关值以 fleet_categories.accounting_period_prev_month 为唯一真相源。
//
// 初始口径：
//   - 开启（true，取开票上月）：电费发票 / 水费发票 / 气费发票 / 油费发票 / 通行费发票 / 快递费；
//   - 关闭（false，取开票当月）：其余全部现有分类（含办公用品/电话费/房租费/其它等）。
//
// 铁律：
//   - **严禁改动任何记录的分类归属**（只重算 accounting_period 一列）；
//   - accounting_period_locked=true 的记录原样保留；
//   - 开票日期为空/非法的记录所属期留空。

const invoiceAPSeed117B123Mark = "invoice_ap_prev_month_seed_117b123"

// invoiceAPSeedPrevMonthOn 是初始「开启取上月」的分类名集合（仅首次种子用）。
var invoiceAPSeedPrevMonthOn = map[string]bool{
	"电费发票":  true,
	"水费发票":  true,
	"气费发票":  true,
	"油费发票":  true,
	"通行费发票": true,
	"快递费":   true,
}

// InvoiceAPSeedStats 种子与对齐统计（日志与单测断言共用）。
type InvoiceAPSeedStats struct {
	AlreadyRun bool
	Categories int
	PrevOn     int
	Rows       int
}

// DaSeedInvoiceAPPrevMonth117B123 一次性写入初始开关并同步存量所属期。
func (h *FleetHandler) DaSeedInvoiceAPPrevMonth117B123(ctx context.Context) (InvoiceAPSeedStats, error) {
	var st InvoiceAPSeedStats
	if h == nil || h.db == nil {
		return st, nil
	}
	db := h.db.WithContext(ctx)
	if err := db.AutoMigrate(&daMigrationMark{}); err != nil {
		return st, fmt.Errorf("create da_migration_marks: %w", err)
	}
	var mark daMigrationMark
	if err := db.Where(`"key" = ?`, invoiceAPSeed117B123Mark).First(&mark).Error; err == nil {
		st.AlreadyRun = true
		return st, nil
	}
	var cats []types.FleetCategory
	if err := db.Where("deleted_at IS NULL AND scope = ?", "invoice").Find(&cats).Error; err != nil {
		return st, fmt.Errorf("list invoice categories: %w", err)
	}
	for i := range cats {
		name := strings.TrimSpace(cats[i].Name)
		want := invoiceAPSeedPrevMonthOn[name]
		updates := map[string]any{"accounting_period_prev_month": want}
		// 第 117-B12.3 轮：全分类「所属期」字段类型强制统一为 month。
		// 旧库中快递费/其它等分类的 accounting_period 被保存成 text（灰显锁死为
		// 单行文本）—— 种子一次性纠正，且与后续保存入口（normalizeInvoiceCategorySubs）
		// 同口径：只改这一项的 data_type / builtin / label，其余字段原样保留。
		if fixed, changed := invoiceAPFixMonthSub(cats[i].Subs); changed {
			if raw, merr := json.Marshal(fixed); merr == nil {
				updates["subs"] = string(raw)
			}
		}
		if err := db.Model(&types.FleetCategory{}).
			Where("id = ?", cats[i].ID).
			Updates(updates).Error; err != nil {
			return st, fmt.Errorf("seed prev_month flag %s: %w", name, err)
		}
		st.Categories++
		if want {
			st.PrevOn++
		}
		if name == "" {
			continue
		}
		n, rerr := recalculateInvoiceAPForCategory(ctx, db, name, want)
		if rerr != nil {
			return st, fmt.Errorf("recalc accounting period %s: %w", name, rerr)
		}
		st.Rows += n
	}
	invalidateInvoiceAnalyticsBlueprintCache(ctx, h.db)
	if err := db.Create(&daMigrationMark{
		Key:       invoiceAPSeed117B123Mark,
		AppliedAt: time.Now(),
		Note:      fmt.Sprintf("categories=%d prev_on=%d rows=%d", st.Categories, st.PrevOn, st.Rows),
	}).Error; err != nil {
		logger.Warnf(ctx, "write invoice AP seed mark failed: %v", err)
	}
	return st, nil
}

// invoiceAPFixMonthSub 把分类 subs 里的 accounting_period 强制收敛为 month。
//
// 返回修正后的 subs 与「是否发生变更」；未含该字段时追加一条系统字段，
// 保证种子跑完后全部分类的「所属期」都渲染月份选择组件。
func invoiceAPFixMonthSub(subs []types.FleetCategorySub) ([]types.FleetCategorySub, bool) {
	changed := false
	found := false
	for i := range subs {
		if strings.TrimSpace(subs[i].Name) != "accounting_period" {
			continue
		}
		found = true
		if subs[i].DataType != "month" {
			subs[i].DataType = "month"
			changed = true
		}
		if !subs[i].Builtin {
			subs[i].Builtin = true
			changed = true
		}
		if strings.TrimSpace(subs[i].Label) == "" {
			subs[i].Label = "所属期"
			changed = true
		}
	}
	if !found {
		subs = append(subs, invoiceAccountingPeriodSub)
		changed = true
	}
	return subs, changed
}
