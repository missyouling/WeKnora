// 第 116 轮前端契约单测。
//
// 覆盖：
//   ① 文案回调锁定（转移分类，无转移分组）
//   ② standard/index.ts 导出完整性（标准入口必须覆盖已定型中台组件）
//   ③ StandardAnalyticsKpiCard 的 YoY/MoM 格式化与零基数 `--` 兜底
//   ④ InvoiceAnalyticsPanel 的筛选/Tab 结构契约（默认本年、口径切换、图表区块）
//   ⑤ 数据分析内置卡片的系统卡属性（static / builtin，不可编辑删除）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const MGMT = read('./InvoiceManagement.vue')
const PANEL = read('./InvoiceAnalyticsPanel.vue')
const KPI_CARD = read('../../components/business/StandardAnalyticsKpiCard.vue')
const CHART_CARD = read('../../components/business/StandardChartCard.vue')
const STD_INDEX = read('../../components/business/standard/index.ts')
const API = read('../../api/knowledge-base/index.ts')

// ---------------------------------------------------------------------------
// ① 文案回调
// ---------------------------------------------------------------------------

test('R116-1 浮动栏文案已回调为「转移分类」，全项目无「转移分组」', () => {
  assert.match(MGMT, /转移分类/, '业务页浮动栏必须显示「转移分类」')
  assert.ok(!/转移分组/.test(MGMT), '业务页不得残留「转移分组」')
  assert.ok(!/转移分组/.test(PANEL), '分析面板不得出现「转移分组」')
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
// ④ 图表容器与面板结构
// ---------------------------------------------------------------------------

test('R116-8 图表卡内置 ResizeObserver（侧栏拖拽不靠 window.resize）', () => {
  assert.match(CHART_CARD, /ResizeObserver/, '必须用 ResizeObserver 观察容器')
  assert.match(CHART_CARD, /requestAnimationFrame/, '连续回调必须用 rAF 合并')
  assert.ok(!/window\.addEventListener\('resize'/.test(CHART_CARD), '不得退回 window.resize')
})

test('R116-9 面板默认选中「本年」且提供 5 个快捷分段', () => {
  assert.match(PANEL, /rangeKey = ref<[^>]*>\('year'\)/, '默认必须是本年')
  for (const label of ['本月', '近3个月', '本年', '去年', '近12个月']) {
    assert.ok(PANEL.includes(label), `必须有「${label}」快捷分段`)
  }
})

test('R116-10 面板提供金额口径切换与动态分类筛选', () => {
  assert.match(PANEL, /basis = ref<[^>]*>\('total'\)/, '默认口径必须是价税合计')
  assert.match(PANEL, /不含税金额/, '必须有不含税金额选项')
  // 第 116.5 轮：分类选项由扁平数组升级为按卡片分组（cardGroups），
  // 以支持「选整卡 vs 选子分类」驱动不同视图。
  assert.match(PANEL, /cardGroups/, '分类选项必须动态来自 props（按卡片分组）')
})

test('R116-11 面板含 4 张 KPI + 月度走势 + 分类环形两大图表', () => {
  const kpiCount = (PANEL.match(/<StandardAnalyticsKpiCard/g) || []).length
  assert.equal(kpiCount, 4, `必须有 4 张 KPI 卡，实际 ${kpiCount}`)
  assert.match(PANEL, /chart-key="monthly"/, '必须有月度走势图')
  assert.match(PANEL, /chart-key="category"/, '必须有分类环形图')
  assert.match(PANEL, /叠加去年同期/, '必须有去年同期开关')
  assert.match(PANEL, /按大类/, '必须有按大类切换')
  assert.match(PANEL, /按子分类/, '必须有按子分类切换')
})

test('R116-12 面板零硬编码色值（配色必须来自 chartTheme）', () => {
  assert.match(PANEL, /chartPalette/, '必须从 chartTheme 取色')
  // 排除 CSS 变量与注释后不应残留 #rrggbb
  const code = PANEL.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  const hex = code.match(/#[0-9a-fA-F]{6}\b/g) || []
  assert.equal(hex.length, 0, `不得硬编码色值，发现 ${hex.join(',')}`)
})

// ---------------------------------------------------------------------------
// ⑤ 内置卡片落位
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
  assert.match(MGMT, /analyticsTotalText/, '必须有总额状态')
  assert.match(MGMT, /loadAnalyticsTotal/, '必须加载总额')
  assert.match(MGMT, /'--'/, '未就绪必须占位 --')
})

// ---------------------------------------------------------------------------
// ⑥ API 契约
// ---------------------------------------------------------------------------

test('R116-15 分析接口路径与参数正确', () => {
  assert.match(API, /invoices\/analytics/, '接口路径必须为 /invoices/analytics')
  assert.match(API, /start_date/, '必须支持 start_date')
  assert.match(API, /basis/, '必须支持 basis')
  assert.match(API, /card_id/, '必须支持 card_id')
})
