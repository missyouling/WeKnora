// 第 117-B4 轮前端契约单测：精准问数 / 车牌根治 / 矩阵表补列 / 交互抛光。
//
// 覆盖：
//   ① 下滚自动收起控制头（滞回 + 冷却 + 不卸载 DOM）
//   ② 画布四角圆角 + 指标条右侧白块根治（实测 gutter 而不是写死 scrollbar-gutter）
//   ③ 视角胶囊顺序透传后端 + 单子分类直通 + 一级胶囊不灭
//   ④ 年份下拉只列真实有数据的年份
//   ⑤ 柱顶数值标签 + 卡片头「数值」开关
//   ⑥ 矩阵表动态列 / 行内占比 / 首列吸左
//   ⑦ 环形图扇区 ↔ 右侧行双向联动
//   ⑧ 多序列胶囊全量 + Tooltip 当月占比 + 关线不换色
//   ⑨ AI 问数拦截态（supported=false 不画图）
//   ⑩ 新文件零硬编码色值
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(path.join(HERE, rel), 'utf8')

const DIR = path.resolve(HERE, '../../components/business/analytics')
const SHELL = read('../../components/business/analytics/StandardSmartAnalytics.vue')
const SCOPE_BAR = read('../../components/business/analytics/AnalyticsScopeBar.vue')
const CONTROL_BAR = read('../../components/business/analytics/AnalyticsControlBar.vue')
const STRIP = read('../../components/business/analytics/AnalyticsMetricStrip.vue')
const RENDERER = read('../../components/business/analytics/BlueprintRenderer.vue')
const WORKSPACE = read('../../components/business/analytics/useAnalyticsWorkspace.ts')
const HOST = read('../../components/business/analytics/AnalyticsWidgetHost.vue')
const AI_BAR = read('../../components/business/analytics/AnalyticsAiBar.vue')
const API = read('../../api/invoice-analytics.ts')
const TABLE = read('../../components/business/analytics/widgets/LinkedCompareTableWidget.vue')
const DONUT = read('../../components/business/analytics/widgets/BreakdownDonutWidget.vue')
const SERIES = read('../../components/business/analytics/widgets/MultiSeriesTrendWidget.vue')
const PERIOD = read('../../components/business/analytics/widgets/PeriodCompareWidget.vue')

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
// ① 下滚自动收起控制头
// ---------------------------------------------------------------------------

