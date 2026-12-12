package service

// 发票源文件自动重命名（第 113 轮）。
//
// 需求：上传 → 解析 → 提取成功落库后，把**展示名**改成
// `{销售方简称}{分类名}{开票日期YYYYMMDD}.{ext}`，例如
// `2026.11月发票.pdf` + 销售方「顺丰速运重庆有限公司」+ 分类「快递费」+ 开票日期
// `2026-12-04` → `顺丰速运快递费20261204.pdf`。
//
// 三条边界（缺一不可）：
//  1. 只改展示名（knowledges.title），**绝不碰** file_name / file_path / 对象存储，
//     因此源文件预览、下载与「按文件哈希 + 原始文件名」的重复上传判断全部不受影响；
//  2. 销售方与开票日期都拿不到时**保持原名**，绝不拼出 `快递费.pdf` 这种残缺名；
//  3. 同文件多销售方（高速通行费汇总单等）不猜销售方，只留 `{分类}{日期}`。

import (
	"path/filepath"
	"strings"
	"unicode/utf8"
)

// invoiceVendorAliases 高频供应商规范简称。
//
// 命中即返回，不再走通用清洗 —— 这几家的全称清洗后仍然难读
// （`顺丰速运重庆有限公司` → `顺丰速运重庆`，而业务上只需要 `顺丰速运`）。
var invoiceVendorAliases = []struct{ match, short string }{
	{"顺丰速运", "顺丰速运"},
	{"顺丰", "顺丰"},
	{"京东", "京东"},
	{"中国邮政", "中国邮政"},
	{"邮政", "邮政"},
	{"中国石油", "中石油"},
	{"中石油", "中石油"},
	{"中国石化", "中石化"},
	{"中石化", "中石化"},
	{"国家电网", "国家电网"},
	{"南方电网", "南方电网"},
	{"中移", "中国移动"},
	{"中国移动", "中国移动"},
	{"中国联通", "中国联通"},
	{"中国电信", "中国电信"},
}

// 行政区划前缀（省份 / 直辖市 / 常见市名）。按长度降序匹配，避免
// `重庆` 先吃掉 `重庆市` 之后留下的 `市` 又被当成名字的一部分。
var invoiceAdminPrefixes = []string{
	"内蒙古自治区", "广西壮族自治区", "西藏自治区", "宁夏回族自治区", "新疆维吾尔自治区",
	"香港特别行政区", "澳门特别行政区",
	"黑龙江省", "河北省", "山西省", "辽宁省", "吉林省", "江苏省", "浙江省", "安徽省",
	"福建省", "江西省", "山东省", "河南省", "湖北省", "湖南省", "广东省", "海南省",
	"四川省", "贵州省", "云南省", "陕西省", "甘肃省", "青海省", "台湾省",
	"内蒙古", "广西", "西藏", "宁夏", "新疆",
	"北京市", "天津市", "上海市", "重庆市", "北京", "天津", "上海", "重庆",
	"成都市", "武汉", "西安市", "杭州", "南京市", "广州市", "深圳市", "苏州",
}

// 企业形态后缀（可叠加出现，循环剥离）。
var invoiceCompanySuffixes = []string{
	"股份有限公司", "有限责任公司", "有限公司", "分公司", "子公司", "集团公司",
	"营业部", "经营部", "服务部", "中心", "集团", "公司", "厂", "店",
}

// 文件名非法字符（Windows 全量 + 控制符）。
const invoiceIllegalNameChars = `/\:*?"<>|`

