import { get, post, put, del, postUpload, getDown } from "../../utils/request";
import type { KnowledgeProcessOverrides } from '@/types/knowledgeProcess';
import type { AuditLog, AuditOutcome, ListAuditLogResponse } from '@/api/tenant/audit-log';
import { buildListKnowledgeFilesQuery } from './knowledgeFileListQuery';
import { withKnowledgeReadContext, type KnowledgeReadOptions } from './knowledgeReadOptions';
export type { KnowledgeReadOptions } from './knowledgeReadOptions';

export { buildListKnowledgeFilesQuery } from './knowledgeFileListQuery';

export type KnowledgeBaseActivity = AuditLog;

export interface ListKnowledgeBaseActivityParams {
  after_id?: number;
  limit?: number;
  action?: string;
  outcome?: AuditOutcome;
  actor?: string;
}

export async function listKnowledgeBaseActivity(
  id: string,
  params: ListKnowledgeBaseActivityParams = {},
): Promise<ListAuditLogResponse> {
  const query = new URLSearchParams();
  if (params.after_id) query.set('after_id', String(params.after_id));
  if (params.limit) query.set('limit', String(params.limit));
  if (params.action) query.set('action', params.action);
  if (params.outcome) query.set('outcome', params.outcome);
  if (params.actor) query.set('actor', params.actor);
  const qs = query.toString();
  return (await get(`/api/v1/knowledge-bases/${id}/activity${qs ? `?${qs}` : ''}`)) as unknown as ListAuditLogResponse;
}

// 知识库管理 API（列表、创建、获取、更新、删除、复制）
export function listKnowledgeBases(params?: {
  agent_id?: string;
  agent_source_tenant_id?: string;
  /**
   * Optional creator filter. Server-side semantics:
   *   - "mine"   → only KBs whose creator_id matches the caller
   *   - "others" → only KBs created by someone else in this tenant
   *   - omitted/"all" → no filter
   * KBs predating the RBAC backfill (creator_id="") never match
   * mine/others — they fall out of both views by design.
   */
  creator?: 'all' | 'mine' | 'others';
}) {
  const query = new URLSearchParams();
  if (params?.agent_id) query.set('agent_id', params.agent_id);
  if (params?.agent_source_tenant_id) query.set('agent_source_tenant_id', params.agent_source_tenant_id);
  if (params?.creator && params.creator !== 'all') query.set('creator', params.creator);
  const qs = query.toString();
  return get(qs ? `/api/v1/knowledge-bases?${qs}` : '/api/v1/knowledge-bases');
}

// Read-only vector-store binding metadata enriched onto every KB
// response (list, create, get, update, pin). Source carries where the
// binding points; status reports whether that target is currently
// reachable by the server.
//
//   - source 'env'    → KB uses the tenant's env-configured store
//                       (RETRIEVE_DRIVER). vector_store_id is null and
//                       vector_store_name is the localized "System
//                       default" label; vector_store_engine_type still
//                       reports the underlying engine (e.g. "postgres").
//   - source 'user'   → KB is bound to a tenant-owned VectorStore.
//                       vector_store_id / name / engine_type are real.
//   - source 'shared' → KB belongs to a different tenant and is
//                       readable via cross-organization sharing. The
//                       server strips vector_store_id and engine_type
//                       to avoid leaking the owner tenant's store
//                       inventory; only this source marker arrives.
//   - status 'unavailable' → the binding cannot be reached right now
//                       (deleted row, registry miss, transient infra
//                       failure). Operators recover via the global
//                       Vector Stores settings page.
// ---------------------------------------------------------------------------
// Image attribute observation (route 3). Mirrors backend types in
// internal/types/image_attrs.go. The backend registry is the single source of
// truth; the frontend fetches it from GET /image-attrs/schema and renders the
// attribute panel dynamically. The types/constants below mirror the v1 shape
// so the UI still compiles and can render a fallback before the schema loads.
// ---------------------------------------------------------------------------

// One allowed value of an image attribute.
//
// Display text is split for the same reasons the gallery splits it: `label` is
// what fits on a checkbox or a table cell, `description` is the sentence that
// explains the value where there is room. `value` stays the raw machine value.
export interface ImageAttrValue {
  value: string;
  label: string;
  description?: string;
}

// One observable image attribute, as returned by the schema endpoint. The
// registry is authoritative for both the behaviour and the wording: label,
// description and the per-value texts are what the settings panel shows to an
// operator who does not read identifiers like "contain.text".
export interface ImageAttrSpec {
  name: string;
  type: 'extent' | 'presence';
  values?: ImageAttrValue[];
  question: string;
  label: string;
  description?: string;
  consumers?: string[];
}

// One attribute match: attribute `prop` equals `is`.
export interface ImageAttrCondition {
  prop: string;
  is: string;
}

// The OCR clause of the attribute -> work policy: the attribute conditions that
// turn OCR on. What to do about an image whose attributes were NOT observed is
// not part of this table — it is a setting of the pipeline that schedules OCR
// (its own ocr_on_unobserved), so an on_unobserved left here by an older client
// is ignored rather than honoured from two places.
export interface ImageOCRAction {
  on: ImageAttrCondition[];
}

// The attribute -> work policy sent back to the API (snake_case JSON).
export interface ImageActionsConfig {
  ocr: ImageOCRAction;
}

// Canonical registry + built-in actions returned by GET /image-attrs/schema.
export interface ImageAttrSchema {
  version: string;
  prompt: string;
  attributes: ImageAttrSpec[];
  default_actions: ImageActionsConfig;
}

// Mirrors backend types.DefaultImageActions. The schema endpoint returns the
// authoritative copy; this is the fallback used before the schema loads (e.g.
// in create mode, where no knowledge base id exists yet to query).
export const DEFAULT_IMAGE_ACTIONS: ImageActionsConfig = {
  ocr: {
    on: [
      { prop: 'contain.text', is: 'block' },
      { prop: 'contain.data_visual', is: 'true' },
    ],
  },
};

// Display-only fallback used before a KB exists (create mode) so the panel can
// render without a network call. It mirrors the registry for layout and wording
// only; the endpoint response is authoritative whenever it loads.
export const FALLBACK_IMAGE_ATTR_SCHEMA: ImageAttrSchema = {
  version: 'attrs/2',
  prompt: 'observe/1',
  attributes: [
    {
      name: 'contain.text',
      type: 'extent',
      values: [
        { value: 'none', label: 'None', description: 'no text at all' },
        { value: 'sparse', label: 'Sparse', description: 'a few words — a logo, a road sign, a single label' },
        { value: 'block', label: 'Block', description: 'a block of body text — a screenshot, a table, a document page' },
      ],
      question: '',
      label: 'Text in the image',
      description: 'How much body text the picture itself carries.',
      consumers: ['ocr'],
    },
    {
      name: 'contain.data_visual',
      type: 'presence',
      values: [
        { value: 'true', label: 'Yes', description: 'a chart, graph or diagram with plotted values' },
        { value: 'false', label: 'No', description: 'a photo, drawing, icon or decoration' },
      ],
      question: '',
      label: 'Data visual',
      description: 'Whether the picture conveys data as a chart, graph, diagram or infographic.',
      consumers: ['ocr'],
    },
  ],
  default_actions: DEFAULT_IMAGE_ACTIONS,
};

// Mirrors backend types.MergeImageActions: a custom OCR.On replaces the default
// OCR.On wholesale (the "on" list is a unit); anything else the custom table
// does not mention keeps the default. The result is what the form seeds with and
// what makes an empty custom table safe to open.
export function mergeImageActions(
  custom?: ImageActionsConfig | null,
): ImageActionsConfig {
  if (custom && custom.ocr && custom.ocr.on && custom.ocr.on.length > 0) {
    return { ocr: { on: custom.ocr.on } };
  }
  return { ocr: { on: DEFAULT_IMAGE_ACTIONS.ocr.on.map((c) => ({ ...c })) } };
}

