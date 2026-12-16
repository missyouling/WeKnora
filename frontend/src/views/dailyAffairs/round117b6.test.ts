// 第 117-B6 轮前端契约单测：单滚动条 + 4 张小卡重组 + 6 项真机修复。
//
// 覆盖：
//   ① 单滚动条：只有画布滚动，根组件与宿主层都 overflow:hidden
//   ② 4 张小卡：56px 高、紧凑内联徽标、不再左右拉扯出空白
//   ③ 柱图「数值」开关默认 false
//   ④ 环形图紧凑半径（38%/58%）+ confine + 引线标签
//   ⑤ 表格：行级 CSS 变量统一底色 + 独立占比列 + 统一列内边距
//   ⑥ 两处返回入口：分析页「← 返回全局」、列表页「← 返回数据分析」
//   ⑦ 上滚恢复：wheel 兜底 + 余量判据
//   ⑧ 零硬编码色值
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
// 第 117-B7 轮：视角胶囊条下线 → 视角选择并入工具栏（AnalyticsFilterBar）
const SCOPE = read('../../components/business/analytics/AnalyticsFilterBar.vue')
const TABLE = read('../../components/business/analytics/widgets/LinkedCompareTableWidget.vue')
const DONUT = read('../../components/business/analytics/widgets/BreakdownDonutWidget.vue')
const RENDERER = read('../../components/business/analytics/BlueprintRenderer.vue')
const PANEL = read('./InvoiceAnalyticsPanel.vue')
const MGMT = read('./InvoiceManagement.vue')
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
// ① 单滚动条
// ---------------------------------------------------------------------------