// SellerShortName 把销售方全称归一为可读简称。
//
// 规则顺序（先具体后通用）：
//  1. 高频供应商别名表命中即返回；
//  2. 供电 / 燃气 / 水务三类按「地区 + 业态」重构（`国网重庆市电力公司璧山供电分公司`
//     → `国网璧山供电`）；
//  3. 其余走通用清洗：剥行政区划前缀 → 剥企业形态后缀 → 清非法字符 → 截断 12 字。
//
// 返回空串表示无法得到有意义简称（调用方据此退回原名）。
func SellerShortName(raw string) string {
	s := normalizeInvoiceNameText(raw)
	if s == "" {
		return ""
	}
	for _, a := range invoiceVendorAliases {
		if strings.Contains(s, a.match) {
			return a.short
		}
	}
	if out := invoiceUtilityShortName(s, "供电", []string{"国网", "国家电网", "电网"}); out != "" {
		return out
	}
	if out := invoiceUtilityShortName(s, "天然气", nil); out != "" {
		return out
	}
	if out := invoiceUtilityShortName(s, "燃气", nil); out != "" {
		return out
	}
	for _, kw := range []string{"自来水", "水务", "水资源"} {
		if out := invoiceUtilityShortName(s, kw, nil); out != "" {
			return out
		}
	}

	s = stripInvoiceAdminPrefix(s)
	s = stripInvoiceCompanySuffix(s)
	s = sanitizeInvoiceNamePart(s)
	return clipInvoiceRunes(s, 12)
}

// invoiceUtilityShortName 处理「地区 + 业态」型公用事业公司。
//
// keyword 是业态结尾词（供电 / 天然气 / 燃气 / 自来水…）；anchors 是必须保留的
// 品牌前缀（如国网）。地区取 keyword 之前、剥掉「公司/电力/市/区/县」之后
// 的最后 ≤4 个汉字 —— `国网重庆市电力公司璧山供电分公司` 因此得到 `璧山`。
func invoiceUtilityShortName(s, keyword string, anchors []string) string {
	idx := strings.Index(s, keyword)
	if idx <= 0 {
		return ""
	}
	head := s[:idx]
	// 先整段剔除通用词（品牌 / 业态 / 企业形态 / 行政区划后缀），再剥省市级前缀。
	// 例：`国网重庆市电力公司璧山` → `璧山`；`重庆市璧山区` → `璧山`。
	for _, tok := range []string{
		"国家电网", "南方电网", "国网", "电力公司", "电力", "分公司", "公司", "集团",
		"自治县", "市", "区", "县", "省",
	} {
		head = strings.ReplaceAll(head, tok, "")
	}
	head = stripInvoiceAdminPrefix(head)
	district := clipInvoiceRunes(lastInvoiceRunes(head, 4), 4)
	district = strings.Trim(district, " ")

	brand := ""
	for _, a := range anchors {
		if strings.Contains(s, a) {
			brand = "国网"
			break
		}
	}
	if district == "" {
		if brand == "" {
			return ""
		}
		return brand + keyword
	}
	if brand == "国网" && strings.HasPrefix(district, "国网") {
		district = strings.TrimPrefix(district, "国网")
	}
	return clipInvoiceRunes(brand+district+keyword, 12)
}

// InvoiceAutoDisplayName 生成自动重命名后的展示名（含扩展名）。
//
// 返回空串表示「保持原名」。原文件名只用来取扩展名，不参与命名。
func InvoiceAutoDisplayName(invoices []InvoiceExtractionItem, category, originalName string) string {
	if len(invoices) == 0 {
		return ""
	}
	ext := strings.ToLower(filepath.Ext(strings.TrimSpace(originalName)))

	// 销售方：必须**唯一**。多销售方汇总单（高速通行费）不猜，直接省略。
	sellers := make(map[string]struct{}, len(invoices))
	for _, inv := range invoices {
		if n := normalizeInvoiceNameText(inv.SellerName); n != "" {
			sellers[n] = struct{}{}
		}
	}
	short := ""
	if len(sellers) == 1 {
		for name := range sellers {
			short = SellerShortName(name)
		}
	}

	// 开票日期：多张票取**最新**一张（与本轮指令口径一致）。
	date := ""
	for _, inv := range invoices {
		if d := invoiceCompactDate(inv.InvoiceDate); d != "" && d > date {
			date = d
		}
	}
	if short == "" && date == "" {
		return "" // 两个关键要素都没有：绝不拼残缺名
	}

	cat := sanitizeInvoiceNamePart(strings.TrimSpace(category))
	if cat == "" {
		for _, inv := range invoices {
			if c := sanitizeInvoiceNamePart(strings.TrimSpace(inv.InvoiceType)); c != "" {
				cat = c
				break
			}
		}
	}
	if cat == "" {
		for _, inv := range invoices {
			if c := sanitizeInvoiceNamePart(strings.TrimSpace(inv.Category)); c != "" {
				cat = c
				break
			}
		}
	}

	base := clipInvoiceRunes(short+cat+date, 48)
	if base == "" || (short == "" && cat == "" && date == "") {
		return ""
	}
	if ext == "" {
		return base
	}
	return base + ext
}