test('R117B4-1 控制头下滚收起 / 上滚恢复，且不卸载 DOM', () => {
  assert.match(SHELL, /data-analytics-head/, '必须有控制头包裹层锚点')
  assert.match(SHELL, /:class="\{ 'is-tucked': headTucked \}"/, '必须有收起态绑定')
  assert.match(SHELL, /@scroll\.passive="onCanvasScroll"/, '画布必须监听滚动（passive 不阻塞）')
  assert.match(SHELL, /function onCanvasScroll/, '必须有滚动处理函数')
  // 用 max-height + opacity 过渡，而不是 v-if / display:none
  assert.match(SHELL, /\.ssa__head\.is-tucked\s*\{[\s\S]{0,120}max-height:\s*0/, '收起必须是 max-height:0')
  assert.match(SHELL, /max-height var\(--app-motion-base\) ease/, '必须有过渡动画（走动效令牌）')
  assert.doesNotMatch(SHELL, /v-if="!headTucked"/, '禁止用 v-if 卸载控制头（会丢下拉展开态）')
})

test('R117B4-2 收起具备滞回阈值与冷却锁（防惯性滚动抖动）', () => {
  assert.match(SHELL, /Math\.abs\(delta\) < 12/, '方向判定必须有 12px 滞回')
  assert.match(SHELL, /headLockUntil = now \+ 320/, '必须有 320ms 冷却锁')
  // 第 117-B5 轮：折叠区扩到三层（含 4 张小卡），阈值从 64 提到 80 ——
  // 收起带来的高度变化更大，阈值过低会有「刚滚一点整片消失」的跳动感。
  assert.match(SHELL, /if \(top <= 80\)/, '顶部 80px 内必须强制展开')
  assert.match(SHELL, /pointer-events:\s*none/, '收起后必须屏蔽点击（防键盘焦点落进不可见控件）')
})

// ---------------------------------------------------------------------------
// ② 画布圆角 + 指标条白块
// ---------------------------------------------------------------------------

test('R117B4-3 画布四角圆角', () => {
  assert.match(SHELL, /\.ssa__scroll\s*\{[\s\S]{0,900}border-radius:\s*var\(--app-radius-xl\)/, '画布必须有 xl 圆角（走设计令牌）')
})

test('R117B4-4 指标条右侧白块根治：实测 gutter 而非写死 scrollbar-gutter', () => {
  assert.match(SHELL, /function measureGutter/, '必须实测滚动条占位宽')
  assert.match(SHELL, /el\.offsetWidth - el\.clientWidth/, '必须用 offsetWidth-clientWidth 实测')
  assert.match(SHELL, /'--ssa-gutter': `\$\{gutterW\}px`/, '必须把实测值以 CSS 变量下发')
  assert.match(STRIP, /padding-right:\s*calc\(16px \+ var\(--ssa-gutter, 0px\)\)/, '指标条右侧必须按实测 gutter 补偿')
  // 指标条不是滚动容器，不能再对它有 scrollbar-gutter（会在无滚动条时硬留白）
  assert.doesNotMatch(stripComments(STRIP), /scrollbar-gutter/, '指标条不得再用 scrollbar-gutter')
})

// ---------------------------------------------------------------------------
// ③ 视角胶囊顺序 + 单子分类直通
// ---------------------------------------------------------------------------

test('R117B4-5 视角胶囊顺序完全透传后端（禁止按金额重排）', () => {
  assert.match(SCOPE_BAR, /\[root, \.\.\.\(root\.children \|\| \[\]\)\.filter\(isAnalyticCard\)\]/, '一级胶囊必须保持后端顺序')
  assert.doesNotMatch(stripComments(SCOPE_BAR), /\.sort\(/, '前端不得对胶囊排序（后端已按 sort_order）')
  assert.doesNotMatch(stripComments(WORKSPACE), /cardNodes\.sort|scopes\.sort/, '工作台也不得重排视角树')
})

test('R117B4-6 单子分类直通：点卡片直接落到唯一分类', () => {
  assert.match(WORKSPACE, /function resolveSingleChildScope/, '必须有单子分类解析')
  assert.match(WORKSPACE, /const target = resolveSingleChildScope\(key\)/, 'selectScope 必须先解析')
  assert.match(WORKSPACE, /cats\.length !== 1\) return key/, '多于 1 个子分类时不得直通')
  assert.match(WORKSPACE, /\(Number\(c\.total_amount\) \|\| 0\) > 0/, '0 金额的空分类不得直通')
  assert.match(WORKSPACE, /node\.type !== 'card'/, 'module:all 不得参与直通')
})

test('R117B4-7 单子分类不再渲染二级胶囊，一级胶囊保持高亮', () => {
  assert.match(SCOPE_BAR, /return kids\.length > 1 \? kids : \[\]/, '只有 1 个子分类时不渲染第二段')
  assert.match(SCOPE_BAR, /function isTopActive/, '必须有「子分类选中 → 一级高亮」判定')
  assert.match(SCOPE_BAR, /return \(top\.children \|\| \[\]\)\.some\(\(c\) => c\.key === props\.activeKey\)/, '父卡片必须因选中子分类而高亮')
})

test('R117B4-8 单分类视角隐藏单行分类对比表，主图铺满', () => {
  assert.match(WORKSPACE, /singleCategoryScope/, '必须有单分类视角判定')
  assert.match(RENDERER, /singleCategory\?: boolean/, '渲染器必须接收该标记')
  assert.match(RENDERER, /if \(rows\.length <= 1\) return null/, '1 行分类表必须被剔除')
  assert.match(RENDERER, /\.bp__main\.is-single\s*\{[\s\S]{0,120}minmax\(0, 1fr\)/, '无表时主图必须铺满整行')
  assert.match(SHELL, /:single-category="ws\.singleCategoryScope\.value"/, '工作台必须把标记传给渲染器')
})

// ---------------------------------------------------------------------------
// ④ 年份下拉
// ---------------------------------------------------------------------------

test('R117B4-9 年份下拉只列库内真实有数据的年份', () => {
  assert.match(API, /available_years\?: number\[\]/, '响应类型必须含 available_years')
  assert.match(WORKSPACE, /scopeTree\.value\?\.available_years/, '必须读真实年份')
  assert.match(WORKSPACE, /function syncYearToAvailable/, '首次进入必须对齐到最新数据年')
  assert.match(WORKSPACE, /if \(yearTouched\) return/, '用户手动选过的年份不得被覆盖')
  assert.match(WORKSPACE, /yearTouched = true/, 'setYear 必须标记用户已选')
  assert.doesNotMatch(stripComments(WORKSPACE), /length: 6 \}, \(_, i\) => now - i/, '不得再用「今年+前5年」写死')
})

// ---------------------------------------------------------------------------
// ⑤ 柱顶数值标签 + 开关
// ---------------------------------------------------------------------------

test('R117B4-10 柱图默认显示数值标签，且为数值留出顶部余量', () => {
  assert.match(PERIOD, /showValueLabel\?: boolean/, '必须有数值标签开关 prop')
  assert.match(PERIOD, /showValueLabel: true/, '默认必须开启')
  assert.match(PERIOD, /position: 'top'/, '标签必须在柱顶')
  assert.match(PERIOD, /top: props\.showValueLabel \? 46 : 26/, '开启标签时必须加大顶部余量（containLabel 不含 series.label）')
  assert.match(PERIOD, /rotate: labels\.length >= 10 \? 90 : 0/, '≥10 根柱必须旋转避让')
})

test('R117B4-11 卡片头「数值」开关只在柱图上出现', () => {
  assert.match(RENDERER, /data-analytics-value-toggle/, '必须有数值开关锚点')
  assert.match(RENDERER, /v-if="primary\.widget\.type === 'period_compare'"/, '开关只在分期柱图出现')
  assert.match(RENDERER, /:show-value-label="showValueLabel"/, '必须把开关值传给柱图')
  assert.match(RENDERER, /function onToggleValueLabel/, '必须有切换处理')
})

// ---------------------------------------------------------------------------
// ⑥ 矩阵表动态列
// ---------------------------------------------------------------------------

test('R117B4-12 矩阵表按后端声明渲染动态拆分列', () => {
  assert.match(API, /export interface AnalyticsTableColumn/, '必须有列声明类型')
  assert.match(API, /breakdown_columns\?: AnalyticsTableColumn\[\]/, 'WidgetData 必须含 breakdown_columns')
  assert.match(API, /period_columns\?: string\[\]/, 'WidgetData 必须含 period_columns')
  assert.match(TABLE, /props\.data\.breakdown_columns/, '必须读拆分列声明')
  assert.match(TABLE, /for \(const c of breakdownColumns\.value\)/, '必须逐列生成列定义')
  assert.match(TABLE, /periodColumns\.value\.length/, '分类模式必须用期间列')
})

test('R117B4-13 拆分格渲染「金额 + 行内占比」', () => {
  assert.match(API, /export interface AnalyticsTableCell/, '必须有格子类型')
  assert.match(API, /cells\?: AnalyticsTableCell\[\]/, 'TableRow 必须含 cells')
  assert.match(TABLE, /cellOf\(row, col\.key\)\.share/, '格子必须显示行内占比')
  assert.match(TABLE, /function buildCellMap/, '必须有 cells → 列索引映射')
  // 行内占比分母是本行金额，不是全局
  assert.match(TABLE, /share: v > 0 \? `\$\{\(Number\(c\.share_pct\) \|\| 0\)\.toFixed\(0\)\}%` : ''/, '占比必须来自后端 share_pct')
})

test('R117B4-14 首列吸左固定（第 117-B5 轮移除占比细条与粗竖条）', () => {
  assert.match(TABLE, /fixed: 'left' as const/, '首列必须吸左')
  assert.match(TABLE, /t-table__cell--fixed-left/, '必须为吸左列补底色（防下层透出）')
  assert.match(API, /share_pct\?: number/, 'TableRow 必须含 share_pct')
  // 第 117-B5 轮有意移除：细条与文字争视觉、粗竖条在浅色表格里像脏边。
  assert.doesNotMatch(stripComments(TABLE), /lt-first-bar/, '占比细条已在 117-B5 移除')
  assert.doesNotMatch(stripComments(TABLE), /cell--fixed-left::after/, '吸左列的渐变竖条已在 117-B5 移除')
})

// ---------------------------------------------------------------------------
// ⑦ 环形图联动
// ---------------------------------------------------------------------------

test('R117B4-15 环形图行 ↔ 扇区双向联动', () => {
  assert.match(DONUT, /@mouseenter="onRowEnter\(i\)"/, '行悬停必须触发扇区高亮')
  assert.match(DONUT, /host\.highlight\(0, i\)/, '行悬停必须 highlight 扇区')
  assert.match(DONUT, /host\.clearHighlight\(\)/, '离开必须清除高亮')
  assert.match(DONUT, /inst\.on\('mouseover'/, '扇区悬停必须回传行高亮')
  assert.match(DONUT, /class="bd-row" :class="\{ 'is-active': i === activeIndex \}"/, '行必须有联动高亮态')
  assert.match(DONUT, /scaleSize: 8/, '扇区放大必须够明显')
})

// ---------------------------------------------------------------------------
// ⑧ 多序列
// ---------------------------------------------------------------------------

test('R117B4-16 多序列胶囊全量展示且单行横向滚动', () => {
  assert.match(SERIES, /v-for="name in allNames"/, '胶囊必须遍历全部序列')
  assert.doesNotMatch(stripComments(SERIES), /slice\(0, 5\)/, '不得再只显示前 5 条')
  assert.match(SERIES, /flex-wrap: nowrap/, '胶囊必须单行（不得折行吃掉图表高度）')
  assert.match(SERIES, /overflow-x: auto/, '胶囊必须横向滚动')
})

test('R117B4-17 Tooltip 含当月占比，且关线不换色', () => {
  assert.match(SERIES, /function visibleTotals/, '必须算可见序列当月合计（占比分母）')
  assert.match(SERIES, /const pct = total > 0 \? \(v \/ total\) \* 100 : 0/, '必须算占比')
  assert.match(SERIES, /pct\.toFixed\(0\)/, 'Tooltip 必须展示占比')
  assert.match(SERIES, /const colorOf = \(name: string\): string/, '颜色必须按原始序列名取')
  assert.match(SERIES, /allNames\.value\.indexOf\(name\)/, '颜色下标必须来自原始顺序（关线不换色）')
  assert.match(SERIES, /legend: \{ show: false \}/, '必须关闭内置 legend（胶囊已承担开关）')
})

// ---------------------------------------------------------------------------
// ⑨ AI 问数拦截态
// ---------------------------------------------------------------------------

test('R117B4-18 拦截态不画图，只给引导与推荐问句', () => {
  assert.match(API, /supported\?: boolean/, '响应必须含 supported')
  assert.match(API, /source: 'ai' \| 'rule' \| 'guard'/, 'source 必须含 guard')
  assert.match(API, /widget_spec: BlueprintWidget \| null/, 'widget_spec 必须可空')
  assert.match(API, /widget_data: AnalyticsWidgetData \| null/, 'widget_data 必须可空')
  assert.match(AI_BAR, /data-ask-guard/, '必须有拦截态区块')
  assert.match(AI_BAR, /v-if="result && result\.supported === false"/, '拦截态必须先于卡片分支判定')
  assert.match(AI_BAR, /const canRenderCard = computed/, '卡片渲染必须有独立判据')
  assert.match(AI_BAR, /if \(r\.supported === false\) return false/, '拦截态不得进入卡片分支')
  assert.match(AI_BAR, /data-ai-guard-chip/, '拦截态必须给可点的推荐问句')
})

test('R117B4-19 拦截态下不渲染图表（第 117-B5 轮：导出/固定入口已移除）', () => {
  // 导出与固定两个入口在 117-B5 被删除，因此这里改为锁定「拦截态不画图」这条真正的不变量。
  assert.match(AI_BAR, /v-if="result && result\.supported === false"/, '拦截态分支必须先于卡片分支')
  assert.match(AI_BAR, /if \(r\.supported === false\) return false/, '拦截态不得进入卡片分支')
  assert.match(WORKSPACE, /if \(!spec\) return false/, '无声明时不得固定（固定能力仍存在于蓝图抽屉）')
  assert.match(HOST, /const ready = computed\(\(\) => !!props\.widget && !!props\.data\)/, '分发器必须判空才渲染')
})

// ---------------------------------------------------------------------------
// ⑩ 零硬编码色值
// ---------------------------------------------------------------------------

test('R117B4-20 分析模块不引入硬编码色值（延续 117-B 锁）', () => {
  for (const src of collectSources(DIR)) {
    // 打印文档必须固化纸张色（iframe / 下载件拿不到主题变量），
    // 因此只放行 `PRINT_INK` 这一段声明，其余一律零字面色值（与 117-B/117-C 同规则）。
    const code = stripComments(src).replace(
      /const PRINT_INK = \{[\s\S]*?\} as const/,
      'const PRINT_INK = {} as const',
    )
    const hits = code.match(HEX) || []
    assert.deepEqual(hits, [], `不得出现硬编码色值：${hits.slice(0, 3).join(', ')}`)
  }
})
