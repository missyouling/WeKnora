/**
 * 发票模块内的跨 scope 字段取值（第 114 轮）。
 *
 * 背景：业务分类可以引用「历史记录」的列（文件名 / 文件格式 / 文件大小 / 归属分类 /
 * 关联记录 / 解析状态 / 提取状态 / 上传时间 / 异常说明）。这些值不在发票记录里，
 * 而在它所属的**源文件**上。旧实现只按字段名去 `row[key]` 取，必然拿到空值 ——
 * 真机表现就是「引用成功、整列 `-`」。
 *
 * 这里把「历史记录字段 → 值」收口成一个纯函数，列表单元格、详情抽屉、打印与导出
 * 全部走它，避免四处各写一份口径（第 113 轮排序就吃过这个亏）。
 *
 * 口径与 `InvoiceHistoryPanel` 的列渲染保持一致：
 * · 文件名优先 `title`（重命名后的新名），没有才回退原始 `file_name`；
 * · 文件大小用 KB/MB 文本（与历史列表同格式）；
 * · 两个状态列输出中文标签，而不是 back-end 原始枚举。
 */

/** 历史记录字段键（与 InvoiceHistoryPanel 的 HIST_LABELS 一一对应）。 */
export const HISTORY_FIELDS = [
  'fileName', 'fileFormat', 'fileSize', 'docType', 'linkedCount',
  'parseStatus', 'extractStatus', 'createdAt', 'errorNote',
] as const

export type HistoryFieldKey = (typeof HISTORY_FIELDS)[number]

/** 行上可用的源文件上下文（InvoiceRow 里这几个字段都有）。 */
export interface FileContextRow {
  knowledgeTitle?: string
  fileName?: string
  fileType?: string
  fileSize?: number | string | null
  linkedCount?: number | string | null
  createdAt?: string
  parseStatus?: string
  extractStatus?: string
  extractError?: string
  invoiceType?: string
  category?: string
  [k: string]: any
}

export function fileFormatOf(name: string): string {
  const m = String(name || '').match(/\.([^.]+)$/)
  return m ? m[1].toUpperCase() : ''
}

export function fileSizeText(v: unknown): string {
  // null / undefined / 空串不是「0 字节」，必须留空 —— 否则引用列会显示 `0 B`。
  if (v === null || v === undefined || v === '') return ''
  const n = Number(v)
  if (!Number.isFinite(n)) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(2)} MB`
}

export function parseStatusText(s: string): string {
  switch (String(s || '')) {
    case 'completed': return '解析完成'
    case 'failed': return '解析失败'
    case 'pending':
    case 'processing':
    case 'parsing':
    case 'finalizing': return '解析中'
    case 'deleting': return '删除中'
    default: return s ? '待解析' : ''
  }
}

export function extractStatusText(s: string): string {
  switch (String(s || '')) {
    case 'success':
    case 'completed': return '提取成功'
    case 'failed': return '提取失败'
    case 'pending':
    case 'processing':
    case 'extracting': return '提取中'
    case 'manual': return '待补录'
    default: return s ? '待提取' : ''
  }
}

/** 取某个历史记录字段在给定行上的展示值；非历史字段返回 undefined。 */
export function historyFieldValue(key: string, row: FileContextRow | null | undefined): string | undefined {
  if (!row) return undefined
  const k = String(key || '')
  const displayName = String(row.knowledgeTitle || '').trim() || String(row.fileName || '').trim()
  switch (k) {
    case 'fileName':
      return displayName
    case 'fileFormat':
      return fileFormatOf(displayName || String(row.fileName || ''))
    case 'fileSize':
      return fileSizeText(row.fileSize)
    case 'docType':
      return String(row.invoiceType || row.category || '')
    case 'linkedCount': {
      const n = Number(row.linkedCount)
      return Number.isFinite(n) && n > 0 ? `${n} 条` : ''
    }
    case 'parseStatus':
      return parseStatusText(String(row.parseStatus || ''))
    case 'extractStatus':
      return extractStatusText(String(row.extractStatus || ''))
    case 'createdAt':
      return String(row.createdAt || '').replace('T', ' ').slice(0, 19)
    case 'errorNote':
      return String(row.extractError || '')
    default:
      return undefined
  }
}

/** 该字段来源是否是历史记录（invoice-history）。 */
export function isHistorySource(src: any): boolean {
  return !!src && String(src.scope || '') === 'invoice-history'
}