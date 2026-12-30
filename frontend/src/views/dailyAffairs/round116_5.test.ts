// 第 116.5 轮前端契约单测（第 117-B 轮已随分析页重构同步迁移）。
//
// 覆盖：
//   ① 历史卡三态语义色（红 > 黄 > 绿 优先级）
//   ② 历史来源下拉动态含自定义分类（不再只看当前列表）
//   ③ StandardChartCard 覆盖式 Loading 不卸载插槽（P0 白屏根因）
//   ④ 蓝图 4 槽位 / 6 积木齐备（原「4 种分类驱动视图」的取代方案）
//   ⑤ 分类下拉分组 → 左侧视角树（动态子分类）
//   ⑥ 独立滚动容器 + 图表实例自愈（延续 P0 修复）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const PANEL = read('./InvoiceAnalyticsPanel.vue')
const MGMT = read('./InvoiceManagement.vue')
const HIST = read('./InvoiceHistoryPanel.vue')
const CHART_CARD = read('../../components/business/StandardChartCard.vue')
const KPI_CARD = read('../../components/business/StandardAnalyticsKpiCard.vue')
const KPI_GROUP = read('../../components/business/DashboardKpiGroup.vue')
const SHELL = read('../../components/business/analytics/StandardSmartAnalytics.vue')
const RENDERER = read('../../components/business/analytics/BlueprintRenderer.vue')
// 第 117-B7 轮：视角胶囊条（AnalyticsScopeBar）已下线，视角选择并入工具栏的
// 分组下拉 —— 断言改为读 `AnalyticsFilterBar.vue`（同一个「子分类必须动态」契约）。
const SCOPE_NAV = read('../../components/business/analytics/AnalyticsFilterBar.vue')
const CHART_HOST = read('../../components/business/analytics/useChartHost.ts')
const API_TYPES = read('../../api/invoice-analytics.ts')
const DONUT = read('../../components/business/analytics/widgets/BreakdownDonutWidget.vue')

function stripComments(src: string): string {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')
}

// ---------------------------------------------------------------------------
// ① 历史卡三态色
// ---------------------------------------------------------------------------

test('R116_5-1 历史卡三态语义色且严格优先级（第 117-B9 轮：正常态恢复默认品牌绿）', () => {
  assert.match(MGMT, /historyTone/, '必须有历史卡语义色判定')
  // 保持红 > 黄优先级；正常态不再挂 is-ok-surface（它会把数字压成深色，
  // 与顶部其它 4 张卡片的品牌绿不一致 —— 第 117-B9 轮改为返回空串）
  const idxErr = MGMT.indexOf('is-error-surface')
  const idxWarn = MGMT.indexOf('is-warn-surface')
  assert.ok(idxErr > 0 && idxWarn > 0 && idxErr < idxWarn, '判定顺序必须是 红 → 黄 → 正常')
  assert.match(MGMT, /failed > 0/, '红色条件必须是「有失败」')
  assert.match(MGMT, /runningCount > 0/, '黄色条件必须是「有在途任务」')
  assert.match(MGMT, /runningCount > 0 \? 'is-warn-surface' : ''/, '正常态必须返回空串（继承卡片默认品牌绿）')
})

test('R116_5-2 三态色样式只用 --td-* 语义令牌', () => {
  for (const cls of ['is-error-surface', 'is-warn-surface', 'is-ok-surface']) {
    assert.ok(KPI_GROUP.includes(cls), `必须定义 ${cls} 样式`)
  }
  assert.match(KPI_GROUP, /is-error-surface[\s\S]{0,400}--td-error-color/, '红色态用 --td-error-color')
  assert.match(KPI_GROUP, /is-warn-surface[\s\S]{0,300}--td-warning-color/, '黄色态用 --td-warning-color')
})

// ---------------------------------------------------------------------------
// ② 历史来源下拉
// ---------------------------------------------------------------------------

