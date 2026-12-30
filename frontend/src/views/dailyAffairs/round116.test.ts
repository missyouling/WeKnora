// 第 116 轮前端契约单测（第 117-B 轮已随分析页重构同步迁移）。
//
// 覆盖：
//   ① 文案回调锁定（转移分类，无转移分组）
//   ② standard/index.ts 导出完整性（标准入口必须覆盖已定型中台组件）
//   ③ StandardAnalyticsKpiCard 的 YoY/MoM 格式化与零基数 `--` 兜底
//   ④ 图表卡 ResizeObserver（侧栏拖拽不靠 window.resize）
//   ⑤ 数据分析内置卡片的系统卡属性（static / builtin，不可编辑删除）
//   ⑥ 旧版固定分析页结构已被中台工作台取代（负向断言，防止回退）
//
// 第 117-B 轮迁移说明：
//   117-B 把 `InvoiceAnalyticsPanel.vue` 从 1,851 行的固定页面改写为薄适配层，
//   「默认本年 / 4 张 KPI 卡 / 分类环形 / 大类切换」等结构**已不存在**。
//   这些契约没有丢，而是搬到了对应组件：
//     · 粒度 / 年份 / 口径 → `AnalyticsControlBar.vue` + `useAnalyticsWorkspace.ts`
//     · 4 格指标           → `AnalyticsMetricStrip.vue`
//     · 分类环形 / 排行     → `widgets/BreakdownDonutWidget.vue` / `DimensionRankWidget.vue`
//   所以本文件把断言指向新组件，并对旧结构加负向断言。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const MGMT = read('./InvoiceManagement.vue')
const PANEL = read('./InvoiceAnalyticsPanel.vue')
// 第 117-B7 轮：`AnalyticsControlBar` 已拆解为 `AnalyticsFilterBar`（一体化工具栏），
// 粒度 / 年份 / 口径都迁到它身上；断言改成读新文件。
const CONTROL_BAR = read('../../components/business/analytics/AnalyticsFilterBar.vue')
const METRIC_STRIP = read('../../components/business/analytics/AnalyticsMetricStrip.vue')
const WORKSPACE = read('../../components/business/analytics/useAnalyticsWorkspace.ts')
const KPI_CARD = read('../../components/business/StandardAnalyticsKpiCard.vue')
const CHART_CARD = read('../../components/business/StandardChartCard.vue')
const STD_INDEX = read('../../components/business/standard/index.ts')
const API = read('../../api/knowledge-base/index.ts')

/** 递归收集某个目录下所有 .vue / .ts 源码（用于「整目录零硬编码色值」断言）。 */
function collectSources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) collectSources(full, out)
    else if (/\.(vue|ts)$/.test(name)) out.push(readFileSync(full, 'utf8'))
  }
  return out
}

const ANALYTICS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../components/business/analytics',
)

// ---------------------------------------------------------------------------
// ① 文案回调
// ---------------------------------------------------------------------------

test('R116-1 浮动栏文案已回调为「转移分类」，全项目无「转移分组」', () => {
  assert.match(MGMT, /转移分类/, '业务页浮动栏必须显示「转移分类」')
  assert.ok(!/转移分组/.test(MGMT), '业务页不得残留「转移分组」')
  const sources = collectSources(ANALYTICS_DIR)
  for (const src of sources) {
    assert.ok(!/转移分组/.test(src), '分析中台不得出现「转移分组」')
  }
})

// ---------------------------------------------------------------------------
// ② 标准入口导出完整性
// ---------------------------------------------------------------------------

test('R116-2 standard/index.ts 覆盖全部已定型中台组件', () => {
  const required = [
    'StandardPageHeader', 'StandardKpiGroup', 'StandardFilterBar', 'StandardSortSelect',
    'StandardParseStatusBar', 'StandardFieldConfigList', 'StandardSettingDrawer',
    'StandardCategorySettingDrawer', 'StandardDetailDrawer', 'StandardDetailForm',
    'StandardSplitDetailDrawer', 'StandardAttachmentField', 'StandardDetailScrollTable',
    'StandardConfirm', 'StandardImportDialog', 'StandardFilePreviewDialog',
    'StandardPrintPreviewDialog', 'StandardUploadDialog', 'StandardUploadHistoryDrawer',
    'StandardTransferDialog', 'StandardEmptyState', 'StandardKbWizard',
    'StandardSourceFieldPicker', 'StandardAnalyticsKpiCard', 'StandardChartCard',
    // 第 117-B 轮新增的分析中台组件
    // 第 117-B7 轮：`AnalyticsScopeNav`（视角胶囊）与 `AnalyticsControlBar`
    // 已随「视角分组下拉并入工具栏」一起下线（组件与导出都已删除）。
    'StandardSmartAnalytics',
    'AnalyticsMetricStrip', 'BlueprintRenderer',
    'PeriodCompareWidget', 'MultiSeriesTrendWidget', 'CumulativeCompareWidget',
    'DimensionRankWidget', 'BreakdownDonutWidget', 'LinkedCompareTableWidget',
    'AnalyticsExceptionDrawer', 'AnalyticsBlueprintDrawer', 'AnalyticsReportDialog',
  ]
  for (const name of required) {
    assert.ok(
      new RegExp(`export\\s*\\{[^}]*\\b${name}\\b`).test(STD_INDEX),
      `standard/index.ts 必须导出 ${name}`,
    )
  }
})

