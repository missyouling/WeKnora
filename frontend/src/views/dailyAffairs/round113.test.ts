// 第 113 轮前端契约：工具栏排序（数值/日期按语义比较）+ 两页接入。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  HISTORY_SORT_DEFAULT, HISTORY_SORT_OPTIONS, INVOICE_SORT_DEFAULT, INVOICE_SORT_OPTIONS,
  sortHistoryRows, sortInvoiceRows, toSortNumber, toSortTime,
} from './businessSort'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const MGMT = read('./InvoiceManagement.vue')
const HIST = read('./InvoiceHistoryPanel.vue')
const SELECT = read('../../components/business/BusinessSortSelect.vue')

test('R113-1 排序选项清单与指令一一对应，且默认值合法', () => {
  assert.deepEqual(INVOICE_SORT_OPTIONS.map((o) => o.value), [
    'invoiceDateDesc', 'invoiceDateAsc', 'totalDesc', 'totalAsc',
    'amountDesc', 'amountAsc', 'uploadDesc',
  ])
  assert.deepEqual(HISTORY_SORT_OPTIONS.map((o) => o.value), [
    'uploadDesc', 'uploadAsc', 'sizeDesc', 'sizeAsc', 'nameAsc',
  ])
  assert.ok(INVOICE_SORT_OPTIONS.some((o) => o.value === INVOICE_SORT_DEFAULT))
  assert.ok(HISTORY_SORT_OPTIONS.some((o) => o.value === HISTORY_SORT_DEFAULT))
  // 文案必须完整可读（不允许「从高到」这类截断写法）
  for (const o of [...INVOICE_SORT_OPTIONS, ...HISTORY_SORT_OPTIONS]) {
    assert.ok(o.label.endsWith('）') || o.label.endsWith('Z'), `排序文案不完整：${o.label}`)
  }
})

test('R113-2 金额按数值比较，绝不按字符串字典序（"90" 不能大于 "1000"）', () => {
  const rows = [
    { rowKey: 'a', totalAmount: 90 },
    { rowKey: 'b', totalAmount: 1000 },
    { rowKey: 'c', totalAmount: 300 },
  ]
  assert.deepEqual(sortInvoiceRows(rows, 'totalDesc').map((r) => r.totalAmount), [1000, 300, 90])
  assert.deepEqual(sortInvoiceRows(rows, 'totalAsc').map((r) => r.totalAmount), [90, 300, 1000])
  // 字符串金额（导出/历史数据里带千分位）同样按数值排
  const strs = [{ totalAmount: '1,000.00' }, { totalAmount: '90.50' }]
  assert.deepEqual(sortInvoiceRows(strs, 'totalDesc').map((r) => r.totalAmount), ['1,000.00', '90.50'])
})

test('R113-3 日期按时间戳比较（跨月/跨年正确），且空值恒排末尾', () => {
  const rows = [
    { invoiceDate: '2026-01-05' },
    { invoiceDate: '2025-12-31' },
    { invoiceDate: '' },
    { invoiceDate: '2026-12-04' },
  ]
  assert.deepEqual(sortInvoiceRows(rows, 'invoiceDateDesc').map((r) => r.invoiceDate),
    ['2026-12-04', '2026-01-05', '2025-12-31', ''])
  assert.deepEqual(sortInvoiceRows(rows, 'invoiceDateAsc').map((r) => r.invoiceDate),
    ['2025-12-31', '2026-01-05', '2026-12-04', ''])
  // 带时分秒的上传时间同样可排
  const ups = [{ createdAt: '2026-12-11 09:00:00' }, { createdAt: '2026-12-11 11:30:21' }]
  assert.deepEqual(sortInvoiceRows(ups, 'uploadDesc').map((r) => r.createdAt),
    ['2026-12-11 11:30:21', '2026-12-11 09:00:00'])
})

