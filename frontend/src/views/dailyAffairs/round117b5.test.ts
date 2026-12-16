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
// 第 117-B7 轮：视角胶囊条下线 → 视角选择并入工具栏（AnalyticsFilterBar）
const SCOPE = read('../../components/business/analytics/AnalyticsFilterBar.vue')
const TABLE = read('../../components/business/analytics/widgets/LinkedCompareTableWidget.vue')
const DONUT = read('../../components/business/analytics/widgets/BreakdownDonutWidget.vue')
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

test('R117B5-2 层级顺序（第 117-B9 轮：工具栏上提到灰底容器上方，KPI 小卡留在灰底内）', () => {
  const toolbarIdx = SHELL.indexOf('data-analytics-toolbar')
  const surfaceIdx = SHELL.indexOf('data-analytics-surface')
  const headStart = SHELL.indexOf('data-analytics-head')
  const headEnd = SHELL.indexOf('data-analytics-canvas')
  assert.ok(toolbarIdx > 0 && surfaceIdx > toolbarIdx, '工具栏必须在灰底容器之前')
  assert.ok(headStart > surfaceIdx && headEnd > headStart, 'KPI 折叠区与画布锚点必须存在')

  const toolbar = SHELL.slice(toolbarIdx, surfaceIdx)
  const head = SHELL.slice(headStart, headEnd)
  assert.match(toolbar, /<AnalyticsFilterBar/, '工具栏层必须是 AnalyticsFilterBar')
  assert.match(head, /<AnalyticsMetricStrip/, '灰底容器顶部必须是 4 张小卡')
  assert.doesNotMatch(head, /<AnalyticsFilterBar/, '工具栏不得再塞回灰底容器折叠区')

  // 已下线的组件不得再出现在主页面。
  assert.doesNotMatch(head, /<AnalyticsScopeBar/, '不得再渲染视角胶囊行（第 117-B7 轮下线）')
  assert.doesNotMatch(head, /<AnalyticsAiBar/, '不得再渲染 AI 问数条（第 117-B7 轮下线）')
})

test('R117B5-3 一体化工具栏内容齐备（左筛选 + 右输出）', () => {
  for (const t of ['按月', '按季', '半年', '按年']) {
    assert.ok(FILTER.includes(t), `粒度缺少：${t}`)
  }
  assert.match(FILTER, /data-analytics-scope-select/, '必须有视角分组下拉')
  assert.match(FILTER, /data-analytics-year/, '必须有年份下拉')
  // 第 117-B10 轮：同比开关移到「月度支出走势」卡片右上角，工具栏不再有它
  assert.ok(!/data-analytics-compare/.test(stripComments(FILTER)), '工具栏不得再有同比开关')
  // 第 117-B8 轮：价税合计 / 不含税 分段切换已删除，口径固定为价税合计
  assert.ok(!/data-analytics-basis/.test(stripComments(FILTER)), '不得再渲染口径切换控件')
  assert.ok(!/change-basis/.test(stripComments(FILTER)), '不得再声明 change-basis 事件')
  // 第 117-B10 轮：打印也下线，工具栏右侧只剩「生成报告」
  assert.ok(FILTER.includes('生成报告'), '输出动作缺少：生成报告')
  assert.ok(!stripComments(FILTER).includes('data-analytics-print'), '打印按钮必须已删除')
  // §10：全页只有「生成报告」是实心绿。
  const cleanFilter = stripComments(FILTER)
  assert.equal((cleanFilter.match(/theme="primary"/g) || []).length, 1, '整页只允许一个实心主按钮')
  assert.match(cleanFilter, /theme="primary"[\s\S]{0,300}生成报告/, '生成报告必须是主按钮')
})

// ---------------------------------------------------------------------------
// ③ 三层一起折叠
// ---------------------------------------------------------------------------

