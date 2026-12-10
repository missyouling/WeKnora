// 第 106 轮前端契约测试：
//   1 重新提取三按钮（取消 / 仅提取 / 确定），且不得出现红底「删除」
//   2 新建卡片 & 新建胶囊删除气泡稳固（锚点贴靠触发器、操作组不被 v-if 卸载）
//   3 胶囊字体清晰（无常驻 will-change）+ `+` 展开左推与空失焦隐藏
//   4 项目明细行对齐与去废话文案
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const CONFIRM = read('../../components/business/CompactConfirm.vue')
const HIST = read('./InvoiceHistoryPanel.vue')
const MGMT = read('./InvoiceManagement.vue')
const DRAWER = read('./InvoiceCardSettingsDrawer.vue')
const KPI = read('../../components/business/DashboardKpiGroup.vue')
const SFCF = read('../../components/business/StandardFieldConfigList.vue')

/** 去注释后的源码（否定断言必须用它：注释里会解释被删掉的旧实现）。 */
const code = (src: string) => src
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

/** 按大括号配平截取函数体（避免被内部嵌套函数提前截断）。 */
function fnBody(src: string, signature: string): string {
  const start = src.lastIndexOf(signature)
  assert.ok(start > 0, `必须能定位到 ${signature}`)
  const bodyStart = src.indexOf('{', start)
  let depth = 0
  for (let i = bodyStart; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(bodyStart, i + 1)
    }
  }
  throw new Error(`${signature} 大括号未配平`)
}

// ===========================================================================
// 一、任务 1：重新提取三按钮（取消 / 仅提取 / 确定）
// ===========================================================================

test('R106-1 CompactConfirm 支持第三按钮且默认行为不变', () => {
  // 默认值必须仍是「删除 / danger」—— 两按钮的老用法零回归
  assert.match(code(CONFIRM), /confirmText:\s*'删除'/, 'confirmText 默认值必须仍是「删除」')
  assert.match(code(CONFIRM), /confirmTheme:\s*'danger'/, 'confirmTheme 默认值必须仍是 danger')
  // 新增第三按钮能力
  assert.match(code(CONFIRM), /extraBtn/, '必须支持 extraBtn（第三按钮）')
  assert.match(code(CONFIRM), /\(e:\s*'extra'\)/, "必须 emit('extra')")
})

test('R106-2 重新提取气泡不得出现红底「删除」，且三按钮齐全', () => {
  // 历史记录浮动栏
  const histStart = HIST.indexOf('确定对所选记录重新提取')
  assert.ok(histStart > 0, '历史面板必须有重新提取气泡')
  const histBlock = HIST.slice(Math.max(0, histStart - 400), histStart + 700)
  assert.doesNotMatch(histBlock, /confirm-text="删除"/, '重新提取不得显示「删除」按钮')
  assert.doesNotMatch(histBlock, /confirm-theme="danger"/, '重新提取不得用 danger 红底')
  assert.match(histBlock, /confirm-text="确定"/, '确认按钮文案必须是「确定」')
  assert.match(histBlock, /extra-btn/, '必须有「仅提取」第三按钮')

  // 业务列表浮动栏
  const mgmtStart = MGMT.indexOf('extractConfirmText')
  assert.ok(mgmtStart > 0, '业务列表必须有重新提取确认文案')
  const mgmtBlock = MGMT.slice(Math.max(0, mgmtStart - 900), mgmtStart + 900)
  assert.match(mgmtBlock, /confirm-text="确定"|:confirm-btn="\{\s*content:\s*'确定'/,
    '业务列表确认按钮文案必须是「确定」')
  assert.match(mgmtBlock, /extra-btn|仅提取/, '业务列表必须有「仅提取」第三按钮')
})

