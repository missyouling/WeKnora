package types

import "time"

// InvoiceRecord 是发票级聚合列表中的一行：发票字段 + 所属源文件上下文。
type InvoiceRecord struct {
	InvoiceNo     string                       `json:"invoice_no"`
	InvoiceCode   string                       `json:"invoice_code"`
	InvoiceDate   string                       `json:"invoice_date"`
	InvoiceType   string                       `json:"invoice_type"`
	TotalAmount   *float64                     `json:"total_amount"`
	Amount        *float64                     `json:"amount"`
	Tax           *float64                     `json:"tax"`
	TaxRate       *float64                     `json:"tax_rate"`
	SellerName    string                       `json:"seller_name"`
	SellerTaxNo   string                       `json:"seller_tax_no"`
	SellerAddress string                       `json:"seller_address"`
	SellerPhone   string                       `json:"seller_phone"`
	SellerBank    string                       `json:"seller_bank"`
	SellerAccount string                       `json:"seller_account"`
	BuyerName     string                       `json:"buyer_name"`
	BuyerTaxNo    string                       `json:"buyer_tax_no"`
	BuyerAddress  string                       `json:"buyer_address"`
	BuyerPhone    string                       `json:"buyer_phone"`
	BuyerBank     string                       `json:"buyer_bank"`
	BuyerAccount  string                       `json:"buyer_account"`
	Issuer        string                       `json:"issuer"`
	Remark        string                       `json:"remark"`
	Category      string                       `json:"category"`
	Items         []InvoiceExtractionItemItems `json:"items"`
	VoidFlag      bool                         `json:"void_flag"`
	// Fields 自定义动态字段扩展桶（如通行费发票「车牌号」），透传自 service 层，
	// 前端动态列/详情抽屉按分类 subs.name 读取。
	Fields map[string]any `json:"fields,omitempty"`
	Page   int            `json:"page"`
	// PageNo 是该票在源文件中的**物理页码**（1-based PDF 页），来自解析引擎的
	// SourceLocators 或按票面页眉推算。前端预览/打印按它跳页，绝不能拿数组序号
	// 冒充（真机 6 页 PDF 曾在列表里显示 P1~P4，用户据此翻原件必然翻错）。
	PageNo         int       `json:"page_no"`
	// AccountingPeriod 所属期（YYYY-MM，第 117-B12 轮内置字段）。
	// 水/电/气费默认等于开票日期前一月，其余分类默认当月；开票日期缺失时为空。
	AccountingPeriod string `json:"accounting_period"`
	// AccountingPeriodLocked 用户是否手动锁定所属期（true = 重提不得覆盖）。
	AccountingPeriodLocked bool `json:"accounting_period_locked"`
	KnowledgeID    string    `json:"knowledge_id"`
	KnowledgeTitle string    `json:"knowledge_title"`
	FileName       string    `json:"file_name"`
	FileType       string    `json:"file_type"`
	Tags           []string  `json:"tags"`
	ExtractStatus  string    `json:"extract_status"`
	ExtractError   string    `json:"extract_error"`
	KBID           string    `json:"knowledge_base_id"`
	CreatedAt      time.Time `json:"created_at"`
	// FileSize / ParseStatus / InvoiceCount 是「历史记录」字段的源文件上下文
	// （第 114 轮）：业务分类可以引用历史记录的 文件名/文件格式/文件大小/关联记录/
	// 解析状态 等列，取值必须来自同一条源文件，否则引用列整列为空。
	FileSize     int64  `json:"file_size"`
	ParseStatus  string `json:"parse_status"`
	InvoiceCount int    `json:"invoice_count"`
	// IsPlaceholder 标记「文件级占位行」：该源文件没有任何可展示的发票明细
	// （提取失败 / 解析出 0 张 / 最后一票被删后待清理），但文件仍在知识库中。
	// 占位行是知识库 ↔ 列表 100% 对齐的兜底：绝不把这种文件静默跳过，
	// 否则用户既在列表里看不到它，又被「知识库中已有相同文件」挡住重传。
	IsPlaceholder bool `json:"is_placeholder"`
	// PlaceholderReason 占位原因，直接可展示（如「提取失败」「未提取出票据」）
	PlaceholderReason string `json:"placeholder_reason,omitempty"`
}

// InvoiceExtractionItemItems 是发票明细行（与 service 层结构对齐，避免跨包引用）。
type InvoiceExtractionItemItems struct {
	Name      string   `json:"name"`
	Spec      string   `json:"spec"` // 规格型号（分类 items 子列键，透传前端明细回显）
	Unit      string   `json:"unit"`
	Qty       *float64 `json:"qty"`
	Price     *float64 `json:"price"`
	Amount    *float64 `json:"amount"`
	TaxRate   *float64 `json:"tax_rate"`
	TaxAmount *float64 `json:"tax_amount"`
	// Extra 分类明细动态子列（如通行费发票 plate_no/vehicle_type/travel_from/
	// travel_to），原样透传 service 层 InvoiceExtractionLine.Extra，供前端
	// hover 回显/编辑抽屉按分类 sub_fields 键读取；空时省略避免 API 噪音。
	Extra map[string]any `json:"extra,omitempty"`
}