// Fetch the canonical image-attribute registry + default actions from the
// backend. The registry drives the attribute panel; the default actions seed
// the OCR-condition display.
export async function fetchImageAttrSchema(kbId: string): Promise<ImageAttrSchema> {
  // The registry is global, not per-KB. The backend exposes it at a top-level
  // route, the same shape as the other read-only KB-editor helpers
  // (GET /api/v1/chunker/preview, GET /api/v1/system/parser-engines). kbId is
  // kept in the signature for callers that pass KB context.
  void kbId;
  const res = await get<{ success: boolean; data: ImageAttrSchema }>(
    `/api/v1/image-attrs/schema`,
  );
  return res.data;
}

// Mirrors backend types.ImageProcessingConfig (snake_case JSON). The UI edits
// the attribute-observation switch, the pipeline pick and the image-vector
// switch; saving sends the snapshot back with those fields updated so API-side
// settings survive a UI edit.
export interface ImageProcessingConfig {
  model_id?: string;
  image_actions?: ImageActionsConfig;
  image_attrs_enabled?: boolean;
  /** Which image pipeline runs for this base; empty means "follow the switch". */
  image_pipeline?: string;
  /**
   * Every setting the picked pipeline declares, each under that pipeline's slot
   * ("<pipeline>.<field key>"). The panel writes and reads this map, and it is
   * where the run reads those settings from too.
   */
  image_pipeline_params?: Record<string, unknown>;
  // Index and recall images by their own vectors. Off unless the knowledge
  // base opts in, and only takes effect with an embedding model that takes
  // images.
  image_vector_enabled?: boolean;
}

// Mirrors types.ImagePipelineSpec and types.ImageFieldDef.
//
// A field is private to the pipeline that declared it, which is why two
// pipelines may both own a field called "enable_ocr". The knowledge base stores
// them per pipeline rather than in one flat map, and the panel renders one
// control per field without naming any pipeline.
export interface ImagePipelineField {
  key: string;
  /**
   * 'note' carries no value: it is explanation text the pipeline declares
   * alongside the switches it explains.
   */
  type: 'bool' | 'string' | 'enum' | 'note';
  label: string;
  description: string;
  default: unknown;
  options: string[] | null;
  /**
   * Which run of the panel the field belongs to: 'switch' (standing, shown
   * outright), 'advanced' or 'note' (both folded away). Absent or empty means
   * 'switch', so a pipeline only mentions the group for fields it folds.
   */
  group?: 'switch' | 'advanced' | 'note';
  /** Whether this field turns an action on or off, as opposed to tuning one. */
  decides_action?: boolean;
}

/** One condition the chosen pipeline places on its own tunables. The backend
 * owns the rules — including the wording each one triggers — so the panel never
 * decides on its own what a set of settings may or may not be. */
export interface ImagePipelineRule {
  at_least_one: string[];
  /** i18n key of this rule's own message, translated at render time. */
  message_key: string;
  /** Which control to point at; defaults to the first of at_least_one. */
  field?: string;
}

export interface ImagePipelineSpec {
  id: string;
  name: string;
  /** How the pipeline works, shown under the pick; i18n overlays on top. */
  description: string;
  fields: ImagePipelineField[];
  /** Conditions over those fields. Empty means the pipeline accepts any of it. */
  rules?: ImagePipelineRule[];
}

export interface ImagePipelineViolation {
  message_key: string;
  field?: string;
}

/** POST /api/v1/image-pipelines/validate: every rule of the named pipeline that
 * the given tunables break, translated by the caller rather than sent as prose.
 * `valid: true` means the backend found none. */
export async function validateImagePipelines(
  pipelineId: string,
  params: Record<string, unknown>,
): Promise<{ valid: boolean; violations: ImagePipelineViolation[] }> {
  const res = await post<{
    success: boolean;
    data: { valid: boolean; violations: ImagePipelineViolation[] };
  }>(`/api/v1/image-pipelines/validate`, { pipeline_id: pipelineId, params });
  return res.data;
}

// Fetch every registered image pipeline. The backend owns the list, so a
// pipeline added there shows up here as an option with no frontend change. The
// registry is global, not per-KB, hence the top-level route.
export async function fetchImagePipelines(): Promise<ImagePipelineSpec[]> {
  const res = await get<{ success: boolean; data: ImagePipelineSpec[] }>(
    `/api/v1/image-pipelines`,
  );
  return res.data;
}

export type VectorStoreSource = 'env' | 'user' | 'shared' | 'unavailable';
export type VectorStoreStatus = 'available' | 'unavailable';

export interface KnowledgeBaseStoreView {
  vector_store_id?: string | null;
  vector_store_name?: string;
  vector_store_engine_type?: string;
  vector_store_source?: VectorStoreSource;
  vector_store_status?: VectorStoreStatus;
}

export function createKnowledgeBase(data: {
  name: string;
  description?: string;
  type?: 'document' | 'faq';
  chunking_config?: any;
  image_processing_config?: ImageProcessingConfig;
  embedding_model_id?: string;
  summary_model_id?: string;
  auto_tag_config?: { enabled: boolean; model_id?: string; max_tags?: number; skip_if_tagged?: boolean };
  // Opt-in binding to a specific tenant-owned VectorStore. Omit (or
  // send undefined / empty string) to fall back to the env-configured
  // store. Immutable after creation — UpdateKnowledgeBase intentionally
  // does not accept this field.
  vector_store_id?: string;
  // Concrete tenant-owned storage instance. When omitted, the tenant default
  // backend is bound by the server at creation time.
  storage_backend_id?: string;
  vlm_config?: {
    enabled: boolean;
    model_id?: string;
    description_language?: string;
    custom_instructions?: string;
  };
  storage_provider_config?: { provider: string };
  storage_config?: any; // legacy, kept for backward compat (dual-write)
  asr_config?: {
    enabled: boolean;
    model_id?: string;
    language?: string;
  };
  extract_config?: any;
  faq_config?: { index_mode: string; question_index_mode?: string };
  wiki_config?: {
    auto_generate?: boolean;
    synthesis_model_id?: string;
    max_pages_per_ingest?: number;
    extraction_granularity?: 'focused' | 'standard' | 'exhaustive';
    content_instructions?: string;
    extraction_instructions?: string;
  };
  indexing_strategy?: {
    vector_enabled: boolean;
    keyword_enabled: boolean;
    wiki_enabled: boolean;
    graph_enabled: boolean;
  };
}) {
  return post(`/api/v1/knowledge-bases`, data);
}

export function getKnowledgeBaseById(id: string, options?: { agent_id?: string; agent_source_tenant_id?: string }) {
  const query = new URLSearchParams();
  if (options?.agent_id) query.set('agent_id', options.agent_id);
  if (options?.agent_source_tenant_id) query.set('agent_source_tenant_id', options.agent_source_tenant_id);
  const qs = query.toString();
  return get(qs ? `/api/v1/knowledge-bases/${id}?${qs}` : `/api/v1/knowledge-bases/${id}`);
}

export function updateKnowledgeBase(id: string, data: {
  name: string;
  description?: string;
  config?: {
    chunking_config?: any;
    image_processing_config?: ImageProcessingConfig;
    faq_config?: any;
    wiki_config?: {
      auto_generate?: boolean;
      synthesis_model_id?: string;
      max_pages_per_ingest?: number;
      extraction_granularity?: 'focused' | 'standard' | 'exhaustive';
      content_instructions?: string;
      extraction_instructions?: string;
    };
    auto_tag_config?: { enabled: boolean; model_id?: string; max_tags?: number; skip_if_tagged?: boolean };
    profile_config?: KnowledgeBaseProfileConfig;
    indexing_strategy?: {
      vector_enabled: boolean;
      keyword_enabled: boolean;
      wiki_enabled: boolean;
      graph_enabled: boolean;
    };
  }
}) {
  return put(`/api/v1/knowledge-bases/${id}`, data);
}

