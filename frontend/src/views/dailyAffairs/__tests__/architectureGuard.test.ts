/**
 * 防跑偏架构守卫（第 86 轮）。
 *
 * 目的：把「同类页面各写一套」的历史债变成 CI 红灯。
 * 每次 `npm test` 与 CI quality-gate 必跑，**严禁放宽白名单或 skip**。
 *
 * 守卫清单（对应 AGENTS.md §11）：
 *   1. 页头：顶层模块入口必须 StandardPageHeader
 *   2. 列宽：禁空采样 colWidthOf / 禁末列 minWidth 吸富余
 *   3. 字段行：禁私写字段配置行样式
 *   4. 抽屉壳：业务页面禁 <t-drawer / 禁自绘拖拽条
 *   5. 文案：禁 AI 废话与冗余按钮
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = join(HERE, '..', '..', '..')
const DA = join(SRC, 'views', 'dailyAffairs')
const BIZ = join(SRC, 'components', 'business')

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) walk(full, out)
    else if (/\.(vue|ts)$/.test(name) && !/\.test\.ts$/.test(name)) out.push(full)
  }
  return out
}
const read = (p: string) => readFileSync(p, 'utf8')
/** 去掉注释后再做结构守卫：历史注释里提到 <t-drawer> / 自绘手柄不算违规。 */
const stripComments = (src: string) => src
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1')
const rel = (p: string) => relative(SRC, p).replace(/\\/g, '/')

// ---------------------------------------------------------------------------
// ① 页头守卫
// ---------------------------------------------------------------------------
test('守卫1 页头：顶层模块入口必须接入 StandardPageHeader', () => {
  const entries = [
    'HrManagement.vue',
    'InvoiceManagement.vue',
    'UtilitiesManagement.vue',
    'FleetManagement.vue',
    'ContractManagement.vue',
    'RegulationManagement.vue',
    'AwardPunishManagement.vue',
  ]
  for (const f of entries) {
    const src = read(join(DA, f))
    assert.match(src, /<StandardPageHeader/, `${f} 未接入 StandardPageHeader`)
    assert.match(src, /import StandardPageHeader from '@\/components\/business\/StandardPageHeader\.vue'/,
      `${f} 必须从 components/business 引入页头`)
  }
  // 首页是卡片导航，不是模块页：显式列入豁免（改写时需同步本行）
  const home = read(join(DA, 'DailyAffairsHome.vue'))
  assert.doesNotMatch(home, /<StandardPageHeader/, '首页豁免：不应挂模块页头')
})

// ---------------------------------------------------------------------------
// ② 列宽守卫
// ---------------------------------------------------------------------------
test('守卫2 列宽：禁止 colWidthOf 空采样数组', () => {
  const bad: string[] = []
  for (const p of walk(DA).concat(walk(BIZ))) {
    const src = read(p)
    if (/colWidthOf\(\s*[^,)]+,\s*[^,)]+,\s*\[\s*\]\s*[,)]/.test(src)) bad.push(rel(p))
  }
  assert.deepEqual(bad, [], `以下文件给 colWidthOf 传了空采样数组（列宽会退化成表头宽度）：${bad.join(', ')}`)
})

test('守卫2 列宽：数据末列不得私写 minWidth 吸纳富余', () => {
  const bad: string[] = []
  for (const p of walk(DA).concat(walk(BIZ))) {
    const src = read(p)
    // 匹配 `i === arr.length - 1 ... minWidth` 这类末列特判
    if (/length\s*-\s*1\s*\)[^\n]{0,80}minWidth/.test(src)) bad.push(rel(p))
  }
  assert.deepEqual(bad, [], `以下文件让末列吸富余（必须用 withSpacerColumn）：${bad.join(', ')}`)
})

