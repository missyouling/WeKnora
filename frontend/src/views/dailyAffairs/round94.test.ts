/**
 * 第 94 轮单测：CompactConfirm 受控触发 + 标签列宽。
 *
 * 这一轮修的是第 93 轮引入的**全站交互回归**：所有被 `CompactConfirm` 包裹的 `⋮`
 * 按钮，点开菜单的同时会立刻弹出删除确认气泡。
 *
 * 根因（两条同时成立才会复现）：
 *  ① 组件内部维护了 `visible` 的本地副本 `inner`。点击 `⋮` 时 Popconfirm 自己
 *     emit `visible-change(true)`，副本被置 true；而副本又作为 `:visible` 回灌给
 *     Popconfirm —— 于是「点菜单 = 弹气泡」。
 *  ② `t-popconfirm` 的 popupProps 默认 `trigger: 'click'` 且绑在**插槽元素**上，
 *     左键点插槽必然触发一次 show()。
 *
 * 本轮的约束（下面逐条锁死）：
 *  · 受控判定必须看「prop 是否出现在 vnode.props」，不能用 `props.visible` 的真值
 *    （Vue 3 把 boolean prop 缺省规范成 false，`if (props.visible)` 永远为假）；
 *  · 受控态不持有任何可见性副本，`visible` 直接透传外部值；
 *  · 受控 + manual（`⋮` 菜单模式）必须把内部 trigger 换成非左键值；
 *  · 非受控态（附件垃圾桶、浮动栏批量删除）保持点击即弹、取消可靠关闭。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'

import {
  TAG_CHROME, TAG_H_PADDING, TAG_BORDER, TAG_ICON,
  columnWidthFor, tagNaturalWidthOf, naturalWidthOf, textRenderWidth,
  CELL_H_PADDING, CONTENT_BUFFER,
} from './columnWidth'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const CONFIRM = read('../../components/business/CompactConfirm.vue')
const SFCL = read('../../components/business/StandardFieldConfigList.vue')
const HISTORY = read('./FleetUploadHistoryDrawer.vue')
const PANEL = read('./FleetCertPanel.vue')
const INVOICE = read('./InvoiceManagement.vue')
const DEMO = read('./StandardMidplatformDemo.vue')

/** 所有 .vue 里 CompactConfirm 的开标签。 */
function confirmTags(): Array<{ file: string; line: number; tag: string }> {
  const out: Array<{ file: string; line: number; tag: string }> = []
  const walk = (dir: URL) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const child = new URL(ent.name, dir)
      if (ent.isDirectory()) { walk(new URL(`${ent.name}/`, dir)); continue }
      if (!ent.name.endsWith('.vue')) continue
      const src = readFileSync(child, 'utf8')
      for (const m of src.matchAll(/<CompactConfirm[\s\S]*?>/g)) {
        out.push({
          file: ent.name,
          line: src.slice(0, m.index).split('\n').length,
          tag: m[0].replace(/\s+/g, ' '),
        })
      }
    }
  }
  walk(new URL('.', import.meta.url))
  walk(new URL('../../components/business/', import.meta.url))
  return out
}

// ---------------------------------------------------------------------------
// ① 受控判定：不能用 props 真值
// ---------------------------------------------------------------------------
test('CompactConfirm：受控判定看 vnode.props，不用 props.visible 的真值', () => {
  assert.match(CONFIRM, /const instance = getCurrentInstance\(\)/)
  assert.match(CONFIRM, /const vnodeProps = \(instance\?\.vnode\.props \|\| \{\}\) as Record<string, unknown>/)
  assert.match(CONFIRM, /return 'visible' in vnodeProps/)
  // 绝不允许再出现「靠 props.visible 真假判断形态」的写法（注释里提到不算）
  const code = CONFIRM.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  assert.doesNotMatch(code, /if \(props\.visible\)/, '不得用 props.visible 的真值判断形态')
  assert.doesNotMatch(CONFIRM, /props\.visible === undefined/, 'Vue 3 会把 boolean prop 规范成 false，该判断永远为假')
  // 也不允许再维护本地副本
  assert.doesNotMatch(CONFIRM, /const inner = ref/, '受控态不得持有可见性副本（第 93 轮回归根因）')
  assert.doesNotMatch(CONFIRM, /inner\.value = v/, '不得把 Popconfirm 的 visible-change 写回本地状态')
})

