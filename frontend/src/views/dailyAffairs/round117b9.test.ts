// 第 117-B9 轮前端契约单测：顶部/工具栏/KPI 精修 + Tooltip/标签/环形图 + 条件冻结/单分类左饼右表。
//
// 覆盖 8 项指令：
//   ① 工具栏上提到大卡下方、顺序 粒度→年份→视角→同比、灰底容器左对齐
//   ② 历史记录卡正常态恢复默认品牌绿（不再挂 is-ok-surface）
//   ③ 4 张 KPI 统一模板：60px + 4px 缓冲、同比箭头语义色、0 项+正常微标
//   ④ 柱图本期/去年同期双系列同步数值标签 + 年度累计图数值开关（第 117-B12.7 替代双轴）
//   ⑤ 精细 Tooltip：金额带「元」/同比箭头与差额 / 累计对比同比与超支节省语义
//   ⑥ 环形图引线标签（42%/62% + 16/22/smooth 0.15 + 富文本）
//   ⑦ 表格条件冻结首列（仅横向溢出时 fixed + 右侧分隔线）
//   ⑧ 单分类分期对比：左 42% 占比环 + 右 58% 紧凑五列表（含占比）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(path.join(HERE, rel), 'utf8')

const DIR = path.resolve(HERE, '../../components/business/analytics')
const SHELL = read('../../components/business/analytics/StandardSmartAnalytics.vue')
const FILTER = read('../../components/business/analytics/AnalyticsFilterBar.vue')
const STRIP = read('../../components/business/analytics/AnalyticsMetricStrip.vue')
const RENDERER = read('../../components/business/analytics/BlueprintRenderer.vue')
const PERIOD = read('../../components/business/analytics/widgets/PeriodCompareWidget.vue')
const CUM = read('../../components/business/analytics/widgets/CumulativeCompareWidget.vue')
const DONUT = read('../../components/business/analytics/widgets/BreakdownDonutWidget.vue')
const TABLE = read('../../components/business/analytics/widgets/LinkedCompareTableWidget.vue')
const MGMT = read('./InvoiceManagement.vue')

const HEX = /#[0-9a-fA-F]{6}\b/g
function stripComments(src: string): string {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')
}
function collect(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) collect(full, out)
    else if (/\.(vue|ts)$/.test(name)) out.push(stripComments(readFileSync(full, 'utf8')))
  }
  return out
}

// ---------------------------------------------------------------------------
// ① 工具栏上提 + 顺序 + 灰底容器左对齐
// ---------------------------------------------------------------------------

