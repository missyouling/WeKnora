// 第 114 轮前端契约：排序控件与工具栏同基准 / 历史记录跨 scope 引用取值。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  HISTORY_FIELDS, extractStatusText, fileFormatOf, fileSizeText, historyFieldValue, isHistorySource, parseStatusText,
} from './invoiceRefFields'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const SORT = read('../../components/business/BusinessSortSelect.vue')
const DRAWER = read('./InvoiceCardSettingsDrawer.vue')
const MGMT = read('./InvoiceManagement.vue')
const HIST = read('./InvoiceHistoryPanel.vue')
const PICKER = read('./SourceFieldPicker.vue')

test('R114-1 排序控件尺寸与同排控件一致（32 / 3px / 14px / 22）', () => {
  // 真机实测基准：.t-range-input 与 .bfs-select .t-input 均为 32 高、3 圆角、14 号字
  assert.match(SORT, /height:\s*32px/)
  assert.match(SORT, /border-radius:\s*var\(--td-radius-default,\s*3px\)/)
  assert.match(SORT, /font-size:\s*14px/)
  assert.match(SORT, /line-height:\s*22px/)
  // 不能再退回 small（28 高 / 6 圆角 / 12 号字）
  assert.ok(!/size="small"/.test(SORT.slice(SORT.indexOf('<template'), SORT.indexOf('<script'))), '排序控件不得使用 size="small"')
  assert.ok(!SORT.slice(SORT.indexOf('<style')).includes('28px'), '不得保留 28px 高度')
})

test('R114-2 历史记录工具栏不再有「全部状态」下拉', () => {
  assert.ok(!/placeholder:\s*'全部状态'/.test(HIST), '仍存在「全部状态」筛选')
  assert.ok(!/'__all__'/.test(HIST), '仍存在 status 的 __all__ 取值')
  // 保留下来的控件（第 117-B12.2 轮：日期区间已移除，改为关键词搜索）
  assert.match(HIST, /placeholder: '全部来源'/)
  assert.match(HIST, /key: 'keyword', type: 'keyword'/)
  assert.match(HIST, /BusinessSortSelect/)
})

test('R114-3 引用池同时覆盖 invoice 与 invoice-history 两个 scope', () => {
  assert.match(DRAWER, /const HISTORY_REF_SCOPE = 'invoice-history'/)
  assert.match(DRAWER, /const refSources = computed/)
  assert.match(DRAWER, /out\.push\(\{ scope: 'invoice', category: c \}\)/)
  assert.match(DRAWER, /out\.push\(\{ scope: HISTORY_REF_SCOPE, category: HISTORY_REF_CATEGORY \}\)/)
  // 候选选择器必须收多 scope（sources），不能再只传 source-scope
  assert.match(DRAWER, /<SourceFieldPicker[^>]*:sources="refSources"/)
  assert.ok(!/:source-scope="'invoice'"/.test(DRAWER), '仍只加载单个 scope')
})

test('R114-4 选择器把 scope 带进 source（否则同名字段无法区分来源）', () => {
  assert.match(PICKER, /scope:\s*src\.scope/)
  assert.match(PICKER, /if \(o\.scope\) source\.scope = o\.scope/)
  assert.match(DRAWER, /const src = o\.source \|\| \{\}/)
  assert.match(DRAWER, /scope: String\(src\.scope \|\| 'invoice'\)/)
  // 字段名/分类也必须从 source 读（旧实现读 o.category/o.field，恒为空）
  assert.match(DRAWER, /const rawCategory = String\(src\.category \|\| o\.category \|\| ''\)/)
})