/** Opt-in automatic generation of the knowledge-base description. */
export interface KnowledgeBaseProfileConfig {
  enabled: boolean;
  model_id?: string;
  custom_instructions?: string;
}

export interface KnowledgeBaseProfileNamedCount {
  name: string;
  count: number;
}

/**
 * Machine-generated knowledge-base description. Derived from per-document
 * profiles; never overwrites the user-authored description.
 */
export interface KnowledgeBaseProfile {
  gist?: string;
  topics?: string[];
  typical_questions?: string[];
  stats?: {
    document_count: number;
    profiled_count: number;
    file_types?: KnowledgeBaseProfileNamedCount[];
    tags?: KnowledgeBaseProfileNamedCount[];
    raw_topics?: KnowledgeBaseProfileNamedCount[];
    doc_types?: KnowledgeBaseProfileNamedCount[];
    folders?: string[];
    earliest_at?: string;
    latest_at?: string;
  };
  aggregate_hash?: string;
  status?: 'ready' | 'empty' | 'failed' | string;
  error?: string;
  model_id?: string;
  generated_at?: string;
}

/** Regenerates the AI description of a knowledge base synchronously. */
export function generateKnowledgeBaseProfile(id: string) {
  return post(`/api/v1/knowledge-bases/${id}/profile/generate`, {});
}

export function rebuildKBIndex(kbId: string) {
  return post(`/api/v1/knowledge-bases/${kbId}/rebuild-index`, {});
}

export function deleteKnowledgeBase(id: string) {
  return del(`/api/v1/knowledge-bases/${id}`);
}

export function copyKnowledgeBase(data: { source_id: string; target_id?: string }) {
  return post(`/api/v1/knowledge-bases/copy`, data);
}

export function duplicateKnowledgeBase(id: string) {
  return post(`/api/v1/knowledge-bases/${id}/duplicate`);
}

// 获取可移动目标知识库列表（同类型、同Embedding模型）
export function listMoveTargets(sourceKbId: string) {
  return get(`/api/v1/knowledge-bases/${sourceKbId}/move-targets`);
}

// 移动知识到其他知识库
export function moveKnowledge(data: {
  knowledge_ids: string[];
  source_kb_id: string;
  target_kb_id: string;
  mode: 'reuse_vectors' | 'reparse';
}) {
  return post('/api/v1/knowledge/move', data);
}

// 获取知识移动进度
export function getKnowledgeMoveProgress(taskId: string) {
  return get(`/api/v1/knowledge/move/progress/${taskId}`);
}

export function togglePinKnowledgeBase(id: string) {
  return put(`/api/v1/knowledge-bases/${id}/pin`);
}

// 知识文件 API（基于具体知识库）
// data.tag_ids: 可选，指定知识所属的多个标签 ID
export function uploadKnowledgeFile(
  kbId: string,
  data: {
    file: File
    tag_ids?: string[]
    fileName?: string
    process_config?: KnowledgeProcessOverrides | string
    [key: string]: any
  } = { file: new File([], '') },
  onProgress?: (progressEvent: any) => void,
  config?: { signal?: AbortSignal },
) {
  const formData = new FormData();
  Object.keys(data).forEach(key => {
    const value = data[key];
    if (value === undefined) return;
    if (key === 'tag_ids' && Array.isArray(value)) {
      formData.append(key, value.join(','));
    } else if (key === 'process_config' && value && typeof value !== 'string') {
      formData.append(key, JSON.stringify(value));
    } else {
      formData.append(key, value);
    }
  });
  return postUpload(`/api/v1/knowledge-bases/${kbId}/knowledge/file`, formData, onProgress, config);
}

/**
 * 数电发票 `.xml` 上传（第 103 轮）。
 *
 * 为什么不能用通用上传接口：那一条会把文件投给 docreader 解析，而 docreader
 * 明确不支持 xml（返回 `Unsupported file type: xml`），记录必然落在「解析失败」。
 * 这个接口由后端直接做确定性映射（表头 + 全部明细行），毫秒级返回。
 *
 * 返回 data 里带 `knowledge` / `invoice` / `metadata`：调用方拿到 knowledge.id
 * 就能立刻联动刷新列表与卡片计数，无需再等轮询。
 */
export function createInvoiceFromXML(
  kbId: string,
  data: { file: File; invoice_category: string; fleet_scope?: string },
  onProgress?: (progressEvent: any) => void,
  config?: { signal?: AbortSignal },
) {
  const formData = new FormData();
  formData.append('file', data.file);
  formData.append('invoice_category', data.invoice_category);
  if (data.fleet_scope) formData.append('fleet_scope', data.fleet_scope);
  return postUpload(`/api/v1/knowledge-bases/${kbId}/knowledge/e-invoice-xml`, formData, onProgress, config);
}

// 从URL创建知识
// data.tag_ids: 可选，指定知识所属的多个标签 ID
export function createKnowledgeFromURL(
  kbId: string,
  data: { url: string; enable_multimodel?: boolean; tag_ids?: string[]; process_config?: KnowledgeProcessOverrides },
) {
  return post(`/api/v1/knowledge-bases/${kbId}/knowledge/url`, data);
}

// 手工创建知识
// data.tag_ids: 可选，指定知识所属的标签 ID
export function createManualKnowledge(
  kbId: string,
  data: {
    title: string
    content: string
    status: string
    tag_ids?: string[]
    process_config?: KnowledgeProcessOverrides
  },
) {
  return post(`/api/v1/knowledge-bases/${kbId}/knowledge/manual`, data);
}

export type KnowledgeListSortField = 'updated_at' | 'created_at' | 'file_name';
export type KnowledgeListSortOrder = 'asc' | 'desc';

export interface ListKnowledgeFilesParams {
  page: number;
  page_size: number;
  tag_ids?: string;
  keyword?: string;
  file_type?: string;
  parse_status?: string;
  source?: string;
  start_time?: string;
  end_time?: string;
  sort_by?: KnowledgeListSortField;
  sort_order?: KnowledgeListSortOrder;
  /**
   * 当前浏览的目录。空字符串表示知识库根目录；未定义时不按目录筛选。
   */
  folder_path?: string;
  /** 是否同时包含 folder_path 下所有子目录中的文档。 */
  folder_recursive?: boolean;
}

export function listKnowledgeFiles(kbId: string, params: ListKnowledgeFilesParams, options?: KnowledgeReadOptions) {
  return get(withKnowledgeReadContext(`/api/v1/knowledge-bases/${kbId}/knowledge?${buildListKnowledgeFilesQuery(params)}`, options), { signal: options?.signal });
}

/** One node of the knowledge base folder tree. */
export interface KnowledgeFolderNode {
  /** Canonical folder path, e.g. "docs/spec". */
  path: string;
  /** Last segment of the path, used as the row label. */
  name: string;
  /** Documents stored directly in this folder. */
  document_count: number;
  /** Documents in this folder plus every descendant folder. */
  total_count: number;
  children?: KnowledgeFolderNode[];
}

export interface KnowledgeFolderTree {
  /** Documents that are not part of any uploaded folder. */
  root_document_count: number;
  /** Documents in the whole knowledge base. */
  total_document_count: number;
  folders: KnowledgeFolderNode[];
}

export function listKnowledgeFolders(kbId: string, options?: KnowledgeReadOptions) {
  return get(withKnowledgeReadContext(`/api/v1/knowledge-bases/${kbId}/knowledge/folders`, options), { signal: options?.signal });
}

/**
 * Re-file documents under `folderPath` ('' = knowledge base top level). Folders
 * are derived from the stored paths, so a path that does not exist yet is
 * created by this call. Only the grouping changes; documents are not re-parsed.
 */