test('R116_5-3 来源下拉取分类字典而非仅当前列表', () => {
  assert.match(HIST, /invoiceCategoryOptions/, '必须复用分类字典')
  assert.match(HIST, /listFleetCategories\(\{\s*scope:\s*'invoice'/, '必须拉 invoice 全部分类')
  assert.match(HIST, /new Set<string>\(\[\.\.\.invoiceCategoryOptions\.value/, '必须是并集而非仅列表统计')
})

test('R116_5-4 来源下拉监听分类变更事件', () => {
  assert.match(HIST, /fleet-categories-changed/, '必须监听分类变更事件')
  assert.match(HIST, /removeEventListener/, '必须移除监听（防泄漏）')
})

test('R116_5-5 来源下拉保持 clearable:false 规范', () => {
  assert.match(HIST, /clearable:\s*false/, '下拉必须无清除按钮')
})

// ---------------------------------------------------------------------------
// ③ 覆盖式 Loading（P0 白屏根因）
// ---------------------------------------------------------------------------

test('R116_5-6 ChartCard 插槽恒常驻，Loading 为覆盖遮罩', () => {
  const code = stripComments(CHART_CARD)
  const slotIdx = code.indexOf('<slot />')
  assert.ok(slotIdx > 0, '必须有默认插槽')
  const before = code.slice(Math.max(0, slotIdx - 260), slotIdx)
  assert.ok(!/v-if|v-else/.test(before), '插槽容器不得带 v-if/v-else（否则会被卸载）')
  assert.match(code, /sa-chart-card__overlay/, '必须有覆盖式遮罩类')
  assert.match(CHART_CARD, /position:\s*absolute/, '遮罩必须绝对定位覆盖')
})

// ---------------------------------------------------------------------------
// ④ 蓝图槽位与积木
// ---------------------------------------------------------------------------

test('R116_5-7 全文不存在「专项对比分析」（不得回退到固定区块）', () => {
  assert.ok(!PANEL.includes('专项对比分析'), '适配层不得出现「专项对比分析」')
  assert.ok(!RENDERER.includes('专项对比分析'), '渲染器不得出现「专项对比分析」')
})

test('R116_5-8 6 种积木类型在类型层与渲染层一一对应', () => {
  for (const t of [
    'period_compare', 'multi_series_trend', 'cumulative_compare',
    'dimension_rank', 'breakdown_donut', 'linked_compare_table',
  ]) {
    assert.ok(API_TYPES.includes(t), `类型定义必须包含 ${t}`)
    assert.ok(RENDERER.includes(t), `渲染器必须能渲染 ${t}`)
  }
})

test('R116_5-9 每个积木都有真实图表/DOM 锚点（供 E2E 断言）', () => {
  const anchors = [
    ['widgets/PeriodCompareWidget.vue', 'data-period-compare-chart'],
    ['widgets/MultiSeriesTrendWidget.vue', 'data-multi-series-chart'],
    ['widgets/CumulativeCompareWidget.vue', 'data-cumulative-compare-chart'],
    ['widgets/DimensionRankWidget.vue', 'data-dimension-rank'],
    ['widgets/BreakdownDonutWidget.vue', 'data-breakdown-donut-chart'],
    ['widgets/LinkedCompareTableWidget.vue', 'data-linked-compare-table'],
  ] as const
  for (const [file, anchor] of anchors) {
    const src = read(`../../components/business/analytics/${file}`)
    assert.ok(src.includes(anchor), `${file} 必须有锚点 ${anchor}`)
  }
})

test('R116_5-10 页面不得为单一分类写死特判（通行费/单供应商均已由蓝图决策）', () => {
  assert.ok(!/TOLL_CATEGORY/.test(PANEL), '不得在页面写死通行费分类常量')
  assert.ok(!/TOLL_CATEGORY/.test(RENDERER), '不得在渲染器写死通行费分类常量')
  // 死环防护在数据层：无构成数据时不画（而不是在页面里 `if 分类===x`）。
  // 第 117-C 轮把空态判据抽到 widgetGuards，三处区块共用同一份。
  const GUARDS = read('../../components/business/analytics/widgetGuards.ts')
  assert.match(GUARDS, /case 'breakdown_donut':[\s\S]{0,120}breakdown/,
    '构成图必须按数据是否为空判空态')
  assert.match(GUARDS, /export function isDeadRing/, '必须有单扇区死环判据')
})

test('R116_5-11 视角分组下拉动态渲染子分类（不写死分类名）', () => {
  // 第 117-B7 轮：胶囊条 → 工具栏内的分组下拉；「子分类必须动态」这条契约不变。
  assert.match(SCOPE_NAV, /card\.children/, '分组必须来自接口返回的 children')
  assert.match(SCOPE_NAV, /const cards = \(root\.children \|\| \[\]\)\.filter\(isAnalyticCard\)/, '必须遍历动态一级卡')
  assert.match(SCOPE_NAV, /group: card\.label/, '必须用分组表达 一级卡 → 子分类 的层级')
  // 注释里出现分类名（解释为什么不写死）不算违规，只查代码体
  assert.ok(!/电话费/.test(stripComments(SCOPE_NAV)), '不得写死任何分类名（否则新建分类看不到）')
  assert.match(SCOPE_NAV, /data-analytics-scope-select/, '视角下拉必须有锚点')
})

test('R116_5-12 环形图关闭内置 legend（旧版遮挡扇区的根因）', () => {
  assert.match(DONUT, /legend:\s*\{\s*show:\s*false\s*\}/, '必须关闭 ECharts 内置 legend')
})

// ---------------------------------------------------------------------------
// ⑤ 指标卡与其余打磨
// ---------------------------------------------------------------------------

test('R116_5-13 异常 KPI 卡不重复打印 sub', () => {
  assert.match(KPI_CARD, /hasBadges/, '必须有 hasBadges 判据')
  assert.match(KPI_CARD, /v-if="sub && hasBadges"/, '底部 sub 必须用 hasBadges')
  const badgesCond = KPI_CARD.match(/const hasBadges = computed\(\s*\(\) => ([^)]+)\)/s)
  assert.ok(badgesCond, 'hasBadges 必须可解析')
  assert.match(badgesCond![1], /mom !== null/, 'hasBadges 必须排除 mom===null')
})

test('R116_5-14 时间筛选改为「年份 + 粒度」，不再有快捷区间与日期框', () => {
  assert.ok(!/rangeKey/.test(PANEL), '适配层不得保留快捷时间分段')
  assert.ok(!PANEL.includes('t-date-range-picker'), '适配层不得保留日期区间选择器')
  assert.match(SHELL, /change-year/, '年份切换必须由控制条上抛')
  assert.match(SHELL, /change-granularity/, '粒度切换必须由控制条上抛')
})

test('R116_5-15 排行顺序由后端决定，前端不得再排序', () => {
  assert.ok(!/\.sort\(/.test(DONUT), '构成图不得在前端排序（后端已按金额降序）')
  const rank = read('../../components/business/analytics/widgets/DimensionRankWidget.vue')
  assert.ok(!/\.sort\(/.test(rank), '排行不得在前端排序（否则与导出/表格口径不一致）')
})

test('R116_5-16 适配层零硬编码色值', () => {
  const hex = stripComments(PANEL).match(/#[0-9a-fA-F]{6}\b/g) || []
  assert.deepEqual(hex, [], `不得硬编码色值，发现 ${hex.join(',')}`)
})

test('R116_5-17 工作台有独立滚动容器（flex:1 + min-height:0）', () => {
  assert.match(SHELL, /data-analytics-canvas/, '必须有画布滚动锚点')
  assert.match(SHELL, /\.ssa__scroll\s*\{[\s\S]{0,300}overflow-y:\s*auto/, '画布必须 overflow-y:auto')
  assert.match(SHELL, /\.ssa__scroll\s*\{[\s\S]{0,300}min-height:\s*0/, '必须有 min-height:0（flex 收缩前提）')
  assert.match(SHELL, /\.ssa__scroll\s*\{[\s\S]{0,120}flex:\s*1/, '画布必须 flex:1 吃掉剩余高度')
})

test('R116_5-18 历史页挂载同源状态条', () => {
  assert.match(HIST, /StandardParseStatusBar/, '历史页必须挂状态条')
  assert.match(HIST, /data-hist-status-bar/, '必须有状态条锚点')
  assert.match(HIST, /runningFiles/, '状态条数据必须来自共享轮询')
})

test('R116_5-19 图表实例失效时自动重建（ensureChart 三条判据）', () => {
  assert.match(CHART_HOST, /function ensure\(\)/, '必须有统一 ensure()')
  assert.match(CHART_HOST, /isDisposed\(\)/, '必须检查 isDisposed')
  assert.match(CHART_HOST, /getDom\(\) !== node/, '必须检查 DOM 是否更换')
  assert.match(CHART_HOST, /clientWidth <= 0/, '必须拒绝 0 尺寸容器（否则建出死实例）')
})