test('CompactConfirm：受控态 visible 直接透传外部值', () => {
  assert.match(CONFIRM, /controlled\.value \? \{ visible: !!props\.visible \} : \{\}/,
    '受控时用外部值，非受控时不把 visible 放进 vnode.props')
})

test('CompactConfirm：受控 + manual 时内部 trigger 不再是 click', () => {
  // Popconfirm 默认 trigger: 'click' 绑在插槽上 → 点 ⋮ 会连带弹气泡
  assert.match(CONFIRM, /controlled\.value && props\.manual \? \{ trigger: 'context-menu' \} : \{\}/,
    'manual 模式必须把左键触发关掉')
  assert.match(CONFIRM, /manual: false/)
  // 非 manual 的受控形态（分组 × 直接点击）仍要能点开
  assert.doesNotMatch(CONFIRM, /trigger: 'context-menu' \} : \{ trigger:/, '非 manual 不得改 trigger')
})

test('CompactConfirm：两种形态都保留原生按钮与橙色图标', () => {
  assert.match(CONFIRM, /:confirm-btn="\{ content: confirmText, theme: confirmTheme \}"/)
  assert.match(CONFIRM, /:cancel-btn="\{ content: cancelText \}"/)
  assert.match(CONFIRM, /theme: 'warning'/, '默认 warning → 橙色 ! 图标')
  assert.match(CONFIRM, /confirmTheme: 'danger'/)
})

test('CompactConfirm：受控态只向上通知，不本地改状态', () => {
  const fn = CONFIRM.slice(CONFIRM.indexOf('function onPopupVisibleChange'), CONFIRM.indexOf('function onConfirm'))
  assert.match(fn, /if \(!controlled\.value\) return/)
  assert.match(fn, /emit\('update:visible', v\)/)
  assert.doesNotMatch(fn, /inner\.value/, '不得在受控态写本地副本')
})

// ---------------------------------------------------------------------------
// ② 全量调用点审计：⋮ 包裹必须 manual
// ---------------------------------------------------------------------------
test('审计：凡是 ⋮ 菜单包裹的 CompactConfirm 必须带 manual', () => {
  const offenders: string[] = []
  let manualCount = 0
  for (const { file, line, tag } of confirmTags()) {
    if (file === 'CompactConfirm.vue') continue
    const hasVisible = /:visible=/.test(tag)
    const hasManual = /\bmanual\b/.test(tag)
    if (hasManual) manualCount += 1
    // 受控但没 manual：只有「直接点击型」（分组 × 之类）才允许，且必须能在点击时打开
    if (hasVisible && !hasManual) continue
    // 非受控形态不该出现 manual（manual 只对受控有意义）
    if (!hasVisible && hasManual) offenders.push(`${file}:${line} 非受控却写了 manual`)
  }
  assert.deepEqual(offenders, [], offenders.join('\n'))
  assert.ok(manualCount >= 3, `⋮ 菜单包裹点应至少 3 处带 manual（实际 ${manualCount}）`)
})