test('R117B9-1 工具栏上提到灰底容器上方，灰底容器左缘对齐顶部卡片（margin-left:8px）', () => {
  const toolbarIdx = SHELL.indexOf('data-analytics-toolbar')
  const surfaceIdx = SHELL.indexOf('data-analytics-surface')
  assert.ok(toolbarIdx > 0 && surfaceIdx > toolbarIdx, '工具栏必须在灰底容器之前')
  const toolbar = SHELL.slice(toolbarIdx, surfaceIdx)
  assert.match(toolbar, /<AnalyticsFilterBar/, '工具栏层必须渲染 AnalyticsFilterBar')
  // 工具栏不再位于折叠头部内
  const headStart = SHELL.indexOf('data-analytics-head')
  const headEnd = SHELL.indexOf('data-analytics-canvas')
  const head = SHELL.slice(headStart, headEnd)
  assert.doesNotMatch(head, /AnalyticsFilterBar/, '工具栏不得再放进 .ssa__head 折叠区')
  // 灰底容器左缘对齐顶部首卡（.dash-kpi-group 8px 内边距）
  assert.match(SHELL, /\.ssa\s*\{[\s\S]{0,900}margin-left:\s*8px/, '灰底容器必须左移 8px 对齐顶部卡片')
  assert.match(SHELL, /\.ssa-root\s*\{[\s\S]{0,220}display:\s*flex/, '根容器必须为纵向 flex')
  assert.match(SHELL, /\.ssa__toolbar\s*\{[\s\S]{0,160}height:\s*36px/, '工具栏层高度 36px')
})

test('R117B9-2 工具栏控件顺序（第 117-B10 轮：同比与打印均已移出工具栏）', () => {
  const tpl = stripComments(FILTER)
  const iGran = tpl.indexOf('data-analytics-granularity')
  const iYear = tpl.indexOf('data-analytics-year')
  const iScope = tpl.indexOf('data-analytics-scope-select')
  assert.ok(iGran > 0 && iGran < iYear && iYear < iScope,
    '左侧控件顺序必须是 按月|按季|半年|按年 → 年份 → 视角')
  // 同比移入走势图卡片、打印删除：工具栏只剩生成报告
  assert.ok(!tpl.includes('data-analytics-compare'), '工具栏不得再有同比开关')
  assert.ok(!tpl.includes('data-analytics-print'), '工具栏不得再有打印按钮')
  assert.ok(tpl.indexOf('data-analytics-report') > iScope, '右侧必须是生成报告')
  // 粒度文案完整
  for (const g of ['按月', '按季', '半年', '按年']) assert.ok(FILTER.includes(g), `缺少粒度：${g}`)
})

// ---------------------------------------------------------------------------
// ② 历史记录卡字体颜色
// ---------------------------------------------------------------------------

test('R117B9-3 历史记录卡正常态不再挂 is-ok-surface，与其它卡同用默认品牌绿', () => {
  assert.match(MGMT, /const historyTone = failed > 0 \? 'is-error-surface'[\s\S]{0,100}: ''/,
    '正常态分支必须返回空串（继承 .dash-kpi-card__num 的品牌绿）')
  assert.ok(!/runningCount > 0 \? 'is-warn-surface' : 'is-ok-surface'/.test(MGMT),
    '不得再返回把数字压成深色的 is-ok-surface')
  // 红/黄告警分支仍在
  assert.match(MGMT, /is-error-surface/, '有失败时仍用错误色')
  assert.match(MGMT, /is-warn-surface/, '有在途任务时仍用告警色')
})

// ---------------------------------------------------------------------------
// ③ KPI 小卡统一模板
// ---------------------------------------------------------------------------

test('R117B9-4 4 张 KPI 小卡统一模板：60px + 4px 缓冲 + 同比箭头语义色 + 0 项/正常', () => {
  const code = stripComments(STRIP)
  // 悬停绿色边框不被裁切：指标行上下 4px 缓冲 + 卡片 60px
  assert.match(STRIP, /\.ms\s*\{[\s\S]{0,420}padding:\s*4px 0/, '指标行必须留上下 4px 缓冲')
  assert.match(STRIP, /\.ms__card\s*\{[\s\S]{0,260}height:\s*60px/, 'KPI 卡片高度必须 60px')
  // 统一双行：标签 12px 次级灰 + 主数值 20px 深色粗体
  assert.match(STRIP, /\.ms__label\s*\{[\s\S]{0,160}color:\s*var\(--td-text-color-secondary\)/, '标题必须柔和次级灰')
  assert.match(STRIP, /\.ms__value\s*\{[\s\S]{0,200}font-size:\s*var\(--app-text-3xl\)/, '主数值 20px')
  assert.match(STRIP, /\.ms__value\s*\{[\s\S]{0,260}color:\s*var\(--td-text-color-primary\)/, '主数值必须深色统一')
  // 同比箭头 + 语义色（涨告警 / 降品牌绿）
  assert.match(code, /n > 0 \? '↑' : n < 0 \? '↓' : ''/, '同比必须带上下箭头')
  assert.match(STRIP, /\.ms__badge\.is-up\s*\{[\s\S]{0,80}--td-warning-color/, '上涨用告警语义色')
  assert.match(STRIP, /\.ms__badge\.is-down\s*\{[\s\S]{0,80}--td-brand-color/, '下降用品牌绿色')
  // 异常核查：0 项深色 + 绿色「正常」微标
  assert.match(STRIP, /data-metric-exception-zero>0 项</, '0 项主数值必须是深色「0 项」')
  assert.match(STRIP, /is-ok[\s\S]{0,120}正常/, '0 项必须跟绿色「正常」内联微标')
  assert.ok(!/ms__value--ok/.test(code), '不得再保留大号亮绿 ms__value--ok')
  // 4 张卡均套用同一 .ms__card 类
  const cellCount = (code.match(/class="ms__card/g) || []).length
  assert.equal(cellCount, 4, `4 张卡必须共用同一 .ms__card 模板，实际 ${cellCount}`)
})

// ---------------------------------------------------------------------------
// ④ 数值标签：本期+去年双系列 & 双轴图开关
// ---------------------------------------------------------------------------

test('R117B9-5 柱图双系列同步数值标签；年度累计图补数值开关（默认关闭）', () => {
  // PeriodCompare：本期与去年同期都调用 valueLabelConfig
  const calls = (stripComments(PERIOD).match(/label:\s*valueLabelConfig\(p\.text,\s*labels\.length\)/g) || []).length
  assert.equal(calls, 2, `本期与去年同期两个柱状系列都必须挂数值标签，实际 ${calls}`)
  assert.match(PERIOD, /fontSize:\s*10/, '数值标签必须 10px 紧凑字号')
  assert.match(PERIOD, /rotate:\s*vertical \? 90 : 0/, '≥8 根柱必须旋转避让双柱标签')
  // 年度累计支出对比（第 117-B12.7 轮替代双轴）
  assert.match(CUM, /showValueLabel\?: boolean/, '年度累计图必须有数值标签 prop')
  assert.match(CUM, /showValueLabel:\s*false/, '年度累计图数值开关默认关闭')
  assert.match(CUM, /label:\s*valueLabel\(/, '两条折线都必须受数值开关控制')
  // 渲染器给年度累计图提供独立开关
  assert.match(RENDERER, /data-analytics-cumulative-value-toggle/, '年度累计卡片头必须有数值开关锚点')
  assert.match(RENDERER, /:show-value-label="showCumulativeValueLabel"/, '必须把开关传给年度累计图')
  assert.match(RENDERER, /const showCumulativeValueLabel = ref\(false\)/, '年度累计开关默认关闭')
})

// ---------------------------------------------------------------------------
// ⑤ 精细 Tooltip
// ---------------------------------------------------------------------------

test('R117B9-6 分期柱图 Tooltip：年份期间 + 精确金额（元）+ 同比箭头/百分比/差额', () => {
  const code = stripComments(PERIOD)
  assert.match(code, /\$\{year\}年\$\{lb\}/, '标题必须是 {年份}年{期间}')
  assert.match(code, /本期支出：¥\$\{fmtExact\(cur\)\} 元/, '本期支出必须带精确金额与「元」')
  assert.match(code, /去年同期：¥\$\{fmtExact\(prev\)\} 元/, '去年同期必须带精确金额与「元」')
  assert.match(code, /const arrow = diff >= 0 \? '↑' : '↓'/, '同比变化必须带上下箭头')
  assert.match(code, /Math\.abs\(pct\)\.toFixed\(1\)/, '同比百分比保留 1 位小数')
  assert.match(code, /diffTxt/, '同比必须带增减差额')
  assert.match(code, /同比变化：--/, '去年同期为 0 时显示 --')
})

test('R117B9-7 年度累计 Tooltip：本年累计 / 去年同期累计 / 累计变化箭头与语义色', () => {
  const code = stripComments(CUM)
  assert.match(code, /截至该期本年累计：¥\$\{fmtExact\(cur\)\} 元/, '本年累计必须带精确金额与「元」')
  assert.match(code, /去年同期累计：¥\$\{fmtExact\(prevVal\)\} 元/, '去年同期累计必须带精确金额与「元」')
  assert.match(code, /const up = delta > 0/, '累计变化必须按正负判方向')
  assert.match(code, /const arrow = up \? '↑' : '↓'/, '累计变化必须带上下箭头')
  assert.match(code, /const verb = up \? '超支' : '节省'/, '必须带超支/节省语义')
  assert.match(code, /Math\.abs\(pv\)\.toFixed\(1\)/, '累计同比百分比保留 1 位小数')
  assert.match(code, /累计变化：\$\{arrow\} \$\{verb\}/, '累计变化行必须带箭头与语义')
  // 禁用 cross 十字线；无去年同期数据时不渲染灰线
  assert.match(code, /axisPointer: \{ type: 'line' \}/, 'axisPointer 必须为 line（禁 cross）')
  assert.match(code, /confine: true/, 'Tooltip 必须 confine 在图表内')
  assert.match(code, /if \(hasPrev\.value\)/, '无去年同期数据时灰线不得干扰主线')
  assert.ok(!/kWh|吨|用量与金额|电量与金额/.test(code), '年度累计图不得残留用量/电量语义')
})

// ---------------------------------------------------------------------------
// ⑥ 环形图引线标签
// ---------------------------------------------------------------------------

test('R117B9-8 环形图：分档半径 + 引线 + 富文本标签（第 117-B10 轮微调参数）', () => {
  const code = stripComments(DONUT)
  // 第 117-B10 轮：半径按常显分档；常显引线收到 14/16 以容纳 12 条标签
  // 第 117-B11 轮：半径统一 36/54（所有饼图默认全引出）
  assert.match(DONUT, /radius:\s*\['36%',\s*'54%'\]/, '半径必须统一 36%/54%')
  assert.match(DONUT, /center:\s*\['48%',\s*'50%'\]/, '圆心左移 48% 给标签让位')
  assert.match(DONUT, /length:\s*14,[\s\S]{0,60}length2:\s*16,[\s\S]{0,60}smooth:\s*0\.15/, '引线参数必须是 14/16/smooth 0.15')
  // 关键修复：position/formatter/rich 必须写在 series.label（ECharts 计算外侧标签坐标用），
  // emphasis.label 只负责打开 show —— 否则文字飘顶部、引线甩底部。
  const labelBlock = code.slice(code.indexOf('label: {'), code.indexOf('labelLine: {'))
  assert.match(labelBlock, /position:\s*'outside'/, 'position 必须在 series.label 上')
  assert.match(labelBlock, /formatter:/, 'formatter 必须在 series.label 上')
  assert.match(labelBlock, /rich:\s*\{/, '富文本 rich 必须在 series.label 上')
  assert.match(labelBlock, /\{name\|/, '富文本必须含分类名')
  assert.match(labelBlock, /pct\.toFixed\(1\)/, '富文本必须含占比')
  // 第 117-B11 轮：emphasis 不再单独打开标签（会与焦点独显逻辑打架），
  // 显隐统一由 series 层 show 函数按 activeIndex 决定。
  assert.match(code, /show:\s*\(params: any\)\s*=>\s*\{[\s\S]{0,300}activeIndex\.value < 0/,
    '标签显隐必须由 activeIndex 驱动')
  assert.match(DONUT, /tooltip:\s*\{\s*show:\s*false\s*\}/, '浮窗必须保持关闭')
  // 无图例模式（单分类左饼右表用）
  assert.match(DONUT, /'is-chart-only':\s*!showLegend/, '必须有仅环形（无图例）模式')
})

// ---------------------------------------------------------------------------
// ⑦ 条件冻结首列
// ---------------------------------------------------------------------------

test('R117B9-9 表格条件冻结：仅横向溢出时 fixed:left + 右侧 1px 分隔线', () => {
  const code = stripComments(TABLE)
  assert.match(code, /ResizeObserver/, '必须用 ResizeObserver 监听容器宽度')
  assert.match(code, /scroller\.scrollWidth > scroller\.clientWidth \+ 1/, '必须用内层滚动容器 scrollWidth > clientWidth 判横向溢出')
  assert.match(code, /querySelector<HTMLElement>\('\.t-table__content'\)/, '必须量 TDesign 内层滚动容器（.lt 本身不会溢出）')
  assert.match(code, /hasOverflow\.value \? \{ fixed: 'left' as const \} : \{\}/, '首列 only-if-overflow 才固定')
  assert.ok(!/^\s*fixed: 'left' as const,\n/m.test(code) || /hasOverflow\.value \? \{ fixed/.test(code),
    '不得再无条���写死 fixed:left')
  assert.match(TABLE, /\.lt\.is-fixed :deep\(\.t-table td\.t-table__cell--fixed-left\)\s*\{[\s\S]{0,160}border-right:\s*1px solid/, '仅在 .is-fixed 时画右侧竖线')
  assert.match(TABLE, /\.lt\.is-fixed :deep\(\.t-table thead th\.t-table__cell--fixed-left\)/, '表头吸左同样仅在 .is-fixed 时生效')
  assert.match(TABLE, /:class="\{ 'is-fixed': hasOverflow \}"/, '根节点必须按溢出态挂 is-fixed')
})

// ---------------------------------------------------------------------------
// ⑧ 单分类左饼右表
// ---------------------------------------------------------------------------

test('R117B9-10 单分类分期对比：左 42% 占比环 + 右 58% 紧凑五列表（含占比）', () => {
  const code = stripComments(RENDERER)
  assert.match(code, /const singleSplitView = computed/, '必须有单分类分视图判定')
  assert.match(code, /tableModeOf\(t\) !== 'period'/, '仅 period 模式触发')
  assert.match(code, /!\(t\.data\?\.breakdown_columns\?\.length\)/, '无拆分列（多分类/多车牌）才触发')
  assert.match(RENDERER, /data-analytics-single-split/, '必须有两栏容器锚点')
  assert.match(RENDERER, /data-analytics-single-donut/, '必须左饼图锚点')
  assert.match(RENDERER, /data-analytics-single-table/, '必须右表锚点')
  assert.match(RENDERER, /grid-template-columns:\s*minmax\(0,\s*42fr\)\s*minmax\(0,\s*58fr\)/, '两栏比例 42/58')
  assert.match(RENDERER, /:show-legend="false"/, '左环必须隐藏内置图例（图例由右表承担）')
  assert.match(RENDERER, /:show-ratio="true"/, '右表必须追加占比列')
  assert.match(RENDERER, /const periodDonutData = computed/, '左环数据必须由分期表行派生')
  assert.match(RENDERER, /splitHoverIndex/, '左环与右表必须共享本地 hover 下标')
  assert.match(RENDERER, /@hover="onSplitHover"/, '左环/右表 hover 必须双向联动')
  // 表格紧凑表头顺序：期间 | 本期 | 占比 | 同期 | 同比
  const tableCode = stripComments(TABLE)
  assert.match(tableCode, /showRatio\?: boolean/, '表格必须有 showRatio prop')
  const start = tableCode.indexOf('const isPlate')
  const iCur = tableCode.indexOf("colKey: 'current'", start)
  const iRatio = tableCode.indexOf("colKey: 'ratio'", iCur)
  const iPrev = tableCode.indexOf("colKey: 'previous'", iCur)
  const iYoy = tableCode.indexOf("colKey: 'yoy'", iCur)
  assert.ok(iCur > 0 && iRatio > iCur && iRatio < iPrev && iPrev < iYoy, '列序必须是 本期 → 占比 → 同期 → 同比')
})

// ---------------------------------------------------------------------------
// ⑨ 全目录零硬编码色值
// ---------------------------------------------------------------------------

test('R117B9-11 分析目录零硬编码色值', () => {
  for (const src of collect(DIR)) {
    // 打印稿纸面墨色（analyticsExport.ts 的 PRINT_INK）是导出 HTML 专用常量，豁免
    const code = src.replace(/const PRINT_INK = \{[\s\S]*?\} as const/, 'const PRINT_INK = {} as const')
    const m = code.match(HEX)
    assert.ok(!m, `分析目录不得硬编码色值：${m ? m.slice(0, 4).join(',') : ''}`)
  }
})
