package handler

// 第 117-B12.2 轮：重提分类防护 + 自动分类（P0 气费错分根治）。
//
// 事故链（真机取证）：
//  1. 上传弹窗把 `invoice_category=气费发票` 正确写进 custom_metadata；
//  2. 列表页轮询/重提调用 `extract-business` 时，把**当前标签页**的
//     `filterInvoiceType` 当 `cert_type` 传了 —— 用户当时停在「电费发票」标签，
//     于是请求带了 `cert_type=电费发票`；
//  3. 后端 `ResolveInvoiceCertType` 的优先级是「请求 > 库内」→ 请求值覆盖了
//     已存的权威分类 → 5 张璧山天然气票被写成「电费发票」，重命名也跟着错。
//
// 修复（两条一起）：
//   - 服务端守卫：库内已有权威分类时，**重提请求不得改写分类**（分类变更走
//     「转移分类」或详情保存）；请求只带空值时沿用库内值；
//   - 服务端自动分类：库内与请求都没有分类时（历史遗留文件），按票面强特征
//     自动判到 能耗/其它 子分类（气/水/电/油/通行费/快递/电话/办公/收据/其它），
//     不再依赖前端把当前标签页当分类传。

import (
	"strings"

	"github.com/Tencent/WeKnora/internal/application/service"
)

// resolveInvoiceExtractCertType 计算本次提取应用的权威分类（带重提守卫）。
//
// 规则（与 service.ResolveInvoiceCertType 的区别只在第 2 条）：
//  1. 库内已有权威分类（invoice_category / fleet_cert_type）→ 一律以库内为准，
//     重提请求携带的 cert_type 不再覆盖（第 117-B12.2 轮修复 P0）；
//  2. 库内为空 → 用请求携带的分类；
//  3. 都为空 → 空串（调用方走自动分类）。
func resolveInvoiceExtractCertType(requestCert string, raw []byte) string {
	stored := service.InvoiceCategoryFromMeta(raw)
	if strings.TrimSpace(stored) != "" {
		return stored
	}
	return strings.TrimSpace(requestCert)
}

// autoClassifyInvoice 按票面强特征把一份发票 metadata 自动判到具体子分类。
//
// 仅在「库内无分类 且 请求无分类」时调用（历史遗留文件）；返回空串表示判不出
// （调用方保留原值，不写垃圾分类）。
func autoClassifyInvoice(meta *service.InvoiceCustomMetadata) string {
	if meta == nil || len(meta.Invoices) == 0 {
		return ""
	}
	in := invoiceClassifyInput{}
	for _, inv := range meta.Invoices {
		if s := strings.TrimSpace(inv.SellerName); s != "" {
			in.Sellers = append(in.Sellers, s)
		}
		if s := strings.TrimSpace(inv.Remark); s != "" {
			in.Remarks = append(in.Remarks, s)
		}
		if s := strings.TrimSpace(inv.InvoiceType); s != "" {
			in.Types = append(in.Types, s)
		}
		if s := strings.TrimSpace(inv.Category); s != "" {
			in.Types = append(in.Types, s)
		}
		for _, it := range inv.Items {
			if n := strings.TrimSpace(it.Name); n != "" {
				in.ItemNames = append(in.ItemNames, n)
			}
		}
	}
	// 第 117-B12.2 轮：能耗侧先按**销方业态**判（与存量迁移 strongEnergyCategory 同口径），
	// 不用明细名直判 —— 「柴油车尾气处理液」「家用电热电力器」这类商品名会被
	// 明细关键词误吞成油费/电费。
	if cat := classifyEnergyBySeller(in.Sellers); cat != "" {
		return cat
	}
	// 销方判不出时再看明细/备注（但要求命中的是「气费/水费/电费/加油」这类费用词，
	// 而不是商品名里的「柴油/电力」）。
	if cat := ClassifyEnergyInvoice(in); cat != "" && energyHitIsFeeWord(in, cat) {
		return cat
	}
	// 其它票据侧：只返回**明确命中**的细分类；兜底的「其它」不锁定 ——
	// 让模型/规则给出的原类型在启用集合内继续生效，避免把未识别票一律改写成「其它」。
	if cat := ClassifyMiscInvoice(in); cat != "" && cat != InvoiceSubOtherInvoice {
		return cat
	}
	return ""
}

// classifyEnergyBySeller 只按销方名称的业态词判能耗分类（油 → 气 → 水 → 电）。
func classifyEnergyBySeller(sellers []string) string {
	for _, s := range sellers {
		switch {
		case strings.Contains(s, "中国石油") || strings.Contains(s, "中国石化") ||
			strings.Contains(s, "加油站") || strings.Contains(s, "成品油"):
			return InvoiceSubOil
		case strings.Contains(s, "天然气") || strings.Contains(s, "燃气") || strings.Contains(s, "煤气"):
			return InvoiceSubGas
		case strings.Contains(s, "自来水") || strings.Contains(s, "水务") || strings.Contains(s, "水资源"):
			return InvoiceSubWater
		case strings.Contains(s, "供电") || strings.Contains(s, "电力公司") || strings.Contains(s, "电网"):
			return InvoiceSubElectricity
		}
	}
	return ""
}

// energyHitIsFeeWord 明细/备注命中能耗分类时，要求文本里出现的是费用词
// （气费/水费/电费/加油/千瓦时…），而不是商品名里的「柴油」「电力」等词。
func energyHitIsFeeWord(in invoiceClassifyInput, cat string) bool {
	text := sanitizeClassifyText(strings.Join(in.ItemNames, " ") + " " + strings.Join(in.Remarks, " "))
	switch cat {
	case InvoiceSubOil:
		return strings.Contains(text, "加油") || strings.Contains(text, "车用尿素") || strings.Contains(text, "燃油")
	case InvoiceSubGas:
		return strings.Contains(text, "气费") || strings.Contains(text, "天然气") || strings.Contains(text, "燃气")
	case InvoiceSubWater:
		return strings.Contains(text, "水费") || strings.Contains(text, "自来水") || strings.Contains(text, "污水处理") || strings.Contains(text, "用水")
	case InvoiceSubElectricity:
		return strings.Contains(text, "电费") || strings.Contains(text, "用电") || strings.Contains(text, "供电")
	}
	return false
}
