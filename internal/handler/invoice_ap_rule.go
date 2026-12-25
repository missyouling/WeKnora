package handler

import (
	"context"
	"strings"

	"github.com/Tencent/WeKnora/internal/application/service"
	"github.com/Tencent/WeKnora/internal/logger"
	"gorm.io/gorm"
)

// 第 117-B12.3 轮：所属期规则的唯一数据源 = fleet_categories.accounting_period_prev_month。
//
// 严禁在代码里写死「电费/水费/气费/油费/通行费/快递费」等分类名 ——
// 上传、提取、重提、字段保存后的重算全部实时读取本表当前配置。

// loadInvoiceAPPrevMonthMap 读取全部 invoice 分类的「所属期取上月」开关。
// 读取失败返回空 map（调用方按默认「开票当月」兜底，不阻断主流程）。
func loadInvoiceAPPrevMonthMap(ctx context.Context, db *gorm.DB) map[string]bool {
	out := map[string]bool{}
	if db == nil {
		return out
	}
	var rows []struct {
		Name string
		Prev bool
	}
	if err := db.WithContext(ctx).
		Table("fleet_categories").
		Select("name, accounting_period_prev_month AS prev").
		Where("deleted_at IS NULL AND scope = ?", "invoice").
		Scan(&rows).Error; err != nil {
		logger.Warnf(ctx, "load invoice accounting period prev-month flags failed: %v", err)
		return out
	}
	for _, r := range rows {
		if n := strings.TrimSpace(r.Name); n != "" {
			out[n] = r.Prev
		}
	}
	return out
}

// invoiceAPRuleFromMap 把分类开关映射包装成 service.AccountingPeriodRule。
func invoiceAPRuleFromMap(m map[string]bool) service.AccountingPeriodRule {
	return func(category string) bool {
		return m[strings.TrimSpace(category)]
	}
}

// invoiceAccountingPeriodRule 返回当前分类开关的快照（每次调用实时查库）。
func (h *BusinessExtractHandler) invoiceAccountingPeriodRule(ctx context.Context) service.AccountingPeriodRule {
	var db *gorm.DB
	if h != nil {
		db = h.db
	}
	return invoiceAPRuleFromMap(loadInvoiceAPPrevMonthMap(ctx, db))
}
