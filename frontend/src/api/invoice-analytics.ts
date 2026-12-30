/**
 * 智能动态数据分析 v2 接口（第 117-B 轮）。
 *
 * ============================ 为什么单独一个文件 ============================
 *
 * 五个 v2 接口的请求/响应字段完全对应后端 `invoice_analytics_v2.go` +
 * `invoice_analytics_v2_engine.go` 的 JSON tag，写成 TypeScript 类型后，
 * 前端任何字段拼错都会在 `type-check` 阶段暴露 —— 比「运行时拿到 undefined
 * 再画出一片空白」便宜得多。
 *
 * 与既有 `GET /invoices/analytics`（第 116 轮）**并存**：旧接口继续服务
 * `InvoiceHistoryPanel` 等既有入口，本文件只承载 117-B 之后的新页面。
 *
 * 字段来源（逐个对照后端，禁止凭感觉起名）：
 *   · scopes      → `AnalyticsScopeTree` / `AnalyticsScope`（v2_scopes.go）
 *   · blueprint   → `types.AnalyticsBlueprint` / `BlueprintWidget`（types/analytics_blueprint.go）
 *   · query       → `AnalyticsQueryRequest` / `AnalyticsQueryResult`（v2_engine.go）
 *   · drill       → `AnalyticsDrillRecord`（v2_drill_report.go）
 *   · report      → `AnalyticsReportRequest` / `AnalyticsReportResult`（v2_drill_report.go）
 *
 * 视角键（`scope_key`）由后端 `/scopes` 下发，前端只透传、不自造：
 *   · `module:all`   —— 全局总览
 *   · `card:{id}`    —— 一级卡片（该卡下全部子分类的 IN 过滤）
 *   
 *   · `cat:{name}`   —— 单个分类（含用户新建的自定义分类）
 */
import { get, post, put } from '@/utils/request'

// ---------------------------------------------------------------------------
// 枚举与基础类型
// ---------------------------------------------------------------------------

/** 统计粒度（后端 `normalizeGranularity` 接受的原值）。 */
export type AnalyticsGranularity = 'month' | 'quarter' | 'half_year' | 'year'

/** 金额口径：total=价税合计，amount=不含税金额。 */
export type AnalyticsBasis = 'total' | 'amount'

/** 12 列栅格的 4 个对称槽位。 */
export type BlueprintSlot = 'primary_12' | 'table_12' | 'aux_left_6' | 'aux_right_6'

/** 6 种受控积木类型（第 117-B12.7 轮：dual_axis_metric 下线，替换为 cumulative_compare）。 */
export type BlueprintWidgetType =
  | 'period_compare'
  | 'multi_series_trend'
  | 'cumulative_compare'
  | 'dimension_rank'
  | 'breakdown_donut'
  | 'linked_compare_table'

/** 视角节点。 */
export interface AnalyticsScopeNode {
  key: string
  type: 'module' | 'card' | 'category'
  label: string
  category?: string
  card_id?: string
  total_amount: number
  invoice_count: number
  /** 占全局金额比例（0~1）。 */
  ratio: number
  children?: AnalyticsScopeNode[]
}

/** `GET /invoices/analytics/scopes` 响应体。 */
export interface AnalyticsScopeTree {
  year: number
  basis: string
  total: number
  count: number
  /**
   * 库内真实有发票数据的年份（降序）。
   *
   * 第 117-B4 轮新增：年份下拉必须只用它，不能写死「今年 + 前 5 年」——
   * 否则用户能选到没有数据的年份，选完看到一屏空图。
   */
  available_years?: number[]
  scopes: AnalyticsScopeNode[]
}

/** 「剔除占比最高的分类」开关。 */
export interface ExcludeTopOption {
  category: string
  label: string
}

/** 蓝图里的一个积木。 */
export interface BlueprintWidget {
  id: string
  type: BlueprintWidgetType
  slot: BlueprintSlot
  title: string
  dimension?: string
  granularity?: AnalyticsGranularity
  top_n?: number
  show_mean_line?: boolean
  exclude_top_option?: ExcludeTopOption
  table_mode?: 'period' | 'category' | 'dimension_matrix'
  drill_dimension?: string
}

/** 某个视角的可执行蓝图。 */
export interface AnalyticsBlueprint {
  scope_key: string
  scope_type: 'module' | 'card' | 'category'
  title: string
  schema_hash: string
  source: 'ai' | 'rule' | 'user'
  insight_prompt_hint: string
  recommended_questions: string[]
  widgets: BlueprintWidget[]
  /**
   * 用户「固定到当前视角」的分析卡（第 117-C 轮）。
   *
   * 与 `widgets` 的区别：widgets 是蓝图布局（4 个受控槽位），
   * pinned 是用户自己钉住的临时分析（任意条数、2 列网格），
   * 两者共用同一套积木与同一个库内聚合引擎。
   */
  pinned_widgets?: BlueprintWidget[]
}