test('R117B6-1 全页只有一个垂直滚动容器（消除双滚动条）', () => {
  // 画布是唯一滚动者。
  assert.match(SHELL, /\.ssa__scroll\s*\{[\s\S]{0,700}overflow-y:\s*auto/, '画布必须是唯一滚动容器')
  // 根组件不得滚动：height:100% 在无确定高度的父级里会退化成 auto，
  // 于是页面与画布各出一条滚动条 —— 必须改为 flex:1 + overflow:hidden。
  assert.doesNotMatch(stripComments(SHELL), /\.ssa\s*\{[^}]*height:\s*100%/, '根组件不得用 height:100%')
  assert.match(SHELL, /\.ssa\s*\{[\s\S]{0,300}flex:\s*1/, '根组件必须 flex:1 填满父级')
  assert.match(SHELL, /\.ssa\s*\{[\s\S]{0,300}overflow:\s*hidden/, '根组件必须 overflow:hidden（自身不滚动）')
  // 宿主层同样只给高度、不滚动。
  assert.match(PANEL, /\.ia-host\s*\{[\s\S]{0,300}overflow:\s*hidden/, '宿主层必须 overflow:hidden')
  assert.match(PANEL, /\.ia-host\s*\{[\s\S]{0,300}min-height:\s*0/, '宿主层必须 min-height:0（否则被内容顶开）')
})

// ---------------------------------------------------------------------------
// ② 4 张小卡重组
// ---------------------------------------------------------------------------

test('R117B6-2 4 张小卡 56px 且内部紧凑（无左右拉扯空白）', () => {
  assert.match(STRIP, /height:\s*56px/, '卡片高度必须 56px')
  assert.match(STRIP, /grid-template-columns:\s*repeat\(4, minmax\(0, 1fr\)\)/, '必须 4 列等分')
  assert.match(STRIP, /gap:\s*12px/, '间距必须 12px')
  // 标签行与数值行同处一列左对齐，不允许 space-between 把两行拉向两端
  // （那是「卡片内部空洞」的成因：标签贴左、徽标贴右、中间一大片空）。
  const topRow = STRIP.match(/\.ms__row--top\s*\{[^}]*\}/)
  assert.ok(topRow, '必须有标签行样式')
  assert.doesNotMatch(topRow[0], /justify-content:\s*space-between/, '标签行不得两端对齐（会拉出空白）')
  // justify-content 声明在共用的 .ms__row 上（标签行与数值行共享左对齐）。
  const rowRule = STRIP.match(/\.ms__row\s*\{[^}]*\}/)
  assert.ok(rowRule, '必须有行容器样式')
  assert.match(rowRule[0], /justify-content:\s*flex-start/, '两行都必须紧密左对齐')
  // 主数值 18~20px 加粗等宽。
  assert.match(STRIP, /\.ms__value\s*\{[\s\S]{0,200}font-weight:\s*600/, '主数值必须加粗')
  assert.match(STRIP, /\.ms__value\s*\{[\s\S]{0,240}tabular-nums/, '主数值必须等宽数字')
  // 四张卡片文案齐备。
  for (const label of ['总支出', '进项税额', '发票张数', '异常核查']) {
    assert.ok(STRIP.includes(label), `缺少卡片文案：${label}`)
  }
})

// ---------------------------------------------------------------------------
// ③ 柱图数值默认关闭
// ---------------------------------------------------------------------------

test('R117B6-3 柱图「数值」开关默认关闭', () => {
  assert.match(RENDERER, /const showValueLabel = ref\(false\)/, '数值标签必须默认关闭')
  assert.doesNotMatch(RENDERER, /const showValueLabel = ref\(true\)/, '不得再默认开启')
  // 开关本身必须还在（可随时打开）。
  assert.match(RENDERER, /data-analytics-value-toggle/, '数值开关必须保留')
})

// ---------------------------------------------------------------------------
// ④ 环形图
// ---------------------------------------------------------------------------

test('R117B6-4 环形图（第 117-B7 轮：并入宽表卡后放大，浮窗关闭）', () => {
  // 第 117-B10 轮：常显模式 36/54、常规 36/58；圆心左移 48% 给右侧标签让位
  // 第 117-B11 轮：所有饼图默认全引出 → 半径统一 36/54（不再分档）
  assert.match(DONUT, /radius:\s*\['36%',\s*'54%'\]/, '半径必须统一 36%/54%')
  assert.match(DONUT, /center:\s*\['48%',\s*'50%'\]/, '圆心必须左移 48% 给标签让位')
  // 第 117-B7 轮：tooltip 整体关闭（引线标签已给出同一信息，浮窗只会遮挡圆环）
  assert.match(DONUT, /tooltip:\s*\{\s*show:\s*false\s*\}/, '浮窗必须关闭')
  // 第 117-B11 轮：显隐改由 series 层 show 函数统一控制（默认全显 / 焦点独显），
  // emphasis 只保留放大，不再重复开关标签。
  assert.match(DONUT, /show:\s*\(params: any\)\s*=>\s*\{[\s\S]{0,300}activeIndex\.value < 0/,
    '标签显隐必须由 activeIndex 驱动')
  // 第 117-B11 轮：labelLine 与 label 同步，show 也是函数
  assert.match(DONUT, /labelLine:\s*\{[\s\S]{0,220}show:\s*\(params/, '引线显隐必须与标签同步')
})

// ---------------------------------------------------------------------------
// ⑤ 表格
// ---------------------------------------------------------------------------

test('R117B6-5 表格行底色统一 + 吸左首列实体底色与 z-index（第 117-B7 轮）', () => {
  // 第 117-B7 轮：`--lt-row-bg` 变量方案在 TDesign 1.19 下取不到值（body 行不带
  // `.t-table__row` 类）→ 首列变透明，横向滚动时被其它列文字穿透。改为直接写实体色。
  assert.match(TABLE, /:deep\(\.t-table td\),\s*\n:deep\(\.t-table thead th\)\s*\{[\s\S]{0,200}background:\s*var\(--td-bg-color-container\)/,
    '默认态：所有单元格必须同一个实体底色')
  assert.match(TABLE, /:deep\(\.t-table tbody tr:hover td\),\s*\n:deep\(\.t-table tbody tr\.lt-hover-row td\)\s*\{[\s\S]{0,160}background:\s*var\(--td-brand-color-light\)/,
    '悬停与联动高亮必须同步整行（含吸左首列）')
  assert.match(TABLE, /:deep\(\.t-table tbody tr\.lt-total-row td\),[\s\S]{0,200}background:\s*var\(--td-bg-color-secondarycontainer\)/,
    '合计行必须有自己的底色')
  // 吸左首列：实体底 + z-index 3 + 右侧 1px 细线（防文字穿透）
  assert.match(TABLE, /:deep\(\.t-table td\.t-table__cell--fixed-left\)\s*\{[\s\S]{0,160}z-index:\s*3/, '吸左首列必须 z-index 3')
  assert.match(TABLE, /:deep\(\.t-table td\.t-table__cell--fixed-left\)\s*\{[\s\S]{0,260}border-right:\s*1px solid var\(--td-component-stroke\)/,
    '吸左首列必须有右侧细分隔线')
  // 表头吸顶必须高于首列（否则 body 首列会盖住表头）
  // 第 117-B10 轮：表体不再内部滚动 → 取消 sticky 表头（否则会吸附到外层画布顶）
  assert.doesNotMatch(stripComments(TABLE), /\.t-table thead\)\s*\{\s*position:\s*sticky/,
    '表头不得再 sticky（表体已完整展开）')
})

test('R117B6-6 表格每个分类拆出独立金额列 + 独立占比列', () => {
  assert.match(TABLE, /function shareSlotName/, '必须有占比列插槽名函数')
  assert.match(TABLE, /colKey:\s*shareSlotName\(c\.key\)/, '必须为每个拆分列生成占比列')
  assert.match(TABLE, /title:\s*'占比'/, '占比列标题必须是「占比」')
  assert.match(TABLE, /data-linked-compare-table/, '表格锚点必须在')
  // 不得再在同一个格子里上下叠金额与占比。
  assert.doesNotMatch(stripComments(TABLE), /lt-cell-amount/, '金额与占比不得再叠在同一格')
  assert.doesNotMatch(stripComments(TABLE), /lt-cell-share/, '金额与占比不得再叠在同一格')
})

test('R117B6-7 表格列内边距统一 12px', () => {
  // 第 117-B7 轮：底色与内边距合并在同一条规则里（td + thead th）
  const rule = TABLE.match(/:deep\(\.t-table td\),\s*\n:deep\(\.t-table thead th\)\s*\{[\s\S]*?\}/)
  assert.ok(rule, '必须有单元格内边距规则')
  assert.match(rule[0], /padding-left:\s*12px/, '列左内边距必须 12px')
  assert.match(rule[0], /padding-right:\s*12px/, '列右内边距必须 12px')
})

// ---------------------------------------------------------------------------
// ⑥ 返回入口
// ---------------------------------------------------------------------------

test('R117B6-8 分析页可一键回全局（第 117-B7 轮：视角下拉内置「全局总览」）', () => {
  // 第 117-B6 轮是胶囊组里的「← 返回全局」按钮；B7 改为分组下拉后，
  // 回全局的入口是下拉里的第一个选项（module:all），语义不变、路径更短。
  assert.match(SCOPE, /\{ label: '全局总览', value: 'module:all' \}/, '视角下拉必须内置「全局总览」')
  // 下拉禁清空：没有「不选视角」状态（清空等于整页无数据）
  assert.match(SCOPE, /:clearable="false"/, '视角下拉必须禁清空')
})

test('R117B6-9 业务列表有「← 返回数据分析」', () => {
  assert.match(MGMT, /data-invoice-back-analytics/, '必须有返回数据分析按钮')
  assert.match(MGMT, /返回数据分析/, '文案必须是「返回数据分析」')
  assert.match(MGMT, /const cameFromAnalytics = ref\(false\)/, '必须有来源标记')
  // 穿透时必须置真。
  assert.match(MGMT, /cameFromAnalytics\.value = true/, '穿透时必须标记来源')
  // 返回时切回分析卡并清标记。
  assert.match(MGMT, /function backToAnalytics/, '必须有返回函数')
  assert.match(MGMT, /switchCard\(ANALYTICS_CARD_KEY\)/, '返回必须切到分析卡')
})

// ---------------------------------------------------------------------------
// ⑦ 上滚恢复
// ---------------------------------------------------------------------------

test('R117B6-10 上滚 100% 恢复（wheel 兜底 + 余量判据）', () => {
  // wheel 兜底：不依赖 scrollTop 变化。
  assert.match(SHELL, /@wheel\.passive="onCanvasWheel"/, '画布必须监听 wheel')
  assert.match(SHELL, /function onCanvasWheel/, '必须有 wheel 处理函数')
  assert.match(SHELL, /e\.deltaY < -4/, '向上滚轮必须触发恢复')
  assert.match(SHELL, /el\.scrollTop <= 8/, '到顶必须触发恢复')
  // 余量判据：不足则不收起（防死锁）。
  assert.match(SHELL, /function canTuckHead/, '必须有余量判据')
  assert.match(SHELL, /room > headH \+ 80/, '余量判据必须是 headHeight + 80')
  assert.match(SHELL, /if \(next && !canTuckHead\(\)\)/, '余量不足时不得收起')
  // 展开函数必须幂等且受冷却锁保护。
  assert.match(SHELL, /function expandHead/, '必须有统一的展开函数')
  assert.match(SHELL, /if \(Date\.now\(\) < headLockUntil\) return/, '展开必须受冷却锁保护')
})

// ---------------------------------------------------------------------------
// ⑧ 零硬编码色值
// ---------------------------------------------------------------------------

test('R117B6-11 分析模块零硬编码色值', () => {
  for (const src of collectSources(DIR)) {
    const code = stripComments(src).replace(
      /const PRINT_INK = \{[\s\S]*?\} as const/,
      'const PRINT_INK = {} as const',
    )
    const hits = code.match(HEX) || []
    assert.deepEqual(hits, [], `不得出现硬编码色值：${hits.slice(0, 3).join(', ')}`)
  }
})

// ---------------------------------------------------------------------------
// 附加：API 类型
// ---------------------------------------------------------------------------

test('R117B6-12 API 契约未被破坏', () => {
  assert.match(API, /display_mode\?: 'text' \| 'table' \| 'chart'/, 'display_mode 三态必须保留')
  assert.match(API, /export interface AnalyticsAskTable/, '明细表类型必须保留')
  assert.match(API, /breakdown_columns\?: AnalyticsTableColumn\[\]/, '拆分列声明必须保留')
})
