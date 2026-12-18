// 第 117-B3 轮前端契约单测：精准抛光与穿透交互修复。
//
// 覆盖（对应交付指令 §三.1 要求锁定的 7 项）：
//   ① 一级胶囊不含「历史记录」，整页无「按分类下钻」下拉
//   ② 主区 6:6 + 次级 6:6 共用中缝；滚动条槽位预留
//   ③ 指标条 60px 双行、四格基线对齐
//   ④ 高区分度多色分类色板（环形图 / 多序列图）
//   ⑤ 快递费 / 油费不出现「不含电费」与「电量与均价」
//   ⑥ 月度突增打开明细抽屉而非单文件详情
//   ⑦ 详情穿透带真实 extract_status
//
// 全部为静态契约断言（读源码字符串）。真正的几何/像素验证由 `d117b3.mjs` 承担。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(path.join(HERE, rel), 'utf8')

const DIR = path.resolve(HERE, '../../components/business/analytics')
const SHELL = read('../../components/business/analytics/StandardSmartAnalytics.vue')
// 第 117-B7 轮：视角胶囊条下线，视角选择并入工具栏的分组下拉（AnalyticsFilterBar）。
const SCOPE_BAR = read('../../components/business/analytics/AnalyticsFilterBar.vue')
const STRIP = read('../../components/business/analytics/AnalyticsMetricStrip.vue')
const RENDERER = read('../../components/business/analytics/BlueprintRenderer.vue')
const DONUT = read('../../components/business/analytics/widgets/BreakdownDonutWidget.vue')
const SERIES = read('../../components/business/analytics/widgets/MultiSeriesTrendWidget.vue')
const RANK = read('../../components/business/analytics/widgets/DimensionRankWidget.vue')
const EX_DRAWER = read('../../components/business/analytics/overlays/AnalyticsExceptionDrawer.vue')
const WORKSPACE = read('../../components/business/analytics/useAnalyticsWorkspace.ts')
const THEME = read('../dailyAffairs/chartTheme.ts')
const MGMT = read('./InvoiceManagement.vue')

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
// ① 视角栏清理
// ---------------------------------------------------------------------------

test('R117B3-1 一级胶囊过滤掉「历史记录」等非分析卡片', () => {
  const code = stripComments(SCOPE_BAR)
  // 必须有过滤函数，且按 key + label 双判据（后端 key 可能是 history / card:...-history）
  assert.match(code, /function isAnalyticCard/, '必须有 isAnalyticCard 过滤函数')
  assert.match(code, /NON_ANALYTIC_KEYS/, '必须有非分析卡片 key 白名单（反向排除）')
  assert.match(code, /历史记录/, '必须按 label 兜底排除（后端可能换 key）')
  // 一级与子分类都要过滤
  const hits = (code.match(/filter\(isAnalyticCard\)/g) || []).length
  assert.ok(hits >= 2, `一级与子分类都必须过滤，实际 ${hits} 处`)
})

test('R117B3-2 视角只有一条选择路径（第 117-B7 轮：分组下拉），不再有第二套下钻入口', () => {
  const code = stripComments(SCOPE_BAR)
  // B3 删掉的是「按分类下钻」这个**第二入口**；B7 把视角本身改成了一条分组下拉。
  // 因此这里断言的是「只有一套选择路径」，而不是「不许有下拉」。
  assert.ok(!/drillOptions|drillValue|onDrill/.test(code), '「按分类下钻」的数据与回调必须保持删除')
  assert.ok(!/按分类下钻/.test(code), '不得再有「按分类下钻」文案')
  assert.match(code, /group: card\.label/, '视角选择必须用分组表达层级（唯一路径）')
})

// ---------------------------------------------------------------------------
// ② 6:6 网格与对齐
// ---------------------------------------------------------------------------

test('R117B3-3 图表区统一 6:6（第 117-B7 轮：主区与次级合并成一张网格）', () => {
  const code = stripComments(RENDERER)
  // B7 把「主区 6:6 + 次级 6:6」合并为一张 6:6 网格（宽表单独占整行）。
  const grids = (code.match(/grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/g) || []).length
  assert.ok(grids >= 1, `必须有一张 6:6 图表网格，实际 ${grids} 处`)
  assert.ok(!/7fr 5fr/.test(code), '不得残留 7:5 比例')
  assert.ok((code.match(/gap:\s*12px/g) || []).length >= 1, '网格间距必须 12px')
})

