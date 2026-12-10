// 第 110 轮前端契约测试：
//   1 窄屏「+」添加卡：展开锁定期 + 220ms 可取消防抖 + 指针矩形兜底（防 1↔0 震荡）
//   2 明细/枚举面板：主行与子面板合并为一张卡，取消横向负边距硬凑
//   3 面板内部网格：明细 5 列、枚举 4 列，不再留空轨道
//   4 单选/多选分段控件：禁收缩 + 28px 定高 + 首末圆角，杜绝 1px 描边被裁
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const MGMT = read('./InvoiceManagement.vue')
const FIELD_LIST = read('../../components/business/StandardFieldConfigList.vue')
const DRAWER = read('./InvoiceCardSettingsDrawer.vue')

/** 去注释后的源码（否定断言必须用它：注释会解释被删掉的旧实现）。 */
const code = (src: string) => src
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

/** 取某个 CSS 类规则的声明块（用于断言具体属性值）。 */
function ruleBody(src: string, selector: string): string {
  const idx = src.indexOf(selector)
  assert.ok(idx >= 0, `必须能定位到样式块 ${selector}`)
  const start = src.indexOf('{', idx)
  const end = src.indexOf('}', start)
  return src.slice(start, end + 1)
}

/** 取函数体（大括号配平）。 */
function fnBody(src: string, signature: string): string {
  const start = src.indexOf(signature)
  assert.ok(start >= 0, `必须能定位到 ${signature}`)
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

// ---------------------------------------------------------------------------
// 1 「+」添加卡：防抖 + 锁定期 + 几何兜底
// ---------------------------------------------------------------------------

test('R110-1 收起有 220ms 防抖窗口，展开/滚动有 460ms 免疫窗口', () => {
  assert.match(MGMT, /const ADD_CARD_COLLAPSE_MS = 220/, '收起防抖必须是 220ms')
  assert.match(MGMT, /const ADD_CARD_LOCK_MS = 460/, '展开/滚动免疫窗口必须是 460ms')
})

test('R110-2 mouseleave 不直接置收起，而是走可取消的定时器', () => {
  const leave = fnBody(MGMT, 'function onAddCardLeave')
  assert.ok(!/addCardExpanded\.value\s*=\s*false/.test(leave),
    'mouseleave 里绝不能直接收起（这正是窄屏震荡的根因）')
  assert.match(leave, /scheduleAddCardCollapse\(ADD_CARD_COLLAPSE_MS\)/,
    'mouseleave 必须走 220ms 防抖')
})

test('R110-3 指针重新进入即撤销待执行的收起', () => {
  const enter = fnBody(MGMT, 'function onAddCardEnter')
  assert.match(enter, /clearAddCardCollapse\(\)/, '重新进入必须撤销收起计时器')
})

test('R110-4 到点后四道复核：锁定期 / 编辑态 / 焦点 / 指针几何', () => {
  const schedule = fnBody(MGMT, 'function scheduleAddCardCollapse')
  assert.match(schedule, /addCardLockUntil - performance\.now\(\)/, '必须复核免收起窗口')
  assert.match(schedule, /if \(addCardEditing\.value\) return/, '编辑态绝不收起')
  assert.match(schedule, /closest\('\[data-card-add-slot\]'\)/, '焦点在触发条内绝不收起')
  assert.match(schedule, /if \(addCardPointerInside\(\)\) return/,
    '指针仍在真实矩形内必须强制维持展开')
  // 锁定期内不能直接收起，要顺延到窗口结束再判
  assert.match(schedule, /scheduleAddCardCollapse\(waitLeft \+ 40\)/, '锁定期内必须顺延而非收起')
})

test('R110-5 指针位置来自展开期挂载的文档级 mousemove（收起即卸）', () => {
  const bind = fnBody(MGMT, 'function bindAddCardPointer')
  assert.match(bind, /document\.addEventListener\('mousemove'/, '必须跟踪真实指针位置')
  const unbind = fnBody(MGMT, 'function unbindAddCardPointer')
  assert.match(unbind, /document\.removeEventListener\('mousemove'/, '收起必须卸掉页面级监听')
  // 展开时挂载
  const expand = fnBody(MGMT, 'function expandAddCard')
  assert.match(expand, /bindAddCardPointer\(\)/, '展开必须开始跟踪指针')
  assert.match(expand, /addCardLockUntil = performance\.now\(\) \+ ADD_CARD_LOCK_MS/,
    '展开必须开启免疫窗口')
})

test('R110-6 所有显式收起走同一出口（不散落置 false）', () => {
  const hits = code(MGMT).match(/addCardExpanded\.value = false/g) || []
  assert.equal(hits.length, 1, `只允许 collapseAddCard 里出现一次，实际 ${hits.length} 次`)
  const collapse = fnBody(MGMT, 'function collapseAddCard')
  assert.match(collapse, /clearAddCardTimer\(\)/)
  assert.match(collapse, /clearAddCardCollapse\(\)/)
  assert.match(collapse, /unbindAddCardPointer\(\)/)
})

// ---------------------------------------------------------------------------
// 2 面板与主行合并成一张卡
// ---------------------------------------------------------------------------

test('R110-7 面板不再用横向负边距硬凑主行网格', () => {
  assert.ok(!code(DRAWER).includes('margin: 0 -11px 0 -35px'),
    '横向外扩的负边距必须彻底删除（会在父容器里溢出）')
  assert.ok(!/\.ics-(sub|enum)-row\s*\{[^}]*margin:\s*0 -/.test(code(DRAWER)),
    '子行不得再出现横向负边距')
})

test('R110-8 面板与主行共边：吃掉 6px 行距 + 上分割线 + 下圆角', () => {
  const block = ruleBody(DRAWER, '.ics-sub,\n.ics-enum {')
  assert.match(block, /margin: -6px 0 0/, '必须纵向吃掉行距与主行共边（不是横向外扩）')
  assert.match(block, /border-top: 1px solid var\(--td-component-stroke\)/, '必须有分割线')
  assert.match(block, /border-radius: 0 0 8px 8px/, '必须承担下半张卡的下方圆角')
  assert.ok(!/margin:[^;]*-1\dpx/.test(block), '不得再出现横向负值')
})

test('R110-9 主行展开态由共享组件标记，并负责上半张卡的三边描边', () => {
  assert.match(FIELD_LIST, /'is-expanded': isExpandedRow\(row\)/, '行必须有展开态类')
  const fn = fnBody(FIELD_LIST, 'function isExpandedRow')
  assert.match(fn, /props\.expandableKeys\.includes\(name\)/, '必须是可展开字段')
  assert.match(fn, /props\.expandedKeys\.includes\(name\)/, '必须处于展开态')
  const rule = ruleBody(FIELD_LIST, '&.is-expanded {')
  assert.match(rule, /border-radius: 8px 8px 0 0/, '主行承担上方圆角')
  assert.match(rule, /0 -1px 0 var\(--td-component-stroke\)/, '必须有上边描边')
  // 用 box-shadow 而非 border：border 会挤掉内容盒 1px，破坏三层对齐
  assert.ok(!/border:\s*1px/.test(rule), '不得用 border（会吃掉内容盒 1px）')
})

// ---------------------------------------------------------------------------
// 3 子行内部网格
// ---------------------------------------------------------------------------

test('R110-10 明细子字段行是 5 列紧凑网格（无列宽/表头空轨道）', () => {
  assert.match(code(DRAWER),
    /\.ics-sub-row \{\s*grid-template-columns: 20px minmax\(0, 1\.5fr\) 112px 44px 28px/,
    '名称列弹性 + 类型 112 / 开关 44 / 删除 28')
})

test('R110-11 枚举选项行是 4 列（名称列独占剩余空间，无空白黑洞）', () => {
  const body = ruleBody(DRAWER, '.ics-enum-row { grid-template-columns')
  assert.match(body, /grid-template-columns: 20px minmax\(0, 1fr\) 44px 28px/)
  assert.ok(!/108px/.test(body), '枚举行不得再保留类型列宽')
})

test('R110-12 子行网格列位与元素一一对应（拖拽/名称/类型/开关/删除）', () => {
  assert.match(ruleBody(DRAWER, '.ics-sub-label {'), /grid-column: 2/)
  assert.match(ruleBody(DRAWER, '.ics-sub-type {'), /grid-column: 3/)
  assert.match(ruleBody(DRAWER, '.ics-sub-swcell {'), /grid-column: 4/)
  assert.match(ruleBody(DRAWER, '.ics-sub-del {'), /grid-column: 5/)
  assert.match(ruleBody(DRAWER, '.ics-enum-swcell {'), /grid-column: 3/)
  assert.match(ruleBody(DRAWER, '.ics-enum-del {'), /grid-column: 4/)
})

test('R110-13 子区顶栏 12/14 内边距 + 4px 间距，两侧操作齐平', () => {
  const head = ruleBody(DRAWER, '.ics-sub-head,\n.ics-enum-head {')
  assert.match(head, /padding: 0 14px/, '顶栏左右必须 14px')
  assert.match(head, /min-height: 28px/, '顶栏高度落 4px 栅格')
  assert.match(head, /gap: 8px/, '内部间距 8px')
  assert.match(ruleBody(DRAWER, '.ics-sub-add,\n.ics-enum-add {'), /margin-left: auto/,
    '新增按钮必须推到最右')
})

// ---------------------------------------------------------------------------
// 4 单选/多选分段控件
// ---------------------------------------------------------------------------

test('R110-14 分段控件容器禁收缩（旧实现被 flex 压缩导致描边被裁）', () => {
  const mode = ruleBody(DRAWER, '.ics-enum-mode {')
  assert.match(mode, /flex: 0 0 auto/, '必须禁止收缩')
  assert.match(mode, /height: 28px/, '容器高度落 28px')
})

test('R110-15 分段控件放开 overflow 且定高定行高（1px 描边完整）', () => {
  const group = DRAWER.slice(DRAWER.indexOf('.ics-enum-mode :deep(.t-radio-group)'))
  assert.match(group.slice(0, 240), /overflow: visible/, '不得被裁')
  assert.match(group.slice(0, 240), /height: 28px/)
  const btn = DRAWER.slice(DRAWER.indexOf('.ics-enum-mode :deep(.t-radio-button) {'))
  assert.match(btn.slice(0, 300), /height: 28px/)
  assert.match(btn.slice(0, 300), /line-height: 26px/, '行高必须是 28 − 上下各 1px 描边')
  assert.match(btn.slice(0, 300), /overflow: visible/)
})

test('R110-16 嵌套圆角：外 8 − 1px 描边，首末按钮 8/0 与 0/8', () => {
  assert.match(DRAWER, /\.t-radio-button:first-child\)\s*\{\s*border-radius: 8px 0 0 8px/,
    '首个按钮承担左外圆角')
  assert.match(DRAWER, /\.t-radio-button:last-child\)\s*\{\s*border-radius: 0 8px 8px 0/,
    '末个按钮承担右外圆角')
})

// ---------------------------------------------------------------------------
// 5 功能未退化：面板仍带 drag / switch / 删除 / 新增
// ---------------------------------------------------------------------------

test('R110-17 重排只动排版，交互钩子一个不少', () => {
  for (const hook of [
    'data-ics-sub-panel', 'data-ics-sub-row', 'data-ics-sub-add',
    'data-ics-sub-label', 'data-ics-sub-type', 'data-ics-sub-switch', 'data-ics-sub-del',
    'data-ics-enum-panel', 'data-ics-enum-row', 'data-ics-enum-add',
    'data-ics-enum-multiple', 'data-ics-enum-del',
  ]) {
    assert.ok(DRAWER.includes(hook), `缺少交互钩子 ${hook}`)
  }
  assert.ok(DRAWER.includes('draggable="true"'), '拖拽排序必须保留')
})

test('R110-18 mousemove 只在指针真的回到触发条内时才撤销收起', () => {
  const bind = fnBody(MGMT, 'function bindAddCardPointer')
  // 无条件撤销会踩到「mouseleave 后紧跟一发目标位置的 mousemove」，
  // 触发条永久停在展开态（第 110 轮真机 A4 复现）。
  assert.match(bind, /if \(addCardCollapseTimer && addCardPointerInside\(\)\) clearAddCardCollapse\(\)/,
    '撤销收起必须以「指针在矩形内」为条件')
  assert.ok(!/addCardCollapseTimer\) clearAddCardCollapse\(\)/.test(bind),
    '不得无条件撤销')
})

test('R110-19 列表单元格对多选枚举数组统一用顿号拼接（唯一出口收口）', () => {
  // TDesign 默认 cell 会把 string[] 逐项拼成「高中大学」；
  // 列表 / 导出 / 打印必须同一套顿号口径。
  assert.match(MGMT, /const invoiceColValue = \(row: any, key: string\): any => \{[\s\S]{0,320}?Array\.isArray\(raw\)/,
    'invoiceColValue 必须识别数组')
  assert.match(MGMT, /filter\(Boolean\)\.join\('、'\)/, '数组必须以顿号拼接')
  // 原始取值函数必须保留（cell / 列宽 / 汇总都依赖它）
  assert.match(MGMT, /const invoiceColRawValue = \(row: any, key: string\): any =>/, '必须保留原始取值函数')
})
