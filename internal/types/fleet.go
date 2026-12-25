package types

import "time"

// 车队管理记录类型
const (
	// 档案类（上传解析入知识库）
	FleetRecordVehicleArchive  = "vehicle-archive"  // 车辆档案（登记证书/行驶证/营运证/道路运输证/保险单/驾驶证/从业资格证）
	FleetRecordDriverArchive   = "driver-archive"   // 司机档案（驾驶证/从业资格证）
	FleetRecordMaintainArchive = "maintain-archive" // 维保管理（维修合同/维修工单/二级维护/保险单）
	// 手动/成本类
	FleetRecordTire           = "tire"            // 轮胎管理
	FleetRecordInspection     = "inspection"      // 年检管理
	FleetRecordFuelCharge     = "fuel-charge"     // 加油充电
	FleetRecordRoadToll       = "road-toll"       // 路桥费
	FleetRecordRepairCost     = "repair-cost"     // 维修保养费
	FleetRecordInsuranceClaim = "insurance-claim" // 保险理赔
	FleetRecordViolation      = "violation"       // 违章处理
	FleetRecordMaterial       = "material"        // 辅材记录（尿素、篷布等）
	FleetRecordCarRequest     = "car-request"     // 请车记录
	// 历史类型（v1 保留，新 UI 不再展示：maintain/fuel/insurance/toll）
	FleetRecordMaintain  = "maintain"  // 历史维保记录
	FleetRecordFuel      = "fuel"      // 历史加油记录
	FleetRecordInsurance = "insurance" // 历史车险记录
	FleetRecordToll      = "toll"      // 历史通行费
)

// 档案分类 scope
const (
	FleetCategoryScopeVehicle  = "vehicle"
	FleetCategoryScopeDriver   = "driver"
	FleetCategoryScopeMaintain = "maintain"
	FleetCategoryScopeInvoice  = "invoice" // 发票整体规则（无证照类型维度）
	// FleetCategoryScopeTire / Inspection / FleetCost：记录型菜单（第 28 轮）。
	//
	// 为什么必须进 fleet_categories：12 个菜单要共用一套「列/筛选/抽屉/规则」
	// 六同步派生链，而派生链的唯一数据源就是分类 subs。此前轮胎/年检/成本 7 项
	// 的字段全部硬编码在前端 TYPES / RECORD_COLS 里，改一个字段要发一次前端。
	FleetCategoryScopeTire       = "tire"       // 轮胎管理（单分类）
	FleetCategoryScopeInspection = "inspection" // 年检管理（单分类）
	FleetCategoryScopeFleetCost  = "fleet-cost" // 成本管理（7 个分类）
)

// FleetVehicle 车辆配置（历史保留）
type FleetVehicle struct {
	ID           string     `gorm:"primaryKey" json:"id"`
	TenantID     int64      `gorm:"index" json:"tenant_id"`
	PlateNo      string     `json:"plate_no"`                          // 车牌号
	VehicleType  string     `json:"vehicle_type"`                      // 车辆类型：轿车/货车/客车/皮卡/面包车/其它
	BrandModel   string     `json:"brand_model"`                       // 品牌型号
	LoadTonnage  float64    `gorm:"numeric(12,2)" json:"load_tonnage"` // 吨位
	SeatCount    int        `json:"seat_count"`                        // 座位数
	PurchaseDate string     `json:"purchase_date"`                     // 购置日期 YYYY-MM-DD
	Department   string     `json:"department"`                        // 使用部门
	Manager      string     `json:"manager"`                           // 责任人
	SortOrder    int        `json:"sort_order"`                        // 拖拽排序，越小越靠前
	Enabled      bool       `json:"enabled"`
	Remark       string     `gorm:"type:text" json:"remark"`
	CreatedAt    time.Time  `json:"created_at"`
	UpdatedAt    time.Time  `json:"updated_at"`
	DeletedAt    *time.Time `gorm:"index" json:"deleted_at"`
}

func (FleetVehicle) TableName() string { return "fleet_vehicles" }

