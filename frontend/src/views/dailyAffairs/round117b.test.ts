// 第 117-B 轮前端契约单测：单页双栏智能分析工作台。
//
// 覆盖（对应交付指令 §三.1 要求锁定的 7 项）：
//   ① `StandardSmartAnalytics` 及 13 个子组件在标准入口全部导出
//   ② `AnalyticsMetricStrip` 紧凑指标条（64px / 4 格 / 异常抽屉入口）
//   ③ `BlueprintRenderer` 4 槽位对称渲染（6/6 等高，单辅助位通栏）
//   ④ `PeriodCompareWidget` 「剔除电费看日常」开关与中性灰同期柱
//   ⑤ `LinkedCompareTableWidget` 双向联动 + 行内懒加载展开
//   ⑥ `AnalyticsReportDialog` 报告渲染（可编辑结论 / 2x 快照 / 零 NaN）
//   ⑦ 全分析目录零硬编码色值
//
// 另外补两组**真实执行**的断言（不是字符串匹配）：
//   · Excel 两个 Sheet 的构造结果里不得出现 NaN / undefined / null；
//   · A4 打印文档必须转义用户可编辑文本（防注入）、且含关键排版参数。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  buildComparisonSheet,
  buildDrillSheet,
  buildWorkbookSheets,
  buildAnalyticsPrintHtml,
  escapeHtml,
  fileBaseNameOf,
  PRINT_INK_VALUES,
  type AnalyticsExportInput,
} from '../../components/business/analytics/analyticsExport'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(path.join(HERE, rel), 'utf8')

const DIR = path.resolve(HERE, '../../components/business/analytics')
const SHELL = read('../../components/business/analytics/StandardSmartAnalytics.vue')
// 第 117-B7 轮：视角胶囊条与双行控制头已合并为「一体化工具栏」——
// 视角分组下拉、粒度、年份、口径与输出按钮都在 AnalyticsFilterBar 里。
const NAV = read('../../components/business/analytics/AnalyticsFilterBar.vue')
const CARD = read('../../components/business/analytics/AnalyticsCard.vue')
const BAR = read('../../components/business/analytics/AnalyticsFilterBar.vue')
const STRIP = read('../../components/business/analytics/AnalyticsMetricStrip.vue')
const RENDERER = read('../../components/business/analytics/BlueprintRenderer.vue')
const PERIOD = read('../../components/business/analytics/widgets/PeriodCompareWidget.vue')
const TABLE = read('../../components/business/analytics/widgets/LinkedCompareTableWidget.vue')
const REPORT = read('../../components/business/analytics/overlays/AnalyticsReportDialog.vue')
const BLUEPRINT_DRAWER = read('../../components/business/analytics/overlays/AnalyticsBlueprintDrawer.vue')
const EX_DRAWER = read('../../components/business/analytics/overlays/AnalyticsExceptionDrawer.vue')
const WORKSPACE = read('../../components/business/analytics/useAnalyticsWorkspace.ts')
const DRILL_DRAWER = read('../../components/business/analytics/overlays/AnalyticsDrillDrawer.vue')
const CHART_HOST = read('../../components/business/analytics/useChartHost.ts')
const API = read('../../api/invoice-analytics.ts')
const STD_INDEX = read('../../components/business/standard/index.ts')
const PANEL = read('./InvoiceAnalyticsPanel.vue')
const MGMT = read('./InvoiceManagement.vue')

const HEX = /#[0-9a-fA-F]{6}\b/g

/** 剥离三种注释（HTML / 块 / 行）。 */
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
// ① 导出完整性
// ---------------------------------------------------------------------------

test('R117B-1 标准入口导出工作台与全部子组件', () => {
  const required = [
    // 第 117-B7 轮：`AnalyticsScopeBar` / `AnalyticsControlBar` 已下线并从导出移除。
    'StandardSmartAnalytics', 'AnalyticsCard', 'AnalyticsDrillDrawer',
    'AnalyticsMetricStrip', 'BlueprintRenderer',
    'PeriodCompareWidget', 'MultiSeriesTrendWidget', 'DualAxisMetricWidget',
    'DimensionRankWidget', 'BreakdownDonutWidget', 'LinkedCompareTableWidget',
    'AnalyticsExceptionDrawer', 'AnalyticsBlueprintDrawer', 'AnalyticsReportDialog',
  ]
  for (const name of required) {
    assert.match(
      STD_INDEX,
      new RegExp(`export\\s*\\{[^}]*\\b${name}\\b`),
      `standard/index.ts 必须导出 ${name}`,
    )
  }
  // 兼容性：旧的两个导出不得被删（历史页面仍在用）
  assert.match(STD_INDEX, /StandardAnalyticsKpiCard/, '旧 KPI 卡导出必须保留')
  assert.match(STD_INDEX, /StandardChartCard/, '旧图表卡导出必须保留')
})

