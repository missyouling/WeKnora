// 第 117-B7 轮前端契约单测：顶部瘦身 + 宽表全宽/双视图 + 环形图/柱图精修。
//
// 覆盖：
//   ① 顶部只剩两层：4 张小卡 + 一体化工具栏（视角分组下拉在工具栏内）
//   ② AI 问数条 / AI 规划 / 导出 已下线
//   ③ 外层容器圆角 12px + 卡片 10px + 顶部统一 gutter 口径
//   ④ 指标卡 hover / focus-visible 边框转品牌绿
//   ⑤ 宽表独占整行 + 吸左首列实体底 / z-index / 右分隔线
//   ⑥ 表格⇄饼图双视图切换（图标 + 默认表格 + resize）
//   ⑦ 环形图 tooltip 关闭 + 半径放大 + 右侧表头（分类/金额/占比）
//   ⑧ 柱图/双轴/多序列：axisPointer 不再 cross，Y 轴指针关闭
//   ⑨ 全目录零硬编码色值
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(path.join(HERE, rel), 'utf8')

const DIR = path.resolve(HERE, '../../components/business/analytics')
const SHELL = read('../../components/business/analytics/StandardSmartAnalytics.vue')
const FILTER = read('../../components/business/analytics/AnalyticsFilterBar.vue')
const STRIP = read('../../components/business/analytics/AnalyticsMetricStrip.vue')
const RENDERER = read('../../components/business/analytics/BlueprintRenderer.vue')
const TABLE = read('../../components/business/analytics/widgets/LinkedCompareTableWidget.vue')
const DONUT = read('../../components/business/analytics/widgets/BreakdownDonutWidget.vue')
const PERIOD = read('../../components/business/analytics/widgets/PeriodCompareWidget.vue')
const DUAL = read('../../components/business/analytics/widgets/DualAxisMetricWidget.vue')
const SERIES = read('../../components/business/analytics/widgets/MultiSeriesTrendWidget.vue')
const STD_INDEX = read('../../components/business/standard/index.ts')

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
// ① 顶部两层 + 视角分组下拉
// ---------------------------------------------------------------------------

test('R117B7-1 顶部结构（第 117-B9 轮：工具栏上提到灰底容器上方，KPI 留在容器内）', () => {
  const toolbarIdx = SHELL.indexOf('data-analytics-toolbar')
  const headStart = SHELL.indexOf('data-analytics-head')
  const headEnd = SHELL.indexOf('data-analytics-canvas')
  const head = SHELL.slice(headStart, headEnd)
  assert.ok(toolbarIdx > 0 && toolbarIdx < headStart, '工具栏必须在灰底容器折叠区之前')
  assert.match(head, /<AnalyticsMetricStrip/, '灰底容器顶部必须是 4 张小卡')
  assert.match(SHELL.slice(toolbarIdx, headStart), /<AnalyticsFilterBar/, '工具栏层必须是一体化工具栏')
  // 视角胶囊整行必须消失（注释里会说明「为什么下线」，只查代码体）
  assert.ok(!/ssa__scope-row/.test(SHELL), '不得再渲染视角胶囊行')
  assert.ok(!/AnalyticsScopeBar/.test(stripComments(SHELL)), '不得再引用视角胶囊组件')
})