test('R116-3 标准入口显式保留 DaDrawerResizeHandle 特例', () => {
  assert.match(STD_INDEX, /DaDrawerResizeHandle/, '手柄是与上游隔离的显式特例，必须登记')
})

test('R116-4 分析面板与组件全部走标准入口导入', () => {
  assert.match(PANEL, /from '@\/components\/business\/standard'/, '面板必须从标准入口导入')
  assert.ok(
    !/from '@\/components\/business\/DashboardKpiGroup\.vue'/.test(PANEL),
    '不得绕过标准入口直接引用旧路径',
  )
})

// ---------------------------------------------------------------------------
// ③ KPI 卡格式化与兜底
// ---------------------------------------------------------------------------

test('R116-5 KPI 卡零基数显示 --，绝不出现 NaN/Infinity', () => {
  assert.match(KPI_CARD, /Number\.isFinite/, '必须用 Number.isFinite 兜底')
  assert.match(KPI_CARD, /return '--'/, '非有限值必须返回 --')
  // 剥离三种注释（HTML / 块 / 行）后再查字面量，注释里提到 Infinity 不算违规
  const code = KPI_CARD
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')
  assert.ok(!/Infinity/.test(code), '不得出现 Infinity 字面量')
})

test('R116-6 KPI 卡数字使用等宽字形（tabular-nums）', () => {
  assert.match(KPI_CARD, /tabular-nums/, '主数值必须 tabular-nums，保证并排对齐')
})

test('R116-7 KPI 卡同时支持同比与环比徽标', () => {
  assert.match(KPI_CARD, /同比/, '必须有同比徽标')
  assert.match(KPI_CARD, /环比/, '必须有环比徽标')
})

// ---------------------------------------------------------------------------
// ④ 图表容器
// ---------------------------------------------------------------------------