test('R106-3 「仅提取」只发提取请求，不发 reparse', () => {
  // 历史面板
  const histFn = fnBody(HIST, 'async function retryExtractOnly')
  assert.match(histFn, /extractBusinessDocument/, '仅提取必须调用提取接口')
  assert.doesNotMatch(code(histFn), /reparseKnowledge/, '仅提取绝不能调用 reparseKnowledge')
  // 业务列表
  const mgmtFn = fnBody(MGMT, 'const handleExtractOnly = async')
  assert.match(mgmtFn, /extractBusinessDocument/, '仅提取必须调用提取接口')
  assert.doesNotMatch(code(mgmtFn), /reparseKnowledge/, '仅提取绝不能调用 reparseKnowledge')
})

// ===========================================================================
// 二、任务 2：两处删除气泡稳固
// ===========================================================================

test('R106-4 胶囊分组删除气泡必须锚在被点击的 × 上（不得用游离空锚点）', () => {
  // 游离锚点会让 Popper 锚到文档流末尾 → 飘到左下角
  assert.doesNotMatch(code(DRAWER), /ics-confirm-anchor/,
    '不得再用游离的 .ics-confirm-anchor 空 span 做锚点')
  // CompactConfirm 必须直接包裹 × 按钮
  const delIdx = DRAWER.indexOf('ics-group-del')
  assert.ok(delIdx > 0, '必须有胶囊删除 ×')
  const around = DRAWER.slice(Math.max(0, delIdx - 1200), delIdx + 200)
  assert.match(around, /CompactConfirm/, 'CompactConfirm 必须包裹在 × 按钮附近')
  // 受控 visible 仍按分组名精确匹配（防多气泡同开）
  assert.match(code(DRAWER), /deleteGroupName|deleteGroupVisible/,
    '必须仍用受控 visible 精确控制单个气泡')
})

test('R106-5 卡片删除气泡打开期间操作组不得被 v-if 卸载', () => {
  // 操作组显隐必须包含「气泡打开」这个保持条件
  const opsIdx = MGMT.indexOf('card-hover-ops')
  assert.ok(opsIdx > 0, '必须有卡片悬浮操作组')
  const opsLine = MGMT.slice(Math.max(0, opsIdx - 500), opsIdx + 200)
  // 第 107 轮：改为直接判 deleteCardTarget（本地响应式），不再依赖下一帧才到的 pinnedKey
  assert.match(opsLine, /deleteCardTarget\?\.key === card\.key/,
    '操作组显隐必须直接判 deleteCardTarget（消除一帧卸载窗口）')

  // DashboardKpiGroup 必须暴露主动锁定能力（父级打开气泡前调用，避免一帧卸载）
  assert.match(code(KPI), /defineExpose/, 'DashboardKpiGroup 必须 defineExpose')
  const exposeIdx = KPI.indexOf('defineExpose')
  const exposeBlock = KPI.slice(exposeIdx, exposeIdx + 300)
  assert.match(exposeBlock, /pinCard|scrollToEnd/, '必须暴露 pinCard（锁定悬停态）')
})

// ===========================================================================
// 三、任务 4：胶囊清晰 + `+` 交互
// ===========================================================================

test('R106-6 胶囊栏不得有常驻 will-change:transform（字体发糊根因）', () => {
  // 必须去注释后判断：注释里会写明「已删掉 will-change」这个事实
  const styleBlock = code(DRAWER.slice(DRAWER.indexOf('<style')))
  const gIdx = styleBlock.indexOf('.ics-groups {')
  assert.ok(gIdx > 0, '必须有 .ics-groups 规则')
  const ruleEnd = styleBlock.indexOf('}', gIdx)
  const rule = styleBlock.slice(gIdx, ruleEnd)
  assert.doesNotMatch(rule, /will-change:\s*transform/,
    '.ics-groups 静止态不得常驻 will-change:transform（会提升合成层导致字体发糊）')
})

