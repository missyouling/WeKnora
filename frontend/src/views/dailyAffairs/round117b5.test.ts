// 第 117-B5 轮前端契约单测：4 张独立小卡片 + 三层折叠 + 表格精修 + 环形图引线 + 问数三态。
//
// 覆盖：
//   ① 4 张独立小卡片（替代原扁平条）：grid 4 列 + gap 12 + 描边 + 圆角 + 62px
//   ② 垂直层级顺序：视角胶囊 → 4 张小卡 → 筛选栏 → 画布
//   ③ 三层一起折叠（含 4 张小卡），滞回 + 冷却仍在
//   ④ 画布四角圆角（留左右外边距，否则圆角被父级背景顶平）
//   ⑤ 表格：无占比细条、无粗灰竖条、合计行逐列累加
//   ⑥ 环形图：emphasis 引线标签 + tooltip confine
//   ⑦ 问数卡片：只有「关闭」；text / table / chart 三态
//   ⑧ 分析模块零硬编码色值
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(path.join(HERE, rel), 'utf8')

const DIR = path.resolve(HERE, '../../components/business/analytics')
const SHELL = read('../../components/business/analytics/StandardSmartAnalytics.vue')
const STRIP = read('../../components/business/analytics/AnalyticsMetricStrip.vue')
const FILTER = read('../../components/business/analytics/AnalyticsFilterBar.vue')
const SCOPE = read('../../components/business/analytics/AnalyticsScopeBar.vue')
const TABLE = read('../../components/business/analytics/widgets/LinkedCompareTableWidget.vue')
const DONUT = read('../../components/business/analytics/widgets/BreakdownDonutWidget.vue')
const AI_BAR = read('../../components/business/analytics/AnalyticsAiBar.vue')
const RENDERER = read('../../components/business/analytics/BlueprintRenderer.vue')
const API = read('../../api/invoice-analytics.ts')

const HEX = /#[0-9a-fA-F]{6}\b/g

function stripComments(src: string): string {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')
}

function collectSources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) collectSources(full, out)
    else if (/\.(vue|ts)$/.test(name)) out.push(readFileSync(full, 'utf8'))
  }
  return out
}

// ---------------------------------------------------------------------------
// ① 4 张独立小卡片
// ---------------------------------------------------------------------------

