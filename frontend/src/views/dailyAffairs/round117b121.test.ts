// 第 117-B12.1 轮前端单测：4 项缺陷修复的契约锁定。
//
// 覆盖：
//  ① 所属期文案全分类统一（去掉「水电气」限定）；
//  ② 弹窗层级：抽屉内确认弹窗 z-index 高于抽屉（--z-drawer 2500 → 3000）；
//  ③ 删除边界：deleted_file 不再二次调 deleteFiles；列表/抽屉确认提醒级联删源文件；
//  ④ 历史记录：移除「仍关联 N 条」阻断，改级联删除 + 二次确认文案。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(HERE, '../..')
const readIn = (rel: string): string => fs.readFileSync(path.join(SRC, rel), 'utf8')
const stripComments = (src: string): string =>
  src.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

const MGMT = readIn('views/dailyAffairs/InvoiceManagement.vue')
const HIST = readIn('views/dailyAffairs/InvoiceHistoryPanel.vue')
const SYNC = readIn('views/dailyAffairs/useBusinessListSync.ts')
const RENDERER = readIn('components/business/analytics/BlueprintRenderer.vue')

test('R117B121-1 所属期口径文案全分类统一（不再限定水电气）', () => {
  const code = stripComments(RENDERER)
  assert.match(code, /按所属期（默认取开票前一月）/, '主图副注必须为全分类统一口径文案')
  assert.ok(!code.includes('水电气默认取开票前一月'), '不得残留「水电气」限定')
})

test('R117B121-2 抽屉内确认弹窗 z-index 高于抽屉', () => {
  const code = stripComments(MGMT)
  // 抽屉 z-index = 2500（SettingDrawer 默认），弹窗必须显式设更高
  const dialogs = [...code.matchAll(/<t-dialog[^>]*>/g)].map((m) => m[0])
  const dup = dialogs.find((d) => d.includes('dupConfirmVisible'))
  assert.ok(dup, '必须有重复校验弹窗')
  assert.match(dup, /:z-index="3000"/, '重复校验弹窗 z-index 必须为 3000（高于抽屉 2500）')
  const del = dialogs.find((d) => d.includes('detailDeleteVisible'))
  assert.ok(del, '必须有抽屉删除二次确认弹窗')
  assert.match(del, /:z-index="3000"/, '删除确认弹窗 z-index 必须为 3000')
})

test('R117B121-3 列表删除确认提醒级联删源文件（情况 B）', () => {
  const code = stripComments(MGMT)
  assert.match(code, /const delCascadeFileCount = computed/, '必须有「删后无剩余」文件计数')
  assert.match(code, /data-del-cascade-tip/, '列表删除确认气泡必须有级联提醒节点')
  assert.match(code, /将连同源文件一并删除/, '提醒文案必须说明连同源文件一并删除')
})

test('R117B121-4 详情抽屉删除改二次确认并区分单页/最后一条', () => {
  const code = stripComments(MGMT)
  assert.match(code, /const detailDeleteVisible = ref\(false\)/, '必须有抽屉删除确认可见态')
  assert.match(code, /const detailDeleteText = computed/, '必须有删除确认文案计算')
  assert.match(code, /所选记录为源文件的唯一\/最后一条发票，删除后将连同源文件一并删除/, '单页/最后一条必须明确提醒')
  assert.match(code, /const onDetailDelete = \(\) => \{\n[ ]{2}if \(!currentRow\.value\) return\n[ ]{2}detailDeleteVisible\.value = true\n\}/, 'onDetailDelete 必须先弹确认而非直接删除')
  assert.match(code, /const onDetailDeleteConfirm = async/, '必须有确认后的执行函数')
})

test('R117B121-5 deleted_file 不再二次调 deleteFiles（防重复删除）', () => {
  const code = stripComments(SYNC)
  assert.match(code, /const cascadeDeletedIds = new Set<string>\(\)/, '必须区分后端已级联删除的文件')
  assert.match(code, /if \(res\?\.deleted_file\) cascadeDeletedIds\.add\(pd\.knowledgeId\)/, 'deleted_file 归入已删除集合')
  assert.ok(!/if \(res\?\.deleted_file\) fileDeleteIds\.add/.test(code), 'deleted_file 不得再进 deleteFiles 调用集合')
  assert.match(code, /removeRows\(new Set\(\[\.\.\.fileDeleteIds, \.\.\.cascadeDeletedIds\]\), pageKeys\)/, '本地移除必须覆盖两类文件')
})

test('R117B121-6 历史记录删除：移除阻断，改级联删除 + 二次确认文案', () => {
  const code = stripComments(HIST)
  // 阻断文案与守卫必须移除
  assert.ok(!code.includes('无法删除。请先清空对应发票记录后再删除源文件'), '不得残留阻断文案')
  assert.ok(!code.includes('请先清空对应发票记录后再删除源文件'), '不得残留阻断守卫提示')
  assert.ok(!/const blocked = targets\.filter/.test(code), 'removeSelected 不得再有 blocked 守卫')
  // 级联确认文案
  assert.match(code, /确认删除选中的 \$\{x\} 份源文件？将同时删除其解析关联的全部 \$\{n\} 条发票记录，且不可恢复/, '确认文案必须写明连带删除的发票条数')
  // 批量级联删除
  assert.match(code, /await batchDeleteKnowledge\(props\.kbId, ids\)/, '必须走批量接口一次性删除')
})

test('R117B121-7 后端迁移强制纠偏 + 内置标记（Go 源码契约）', () => {
  const mig = fs.readFileSync(path.join(SRC, '../../internal/handler/invoice_accounting_period_migration.go'), 'utf8')
  assert.match(mig, /s\.DataType = "month"/, '迁移必须把 text 强制纠偏为 month')
  assert.match(mig, /s\.Builtin = true/, '迁移必须给所属期标记内置（防再次被改成 text）')
  assert.match(mig, /Builtin:\s*true/, '标准配置必须带 Builtin: true')
  const ap = fs.readFileSync(path.join(SRC, '../../internal/application/service/invoice_accounting_period.go'), 'utf8')
  assert.ok(!ap.includes('accountingUtilityCategories'), 'DefaultAccountingPeriod 不得再按分类分支（全分类统一前一月）')
})