test('守卫2 列宽：列表页必须使用隐形尾列', () => {
  for (const f of ['FleetRecordList.vue', 'HrManagement.vue', 'InvoiceManagement.vue', 'UtilitiesManagement.vue']) {
    assert.match(read(join(DA, f)), /withSpacerColumn\(/, `${f} 必须追加 withSpacerColumn`)
  }
})

// ---------------------------------------------------------------------------
// ③ 字段行守卫
// ---------------------------------------------------------------------------
const FIELD_ROW_WHITELIST = new Set([
  'views/dailyAffairs/FleetCertPanel.vue', // 仅保留 items 子行 / 细项行（sub-row / child-row）
  'components/business/StandardFieldConfigList.vue',
])

test('守卫3 字段行：禁止私写字段配置行 / 表头样式', () => {
  const bad: string[] = []
  for (const p of walk(DA).concat(walk(BIZ))) {
    const key = rel(p)
    if (FIELD_ROW_WHITELIST.has(key)) continue
    const src = read(p)
    if (/class="field-config-row"/.test(src) || /class="field-colhead"/.test(src) || /field-config-title/.test(src)) {
      bad.push(key)
    }
  }
  assert.deepEqual(bad, [], `以下文件私写字段配置行（必须用 StandardFieldConfigList）：${bad.join(', ')}`)
})

test('守卫3 字段行：设置抽屉必须复用中台字段列表', () => {
  const panel = read(join(DA, 'FleetCertPanel.vue'))
  assert.match(panel, /<StandardFieldConfigList/, 'FleetCertPanel 必须使用 StandardFieldConfigList')
  const drawer = read(join(BIZ, 'StandardSettingDrawer.vue'))
  assert.match(drawer, /FleetCertPanel/, '设置抽屉必须经 FleetCertPanel 走六同步链路')
})

// ---------------------------------------------------------------------------
// ④ 抽屉壳守卫
// ---------------------------------------------------------------------------
const DRAWER_WHITELIST = new Set([
  'components/business/StandardSettingDrawer.vue',
  'components/business/StandardDetailDrawer.vue',
  'components/settings/SettingDrawer.vue',
])

test('守卫4 抽屉：业务页面禁止新增 <t-drawer>', () => {
  const bad: string[] = []
  for (const p of walk(DA).concat(walk(BIZ))) {
    const key = rel(p)
    if (DRAWER_WHITELIST.has(key)) continue
    if (/<t-drawer[\s>]/.test(stripComments(read(p)))) bad.push(key)
  }
  assert.deepEqual(bad, [], `以下文件私写 <t-drawer>（必须 StandardDetailDrawer / StandardSettingDrawer）：${bad.join(', ')}`)
})

test('守卫4 抽屉：禁止自绘拖拽条', () => {
  const bad: string[] = []
  // 第 96 轮：拖拽手柄只允许两个官方实现 —— 上游 PanelResizeHandle 与
  // 二开 DaDrawerResizeHandle；其余页面私写的 resize-handle / resize-line 一律拦截。
  const OFFICIAL = new Set(['DaDrawerResizeHandle.vue', 'PanelResizeHandle.vue'])
  for (const p of walk(DA).concat(walk(BIZ))) {
    if (OFFICIAL.has(p.split(/[\\/]/).pop() || '')) continue
    const src = stripComments(read(p))
    if (/class="[^"]*resize-handle/.test(src) || /class="[^"]*resize-line/.test(src)) bad.push(rel(p))
  }
  assert.deepEqual(bad, [], `以下文件自绘拖拽条（必须 PanelResizeHandle / DaDrawerResizeHandle）：${bad.join(', ')}`)
  const setting = read(join(SRC, 'components', 'settings', 'SettingDrawer.vue'))
  assert.match(setting, /<PanelResizeHandle v-else/, 'SettingDrawer 默认必须复用上游 PanelResizeHandle')
  assert.match(setting, /<DaDrawerResizeHandle v-if="handleVariant === 'da'"/, '二开手柄必须是显式 da 分支')
})

// ---------------------------------------------------------------------------
// ⑤ 文案守卫
// ---------------------------------------------------------------------------
const AI_CLICHES = [
  '您可以', '为您', '请点击下方', '让我来', '希望以上', '以上就是', '温馨提示',
  '点击此处', '立即查看详情', '保存并关闭',
]
test('守卫5 文案：禁止 AI 废话与冗余按钮文案', () => {
  const bad: string[] = []
  for (const p of walk(DA).concat(walk(BIZ))) {
    const src = read(p)
    for (const w of AI_CLICHES) {
      // 注释里出现也拦（防止复制粘贴时带回来）
      if (src.includes(w)) bad.push(`${rel(p)} ← ${w}`)
    }
  }
  assert.deepEqual(bad, [], `以下位置出现违禁文案：${bad.join(', ')}`)
})

test('守卫5 文案：空值必须是空串而不是破折号', () => {
  const bad: string[] = []
  for (const p of walk(DA).concat(walk(BIZ))) {
    const src = read(p)
    // 单元格渲染里的 '—' 一律拦（注释/文档不算：只查 return 语句与模板插值）
    if (/return\s+['"]—['"]/.test(src)) bad.push(rel(p))
  }
  assert.deepEqual(bad, [], `以下文件仍用 — 表示空值：${bad.join(', ')}`)
})