test('R117B3-4 画布预留滚动条槽位，卡片右边界与画布内容区齐平', () => {
  assert.match(SHELL, /scrollbar-gutter:\s*stable/, '画布必须预留滚动条槽位')
  // 第 117-B4 轮起：指标区不再对自身用 scrollbar-gutter（它不是滚动容器，
  // 用该属性会在无滚动条时硬留白）；改为按父级实测的 --ssa-gutter 精确补偿。
  // 第 117-B7 轮：补偿从 .ms 上移到 .ssa__head（卡片区与工具栏共用同一口径）。
  assert.match(SHELL, /calc\(16px \+ var\(--ssa-gutter, 0px\)\)/, '顶部区右侧必须按实测 gutter 补偿')
  assert.doesNotMatch(stripComments(STRIP), /scrollbar-gutter/, '卡片区不得再用 scrollbar-gutter')
  assert.doesNotMatch(stripComments(STRIP), /padding-right:\s*calc/, '卡片区不再自己补偿 gutter（由父级统一给）')
})

test('R117B3-5 指标卡片 56px 双行：标签行 16px + 数值行 24px', () => {
  // 第 117-B5 轮：通栏 60px 条 → 4 张独立卡片。
  // 第 117-B6 轮：62px → 56px（44px 内容 + 6px×2 内边距刚好贴合，不再空一圈）。
  assert.match(STRIP, /height:\s*56px/, '每张卡片必须 56px')
  assert.match(STRIP, /\.ms__row--top\s*\{[\s\S]{0,80}height:\s*16px/, '标签行固定 16px')
  assert.match(STRIP, /\.ms__row--value\s*\{[\s\S]{0,80}height:\s*24px/, '数值行固定 24px')
  // 两行都不得换行（换行会把卡片撑破）
  assert.match(STRIP, /\.ms__row\s*\{[\s\S]{0,160}white-space:\s*nowrap/, '两行都必须禁止换行')
  // 数值必须加粗 + 等宽数字
  assert.match(STRIP, /\.ms__value\s*\{[\s\S]{0,200}font-weight:\s*600/, '主数值必须半粗')
  assert.match(STRIP, /\.ms__value\s*\{[\s\S]{0,240}tabular-nums/, '主数值必须等宽数字')
  // 第 117-B6 轮：标签行不再两端对齐，徽标移到数值行与主数值紧邻。
  //
  // 原断言要求「标签左、徽标右、两端撑开」，真机结果就是卡片中间一大片空白
  // （「卡片内部空洞」）。现在两行都 flex-start 聚在左侧。
  assert.match(STRIP, /\.ms__row\s*\{[\s\S]{0,160}justify-content:\s*flex-start/,
    '两行必须紧密左对齐（消除内部空洞）')
  assert.doesNotMatch(STRIP, /\.ms__row--top\s*\{[^}]*justify-content:\s*space-between/,
    '标签行不得再两端对齐')
})

// ---------------------------------------------------------------------------
// ③ 多色分类色板
// ---------------------------------------------------------------------------

test('R117B3-6 chartTheme 提供 8 色商务分类色板（低饱和、色相拉开）', () => {
  assert.match(THEME, /categorical:\s*string\[\]/, '必须声明 categorical 字段')
  assert.match(THEME, /export function categoricalColor/, '必须提供越界安全的取色函数')
  // 8 色齐备
  const block = THEME.slice(THEME.indexOf('categorical: ['), THEME.indexOf('],', THEME.indexOf('categorical: [')) + 2)
  const colors = block.match(/#[0-9a-fA-F]{6}/g) || []
  assert.equal(colors.length, 8, `分类色板必须 8 色，实际 ${colors.length}`)
  assert.equal(new Set(colors).size, 8, '分类色板不得有重复色')
  // 首色是品牌绿
  assert.equal(colors[0].toLowerCase(), '#07c05f', '首色必须是品牌绿')
  // 越界必须循环而不是返回 undefined
  assert.match(THEME, /% n\) \+ n\) % n/, '取色必须做越界循环')
})

test('R117B3-7 环形图与多序列图改用分类色板（不再单色阶深浅）', () => {
  for (const [name, src] of [['BreakdownDonutWidget', DONUT], ['MultiSeriesTrendWidget', SERIES]] as const) {
    assert.match(src, /categoricalColor/, `${name} 必须用 categoricalColor 取色`)
    assert.ok(!/withAlpha\(p\.brand/.test(stripComments(src)), `${name} 不得再用品牌色透明度分档`)
  }
  // 环形图扇区之间用画布色留缝（多色相邻靠缝隙切分，不靠描边色）
  assert.match(DONUT, /borderColor:\s*p\.canvas/, '扇区缝隙必须用画布色')
})

// ---------------------------------------------------------------------------
// ④ 文案无串味
// ---------------------------------------------------------------------------

test('R117B3-8 「不含电费」只在包含电费的视角出现', () => {
  // 后端对所有视角都下发同一个 exclude_top_option，前端必须按视角分类收紧
  assert.match(WORKSPACE, /const scopeCategories = computed/, '必须计算当前视角的分类集合')
  assert.match(WORKSPACE, /if \(!scopeCategories\.value\.has\(opt\.category\)\) return null/,
    '剔除分类不在本视角时必须隐藏开关')
})

test('R117B3-9 双轴图标题按计量语义映射，禁止写死「电量与均价」', () => {
  const code = stripComments(RENDERER)
  assert.ok(!/电量与均价/.test(code), '不得再写死「电量与均价」')
  assert.match(code, /dualAxisTitle/, '必须有 dualAxisTitle 映射')
  assert.match(code, /电量与金额/, '电费视角必须叫「电量与金额」')
  assert.match(code, /油量与金额/, '油费视角必须叫「油量与金额」')
  assert.match(code, /数量与金额/, '快递等计件分类必须叫「数量与金额」')
  // 右轴单位同源
  assert.match(code, /dualAxisUnit/, '右轴单位必须与标题同源')
  assert.match(code, /用电量/, '电费右轴必须是「用电量」')
  assert.match(code, /加油量/, '油费右轴必须是「加油量」')
})

test('R117B3-10 供应商排行重名时回退完整名称', () => {
  assert.match(RANK, /const nameCount = computed/, '必须统计简称出现次数')
  assert.match(RANK, /function displayName/, '必须有 displayName 消歧函数')
  const fn = RANK.slice(RANK.indexOf('function displayName'), RANK.indexOf('function displayName') + 400)
  assert.match(fn, /dup \? \(item\.name/, '重名时必须回退到完整名称')
  assert.match(RANK, /displayName\(item\)/, '模板必须用 displayName 渲染')
  // Hover 始终给完整名称
  assert.match(RANK, /:title="`\$\{item\.name\}/, 'Hover 必须显示完整名称')
})

// ---------------------------------------------------------------------------
// ⑤ 穿透 Bug
// ---------------------------------------------------------------------------

test('R117B3-11 月度突增：元信息写「视角 · 月份」，点击开明细抽屉', () => {
  assert.match(EX_DRAWER, /function isSpike/, '必须识别 monthly_spike')
  assert.match(EX_DRAWER, /function metaText/, '必须有元信息映射')
  const meta = EX_DRAWER.slice(EX_DRAWER.indexOf('function metaText'), EX_DRAWER.indexOf('function metaText') + 500)
  assert.match(meta, /scopeLabel/, '突增元信息必须带视角名')
  assert.match(meta, /item\.date/, '突增元信息必须带异常月份')
  assert.ok(!/未分类/.test(meta.split('return')[0]), '突增分支不得落进「未分类」')
  // 按钮文案区分
  assert.match(EX_DRAWER, /查看当月明细/, '突增项的按钮必须是「查看当月明细」')

  // 工作台：突增必须走明细抽屉，不走单文件详情
  assert.match(SHELL, /async function openSpikeMonth/, '必须有 openSpikeMonth')
  const handler = SHELL.slice(SHELL.indexOf('async function onHandleException'), SHELL.indexOf('async function openSpikeMonth'))
  assert.match(handler, /item\.kind === 'monthly_spike'/, '必须单独分流月度突增')
  assert.match(handler, /openSpikeMonth\(item\)/, '突增必须调用 openSpikeMonth')
  const spikeFn = SHELL.slice(SHELL.indexOf('async function openSpikeMonth'), SHELL.indexOf('async function onRegenerate'))
  assert.match(spikeFn, /ws\.toggleRow/, '必须复用 toggleRow 的懒加载通道')
  assert.match(spikeFn, /drillVisible\.value = true|drillVisible\.value = Boolean/, '必须打开明细抽屉')
})

test('R117B3-12 详情穿透必须带真实 extract_status（不得空串）', () => {
  const fn = MGMT.slice(MGMT.indexOf('function onAnalyticsOpenDetail'), MGMT.indexOf('function onAnalyticsOpenDetail') + 2400)
  // 优先回查列表真实行
  assert.match(fn, /invoiceRows\.value\.find/, '必须先按 knowledgeId 回查列表真实行')
  assert.match(fn, /r\.knowledgeId === record\.knowledge_id/, '回查键必须是 knowledgeId')
  // 兜底也不得是空串（空串会让 statusOf 落到 pending → 待提取）
  assert.ok(!/extractStatus:\s*''/.test(fn), '兜底状态不得为空串（会显示「待提取」）')
  assert.match(fn, /extractStatus:\s*'success'/, '兜底必须是 success（分析明细只出现在已提取记录上）')
})

test('R117B3-13 供应商穿透：先解析归属分类，解析不到改开明细抽屉', () => {
  assert.match(WORKSPACE, /async function resolveSellerCategory/, '必须有归属分类解析')
  assert.match(WORKSPACE, /async function openSellerDrill/, '必须有供应商明细抽屉兜底')
  const resolve = WORKSPACE.slice(WORKSPACE.indexOf('async function resolveSellerCategory'),
    WORKSPACE.indexOf('async function resolveSellerCategory') + 1400)
  assert.match(resolve, /cats\.size === 1/, '分类唯一才返回，跨分类必须返回 null')
  assert.match(resolve, /dimension: 'seller_name'/, '必须按 seller_name 维度取数')

  const handler = SHELL.slice(SHELL.indexOf('async function onDrillSeller'), SHELL.indexOf('async function onDrillSeller') + 1600)
  assert.match(handler, /activeCat/, '必须先判断是否已在具体子分类')
  assert.match(handler, /resolveSellerCategory/, '全局/整卡必须先解析归属分类')
  assert.match(handler, /openSellerDrill/, '解析不到必须改开明细抽屉（绝不跳空表）')
  // 第 117-B11 轮：drill 额外带 context（返回时恢复原视角）
  assert.match(handler, /emit\('drill', \{ seller, category: cat, context: currentContext\(\) \}\)/,
    '解析到分类必须带分类跳转（并附上下文快照）')
})

test('R117B3-14 页面穿透：先 switchCard 再覆盖子标签（不被默认值重置）', () => {
  const fn = MGMT.slice(MGMT.indexOf('function onAnalyticsDrill'), MGMT.indexOf('function onAnalyticsDrill') + 2600)
  // 必须走 switchCard（连带处理税率筛选/列重建等副作用）
  assert.match(fn, /switchCard\(cardKey\)/, '必须走 switchCard 而不是直接赋 activeCard')
  assert.ok(!/activeCard\.value = cardKey/.test(fn), '不得直接赋值 activeCard（会漏掉切卡副作用）')
  // 覆盖必须发生在 switchCard 之后
  const idxSwitch = fn.indexOf('switchCard(cardKey)')
  const idxSub = fn.indexOf('activeSubTab.value = payload.category')
  assert.ok(idxSwitch > 0 && idxSub > idxSwitch, '子标签覆盖必须放在 switchCard 之后（否则被默认值重置）')
  // 第 117-B12.2 轮：日期区间筛选已移除；供应商/关键词穿透清空所属期（否则被所属期挡住 → 空表）
  assert.match(fn, /periodMonth\.value = ''/, '供应商/关键词穿透必须清空所属期')
})

// ---------------------------------------------------------------------------
// ⑥ 零硬编码色值（延续既有铁律）
// ---------------------------------------------------------------------------

test('R117B3-15 全分析目录仍零硬编码色值', () => {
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
