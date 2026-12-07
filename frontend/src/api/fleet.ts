import { get, post, put, del, postUpload } from '@/utils/request'

// ---- 车辆 ----
export function listFleetVehicles() {
  return get('/api/v1/fleet/vehicles')
}
export function createFleetVehicle(payload: Record<string, unknown>) {
  return post('/api/v1/fleet/vehicles', payload)
}
export function updateFleetVehicle(id: string, payload: Record<string, unknown>) {
  return put(`/api/v1/fleet/vehicles/${id}`, payload)
}
export function deleteFleetVehicle(id: string) {
  return del(`/api/v1/fleet/vehicles/${id}`)
}
export function sortFleetVehicles(ids: string[]) {
  return put('/api/v1/fleet/vehicles/sort', { ids })
}

// ---- 驾驶员 ----
export function listFleetDrivers() {
  return get('/api/v1/fleet/drivers')
}
export function createFleetDriver(payload: Record<string, unknown>) {
  return post('/api/v1/fleet/drivers', payload)
}
export function updateFleetDriver(id: string, payload: Record<string, unknown>) {
  return put(`/api/v1/fleet/drivers/${id}`, payload)
}
export function deleteFleetDriver(id: string) {
  return del(`/api/v1/fleet/drivers/${id}`)
}
export function sortFleetDrivers(ids: string[]) {
  return put('/api/v1/fleet/drivers/sort', { ids })
}

// ---- 油卡 ----
export function listFleetFuelCards() {
  return get('/api/v1/fleet/fuel-cards')
}
export function createFleetFuelCard(payload: Record<string, unknown>) {
  return post('/api/v1/fleet/fuel-cards', payload)
}
export function updateFleetFuelCard(id: string, payload: Record<string, unknown>) {
  return put(`/api/v1/fleet/fuel-cards/${id}`, payload)
}
export function deleteFleetFuelCard(id: string) {
  return del(`/api/v1/fleet/fuel-cards/${id}`)
}

// ---- 记录 ----
// 分页查询（第 28 轮）：返回 { items, total, page, page_size }。
// q=关键词（穿透 data JSON 与车牌）、field_filters=`key:value;key:value`、
// date_from/date_to=记录日期区间。参数全可选，缺省第 1 页 20 条。
export function listFleetRecords(params: {
  type: string
  month?: string
  vehicle_id?: string
  doc_type?: string
  /** 子分类精确过滤（= 分类 name）。与 KPI 卡片数字同条件，保证行数相等。 */
  sub_category?: string
  q?: string
  field_filters?: string
  date_from?: string
  date_to?: string
  page?: number
  page_size?: number
}) {
  const query = new URLSearchParams()
  query.set('type', params.type)
  if (params.month) query.set('month', params.month)
  if (params.vehicle_id) query.set('vehicle_id', params.vehicle_id)
  if (params.doc_type) query.set('doc_type', params.doc_type)
  if (params.sub_category) query.set('sub_category', params.sub_category)
  if (params.q) query.set('q', params.q)
  if (params.field_filters) query.set('field_filters', params.field_filters)
  if (params.date_from) query.set('date_from', params.date_from)
  if (params.date_to) query.set('date_to', params.date_to)
  if (params.page) query.set('page', String(params.page))
  if (params.page_size) query.set('page_size', String(params.page_size))
  return get(`/api/v1/fleet/records?${query.toString()}`)
}

/** 记录统计（KPI 卡片：按 record_type 计数 + 金额合计）。 */
export function getFleetRecordStats(params: { types?: string; month?: string } = {}) {
  const query = new URLSearchParams()
  if (params.types) query.set('types', params.types)
  if (params.month) query.set('month', params.month)
  const qs = query.toString()
  return get(`/api/v1/fleet/records/stats${qs ? '?' + qs : ''}`)
}
export function createFleetRecord(payload: Record<string, unknown>) {
  return post('/api/v1/fleet/records', payload)
}
export function updateFleetRecord(id: string, payload: Record<string, unknown>) {
  return put(`/api/v1/fleet/records/${id}`, payload)
}
export function deleteFleetRecord(id: string) {
  return del(`/api/v1/fleet/records/${id}`)
}

