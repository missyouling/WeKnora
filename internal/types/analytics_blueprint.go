// 智能动态数据分析引擎：蓝图表模型（第 117-A 轮）。
//
// ============================ 这张表解决什么问题 ============================
//
// 「数据分析」页面过去是**固定布局**：4 张写死的图 + 一个供应商列表，无论
// 用户切到「电费发票」还是「电话费」都长一个样。于是：
//   · 电话费（只有 1 个供应商）永远显示一个 100% 单色死环；
//   · 电费（有电量、均价）看不到量价关系；
//   · 通行费（有车牌）看不到车牌维度。
//
// 本表把「某个视角该展示什么」变成**可持久化的数据**：每个 scope
// （全局 / 一级卡片 / 子分类）对应一份蓝图，由 AI 或规则生成后落库，
// 前端按蓝图渲染。这样：
//   · 同一视角二次进入零 LLM 调用（命中缓存）；
//   · 分类字段配置变化时 `schema_hash` 变化 → 自动失效重算；
//   · 用户可 PUT 微调（改标题/换图/固定卡片）。
package types

import "time"

// AnalyticsBlueprint 是某个分析视角的可执行蓝图。
//
// 它是**受控协议**：widgets 只能取 6 种预定义 type 与 4 种 slot。
// 之所以不让 AI 自由发挥，是因为前端要按 type 精确渲染（每种 type
// 对应一套固定的图表 + 联动表），自由结构会让 117-B 无法落地。
type AnalyticsBlueprint struct {
	ScopeKey   string `json:"scope_key"`
	ScopeType  string `json:"scope_type"` // module | card | category
	Title      string `json:"title"`
	SchemaHash string `json:"schema_hash"`
	Source     string `json:"source"` // ai | rule | user
	// InsightPromptHint 给「图文报告」用的提示词锚点（描述这个视角该关注什么）。
	InsightPromptHint string `json:"insight_prompt_hint"`
	// RecommendedQuestions 3 条贴合当前视角的中文推荐分析问句（供 AI 问数入口）。
	RecommendedQuestions []string `json:"recommended_questions"`
	Widgets              []BlueprintWidget `json:"widgets"`
	// PinnedWidgets 用户「固定到当前视角」的分析卡（第 117-C 轮）。
	//
	// 与 `widgets` 的区别：widgets 是**蓝图生成的布局**（4 个受控槽位），
	// pinned 是**用户自己钉住的临时分析**（可任意条数，按 2 列网格排布）。
	// 两者共用同一套 6 种积木与同一个确定性聚合引擎，区别只在「谁决定它存在」。
	//
	// 持久化位置：`da_analytics_blueprints.pinned_widgets_json`（存WidgetSpec 数组）。
	PinnedWidgets []BlueprintWidget `json:"pinned_widgets,omitempty"`
}

// 蓝图 widget 的受控类型（6 种中台分析积木）。
const (
	WidgetTypePeriodCompare  = "period_compare"   // 分期同比并列柱 + 增幅折线
	WidgetTypeMultiSeries    = "multi_series_trend" // 多对象分期走势对比
	WidgetTypeDualAxis       = "dual_axis_metric"  // 量价/双指标双轴
	WidgetTypeDimensionRank  = "dimension_rank"    // 维度横向进度排行 + CR5
	WidgetTypeBreakdownDonut = "breakdown_donut"   // 构成环形 + 右侧排行
	WidgetTypeLinkedTable    = "linked_compare_table" // 与主图双向联动的对比表
)

// 蓝图 widget 的受控槽位（12 列栅格，严格对称）。
const (
	SlotPrimary12 = "primary_12"  // 主图通栏
	SlotTable12   = "table_12"    // 双向联动表通栏
	SlotAuxLeft6  = "aux_left_6"  // 对称辅助左半
	SlotAuxRight6 = "aux_right_6" // 对称辅助右半
)

// 蓝图来源。
const (
	BlueprintSourceAI   = "ai"
	BlueprintSourceRule = "rule"
	BlueprintSourceUser = "user"
)

// BlueprintWidget 是一个受控图表积木。
type BlueprintWidget struct {
	ID    string `json:"id"`
	Type  string `json:"type"`
	Slot  string `json:"slot"`
	Title string `json:"title"`
	// Dimension 绑定的维度键：category / seller_name / plate_no / 任意白名单自定义字段。
	Dimension string `json:"dimension,omitempty"`
	// Granularity 该图默认粒度（month/quarter/half_year/year），空则跟随请求。
	Granularity string `json:"granularity,omitempty"`
	// TopN 排行/多序列的默认对象数（默认 5）。
	TopN int `json:"top_n,omitempty"`
	// ShowMeanLine 分期图是否叠加均值参考线。
	ShowMeanLine bool `json:"show_mean_line,omitempty"`
	// ExcludeTopOption 当单一分类占比过高时提供的「剔除该分类」开关。
	ExcludeTopOption *ExcludeTopOption `json:"exclude_top_option,omitempty"`
	// DualAxis 双轴图的指标配置（左轴金额 / 右轴数量或均价）。
	DualAxis *DualAxisSpec `json:"dual_axis,omitempty"`
	// TableMode linked_compare_table 的模式：period | category | dimension_matrix。
	TableMode string `json:"table_mode,omitempty"`
	// DrillDimension 表格行内展开原始票据时使用的维度。
	DrillDimension string `json:"drill_dimension,omitempty"`
}

// ExcludeTopOption 描述「剔除占比最高的分类」开关。
type ExcludeTopOption struct {
	Category string `json:"category"`
	Label    string `json:"label"`
}

// DualAxisSpec 双轴图配置。
type DualAxisSpec struct {
	// LeftMetric 左轴指标（固定 total_amount / amount）。
	LeftMetric string `json:"left_metric"`
	// RightMetric 右轴指标：quantity（明细数量/电量）| avg_unit_price（加权均价）| count（票数）。
	RightMetric string `json:"right_metric"`
}

// AnalyticsBlueprintRecord 是 da_analytics_blueprints 的持久化行。
type AnalyticsBlueprintRecord struct {
	ID            string `gorm:"primaryKey;type:varchar(64)" json:"id"`
	TenantID      uint64 `gorm:"index:idx_da_bp_scope,unique,priority:1" json:"tenant_id"`
	KnowledgeBaseID string `gorm:"index:idx_da_bp_scope,unique,priority:2;type:varchar(64)" json:"knowledge_base_id"`
	// ScopeKey 视角键：module:all / card:invoice-card-energy / cat:电话费。
	ScopeKey string `gorm:"index:idx_da_bp_scope,unique,priority:3;type:varchar(128)" json:"scope_key"`
	// SchemaHash 基于该视角分类字段配置生成的哈希；变化即自动失效。
	SchemaHash string `gorm:"type:varchar(64)" json:"schema_hash"`
	// BlueprintJSON 蓝图正文（AnalyticsBlueprint 的 JSON）。
	BlueprintJSON string `gorm:"type:text" json:"blueprint_json"`
	// PinnedWidgetsJSON 供 117-C 固定看板使用的 widget id 列表。
	PinnedWidgetsJSON string `gorm:"type:text" json:"pinned_widgets_json"`
	Source            string `gorm:"type:varchar(16)" json:"source"`
	CreatedAt         time.Time `json:"created_at"`
	UpdatedAt         time.Time `json:"updated_at"`
}

// TableName 表名。
func (AnalyticsBlueprintRecord) TableName() string { return "da_analytics_blueprints" }