// FleetDriver 驾驶员配置（历史保留）
type FleetDriver struct {
	ID          string     `gorm:"primaryKey" json:"id"`
	TenantID    int64      `gorm:"index" json:"tenant_id"`
	Name        string     `json:"name"`         // 姓名
	LicenseNo   string     `json:"license_no"`   // 驾驶证号
	LicenseType string     `json:"license_type"` // 准驾车型
	Phone       string     `json:"phone"`        // 联系电话
	HireDate    string     `json:"hire_date"`    // 入职日期 YYYY-MM-DD
	SortOrder   int        `json:"sort_order"`
	Enabled     bool       `json:"enabled"`
	Remark      string     `gorm:"type:text" json:"remark"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
	DeletedAt   *time.Time `gorm:"index" json:"deleted_at"`
}

func (FleetDriver) TableName() string { return "fleet_drivers" }

// FleetFuelCard 油卡配置
type FleetFuelCard struct {
	ID         string     `gorm:"primaryKey" json:"id"`
	TenantID   int64      `gorm:"index" json:"tenant_id"`
	Alias      string     `json:"alias"`                           // 油卡别名
	CardNo     string     `json:"card_no"`                         // 卡号
	CardType   string     `json:"card_type"`                       // 卡类型：主卡/副卡/子卡/绑定卡
	Brand      string     `json:"brand"`                           // 油卡品牌：中石化/中石油/壳牌/民营等
	VehicleID  string     `json:"vehicle_id"`                      // 绑定车辆
	DriverID   string     `json:"driver_id"`                       // 绑定司机
	CardStatus string     `json:"card_status"`                     // 卡状态：正常/挂失/冻结/注销/过期
	Station    string     `json:"station"`                         // 油站
	FaceValue  float64    `gorm:"numeric(18,2)" json:"face_value"` // 面额
	Balance    float64    `gorm:"numeric(18,2)" json:"balance"`    // 余额
	SortOrder  int        `json:"sort_order"`
	Enabled    bool       `json:"enabled"`
	Remark     string     `gorm:"type:text" json:"remark"`
	CreatedAt  time.Time  `json:"created_at"`
	UpdatedAt  time.Time  `json:"updated_at"`
	DeletedAt  *time.Time `gorm:"index" json:"deleted_at"`
}

func (FleetFuelCard) TableName() string { return "fleet_fuel_cards" }

// FleetRecord 车队通用记录：各类型共用一张表，
// 通用列（vehicle/date/month/amount/mileage/remark）+ data(JSONB) 存放类型专属字段；档案类使用 doc_type/file_name/doc_knowledge_id。
type FleetRecord struct {
	ID          string         `gorm:"primaryKey" json:"id"`
	TenantID    int64          `gorm:"index" json:"tenant_id"`
	RecordType  string         `gorm:"index" json:"record_type"`               // 见常量
	VehicleID   string         `gorm:"index" json:"vehicle_id"`                // 关联车辆（车牌号来源：档案解析或手动配置）
	RecordMonth string         `gorm:"index" json:"record_month"`              // YYYY-MM（筛选/汇总用）
	RecordDate  string         `json:"record_date"`                            // YYYY-MM-DD
	Amount      float64        `gorm:"numeric(18,2)" json:"amount"`            // 金额（通用列，费用清单汇总用）
	Mileage     float64        `gorm:"numeric(18,2)" json:"mileage"`           // 里程（通用列）
	Data        map[string]any `gorm:"type:jsonb;serializer:json" json:"data"` // 类型专属字段
	DocType     string         `gorm:"index" json:"doc_type"`                  // 证照类型（档案类）
	// SubCategory 子分类名（= 分类 name，如「道路运输证」「行驶证」）。
	//
	// 为什么单独成列而不是每次从 data 里推：KPI 卡片数字与列表行数必须 100% 同源
	// （第 29 轮口径）。卡片按本列聚合、列表按本列过滤，两者查同一张表同一个条件，
	// 才不会出现「卡片 2 份、点开 1 条」。旧数据本列为空，由
	// backfillFleetRecordSubCategory 从 DocType/data 归一补齐。
	SubCategory    string `gorm:"index" json:"sub_category"`
	FileName       string `json:"file_name"`        // 源文件名（档案类）
	DocKnowledgeID string `json:"doc_knowledge_id"` // 关联知识库文件 ID（档案类/发票派生，用于源文件预览与打印）
	// SourceKind / SourceRef 历史遗留列（第 28 轮引入的「发票派生」标记）。
	//
	// 第 29 轮已**取消跨库派生**：加油充电 / 路桥费改为独立手工台账，不再从发票
	// 同步。字段保留只为兼容已存在的表结构与历史行（不写、不读、不参与任何
	// 业务逻辑）；后续如确认无历史数据可再迁移删除。
	//   SourceKind: 历史上为 invoice（发票派生）| 空（手工录入）
	//   SourceRef:  历史上为 <knowledge_id>#<invoice_no>
	SourceKind string     `gorm:"index" json:"source_kind,omitempty"`
	SourceRef  string     `gorm:"index" json:"source_ref,omitempty"`
	Remark     string     `gorm:"type:text" json:"remark"`
	CreatedAt  time.Time  `json:"created_at"`
	UpdatedAt  time.Time  `json:"updated_at"`
	DeletedAt  *time.Time `gorm:"index" json:"deleted_at"`
}

func (FleetRecord) TableName() string { return "fleet_records" }

// FleetEnumOption 枚举字段（data_type=enum）的一个可选值（第 108 轮）。
//
// Enabled 用指针：存量 subs JSON 没有这个键，nil 必须视为「启用」，
// 否则一上线所有历史选项会被判为禁用而从下拉里消失。
type FleetEnumOption struct {
	Label   string `json:"label"`
	Enabled *bool  `json:"enabled,omitempty"`
}

// FleetItemSubField 明细（data_type=items 字段）的子列定义。
// Key 为业务语义键（如通行费 plate_no/travel_from；电费 spec/unit/qty/price），
// 由分类字段配置携带、随 subs JSON 透传，前端明细区按此动态渲染列与回显，
// 提取 Prompt 也按此生成 items 行的 JSON Schema。
type FleetItemSubField struct {
	Key      string `json:"key"`       // 业务语义键：name/plate_no/vehicle_type/travel_from/travel_to/amount/tax_rate/tax_amount | spec/unit/qty/price...
	Label    string `json:"label"`     // 列头显示名（项目名称/车牌号/车辆类型/通行日期起/通行日期止/金额/税率/税额）
	DataType string `json:"data_type"` // text | number | date（决定编辑控件与联动）
	Width    int    `json:"width"`     // 列宽（px）：0=按内容自适应
	// Enabled 子项启用开关。用指针：存量 subs JSON 没有这个键，
	// nil 必须视为「启用」，否则一上线所有历史明细子列会被判为禁用而消失。
	Enabled *bool `json:"enabled,omitempty"`
	// Builtin 系统内置子项：seed 下发，前端禁止删除（用户只能删自己新增的子项）。
	Builtin bool `json:"builtin,omitempty"`
	// Desc/Rule/Regex 该子项的提取口径与后置正则兜底（与主字段同构）。
	// 规则面板在「项目明细」行内展开编辑，随 extract_config.fields[items].sub_fields 持久化。
	Desc  string `json:"desc,omitempty"`
	Rule  string `json:"rule,omitempty"`
	Regex string `json:"regex,omitempty"`
}

// IsEnabled 子项是否启用：历史数据没有 enabled 键 → 视为启用。
func (s FleetItemSubField) IsEnabled() bool { return s.Enabled == nil || *s.Enabled }

// FleetCategorySub 档案分类小项（大项=分类行，小项=解析提取的字段，可启/禁用）
type FleetCategorySub struct {
	Name      string `json:"name"`
	Label     string `json:"label,omitempty"` // 自定义中文表头；空=前端按内置字典显示（Name 仍是契约身份）
	Enabled   bool   `json:"enabled"`
	IsDefault bool   `json:"is_default"` // 字段筛选器「重置」时默认勾选
	DataType  string `json:"data_type"`  // text | textarea | number | date | array | items（影响提取骨架与编辑控件）
	Width     int    `json:"width"`      // 列表列宽（px）：0=按内容自适应；>0=固定宽度，前端按 min/max 兜底
	// Builtin 系统内置字段：提取/列表/筛选器/六同步按名取用，允许改文案与宽度但禁止删除。
	// 新建发票分类时由 invoiceDefaultStandardSubs 全量置 true；存量分类由 ensureInvoiceSystemFields
	// 与前端「标准键字典」双重兜底，避免用户删掉 invoiceNo 后整条链路静默失效。
	Builtin bool `json:"builtin,omitempty"`
	// SubFields 明细子列定义（仅 data_type=items 时使用）；随 subs JSONB 一并持久化。
	SubFields []FleetItemSubField `json:"sub_fields,omitempty"`
	// EnumOptions 枚举可选值（仅 data_type=enum 时使用，第 108 轮）。
	//
	// 与 SubFields 同一条持久化通道（subs JSONB），因此重启、迁移、导出导入都不会丢。
	// 不按 DataType 门控读取：用户把类型改回 text 再切回 enum 时选项要能原样恢复，
	// 门控会在中间那次保存里把配置抹掉。
	EnumOptions []FleetEnumOption `json:"enum_options,omitempty"`
	// EnumMultiple 是否多选（仅 data_type=enum 有意义）。false 为单选。
	// omitempty 保证普通字段的序列化形态与新增前逐字节一致。
	EnumMultiple bool `json:"enum_multiple,omitempty"`
	// Filterable 是否出现在**筛选栏**（第 29 轮）。
	//
	// 语义与 IsDefault（列表默认显示）完全独立：一个分类可能有 20 个字段，
	// 全塞进筛选栏会占满 4 行（真机实测 29 个输入框）。默认口径是「每个分类
	// 最多 2~3 个高频字段可筛」，其余默认 false，用户在「设置 → 字段定义」
	// 里手动开启。空值（旧数据）按字段名白名单兜底，见 fleetColumns.filterableOf。
	Filterable bool `json:"filterable,omitempty"`
	// Group 字段所属业务分组（仅能耗类 scope 使用；空 = 主分组/未分组）。
	//
	// 为什么需要它：市电账单一个分类下挂着 12 个费用分项（账单概况 / 市场化购电费 /
	// 上网环节线损费 / 输配电量电费 / …），共 79+ 个字段。中台 subs 原先是扁平数组，
	// 12 个分项的字段会挤成一张 80 行的表，主列表表头也会被子表字段淹没。
	//
	// 兼容铁律：**空值即旧行为**。发票/合同/制度/通知公告四个 scope 不写这个键，
	// 六同步派生（buildColumnsFromSubs / buildDrawerFieldsFromSubs）与改造前逐字节一致。
	Group string `json:"group,omitempty"`
	// GroupLabel 分组中文名（仅用于展示；空则按 group 键的字典值显示）。
	GroupLabel string `json:"group_label,omitempty"`
	// RefSource / SourceModule 跨**视图**引用来源（第 69 轮）。
	//
	// 与 Source 的区别：Source 表示「取值来自另一个分类的字段」（费用清单/劳动合同的
	// 花名册引用），取值会走 source.field；RefSource 表示「本字段只是在另一个视图里
	// 也有一份同名配置」，数据仍是同一张主档（花名册离职胶囊里的在职字段）。
	//
	// 为什么不能复用 Source：设置面板按 `sub.Source != nil` 判只读，离职人员
	// 的在职字段必须可编辑（手机号/地址离职后仍要维护）；而导入模板只需要
	// 「不出现引用列」，两者用 RefSource 区分。
	RefSource    string `json:"ref_source,omitempty"`
	SourceModule string `json:"source_module,omitempty"`
	// Source 跨分类字段引用（仅「费用清单」）。
	//
	// 费用清单是综合汇总列表，自身没有存储：每个字段都是对其它分类（市电账单 /
	// 光伏账单 / 电费核算 / 水费核算 / 气费核算）某个字段的**引用**。
	// 空值 = 内置派生列（由列表自身核算逻辑算出来），保持与改造前完全一致。
	Source *FleetCategorySubSource `json:"source,omitempty"`
}

// FleetCategorySubSource 引用字段的来源描述。
type FleetCategorySubSource struct {
	Category string `json:"category"`
	Field    string `json:"field"`
	// Scope 来源分类所属的 scope（第 114 轮）。
	//
	// 发票模块内存在两个 scope：`invoice`（业务分类）与 `invoice-history`（历史记录）。
	// 「历史记录」在不同模块里是同名分类，只靠 category 无法判断来源，取值时会
	// 在业务分类里找一个叫「历史记录」的桶而落空 —— 表现为引用列整列为空。
	// 空值 = 旧数据（默认按 invoice 处理）。
	Scope string `json:"scope,omitempty"`
	// Mode: field=普通字段；fee_row=市电账单的费用组成行（按名称匹配）
	Mode string `json:"mode,omitempty"`
	// Group / GroupLabel 来源字段在**原分类里所属的业务分组**。
	//
	// 为什么必须持久化：市电账单有 8 个分组共用同一批列名
	// （qty/rate/fee 在 市场化购电费 / 输配电量电费 / 系统运行费 … 各存一份，
	// 「计费电量」在 7 个分组里各有一条）。若 source 只记 category+field，
	//   · 候选下拉里 8 条同名项无法区分（用户不知道引用的是哪一组）；
	//   · 取值时也定位不到分组，只能全表求和，金额被放大成天文数字。
	// 空值 = 旧数据（未带分组），取值退化为「全分类同名求和」的旧口径。
	Group      string `json:"group,omitempty"`
	GroupLabel string `json:"group_label,omitempty"`
	// Label 来源字段在**原分类里的原始名称**（用户可能已在费用清单里改名，
	// 保留原名才能在悬浮/抽屉里回溯「这条数据到底取自哪个字段」）。
	Label string `json:"label,omitempty"`
	// Members 大类汇总字段的下属字段名（仅 mode=fee_group）。
	//
	// 费用清单的租户分组有十几个市电分项，全平铺会让表头长到 31 列。产品口径是
	// 「主表头只留大类、点 +/− 展开细项」，于是大类本身也是一条 sub（mode=fee_group），
	// 它把成员字段折叠进自己名下：成员仍在 subs 里（保留启用/顺序/宽度），
	// 但**不再各自出列**。空值 = 普通字段，与改造前完全一致。
	Members []string `json:"members,omitempty"`
}

// FleetCategory 档案分类配置：scope=vehicle|driver|maintain
type FleetCategory struct {
	ID         string             `gorm:"primaryKey" json:"id"`
	TenantID   int64              `gorm:"index" json:"tenant_id"`
	Scope      string             `gorm:"index" json:"scope"`
	GroupID    string             `gorm:"index" json:"group_id"`    // 自定义证照分组 id（fleet_cert_groups.id）；内置分组为空
	BuiltinKey string             `gorm:"index" json:"builtin_key"` // 内置分类锚点（原始名）；非空=内置分类，可改名不可删除
	Name       string             `json:"name"`                     // 大项：如“行驶证”“驾驶证”
	Subs       []FleetCategorySub `gorm:"type:jsonb;serializer:json" json:"subs"`
	// AccountingPeriodPrevMonth 第 117-B12.3 轮：发票分类的「所属期取上月」开关。
	// false（默认）= 所属期默认取开票当月；true = 默认取开票上一月。
	// 仅 scope=invoice 业务分类使用；其余 scope 恒为 false。
	AccountingPeriodPrevMonth bool `gorm:"column:accounting_period_prev_month;not null;default:false" json:"accounting_period_prev_month"`
	SortOrder  int                `json:"sort_order"`
	Enabled    bool               `json:"enabled"`
	CreatedAt  time.Time          `json:"created_at"`
	UpdatedAt  time.Time          `json:"updated_at"`
	DeletedAt  *time.Time         `gorm:"index" json:"deleted_at"`
}

func (FleetCategory) TableName() string { return "fleet_categories" }

// FleetCertGroup 证照自定义分组（公司证照/司机证照内置，用户可新增自定义分组）
type FleetCertGroup struct {
	ID          string     `gorm:"primaryKey" json:"id"`
	TenantID    int64      `gorm:"index" json:"tenant_id"`
	ParentScope string     `gorm:"index" json:"parent_scope"` // 归属：vehicle/driver/maintain
	Name        string     `json:"name"`
	SortOrder   int        `json:"sort_order"`
	Builtin     bool       `json:"builtin"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
	DeletedAt   *time.Time `gorm:"index" json:"deleted_at"`
}