/** 64px 紧凑指标条。 */
export interface AnalyticsMetricStrip {
  total_amount: number
  amount: number
  tax: number
  effective_tax_rate: number | null
  taxable_ratio: number | null
  invoice_count: number
  file_count: number
  avg_amount: number | null
  yoy_pct: number | null
  mom_pct: number | null
  exception_count: number
}

/** 排行 / 构成的一项。 */
export interface AnalyticsRankItem {
  name: string
  label?: string
  amount: number
  count: number
  /** 百分比（0~100，后端已乘 100）。 */
  ratio: number
  yoy_pct?: number | null
  row_key?: string
}

/** 联动表的一行。 */
export interface AnalyticsTableRow {
  row_key: string
  period_key?: string
  dimension_value?: string
  label: string
  current: number
  previous: number
  diff: number
  yoy_pct: number | null
  mom_pct: number | null
  count: number
  /** 本行金额占当前视角总计的百分比（0~100，后端算，前端不重算）。 */
  share_pct?: number
  /** 动态拆分列的行内取值（与 breakdown_columns 同序）。 */
  cells?: AnalyticsTableCell[]
}

/** 动态拆分列的一个格子。 */
export interface AnalyticsTableCell {
  value: number
  /** 该格占**本行**金额的百分比（0~100）。 */
  share_pct: number
  count: number
}

/** 动态拆分列的声明。 */
export interface AnalyticsTableColumn {
  key: string
  label: string
  /** card=一级卡片 / category=子分类 / plate=车牌。 */
  kind: string
}

/** 一条多序列折线。 */
export interface AnalyticsSeries {
  name: string
  values: number[]
}

/** 单个积木的聚合结果（宽结构，按 type 取字段）。 */
export interface AnalyticsWidgetData {
  id: string
  type: BlueprintWidgetType
  labels?: string[]
  current?: number[]
  previous?: number[]
  yoy_pct?: (number | null)[]
  mom_pct?: (number | null)[]
  mean_value?: number | null
  series?: AnalyticsSeries[]
  /** 年度累计支出对比（第 117-B12.7 轮）：未来空期为 null（折线自然断开）。 */
  cum_current?: (number | null)[]
  cum_previous?: (number | null)[]
  cum_delta?: (number | null)[]
  cum_yoy_pct?: (number | null)[]
  rank_items?: AnalyticsRankItem[]
  cr5_ratio?: number | null
  breakdown?: AnalyticsRankItem[]
  table_rows?: AnalyticsTableRow[]
  table_total?: AnalyticsTableRow
  /**
   * 动态拆分列的声明（第 117-B4 轮）。
   *
   * 只有 `period` 模式的联动表会带它：全局视角拆一级卡片、多子分类卡拆子分类、
   * 通行费拆车牌。前端按它渲染中间那组列，`AnalyticsTableRow.cells` 按同一下标取值。
   */
  breakdown_columns?: AnalyticsTableColumn[]
  /**
   * 分类模式下的期间列名（按月 1~12 / 按季 Q1~Q4 / 半年 H1~H2 / 按年）。
   *
   * 与 `breakdown_columns` 互斥：有拆分列时不叠加期间列，否则表格横向无限长。
   */
  period_columns?: string[]
}

/** 异常条目（4 类共用）。 */
export interface AnalyticsExceptionItem {
  kind: 'extract_failed' | 'duplicate' | 'missing_fields' | 'monthly_spike' | string
  knowledge_id: string
  title: string
  invoice_no?: string
  category?: string
  reason: string
  date?: string
}

/** 4 类异常计数。 */
export interface AnalyticsExceptionCounts {
  extract_failed: number
  duplicate: number
  missing_fields: number
  monthly_spike: number
  total: number
}

/** `POST /invoices/analytics/query` 请求体。 */
export interface AnalyticsQueryBody {
  scope_key: string
  granularity: AnalyticsGranularity
  year: number
  compare_prev_year: boolean
  basis: AnalyticsBasis
  exclude_categories: string[]
  widgets_override?: BlueprintWidget[]
}

/** `POST /invoices/analytics/query` 响应体。 */
export interface AnalyticsQueryResult {
  scope_key: string
  granularity: AnalyticsGranularity
  year: number
  basis: AnalyticsBasis
  metric_strip: AnalyticsMetricStrip
  widgets_data: AnalyticsWidgetData[]
  exceptions: AnalyticsExceptionItem[]
  exception_counts: AnalyticsExceptionCounts
}

