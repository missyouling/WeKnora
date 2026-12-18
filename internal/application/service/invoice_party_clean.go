package service

import (
	"regexp"
	"strings"
)

// 第 117-B12.2 轮：购销方名称清洗（防表头粘连 + 防 HTML 残片）。
//
// 真库取证（第 117-B12.2 Phase 1）：
//   - 7 张水费票 buyer_name = `重庆星达铜业有限公司统一社会信用代码/纳税人识别号:91500227MA5U54AJ0A</td><td>销售方信息</`
//   - 9 张水费/电费票 seller_name 同样粘连 `统一社会信用代码/纳税人识别号:...`
//   - 3 张通行费票 seller_name 只剩 `理一分公司` / `理二分公司`（PDF 单元格把
//     `名称:` 插在长名称中间：`四川成渝…公路运营管名称:理一分公司`，旧正则从
//     `名称:` 之后取值，把前半段丢了）。
//
// 这里提供统一的**展示名清洗**：遇到税号/地址/开户行等标签前缀立即截断，
// 去掉 HTML 标签残片与竖排断字空格。提取链路的 normalizeInvoiceParties 与
// 存量修复迁移共用同一出口，保证口径一致。

// partyNameCutLabels 是名称之后可能粘连的表头标签（命中即截断，保留标签之前的内容）。
var partyNameCutLabels = []string{
	"统一社会信用代码", "社会信用代码", "纳税人识别号", "纳税人识别", "税号",
	"地址", "电话", "开户行", "开户银行", "银行账号", "账号", "名称:", "名称：",
	"销售方信息", "购买方信息", "销售方", "购买方", "备注", "项目名称",
}

// partyHTMLTagRe 去掉 HTML 标签残片（`</td>`、`<td ...>` 等）。
var partyHTMLTagRe = regexp.MustCompile(`(?is)</?[a-z][a-z0-9]*[^>]*>`)

// CleanPartyDisplayName 把一段可能被表头/HTML 污染的购销方名称清洗为纯名称。
//
// 空串返回空串；清洗后为空也返回空串（调用方据此判空，不会写进垃圾值）。
func CleanPartyDisplayName(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	// 1) 去 HTML 标签与常见实体残片
	s = partyHTMLTagRe.ReplaceAllString(s, " ")
	s = strings.ReplaceAll(s, "&nbsp;", " ")
	// 2) 名称之后粘连的表头标签：取最靠前的截断点
	cut := -1
	for _, label := range partyNameCutLabels {
		if i := strings.Index(s, label); i > 0 && (cut < 0 || i < cut) {
			cut = i
		}
	}
	if cut > 0 {
		s = s[:cut]
	}
	// 3) 去强调符、冒号与竖排断字产生的伪空格
	s = strings.ReplaceAll(s, "*", "")
	s = joinCJKWords(s)
	s = strings.TrimSpace(strings.Trim(s, "：:，,。;；"))
	s = strings.TrimSpace(strings.TrimSuffix(s, "方"))
	s = strings.TrimSpace(strings.TrimSuffix(s, "信"))
	s = strings.TrimSpace(strings.TrimSuffix(s, "息"))
	return strings.TrimSpace(s)
}

// PartyNameLooksTruncated 导出给 handler 迁移层使用（与内部同名函数同口径）。
func PartyNameLooksTruncated(name string) bool { return partyNameLooksTruncated(name) }

// partyNameLooksTruncated 判断一个销售方名称是否疑似被截断（只剩分支机构残段）。
//
// 判据：长度 <= 8 且不以「公司/厂/店/中心/局/院/校/部/社」等组织形态词开头或结尾
// ——真库样本 `理一分公司` / `理二分公司` 命中；正常短名（如「顺丰速运」）不命中
// （含「速运」不在此列，故用「必须以 分公司/支公司/分部/营业部 结尾」更保守）。
func partyNameLooksTruncated(name string) bool {
	s := strings.TrimSpace(name)
	if s == "" || len([]rune(s)) > 10 {
		return false
	}
	for _, suf := range []string{"分公司", "支公司", "分部", "营业部", "管理部"} {
		if strings.HasSuffix(s, suf) {
			return true
		}
	}
	return false
}

// partyNamePrefixInCellRe 在原始 HTML/文本里找「<前缀>名称:<残名>」形态，
// 用于把被 `名称:` 切断的前半段拼回去（第 117-B12.2 轮 理一分公司 修复）。
var partyNamePrefixInCellRe = regexp.MustCompile(`([^\s<>：:]{2,60})名称\s*[:：]\s*([^\s<>]{1,20})`)

// RestoreTruncatedPartyName 尝试用原文把被截断的名称补全。
//
// 例：raw = `…公路运营管名称:理一分公司统一社会信用代码…`，truncated = `理一分公司`
// → 返回 `…公路运营管理一分公司`（前缀 + 残名，joinCJKWords 后再过清洗）。
// 找不到匹配返回空串（调用方保持原值，绝不猜测）。
func RestoreTruncatedPartyName(raw, truncated string) string {
	trunc := strings.TrimSpace(truncated)
	if trunc == "" || strings.TrimSpace(raw) == "" {
		return ""
	}
	// 原文先去掉 HTML 标签但保留文本顺序
	plain := partyHTMLTagRe.ReplaceAllString(raw, "\n")
	for _, m := range partyNamePrefixInCellRe.FindAllStringSubmatch(plain, -1) {
		if len(m) < 3 {
			continue
		}
		prefix, tail := strings.TrimSpace(m[1]), CleanPartyDisplayName(m[2])
		if tail != trunc {
			continue
		}
		// 前缀必须是中文/字母组成的名称片段（不能是「购买方信息」这类纯标签）
		if !strings.ContainsAny(prefix, "公司厂店中心局院") && len([]rune(prefix)) < 6 {
			continue
		}
		full := CleanPartyDisplayName(joinCJKWords(prefix + tail))
		if full != "" && full != trunc {
			return full
		}
	}
	return ""
}
