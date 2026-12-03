/**
 * 第 88 轮单测：@import 位置铁律 + spacer 表头零断层 + Demo 沙盒隔离。
 *
 * 背景（真机事故）：第 86–87 轮把 `@import './styles/business-list-shared.css'`
 * 留在非 scoped 样式块的第 25 行（前面已有 24 行 .dorm-* 规则）。CSS 规范要求
 * `@import` 必须先于所有规则，Vite 编译时整条丢弃该导入 —— 共享样式整体失效：
 *   `.biz-page` padding 实测 0px（标题贴顶贴左）、
 *   `.doc-list-scroll` 圆角/边框实测 0px（表格没有卡片外框）、
 *   合计行掉到视口底边。
 * 这类"样式没生效"的 bug 类型检查与 lint 都抓不到，只能用静态断言锁死。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const HR = read('./HrManagement.vue')
const DEMO = read('./StandardMidplatformDemo.vue')
const OVERRIDES = read('../../assets/theme/tdesign-overrides.less')
const DOC = read('../../../../docs/MIDPLATFORM_STANDARD.md')
const AGENTS_PATH = fileURLToPath(new URL('../../../../AGENTS.md', import.meta.url))
const AGENTS = existsSync(AGENTS_PATH) ? readFileSync(AGENTS_PATH, 'utf8') : ''

/** 取出所有 <style> 块（不跨块匹配），返回 {attrs, body}。 */
function styleBlocks(src: string): Array<{ attrs: string; body: string }> {
  const out: Array<{ attrs: string; body: string }> = []
  const re = /<style([^>]*)>([\s\S]*?)<\/style>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) out.push({ attrs: m[1] || '', body: m[2] })
  return out
}

/** 去掉注释后是否为「空」（用于判断 @import 之前有没有真实规则）。 */
const hasRule = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').trim().length > 0

const SHARED = '@import \'./styles/business-list-shared.css\';'

test('HR：共享样式 @import 必须是所在 style 块的第一条语句', () => {
  const blocks = styleBlocks(HR).filter((b) => b.body.includes('business-list-shared.css'))
  assert.equal(blocks.length, 1, 'HR 必须且只能在一个 style 块引入共享样式')
  const body = blocks[0].body
  const idx = body.indexOf(SHARED)
  assert.ok(idx >= 0, '必须使用相对路径 @import（与发票页同一写法）')
  assert.equal(hasRule(body.slice(0, idx)), false,
    '@import 之前不得出现任何规则（CSS 规范会整条丢弃该导入，导致共享样式全部失效）')
})

test('HR：共享样式引入在非 scoped 块内（TDesign 内部节点需要全局选择器）', () => {
  const block = styleBlocks(HR).find((b) => b.body.includes('business-list-shared.css'))!
  assert.ok(!/scoped/.test(block.attrs), '必须是非 scoped 块，否则命中不到 .t-table__content / tfoot')
})

test('spacer 列：表头沿用宿主表头底色，不得覆盖为 transparent（消除 0 断层）', () => {
  const thBlock = OVERRIDES.slice(OVERRIDES.indexOf('.t-table th.da-spacer-col'))
  const body = thBlock.slice(0, thBlock.indexOf('}'))
  assert.doesNotMatch(body, /background/, 'th.da-spacer-col 禁止设置背景（否则表头最右露出白块）')
  assert.match(body, /border-right: none/, '仍需清除竖线')
  // 数据区与合计区保持透明（隐形列）
  assert.match(OVERRIDES, /\.t-table td\.da-spacer-col \{[\s\S]{0,140}background: transparent/)
})

test('Demo：自带共享样式引入，且 @import 位于块首', () => {
  const block = styleBlocks(DEMO).find((b) => b.body.includes('business-list-shared.css'))
  assert.ok(block, 'Demo 必须引入共享列表样式（否则 .biz-page padding 与卡片外框全部失效）')
  const idx = block!.body.indexOf(SHARED)
  assert.equal(hasRule(block!.body.slice(0, idx)), false, '@import 前不得有规则')
})

test('Demo：表格骨架与人事页同构（doc-list-scroll > doc-list-view > t-table + 合计行提升）', () => {
  assert.match(DEMO, /<div class="doc-list-scroll"[^>]*:data-demo-row-count/)
  assert.match(DEMO, /:class="listViewClass" :style="headerFixStyle"/, '必须复用表头遮罩变量与 flat 态')
  assert.match(DEMO, /installListFootHoistAll\(\)/, '合计行必须搬出滚动容器（否则 15 行会把合计顶出视口）')
  assert.match(DEMO, /\.biz-foot-host td[\s\S]{0,60}white-space: nowrap/, '合计行文案单行')
})

test('Demo：子标签栏不得出现「N 条记录」杂项文案', () => {
  // 只看子标签区域：删除确认等其它位置的「N 条」措辞不属于本条约束
  const start = DEMO.indexOf('data-demo-subview-bar')
  const segment = DEMO.slice(start - 200, start + 400)
  assert.doesNotMatch(segment, /条记录/, '子标签右侧不得有额外计数文案')
  assert.doesNotMatch(DEMO, /demo-count/, '计数样式类必须一并删除')
})

test('隔离铁律：入库标准文档与本地 AGENTS 双写', () => {
  assert.match(DOC, /标准 Demo 沙盒隔离铁律/)
  assert.match(DOC, /@import` 必须是块内第一条语句/)
  if (AGENTS) {
    assert.match(AGENTS, /## §12 标准 Demo 沙盒隔离铁律/)
    assert.match(AGENTS, /严禁触碰/)
  }
})
