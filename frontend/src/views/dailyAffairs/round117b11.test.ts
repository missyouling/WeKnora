// 第 117-B11 轮前端单测：7 项交互终审的契约锁定。
//
// 覆盖：
//  ① 全饼图统一「默认全引出 + 焦点独显 + 退出恢复」；
//  ② 穿透返回保留原视角（上下文快照）；
//  ③ 工具栏左缘 0px 对齐 + 6px 细滚动条；
//  ④ 报告选图/删除状态与打印导出过滤 + 宽图整行；
//  ⑤ 子标签常量与字典一致（`其它` / `电话费`）；
//  ⑥ 分析目录零硬编码色值。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DIR = path.join(HERE, '../../components/business/analytics')

function read(rel: string): string {
  return fs.readFileSync(path.join(DIR, rel), 'utf8')
}
function stripComments(src: string): string {
  return src.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

const DONUT = read('widgets/BreakdownDonutWidget.vue')
const SHELL = read('StandardSmartAnalytics.vue')
const WORKSPACE = read('useAnalyticsWorkspace.ts')
const PANEL = fs.readFileSync(path.join(HERE, 'InvoiceAnalyticsPanel.vue'), 'utf8')
const MGMT = fs.readFileSync(path.join(HERE, 'InvoiceManagement.vue'), 'utf8')
const REPORT = read('overlays/AnalyticsReportDialog.vue')
const EXPORT = read('analyticsExport.ts')
const SUBS = fs.readFileSync(path.join(HERE, 'invoiceSubTabs.ts'), 'utf8')

// ---------------------------------------------------------------------------
// ① 全饼图统一交互
// ---------------------------------------------------------------------------

test('R117B11-1 饼图标签：默认全显 / 焦点独显 / 退出恢复（函数式 show）', () => {
  const code = stripComments(DONUT)
  // 默认态：无焦点时全部非零扇区显示
  assert.match(code, /activeIndex\.value < 0\) return true/, '无焦点必须全显')
  // 焦点态：只显当前项
  assert.match(code, /return idx === activeIndex\.value/, '有焦点时只显焦点项')
  // 0 值扇区永不标
  assert.match(code, /if \(v <= 0\) return false/, '0 值扇区不得标注')
  // labelLine 与 label 同源
  assert.match(code, /labelLine:\s*\{[\s\S]{0,220}show:\s*\(params/, '引线显隐必须与标签同步')
  // 浮窗仍关闭
  assert.match(code, /tooltip:\s*\{\s*show:\s*false\s*\}/, '浮窗必须保持关闭')
})

test('R117B11-2 焦点变化必须触发重渲染（否则独显失效）', () => {
  assert.match(DONUT, /watch\(activeIndex, \(idx\) =>/, '必须监听 activeIndex')
  // 重渲染调用
  const idx = DONUT.indexOf('watch(activeIndex')
  const body = DONUT.slice(idx, idx + 260)
  assert.match(body, /render\(\)/, '焦点变化后必须重渲染')
})

test('R117B11-3 两个饼图都走同一套（分类占比 + 单分类分期）', () => {
  // 两者都用 BreakdownDonutWidget → 交互天然一致；这里锁定「不再有 alwaysLabel 分支」
  const code = stripComments(DONUT)
  assert.ok(!/props\.alwaysLabel \?/.test(code), '不得再有 alwaysLabel 三元分支')
  // 半径统一（所有饼图同一视觉基准）
  assert.match(code, /radius:\s*\['36%',\s*'54%'\]/, '半径必须统一 36%/54%')
})

// ---------------------------------------------------------------------------
// ② 穿透返回保留原视角
// ---------------------------------------------------------------------------

test('R117B11-4 穿透返回保留原视角（上下文快照）', () => {
  // 工作台定义快照类型并能取当前上下文
  assert.match(WORKSPACE, /export interface AnalyticsContextSnapshot/, '必须定义快照类型')
  assert.match(WORKSPACE, /initialContext\?: AnalyticsContextSnapshot \| null/, 'options 必须接受初始快照')
  assert.match(WORKSPACE, /bootCtx\?\.scopeKey \|\| 'module:all'/, '有快照必须优先用快照视角')
  // 工作台 drill 时上抛快照
  assert.match(SHELL, /function currentContext\(\): AnalyticsContextSnapshot/, '必须能取当前上下文')
  assert.match(SHELL, /scopeKey: ws\.activeScopeKey\.value/, '快照必须含 scopeKey')
  // 页面保存并在返回时回传
  assert.match(MGMT, /const analyticsReturnContext = ref<AnalyticsContextSnapshot \| null>/, '页面必须保存快照')
  assert.match(MGMT, /:initial-context="analyticsReturnContext"/, '返回时必须把快照传给面板')
  // 面板透传
  assert.match(PANEL, /:initial-context="initialContext"/, '面板必须透传给工作台')
})

// ---------------------------------------------------------------------------
// ③ 工具栏左对齐 + 细滚动条
// ---------------------------------------------------------------------------

test('R117B11-5 工具栏左缘与灰底容器/顶部首卡 0px 对齐', () => {
  const code = stripComments(SHELL)
  // 工具栏必须有与 .ssa 相同的 8px 左偏移
  const toolbarBlock = code.slice(code.indexOf('.ssa__toolbar'), code.indexOf('.ssa__toolbar') + 700)
  assert.match(toolbarBlock, /margin-left:\s*8px/, '工具栏必须有 8px 左偏移（对齐首卡）')
  // .ssa 自身也必须有 8px
  const ssaBlock = code.slice(code.indexOf('.ssa {'), code.indexOf('.ssa {') + 900)
  assert.match(ssaBlock, /margin-left:\s*8px/, '灰底容器必须有 8px 左偏移')
})

test('R117B11-6 滚动画布应用 6px 细滚动条（隐藏箭头）', () => {
  const code = stripComments(SHELL)
  assert.match(code, /scrollbar-width:\s*thin/, '必须声明 thin 滚动条')
  assert.match(code, /::-webkit-scrollbar\s*\{[\s\S]{0,120}width:\s*6px/, '滚动条必须 6px 宽')
  assert.match(code, /::-webkit-scrollbar-thumb\s*\{[\s\S]{0,160}border-radius:\s*999px/, '滑块必须圆角')
  assert.match(code, /::-webkit-scrollbar-button\s*\{[\s\S]{0,80}display:\s*none/, '必须隐藏箭头按钮')
  assert.match(code, /::-webkit-scrollbar-track\s*\{[\s\S]{0,80}background:\s*transparent/, '轨道必须透明')
})

// ---------------------------------------------------------------------------
// ④ 报告选图与排版
// ---------------------------------------------------------------------------

test('R117B11-7 报告支持选图/移除，且打印导出只输出保留的图', () => {
  assert.match(REPORT, /data-report-picks/, '必须有勾选胶囊区')
  assert.match(REPORT, /data-report-remove/, '每张图必须有移除按钮')
  assert.match(REPORT, /const excluded = ref<Set<string>>\(new Set\(\)\)/, '必须用排除集合（默认全选）')
  assert.match(REPORT, /const keptSnapshots = computed/, '必须派生保留集合')
  // 打印/导出只输出保留项
  assert.match(REPORT, /snapshots: keptSnapshots\.value/, 'buildHtml 必须只输出保留的图')
  // 恢复：点击胶囊可重新加入
  assert.match(REPORT, /function togglePick\(id: string\)/, '必须有切换函数')
})

test('R117B11-8 宽幅图独占整行（宽高比 >= 1.8）', () => {
  assert.match(REPORT, /function isWide\(s: ChartSnapshot\): boolean/, '必须有宽图判定')
  assert.match(REPORT, /s\.width \/ s\.height >= 1\.8/, '宽高比阈值必须是 1.8')
  const code = stripComments(REPORT)
  assert.match(code, /\.rp__figure\.is-wide\s*\{[\s\S]{0,80}grid-column:\s*1 \/ -1/, '宽图必须跨整行')
  assert.match(code, /\.rp__figure img\s*\{[\s\S]{0,80}height:\s*auto/, '图片必须 height:auto（不留白）')
  // 导出 HTML 同步
  assert.match(EXPORT, /height:auto/, '导出 HTML 图片也必须 height:auto')
})

// ---------------------------------------------------------------------------
// ⑤ 子标签与字典一致
// ---------------------------------------------------------------------------

test('R117B11-9 子标签常量与字典一致（其它 / 电话费）', () => {
  assert.match(SUBS, /'办公费', '快递费', '收据类', '电话费', '其它'/, '子标签必须含 电话费 与 其它')
  assert.ok(!/'其它发票'/.test(stripComments(SUBS)), '不得再用旧名「其它发票」')
  // 页面兜底枚举同步
  assert.match(MGMT, /'收据类', '电话费', '其它'/, 'INVOICE_TYPES 必须同步')
})

// ---------------------------------------------------------------------------
// ⑥ 零硬编码色值
// ---------------------------------------------------------------------------

test('R117B11-10 分析目录零硬编码色值', () => {
  const HEX = /#[0-9a-fA-F]{3,8}\b/g
  function collect(dir: string): string[] {
    const out: string[] = []
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name)
      const st = fs.statSync(p)
      if (st.isDirectory()) out.push(...collect(p))
      else if (/\.(vue|ts)$/.test(name)) out.push(fs.readFileSync(p, 'utf8'))
    }
    return out
  }
  for (const src of collect(DIR)) {
    // 打印稿纸面墨色（PRINT_INK）是导出 HTML 专用常量，豁免
    const code = src.replace(/const PRINT_INK = \{[\s\S]*?\} as const/, 'const PRINT_INK = {} as const')
    const m = code.match(HEX)
    assert.ok(!m, `分析目录不得硬编码色值：${m ? m.slice(0, 4).join(',') : ''}`)
  }
})