export function moveKnowledgeToFolder(kbId: string, ids: string[], folderPath: string) {
  return post('/api/v1/knowledge/folder', {
    kb_id: kbId,
    knowledge_ids: ids,
    folder_path: folderPath,
  });
}

/** Rename or move a folder together with everything below it. */
export function renameKnowledgeFolder(kbId: string, from: string, to: string) {
  return put(`/api/v1/knowledge-bases/${kbId}/knowledge/folders`, { from, to });
}

export function getKnowledgeDetails(id: string, options?: { agent_id?: string; agent_source_tenant_id?: string }) {
  const query = new URLSearchParams();
  if (options?.agent_id) query.set('agent_id', options.agent_id);
  if (options?.agent_source_tenant_id) query.set('agent_source_tenant_id', options.agent_source_tenant_id);
  const qs = query.toString();
  return get(qs ? `/api/v1/knowledge/${id}?${qs}` : `/api/v1/knowledge/${id}`);
}

export function updateManualKnowledge(
  id: string,
  data: { title: string; content: string; status: string; process_config?: KnowledgeProcessOverrides },
) {
  return put(`/api/v1/knowledge/manual/${id}`, data);
}

export function reparseKnowledge(id: string, data?: { process_config?: KnowledgeProcessOverrides }) {
  return post(`/api/v1/knowledge/${id}/reparse`, data);
}

export function cancelKnowledgeParse(id: string) {
  return post(`/api/v1/knowledge/${id}/cancel-parse`);
}

export function getKnowledgeSpans(id: string, attempt?: number) {
  const qs = attempt ? `?attempt=${attempt}` : '';
  return get(`/api/v1/knowledge/${id}/spans${qs}`);
}

export function delKnowledgeDetails(id: string) {
  return del(`/api/v1/knowledge/${id}`);
}

// 批量删除（同一知识库内）。后端会校验所有 id 隶属于 kb_id 且具有编辑权限。
export function batchDeleteKnowledge(kbId: string, ids: string[]) {
  return post(`/api/v1/knowledge/batch-delete`, { kb_id: kbId, ids });
}

export function downKnowledgeDetails(id: string) {
  return getDown(`/api/v1/knowledge/${id}/download`);
}

// 使用已有登录和租户请求头下载 ZIP，不将凭据放入下载链接。
export function batchDownloadKnowledge(kbId: string, ids: string[], signal?: AbortSignal): Promise<Blob> {
  return post<Blob>(`/api/v1/knowledge-bases/${encodeURIComponent(kbId)}/knowledge/batch-download`, { ids }, {
    responseType: 'blob',
    timeout: 300000,
    signal,
  });
}

export function previewKnowledgeFile(id: string) {
  return getDown(`/api/v1/knowledge/${id}/preview`);
}

/**
 * 获取源文件直连预览 URL（COS 预签名 / local /r/ 授权）。
 * 返回 { success, data: { url, kind, filename, file_name, file_type, size } }。
 */
export function getKnowledgePreviewUrl(id: string) {
  return get(`/api/v1/knowledge/${id}/preview-url`);
}

/** @param idsQueryString - query string with ids (e.g. ids=xxx&ids=yyy) */
export function batchQueryKnowledge(idsQueryString: string, kbId?: string, agentId?: string, agentSourceTenantId?: string) {
  let qs = idsQueryString;
  if (kbId) qs += `&kb_id=${encodeURIComponent(kbId)}`;
  if (agentId) qs += `&agent_id=${encodeURIComponent(agentId)}`;
  if (agentSourceTenantId) qs += `&agent_source_tenant_id=${encodeURIComponent(agentSourceTenantId)}`;
  return get(`/api/v1/knowledge/batch?${qs}`);
}

export const KNOWLEDGE_CHUNK_PAGE_SIZE = 25;

export function getKnowledgeDetailsCon(id: string, page: number) {
  return get(`/api/v1/chunks/${id}?page=${page}&page_size=${KNOWLEDGE_CHUNK_PAGE_SIZE}`);
}

export interface ChunkEditPayload {
  content?: string;
  is_enabled?: boolean;
  expected_revision?: number;
}

export function updateDocumentChunk(knowledgeId: string, chunkId: string, data: ChunkEditPayload) {
  return put(`/api/v1/chunks/${knowledgeId}/${chunkId}`, data);
}

export function listChunkRevisions(knowledgeId: string, chunkId: string) {
  return get(`/api/v1/chunks/${knowledgeId}/${chunkId}/revisions`);
}

export function revertDocumentChunk(knowledgeId: string, chunkId: string, revision: number, expectedRevision: number) {
  return post(`/api/v1/chunks/${knowledgeId}/${chunkId}/revert`, {
    revision,
    expected_revision: expectedRevision,
  });
}

export function updateKnowledgeMetadata(knowledgeId: string, customMetadata: Record<string, unknown>) {
  return put(`/api/v1/knowledge/${knowledgeId}`, { custom_metadata: customMetadata });
}

// 业务元数据手动保存（发票/合同/制度/通知公告等数组型业务记录共用）：走二开 invoice-metadata 路由，
// 持久化数组型元数据（绕过原生 custom_metadata 标量校验）。force=true 表示用户已确认单号重复，后端跳过查重强制保存
export function updateBusinessMetadata(kbId: string, knowledgeId: string, customMetadata: Record<string, unknown>, force = false) {
  return put(`/api/v1/knowledge-bases/${kbId}/knowledge/${knowledgeId}/invoice-metadata`, { custom_metadata: customMetadata, force });
}

/**
 * 只改「展示名」（title）。
 *
 * 为什么不能复用 updateKnowledgeInfo：那个接口同时接受 custom_metadata，
 * 任何一次误传都会把提取结果（四键 + invoices）冲掉。历史记录抽屉允许改文件名，
 * 但绝不能影响物理存储路径（file_name）、解析产物与提取关联 —— 后端为此单开
 * `/display-title`，可写字段只有 title 一个。
 */
export function renameKnowledgeDisplayTitle(kbId: string, knowledgeId: string, title: string) {
  return put(`/api/v1/knowledge-bases/${kbId}/knowledge/${knowledgeId}/display-title`, { title });
}

/**
 * 按销售方统计某分类下的发票张数（第 115 轮）。
 *
 * 为什么不用列表接口算：列表接口带日期/关键词/分类筛选，用它统计
 * 「同销售方共几张」会随用户当前筛选漂移，导致弹窗里写「全迁 12 张」
 * 而实际只迁了 3 张。本接口只按分类扫库，与筛选完全解耦。
 */
export function listInvoiceSellerCounts(kbId: string, category: string) {
  return get(`/api/v1/knowledge-bases/${kbId}/invoice-seller-counts`, { params: { category } });
}

/**
 * 批量转移发票归属分类（第 115 轮）。
 *
 * sellerKey 非空表示「只迁该销售方的票」（同销售方全迁）；为空表示迁移所选全部票。
 * 后端在同一事务内完成四键同源改写，任一文件失败整体回滚。
 */
export function batchTransferInvoices(
  kbId: string,
  payload: {
    knowledge_ids: string[]
    target_category: string
    transfer_mode?: 'single' | 'same_seller'
    source_category?: string
    seller_key?: string
    seller_name?: string
  },
) {
  return post(`/api/v1/knowledge-bases/${kbId}/invoices/batch-transfer`, payload);
}

export function updateKnowledgeSummary(knowledgeId: string, description: string) {
  return put(`/api/v1/knowledge/${knowledgeId}`, { description });
}

export function regenerateKnowledgeSummary(knowledgeId: string) {
  return post(`/api/v1/knowledge/${knowledgeId}/regenerate-summary`, {});
}