/** 下钻明细（紧凑投影）。 */
export interface AnalyticsDrillRecord {
  knowledge_id: string
  title: string
  invoice_no: string
  invoice_date: string
  category: string
  seller_name: string
  seller_short: string
  amount?: number
  tax: number
  total_amount: number
  plate_no?: string
  tags?: string[]
}

/** 报告的确定性数字底座。 */
export interface AnalyticsReportSummary {
  scope_label: string
  year: number
  granularity: string
  total_amount: number
  amount: number
  tax: number
  invoice_count: number
  yoy_pct: number | null
  mom_pct: number | null
  top_category: string
  top_category_ratio: number
  top_seller: string
  cr5_ratio: number | null
  peak_month: string
  peak_month_amount: number
  exception_count: number
  series_labels: string[]
  series_values: number[]
}

/** `display_mode=table` 时的明细表（第 117-B5 轮）。 */
export interface AnalyticsAskTable {
  columns: string[]
  rows: string[][]
  /** 合计行（与 columns 同序）。 */
  total_row: string[]
}

/** `POST /invoices/analytics/ask` 响应体（AI 问数）。 */
export interface AnalyticsAskResult {
  question: string
  suggested_title: string
  /** 1–2 句基于精确数值的中文结论（可能来自 LLM 组织，数字一定来自库内聚合）。 */
  answer_summary: string
  /** ai=模型规划了积木，rule=确定性解析/规则兜底，guard=无关输入被拦截。 */
  source: 'ai' | 'rule' | 'guard'
  /**
   * 回答形态（第 117-B5 轮）：
   *  · text  —— 只给结论（用户问「多少 / 合计」）；
   *  · table —— 结论 + 明细表（用户问「列出 / 清单」）；
   *  · chart —— 结论 + 图表（用户问「走势 / 占比 / 排行」）。
   *
   * 缺省视为 chart（兼容没有该字段的旧响应）。
   */
  display_mode?: 'text' | 'table' | 'chart'
  /**
   * 问题是否与发票分析相关。
   *
   * false 时 `widget_spec` 为 null、`widget_data` 为 null —— 前端**不得画图**，
   * 只展示 `answer_summary` 里的引导提示。
   */
  supported?: boolean
  widget_spec: BlueprintWidget | null
  widget_data: AnalyticsWidgetData | null
  /** 仅 display_mode=table 时非空。 */
  table_data?: AnalyticsAskTable
}

/** `POST /invoices/analytics/report-summary` 响应体。 */
export interface AnalyticsReportResult {
  summary: AnalyticsReportSummary
  conclusions: string[]
  /** llm=AI 生成，rule=规则模板（前端显示角标）。 */
  source: 'llm' | 'rule'
}

// ---------------------------------------------------------------------------
// 响应解包
// ---------------------------------------------------------------------------

/**
 * 统一解包 `{ success, data }`。
 *
 * 后端全部 v2 接口都包一层 `{success:true,data:...}`，而请求拦截器在不同
 * 版本里可能已剥一层。两种形态都接受，避免某次封装调整后整页拿到 undefined。
 */
function unwrap<T>(res: any): T {
  const body = res && typeof res === 'object' && 'data' in res ? res.data : res
  return body as T
}

// ---------------------------------------------------------------------------
// 接口封装
// ---------------------------------------------------------------------------

/** 视角导航树（含每级金额/张数/占比）。 */
export async function getAnalyticsScopes(
  kbId: string,
  params: { year?: number; basis?: AnalyticsBasis } = {},
): Promise<AnalyticsScopeTree> {
  const qs = new URLSearchParams()
  if (params.year) qs.append('year', String(params.year))
  if (params.basis) qs.append('basis', params.basis)
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return unwrap<AnalyticsScopeTree>(
    await get(`/api/v1/knowledge-bases/${kbId}/invoices/analytics/scopes${suffix}`),
  )
}

/** 取某视角蓝图（缓存优先）。 */
export async function getAnalyticsBlueprint(
  kbId: string,
  params: { scopeKey: string; year?: number },
): Promise<AnalyticsBlueprint> {
  const qs = new URLSearchParams()
  qs.append('scope_key', params.scopeKey)
  if (params.year) qs.append('year', String(params.year))
  return unwrap<AnalyticsBlueprint>(
    await get(`/api/v1/knowledge-bases/${kbId}/invoices/analytics/blueprint?${qs.toString()}`),
  )
}