// invoiceCompactDate 把常见开票日期写法归一为 8 位 `YYYYMMDD`。
func invoiceCompactDate(raw string) string {
	digits := make([]rune, 0, 8)
	for _, r := range raw {
		if r >= '0' && r <= '9' {
			digits = append(digits, r)
		}
	}
	if len(digits) < 8 {
		return ""
	}
	d := string(digits[:8])
	// 合理性守卫：年份 19xx/20xx、月份 01-12、日 01-31。
	if !(strings.HasPrefix(d, "19") || strings.HasPrefix(d, "20")) {
		return ""
	}
	if d[4:6] < "01" || d[4:6] > "12" || d[6:8] < "01" || d[6:8] > "31" {
		return ""
	}
	return d
}

func normalizeInvoiceNameText(s string) string {
	s = strings.ReplaceAll(s, "\u3000", " ")
	s = strings.Join(strings.Fields(s), "")
	return strings.TrimSpace(s)
}

func stripInvoiceAdminPrefix(s string) string {
	for pass := 0; pass < 2; pass++ {
		changed := false
		for _, p := range invoiceAdminPrefixes {
			if strings.HasPrefix(s, p) && utf8.RuneCountInString(s) > utf8.RuneCountInString(p) {
				s = strings.TrimPrefix(s, p)
				changed = true
				break
			}
		}
		if !changed {
			break
		}
	}
	return s
}

func stripInvoiceCompanySuffix(s string) string {
	for pass := 0; pass < 4; pass++ {
		changed := false
		for _, suf := range invoiceCompanySuffixes {
			if strings.HasSuffix(s, suf) && utf8.RuneCountInString(s) > utf8.RuneCountInString(suf) {
				s = strings.TrimSuffix(s, suf)
				changed = true
				break
			}
		}
		if !changed {
			break
		}
	}
	return s
}

// sanitizeInvoiceNamePart 清除文件名非法字符与空白，避免标题里出现 `:` `/` 等。
func sanitizeInvoiceNamePart(s string) string {
	var b strings.Builder
	for _, r := range s {
		if strings.ContainsRune(invoiceIllegalNameChars, r) {
			continue
		}
		if r < 0x20 || r == 0x7f {
			continue
		}
		b.WriteRune(r)
	}
	return strings.TrimSpace(b.String())
}

func clipInvoiceRunes(s string, max int) string {
	if utf8.RuneCountInString(s) <= max {
		return s
	}
	r := []rune(s)
	return string(r[:max])
}

func lastInvoiceRunes(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[len(r)-n:])
}

// SellerSmartShortName 是供应商**智能简称**的对外统一入口（第 116.5 轮）。
//
// 与 `SellerShortName` 的关系：本函数是后者的显式导出包装，供「数据分析」
// 的供应商 Top 10 复用同一套命名智能（别名表 → 公用事业特化 → 通用清洗），
// 避免 analytics 侧再写一份截断逻辑。
//
// 为什么必须复用而不是新写：旧实现（`invoice_analytics.go` 的 `shortSellerName`）
// 只做「去后缀 + 硬截 12 字」，于是 `国网重庆市电力公司璧山供电分公司` 被切成
// `国网重庆市电力公司璧山供` —— 既难读又丢掉了「供电」这个业务关键词。
// 本函数输出 `国网璧山供电`（真机已验证）。
func SellerSmartShortName(raw string) string {
	s := SellerShortName(raw)
	if s != "" {
		return s
	}
	// 兜底：极端形态（全称里没有任何可识别片段）仍给一个可读结果。
	cleaned := sanitizeInvoiceNamePart(normalizeInvoiceNameText(raw))
	return clipInvoiceRunes(cleaned, 8)
}