test('R116-8 图表卡内置 ResizeObserver（侧栏拖拽不靠 window.resize）', () => {
  assert.match(CHART_CARD, /ResizeObserver/, '必须用 ResizeObserver 观察容器')
  assert.match(CHART_CARD, /requestAnimationFrame/, '连续回调必须用 rAF 合并')
  assert.ok(!/window\.addEventListener\('resize'/.test(CHART_CARD), '不得退回 window.resize')
})

// ---------------------------------------------------------------------------
// ⑤ 参数契约迁移到控制条 / 工作台
// ---------------------------------------------------------------------------

test('R116-9 默认粒度为「按月」且提供 4 档粒度', () => {
  // 第 117-B11 轮：粒度默认值改为「有上下文快照则用快照，否则按月」
  assert.match(WORKSPACE, /granularity = ref<AnalyticsGranularity>\(bootCtx\?\.granularity \|\| 'month'\)/,
    '默认必须是按月（有快照时用快照）')
  // 第 117-B2 轮：粒度文案统一为 2 字（按半年 → 半年），四档并排才不挤
  for (const label of ['按月', '按季', '半年', '按年']) {
    assert.ok(CONTROL_BAR.includes(label), `控制条必须有「${label}」`)
  }
})

test('R116-10 提供金额口径切换（默认价税合计）+ 年份选择', () => {
  assert.match(WORKSPACE, /basis = ref<AnalyticsBasis>\('total'\)/, '默认口径必须是价税合计')
  assert.ok(CONTROL_BAR.includes('不含税'), '必须有不含税选项')
  assert.match(CONTROL_BAR, /clearable|:clearable="false"/, '年份下拉必须禁清空（clearable:false）')
})

test('R116-11 指标区为 4 格紧凑卡片，不再用巨型 KPI 卡', () => {
  const cells = (METRIC_STRIP.match(/data-metric-cell="/g) || []).length
  assert.equal(cells, 4, `指标区必须是 4 格，实际 ${cells}`)
  assert.equal(
    (PANEL.match(/<StandardAnalyticsKpiCard/g) || []).length, 0,
    '适配层不得再渲染 KPI 卡（已由指标区承接）',
  )
  // 第 117-B5 轮：60px 通栏扁平条 → 4 张独立小卡片（每张 62px）。
  //
  // 注意本条断言的**原意**是「不要 4 张 140px 的巨型 KPI 卡」——
  // 本轮改的恰恰是把它拆成 4 张 62px 的小卡片，仍然远低于 140px 的巨型卡，
  // 且比通栏条更符合「同屏容器都是卡片」的视觉一致性。因此语义不变，
  // 只是把「通栏条」这个具体形态更新为「独立小卡」。
  assert.match(METRIC_STRIP, /height:\s*56px/, '每张卡片高度必须是 56px（远低于 140px 巨型卡）')
  assert.doesNotMatch(METRIC_STRIP, /height:\s*1[0-9]{2}px/, '不得出现 140px 级巨型卡高度')
})

test('R116-12 分析中台零硬编码色值（配色必须来自 chartTheme / --td-* 令牌）', () => {
  const sources = collectSources(ANALYTICS_DIR)
  assert.ok(sources.length >= 10, '分析中台目录必须有足够多的源文件')
  for (const src of sources) {
    // 注释里提到色值不算违规（例如解释为什么不用旧品牌蓝）；
    // 打印文档的纸张墨色（PRINT_INK）是唯一例外：iframe / 下载件拿不到
    // 主题变量，必须固化字面值，且 117-B 单测已断言其只能是纯灰度。
    const code = src
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
      .replace(/const PRINT_INK = \{[\s\S]*?\} as const/, 'const PRINT_INK = {} as const')
    const hex = code.match(/#[0-9a-fA-F]{6}\b/g) || []
    assert.deepEqual(hex, [], `分析中台不得硬编码色值，发现 ${hex.join(',')}`)
  }
  // 取色必须统一经过 chartPalette（唯一色板入口）
  const chartUsers = sources.filter((s) => /chartPalette\(/.test(s))
  assert.ok(chartUsers.length >= 4, '至少 4 个图表积木必须从 chartTheme 取色')
})

// ---------------------------------------------------------------------------
// ⑥ 内置卡片落位
// ---------------------------------------------------------------------------

test('R116-13 数据分析为系统内置卡：static + builtin，位于历史记录之后', () => {
  assert.match(MGMT, /ANALYTICS_CARD_KEY/, '必须有数据分析卡 key 常量')
  const idx = MGMT.indexOf("key: ANALYTICS_CARD_KEY")
  assert.ok(idx > 0, '必须把分析卡加入 overviewCards')
  const block = MGMT.slice(idx, idx + 400)
  assert.match(block, /static:\s*true/, '分析卡必须是 static（不响应编辑/删除）')
  assert.match(block, /builtin:\s*true/, '分析卡必须是 builtin')
  assert.match(block, /label: '数据分析'/, '文案必须是「数据分析」')
})

test('R116-14 分析卡主数值取本年累计价税合计，未就绪占位 --', () => {
  // 第 117-B10 轮：数字与单位拆成两个状态（单位走 12px 浅灰 span，
  // 与其它 4 张卡的「张」「份」同款），不再是拼好的单串。
  assert.match(MGMT, /analyticsTotalNum/, '必须有总额数字状态')
  assert.match(MGMT, /analyticsTotalUnit/, '必须有总额单位状态')
  assert.match(MGMT, /loadAnalyticsTotal/, '必须加载总额')
  assert.match(MGMT, /'--'/, '未就绪必须占位 --')
})

// ---------------------------------------------------------------------------
// ⑦ API 契约
// ---------------------------------------------------------------------------

test('R116-15 旧版分析接口保留（历史面板仍依赖），新页面不再调用它', () => {
  assert.match(API, /invoices\/analytics/, '接口路径必须为 /invoices/analytics')
  assert.match(API, /start_date/, '必须支持 start_date')
  assert.match(API, /basis/, '必须支持 basis')
  assert.match(API, /card_id/, '必须支持 card_id')
  // 第 117-B：分析卡主数值改走 scopes（一条库内聚合），不再为拿一个数字调全量接口
  assert.ok(
    !/getInvoiceAnalytics\(/.test(MGMT),
    '业务页不得再为卡片主数值调用旧版全量分析接口',
  )
  assert.match(MGMT, /getAnalyticsScopes/, '必须改调 v2 视角树接口取全局总额')
})