/** 强制重算蓝图（AI 重新规划）。 */
export async function regenerateAnalyticsBlueprint(
  kbId: string,
  body: { scope_key: string; year?: number; hint?: string },
): Promise<AnalyticsBlueprint> {
  return unwrap<AnalyticsBlueprint>(
    await post(`/api/v1/knowledge-bases/${kbId}/invoices/analytics/blueprint/regenerate`, body),
  )
}

/** 动态聚合查询（100% 库内）。 */
export async function queryAnalytics(
  kbId: string,
  body: AnalyticsQueryBody,
): Promise<AnalyticsQueryResult> {
  return unwrap<AnalyticsQueryResult>(
    await post(`/api/v1/knowledge-bases/${kbId}/invoices/analytics/query`, body),
  )
}

/** 联动表行内展开：按期间 / 维度回取原始票据。 */
export async function getAnalyticsDrillRecords(
  kbId: string,
  params: {
    scopeKey: string
    granularity: AnalyticsGranularity
    year?: number
    periodKey?: string
    dimension?: string
    dimensionValue?: string
    excludeCategories?: string[]
    limit?: number
  },
): Promise<AnalyticsDrillRecord[]> {
  const qs = new URLSearchParams()
  qs.append('scope_key', params.scopeKey)
  qs.append('granularity', params.granularity)
  if (params.year) qs.append('year', String(params.year))
  if (params.periodKey) qs.append('period_key', params.periodKey)
  if (params.dimension) qs.append('dimension', params.dimension)
  if (params.dimensionValue) qs.append('dimension_value', params.dimensionValue)
  if (params.excludeCategories?.length) {
    qs.append('exclude_categories', params.excludeCategories.join(','))
  }
  if (params.limit) qs.append('limit', String(params.limit))
  const res = unwrap<AnalyticsDrillRecord[] | null>(
    await get(`/api/v1/knowledge-bases/${kbId}/invoices/analytics/drill-records?${qs.toString()}`),
  )
  return Array.isArray(res) ? res : []
}

/** AI 问数：自然语言 → 受约束积木 → 库内聚合 → 中文结论。 */
export async function askAnalytics(
  kbId: string,
  body: {
    scope_key: string
    question: string
    granularity: AnalyticsGranularity
    year: number
    basis: AnalyticsBasis
    exclude_categories?: string[]
  },
): Promise<AnalyticsAskResult> {
  return unwrap<AnalyticsAskResult>(
    await post(`/api/v1/knowledge-bases/${kbId}/invoices/analytics/ask`, body),
  )
}

/**
 * 保存蓝图 / 固定卡片（PUT /analytics/blueprint）。
 *
 * `pinned_widgets` 传**完整 spec**（不是 id）：前端渲染固定卡片需要
 * 类型/维度/标题，只有 id 无法重建图表。
 */
export async function updateAnalyticsBlueprint(
  kbId: string,
  body: {
    scope_key: string
    year: number
    blueprint: AnalyticsBlueprint
    pinned_widgets: BlueprintWidget[]
  },
): Promise<AnalyticsBlueprint> {
  return unwrap<AnalyticsBlueprint>(
    await put(`/api/v1/knowledge-bases/${kbId}/invoices/analytics/blueprint`, body),
  )
}

/** 图文报告中文结论（LLM 优先，规则兜底）。 */
export async function getAnalyticsReportSummary(
  kbId: string,
  body: {
    scope_key: string
    granularity: AnalyticsGranularity
    year: number
    basis: AnalyticsBasis
  },
): Promise<AnalyticsReportResult> {
  return unwrap<AnalyticsReportResult>(
    await post(`/api/v1/knowledge-bases/${kbId}/invoices/analytics/report-summary`, body),
  )
}

// ---------------------------------------------------------------------------
// 展示辅助（纯函数，供组件与单测共用）
// ---------------------------------------------------------------------------

/** 粒度中文名。 */
export function granularityLabel(g: AnalyticsGranularity): string {
  switch (g) {
    case 'quarter':
      return '按季'
    case 'half_year':
      return '半年'
    case 'year':
      return '按年'
    default:
      return '按月'
  }
}

/** 积木类型中文名（蓝图抽屉里用）。 */
export function widgetTypeLabel(t: string): string {
  const map: Record<string, string> = {
    period_compare: '分期同比',
    multi_series_trend: '多对象走势',
    cumulative_compare: '年度累计对比',
    dimension_rank: '维度排行',
    breakdown_donut: '构成环形',
    linked_compare_table: '联动对比表',
  }
  return map[t] || t
}

/** 蓝图来源中文名。 */
export function blueprintSourceLabel(s: string): string {
  const map: Record<string, string> = { ai: 'AI 规划', rule: '规则生成', user: '人工微调' }
  return map[s] || '规则生成'
}