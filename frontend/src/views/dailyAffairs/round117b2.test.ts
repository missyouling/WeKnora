// 第 117-B2 轮前端契约单测：纯 UI 深度精修。
//
// 本轮只改界面结构、样式、交互与文案，不动任何 Go 后端与数据契约。
// 覆盖（对应交付指令 §三.1 要求锁定的 6 项）：
//   ① 无嵌套左侧边栏（192px 竖栏已删），顶部双行控制头
//   ② 7:5 主区网格 + 次级 6:6，折行阈值 1100
//   ③ 单行 28px 卡片头、12px 16px 内边距、零副标题
//   ④ 极简中文文案词典（指标条 / 粒度 / 输出 / 图表标题 / 集中度）
//   ⑤ 主画布零 CR5、零来源徽标、零硬编码色值
//   ⑥ AnalyticsDrillDrawer 挂载 + 480px + 懒加载契约
//
// 全部为**静态契约**断言（读源码字符串）：本项目的单测跑在 node 里，
// 没有浏览器环境；真正的几何/像素验证由 `d117b2.mjs` 真机脚本承担。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(path.join(HERE, rel), 'utf8')

const DIR = path.resolve(HERE, '../../components/business/analytics')
const SHELL = read('../../components/business/analytics/StandardSmartAnalytics.vue')
// 第 117-B7 轮：视角胶囊条与双行控制头合并为「一体化工具栏」（AnalyticsFilterBar）。
const SCOPE_BAR = read('../../components/business/analytics/AnalyticsFilterBar.vue')
const BAR = read('../../components/business/analytics/AnalyticsFilterBar.vue')
const STRIP = read('../../components/business/analytics/AnalyticsMetricStrip.vue')
const RENDERER = read('../../components/business/analytics/BlueprintRenderer.vue')
const CARD = read('../../components/business/analytics/AnalyticsCard.vue')
const TABLE = read('../../components/business/analytics/widgets/LinkedCompareTableWidget.vue')
const RANK = read('../../components/business/analytics/widgets/DimensionRankWidget.vue')
const DONUT = read('../../components/business/analytics/widgets/BreakdownDonutWidget.vue')
const DRILL = read('../../components/business/analytics/overlays/AnalyticsDrillDrawer.vue')
const WORKSPACE = read('../../components/business/analytics/useAnalyticsWorkspace.ts')
const STD_INDEX = read('../../components/business/standard/index.ts')
/** 设计基准文件：只存在于仓库根（部分 CI 环境不挂载仓库根，缺失时跳过该组断言）。 */
const SYSTEM_MD_PATH = path.resolve(HERE, '../../../../.interface-design/system.md')
const SYSTEM_MD = existsSync(SYSTEM_MD_PATH) ? readFileSync(SYSTEM_MD_PATH, 'utf8') : ''

/** 剥离三种注释（HTML / 块 / 行），只保留代码体。 */
function stripComments(src: string): string {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')
}

function collectSources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) collectSources(full, out)
    else if (/\.(vue|ts)$/.test(name)) out.push(readFileSync(full, 'utf8'))
  }
  return out
}

// ---------------------------------------------------------------------------
// ① 去侧边栏 + 顶部双行控制头
// ---------------------------------------------------------------------------