test('R113-4 同值时保持原有顺序（稳定排序，切排序不抖）', () => {
  const rows = [{ rowKey: 'a', totalAmount: 100 }, { rowKey: 'b', totalAmount: 100 }, { rowKey: 'c', totalAmount: 100 }]
  assert.deepEqual(sortInvoiceRows(rows, 'totalDesc').map((r) => r.rowKey), ['a', 'b', 'c'])
  assert.deepEqual(sortInvoiceRows(rows, 'totalAsc').map((r) => r.rowKey), ['a', 'b', 'c'])
})

test('R113-5 历史记录：文件大小按数值、文件名按 A→Z、上传时间双向', () => {
  const rows = [
    { id: '1', title: 'b.pdf', fileSize: 900, raw: { created_at: '2026-12-01T10:00:00Z' } },
    { id: '2', title: 'A.pdf', fileSize: 10000, raw: { created_at: '2026-12-11T10:00:00Z' } },
    { id: '3', title: 'c.pdf', fileSize: 2048, raw: { created_at: '2026-11-01T10:00:00Z' } },
  ]
  assert.deepEqual(sortHistoryRows(rows, 'sizeDesc').map((r) => r.id), ['2', '3', '1'])
  assert.deepEqual(sortHistoryRows(rows, 'sizeAsc').map((r) => r.id), ['1', '3', '2'])
  assert.deepEqual(sortHistoryRows(rows, 'nameAsc').map((r) => r.id), ['2', '1', '3'])
  assert.deepEqual(sortHistoryRows(rows, 'uploadDesc').map((r) => r.id), ['2', '1', '3'])
  assert.deepEqual(sortHistoryRows(rows, 'uploadAsc').map((r) => r.id), ['3', '1', '2'])
})

test('R113-6 数值/时间解析对脏值是安全的（"-" / null / 非数字 → null）', () => {
  assert.equal(toSortNumber('-'), null)
  assert.equal(toSortNumber(''), null)
  assert.equal(toSortNumber('abc'), null)
  assert.equal(toSortNumber('¥1,234.5'), 1234.5)
  assert.equal(toSortTime('-'), null)
  assert.equal(toSortTime(''), null)
  // 非法月份 13：JS 会给出 Invalid Date，必须归一成 null 而不是 NaN 参与比较
  assert.equal(toSortTime('2026-13-01'), null)
})

test('R113-7 发票列表：排序接入 filteredRows（列表/打印/导出同源）', () => {
  assert.match(MGMT, /const sortValue = ref\(INVOICE_SORT_DEFAULT\)/)
  assert.match(MGMT, /const filteredRows = computed\(\(\) => sortInvoiceRows\(/)
  // 打印与导出都取 filteredRows —— 排序天然一致
  assert.match(MGMT, /filteredRows\.value\.filter\(r => r\.kind !== 'pending'\)/)
  // 行映射必须带上传时间，否则「上传时间（最新优先）」全为空
  assert.match(MGMT, /createdAt: r\.knowledge_created_at \|\| r\.created_at/)
})

test('R113-8 历史记录：排序接入 filteredRows，且默认按上传时间倒序', () => {
  assert.match(HIST, /const sortValue = ref\(HISTORY_SORT_DEFAULT\)/)
  assert.match(HIST, /return sortHistoryRows\(kept, sortValue\.value\)/)
})

test('R113-9 排序控件挂在筛选区尾插槽，宽度不收缩（文案零截断）', () => {
  assert.match(MGMT, /<template #type-extra>[\s\S]{0,200}<BusinessSortSelect/)
  assert.match(HIST, /<template #type-extra>[\s\S]{0,200}<BusinessSortSelect/)
  assert.match(SELECT, /data-business-sort/)
  // 第 114 轮：宽度按 14px 字号的 12 字文案倒推为 232px（208px 会截断）
  assert.match(SELECT, /width: 232px/)
  assert.match(SELECT, /flex: 0 0 auto/)
  assert.match(SELECT, /white-space: nowrap/)
  // 排序不是筛选：不得写进 filterState
  assert.ok(!/filterState[^\n]*sort/i.test(MGMT), '排序不得进 filterState')
})