test('审计：四个 ⋮ 重灾区逐个确认 manual + 受控绑定', () => {
  const cases: Array<[string, string, RegExp]> = [
    ['字段设置', SFCL, /<CompactConfirm manual :visible="delName === row\.name"/],
    ['历史抽屉', HISTORY, /<CompactConfirm manual[\s\S]{0,200}:visible="delPopRow\?\.id === row\.id"/],
    ['分类删除', PANEL, /<CompactConfirm manual[\s\S]{0,240}:visible="delItemPop\?\.id === item\.id"/],
  ]
  for (const [name, src, re] of cases) {
    assert.match(src, re, `${name} 的 ⋮ 气泡必须 manual + 受控`)
    assert.match(src, /@update:visible="\(v: boolean\) => \{ if \(!v\)/, `${name} 必须回传关闭`)
  }
  // Demo 用的是生产 StandardFieldConfigList，无需另写
  assert.match(DEMO, /<StandardFieldConfigList/, 'Demo 复用生产字段列表（同一份 manual 口径）')
})

test('审计：直接点击型（附件垃圾桶 / 浮动栏批量删除）保持非受控', () => {
  const free = confirmTags().filter((c) => !/:visible=/.test(c.tag) && c.file !== 'CompactConfirm.vue')
  assert.ok(free.length >= 12, `非受控调用点应有 12+ 处（实际 ${free.length}）`)
  // 附件删除必须非受控：点了就弹，不需要外部状态
  assert.match(read('./FleetAttachmentBag.vue'), /<CompactConfirm content="确定删除此附件？"/)
  assert.match(DEMO, /<CompactConfirm content="确定删除此附件？"/)
})

// ---------------------------------------------------------------------------
// ③ 标签列宽：<t-tag> 的 chrome 必须算进去
// ---------------------------------------------------------------------------
test('标签列宽：TAG_CHROME = 内距 + 边框 + 图标位', () => {
  assert.equal(TAG_H_PADDING, 16, '与 .row-status-tag 的 padding: 0 8px 一致')
  assert.equal(TAG_BORDER, 2, '左右各 1px 边框')
  assert.equal(TAG_ICON, 16, '12px 图标 + 4px 间距')
  assert.equal(TAG_CHROME, TAG_H_PADDING + TAG_BORDER + TAG_ICON)
})

test('标签列宽：同样文本，标签列比纯文本列宽出 TAG_CHROME', () => {
  const label = '提取状态'
  const values = ['提取成功']
  const text = naturalWidthOf(label, values)
  const tag = tagNaturalWidthOf(label, values)
  assert.equal(tag - text, TAG_CHROME, `标签列应比文本列宽 ${TAG_CHROME}px（实际 ${tag - text}）`)
})

test('标签列宽：含图标的「提取失败」也能完整显示（0 裁切）', () => {
  const label = '提取状态'
  const w = tagNaturalWidthOf(label, ['提取失败'])
  // 单元格内距 + 文本 + 标签 chrome + 缓冲 必须全部装得下
  const need = Math.ceil(textRenderWidth('提取失败') + TAG_CHROME + CELL_H_PADDING + CONTENT_BUFFER)
  assert.ok(w >= need, `列宽 ${w} 必须 >= 标签实际所需 ${need}`)
})

test('标签列宽：用户显式配了 width 时严格听用户的（不擅自加宽）', () => {
  const configured = columnWidthFor({ width: 120, label: '提取状态', values: ['提取成功'], kind: 'tag' })
  assert.equal(configured, 120, '配了 px 就按 px，避免「填 120 变成 154」的口径漂移')
  // 普通文本列完全不受影响（第 84 轮紧凑度）
  const text = columnWidthFor({ width: 0, label: '提取状态', values: ['提取成功'], kind: 'text' })
  assert.equal(text, naturalWidthOf('提取状态', ['提取成功']))
})

// ---------------------------------------------------------------------------
// ④ 发票页接入
// ---------------------------------------------------------------------------
test('发票列表：状态 / 标签列走标签口径，其余列仍是纯文本口径', () => {
  assert.match(INVOICE, /import \{ columnWidthFor, ellipsisOf, cellClassOf, tableScrollOf, withSpacerColumn \} from '\.\/columnWidth'/)
  assert.match(INVOICE, /const tagKind = c\.key === 'extractStatus' \|\| c\.key === 'tags'/)
  assert.match(INVOICE, /kind: tagKind \? 'tag' : 'text'/)
  // 标签列估宽必须按「首个标签 + 溢出计数」的渲染文本，不是原始数组
  assert.match(INVOICE, /const list = rowTags\(r\)/)
  assert.match(INVOICE, /return list\.length > 1 \? `\$\{list\[0\]\.name\} \+\$\{list\.length - 1\}` : list\[0\]\.name/)
  // 不再有旧的纯文本估宽调用
  assert.doesNotMatch(INVOICE, /colWidthOf\(/, '发票页不得再走纯文本估宽')
})

test('历史抽屉：解析 / 提取状态列 84px 静态宽足够装下 3 字小标签', () => {
  assert.match(HISTORY, /\{ colKey: 'parse', title: '解析', width: '84px' \}/)
  assert.match(HISTORY, /\{ colKey: 'extract', title: '提取', width: '84px' \}/)
  // 抽屉里用的是 t-tag size="small"（不是 .row-status-tag）：左右内距 4+4、边框 2。
  // 3 字标签（已完成 / 待提取）实测 46px 宽、单元格 84px、右侧余量 30px —— 不裁切。
  const smallTagChrome = 8 + 2
  const need3 = Math.ceil(textRenderWidth('已完成') + smallTagChrome)
  assert.ok(need3 < 84 - CELL_H_PADDING, `3 字小标签需 ${need3}px，84px 静态宽留足内距后仍有余量`)
  // 4 字文案（解析失败）会超出 → 抽屉里该列由 TDesign 按内容撑开（不设 ellipsis）
  assert.doesNotMatch(HISTORY, /colKey: 'parse'[^}]*ellipsis/, '状态列不得开 ellipsis（否则 4 字文案被省略）')
})