func (FleetCertGroup) TableName() string { return "fleet_cert_groups" }

// FleetGroupAlias 内置分组显示别名（纯展示层，不影响数据关联）
type FleetGroupAlias struct {
	ID        string    `gorm:"primaryKey" json:"id"`
	TenantID  int64     `gorm:"index:uk_group_alias,unique" json:"tenant_id"`
	Scope     string    `gorm:"index:uk_group_alias,unique" json:"scope"`
	GroupKey  string    `gorm:"index:uk_group_alias,unique" json:"group_key"`
	Name      string    `json:"name"`
	UpdatedAt time.Time `json:"updated_at"`
}

func (FleetGroupAlias) TableName() string { return "fleet_group_aliases" }

// FleetSupplier 供应商
type FleetSupplier struct {
	ID                string     `gorm:"primaryKey" json:"id"`
	TenantID          int64      `gorm:"index" json:"tenant_id"`
	Name              string     `json:"name"`                             // 供应商名称
	SupplierType      string     `json:"supplier_type"`                    // 类型：维修厂/配件商/轮胎商/油品商/保险公司/年检代办/洗车/救援/租赁等
	Qualification     string     `json:"qualification"`                    // 资质等级：一类维修/二类维修
	CreditCode        string     `json:"credit_code"`                      // 统一社会信用代码
	LegalPerson       string     `json:"legal_person"`                     // 法定代表人
	Contact           string     `json:"contact"`                          // 联系人
	Phone             string     `json:"phone"`                            // 联系电话
	Address           string     `json:"address"`                          // 联系地址
	CooperationStatus string     `json:"cooperation_status"`               // 合作状态：潜在/合作中/暂停/终止
	CoopStartDate     string     `json:"coop_start_date"`                  // 合作开始日期
	SettleMethod      string     `json:"settle_method"`                    // 结算方式：月结/现结/季度结
	TaxRate           string     `gorm:"type:varchar(20)" json:"tax_rate"` // 税率（如 13% 或 0.13）
	InvoiceType       string     `json:"invoice_type"`                     // 发票类型：增值税专票/普票
	Status            string     `json:"status"`                           // 供应商状态：正常/停用/黑名单
	Enabled           bool       `json:"enabled"`
	SortOrder         int        `json:"sort_order"`
	Remark            string     `gorm:"type:text" json:"remark"`
	CreatedAt         time.Time  `json:"created_at"`
	UpdatedAt         time.Time  `json:"updated_at"`
	DeletedAt         *time.Time `gorm:"index" json:"deleted_at"`
}

func (FleetSupplier) TableName() string { return "fleet_suppliers" }

// FleetETCCard ETC 卡
type FleetETCCard struct {
	ID         string     `gorm:"primaryKey" json:"id"`
	TenantID   int64      `gorm:"index" json:"tenant_id"`
	Alias      string     `json:"alias"`       // 别名
	CardNo     string     `json:"card_no"`     // ETC卡号
	CardType   string     `json:"card_type"`   // 卡类型
	Issuer     string     `json:"issuer"`      // 发卡方
	Bank       string     `json:"bank"`        // 开户行
	OpenDate   string     `json:"open_date"`   // 开户日期
	ExpireDate string     `json:"expire_date"` // 有效期
	VehicleID  string     `json:"vehicle_id"`  // 车牌号
	CardStatus string     `json:"card_status"` // 卡状态
	SortOrder  int        `json:"sort_order"`
	Enabled    bool       `json:"enabled"`
	Remark     string     `gorm:"type:text" json:"remark"`
	CreatedAt  time.Time  `json:"created_at"`
	UpdatedAt  time.Time  `json:"updated_at"`
	DeletedAt  *time.Time `gorm:"index" json:"deleted_at"`
}

func (FleetETCCard) TableName() string { return "fleet_etc_cards" }