// Get chunk by chunk_id only (new endpoint - to be added to backend)
export function getChunkByIdOnly(chunkId: string) {
  return get(`/api/v1/chunks/by-id/${chunkId}`);
}

// Delete a single generated question from a chunk by question ID
export function deleteGeneratedQuestion(chunkId: string, questionId: string) {
  return del(`/api/v1/chunks/by-id/${chunkId}/questions`, { question_id: questionId });
}

export function upsertGeneratedQuestion(chunkId: string, question: string, questionId?: string) {
  return put(`/api/v1/chunks/by-id/${chunkId}/questions`, {
    question_id: questionId || '',
    question,
  });
}

export function regenerateGeneratedQuestions(chunkId: string) {
  return post(`/api/v1/chunks/by-id/${chunkId}/questions/regenerate`, {});
}

export function listKnowledgeTags(
  kbId: string,
  params?: { page?: number; page_size?: number; keyword?: string },
) {
  const query = buildQuery(params);
  return get(`/api/v1/knowledge-bases/${kbId}/tags${query}`);
}

export function createKnowledgeBaseTag(
  kbId: string,
  data: { name: string; color?: string; sort_order?: number },
) {
  return post(`/api/v1/knowledge-bases/${kbId}/tags`, data);
}

export function updateKnowledgeBaseTag(
  kbId: string,
  tagId: string,
  data: { name?: string; color?: string; sort_order?: number },
) {
  return put(`/api/v1/knowledge-bases/${kbId}/tags/${tagId}`, data);
}

export function deleteKnowledgeBaseTag(kbId: string, tagSeqId: number, params?: { force?: boolean }) {
  const forceQuery = params?.force ? '?force=true' : '';
  return del(`/api/v1/knowledge-bases/${kbId}/tags/${tagSeqId}${forceQuery}`);
}

export function updateKnowledgeTagBatch(data: { updates: Record<string, string[]> }) {
  return put(`/api/v1/knowledge/tags`, data);
}

export function updateFAQEntryTagBatch(kbId: string, data: { updates: Record<number, number | null> }) {
  return put(`/api/v1/knowledge-bases/${kbId}/faq/entries/tags`, data);
}

const buildQuery = (params?: Record<string, any>) => {
  if (!params) return '';
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return;
    query.append(key, String(value));
  });
  const queryString = query.toString();
  return queryString ? `?${queryString}` : '';
};

export function listFAQEntries(
  kbId: string,
  params?: {
    page?: number
    page_size?: number
    tag_id?: number
    tag_ids?: string
    keyword?: string
    is_enabled?: boolean
  },
) {
  const query = buildQuery(params);
  return get(`/api/v1/knowledge-bases/${kbId}/faq/entries${query}`);
}

export function upsertFAQEntries(kbId: string, data: { entries: any[]; mode: 'append' | 'replace' }) {
  return post(`/api/v1/knowledge-bases/${kbId}/faq/entries`, data);
}

export function createFAQEntry(kbId: string, data: any) {
  return post(`/api/v1/knowledge-bases/${kbId}/faq/entry`, data);
}

export function updateFAQEntry(kbId: string, entryId: number, data: any) {
  return put(`/api/v1/knowledge-bases/${kbId}/faq/entries/${entryId}`, data);
}

// Unified batch update API - supports is_enabled, is_recommended, tag_id
// Supports two modes:
// 1. By entry ID: use by_id field
// 2. By Tag: use by_tag field to apply the same update to all entries under a tag
export interface FAQEntryFieldsUpdate {
  is_enabled?: boolean
  is_recommended?: boolean
  tag_id?: number | null
}

export interface FAQEntryFieldsBatchRequest {
  by_id?: Record<number, FAQEntryFieldsUpdate>
  by_tag?: Record<number, FAQEntryFieldsUpdate>
  exclude_ids?: number[]
}

export function updateFAQEntryFieldsBatch(kbId: string, data: FAQEntryFieldsBatchRequest) {
  return put(`/api/v1/knowledge-bases/${kbId}/faq/entries/fields`, data);
}

export function deleteFAQEntries(kbId: string, ids: number[]) {
  return del(`/api/v1/knowledge-bases/${kbId}/faq/entries`, { ids });
}

export function searchFAQEntries(
  kbId: string,
  data: {
    query_text: string
    vector_threshold?: number
    match_count?: number
  }
) {
  return post(`/api/v1/knowledge-bases/${kbId}/faq/search`, data);
}

// Export FAQ entries as CSV or JSON file
export async function exportFAQEntries(kbId: string, format: 'csv' | 'json' = 'csv'): Promise<Blob> {
  const suffix = format === 'json' ? '?format=json' : ''
  const response = await getDown(`/api/v1/knowledge-bases/${kbId}/faq/entries/export${suffix}`)
  return response as unknown as Blob
}

// FAQ Import Progress API
export interface FAQBlockedEntry {
  index: number
  standard_question: string
  reason: string
}

export interface FAQSuccessEntry {
  index: number
  seq_id: number
  tag_id?: number
  tag_name?: string
  standard_question: string
}

export interface FAQImportProgress {
  task_id: string
  kb_id: string
  knowledge_id: string
  status: 'pending' | 'processing' | 'completed' | 'failed'
  progress: number
  total: number
  processed: number
  blocked: number
  blocked_entries?: FAQBlockedEntry[]
  success_entries?: FAQSuccessEntry[]
  message: string
  error: string
  created_at: number
  updated_at: number
}

export function getFAQImportProgress(taskId: string) {
  return get(`/api/v1/faq/import/progress/${taskId}`);
}

export function updateFAQImportResultDisplayStatus(knowledgeBaseId: string, displayStatus: 'open' | 'close') {
  return put(`/api/v1/knowledge-bases/${knowledgeBaseId}/faq/import/last-result/display`, {
    display_status: displayStatus
  });
}

export function searchKnowledge(
  keyword: string,
  offset = 0,
  limit = 20,
  fileTypes?: string[],
  options?: { agent_id?: string; agent_source_tenant_id?: string; recent?: boolean }
) {
  const query = new URLSearchParams();
  if (keyword) {
    query.set('keyword', keyword);
  }
  query.set('offset', String(offset));
  query.set('limit', String(limit));
  if (fileTypes && fileTypes.length > 0) {
    query.set('file_types', fileTypes.join(','));
  }
  if (options?.agent_id) query.set('agent_id', options.agent_id);
  if (options?.agent_source_tenant_id) query.set('agent_source_tenant_id', options.agent_source_tenant_id);
  if (options?.recent) query.set('recent', 'true');
  return get(`/api/v1/knowledge/search?${query.toString()}`);
}

export function knowledgeSemanticSearch(data: {
  query: string;
  knowledge_base_ids?: string[];
  knowledge_ids?: string[];
}) {
  return post('/api/v1/knowledge-search', data);
}

export function batchReparseKnowledge(kbId: string, ids: string[], processConfig?: KnowledgeProcessOverrides) {
  return post(`/api/v1/knowledge/batch-reparse`, {
    kb_id: kbId,
    ids,
    process_config: processConfig,
  });
}


// === 日常事务沙盒 API 扩展（非侵入式追加） ===

export interface FleetOverviewTypeCount {
  doc_type: string;
  count: number;
}
/** 证照档案首页概览统计：只返回计数，不返回大字段。 */

export function getFleetOverviewStats(kbId: string) {
  return get<{
    total: number;
    parse_failed: number;
    extract_failed: number;
    by_doc_type: FleetOverviewTypeCount[];
  }>(`/api/v1/knowledge-bases/${kbId}/knowledge/fleet-overview-stats`);
}

/** One node of the knowledge base folder tree. */

export function previewDeletedKnowledgeFile(kbId: string, id: string) {
  return getDown(`/api/v1/knowledge-bases/${kbId}/knowledge/deleted-knowledge/${id}/preview`);
}