// InvoiceListFilter 是发票级聚合列表查询参数。
type InvoiceListFilter struct {
	Keyword     string // 全字段包含搜索
	InvoiceType string // 5 枚举之一
	// KnownCategories 启用分类名集合（scope=invoice，前端卡片权威源）。仅当
	// InvoiceType=="其它票据" 时生效：category 不属于该集合（含空）的记录归入
	// 「其它票据」，与概览卡口径一致；为空时回退 invoice_type 排除桶（向后兼容）。
	KnownCategories []string
	// EnabledCategories 当前启用中的分类名集合（scope=invoice，服务端权威源）。
	// 分类归属判定用它做「第一命中」：候选
	// [invoice_category, fleet_cert_type, invoices[].invoice_type, invoices[].category]
	// 里第一个命中该集合的值，同时成为记录的 Category 与 InvoiceType ——
	// 保证「表格发票类型列显示什么，它就100%属于哪个分类卡片桶」。
	// 由服务端从 fleet_categories 实时加载，不再依赖前端传参猜分类（口径漂移源）。
	EnabledCategories []string
	TaxRate           *float64 // 税率筛选（小数，如 0.03）
	// FieldFilters 分类专属字段筛选（键 = 分类 subs 字段名，值 = 期望子串，AND 组合）。
	// 由 `field_filters` 参数解析（格式 `车牌号:渝A75R1C;车辆类型:客车`）。
	// 用途：六同步第 ② 环 —— 字段定义/列/浮窗/抽屉/打印都由 subs 派生，
	// 筛选器此前写死三项，导致「按车牌号筛选」只能退化成关键词搜索（会误命中备注）。
	FieldFilters map[string]string
	Status            string   // extract_status
	DateFrom          string   // YYYY-MM-DD（含）
	DateTo            string   // YYYY-MM-DD（含）
	// AccountingPeriodFrom / To 按所属期筛选（YYYY-MM，闭区间；单月时两者相等）。
	// 第 117-B12 轮：空串表示不限。
	AccountingPeriodFrom string
	AccountingPeriodTo   string
	SortBy            string   // 表头排序字段：invoice_no / invoice_date（空=默认创建时间倒序）
	SortOrder         string   // asc / desc（默认 desc）
	Page              int
	PageSize          int
}

// InvoiceTaxRateCount 是税率下拉列表的一个选项：税率 + 出现次数。
type InvoiceTaxRateCount struct {
	TaxRate float64 `json:"tax_rate"`
	Count   int     `json:"count"`
}

// InvoiceListResult 是聚合列表返回值，聚合值基于当前筛选后的可见记录。
type InvoiceListResult struct {
	Data      []InvoiceRecord `json:"data"`
	Total     int             `json:"total"`
	SumAmount float64         `json:"sum_amount"`
	SumTax    float64         `json:"sum_tax"`
	SumTotal  float64         `json:"sum_total"`
	Page      int             `json:"page"`
	PageSize  int             `json:"page_size"`
}

// InvoiceOverviewStats 是发票台账概览统计（纯只读聚合，不涉及任何状态流）。
// 口径与列表完全一致：按发票号去重（保留 created_at 最新）、剔除空提取项。
type InvoiceOverviewStats struct {
	Total         int `json:"total"`          // 库内有效发票总数（去重后）
	FileCount     int `json:"file_count"`     // 已上传的发票类文件数（含解析失败文件，不含已删除）
	ParseFailed   int `json:"parse_failed"`   // 文件级解析失败数
	ExtractFailed int `json:"extract_failed"` // 发票级提取失败数
	// ExtractFailedFiles：文件级提取失败数（含"一张票都没提出来"的失败文件）。
	// 供「历史记录」KPI 卡片副标题展示「N 份提取失败」——按记录计数时这类文件
	// 恒为 0，批量限流失败后用户看不到任何提示。
	ExtractFailedFiles int                   `json:"extract_failed_files"`
	CurrentMonth       InvoiceMonthStat      `json:"current_month"`   // 本月（开票日期）收录看板
	SumTotal           float64               `json:"sum_total"`       // 库内全部有效发票价税合计总额
	ByInvoiceType      []InvoiceTypeStat     `json:"by_invoice_type"` // 按发票类型分组（张数 + 金额）
	ByCategory         []InvoiceCategoryStat `json:"by_category"`     // 按用户定义分类（category 细分）分组
}

// InvoiceMonthStat 是本月发票收录看板。
type InvoiceMonthStat struct {
	Count    int     `json:"count"`
	SumTotal float64 `json:"sum_total"`
}

// InvoiceTypeStat 是单一发票类型的聚合统计。
type InvoiceTypeStat struct {
	InvoiceType string  `json:"invoice_type"`
	Count       int     `json:"count"`
	SumTotal    float64 `json:"sum_total"`
}

// InvoiceCategoryStat 是单一用户分类（category）的聚合统计；category 为空的记录归「未分类」。
type InvoiceCategoryStat struct {
	Category string  `json:"category"`
	Count    int     `json:"count"`
	SumTotal float64 `json:"sum_total"`
}
