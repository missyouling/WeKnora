// 第 116-B 轮前端契约单测（第 117-B 轮已随分析页重构同步迁移）。
//
// 覆盖：
//   ① 排行 + CR5（原「供应商 Top10」→ 通用 `DimensionRankWidget`）
//   ② 多对象走势 + 勾选胶囊（原「车牌月度对比」→ `MultiSeriesTrendWidget`）
//   ③ 异常抽屉 5 分类筛选 + 查看处理穿透（原「主屏异常长表」→ `AnalyticsExceptionDrawer`）
//   ④ Excel 2 Sheet 导出与零 NaN 兜底（原 6 Sheet → 跟随页面的 2 Sheet）
//   ⑤ 零硬编码色值 / 标准入口导入（延续 116-A 锁）
//
// 迁移说明：117-B 把固定版式的分析页换成「蓝图驱动」的工作台，
// 旧断言里的 `sellers_top10` / `plates.monthly` / `tax_rates` 等
// **旧版聚合接口字段已不存在**（数据改由 v2 的 `widgets_data` 提供）。
// 因此这里改为对「新积木是否承接了同一职责」做断言，并保留负向断言
// 防止旧结构回流。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const PANEL = read('./InvoiceAnalyticsPanel.vue')
const MGMT = read('./InvoiceManagement.vue')
const RENDERER = read('../../components/business/analytics/BlueprintRenderer.vue')
const CARD = read('../../components/business/analytics/AnalyticsCard.vue')
const STD_INDEX = read('../../components/business/standard/index.ts')
const RANK = read('../../components/business/analytics/widgets/DimensionRankWidget.vue')
const SERIES = read('../../components/business/analytics/widgets/MultiSeriesTrendWidget.vue')
const DONUT = read('../../components/business/analytics/widgets/BreakdownDonutWidget.vue')
const EX_DRAWER = read('../../components/business/analytics/overlays/AnalyticsExceptionDrawer.vue')
const EXPORT = read('../../components/business/analytics/analyticsExport.ts')
const WORKSPACE = read('../../components/business/analytics/useAnalyticsWorkspace.ts')

const ANALYTICS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../components/business/analytics',
)

/** 剥离三种注释（HTML / 块 / 行）后返回代码体。 */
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
// ① 排行 + CR5
// ---------------------------------------------------------------------------

test('R116B-1 集中度写「前5占 x%」（第 117-B2 轮：卡片头统一，不再出现 CR5 术语）', () => {
  // 集中度数字本身没变，只是从卡片内的第二行说明移到卡片头的单行 meta，
  // 且文案统一为「前5占 91.8%」—— 主画布不得出现 CR5 这种开发/统计术语。
  assert.match(RENDERER, /cr5_ratio/, '渲染器必须消费后端 cr5_ratio')
  assert.match(RENDERER, /前5占/, '必须展示「前5占」文案')
  // 注释里出现「不出现 CR5」是解释性文字，只查代码体
  assert.ok(!/CR5/.test(stripComments(RENDERER)), '主画布不得出现 CR5 术语')
})

test('R116B-2 排行行为单行 28px：序号/名称/金额/占比 + 行底进度条', () => {
  for (const cls of ['dr-rank', 'dr-name', 'dr-amount', 'dr-ratio', 'dr-track', 'dr-fill']) {
    assert.ok(RANK.includes(cls), `排行行必须有 ${cls}`)
  }
  // 第 117-B2 轮：三行压成一行，5 行必须能装进 190px 内画布（28*5=140）
  assert.match(RANK, /height:\s*28px/, '排行行必须是 28px 单行')
  assert.match(RANK, /position:\s*absolute[\s\S]{0,200}bottom:\s*1px/, '进度条必须压在行底（不占额外高度）')
  assert.match(RANK, /@click/, '排行行必须可点击下钻')
})