test('R117B2-1 彻底移除嵌套左侧竖栏（192px / ssa__nav / 折叠态全部不存在）', () => {
  const code = stripComments(SHELL)
  assert.ok(!/192px/.test(code), '不得残留 192px 左栏宽度')
  assert.ok(!/ssa__nav|is-collapsed|ssa__main|ssa__strip/.test(code), '不得残留左栏 DOM 与双栏布局类')
  assert.ok(!/AnalyticsScopeNav/.test(code), '工作台不得再引用竖栏组件')
  assert.ok(!/toggle-nav|nav-toggle/.test(code), '不得残留折叠入口（没有可折叠的东西）')
  // 单列纵向：控制头 / 指标条 / 画布 三段
  assert.match(code, /\.ssa\s*\{[\s\S]{0,160}flex-direction:\s*column/, '工作台必须是单列纵向')
  assert.match(code, /data-analytics-workspace/, '必须保留工作台锚点')
})

test('R117B2-2 顶部两层：4 张小卡 56px + 一体化工具栏 36px（第 117-B7 轮）', () => {
  // 第 117-B7 轮：三层 → 两层（视角胶囊并入工具栏的分组下拉）
  assert.match(STRIP, /height:\s*56px/, '指标小卡必须 56px')
  assert.match(BAR, /height:\s*36px/, '工具栏必须 36px')
  assert.ok(!/box-shadow/.test(stripComments(BAR)), '工具栏不得有阴影')
  assert.match(SHELL, /<AnalyticsMetricStrip/, '第 1 层必须是 4 张指标小卡')
  assert.match(SHELL, /<AnalyticsFilterBar/, '第 2 层必须是一体化工具栏')
  // 视角胶囊整行不得再出现
  assert.ok(!/AnalyticsScopeBar/.test(stripComments(SHELL)), '不得再渲染视角胶囊行')
})

test('R117B2-3 视角分组下拉：表达两级树、键直接透传、过滤非分析卡', () => {
  assert.match(SCOPE_BAR, /data-analytics-scope-select/, '必须有视角下拉锚点')
  assert.match(SCOPE_BAR, /:clearable="false"|:clearable='false'/, '视角下拉必须禁清空')
  assert.match(SCOPE_BAR, /group: card\.label/, '必须用分组表达「一级卡 → 子分类」层级')
  // 键直接透传后端下发的 scope_key（不自行拼接）
  assert.match(SCOPE_BAR, /value: k\.key/, '选项必须直接使用接口下发的键')
  // 只查「是否用字符串拼前缀」的写法（反引号模板拼接）
  assert.ok(!/'card:'|`card:\$\{/.test(SCOPE_BAR), '前端不得自行拼接 card: 前缀')
  // 历史记录等非分析卡片必须被过滤
  assert.match(SCOPE_BAR, /isAnalyticCard/, '必须过滤非分析卡片')
  assert.ok(!/历史记录/.test(stripComments(SCOPE_BAR).replace(/\/历史记录\//g, '')), '不得把历史记录放进视角下拉')
})

// ---------------------------------------------------------------------------
// ② 7:5 主区 + 次级 6:6
// ---------------------------------------------------------------------------

test('R117B2-4 图表区 6:6 并排，宽表独占整行（第 117-B7 轮）', () => {
  assert.match(RENDERER, /\.bp__grid\s*\{[\s\S]{0,260}grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/,
    '图表区必须是 6:6')
  assert.match(RENDERER, /\.bp__grid\s*\{[\s\S]{0,260}gap:\s*12px/, '图表区间距必须是 12px')
  assert.match(RENDERER, /\.bp__cell\.is-full\s*\{[\s\S]{0,80}grid-column:\s*span 2/, '单张图表必须铺满')
  // 宽表独占一整行（12 列）：不再与图表并排
  assert.match(RENDERER, /\.bp__wide\s*\{[\s\S]{0,120}display:\s*flex/, '宽表必须独占一整行')
  // 所有卡片统一 240px 内画布（同一行内等高）
  assert.match(RENDERER, /:height="240"/, '卡片内画布必须 240px')
})

test('R117B2-5 折行阈值 1100px（1280 下仍并排）', () => {
  assert.match(RENDERER, /@media \(max-width:\s*1100px\)/, '折行阈值必须是 1100px')
  const fold = RENDERER.slice(RENDERER.indexOf('@media (max-width: 1100px)'))
  assert.match(fold, /\.bp__grid\s*\{[\s\S]{0,120}grid-template-columns:\s*minmax\(0, 1fr\)/, '折行后图表区必须单列')
  assert.match(fold, /\.bp__cell\.is-full\s*\{[\s\S]{0,80}grid-column:\s*span 1/, '折行后铺满态必须退回单列')
  // 不允许出现 1320/1440 的提前折行（那会让 1280 掉成单列，几何断言失效）
  assert.ok(!/@media \(max-width: 1320px\)[\s\S]{0,200}grid-template-columns/.test(RENDERER),
    '不得在 1320px 提前折行')
})

// ---------------------------------------------------------------------------
// ③ 单行卡片头 / 密度
// ---------------------------------------------------------------------------

test('R117B2-6 分析卡片为 28px 单行头 + 12px 16px 内边距，无第二行副标题', () => {
  assert.match(CARD, /padding:\s*12px 16px/, '内边距必须是 12px 16px')
  assert.match(CARD, /\.ac__head\s*\{[\s\S]{0,220}height:\s*28px/, '卡片头必须 28px')
  assert.match(CARD, /\.ac__head\s*\{[\s\S]{0,220}align-items:\s*center/, '卡片头必须单行居中（不是两行堆叠）')
  // 无副标题元素：只剩 title + meta + actions
  assert.ok(!/ac__subtitle|subtitle/.test(stripComments(CARD)), '卡片不得有第二行副标题')
  assert.match(CARD, /\.ac__meta\s*\{[\s\S]{0,260}font-size:\s*12px/, '单位/说明必须 12px')
  // 零阴影 + 1px 描边
  assert.match(CARD, /border:\s*1px solid var\(--td-component-stroke\)/, '必须是 1px 描边')
  assert.ok(!/box-shadow/.test(stripComments(CARD)), '卡片不得有阴影')
  // 保留既有 E2E 锚点
  assert.match(CARD, /:data-chart-card="chartKey"/, '必须保留 data-chart-card 锚点')
})

test('R117B2-7 渲染器不再给卡片传副标题（副标题只允许单行 meta）', () => {
  const code = stripComments(RENDERER)
  assert.ok(!/subtitle/i.test(code), '渲染器不得再传 subtitle（单行 meta 取代）')
  assert.ok(!/StandardChartCard/.test(code), '渲染器不得再使用两行头的 StandardChartCard')
  // 卡片数：第 117-B7 轮起是「一个 v-for 的图表卡」+「一个宽表卡」两处模板
  // （图表卡在运行时按 chartCards 渲染 1~4 张）
  const cards = (code.match(/<AnalyticsCard/g) || []).length
  assert.ok(cards >= 2, `渲染器至少有两处卡片模板（图表 + 宽表），实际 ${cards}`)
})

test('R117B2-8 联动表精简为 4 列（期间/本期/同期/同比，分类与车牌模式各有 4 列）', () => {
  const code = stripComments(TABLE)
  // 分期模式：期间 | 本期 | 同期 | 同比（首列名由 computed 返回，见 firstColTitle）
  assert.match(code, /return '期间'/, '必须有「期间」列')
  assert.match(code, /title:\s*firstColTitle\.value/, '首列标题必须由 firstColTitle 决定')
  assert.match(code, /title:\s*'本期'/, '必须有「本期」列')
  assert.match(code, /title:\s*'同期'/, '必须有「同期」列')
  assert.match(code, /title:\s*'同比'/, '必须有「同比」列')
  // 分类模式：分类 | 本期 | 占比 | 同比（首列名同样来自 firstColTitle）
  assert.match(code, /return '分类'/, '分类模式首列必须叫「分类」')
  assert.match(code, /title:\s*'占比'/, '分类模式必须有「占比」列')
  // 车牌模式：车牌 | 本期 | 次数 | 同比
  assert.match(code, /return '车牌'/, '车牌维度首列必须叫「车牌」')
  assert.match(code, /title:\s*'次数'/, '车牌模式必须有「次数」列')
  // 行高 34px
  assert.match(TABLE, /height:\s*34px/, '数据行必须 34px')
  // 表头吸顶
  assert.match(TABLE, /position:\s*sticky/, '表头必须吸顶')
  // 数值右对齐 + 等宽数字
  assert.match(TABLE, /tabular-nums/, '数值必须等宽数字')
  assert.ok((TABLE.match(/align:\s*'right'/g) || []).length >= 3, '数值列必须右对齐')
})

test('R117B2-9 排行单行 28px + 环形图紧凑（辅助卡 190px 内不出现滚动条）', () => {
  assert.match(RANK, /height:\s*28px/, '排行行必须 28px 单行')
  assert.match(RANK, /position:\s*absolute[\s\S]{0,200}bottom:\s*1px/, '进度条必须压在行底')
  assert.match(DONUT, /height:\s*26px/, '环形图右侧排行必须 26px 单行')
  assert.match(DONUT, /min-height:\s*150px/, '环形图画布最小高度必须 150px（适配 190 内画布）')
  assert.match(DONUT, /legend:\s*\{\s*show:\s*false\s*\}/, '必须继续关闭内置 legend')
})

test('R117B2-10 指标区 4 张独立卡片（第 117-B5 轮：通栏条 → 独立卡）', () => {
  // 第 117-B5 轮有意推翻本轮的「无圆角通栏条」形态：
  // 同一屏其它容器都是独立卡片，唯独指标区是无圆角通栏条，视觉上像裁来的一条；
  // 且 4 个数字间的竖线在 1920 下显得空洞。改为 4 张独立卡片后：
  //   · 每张 62px 高、1px 描边、10px 圆角、12px 间距；
  //   · 竖线与上下通栏细边随条带一起废弃。
  assert.match(STRIP, /height:\s*56px/, '每张卡片必须 56px')
  assert.match(STRIP, /border:\s*1px solid var\(--td-component-stroke\)/, '每张卡片必须有 1px 描边')
  assert.match(STRIP, /border-radius:\s*var\(--app-radius-lg\)/, '每张卡片必须有 10px 圆角')
  assert.match(STRIP, /gap:\s*12px/, '卡片间距必须 12px')
  assert.equal((STRIP.match(/data-metric-cell="/g) || []).length, 4, '必须 4 格')
  // 保留：每格两行（标签行 16px + 数值行 24px），四格各自基线对齐。
  assert.match(STRIP, /\.ms__card\s*\{[\s\S]{0,300}flex-direction:\s*column/, '格内必须是两行纵向排列')
  assert.match(STRIP, /\.ms__row--top\s*\{[\s\S]{0,80}height:\s*16px/, '标签行必须固定 16px')
  assert.match(STRIP, /\.ms__row--value\s*\{[\s\S]{0,80}height:\s*24px/, '数值行必须固定 24px')
})

// ---------------------------------------------------------------------------
// ④ 极简中文文案词典
// ---------------------------------------------------------------------------

test('R117B2-11 指标条四格文案严格为 总支出/进项税额/发票张数/异常核查', () => {
  for (const label of ['总支出', '进项税额', '发票张数', '异常核查']) {
    assert.ok(STRIP.includes(label), `指标条必须有「${label}」`)
  }
  // 旧文案必须全部消失
  for (const old of ['本期累计支出', '归档票据规模', '待处理异常', '数据质量与异常待办', '有效票据', '数据核查']) {
    assert.ok(!STRIP.includes(old), `指标条不得再出现「${old}」`)
  }
})

test('R117B2-12 粒度统一 2 字：按月 / 按季 / 半年 / 按年', () => {
  for (const label of ['按月', '按季', '半年', '按年']) {
    assert.ok(BAR.includes(label), `控制头必须有「${label}」`)
  }
  assert.ok(!BAR.includes('按半年'), '不得再用三字「按半年」')
  // 粒度标签函数也要一致（导出/报告复用同一份）
  const API = read('../../api/invoice-analytics.ts')
  assert.match(API, /case 'half_year':\s*return '半年'/, 'granularityLabel 必须返回「半年」')
})

test('R117B2-13 输出按钮与开关文案：打印 / 生成报告 / 同比 / 不含电费', () => {
  // 第 117-B7 轮：AI 规划 / 导出 两个按钮已下线
  for (const label of ['打印', '生成报告', '同比']) {
    assert.ok(BAR.includes(label), `控制头必须有「${label}」`)
  }
  // 旧文案必须全部消失（title 提示里的「叠加去年同期数据」是 aria 说明，不含「同比去年」）
  for (const old of ['导出对比表', '生成图文报告', '同比去年']) {
    assert.ok(!BAR.includes(old), `控制头不得再出现「${old}」`)
  }
  assert.ok(!/>叠加去年同期</.test(BAR), '不得再把「叠加去年同期」当可见文案')
  // 「不含电费」：后端下发的是长描述（剔除电费发票看日常），渲染器必须压成短标签
  assert.match(RENDERER, /excludeLabel/, '剔除开关必须由 excludeLabel 派生短标签')
  assert.match(RENDERER, /不含\$\{name\}|不含\$\{/, '短标签必须是「不含 + 分类名」')
  assert.ok(!/excludeOption\.label \}\}/.test(RENDERER), '不得直接把后端长描述当按钮文案')
})

test('R117B2-14 图表卡片标题：月度支出走势（随粒度变）+ 供应商排行 / 分类占比 / 税率分布', () => {
  const code = stripComments(RENDERER)
  assert.match(code, /月度支出走势/, '必须默认「月度支出走势」')
  assert.match(code, /季度支出走势/, '按季必须变「季度支出走势」')
  assert.match(code, /半年度走势/, '半年必须变「半年度走势」')
  assert.match(code, /年度支出走势/, '按年必须变「年度支出走势」')
  assert.match(code, /供应商排行/, '供应商维度排行必须叫「供应商排行」')
  assert.match(code, /分类占比/, '分类构成必须叫「分类占比」')
  assert.match(code, /税率分布/, '税率构成必须叫「税率分布」')
  assert.match(code, /车牌通行费/, '车牌多序列必须叫「车牌通行费」')
  // 第 117-B12.7 轮：双轴下线，右 6 列统一为「年度累计支出对比」。
  assert.match(code, /年度累计支出对比/, '辅助卡必须有年度累计支出对比')
  assert.match(code, /实线本年累计/, '副标题必须说明实线/灰虚线口径')
  assert.ok(!/电量与金额|用量与金额|电量与均价/.test(code), '不得残留用量/电量双轴标题')
  // 旧的冗长标题必须消失
  for (const old of ['全局月度支出走势与同比对比', '供应商支出 Top', '全分类费用结构分布', '税率结构分布']) {
    assert.ok(!code.includes(old), `不得再出现长标题「${old}」`)
  }
})

test('R117B2-15 集中度统一写「前5占 x%」，主画布零 CR5 / 零来源徽标', () => {
  const code = stripComments(RENDERER)
  assert.match(code, /前5占/, '集中度必须写「前5占」')
  assert.ok(!/CR5/.test(code), '主画布不得出现 CR5')
  // 来源徽标只允许在 AI 规划抽屉内部
  assert.ok(!/规则生成|AI 生成|人工微调/.test(code), '主画布不得出现来源徽标文案')
  const drawer = read('../../components/business/analytics/overlays/AnalyticsBlueprintDrawer.vue')
  assert.match(drawer, /data-blueprint-source/, '来源徽标必须保留在蓝图抽屉内')
})

// ---------------------------------------------------------------------------
// ⑤ 零硬编码色值
// ---------------------------------------------------------------------------

test('R117B2-16 全分析目录零硬编码色值（新增 3 个文件同样合规）', () => {
  const sources = collectSources(DIR)
  assert.ok(sources.length >= 18, `分析目录文件数异常：${sources.length}`)
  for (const src of sources) {
    const code = stripComments(src).replace(
      /const PRINT_INK = \{[\s\S]*?\} as const/,
      'const PRINT_INK = {} as const',
    )
    const hex = code.match(/#[0-9a-fA-F]{6}\b/g) || []
    assert.deepEqual(hex, [], `发现硬编码色值 ${hex.join(',')}`)
  }
})

test('R117B2-17 新增组件的所有颜色走 --td-* 令牌', () => {
  for (const [name, src] of [
    ['AnalyticsCard', CARD],
    ['AnalyticsMetricStrip', STRIP],
    ['AnalyticsDrillDrawer', DRILL],
  ] as const) {
    const code = stripComments(src)
    const vars = code.match(/var\(--td-[a-z0-9-]+/g) || []
    assert.ok(vars.length >= 6, `${name} 必须大量使用 --td-* 令牌，实际 ${vars.length}`)
  }
})

// ---------------------------------------------------------------------------
// ⑥ 明细抽屉
// ---------------------------------------------------------------------------

test('R117B2-18 AnalyticsDrillDrawer 已挂载且 480px，替代行内子表', () => {
  assert.match(SHELL, /AnalyticsDrillDrawer/, '工作台必须挂载明细抽屉')
  assert.match(SHELL, /v-model:visible="drillVisible"/, '抽屉必须受 drillVisible 控制')
  assert.match(DRILL, /width="480px"/, '明细抽屉必须 480px')
  assert.match(DRILL, /data-analytics-drill-drawer/, '必须有抽屉锚点')
  assert.match(DRILL, /data-drill-row/, '明细行必须有锚点')
  assert.match(DRILL, /data-drill-detail/, '必须有「查看详情」入口')
  assert.match(DRILL, /emit\('open-detail', rec\)/, '查看详情必须上抛业务事件')
  // 空态要说明原因
  assert.match(DRILL, /没有可展开的票据/, '空态必须说明原因')
  // 表格侧不得再展开子表
  assert.ok(!/expandedRow/.test(stripComments(TABLE)), '联动表不得再内嵌子表')
})

test('R117B2-19 点行打开抽屉：分类模式切视角，其余模式开抽屉', () => {
  assert.match(SHELL, /async function onOpenRow/, '工作台必须有统一的 onOpenRow')
  const idx = SHELL.indexOf('async function onOpenRow')
  const body = SHELL.slice(idx, idx + 700)
  assert.match(body, /mode === 'category'/, '分类模式必须分流')
  assert.match(body, /onSelectCategory/, '分类模式必须切视角')
  assert.match(body, /drillVisible\.value = true|drillVisible\.value = Boolean/, '其余模式必须打开抽屉')
  // 渲染器把模式一起抛上去（工作台据此分流）
  assert.match(RENDERER, /emit\('open-row', row, mode\)/, '渲染器必须把表格模式一起上抛')
})

test('R117B2-20 明细懒加载与缓存契约不变（复用既有 ensureDrill）', () => {
  assert.match(WORKSPACE, /async function ensureDrill/, '必须保留懒加载')
  assert.match(WORKSPACE, /drillCache\.has\(key\)/, '必须保留缓存判据')
  assert.match(WORKSPACE, /getAnalyticsDrillRecords/, '必须调用下钻接口')
  assert.match(WORKSPACE, /expandedLoading/, '必须暴露加载态')
})

// ---------------------------------------------------------------------------
// ⑦ 设计基准与导出
// ---------------------------------------------------------------------------

test('R117B2-21 设计基准已落盘：.interface-design/system.md 含密度铁律', (t) => {
  if (!SYSTEM_MD) {
    t.skip('仓库根未挂载 .interface-design/system.md（仅构建目录）')
    return
  }
  assert.match(SYSTEM_MD, /12px 16px/, '必须固化 12px 16px 内边距')
  assert.match(SYSTEM_MD, /28px/, '必须固化 28px 单行卡片头')
  assert.match(SYSTEM_MD, /50px|48–52px/, '必须固化 50px 指标条')
  assert.match(SYSTEM_MD, /7:5/, '必须固化 7:5 主区比例')
  assert.match(SYSTEM_MD, /borders-only/, '必须固化 borders-only 深度策略')
  assert.match(SYSTEM_MD, /前5占/, '必须固化「前5占」文案')
})

test('R117B2-22 标准入口导出（第 117-B7 轮已移除已下线的胶囊条 / 控制头 / 问数条）', () => {
  for (const name of ['AnalyticsCard', 'AnalyticsDrillDrawer', 'AnalyticsFilterBar']) {
    assert.match(STD_INDEX, new RegExp(`export\\s*\\{[^}]*\\b${name}\\b`), `standard/index.ts 必须导出 ${name}`)
  }
  // 第 117-B7 轮：三个已下线组件的导出必须一并删除（否则构建期就会引用不存在的文件）
  for (const gone of ['AnalyticsScopeBar', 'AnalyticsScopeNav', 'AnalyticsControlBar', 'AnalyticsAiBar', 'StandardAiAskBar']) {
    assert.ok(!new RegExp(`\\b${gone}\\b`).test(stripComments(STD_INDEX)), `standard/index.ts 不得再导出 ${gone}`)
  }
})

test('R117B2-23 AI 问数条已下线（第 117-B7 轮）', () => {
  // 第 117-B7 轮：问数输入条与临时问数卡片从工作台画布彻底移除，
  // 组件文件与导出也一并删除（避免死代码）。
  const shellCode = stripComments(SHELL)
  assert.ok(!/AnalyticsAiBar/.test(shellCode), '工作台不得再渲染 AI 问数条')
  assert.ok(!/data-ai-input|data-ai-submit|data-ask-card/.test(shellCode), '不得残留问数条锚点')
  assert.ok(!/ws\.ask\(/.test(shellCode), '工作台不得再接问数动作')
})