test('R117B7-2 视角分组下拉在工具栏内（第 117-B10 轮顺序：粒度 → 年份 → 视角）', () => {
  assert.match(FILTER, /data-analytics-scope-select/, '工具栏必须有视角下拉')
  // 第 117-B10 轮：同比开关已移入走势图卡片，工具栏只剩 粒度 → 年份 → 视角
  const iGran = FILTER.indexOf('data-analytics-granularity')
  const iYear = FILTER.indexOf('data-analytics-year')
  const iScope = FILTER.indexOf('data-analytics-scope-select')
  assert.ok(iGran > 0 && iGran < iYear && iYear < iScope,
    '筛选顺序必须是 粒度 → 年份 → 视角')
  // 用 `:options` 数组（插槽会被 TDesign 把分组排到普通选项之前，全局总览会掉到最后）
  assert.match(FILTER, /:options="scopeOptions"/, '视角下拉必须传 options 数组')
  assert.match(FILTER, /group: card\.label/, '必须用分组表达层级')
  assert.match(FILTER, /\{ label: '全局总览', value: 'module:all' \}/, '必须有「全局总览」')
  // 全局总览必须是第一项（数组第一个元素）
  assert.ok(FILTER.indexOf("label: '全局总览'") < FILTER.indexOf('group: card.label'),
    '「全局总览」必须排在所有分组之前')
  assert.match(FILTER, /:clearable="false"/, '视角下拉必须禁清空（无 ×）')
  // 单子分类卡片：只出一个选项，不重复
  assert.match(FILTER, /if \(kids\.length <= 1\)/, '单子分类必须直出唯一子分类')
  // 顺序严格来自后端（filter 保序，不排序）
  assert.match(FILTER, /\(root\.children \|\| \[\]\)\.filter\(isAnalyticCard\)/, '分组顺序必须透传后端')
  assert.ok(!/\.sort\(/.test(stripComments(FILTER)), '不得按金额重排视角')
})

// ---------------------------------------------------------------------------
// ② 下线问数条 / AI 规划 / 导出
// ---------------------------------------------------------------------------

test('R117B7-3 AI 问数条、AI 规划、导出已下线', () => {
  const shell = stripComments(SHELL)
  assert.ok(!/AnalyticsAiBar/.test(shell), '工作台不得再渲染 AI 问数条')
  assert.ok(!/data-ai-input|data-ai-submit|data-ask-card/.test(shell), '不得残留问数锚点')
  assert.ok(!/AnalyticsBlueprintDrawer/.test(shell), '不得再挂载 AI 规划抽屉')

  const filter = stripComments(FILTER)
  assert.ok(!/data-analytics-ai-plan/.test(filter), '不得再有 AI 规划按钮')
  assert.ok(!/data-analytics-export/.test(filter), '不得再有导出按钮')
  assert.ok(!/AI 规划/.test(filter), '不得再出现「AI 规划」文案')
  // 第 117-B10 轮：打印也下线，工具栏只剩「生成报告」
  assert.ok(!/data-analytics-print/.test(filter), '工具栏打印按钮必须已删除')
  assert.match(filter, /data-analytics-report/, '必须保留生成报告按钮')

  // 三个组件文件与导出必须一并删除（否则就是死代码 / 构建期悬空引用）
  assert.ok(!existsSync(path.join(DIR, 'AnalyticsAiBar.vue')), 'AnalyticsAiBar.vue 必须已删除')
  assert.ok(!existsSync(path.join(DIR, 'AnalyticsScopeBar.vue')), 'AnalyticsScopeBar.vue 必须已删除')
  assert.ok(!existsSync(path.join(DIR, 'AnalyticsControlBar.vue')), 'AnalyticsControlBar.vue 必须已删除')
  const idx = stripComments(STD_INDEX)
  for (const gone of ['AnalyticsScopeBar', 'AnalyticsScopeNav', 'AnalyticsControlBar', 'AnalyticsAiBar', 'StandardAiAskBar']) {
    assert.ok(!new RegExp(`\\b${gone}\\b`).test(idx), `standard/index.ts 不得再导出 ${gone}`)
  }
})

test('R117B7-4 §10 唯一实心绿底：生成报告是主按钮，打印是描边', () => {
  const filter = stripComments(FILTER)
  assert.equal((filter.match(/theme="primary"/g) || []).length, 1, '整页只允许一个实心主按钮')
  assert.match(filter, /theme="primary"[\s\S]{0,300}生成报告/, '生成报告必须是主按钮')
  assert.equal((filter.match(/variant="outline"/g) || []).length, 1, '只保留一个描边按钮（打印）')
})

// ---------------------------------------------------------------------------
// ③ 容器圆角 + 对齐
// ---------------------------------------------------------------------------

test('R117B7-5 外层灰底容器 12px 四角圆角，内部卡片 10px', () => {
  assert.match(SHELL, /\.ssa\s*\{[\s\S]{0,600}border-radius:\s*var\(--app-radius-xl\)/, '外层容器必须 12px 圆角')
  assert.match(STRIP, /border-radius:\s*var\(--app-radius-lg\)/, '指标卡必须 10px 圆角')
  assert.match(RENDERER, /\.bp__wide[\s\S]{0,200}min-width:\s*0/, '宽表卡必须能撑满整行')
})

test('R117B7-6 顶部（卡片/工具栏）与画布共用同一左右内边距口径', () => {
  // gutter 补偿只在 .ssa__head 一处给；卡片区 / 工具栏自己不再留左右内边距
  // 第 117-B8 轮：顶部 12px 缓冲上移到 .ssa（折叠态保留），.ssa__head 只保留左右+底部
  assert.match(SHELL, /\.ssa\s*\{[\s\S]{0,900}padding-top:\s*12px/, '外层容器顶部必须保留 12px 缓冲')
  assert.match(SHELL, /padding:\s*0 calc\(16px \+ var\(--ssa-gutter, 0px\)\) 10px 16px/, '顶部必须统一 gutter 口径')
  assert.doesNotMatch(stripComments(STRIP), /padding-left:\s*16px/, '指标区不得再自己加左右内边距')
  assert.doesNotMatch(stripComments(STRIP), /padding-right:\s*calc\(/, '指标区不得再自己补偿 gutter')
  // 画布左右 padding 为 0（16px 留白来自 margin），否则会比顶部多缩进 16px
  assert.match(SHELL, /\.ssa__scroll\s*\{[\s\S]{0,600}padding:\s*12px 0 24px/, '画布左右 padding 必须为 0')
})

// ---------------------------------------------------------------------------
// ④ 指标卡 hover / focus
// ---------------------------------------------------------------------------

test('R117B7-7 指标卡悬停 / 聚焦：边框转品牌绿 + 上浮 1px（与顶部导航卡同款）', () => {
  assert.match(STRIP, /\.ms__card:hover\s*\{[\s\S]{0,200}border-color:\s*var\(--td-brand-color\)/, '悬停必须转品牌绿边框')
  assert.match(STRIP, /\.ms__card:hover\s*\{[\s\S]{0,200}transform:\s*translateY\(-1px\)/, '悬停必须上浮 1px')
  assert.match(STRIP, /\.ms__card:focus-visible\s*\{[\s\S]{0,200}border-color:\s*var\(--td-brand-color\)/, '聚焦必须转品牌绿边框')
  assert.match(STRIP, /transition:\s*border-color 0\.18s ease/, '必须有 0.18s 过渡（与顶部大卡一致）')
  // 不可点（0 项）时不得上浮
  assert.match(STRIP, /\.ms__card--check:disabled:hover\s*\{[\s\S]{0,160}transform:\s*none/, '禁用态不得上浮')
})

// ---------------------------------------------------------------------------
// ⑤ 宽表全宽 + 首列防穿透
// ---------------------------------------------------------------------------

test('R117B7-8 宽表独占整行（12 列）+ 饼图并入表卡', () => {
  assert.match(RENDERER, /class="bp__wide"/, '必须有独占整行的宽表卡')
  // 表格不再出现在 6:6 网格里
  assert.ok(!/bp__table|bp__primary/.test(stripComments(RENDERER)), '图表网格里不得再嵌表格')
  assert.match(RENDERER, /const donutNode = computed\(\(\) => \(table\.value \? donutView\.value : null\)\)/,
    '有宽表时环形图必须并入（不单独渲染）')
})

test('R117B7-9 表格首列防穿透：实体底色 + z-index + 右侧 1px 细线', () => {
  const code = stripComments(TABLE)
  // 不再用取不到值的 CSS 变量传底色
  assert.ok(!/--lt-row-bg/.test(code), '不得再用取不到值的 --lt-row-bg 变量')
  assert.match(code, /:deep\(\.t-table td\),[\s\S]{0,120}background:\s*var\(--td-bg-color-container\)/,
    '默认态必须是实体白底（吸左首列才不会透出下层文字）')
  assert.match(code, /:deep\(\.t-table td\.t-table__cell--fixed-left\)\s*\{[\s\S]{0,160}z-index:\s*3/, '吸左首列 z-index 3')
  assert.match(code, /border-right:\s*1px solid var\(--td-component-stroke\)/, '吸左首列必须有右侧细分隔线')
  // 第 117-B10 轮：表体不再内部滚动 → 取消 sticky 表头
  assert.doesNotMatch(code, /\.t-table thead\)\s*\{\s*position:\s*sticky/, '表头不得再 sticky')
})

// ---------------------------------------------------------------------------
// ⑥ 表格 ⇄ 饼图双视图切换
// ---------------------------------------------------------------------------

test('R117B7-10 宽表卡右上角双图标切换（表格 / 饼图）', () => {
  assert.match(RENDERER, /data-analytics-view-toggle/, '必须有视图切换容器')
  assert.match(RENDERER, /data-analytics-view-table/, '必须有表格视图按钮')
  assert.match(RENDERER, /data-analytics-view-donut/, '必须有饼图视图按钮')
  assert.match(RENDERER, /title="表格视图"/, '表格按钮必须有 title')
  assert.match(RENDERER, /title="饼图视图"/, '饼图按钮必须有 title')
  // 默认表格视图
  assert.match(RENDERER, /const wideView = ref<'table' \| 'donut'>\('table'\)/, '默认必须是表格视图')
  // 切到饼图后立即 resize（防白屏）
  assert.match(RENDERER, /void nextTick\(\(\) => wideDonutRef\.value\?\.resize\?\.\(\)\)/, '切到饼图必须立即 resize')
  assert.match(DONUT, /defineExpose\(\{ resize \}\)/, '环形图必须暴露 resize')
})

// ---------------------------------------------------------------------------
// ⑦ 环形图精修
// ---------------------------------------------------------------------------

test('R117B7-11 环形图：浮窗关闭 + 半径放大 + 表头三列', () => {
  assert.match(DONUT, /tooltip:\s*\{\s*show:\s*false\s*\}/, '浮窗必须彻底关闭')
  // 第 117-B10 轮：半径按是否常显分档（36/54 或 36/58），圆心左移 48%
  assert.match(DONUT, /radius:\s*props\.alwaysLabel \? \['36%',\s*'54%'\] : \['36%',\s*'58%'\]/,
    '半径必须按常显分档')
  assert.match(DONUT, /center:\s*\['48%',\s*'50%'\]/, '圆心左移 48% 给标签让位')
  // 表头三列
  assert.match(DONUT, /data-breakdown-head/, '必须有表头行')
  for (const label of ['分类', '金额', '占比']) {
    assert.ok(DONUT.includes(`>${label}<`), `表头缺列：${label}`)
  }
  // 列宽固定（收紧分类名与金额间距）
  assert.match(DONUT, /\.bd-head\s*\{[\s\S]{0,260}grid-template-columns:\s*8px minmax\(64px, 1fr\) 76px 44px/,
    '表头必须有固定轨道宽度（与数据行共用）')
  assert.match(DONUT, /\.bd-row\s*\{[\s\S]{0,220}grid-template-columns:\s*8px minmax\(64px, 1fr\) 76px 44px/,
    '数据行必须与表头共用同一套轨道')
})

// ---------------------------------------------------------------------------
// ⑧ 柱图去掉十字横线 / Y 轴蓝块
// ---------------------------------------------------------------------------

test('R117B7-12 柱图/双轴/多序列：axisPointer 不再 cross，Y 轴指针关闭', () => {
  for (const [name, src, want] of [
    ['PeriodCompare', PERIOD, 'shadow'],
    ['DualAxis', DUAL, 'shadow'],
    ['MultiSeries', SERIES, 'line'],
  ] as const) {
    assert.ok(!/type:\s*'cross'/.test(stripComments(src)), `${name} 不得再用 cross 十字准星`)
    assert.ok(src.includes(`axisPointer: { type: '${want}' }`), `${name} 必须改为 ${want}`)
    assert.match(src, /axisPointer:\s*\{\s*show:\s*false\s*\}/, `${name} 必须显式关闭 Y 轴指针`)
  }
})

// ---------------------------------------------------------------------------
// ⑨ 零硬编码色值
// ---------------------------------------------------------------------------

test('R117B7-13 全分析目录零硬编码色值', () => {
  for (const src of collectSources(DIR)) {
    const code = stripComments(src).replace(
      /const PRINT_INK = \{[\s\S]*?\} as const/,
      'const PRINT_INK = {} as const',
    )
    const hits = code.match(HEX) || []
    assert.deepEqual(hits, [], `发现硬编码色值：${hits.slice(0, 3).join(', ')}`)
  }
})