test('R117B5-4 下滚时灰底容器内的 4 张 KPI 小卡收起（工具栏常驻容器外）', () => {
  const headStart = SHELL.indexOf('data-analytics-head')
  const headEnd = SHELL.indexOf('data-analytics-canvas')
  const head = SHELL.slice(headStart, headEnd)
  assert.ok(head.includes('ssa__cards-row'), '折叠容器必须包含 4 张小卡')
  assert.ok(!head.includes('AnalyticsFilterBar'), '工具栏已上提到折叠容器外，不随滚动隐藏')
  const toolbarIdx = SHELL.indexOf('data-analytics-toolbar')
  assert.ok(toolbarIdx > 0 && toolbarIdx < headStart, '工具栏必须位于灰底容器折叠区之前')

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

test('R117B5-9 环形图激活扇区引出标签（第 117-B7 轮：浮窗已关闭）', () => {
  // 第 117-B7 轮：tooltip 整体关闭（引线标签已给出同一信息，浮窗只会遮挡圆环），
  // 因此 confine 不再需要 —— 断言改为「tooltip.show === false」。
  assert.match(DONUT, /tooltip:\s*\{\s*show:\s*false\s*\}/, '环形图浮窗必须关闭')
  assert.match(DONUT, /emphasis:\s*\{[\s\S]{0,400}label:\s*\{[\s\S]{0,120}show:\s*true/, '激活扇区必须引出标签')
  assert.match(DONUT, /position:\s*'outside'/, '引线标签必须在扇区外侧')
  assert.match(DONUT, /labelLine:\s*\{[\s\S]{0,120}show:\s*true/, '必须显示引导线')
  // 常规态不常显（避免 8 条线糊成一圈）；第 117-B10 轮 series.label 的 show
  // 改为受 `alwaysLabel` 控制（单分类分期饼图要常显全部非零月份），
  // 默认值 false 保证常规分类占比图仍只在激活时引线。
  assert.match(DONUT, /show:\s*!!props\.alwaysLabel/, '常显必须由 alwaysLabel 控制')
  assert.match(DONUT, /alwaysLabel:\s*false/, 'alwaysLabel 默认必须关闭')
})

// ---------------------------------------------------------------------------
// ⑦ 问数卡片
// ---------------------------------------------------------------------------

test('R117B5-10 问数 UI 已下线（第 117-B7 轮）', () => {
  // 第 117-B7 轮：问数卡片随问数条一起从工作台移除。
  const shellCode = stripComments(SHELL)
  assert.ok(!/data-ask-card|data-ask-close|data-ai-input/.test(shellCode), '工作台不得残留问数卡片锚点')
})

test('R117B5-11 主画布不再渲染固定卡占位', () => {
  assert.doesNotMatch(RENDERER, /AnalyticsPinnedSection/, '主画布不得再挂固定卡区块')
  assert.doesNotMatch(RENDERER, /pinned-views/, '不得再接收 pinnedViews')
  assert.doesNotMatch(SHELL, /pinned-views/, '工作台不得再传 pinnedViews')
})

test('R117B5-12 问数三态的接口契约保留（页面已不再调用）', () => {
  assert.match(API, /display_mode\?: 'text' \| 'table' \| 'chart'/, 'API 类型必须有 display_mode')
  assert.match(API, /export interface AnalyticsAskTable/, 'API 类型必须有明细表结构')
  assert.match(API, /table_data\?: AnalyticsAskTable/, '响应必须含 table_data')
  // 页面侧：不再引用问数结果（问数 UI 已下线）
  assert.ok(!/askResult|data-ask-table/.test(stripComments(SHELL)), '工作台不得再接问数结果')
})

test('R117B5-13 拦截态仍不画图（第 117-B7 轮：问数 UI 已下线）', () => {
  // 强约束保留在后端契约层：supported=false 时 widget_spec/widget_data 均为 null。
  assert.match(API, /supported\?: boolean/, '响应必须含 supported')
  assert.match(API, /widget_spec: BlueprintWidget \| null/, 'widget_spec 必须可空')
  assert.match(API, /widget_data: AnalyticsWidgetData \| null/, 'widget_data 必须可空')
  const shellCode = stripComments(SHELL)
  assert.ok(!/AnalyticsAiBar/.test(shellCode), '工作台不得再渲染问数条')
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