test('R117B5-1 指标区改为 4 张独立卡片（不再是通栏扁平条）', () => {
  assert.match(STRIP, /grid-template-columns:\s*repeat\(4, minmax\(0, 1fr\)\)/, '必须是 4 列等分网格')
  assert.match(STRIP, /gap:\s*12px/, '卡片间距必须是 12px（与画布栅格一致）')
  assert.match(STRIP, /class="ms__card"/, '每格必须是独立卡片')
  // 窗口给到 900：.ms__card 内含 border-box 说明注释，断言需容忍注释长度。
  assert.match(STRIP, /\.ms__card\s*\{[\s\S]{0,900}border:\s*1px solid var\(--td-component-stroke\)/, '卡片必须有 1px 描边')
  assert.match(STRIP, /\.ms__card\s*\{[\s\S]{0,900}border-radius:\s*var\(--app-radius-lg\)/, '卡片必须有 10px 圆角')
  assert.match(STRIP, /height:\s*56px/, '卡片高度必须 62px')
  // 旧的通栏条带特征必须消失：不再有整条底色 + 上下描边。
  assert.doesNotMatch(stripComments(STRIP), /border-top:\s*1px solid var\(--td-component-stroke\)/, '不得再有整条上描边（那是条带不是卡片）')
  assert.doesNotMatch(stripComments(STRIP), /border-bottom:\s*1px solid var\(--td-component-stroke\)/, '不得再有整条下描边')
  // 四张卡片文案必须齐备。
  for (const label of ['总支出', '进项税额', '发票张数', '异常核查']) {
    assert.ok(STRIP.includes(label), `缺少卡片文案：${label}`)
  }
})

// ---------------------------------------------------------------------------
// ② 垂直层级顺序
// ---------------------------------------------------------------------------

test('R117B5-2 层级顺序：视角胶囊 → 4 张小卡 → 筛选栏 → 画布', () => {
  // 三层必须都在折叠容器内。
  const headStart = SHELL.indexOf('data-analytics-head')
  const headEnd = SHELL.indexOf('data-analytics-canvas')
  assert.ok(headStart > 0 && headEnd > headStart, '折叠容器与画布锚点必须存在')

  const head = SHELL.slice(headStart, headEnd)
  const iScope = head.indexOf('ssa__scope-row')
  const iCards = head.indexOf('ssa__cards-row')
  const iFilter = head.indexOf('ssa__filter-row')
  assert.ok(iScope > 0, '缺少视角胶囊行')
  assert.ok(iCards > iScope, '4 张小卡必须在视角胶囊之后')
  assert.ok(iFilter > iCards, '筛选栏必须在 4 张小卡之后')

  // 组件绑定：胶囊用 AnalyticsScopeBar，小卡用 AnalyticsMetricStrip，筛选用 AnalyticsFilterBar。
  assert.match(head, /<AnalyticsScopeBar/, '第一层必须是 AnalyticsScopeBar')
  assert.match(head, /<AnalyticsMetricStrip/, '第二层必须是 AnalyticsMetricStrip')
  assert.match(head, /<AnalyticsFilterBar/, '第三层必须是 AnalyticsFilterBar')

  // 旧的两行合一控制头不得再出现在主页面。
  assert.doesNotMatch(head, /<AnalyticsControlBar/, '不得再使用两行合一的 AnalyticsControlBar')
})

test('R117B5-3 筛选栏内容齐备（左筛选 + 右输出）', () => {
  for (const t of ['按月', '按季', '半年', '按年']) {
    assert.ok(FILTER.includes(t), `粒度缺少：${t}`)
  }
  assert.match(FILTER, /data-analytics-year/, '必须有年份下拉')
  assert.match(FILTER, /data-analytics-compare/, '必须有同比开关')
  assert.match(FILTER, /价税合计[\s\S]{0,80}不含税/, '必须有口径切换')
  for (const t of ['AI 规划', '导出', '打印', '生成报告']) {
    assert.ok(FILTER.includes(t), `输出动作缺少：${t}`)
  }
  // §10：全页只有 AI 规划是实心绿。
  const cleanFilter = stripComments(FILTER)
  assert.equal((cleanFilter.match(/theme="primary"/g) || []).length, 1, '整页只允许一个实心主按钮')
  assert.match(cleanFilter, /theme="primary"[\s\S]{0,300}AI 规划/, 'AI 规划必须是主按钮')
})

// ---------------------------------------------------------------------------
// ③ 三层一起折叠
// ---------------------------------------------------------------------------

test('R117B5-4 下滚时三层（含 4 张小卡）一起收起', () => {
  // 折叠容器必须同时包住小卡与筛选栏（不是只包筛选栏）。
  const headStart = SHELL.indexOf('data-analytics-head')
  const headEnd = SHELL.indexOf('data-analytics-canvas')
  const head = SHELL.slice(headStart, headEnd)
  assert.ok(head.includes('ssa__cards-row'), '折叠容器必须包含 4 张小卡')
  assert.ok(head.includes('ssa__filter-row'), '折叠容器必须包含筛选栏')

  // 收起态：max-height 归 0 + opacity 0（不卸载 DOM）。
  assert.match(SHELL, /\.ssa__head\.is-tucked\s*\{[\s\S]{0,200}max-height:\s*0/, '收起必须 max-height:0')
  assert.match(SHELL, /\.ssa__head\.is-tucked\s*\{[\s\S]{0,200}opacity:\s*0/, '收起必须 opacity:0')
  assert.doesNotMatch(SHELL, /v-if="!headTucked"/, '禁止用 v-if 卸载折叠区')

  // 滞回 + 冷却仍在。
  assert.match(SHELL, /Math\.abs\(delta\) < 12/, '必须有 12px 滞回')
  assert.match(SHELL, /headLockUntil = now \+ 320/, '必须有 320ms 冷却锁')
  assert.match(SHELL, /if \(top <= 80\)/, '顶部 80px 内必须强制展开')
})

// ---------------------------------------------------------------------------
// ④ 画布四角圆角
// ---------------------------------------------------------------------------

test('R117B5-5 画布四角完整圆角（留左右外边距，否则圆角被顶平）', () => {
  assert.match(SHELL, /\.ssa__scroll\s*\{[\s\S]{0,700}border-radius:\s*var\(--app-radius-xl\)/, '画布必须有 12px 圆角')
  // 关键：必须留左右外边距，否则容器贴边、左右圆角不可见。
  assert.match(SHELL, /\.ssa__scroll\s*\{[\s\S]{0,700}margin:\s*0 16px 16px/, '画布必须留 16px 左右外边距')
})

// ---------------------------------------------------------------------------
// ⑤ 表格精修
// ---------------------------------------------------------------------------

test('R117B5-6 表格移除首列占比细条', () => {
  assert.doesNotMatch(stripComments(TABLE), /lt-first-bar/, '不得再渲染首列占比细条')
  assert.doesNotMatch(stripComments(TABLE), /function barWidth/, 'barWidth 已无调用点，必须删除')
})

test('R117B5-7 表格移除首列右侧粗灰竖条', () => {
  assert.doesNotMatch(stripComments(TABLE), /cell--fixed-left::after/, '不得再用 ::after 画右侧阴影竖条')
  assert.doesNotMatch(stripComments(TABLE), /width:\s*6px;[\s\S]{0,120}linear-gradient/, '不得再用 6px 渐变竖条')
})

test('R117B5-8 合计行逐列累加（消灭 --）', () => {
  // 必须在前端按列累加数据行，而不是直接读后端的 table_total.cells。
  assert.match(TABLE, /const sumCells = cols\.map/, '必须逐列累加拆分格')
  assert.match(TABLE, /const sumPeriods = pCols\.map/, '必须逐列累加期间格')
  assert.match(TABLE, /for \(const r of rows\) \{[\s\S]{0,200}amt \+= Number\(c\.value\)/, '累加必须遍历数据行')
  // 合计行的金额列不得出现 `--`（无数据时给 0.00）。
  assert.match(TABLE, /amount: v > 0 \? money\(v\) : '0\.00'/, '合计格无数据时必须是 0.00 而不是 --')
  assert.match(TABLE, /periods: sumPeriods\.map\(\(v\) => money\(v\)\)/, '期间列合计必须给真实数值')
})

// ---------------------------------------------------------------------------
// ⑥ 环形图引线
// ---------------------------------------------------------------------------

test('R117B5-9 环形图激活扇区引出标签 + tooltip 限制在边界内', () => {
  assert.match(DONUT, /confine:\s*true/, 'tooltip 必须 confine（否则被卡片底边裁切）')
  assert.match(DONUT, /emphasis:\s*\{[\s\S]{0,400}label:\s*\{[\s\S]{0,120}show:\s*true/, '激活扇区必须引出标签')
  assert.match(DONUT, /position:\s*'outside'/, '引线标签必须在扇区外侧')
  assert.match(DONUT, /labelLine:\s*\{[\s\S]{0,120}show:\s*true/, '必须显示引导线')
  // 平时不显示（避免 8 条线糊成一圈）。
  assert.match(DONUT, /label:\s*\{\s*show:\s*false\s*\}/, '常规态不得常显标签')
})

// ---------------------------------------------------------------------------
// ⑦ 问数卡片
// ---------------------------------------------------------------------------

test('R117B5-10 问数卡片只保留「关闭」', () => {
  assert.match(AI_BAR, /data-ask-close/, '必须有「关闭」')
  // 断言只看代码体（注释里会解释「为什么移除」，那是文档不是实现）。
  const clean = stripComments(AI_BAR)
  assert.doesNotMatch(clean, /data-ask-pin/, '不得再有「固定到当前视角」')
  assert.doesNotMatch(clean, /data-ask-export/, '不得再有「导出」')
  assert.doesNotMatch(clean, /固定到当前视角/, '文案也不得残留')
  // emits 里也不能再声明 pin / export。
  assert.doesNotMatch(clean, /\(e: 'pin'\)/, 'emits 不得再声明 pin')
  assert.doesNotMatch(clean, /\(e: 'export'\)/, 'emits 不得再声明 export')
})

test('R117B5-11 主画布不再渲染固定卡占位', () => {
  assert.doesNotMatch(RENDERER, /AnalyticsPinnedSection/, '主画布不得再挂固定卡区块')
  assert.doesNotMatch(RENDERER, /pinned-views/, '不得再接收 pinnedViews')
  assert.doesNotMatch(SHELL, /pinned-views/, '工作台不得再传 pinnedViews')
})

test('R117B5-12 问数三态：text 不画图 / table 给表 / chart 给图', () => {
  assert.match(API, /display_mode\?: 'text' \| 'table' \| 'chart'/, 'API 类型必须有 display_mode')
  assert.match(API, /export interface AnalyticsAskTable/, 'API 类型必须有明细表结构')
  assert.match(API, /table_data\?: AnalyticsAskTable/, '响应必须含 table_data')

  assert.match(AI_BAR, /const displayMode = computed/, '必须按 display_mode 分支')
  assert.match(AI_BAR, /v-if="displayMode === 'chart'"/, 'chart 分支必须画图')
  assert.match(AI_BAR, /v-else-if="displayMode === 'table' && result\.table_data"/, 'table 分支必须渲染表')
  assert.match(AI_BAR, /data-ask-table/, '明细表必须有锚点')
  // text 形态不得渲染图表容器。
  assert.match(AI_BAR, /if \(mode === 'text'\) return true/, 'text 形态不需要 widget 数据')
})

test('R117B5-13 拦截态仍不画图', () => {
  assert.match(AI_BAR, /v-if="result && result\.supported === false"/, '拦截态分支必须存在')
  assert.match(AI_BAR, /if \(r\.supported === false\) return false/, '拦截态不得进入卡片分支')
  assert.match(AI_BAR, /data-ai-guard-chip/, '拦截态必须给可点推荐问句')
})

// ---------------------------------------------------------------------------
// ⑧ 零硬编码色值
// ---------------------------------------------------------------------------

test('R117B5-14 分析模块零硬编码色值（延续 117-B 锁）', () => {
  for (const src of collectSources(DIR)) {
    const code = stripComments(src).replace(
      /const PRINT_INK = \{[\s\S]*?\} as const/,
      'const PRINT_INK = {} as const',
    )
    const hits = code.match(HEX) || []
    assert.deepEqual(hits, [], `不得出现硬编码色值：${hits.slice(0, 3).join(', ')}`)
  }
})