/** @param idsQueryString - query string with ids (e.g. ids=xxx&ids=yyy) */

export function updateKnowledgeInfo(
  id: string,
  data: { title?: string; description?: string; custom_metadata?: Record<string, unknown> },
) {
  return put(`/api/v1/knowledge/${id}`, data);
}


/**
 * 发票级聚合列表：服务端按发票号去重、全字段搜索、类型/税率/开票日期筛选、
 * 排序、分页并返回金额聚合（sum_amount/sum_tax/sum_total）。
 */

export function listInvoiceRecords(kbId: string, params: {
  q?: string;
  invoice_type?: string;
  known_categories?: string;
  tax_rate?: number;
  date_from?: string;
  date_to?: string;
  /**
   * 第 97 轮：`1` = 不要注入默认区间（默认是"当月开票日期"）。
   * 用户清空日期框时前端显式传它，后端才返回全部历史。
   */
  date_range_all?: number;
  /** 第 117-B12 轮：按所属期筛选（YYYY-MM 闭区间；单月时两端相同）。 */
  period_from?: string;
  period_to?: string;
  /**
   * 分类专属字段筛选（第 26 轮 O-3）：`key:value;key:value`，如 `plate_no:渝A75R1C`。
   * 后端按「票级 fields → 明细行 extra」做包含匹配，多条件 AND。
   * 与 `q` 的区别：只匹配指定字段，不会误命中备注里的同串。
   */
  field_filters?: string;
  sort_by?: string;
  sort_order?: string;
  page?: number;
  page_size?: number;
} = {}) {
  const q = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') q.append(k, String(v));
  });
  return get(`/api/v1/knowledge-bases/${kbId}/invoices?${q.toString()}`);
}

/**
 * 发票税率列表：返回该知识库下所有发票出现过的去重税率（含多档税率明细），
 * 用于税率筛选下拉框自动加载。
 */

/**
 * 发票台账概览统计：返回库内发票总数、解析/提取失败数、本月收录看板、
 * 全部价税合计与按发票类型分组统计（口径与列表一致：按发票号去重）。
 */
export function getInvoiceOverviewStats(kbId: string) {
  return get(`/api/v1/knowledge-bases/${kbId}/invoice-overview-stats`);
}
export function listInvoiceTaxRates(kbId: string) {
  return get(`/api/v1/knowledge-bases/${kbId}/invoice-tax-rates`);
}

// ---------------------------------------------------------------------------
// 发票数据分析（第 116 轮）
// ---------------------------------------------------------------------------

/** 分析查询参数（与后端 InvoiceAnalyticsQuery 对齐）。 */
export interface InvoiceAnalyticsParams {
  start_date?: string
  end_date?: string
  card_id?: string
  category?: string
  /** total=价税合计（默认）| amount=不含税金额 */
  basis?: 'total' | 'amount'
}

/**
 * 发票数据分析聚合：一次返回 KPI（含同比/环比）、月度、分类、供应商 Top10+CR5、
 * 税率分桶、车牌通行费（含月度矩阵）、全分类月度矩阵、异常 4 分类。
 */
export function getInvoiceAnalytics(kbId: string, params: InvoiceAnalyticsParams = {}) {
  const qs = new URLSearchParams()
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && String(v) !== '') qs.append(k, String(v))
  })
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return get(`/api/v1/knowledge-bases/${kbId}/invoices/analytics${suffix}`)
}

/**
 * 按页重新提取发票：只重新提取该知识文档中第 page 张发票（发票按文档内
 * 出现顺序编号），仅替换该张发票数据，不影响同文件其它发票。
 */

export function extractInvoicePage(kbId: string, knowledgeId: string, page: number) {
  return post(`/api/v1/knowledge-bases/${kbId}/knowledge/${knowledgeId}/extract-invoice-page`, { page }, { timeout: 600000 });
}

/**
 * 按页删除发票记录：从该文档的发票数组中移除第 page 张；若文档仅剩该张发票，
 * 则整份文档一并删除（后端返回 deleted_file=true）。
 */

export function deleteInvoicePage(kbId: string, knowledgeId: string, page: number) {
  return post(`/api/v1/knowledge-bases/${kbId}/knowledge/${knowledgeId}/delete-invoice-page`, { page }, { timeout: 120000 });
}


/**
 * 合同级聚合列表：服务端全字段搜索、类型/履约状态/签订日期筛选、
 * 排序、分页并返回金额聚合（sum_amount/sum_total）。
 */

export function listContractRecords(kbId: string, params: {
  q?: string;
  contract_type?: string;
  fulfill_status?: string;
  date_from?: string;
  date_to?: string;
  page?: number;
  page_size?: number;
} = {}) {
  const q = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') q.append(k, String(v));
  });
  return get(`/api/v1/knowledge-bases/${kbId}/contracts?${q.toString()}`);
}

/**
 * 合同类型列表：返回该知识库下所有合同出现过的去重合同类型（含数量），
 * 用于合同类型筛选下拉框自动加载。
 */

export function listContractTypes(kbId: string) {
  return get(`/api/v1/knowledge-bases/${kbId}/contract-types`);
}

/**
 * 合同台账概览统计（全量只读聚合，不随列表筛选变化）：
 * 返回总份数/金额合计/本月新增/即将到期/类型分布（服务合同/租赁合同/其它合同三桶），
 * 供 KPI 概览卡片使用，不受工具栏类型/日期/搜索筛选影响。
 */

export function listContractOverview(kbId: string) {
  return get(`/api/v1/knowledge-bases/${kbId}/contracts/overview-stats`);
}

export function listRegulationOverview(kbId: string) {
  return get(`/api/v1/knowledge-bases/${kbId}/regulations/overview-stats`);
}

/**
 * 能耗台账级聚合列表（energy scope）。
 *
 * 与合同列表的差异：主时间轴是**账期（月）**，因此筛选参数是月粒度的
 * billing_period / period_from / period_to（YYYY-MM），而不是日粒度日期区间；
 * 抄表日期另给 read_date_from / read_date_to。
 */
export function listEnergyRecords(kbId: string, params: {
  q?: string;
  utility_type?: string;
  billing_period?: string;
  period_from?: string;
  period_to?: string;
  read_date_from?: string;
  read_date_to?: string;
  status?: string;
  page?: number;
  page_size?: number;
} = {}) {
  const q = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') q.append(k, String(v));
  });
  return get(`/api/v1/knowledge-bases/${kbId}/energy-records?${q.toString()}`);
}

/** 能耗台账概览统计（全量只读聚合，不随列表筛选变化）。 */
export function listEnergyOverview(kbId: string) {
  return get(`/api/v1/knowledge-bases/${kbId}/energy-records/overview-stats`);
}

/** 能耗类型去重列表（供筛选下拉）。 */
export function listEnergyTypes(kbId: string) {
  return get(`/api/v1/knowledge-bases/${kbId}/energy-types`);
}

export function listAwardPunishOverview(kbId: string) {
  return get(`/api/v1/knowledge-bases/${kbId}/award-punish-records/overview-stats`);
}


/**
 * 制度级聚合列表：服务端全字段搜索、类型/编制日期筛选、排序与分页。
 */

export function listRegulationRecords(kbId: string, params: {
  q?: string;
  reg_type?: string;
  known_categories?: string;
  date_from?: string;
  date_to?: string;
  page?: number;
  page_size?: number;
} = {}) {
  const q = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') q.append(k, String(v));
  });
  return get(`/api/v1/knowledge-bases/${kbId}/regulations?${q.toString()}`);
}

/**
 * 制度类型列表：返回该知识库下所有制度出现过的去重制度类型（含数量），
 * 用于制度类型筛选下拉框自动加载。
 */

export function listRegulationTypes(kbId: string) {
  return get(`/api/v1/knowledge-bases/${kbId}/regulation-types`);
}


