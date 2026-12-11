// 第 115.5 轮前端契约：浮动栏直出「重新解析 / 重新提取」双按钮（弃用双按钮气泡）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const MGMT = read('./InvoiceManagement.vue')
const HIST = read('./InvoiceHistoryPanel.vue')
const CONFIRM = read('../../components/business/CompactConfirm.vue')

test('R115.5-1 业务列表浮动栏直出「重新解析 / 重新提取」两个独立按钮', () => {
  // 两个按钮都在 batch-actions 里，各自带稳定 data 锚点
  assert.match(MGMT, /data-invoice-batch-reparse/, '缺少「重新解析」按钮锚点')
  assert.match(MGMT, /data-invoice-batch-reextract/, '缺少「重新提取」按钮锚点')
  // 文案必须直出，不能再藏在气泡里
  assert.match(MGMT, /@click="handleReExtract"[\s\S]{0,80}重新解析|重新解析/, '「重新解析」文案缺失')
  assert.match(MGMT, /@click="handleExtractOnly"[\s\S]{0,80}重新提取|重新提取/, '「重新提取」文案缺失')
})

test('R115.5-2 业务列表不得再出现双按钮气泡', () => {
  assert.ok(!/extractConfirmText/.test(MGMT), '气泡确认文案变量应已删除')
  assert.ok(!/extra-btn/.test(MGMT), 'extra-btn 应已从业务列表移除')
  // 重新提取按钮不得再被 CompactConfirm 包裹
  const idx = MGMT.indexOf('data-invoice-batch-reextract')
  assert.ok(idx > 0, '按钮锚点缺失')
  const around = MGMT.slice(Math.max(0, idx - 300), idx)
  assert.ok(!/CompactConfirm/.test(around), '「重新提取」不应再被确认气泡包裹')
})

test('R115.5-3 历史记录浮动栏同样直出两个按钮且顺序在前', () => {
  assert.match(HIST, /data-hist-batch-reparse/, '缺少「重新解析」按钮锚点')
  assert.match(HIST, /data-hist-batch-reextract/, '缺少「重新提取」按钮锚点')
  assert.ok(!/确定对所选记录重新提取/.test(HIST), '气泡文案应已删除')
  assert.ok(!/extra-btn/.test(HIST), 'extra-btn 应已从历史列表移除')
  // 顺序：重新解析 在 重新提取 之前
  const iParse = HIST.indexOf('data-hist-batch-reparse')
  const iExtract = HIST.indexOf('data-hist-batch-reextract')
  assert.ok(iParse > 0 && iExtract > iParse, '按钮顺序应为「重新解析」在前')
})

test('R115.5-4 两个动作语义分离：重新解析走 reparse，重新提取不发 reparse', () => {
  // 重新解析：必须调用 reparseKnowledge
  const reParseFn = MGMT.slice(MGMT.indexOf('const handleReExtract = async'))
  assert.match(reParseFn.slice(0, 2600), /reparseKnowledge\(/, '「重新解析」必须调用 reparseKnowledge')
  // 重新提取：不得调用 reparseKnowledge
  const reExtractFn = MGMT.slice(MGMT.indexOf('const handleExtractOnly = async'))
  const body = reExtractFn.slice(0, 2200)
  assert.ok(!/reparseKnowledge\(/.test(body), '「重新提取」绝不能调用 reparseKnowledge（0 增量）')
  assert.match(body, /extractBusinessDocument/, '「重新提取」必须调用提取接口')
})

test('R115.5-5 点击瞬间点亮状态条（同步赋值 uploadProgress）', () => {
  // 两个 handler 都必须在首个 await 之前同步写 uploadProgress
  const reParseFn = MGMT.slice(MGMT.indexOf('const handleReExtract = async')).slice(0, 2600)
  const beforeAwait = reParseFn.slice(0, reParseFn.indexOf('await'))
  assert.match(beforeAwait, /uploadProgress\.value\s*=/, '「重新解析」必须在 await 前同步点亮状态条')

  const reExtractFn = MGMT.slice(MGMT.indexOf('const handleExtractOnly = async')).slice(0, 2200)
  const beforeAwait2 = reExtractFn.slice(0, reExtractFn.indexOf('await'))
  assert.match(beforeAwait2, /uploadProgress\.value\s*=/, '「重新提取」必须在 await 前同步点亮状态条')
})

test('R115.5-6 双按钮均为白底描边（遵守 §10 唯一实心绿底）', () => {
  for (const anchor of ['data-invoice-batch-reparse', 'data-invoice-batch-reextract']) {
    const idx = MGMT.indexOf(anchor)
    assert.ok(idx > 0, `锚点 ${anchor} 缺失`)
    // 往回找该按钮的开始标签，必须带 variant="outline"
    const start = MGMT.lastIndexOf('<t-button', idx)
    const tag = MGMT.slice(start, idx)
    assert.match(tag, /variant="outline"/, `${anchor} 必须是白底描边按钮`)
  }
})

test('R115.5-7 CompactConfirm 双按钮死代码已清理（组件本体仍保留）', () => {
  assert.ok(!/extraBtn/.test(CONFIRM), 'extraBtn prop 应已移除')
  assert.ok(!/cc-extra/.test(CONFIRM), 'cc-extra 样式应已移除')
  // 组件仍须可用：删除确认等场景继续依赖它
  assert.match(CONFIRM, /t-popconfirm/, 'CompactConfirm 主路径必须保留')
})
