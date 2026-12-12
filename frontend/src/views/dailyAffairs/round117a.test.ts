// 第 117-A 轮：列表状态清理的契约测试。
//
// 真实事故：切到「电话费」后请求超时，表格显示「暂无数据」，但底部仍挂着
// 上一个分类的 `合计（共 2 条）404,511.28` —— 用户会把这个数字当成当前分类
// 的金额。超时/失败意味着「本次结果不可知」，任何旧数字都不能留在界面上
// 冒充新分类的数据。
//
// 本测试锁死三条清理路径：reset（切分类）、超时、失败。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const MGMT = fs.readFileSync(path.join(HERE, 'InvoiceManagement.vue'), 'utf8')

test('R117A-1 存在统一的列表状态清理函数', () => {
  assert.match(
    MGMT,
    /function resetInvoiceListState\(\)\s*\{/,
    '必须抽出一个统一的清理函数（否则三处调用容易漏）',
  )
  // 必须同时清行、合计、勾选 —— 少清任何一项都会留下误导性残留。
  const body = MGMT.slice(
    MGMT.indexOf('function resetInvoiceListState()'),
    MGMT.indexOf('function resetInvoiceListState()') + 600,
  )
  assert.match(body, /invoiceRows\.value = \[\]/, '必须清空行')
  assert.match(body, /invoiceSummary\.value = \{/, '必须清空合计')
  assert.match(body, /selectedRowKeys\.value = \[\]/, '必须清空勾选（否则合计会按旧勾选算）')
})

test('R117A-2 切分类（reset）路径复用清理函数', () => {
  const resetIdx = MGMT.indexOf('if (reset) {')
  assert.ok(resetIdx > 0, '必须有 reset 分支')
  const seg = MGMT.slice(resetIdx, resetIdx + 700)
  assert.match(seg, /resetInvoiceListState\(\)/, 'reset 分支必须调用统一清理')
})

test('R117A-3 超时路径必须清空旧合计', () => {
  const idx = MGMT.indexOf("MessagePlugin.warning('列表加载超时")
  assert.ok(idx > 0, '必须有超时提示')
  // 提示之前的同一分支内必须有清理调用
  const seg = MGMT.slice(Math.max(0, idx - 900), idx)
  assert.match(
    seg,
    /resetInvoiceListState\(\)/,
    '超时分支必须清空行与合计（否则空表仍显示上一分类合计）',
  )
})

test('R117A-4 请求失败路径必须清空旧合计', () => {
  const idx = MGMT.indexOf("MessagePlugin.error(e?.message || '发票列表加载失败')")
  assert.ok(idx > 0, '必须有失败提示')
  const seg = MGMT.slice(Math.max(0, idx - 500), idx)
  assert.match(seg, /resetInvoiceListState\(\)/, '失败分支必须清空行与合计')
})

test('R117A-5 合计行由可见行派生（数据清空即消失）', () => {
  // 确保合计不是独立缓存的状态，而是从 footRows 计算出来的 ——
  // 这是「清空行 → 合计自动消失」的前提。
  assert.match(
    MGMT,
    /const footRows = computed\(\(\) => filteredRows\.value\.filter/,
    '合计行必须由可见行派生',
  )
  assert.match(
    MGMT,
    /const footData = computed\(\(\) => \{/,
    'footData 必须是 computed（随行变化自动重算）',
  )
})