// ---- 费用汇总 ----
export function getFleetSummary(params: { month: string; vehicle_id?: string }) {
  const query = new URLSearchParams()
  query.set('month', params.month)
  if (params.vehicle_id) query.set('vehicle_id', params.vehicle_id)
  return get(`/api/v1/fleet/summary?${query.toString()}`)
}

// ---- 档案分类（大项-小项）----
export function listFleetCategories(params: { scope: string }) {
  return get(`/api/v1/fleet/categories?scope=${params.scope}`)
}
export function createFleetCategory(payload: Record<string, unknown>) {
  return post('/api/v1/fleet/categories', payload)
}
export function updateFleetCategory(id: string, payload: Record<string, unknown>) {
  return put(`/api/v1/fleet/categories/${id}`, payload)
}
export function deleteFleetCategory(id: string) {
  return del(`/api/v1/fleet/categories/${id}`)
}
export function sortFleetCategories(scope: string, ids: string[]) {
  return put('/api/v1/fleet/categories/sort', { scope, ids })
}

// ---- 发票卡片（第 98 轮：动态自定义分类卡 + 胶囊分组）----
//
// 卡片复用 fleet_cert_groups(parent_scope=invoice)，胶囊 = scope=invoice 的分类行；
// 后端聚合返回「卡片 + 胶囊 + 记录数」，前端只发一个请求即可渲染整排卡片与方块标签。
export interface InvoiceCardCategory {
  id: string
  name: string
  sort_order: number
  field_count: number
  record_count: number
}
export interface InvoiceCardRow {
  id: string
  name: string
  builtin: boolean
  system: boolean
  sort_order: number
  categories: InvoiceCardCategory[]
}
export function listInvoiceCards() {
  return get('/api/v1/fleet/invoice-cards')
}
export function createInvoiceCard(payload: { name: string }) {
  return post('/api/v1/fleet/invoice-cards', payload)
}
export function updateInvoiceCard(id: string, payload: { name: string }) {
  return put(`/api/v1/fleet/invoice-cards/${id}`, payload)
}
export function deleteInvoiceCard(id: string) {
  return del(`/api/v1/fleet/invoice-cards/${id}`)
}

// ---- 证照分组 ----
export function listFleetCertGroups(params: { parent_scope: string }) {
  return get(`/api/v1/fleet/cert-groups?parent_scope=${params.parent_scope}`)
}
export function createFleetCertGroup(payload: Record<string, unknown>) {
  return post('/api/v1/fleet/cert-groups', payload)
}
export function deleteFleetCertGroup(id: string) {
  return del(`/api/v1/fleet/cert-groups/${id}`)
}

export function listFleetGroupAliases() {
  return get('/api/v1/fleet/group-alias')
}
export function upsertFleetGroupAlias(payload: Record<string, unknown>) {
  return put('/api/v1/fleet/group-alias', payload)
}

// ---- 供应商 ----
export function listFleetSuppliers() {
  return get('/api/v1/fleet/suppliers')
}
export function createFleetSupplier(payload: Record<string, unknown>) {
  return post('/api/v1/fleet/suppliers', payload)
}
export function updateFleetSupplier(id: string, payload: Record<string, unknown>) {
  return put(`/api/v1/fleet/suppliers/${id}`, payload)
}
export function deleteFleetSupplier(id: string) {
  return del(`/api/v1/fleet/suppliers/${id}`)
}

// ---- ETC 卡 ----
export function listFleetETCCards() {
  return get('/api/v1/fleet/etc-cards')
}export function createFleetETCCard(payload: Record<string, unknown>) {
  return post('/api/v1/fleet/etc-cards', payload)
}
export function updateFleetETCCard(id: string, payload: Record<string, unknown>) {
  return put(`/api/v1/fleet/etc-cards/${id}`, payload)
}
export function deleteFleetETCCard(id: string) {
  return del(`/api/v1/fleet/etc-cards/${id}`)
}

// ---- 可配置字段提取规则 ----
export interface ExtractSubFieldConfig {
  key: string
  label?: string
  data_type?: string
  width?: number
  enabled?: boolean
  desc?: string
  rule?: string
  /** 子项正则兜底：仅「单票单明细行」时回填，多行不猜归属 */
  regex?: string
}