test('R116B-3 排行点击按维度分流：分类切视角，其余穿透业务列表', () => {
  assert.match(RENDERER, /onRankSelect/, '渲染器必须按维度分流点击')
  assert.match(RENDERER, /select-category/, '分类维度必须切左侧视角')
  assert.match(RENDERER, /drill-seller/, '非分类维度必须穿透业务列表')
  assert.match(MGMT, /seller/, '页面必须处理 seller 穿透')
})

// ---------------------------------------------------------------------------
// ② 多对象走势（原车牌专项）
// ---------------------------------------------------------------------------

test('R116B-4 旧版固定专项视图已移除，改为蓝图驱动', () => {
  assert.ok(!PANEL.includes('专项对比分析'), '不得再有「专项对比分析」')
  assert.ok(!/viewMode/.test(PANEL), '适配层不得再有自算的视图模式判定')
  assert.ok(!/const viewMode = computed/.test(PANEL), '视图模式已由蓝图槽位取代')
  // 第 117-B7 轮：图表卡改为 `v-for` 遍历（槽位名由数据传入），因此这里改为
  // 断言渲染器仍按 4 个受控槽位取数（主图 / 表 / 左辅 / 右辅）。
  for (const slot of ["primary_12", "aux_left_6", "aux_right_6"]) {
    assert.ok(RENDERER.includes(`'${slot}'`), `渲染器必须仍消费槽位 ${slot}`)
  }
  assert.ok(RENDERER.includes('data-blueprint-slot="table_12"'), '宽表槽位必须是 table_12')
})

test('R116B-5 构成环形禁用 ECharts 内部 legend，排行独立限高滚动', () => {
  assert.match(DONUT, /legend:\s*\{\s*show:\s*false\s*\}/, '环形图必须关闭内置 legend（否则压住扇区）')
  assert.match(DONUT, /overflow-y:\s*auto/, '右侧排行必须限高滚动')
  assert.match(DONUT, /radius:/, '必须是环形（内外半径）')
})

