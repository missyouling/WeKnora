package service

import (
	"encoding/json"
	"regexp"
	"strings"
	"time"
)

// ---------------------------------------------------------------------------
// 第 117-B12 轮：发票内置字段「所属期」（accounting_period）
// ---------------------------------------------------------------------------
//
// 业务口径（第 117-B12.3 轮：每分类可配置，零硬编码分类名）：
//   · 分类配置 accounting_period_prev_month=false（默认）：所属期 = 开票日期当月；
//   · 分类配置 accounting_period_prev_month=true：所属期 = 开票日期上一月；
//   · 开票日期为空或非法：所属期留空，绝不伪造日期。
//
// 具体取值由调用方提供 AccountingPeriodRule（从 fleet_categories 实时读取），
// 本文件不再包含任何分类名称判断。
//
// 用户手动修改所属期后，accounting_period_locked 置 true —— 重新提取时
// 必须原样保留用户值，不得被重新计算覆盖。
//
// 键名唯一契约：accounting_period / accounting_period_locked（snake_case）。
// 前后端、SQL、导出、单测全程只认这两个名字。
const (
	AccountingPeriodFieldKey       = "accounting_period"
	AccountingPeriodLockedFieldKey = "accounting_period_locked"
)

// accountingPeriodShape 是所属期的合法形状（YYYY-MM，月份 01–12）。
var accountingPeriodShape = regexp.MustCompile(`^\d{4}-(0[1-9]|1[0-2])$`)

// IsValidAccountingPeriod 校验所属期是否为合法的 YYYY-MM。
func IsValidAccountingPeriod(v string) bool {
	return accountingPeriodShape.MatchString(strings.TrimSpace(v))
}

// AccountingPeriodRule 返回某分类是否开启「所属期取上月」。
//
// 为 nil 或分类无配置时一律返回 false（默认取开票当月）。
// 实现方必须实时读取 fleet_categories（不得硬编码分类名）。
type AccountingPeriodRule func(category string) bool

// IsPrevMonth 安全调用规则函数；nil 规则 = 默认当月。
func (r AccountingPeriodRule) IsPrevMonth(category string) bool {
	if r == nil {
		return false
	}
	return r(strings.TrimSpace(category))
}

// DefaultAccountingPeriod 按开票日期与分类开关计算默认所属期。
//
// prevMonth=true  → 开票日期上一月（跨年由 time.Date 自动处理：2026-01 → 2025-12）；
// prevMonth=false → 开票日期当月（2026-12-06 → 2026-12）。
//
// 返回空串表示开票日期为空或无法解析（严禁伪造日期）。
func DefaultAccountingPeriod(invoiceDate string, prevMonth bool) string {
	raw := strings.TrimSpace(invoiceDate)
	if raw == "" {
		return ""
	}
	t, err := time.Parse("2006-01-02", raw)
	if err != nil || t.Format("2006-01-02") != raw {
		return ""
	}
	if prevMonth {
		prev := time.Date(t.Year(), t.Month()-1, 1, 0, 0, 0, 0, time.UTC)
		return prev.Format("2006-01")
	}
	return t.Format("2006-01")
}

// accountingCategoryOf 取一张发票用于默认所属期计算的分类名。
//
// 优先级与 resolveInvoiceCategory 一致：文件级权威分类（invoice_category >
// fleet_cert_type）优先，票级 category / invoice_type 兜底。
func accountingCategoryOf(meta *InvoiceCustomMetadata, inv *InvoiceExtractionItem) string {
	if meta != nil {
		for _, v := range []string{meta.InvoiceCategory, meta.FleetCertType} {
			if s := strings.TrimSpace(v); s != "" {
				return s
			}
		}
	}
	if inv != nil {
		for _, v := range []string{inv.Category, inv.InvoiceType} {
			if s := strings.TrimSpace(v); s != "" {
				return s
			}
		}
	}
	return ""
}