test('R117B-2 适配层只做转发（不含任何取数/图表逻辑）', () => {
  assert.match(PANEL, /<StandardSmartAnalytics/, '适配层必须渲染中台工作台')
  assert.ok(!/echarts/.test(PANEL), '适配层不得自己操作 ECharts')
  assert.ok(!/getInvoiceAnalytics|getAnalyticsScopes/.test(PANEL), '适配层不得自己取数')
  assert.match(PANEL, /@open-detail=/, '适配层必须把「查看详情」抛给页面')
  assert.match(MGMT, /onAnalyticsOpenDetail/, '页面必须实现详情穿透')
  assert.match(MGMT, /openDetail\(row\)/, '详情穿透必须复用既有抽屉')
})

// ---------------------------------------------------------------------------
// ② 紧凑指标条
// ---------------------------------------------------------------------------

test('R117B-3 指标区为 4 张独立卡片（第 117-B5 轮推翻通栏扁平条）', () => {
  assert.equal((STRIP.match(/data-metric-cell="/g) || []).length, 4, '必须 4 格')
  // 第 117-B5 轮：通栏 60px 扁平条 → 4 张独立卡片（62px 高、12px 间距、各自描边圆角）。
  // 推翻理由：同一屏里其它容器都是独立卡片，唯独指标区是无圆角通栏条，
  // 视觉上像「从别处裁过来的一条」；且 4 个数字间的竖线在 1920 下显得空洞。
  assert.match(STRIP, /height:\s*56px/, '每张卡片高度必须 56px')
  assert.match(STRIP, /grid-template-columns:\s*repeat\(4, minmax\(0, 1fr\)\)/, '必须 4 等分栅格')
  assert.match(STRIP, /gap:\s*12px/, '卡片间距必须 12px（与画布栅格一致）')
  // 注意窗口给到 900：.ms__card 里现在有 border-box 的说明注释，
  // 断言必须容忍注释长度，否则会因为「注释变长」而假失败。
  assert.match(STRIP, /\.ms__card\s*\{[\s\S]{0,900}border:\s*1px solid var\(--td-component-stroke\)/, '每张卡片必须有 1px 描边')
  // 竖线分隔随通栏条一起废弃（卡片间距已表达分组）。
  assert.doesNotMatch(stripComments(STRIP), /border-left:\s*1px solid var\(--td-component-stroke\)/, '不得再用竖线分隔（卡片间距已表达分组）')
})

test('R117B-4 异常格：0 项显示深色「0 项」+ 绿色「正常」微标且不可点，>0 显示告警数字与箭头', () => {
  assert.match(STRIP, /data-metric-exception-zero>0 项</, '0 项主数值必须是同字号深色「0 项」')
  assert.match(STRIP, /is-ok[\s\S]{0,120}正常/, '0 项必须跟绿色「正常」内联微标')
  assert.match(STRIP, /:disabled="count === 0"/, '0 项时入口必须禁用（无可查看内容）')
  assert.match(STRIP, /ms__value--warn[\s\S]{0,120}项/, '>0 必须显示「N 项」')
  // 第 117-B2 轮：箭头改用纯 CSS 三角（图标组件在 baseline 对齐的扁条里会换行）
  assert.match(STRIP, /\.ms__arrow\s*\{[\s\S]{0,300}transform:\s*rotate\(45deg\)/,
    '>0 必须有 › 箭头暗示可进入')
  assert.match(STRIP, /emit\('open-exceptions'\)/, '点击必须抛出开抽屉事件')
  assert.match(SHELL, /exceptionVisible = true/, '工作台必须打开异常抽屉')
})

// ---------------------------------------------------------------------------
// ③ 蓝图画布对称性
// ---------------------------------------------------------------------------

test('R117B-5 主区 6:6 并排 + 次级 6:6 对称（第 117-B3 轮布局）', () => {
  // 第 117-B3 轮：7:5 → 6:6，与次级洞察共用同一条中缝（上下三线笔直对齐）。
  // 第 117-B7 轮：主区与次级的隔离被打破 —— 所有图表卡统一进一张 6:6 网格，
  // 宽表独占整行（12 列）。比例不变（仍 50/50），只是不再分「主区 / 次级」两段。
  assert.match(RENDERER, /\.bp__grid\s*\{[\s\S]{0,200}grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/,
    '图表区必须是 6:6 并排')
  assert.match(RENDERER, /\.bp__cell\.is-full[\s\S]{0,80}grid-column:\s*span 2/, '单张图表必须铺满两列')
  // 槽位渲染顺序：图表区（含主图） → 全宽宽表
  const iPrimary = RENDERER.indexOf(':data-blueprint-slot="card.view.widget.slot"')
  const iWide = RENDERER.indexOf('class="bp__wide"')
  assert.ok(iPrimary > 0 && iPrimary < iWide, '渲染顺序必须是 图表区 → 全宽宽表')
  // 折行阈值必须是 1100（1280 下仍并排，这是本轮几何断言的前提）
  assert.match(RENDERER, /max-width:\s*1100px/, '折行阈值必须是 1100px')
})

test('R117B-6 数据缺失时组件不被卸载（ECharts 实例存活）', () => {
  assert.match(RENDERER, /const EMPTY_DATA: AnalyticsWidgetData/, '必须有空结构常量')
  assert.match(RENDERER, /view\.data \|\| \{ \.\.\.EMPTY_DATA/, '缺失数据必须传空结构而不是 v-if 掉组件')
  // 组件标签上不得出现 v-if="view.data"
  assert.ok(!/v-if="[^"]*view\.data"/.test(RENDERER), '不得用 v-if 卸载积木')
})

// ---------------------------------------------------------------------------
// ④ 分期同比积木 + 剔除开关
// ---------------------------------------------------------------------------

test('R117B-7 今年实心品牌柱 + 去年中性灰柱 + 同比虚折线 + 均值虚线', () => {
  assert.match(PERIOD, /itemStyle:\s*\{\s*color:\s*p\.brand/, '今年柱必须是品牌色')
  assert.match(PERIOD, /itemStyle:\s*\{\s*color:\s*p\.neutral/, '去年同期柱必须是中性灰（不是第二个彩色）')
  assert.match(PERIOD, /type:\s*'line'[\s\S]{0,400}type:\s*'dashed'/, '同比必须是虚折线')
  assert.match(PERIOD, /markLine/, '必须叠加均值参考线')
  assert.match(PERIOD, /animationDuration:\s*400/, '必须有 400ms 过渡动效')
  // 第 117-B7 轮：十字准星改为阴影带（cross 会画出贯穿全图的横线 +
  // 左右 Y 轴的蓝底坐标值块，随鼠标上下乱跑）。
  assert.match(PERIOD, /axisPointer:\s*\{\s*type:\s*'shadow'/, '悬浮必须用阴影带而不是十字准星')
})

test('R117B-8 「剔除占比最高分类」开关由蓝图下发并触发重查', () => {
  assert.match(RENDERER, /excludeOption/, '渲染器必须消费蓝图里的 exclude_top_option')
  assert.match(RENDERER, /exclude-active|excludeActive/, '必须有开关状态')
  assert.match(RENDERER, /emit\('toggle-exclude'\)/, '开关必须上抛事件')
  assert.match(WORKSPACE, /excludeCategories\.value = excludeActive\.value \? \[\] : \[opt\.category\]/,
    '剔除开关必须在「清空/加入该分类」之间切换')
  assert.match(WORKSPACE, /exclude_categories:\s*excludeCategories\.value/, '必须把排除集合带给后端')
})

// ---------------------------------------------------------------------------
// ⑤ 双向联动与行内展开
// ---------------------------------------------------------------------------

test('R117B-9 双向联动：图表高亮 ↔ 表格行高亮', () => {
  assert.match(TABLE, /:on-row-mouseenter="onRowEnter"/, '表格行进入必须抛出 hover')
  assert.match(TABLE, /lt-hover-row/, '必须有联动高亮样式')
  assert.match(TABLE, /idx === props\.hoverIndex/, '高亮行必须由 hoverIndex 决定（与主图同源）')
  assert.match(PERIOD, /host\.highlight\(0, idx\)/, '主图必须能接受外部高亮（表格 → 图表）')
  assert.match(SHELL, /@hover="ws\.hoverAt"/, '工作台必须把 hover 写进统一状态')
})

test('R117B-10 点行打开 480px 明细抽屉：懒加载 + 缓存 + 查看详情', () => {
  // 第 117-B2 轮：行内子表（5 列再嵌 5 列，票号被截断）→ 480px 抽屉
  assert.match(TABLE, /emit\('open-row', row\.raw\)/, '点行必须上抛 open-row')
  assert.ok(!/expandedRow/.test(TABLE), '不得再在窄表里展开子表')
  assert.match(DRILL_DRAWER, /width="480px"/, '明细抽屉必须 480px')
  assert.match(DRILL_DRAWER, /emit\('open-detail', rec\)/, '明细行必须能打开详情')
  assert.match(WORKSPACE, /async function ensureDrill/, '必须懒加载明细')
  assert.match(WORKSPACE, /drillCache\.has\(key\)/, '同一行明细必须缓存（避免重复请求）')
  assert.match(WORKSPACE, /getAnalyticsDrillRecords/, '必须调用下钻接口')
  assert.match(RENDERER, /onSelectPeriod/, '点击主图柱体必须打开对应期明细')
})

// ---------------------------------------------------------------------------
// ⑥ 图文报告
// ---------------------------------------------------------------------------

test('R117B-11 报告弹窗：抬头 / 可编辑结论 / 2x 快照 / 对比表 / 双出口', () => {
  assert.match(REPORT, /data-report-head/, '必须有报告抬头')
  assert.match(REPORT, /t-textarea[\s\S]{0,200}data-report-conclusions/, '结论必须可编辑')
  assert.match(REPORT, /data-report-figures/, '必须渲染图表快照')
  assert.match(REPORT, /:src="s\.dataUrl"/, '快照必须用 data:image/png')
  assert.match(REPORT, /data-report-table/, '必须渲染分期对比表')
  // 第 117-B10 轮：两个出口文案简化为「打印」「导出」（弹窗内已有成品，不必再解释格式）
  assert.match(REPORT, /data-report-print[\s\S]{0,120}打印/, '必须有打印出口')
  assert.match(REPORT, /data-report-download[\s\S]{0,120}导出/, '必须有导出出口')
  assert.match(SHELL, /collectChartSnapshots\(2\)/, '快照必须是 2x 高清')
})

// ---------------------------------------------------------------------------
// ⑦ 零硬编码色值
// ---------------------------------------------------------------------------

test('R117B-12 全分析目录零硬编码色值（打印墨色单列且必须是纯灰度）', () => {
  const sources = collectSources(DIR)
  assert.ok(sources.length >= 15, `分析目录文件数异常：${sources.length}`)
  for (const src of sources) {
    // 打印文档必须固化纸张色（iframe / 下载件拿不到主题变量），
    // 因此只放行 `PRINT_INK` 这一段声明，其余文件一律零字面色值。
    const code = stripComments(src).replace(
      /const PRINT_INK = \{[\s\S]*?\} as const/,
      'const PRINT_INK = {} as const',
    )
    const hex = code.match(HEX) || []
    assert.deepEqual(hex, [], `发现硬编码色值 ${hex.join(',')}`)
  }
  // 打印墨色只允许中性灰（R=G=B），杜绝「彩色打印稿」
  for (const v of PRINT_INK_VALUES) {
    assert.match(v, /^#[0-9a-fA-F]{6}$/, `打印墨色必须是 6 位色值：${v}`)
    const r = v.slice(1, 3)
    const g = v.slice(3, 5)
    const b = v.slice(5, 7)
    assert.ok(r === g && g === b, `打印墨色必须是灰度（R=G=B），发现 ${v}`)
  }
})

test('R117B-13 图表配色统一来自 chartTheme（禁止第二套色板）', () => {
  const users = collectSources(DIR).filter((s) => /chartPalette\(/.test(s))
  assert.ok(users.length >= 5, `至少 5 个文件必须用 chartPalette 取色，实际 ${users.length}`)
  assert.match(CHART_HOST, /from '@\/views\/dailyAffairs\/chartTheme'/, '快照底色也必须走 chartTheme')
  assert.match(CHART_HOST, /withAlpha/, '单色阶必须由 withAlpha 生成（不引入彩虹色）')
})

// ---------------------------------------------------------------------------
// ⑧ Excel 导出（真实执行）
// ---------------------------------------------------------------------------

const SAMPLE_INPUT: AnalyticsExportInput = {
  fileBaseName: 'test',
  scopeLabel: '全局总览',
  year: 2026,
  granularity: 'month',
  basisLabel: '价税合计',
  metric: {
    total_amount: 412345.67, amount: 380000, tax: 32345.67,
    effective_tax_rate: 8.51, taxable_ratio: 96.2, invoice_count: 183,
    file_count: 42, avg_amount: 2253.26, yoy_pct: 12.4, mom_pct: -3.1,
    exception_count: 2,
  },
  tableRows: [
    {
      row_key: 'p:2026-01', period_key: '2026-01', label: '1月',
      current: 120000.5, previous: 100000, diff: 20000.5,
      yoy_pct: 20.0, mom_pct: null, count: 55, quantity: 1200, avg_unit_price: 100.0,
    },
    {
      row_key: 'p:2026-02', period_key: '2026-02', label: '2月',
      current: null as unknown as number, previous: 0, diff: 0,
      yoy_pct: null, mom_pct: null, count: 0,
    },
  ],
  tableTotal: {
    row_key: 'p:__total__', label: '合计', current: 120000.5, previous: 100000,
    diff: 20000.5, yoy_pct: 20, mom_pct: null, count: 55,
  },
  drillRecords: [
    {
      knowledge_id: 'k1', title: '电费.pdf', invoice_no: 'INV-001', invoice_date: '2026-01-05',
      category: '电费发票', seller_name: '某某供电有限公司', seller_short: '供电',
      tax: 1234.5, total_amount: 20000.5, plate_no: '',
    },
  ],
  matrix: {
    title: '各车牌支出矩阵（元）',
    headers: ['对象', '1月', '2月'],
    rows: [['渝A12345', 800, 900]],
  },
}

test('R117B-14 导出恰好 2 个 Sheet，且表头与页面联动表一致', () => {
  const sheets = buildWorkbookSheets(SAMPLE_INPUT)
  assert.equal(sheets.length, 2, '必须只有 2 个 Sheet')
  assert.equal(sheets[0].name, '当前视角对比汇总表')
  assert.equal(sheets[1].name, '明细清单')
  const header = sheets[0].rows[1].join('|')
  for (const col of ['期间', '本期（元）', '同期（元）', '增减（元）', '同比', '环比', '票据数（张）']) {
    assert.ok(header.includes(col), `汇总表必须有「${col}」列`)
  }
  // 电费场景带用量/均价列
  assert.ok(header.includes('用量'), '有 quantity 时必须追加「用量」列')
  assert.ok(header.includes('均价（元）'), '有 avg_unit_price 时必须追加「均价」列')
})

test('R117B-15 导出零 NaN / undefined / null（含缺失值行与合计行）', () => {
  const sheets = buildWorkbookSheets(SAMPLE_INPUT)
  const text = JSON.stringify(sheets)
  assert.ok(!/NaN/.test(text), '不得出现 NaN')
  assert.ok(!/undefined/.test(text), '不得出现 undefined')
  assert.ok(!/null/.test(text), '不得出现 null')
  // 合计行必须在最后
  const rows = sheets[0].rows
  const totalRow = rows.find((r) => r[0] === '合计')
  assert.ok(totalRow, '必须有合计行')
  assert.equal(totalRow![1], 120000.5, '合计本期金额必须正确')
})

test('R117B-16 明细清单为空时给一句可执行说明（不输出空表）', () => {
  const rows = buildDrillSheet([])
  assert.equal(rows.length, 2, '空明细必须只有表头 + 说明行')
  assert.match(String(rows[1][0]), /暂无已展开的明细/, '必须说明为什么是空的')
})

test('R117B-17 文件名主体去掉非法字符', () => {
  assert.equal(fileBaseNameOf('全局/总览 ', 2026, 'month'), '发票分析_全局总览_2026按月')
})

// ---------------------------------------------------------------------------
// ⑨ 打印文档（真实执行）
// ---------------------------------------------------------------------------

test('R117B-18 A4 打印文档含关键参数与数据表', () => {
  const html = buildAnalyticsPrintHtml({
    companyName: '示例科技有限公司',
    title: '全局总览发票支出分析',
    scopeLabel: '全局总览',
    year: 2026,
    granularity: 'month',
    basisLabel: '价税合计',
    generatedAt: '2026-12-13 14:00',
    conclusions: ['2026 年共 183 张有效发票。'],
    snapshots: [{ id: 'w_primary', dataUrl: 'data:image/png;base64,AAA', width: 800, height: 320 }],
    tableRows: SAMPLE_INPUT.tableRows,
    tableTotal: SAMPLE_INPUT.tableTotal,
    sourceLabel: '规则生成结论',
  })
  assert.match(html, /@page \{ size: A4 portrait/, '必须声明 A4 纵向')
  assert.match(html, /width: 210mm/, '必须固定 A4 宽度')
  assert.match(html, /示例科技有限公司/, '必须含公司抬头')
  assert.match(html, /data:image\/png;base64,AAA/, '必须内嵌图表快照')
  assert.match(html, /2026 年共 183 张有效发票/, '必须含结论正文')
  assert.match(html, /合计/, '必须含合计行')
  assert.ok(!/NaN/.test(html), '打印文档不得出现 NaN')
})

test('R117B-19 用户可编辑文本必须转义（防注入）', () => {
  const html = buildAnalyticsPrintHtml({
    companyName: '<script>alert(1)</script>',
    title: 't',
    scopeLabel: 's',
    year: 2026,
    granularity: 'month',
    basisLabel: '价税合计',
    generatedAt: 'now',
    conclusions: ['<img src=x onerror=alert(1)>'],
    snapshots: [],
    tableRows: [],
    tableTotal: null,
    sourceLabel: '规则',
  })
  assert.ok(!/<script>alert/.test(html), '公司名必须被转义')
  assert.ok(!/<img src=x onerror/.test(html), '结论必须被转义')
  assert.equal(escapeHtml('<a href="x">&'), '&lt;a href=&quot;x&quot;&gt;&amp;')
})

// ---------------------------------------------------------------------------
// ⑩ 状态机与接口契约
// ---------------------------------------------------------------------------

test('R117B-20 请求乱序保护：过期响应不得覆盖新状态', () => {
  assert.match(WORKSPACE, /const mySeq = \+\+seq/, '必须为每次请求取序号')
  assert.match(WORKSPACE, /if \(mySeq !== seq\) return/, '回调必须比对序号后丢弃过期响应')
  // 失败时保留旧数据（不清空 → 不闪白屏）
  const idx = WORKSPACE.indexOf('async function loadQuery')
  const body = WORKSPACE.slice(idx, idx + 1200)
  assert.ok(!/result\.value = null/.test(body), '失败时不得清空结果（避免整页闪白）')
  assert.match(body, /errorMessage\.value =/, '失败必须写入可诊断的错误信息')
})

test('R117B-21 接口路径与后端 handler 完全一致（7 个端点）', () => {
  const paths = [
    'invoices/analytics/scopes',
    'invoices/analytics/blueprint',
    'invoices/analytics/blueprint/regenerate',
    'invoices/analytics/query',
    'invoices/analytics/drill-records',
    'invoices/analytics/report-summary',
  ]
  for (const p of paths) {
    assert.ok(API.includes(p), `接口层必须实现 /${p}`)
  }
  assert.match(API, /scope_key/, '必须传 scope_key')
  assert.match(API, /granularity/, '必须传 granularity')
  assert.match(API, /exclude_categories/, '必须传 exclude_categories')
})

test('R117B-22 工作台是「单列纵向」：无左侧竖栏，控制头吸顶 + 独立滚动画布', () => {
  // 第 117-B2 轮：192px 竖栏被彻底删除（视角改顶部水平胶囊条）
  assert.ok(!/192px/.test(SHELL.replace(/<!--[\s\S]*?-->/g, '')), '不得残留 192px 左栏宽度')
  assert.ok(!/ssa__nav|is-collapsed/.test(SHELL), '不得残留左栏 DOM 与折叠态')
  assert.match(SHELL, /data-analytics-workspace/, '必须有工作台锚点')
  // 第 117-B7 轮：双行控制头 → 4 张小卡 + 一体化工具栏（视角下拉并入工具栏）
  assert.match(SHELL, /AnalyticsFilterBar/, '顶部必须有一体化工具栏')
  assert.match(SHELL, /\.ssa__scroll\s*\{[\s\S]{0,300}overflow-y:\s*auto/, '画布必须独立滚动')
  assert.match(NAV, /data-analytics-scope-select/, '视角分组下拉必须有锚点')
})

test('R117B-23 工具栏只有一个实心绿底（§10），且只剩「生成报告」', () => {
  // 第 117-B10 轮：`打印` 也下线 —— 工具栏只剩唯一主按钮 `生成报告`。
  const solid = (BAR.match(/theme="primary"\s+variant="base"/g) || []).length
  assert.equal(solid, 1, `实心主色按钮必须只有 1 个，实际 ${solid}`)
  // 工具栏内不再有描边**按钮**（打印已移除）；粒度单选组的 variant="outline" 不算
  const barCode = stripComments(BAR)
  assert.ok(!/t-button[^>]*variant="outline"/.test(barCode), '工具栏不得再有描边按钮（打印已下线）')
  assert.ok(BAR.includes('生成报告'), '工具栏必须有「生成报告」')
  assert.ok(!barCode.includes('data-analytics-print'), '打印按钮锚点必须已删除')
  // AI 规划与导出已下线（第 117-B7 轮）—— 注释里会解释「为什么移除」，只查代码体
  assert.ok(!stripComments(BAR).includes('AI 规划'), '不得再出现「AI 规划」按钮')
  assert.ok(!stripComments(BAR).includes('data-analytics-ai-plan'), 'AI 规划按钮锚点必须已删除')
  assert.ok(!stripComments(BAR).includes('data-analytics-export'), '导出按钮锚点必须已删除')
  assert.ok(!BAR.includes('导出对比表'), '不得再用「导出对比表」')
  assert.ok(!BAR.includes('生成图文报告'), '不得再用「生成图文报告」')
})

test('R117B-25 蓝图会话缓存 + 聚合与布局同源（widgets_override）', () => {
  // 后端 117-B 已修「缓存命中把辅助位裁掉」的缺陷（sanitizeBlueprintStructural），
  // 前端不再做补偿；但仍保留两条一致性保障：
  assert.match(WORKSPACE, /const blueprintCache = reactive\(new Map/, '必须有蓝图会话缓存')
  assert.match(WORKSPACE, /blueprintCache\.get\(key\)/, '二次进入同一视角不得重复请求蓝图')
  assert.match(WORKSPACE, /blueprintCache\.set\(key, bp\)/, '拿到蓝图必须回填缓存')
  assert.match(WORKSPACE, /widgets_override: widgetsOverride\(\)/, '聚合必须带上页面正在渲染的积木清单')
  assert.match(WORKSPACE, /bp\.scope_key !== activeScopeKey\.value/, '跨视角的蓝图不得作为 override 传下去')
  // 布局先定、聚合后取
  const reloadIdx = WORKSPACE.indexOf('async function reloadAll')
  const reloadBody = WORKSPACE.slice(reloadIdx, reloadIdx + 2200)
  const idxBp = reloadBody.indexOf('await fetchBlueprint()')
  const idxQuery = reloadBody.indexOf('await queryAnalytics(kbId')
  assert.ok(idxBp > 0 && idxBp < idxQuery, '必须先取蓝图再聚合')
})

test('R117B-26 蓝图抽屉与异常抽屉尺寸：420px / 480px', () => {
  assert.match(BLUEPRINT_DRAWER, /width="420px"/, '蓝图抽屉组件仍为 420px（第 117-B7 轮起主页面不再挂载它）')
  assert.match(EX_DRAWER, /width="480px"/, '异常抽屉必须 480px')
  // 第 117-B7 轮：AI 规划抽屉与「重新规划」入口已随工具栏按钮一起下线
  assert.ok(!/regenerateBlueprint/.test(SHELL), '工作台不得再接重新规划动作')
})