test('R116B-6 多对象走势提供勾选胶囊', () => {
  assert.match(SERIES, /data-multi-series-chips/, '必须有勾选胶囊容器')
  assert.match(SERIES, /toggle\(/, '胶囊必须可切换序列')
  assert.match(SERIES, /hidden/, '必须维护被隐藏序列集合')
})

test('R116B-7 多对象走势默认跟随后端裁剪（top_n），不在前端写死对象', () => {
  assert.ok(!/slice\(0, 5\)/.test(SERIES), '不得在前端再写死 Top5（后端已按 top_n 裁剪）')
  assert.match(SERIES, /series \|\| \[\]/, '序列必须完全来自后端数据')
})

// ---------------------------------------------------------------------------
// ③ 异常抽屉
// ---------------------------------------------------------------------------

test('R116B-8 异常抽屉含 5 个筛选胶囊与计数角标', () => {
  for (const label of ['全部', '提取异常', '疑似重复', '字段缺失', '月度突增']) {
    assert.ok(EX_DRAWER.includes(label), `异常抽屉必须有「${label}」`)
  }
  assert.match(EX_DRAWER, /ex__tab-count/, '必须有数量角标')
})

test('R116B-9 异常 0 条显示克制冷淡空态', () => {
  assert.match(EX_DRAWER, /数据完整/, '必须有「数据完整」空态文案')
})

test('R116B-10 查看处理穿透：提取异常走历史记录，其余打开详情', () => {
  assert.match(EX_DRAWER, /extract_failed/, '必须区分 extract_failed')
  assert.match(EX_DRAWER, /查看处理/, '必须有「查看处理」按钮')
  const shell = read('../../components/business/analytics/StandardSmartAnalytics.vue')
  assert.match(shell, /history:\s*true/, '提取异常必须跳历史记录')
  assert.match(shell, /open-detail/, '其余异常必须能打开详情')
})

test('R116B-11 主屏不再有霸屏异常表（异常只允许出现在抽屉）', () => {
  assert.ok(!/data-ia-exceptions/.test(PANEL), '适配层不得再渲染异常长表')
  assert.ok(!/exceptionsSectionRef/.test(PANEL), '不得保留异常区锚点')
  assert.match(EX_DRAWER, /StandardDetailDrawer/, '异常必须走标准详情抽屉（禁止私写 t-drawer）')
})

// ---------------------------------------------------------------------------
// ④ Excel 导出
// ---------------------------------------------------------------------------

test('R116B-12 导出复用既有 xlsx 库，不新增重型依赖', () => {
  assert.match(EXPORT, /from 'xlsx'/, '必须复用既有 xlsx 库')
  assert.ok(!/exceljs|sheetjs-style/.test(EXPORT), '不得引入新重型依赖')
})

test('R116B-13 导出为 2 个 Sheet：当前视角对比汇总表 + 明细清单', () => {
  assert.match(EXPORT, /当前视角对比汇总表/, '必须有汇总表 Sheet')
  assert.match(EXPORT, /明细清单/, '必须有明细清单 Sheet')
  assert.match(EXPORT, /buildWorkbookSheets/, '必须有可单测的纯函数构造器')
})

test('R116B-14 导出数值零 NaN/undefined 兜底', () => {
  const code = stripComments(EXPORT)
  assert.match(code, /Number\.isFinite/, '必须有数值兜底')
  assert.match(code, /export function num\(/, '必须有 num() 兜底')
  assert.match(code, /return ''/, '缺失的比率/涨跌必须留空而不是 0')
})

// ---------------------------------------------------------------------------
// ⑤ 配色与结构约束
// ---------------------------------------------------------------------------

test('R116B-15 分析中台零硬编码色值', () => {
  for (const src of collectSources(ANALYTICS_DIR)) {
    // 打印文档的纸张墨色单列（iframe / 下载件拿不到主题变量），
    // 117-B 单测已额外断言它只能是纯灰度。
    const code = stripComments(src)
      .replace(/const PRINT_INK = \{[\s\S]*?\} as const/, 'const PRINT_INK = {} as const')
    const hex = code.match(/#[0-9a-fA-F]{6}\b/g) || []
    assert.deepEqual(hex, [], `不得硬编码色值，发现 ${hex.join(',')}`)
  }
})

test('R116B-16 积木统一走密度专用卡片壳 AnalyticsCard（第 117-B2 轮）', () => {
  // 旧版用 StandardChartCard（16/20px 内边距 + 两行头）。分析页同屏 6 图 + 1 表，
  // 那套呼吸感会把首屏吃掉；本轮改用密度专用的 AnalyticsCard（12px 16px + 28px 单行头）。
  // 第 117-B7 轮：图表卡（v-for）+ 宽表卡 两处模板，运行时渲染 2~5 张卡
  const cards = (RENDERER.match(/<AnalyticsCard/g) || []).length
  assert.ok(cards >= 2, `渲染器至少渲染两处卡片模板（图表 + 宽表），实际 ${cards}`)
  assert.match(CARD, /padding:\s*12px 16px/, '卡片内边距必须是 12px 16px')
  assert.match(CARD, /height:\s*28px/, '卡片头必须是 28px 单行')
  assert.match(CARD, /data-chart-card/, '必须保留 data-chart-card 锚点（既有 E2E 依赖）')
})

test('R116B-17 中台组件仍从标准入口导入', () => {
  assert.match(PANEL, /from '@\/components\/business\/standard'/, '适配层必须从标准入口导入')
  // 渲染器改用本模块的 AnalyticsCard（与积木同目录），
  // 但新增的公共组件必须仍从标准入口导出，供其它业务模块复用。
  assert.match(STD_INDEX, /AnalyticsCard/, 'AnalyticsCard 必须从标准入口导出')
  assert.match(STD_INDEX, /AnalyticsDrillDrawer/, '明细抽屉必须从标准入口导出')
})

test('R116B-18 工作台以 scope_key 视角驱动，不再走旧版 card_id / 时间区间', () => {
  assert.match(WORKSPACE, /scope_key/, '查询必须按 scope_key 进行')
  assert.match(WORKSPACE, /exclude_categories/, '必须支持剔除分类')
  assert.ok(!/start_date/.test(WORKSPACE), '不得回退到旧版时间区间参数')
})