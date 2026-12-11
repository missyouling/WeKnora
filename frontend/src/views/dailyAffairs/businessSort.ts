/**
 * 列表排序（第 113 轮）。
 *
 * 为什么单独成文件：排序必须**同口径**作用于「列表展示 / 打印列表 / 导出 Excel」三处。
 * 三处各自写一遍比较函数，必然出现「界面按金额降序、导出却按字符串字典序」——
 * 典型症状是 `"90" > "1000"`。这里收口成纯函数，页面只在 `filteredRows` 上过一道。
 *
 * 数值与日期一律按**语义**比较：
 *  · 金额/数量：转 Number 后比较，`-`/空/非法值参与排序时统一排到末尾；
 *  · 日期：`YYYY-MM-DD` 与 `YYYY-MM-DD HH:mm:ss` 都转时间戳比较，不用字符串字典序；
 *  · 并列时按原始下标稳定排序，避免切换排序时同值行跳动。
 */

export interface SortOption {
  label: string
  value: string
}

/** 发票业务列表：默认开票日期最新优先。 */
export const INVOICE_SORT_OPTIONS: SortOption[] = [
  { label: '开票日期（最新优先）', value: 'invoiceDateDesc' },
  { label: '开票日期（最早优先）', value: 'invoiceDateAsc' },
  { label: '价税合计（从高到低）', value: 'totalDesc' },
  { label: '价税合计（从低到高）', value: 'totalAsc' },
  { label: '金额（从高到低）', value: 'amountDesc' },
  { label: '金额（从低到高）', value: 'amountAsc' },
  { label: '上传时间（最新优先）', value: 'uploadDesc' },
]

/** 历史记录列表：默认上传时间最新优先。 */
export const HISTORY_SORT_OPTIONS: SortOption[] = [
  { label: '上传时间（最新优先）', value: 'uploadDesc' },
  { label: '上传时间（最早优先）', value: 'uploadAsc' },
  { label: '文件大小（从大到小）', value: 'sizeDesc' },
  { label: '文件大小（从小到大）', value: 'sizeAsc' },
  { label: '文件名（A → Z）', value: 'nameAsc' },
]

export const INVOICE_SORT_DEFAULT = 'invoiceDateDesc'
export const HISTORY_SORT_DEFAULT = 'uploadDesc'

/** 数值化：把 `12,345.60` / `-` / `null` 统一成 number | null。 */
export function toSortNumber(v: unknown): number | null {
  if (v === null || v === undefined) return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const s = String(v).replace(/,/g, '').replace(/[¥￥\s]/g, '').trim()
  if (!s || s === '-' || s === '--') return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

/** 时间戳化：兼容 `2026-12-04`、`2026-12-04 10:00:00`、ISO 与毫秒。 */
export function toSortTime(v: unknown): number | null {
  if (v === null || v === undefined) return null
  if (v instanceof Date) return v.getTime()
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const s = String(v).trim()
  if (!s || s === '-') return null
  // `2026-12-04` 按本地零点解析，避免 UTC 偏移把日期整体挪一天。
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m) {
    const [, y, mo, d] = m
    const hh = s.match(/(\d{2}):(\d{2})(?::(\d{2}))?/)
    const year = Number(y)
    const month = Number(mo)
    const day = Number(d)
    // 显式范围守卫：JS 的 Date 会把 2026-13-01 滚成 2027-01-01、把 2026-02-30
    // 滚成 3 月 2 日 —— 脏值一旦被「修正」成合法时间，排序就会凭空插入一行。
    if (month < 1 || month > 12 || day < 1 || day > 31) return null
    const dt = new Date(year, month - 1, day,
      hh ? Number(hh[1]) : 0, hh ? Number(hh[2]) : 0, hh?.[3] ? Number(hh[3]) : 0)
    if (dt.getFullYear() !== year || dt.getMonth() !== month - 1 || dt.getDate() !== day) return null
    const t = dt.getTime()
    return Number.isFinite(t) ? t : null
  }
  const t = Date.parse(s)
  return Number.isFinite(t) ? t : null
}

/** 稳定排序骨架：空值恒排末尾（与升/降序无关），并列保持原顺序。 */
function stableSort<T>(rows: T[], pick: (r: T) => number | string | null, dir: 'asc' | 'desc'): T[] {
  const arr = rows.map((row, idx) => ({ row, idx }))
  arr.sort((a, b) => {
    const va = pick(a.row)
    const vb = pick(b.row)
    const na = va === null || va === undefined || va === ''
    const nb = vb === null || vb === undefined || vb === ''
    if (na && nb) return a.idx - b.idx
    if (na) return 1
    if (nb) return -1
    let cmp = 0
    if (typeof va === 'number' && typeof vb === 'number') cmp = va - vb
    else cmp = String(va).localeCompare(String(vb), 'zh-Hans-CN')
    if (cmp === 0) return a.idx - b.idx
    return dir === 'asc' ? cmp : -cmp
  })
  return arr.map((x) => x.row)
}

/** 发票列表行（结构与 InvoiceManagement.InvoiceRow 对齐，只取排序用到的键）。 */
export interface InvoiceSortableRow {
  invoiceDate?: string
  totalAmount?: number | string | null
  amount?: number | string | null
  createdAt?: string
  [k: string]: any
}

export function sortInvoiceRows<T extends InvoiceSortableRow>(rows: T[], sort: string): T[] {
  switch (sort) {
    case 'invoiceDateAsc':
      return stableSort(rows, (r) => toSortTime(r.invoiceDate), 'asc')
    case 'totalDesc':
      return stableSort(rows, (r) => toSortNumber(r.totalAmount), 'desc')
    case 'totalAsc':
      return stableSort(rows, (r) => toSortNumber(r.totalAmount), 'asc')
    case 'amountDesc':
      return stableSort(rows, (r) => toSortNumber(r.amount), 'desc')
    case 'amountAsc':
      return stableSort(rows, (r) => toSortNumber(r.amount), 'asc')
    case 'uploadDesc':
      return stableSort(rows, (r) => toSortTime(r.createdAt), 'desc')
    case 'invoiceDateDesc':
    default:
      return stableSort(rows, (r) => toSortTime(r.invoiceDate), 'desc')
  }
}

/** 历史记录行（结构与 InvoiceHistoryPanel.HistRow 对齐）。 */
export interface HistorySortableRow {
  fileName?: string
  title?: string
  fileSize?: number | string | null
  raw?: any
  [k: string]: any
}

export function sortHistoryRows<T extends HistorySortableRow>(rows: T[], sort: string): T[] {
  switch (sort) {
    case 'uploadAsc':
      return stableSort(rows, (r) => toSortTime(r.raw?.created_at), 'asc')
    case 'sizeDesc':
      return stableSort(rows, (r) => toSortNumber(r.fileSize), 'desc')
    case 'sizeAsc':
      return stableSort(rows, (r) => toSortNumber(r.fileSize), 'asc')
    case 'nameAsc':
      return stableSort(rows, (r) => String(r.title || r.fileName || '').toLowerCase(), 'asc')
    case 'uploadDesc':
    default:
      return stableSort(rows, (r) => toSortTime(r.raw?.created_at), 'desc')
  }
}