// ApplyInvoiceAccountingPeriods 在发票结果落库前补齐所属期。
//
// prevMetaJSON 是同一份文档**上一次**持久化的 custom_metadata（可为空）：
//   · 上一次某张票已锁定且所属期合法 → 继承旧值（用户手改不得被重提覆盖）；
//   · 否则按最新开票日期与分类重新计算（未锁定 = 允许重算）。
//
// 匹配旧票的键：invoice_no（非空时）优先，其次 page。
// 返回实际被填入 / 保留所属期的张数（便于日志与单测断言）。
func ApplyInvoiceAccountingPeriods(meta *InvoiceCustomMetadata, prevMetaJSON []byte, rule AccountingPeriodRule) int {
	if meta == nil || len(meta.Invoices) == 0 {
		return 0
	}
	// 解析上一次的发票（失败不影响本次，只是无法继承锁定值）
	var prev []InvoiceExtractionItem
	if len(prevMetaJSON) > 0 {
		var pm InvoiceCustomMetadata
		if err := json.Unmarshal(prevMetaJSON, &pm); err == nil {
			prev = pm.Invoices
		}
	}
	byNo := make(map[string]*InvoiceExtractionItem, len(prev))
	byPage := make(map[int]*InvoiceExtractionItem, len(prev))
	for i := range prev {
		p := &prev[i]
		if no := strings.TrimSpace(p.InvoiceNo); no != "" {
			byNo[no] = p
		}
		if p.Page > 0 {
			byPage[p.Page] = p
		}
	}
	filled := 0
	for i := range meta.Invoices {
		inv := &meta.Invoices[i]
		// 1) 本次结果自身已带锁定值（同一次请求内重复调用 / 确定性覆盖层写入）
		if inv.AccountingPeriodLocked && IsValidAccountingPeriod(inv.AccountingPeriod) {
			inv.AccountingPeriod = strings.TrimSpace(inv.AccountingPeriod)
			filled++
			continue
		}
		// 2) 上一次已锁定 → 原样继承（重提不得覆盖用户值）
		var old *InvoiceExtractionItem
		if no := strings.TrimSpace(inv.InvoiceNo); no != "" {
			old = byNo[no]
		}
		if old == nil && inv.Page > 0 {
			old = byPage[inv.Page]
		}
		if old != nil && old.AccountingPeriodLocked && IsValidAccountingPeriod(old.AccountingPeriod) {
			inv.AccountingPeriod = strings.TrimSpace(old.AccountingPeriod)
			inv.AccountingPeriodLocked = true
			filled++
			continue
		}
		// 3) 未锁定 → 按最新开票日期与该分类当前开关重新计算
		cat := accountingCategoryOf(meta, inv)
		inv.AccountingPeriod = DefaultAccountingPeriod(inv.InvoiceDate, rule.IsPrevMonth(cat))
		inv.AccountingPeriodLocked = false
		if inv.AccountingPeriod != "" {
			filled++
		}
	}
	return filled
}

// PreserveLockedAccountingPeriodOnPageReextract 处理「按页重提」「单张替换」：
// 旧票已锁定时保留旧所属期与锁定状态，否则按新开票日期重算。
func PreserveLockedAccountingPeriodOnPageReextract(upd *InvoiceExtractionItem, old *InvoiceExtractionItem, category string, rule AccountingPeriodRule) {
	if upd == nil {
		return
	}
	if old != nil && old.AccountingPeriodLocked && IsValidAccountingPeriod(old.AccountingPeriod) {
		upd.AccountingPeriod = strings.TrimSpace(old.AccountingPeriod)
		upd.AccountingPeriodLocked = true
		return
	}
	upd.AccountingPeriod = DefaultAccountingPeriod(upd.InvoiceDate, rule.IsPrevMonth(category))
	upd.AccountingPeriodLocked = false
}

// NormalizeInvoiceAccountingPeriods 在详情保存（手动编辑）时校验所属期。
//
// 规则：
//   · 非法格式（非 YYYY-MM）→ 清空，避免脏值入分析引擎；
//   · 合法 → 原样保留；locked 标志完全由调用方（前端保存时显式传入）决定，
//     这里不擅自置 true —— 否则「提取自动填充」的保存路径也会被误锁。
//   · 空串 → 清空且 unlocked（回到默认规则）。
func NormalizeInvoiceAccountingPeriods(items []InvoiceExtractionItem) {
	for i := range items {
		inv := &items[i]
		p := strings.TrimSpace(inv.AccountingPeriod)
		if !IsValidAccountingPeriod(p) {
			inv.AccountingPeriod = ""
			inv.AccountingPeriodLocked = false
			continue
		}
		inv.AccountingPeriod = p
	}
}

// accountingPeriodFromValue 归一外��传入的所属期：合法返回规范值，否则空串。
func accountingPeriodFromValue(v string) string {
	s := strings.TrimSpace(v)
	if !IsValidAccountingPeriod(s) {
		return ""
	}
	return s
}