export interface ExtractFieldConfig {
  name: string
  label?: string
  desc?: string
  type?: string
  rule?: string
  enabled: boolean
  /** 必填：开启后该字段为空会产出 error 级校验告警（不影响落库） */
  required?: boolean
  /** 正则兜底：LLM 漏抽时从原文回填（Go RE2 语法；全字段生效） */
  regex?: string
  /** 仅 type=items 时有值：明细子项口径（规则 + 正则）随字段一并持久化 */
  sub_fields?: ExtractSubFieldConfig[]
}
export function getExtractConfig(kbId: string, scope: string, certType: string) {
  const q = new URLSearchParams({ scope, cert_type: certType })
  return get(`/api/v1/knowledge-bases/${kbId}/extract-config?${q.toString()}`)
}
export function saveExtractConfig(kbId: string, payload: Record<string, unknown>) {
  return post(`/api/v1/knowledge-bases/${kbId}/extract-config`, payload)
}
export function testExtractConfig(kbId: string, payload: Record<string, unknown>, signal?: AbortSignal) {
  return post(`/api/v1/knowledge-bases/${kbId}/extract-config/test`, payload, { timeout: 120000, signal })
}

// ---- 智能配置（纯建议接口：只返回建议，绝不落库）----

/** 接口 A 返回的标准字段启用建议。 */
export interface AiSuggestStandardField {
  key: string
  label?: string
  data_type?: string
  enable: boolean
  /** 样本值。**必然是样票原文的逐字子串**（后端防幻觉校验，不命中即清空）。 */
  sample?: string
}

/** 接口 A 返回的明细子列建议（挂在 data_type=items 的字段上）。 */
export interface AiSuggestSubField {
  key: string
  label?: string
  data_type?: string
  width?: number
}

/** 接口 A 返回的新增自定义字段建议。 */
export interface AiSuggestCustomField {
  /**
   * 后端分配的唯一英文编码（^[a-z][a-z0-9_]{1,31}$），前端**只读展示**。
   * 它是字段身份：用户改中文名不影响它，落库按它索引。
   */
  key?: string
  name: string
  data_type?: string
  sample?: string
  /** fields=落动态扩展桶；remark=并入备注片段（前端按此提示用户）。 */
  store?: 'fields' | 'remark'
  remark_part?: boolean
}

/** 被后端丢弃的一条建议及原因（前端要展示，不给静默失败）。 */
export interface AiSuggestSkip {
  name: string
  reason: string
}

export interface AiSuggestFieldsResult {
  cert_type?: string
  /** 解析后的样票纯文本（≤12000 字符），前端缓存后透传给接口 B。 */
  sample_text: string
  sample_text_truncated?: boolean
  standard_fields: AiSuggestStandardField[]
  item_sub_fields: AiSuggestSubField[]
  custom_fields: AiSuggestCustomField[]
  /** 被丢弃的建议（键不在白名单、子列键形态非法、与标准键同名等）。 */
  skipped?: AiSuggestSkip[]
}

/** 接口 B 的正则护栏判定结果；非 accepted 时 regex 必为空串。 */
export type AiRegexStatus =
  | 'accepted'
  | 'rejected_not_standard'
  | 'rejected_compile'
  | 'rejected_not_unique'
  | 'rejected_no_sample'
  | 'rejected_too_broad'
  | 'rejected_empty'

export interface AiSuggestRuleValue {
  name: string
  desc?: string
  rule?: string
  required?: boolean
  regex?: string
  regex_status: AiRegexStatus
  regex_reason?: string
}

export interface AiSuggestRulesResult {
  cert_type?: string
  fields: AiSuggestRuleValue[]
  prompt_template?: string
  /** 本次是否有实质变化（1/0；前端用于提示"是否有可应用的变更"）。 */
  applied_field_count?: number
  /** 是否带了样票：未带时正则会全部按 rejected_no_sample 丢弃。 */
  sample_text_used?: boolean
}

// 第 76 轮：「用样票生成字段」全局下线，aiSuggestFields（ai-suggest-fields）入口移除。
// 正常文件上传与规则测试不受影响；规则生成仍走下面的 aiSuggestRules。