test('R106-7 动效期间才允许 will-change（用完即摘）', () => {
  const fn = fnBody(DRAWER, 'function paintBounce')
  assert.match(fn, /will-change|willChange/, '动效期必须动态开关 will-change')
  // releaseBounce 结束后必须摘掉
  const rel = fnBody(DRAWER, 'function releaseBounce')
  assert.match(rel, /paintBounce\(0,\s*false\)/, '回弹结束后必须以无过渡方式清空 transform/will-change')
})

test('R106-8 `+` 展开必须自动滚到最右端，保证输入框完整露出', () => {
  const fn = fnBody(DRAWER, 'function startAddGroup')
  assert.match(fn, /scrollTo|scrollLeft/, '展开时必须把胶囊栏滚到最右端')
  assert.match(fn, /focus/, '展开后必须自动 focus 输入框')
  assert.match(fn, /nextTick/, '滚动与 focus 必须等 DOM 更新后再做')
})

test('R106-9 `+` 输入框空值失焦必须自动收起', () => {
  const fn = fnBody(DRAWER, 'async function confirmAddGroup')
  // 空值分支必须先收起再 return，不得创建分组
  assert.match(fn, /if\s*\(!name\)\s*\{[\s\S]{0,120}?addingGroup\.value\s*=\s*false/,
    '空值时必须先收起输入框再返回')
  assert.match(fn, /if\s*\(!name\)[\s\S]{0,120}?return/, '空值必须直接返回不创建')
})

// ===========================================================================
// 四、任务 5：项目明细对齐 + 去废话
// ===========================================================================

test('R106-10 明细子字段头部不得有废话说明文案', () => {
  assert.doesNotMatch(code(DRAWER), /这些列会同时出现在/,
    '必须删除「这些列会同时出现在…」废话文案')
  // 标题 + 数量 + 新增按钮仍保留
  assert.match(code(DRAWER), /明细子字段/, '必须保留「明细子字段」标题')
  assert.match(code(DRAWER), /data-ics-sub-add/, '必须保留「新增子字段」按钮')
})

test('R106-11 明细子字段行必须与主字段行同一套列坐标（grid 对齐）', () => {
  const styleBlock = DRAWER.slice(DRAWER.indexOf('<style'))
  const subIdx = styleBlock.indexOf('.ics-sub-row {')
  assert.ok(subIdx > 0, '必须有 .ics-sub-row 规则')
  const ruleEnd = styleBlock.indexOf('}', subIdx)
  const rule = styleBlock.slice(subIdx, ruleEnd)
  assert.match(rule, /display:\s*grid/, '子字段行必须用 grid（与主行同一套列坐标）')
  // 主行名称列是 minmax(120px, 1fr)，子行必须同宽
  assert.match(rule, /minmax\(120px,\s*1fr\)/, '名称列必须与主行同宽 minmax(120px,1fr)')
})

test('R106-12 项目明细主行名称框与类型框间距不得被展开箭头挤压', () => {
  const styleBlock = SFCF.slice(SFCF.indexOf('<style'))
  const cellIdx = styleBlock.indexOf('.sfcf-name-cell')
  assert.ok(cellIdx > 0, '必须有 .sfcf-name-cell 规则')
  const ruleEnd = styleBlock.indexOf('}', cellIdx)
  const rule = styleBlock.slice(cellIdx, ruleEnd)
  // 名称格用 flex
  assert.match(rule, /display:\s*flex/, '名称格必须是 flex')
  // 第 109 轮：箭头已整体移出名称格、回到第 1 列轨道 ——
  // 名称格内不再有第二个元素，因此也不需要 gap 补偿。
  assert.ok(!rule.includes('gap:'), '名称格内已无箭头，不应再有 gap')
  const expIdx = styleBlock.indexOf('.sfcf-expand')
  assert.ok(expIdx > 0, '必须有 .sfcf-expand 规则')
  assert.ok(styleBlock.slice(expIdx, expIdx + 400).includes('grid-column: 1'), '箭头必须落第 1 列')
})