test('R114-5 历史记录字段取值：文件名优先 title、大小/格式/状态口径一致', () => {
  const row = {
    knowledgeTitle: '顺丰速运快递费20261204.pdf',
    fileName: '2026.11月发票.pdf',
    fileSize: 57555,
    linkedCount: 2,
    parseStatus: 'completed',
    extractStatus: 'success',
    createdAt: '2026-12-11T03:30:21Z',
    invoiceType: '快递费',
  }
  // 铁律：展示重命名后的 title，而不是原始 file_name
  assert.equal(historyFieldValue('fileName', row), '顺丰速运快递费20261204.pdf')
  assert.equal(historyFieldValue('fileFormat', row), 'PDF')
  assert.equal(historyFieldValue('fileSize', row), '56.2 KB')
  assert.equal(historyFieldValue('linkedCount', row), '2 条')
  // 第 115 轮：完成态文案统一为「解析完成」（与历史列表/导出同一口径）
  assert.equal(historyFieldValue('parseStatus', row), '解析完成')
  assert.equal(historyFieldValue('extractStatus', row), '提取成功')
  assert.equal(historyFieldValue('docType', row), '快递费')
  assert.equal(historyFieldValue('createdAt', row), '2026-12-11 03:30:21')
  // title 缺失时回退原始名
  assert.equal(historyFieldValue('fileName', { fileName: 'a.pdf' }), 'a.pdf')
  // 非历史字段：返回 undefined（调用方继续走原链路）
  assert.equal(historyFieldValue('invoiceNo', row), undefined)
})

test('R114-6 纯函数边界：大小/格式/状态映射', () => {
  assert.equal(fileSizeText(900), '900 B')
  assert.equal(fileSizeText(57555), '56.2 KB')
  assert.equal(fileSizeText(2 * 1024 * 1024), '2.00 MB')
  assert.equal(fileSizeText(null), '')
  assert.equal(fileFormatOf('x.XML'), 'XML')
  assert.equal(fileFormatOf('noext'), '')
  assert.equal(parseStatusText('failed'), '解析失败')
  assert.equal(parseStatusText('completed'), '解析完成')
  assert.equal(parseStatusText('parsing'), '解析中')
  assert.equal(extractStatusText('manual'), '待补录')
  assert.equal(extractStatusText('extracting'), '提取中')
  assert.equal(isHistorySource({ scope: 'invoice-history' }), true)
  assert.equal(isHistorySource({ scope: 'invoice' }), false)
  assert.deepEqual([...HISTORY_FIELDS].slice(0, 3), ['fileName', 'fileFormat', 'fileSize'])
})

test('R114-7 列表/打印/导出共用同一套引用取值（不是只在单元格里写一遍）', () => {
  assert.match(MGMT, /const refSourceByKey = computed/)
  assert.match(MGMT, /const refFieldValue = \(row: any, key: string\)/)
  // 列表取值链
  assert.match(MGMT, /const invoiceColRawValue = \(row: any, key: string\): any => \{\s*const ref = refFieldValue\(row, key\)/)
  // 打印列表 / 导出 Excel
  assert.match(MGMT, /const catalogValueOf = \(row: InvoiceRow, key: string\): string => \{\s*\/\/[^\n]*\n\s*const ref = refFieldValue\(row, key\)/)
})

test('R114-8 详情抽屉：引用字段灰显只读且回填真实值', () => {
  const FORM = read('./businessDetailForm.ts')
  const SYNC = read('./sixWaySync.ts')
  assert.match(SYNC, /source\?: \{ category\?: string; field\?: string; scope\?: string; mode\?: string \} \| null/)
  assert.match(SYNC, /if \(src && typeof src === 'object'[^\n]*field\.source = src/)
  assert.match(FORM, /if \(\(x as any\)\.source\) meta\.readonly = true/)
  assert.match(MGMT, /if \(ref !== undefined && \(next\.data as any\)\[key\] === ''\)/)
})

test('R114-9 引用字段在列定义里保留 source 且不占用内置列 key', () => {
  assert.match(MGMT, /key: s\.source \? String\(s\.name\) : \(remarkPart \? String\(s\.name\) : invoiceFieldKeyOf\(String\(s\.name\)\)\)/)
  assert.match(MGMT, /source: s\.source \|\| undefined/)
})