/**
 * P1-C: 统一业务文档提取入口。前端只调这一个接口，后端按 scope 分发。
 * scope: contract | invoice | regulation | award_punish
 */
export function extractBusinessDocument(
  kbId: string,
  knowledgeId: string,
  scope: string,
  certType?: string,
) {
  return post(`/api/v1/knowledge-bases/${kbId}/knowledge/${knowledgeId}/extract-business`,
    certType ? { scope, cert_type: certType } : { scope }, { timeout: 600000 });
}

/**
 * 通知公告（原奖惩）级聚合列表：服务端全字段搜索、文件类型/状态/发布日期筛选、排序与分页
 * （一份文件一份公告，同一文件不拆多条）。
 */

export function listAwardPunishRecords(kbId: string, params: {
  q?: string;
  ap_type?: string;
  known_categories?: string;
  status?: string;
  date_from?: string;
  date_to?: string;
  page?: number;
  page_size?: number;
} = {}) {
  const q = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') q.append(k, String(v));
  });
  return get(`/api/v1/knowledge-bases/${kbId}/award-punish-records?${q.toString()}`);
}

/**
 * 通知公告类型列表：返回该知识库下所有公告出现过的去重文件类型（含数量），
 * 用于通知公告类型筛选下拉框自动加载。
 */

export function listAwardPunishTypes(kbId: string) {
  return get(`/api/v1/knowledge-bases/${kbId}/award-punish-types`);
}

/**
 * 识别规则配置（发票/合同管理页"识别规则"设置面板）：
 * 包含判定规则（模型判非但规则命中 → 认定为该类型）与类型归类规则。
 */

export function getRecognitionConfig(kbId: string) {
  return get(`/api/v1/knowledge-bases/${kbId}/recognition-config`);
}


export function saveRecognitionConfig(kbId: string, cfg: Record<string, unknown>) {
  return put(`/api/v1/knowledge-bases/${kbId}/recognition-config`, cfg);
}

/** 用当前包含判定规则重新评估删除历史：命中的自动恢复为待补录记录。 */

export function reassessRecognition(kbId: string) {
  return post(`/api/v1/knowledge-bases/${kbId}/recognition/reassess`, {}, { timeout: 120000 }); // 批量重评估可能耗时，放宽超时
}

/**

/**

// ---- 删除历史（非合同/非发票自动删除记录的查看/恢复/永久删除）----

/** 删除历史列表：知识库内被系统自动删除（判定非合同/非发票）且保留源文件的记录 */

export function listDeletedKnowledge(kbId: string, params: { page?: number; page_size?: number; q?: string } = {}) {
  return get(`/api/v1/knowledge-bases/${kbId}/knowledge/deleted-knowledge`, { params });
}

/** 恢复自动删除的记录：恢复回知识库并重新解析提取（再次判定非该类文档时不再自动删除，防循环） */

export function restoreDeletedKnowledge(kbId: string, knowledgeId: string) {
  return post(`/api/v1/knowledge-bases/${kbId}/knowledge/deleted-knowledge/${knowledgeId}/restore`, {}, { timeout: 120000 });
}

/** 永久删除历史记录：DB 硬删 + 物理源文件删除，不可恢复 */

export function purgeDeletedKnowledge(kbId: string, knowledgeId: string) {
  return post(`/api/v1/knowledge-bases/${kbId}/knowledge/deleted-knowledge/${knowledgeId}/purge`, {}, { timeout: 120000 });
}


export function extractUtilityBill(kbId: string, knowledgeId: string) {
  return post(`/api/v1/knowledge-bases/${kbId}/knowledge/${knowledgeId}/extract-utility-bill`, {}, { timeout: 600000 });
}

/** 电费账单记录列表（每份账单一条） */

export function listUtilityBillRecords(kbId: string, params: {
  q?: string;
  date_from?: string;
  date_to?: string;
  status?: string;
  page?: number;
  page_size?: number;
} = {}) {
  const query = new URLSearchParams();
  if (params.q) query.set('q', params.q);
  if (params.date_from) query.set('date_from', params.date_from);
  if (params.date_to) query.set('date_to', params.date_to);
  if (params.status) query.set('status', params.status);
  if (params.page && params.page > 1) query.set('page', String(params.page));
  if (params.page_size) query.set('page_size', String(params.page_size));
  const qs = query.toString();
  return get(`/api/v1/knowledge-bases/${kbId}/utility-bill-records${qs ? `?${qs}` : ''}`);
}

/** 字段配置列表（electricity/water/gas） */

export function listUtilityFieldConfigs(category: string) {
  return get(`/api/v1/utilities/field-configs?category=${category}`);
}

/** 保存字段配置（整组覆盖；传 group 时仅覆盖该分组） */

export function saveUtilityFieldConfigs(category: string, configs: Record<string, unknown>[], group?: string) {
  const g = group ? `&group=${group}` : '';
  return post(`/api/v1/utilities/field-configs?category=${category}${g}`, configs);
}

/** 按分组获取字段配置（电费分组：market/line/trans/sys/gov-industrial/catalog/gov-residential/capacity/pf/meter/resident-meter/overview） */

export function listUtilityFieldConfigsByGroup(category: string, group: string) {
  return get(`/api/v1/utilities/field-configs?category=${category}&group=${group}`);
}

/** 自定义用途列表（内置 宿舍/工商业 由前端常量管理） */

export function listUtilityKinds(scope: string) {
  return get(`/api/v1/utilities/kinds?scope=${scope}`);
}


export function createUtilityKind(scope: string, payload: { value: string; label: string }) {
  return post(`/api/v1/utilities/kinds`, { scope, ...payload });
}


export function updateUtilityKind(id: string, payload: { label: string }) {
  return put(`/api/v1/utilities/kinds/${id}`, payload);
}


export function deleteUtilityKind(id: string) {
  return del(`/api/v1/utilities/kinds/${id}`);
}

/** 基本户列表（电费多户） */

export function listUtilityBasicAccounts(category = 'electricity') {
  return get(`/api/v1/utilities/basic-accounts?category=${category}`);
}


export function createUtilityBasicAccount(category: string, payload: Record<string, unknown>) {
  return post(`/api/v1/utilities/basic-accounts?category=${category}`, payload);
}


export function updateUtilityBasicAccount(id: string, category: string, payload: Record<string, unknown>) {
  return put(`/api/v1/utilities/basic-accounts/${id}?category=${category}`, payload);
}


export function deleteUtilityBasicAccount(id: string, category = 'electricity') {
  return del(`/api/v1/utilities/basic-accounts/${id}?category=${category}`);
}

/** 基本户信息（兼容：默认户） */

export function getUtilityBasicInfo(category: string) {
  return get(`/api/v1/utilities/basic-info?category=${category}`);
}

/** 保存基本户信息 */

export function saveUtilityBasicInfo(category: string, data: Record<string, unknown>) {
  return put(`/api/v1/utilities/basic-info?category=${category}`, data);
}

/** 水/气月度记录列表 */

export function listUtilityMeterRecords(params: { category: string; month?: string; q?: string; meter_id?: string } = { category: 'water' }) {
  const query = new URLSearchParams();
  query.set('category', params.category);
  if (params.month) query.set('month', params.month);
  if (params.q) query.set('q', params.q);
  if (params.meter_id) query.set('meter_id', params.meter_id);
  return get(`/api/v1/utilities/meter-records?${query.toString()}`);
}


export function createUtilityMeterRecord(payload: Record<string, unknown>) {
  return post('/api/v1/utilities/meter-records', payload);
}


export function updateUtilityMeterRecord(id: string, payload: Record<string, unknown>) {
  return put(`/api/v1/utilities/meter-records/${id}`, payload);
}