/**
 * 智能配置规则：按字段清单生成 desc/rule/required/regex + 高级 Prompt 模板。
 * overwrite=false（默认）只填空值字段，保护用户手写内容。
 */
export function aiSuggestRules(kbId: string, payload: {
  scope: string
  cert_type: string
  fields: Array<{ name: string; data_type?: string }>
  sample_text?: string
  overwrite?: boolean
}) {
  return post(`/api/v1/knowledge-bases/${kbId}/extract-config/ai-suggest-rules`, payload, { timeout: 180000 })
}

// ---- 证照提取 ----

/** 触发证照/发票提取。后端只认 cert_type（勿传 doc_type）。超时放宽到 120s。 */
export function extractFleetDocument(kbId: string, knowledgeId: string, payload: { scope?: string; cert_type?: string; record_type?: string }) {
  return post(`/api/v1/knowledge-bases/${kbId}/knowledge/${knowledgeId}/extract-fleet-document`, payload, { timeout: 120000 })
}

/** 发票提取统一入口（证照上传场景复用）。 */
export function extractBusinessDocument(kbId: string, knowledgeId: string, payload: { scope: string; cert_type?: string }) {
  return post(`/api/v1/knowledge-bases/${kbId}/knowledge/${knowledgeId}/extract-business`, payload, { timeout: 120000 })
}

// ---- 随单附件袋（第 78 轮，只存不解） ----

/** 附件元数据（不含二进制）。 */
export interface FleetAttachment {
  id: string
  record_id: string
  file_name: string
  mime_type: string
  file_size: number
  tag: string
  created_at: string
}

/** 列出某条记录的全部附件（元数据）。 */
export function listFleetRecordAttachments(recordId: string) {
  return get(`/api/v1/fleet/records/${recordId}/attachments`)
}

/**
 * 上传随单附件（多文件）。
 *
 * 铁律：该接口**只存不解** —— 后端不触发任何 OCR/LLM 解析任务。
 * 因此这里不走 `uploadKnowledgeFile`（那条链路会创建知识库文件并排队解析）。
 */
export function uploadFleetRecordAttachments(recordId: string, files: File[], tag: string) {
  const formData = new FormData()
  formData.append('tag', tag)
  for (const f of files) formData.append('files', f, f.name)
  return postUpload(`/api/v1/fleet/records/${recordId}/attachments`, formData)
}

/**
 * 附件预览地址（**无后缀路由**）。
 *
 * 为什么不能拼 `/attachments/${id}.png`：生产 VPS 的边缘 Nginx 会用静态资源正则
 * 拦掉带图片/PDF 后缀的路径，请求根本到不了后端（第 61 轮离职证明 404 的同一个坑）。
 */
export function fleetAttachmentViewUrl(id: string) {
  return `/api/v1/fleet/attachments/view?id=${encodeURIComponent(id)}`
}

export function deleteFleetAttachment(id: string) {
  return del(`/api/v1/fleet/attachments/${id}`)
}

// ---------------------------------------------------------------------------
// 第 83 轮：成本台账模板导入
// ---------------------------------------------------------------------------

/**
 * 导入成本台账原文件（multipart 透传）。
 *
 * **严禁前端按文本解析 .csv**：中石油导出的 `.csv` 实际是 `PK\x03\x04` 的 xlsx，
 * 浏览器按文本读会得到乱码。这里只负责把 File 原样 POST 上去，格式判定
 * （魔数嗅探）与解析全部由后端完成。
 *
 * @param subCategory 卡片名（加油记录 / 充电记录 / 请车记录 / 理赔记录）
 * @param mode        导入模式：append 仅追加 / merge 合并更新 / replace 全量覆盖
 */
export function importFleetCostRecords(subCategory: string, file: File, mode: string) {
  const fd = new FormData()
  fd.append('file', file)
  fd.append('sub_category', subCategory)
  fd.append('mode', mode)
  fd.append('record_type', 'fleet-cost')
  return postUpload('/api/v1/fleet/records/import', fd)
}

/** 下载某张卡片的导入模板（CSV，列 = 该卡片启用字段）。 */
export function fleetImportTemplateUrl(subCategory: string) {
  return `/api/v1/fleet/records/import-template?sub_category=${encodeURIComponent(subCategory)}`
}