export function deleteUtilityMeterRecord(id: string) {
  return del(`/api/v1/utilities/meter-records/${id}`);
}

// ---- 水/气表计配置（utility_meters） ----

export function listUtilityMeters(params: { category: string; enabled?: boolean } = { category: 'water' }) {
  const query = new URLSearchParams();
  query.set('category', params.category);
  if (params.enabled) query.set('enabled', 'true');
  return get(`/api/v1/utilities/meters?${query.toString()}`);
}


export function createUtilityMeter(payload: Record<string, unknown>) {
  return post('/api/v1/utilities/meters', payload);
}


export function updateUtilityMeter(id: string, payload: Record<string, unknown>) {
  return put(`/api/v1/utilities/meters/${id}`, payload);
}


export function deleteUtilityMeter(id: string) {
  return del(`/api/v1/utilities/meters/${id}`);
}

/** 表计配置拖动排序：按传入 id 顺序批量更新 sort_order */

export function sortUtilityMeters(category: string, ids: string[]) {
  return put('/api/v1/utilities/meters/sort', { category, ids });
}

/** 分时电价规则：尖峰平谷月份设定 + 各时段单价 */

export function listUtilityTariffRules(category = 'electricity') {
  return get(`/api/v1/utilities/tariff-rules?category=${category}`);
}


export function createUtilityTariffRule(category: string, payload: Record<string, unknown>) {
  return post(`/api/v1/utilities/tariff-rules?category=${category}`, payload);
}


export function updateUtilityTariffRule(id: string, category: string, payload: Record<string, unknown>) {
  return put(`/api/v1/utilities/tariff-rules/${id}?category=${category}`, payload);
}


export function deleteUtilityTariffRule(id: string, category = 'electricity') {
  return del(`/api/v1/utilities/tariff-rules/${id}?category=${category}`);
}

// ---- 光伏账单管理（与电费共用「日常事务-电费」知识库，kind=solar_bill 隔离） ----

/** 光伏账单字段提取：复用知识库 summary_model_id 提取光伏字段写入 custom_metadata */

export function extractSolarBill(kbId: string, knowledgeId: string) {
  return post(`/api/v1/knowledge-bases/${kbId}/knowledge/${knowledgeId}/extract-solar-bill`, {}, { timeout: 600000 });
}

/** 光伏账单记录列表（每份账单一条） */

export function listSolarBillRecords(kbId: string, params: {
  q?: string;
  date_from?: string;
  date_to?: string;
  status?: string;
  page?: number;
  page_size?: number;
} = {}) {
  const query = new URLSearchParams();
  if (params.q) query.set('q', params.q);
  if (params.date_from) query.set('date_from', params.date_from);
  if (params.date_to) query.set('date_to', params.date_to);
  if (params.status) query.set('status', params.status);
  if (params.page && params.page > 1) query.set('page', String(params.page));
  if (params.page_size) query.set('page_size', String(params.page_size));
  const qs = query.toString();
  return get(`/api/v1/knowledge-bases/${kbId}/solar-bill-records${qs ? `?${qs}` : ''}`);
}

// ---- 租户费用核算（电费按市电账单子项比例分摊 + 宿舍定额 + 水费按表计） ----


export function listBillingTenants() {
  return get('/api/v1/billing/tenants');
}


export function createBillingTenant(payload: Record<string, unknown>) {
  return post('/api/v1/billing/tenants', payload);
}


export function getBillingTenant(id: string) {
  return get(`/api/v1/billing/tenants/${id}`);
}


export function updateBillingTenant(id: string, payload: Record<string, unknown>) {
  return put(`/api/v1/billing/tenants/${id}`, payload);
}


export function deleteBillingTenant(id: string) {
  return del(`/api/v1/billing/tenants/${id}`);
}


export function listBillingTimeMeters(tenantId: string) {
  return get(`/api/v1/billing/tenants/${tenantId}/meters`);
}


export function createBillingTimeMeter(tenantId: string, payload: Record<string, unknown>) {
  return post(`/api/v1/billing/tenants/${tenantId}/meters`, payload);
}


export function updateBillingTimeMeter(id: string, payload: Record<string, unknown>) {
  return put(`/api/v1/billing/meters/${id}`, payload);
}


export function deleteBillingTimeMeter(id: string) {
  return del(`/api/v1/billing/meters/${id}`);
}


export function getBillingTimeReading(meterId: string, month: string) {
  return get(`/api/v1/billing/meters/${meterId}/readings?month=${month}`);
}


export function saveBillingTimeReading(meterId: string, payload: Record<string, unknown>) {
  return put(`/api/v1/billing/meters/${meterId}/readings`, payload);
}


export function listBillingWaterMeters(tenantId: string) {
  return get(`/api/v1/billing/tenants/${tenantId}/water-meters`);
}


export function createBillingWaterMeter(tenantId: string, payload: Record<string, unknown>) {
  return post(`/api/v1/billing/tenants/${tenantId}/water-meters`, payload);
}


export function updateBillingWaterMeter(id: string, payload: Record<string, unknown>) {
  return put(`/api/v1/billing/water-meters/${id}`, payload);
}


export function deleteBillingWaterMeter(id: string) {
  return del(`/api/v1/billing/water-meters/${id}`);
}


export function getBillingWaterReading(meterId: string, month: string) {
  return get(`/api/v1/billing/water-meters/${meterId}/readings?month=${month}`);
}


export function saveBillingWaterReading(meterId: string, payload: Record<string, unknown>) {
  return put(`/api/v1/billing/water-meters/${meterId}/readings`, payload);
}


export function listBillingWaterReadings(params: { month?: string } = {}) {
  const qs = params.month ? `?month=${params.month}` : ''
  return get(`/api/v1/billing/water-readings${qs}`);
}


export function saveBillingTenantItems(tenantId: string, payload: Record<string, unknown>) {
  return put(`/api/v1/billing/tenants/${tenantId}/items`, payload);
}


export function saveBillingTenantRefs(tenantId: string, payload: Record<string, unknown>) {
  return put(`/api/v1/billing/tenants/${tenantId}/refs`, payload);
}


export function listBillingRecords(tenantId: string) {
  return get(`/api/v1/billing/tenants/${tenantId}/records`);
}


export function generateBillingRecord(tenantId: string, payload: Record<string, unknown>) {
  return post(`/api/v1/billing/tenants/${tenantId}/records`, payload, { timeout: 300000 });
}

/**
 * 按月份批量重新核算（第 43 轮）。
 *
 * months 为空 → 重算该租户全部月份；非空 → 只重算所选月份。
 * 后端从**上游源头**重取市电/光伏账单与电水气核算后覆写记录，
 * 不复用 billing_records 旧缓存，因此能修回历史脏值（如 147.32 → 9821）。
 */
export function regenerateBillingRecords(tenantId: string, months: string[] = []) {
  return post(`/api/v1/billing/tenants/${tenantId}/records/regenerate`, { months }, { timeout: 300000 });
}

/**
 * 按账单周期重算**全部使用单位**（第 43 轮，业主视角用）。
 *
 * 重庆星达（业主）没有自己的 billing_records 行，费用清单由前端从市电账单现算；
 * 但「重新核算」仍要真的从上游重取，故走这个跨租户入口。
 */
export function regenerateBillingByPeriod(months: string[] = []) {
  return post(`/api/v1/billing/records/regenerate-by-period`, { months }, { timeout: 300000 });
}


export function getBillingRecord(id: string) {
  return get(`/api/v1/billing/records/${id}`);
}

/** 更新账单（备注 / 宿舍·水费金额等人工调整项；核算值仍由生成管线固化）。 */
export function updateBillingRecord(id: string, payload: Record<string, unknown>) {
  return put(`/api/v1/billing/records/${id}`, payload);
}


export function deleteBillingRecord(id: string) {
  return del(`/api/v1/billing/records/${id}`);
}

