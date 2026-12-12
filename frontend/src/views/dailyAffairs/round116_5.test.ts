// 第 116.5 轮前端契约单测（深度修复 + 分类驱动动态视图）。
//
// 覆盖：
//   ① 历史卡三态语义色（红 > 黄 > 绿 优先级）
//   ② 历史来源下拉动态含自定义分类（不再只看当前列表）
//   ③ StandardChartCard 覆盖式 Loading 不卸载插槽（P0 白屏根因）
//   ④ 4 种分类驱动视图 + 全文无「专项对比分析」
//   ⑤ 异常 KPI 卡文案不重复
//   ⑥ 零硬编码色值（延续锁定）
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

function stripComments(src: string): string {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')
}

// ---------------------------------------------------------------------------
// ① 历史卡三态色
// ---------------------------------------------------------------------------

test('R116_5-1 历史卡三态语义色且严格优先级（红 > 黄 > 绿）', () => {
  assert.match(MGMT, /historyTone/, '必须有历史卡语义色判定')
  // 三元链顺序：failed 先判红，其次 running 判黄，最后绿
  const idxErr = MGMT.indexOf('is-error-surface')
  const idxWarn = MGMT.indexOf('is-warn-surface')
  const idxOk = MGMT.indexOf('is-ok-surface')
  assert.ok(idxErr > 0 && idxWarn > 0 && idxOk > 0, '三种色类都必须存在')
  assert.ok(idxErr < idxWarn && idxWarn < idxOk, '判定顺序必须是 红 → 黄 → 绿')
  assert.match(MGMT, /failed > 0/, '红色条件必须是「有失败」')
  assert.match(MGMT, /runningCount > 0/, '黄色条件必须是「有在途任务」')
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
  // 第 116.5 轮实现：复用既有的 `invoiceCategoryOptions`（与详情抽屉
  // 「归属分类」下拉同源，由 loadInvoiceCategoryOptions 从
  // listFleetCategories({scope:'invoice'}) 加载），而不是另起一份字典。
  assert.match(HIST, /invoiceCategoryOptions/, '必须复用分类字典')
  assert.match(HIST, /listFleetCategories\(\{\s*scope:\s*'invoice'/, '必须拉 invoice 全部分类')
  // 并集：字典 ∪ 当前列表实际出现的 docType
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
  // 插槽必须在 loading 之外（不能包在 v-if 分支里）
  const slotIdx = code.indexOf('<slot />')
  assert.ok(slotIdx > 0, '必须有默认插槽')
  // 检查插槽所在的 chart 容器没有 v-if
  const before = code.slice(Math.max(0, slotIdx - 260), slotIdx)
  assert.ok(!/v-if|v-else/.test(before), '插槽容器不得带 v-if/v-else（否则会被卸载）')
  assert.match(code, /sa-chart-card__overlay/, '必须有覆盖式遮罩类')
  assert.match(CHART_CARD, /position:\s*absolute/, '遮罩必须绝对定位覆盖')
})

// ---------------------------------------------------------------------------
// ④ 分类驱动视图
// ---------------------------------------------------------------------------

test('R116_5-7 全文不存在「专项对比分析」', () => {
  assert.ok(!PANEL.includes('专项对比分析'), '必须已移除「专项对比分析」标题')
})

test('R116_5-8 四种视图模式齐备', () => {
  assert.match(PANEL, /type ViewMode = 'all' \| 'multi' \| 'toll' \| 'single'/, '必须定义 4 种模式')
  assert.match(PANEL, /const viewMode = computed/, '必须有 viewMode 计算')
})

test('R116_5-9 各模式对应图表区块存在', () => {
  assert.match(PANEL, /data-ia-tax-chart/, 'all 场景需税率图')
  assert.match(PANEL, /data-ia-subcat-chart/, 'multi 场景需子分类月度图')
  assert.match(PANEL, /data-ia-plate-chart/, 'toll 场景需车牌月度图')
  assert.match(PANEL, /data-ia-quarter-chart/, 'single 场景需季度对比图')
})

test('R116_5-10 通行费场景优先于多子分类判定', () => {
  assert.match(PANEL, /TOLL_CATEGORY/, '必须有通行费分类常量')
  const tollIdx = PANEL.indexOf("if (asCard.cardLabel === TOLL_CATEGORY) return 'toll'")
  const multiIdx = PANEL.indexOf("return 'multi'")
  assert.ok(tollIdx > 0 && multiIdx > tollIdx, 'toll 判定必须在 multi 之前')
})

test('R116_5-11 分类下拉按卡片分组', () => {
  assert.match(PANEL, /categoryGroups/, '必须有分组数据')
  assert.match(PANEL, /t-option-group/, '必须用分组下拉')
})

test('R116_5-12 单分类场景不再渲染 100% 单色环', () => {
  // 环形只在 all/multi 渲染（单分类/通行费场景改渲染税率或车牌排行）
  assert.match(PANEL, /if \(viewMode\.value === 'all' \|\| viewMode\.value === 'multi'\) renderCategory\(\)/,
    '环形图只在 all/multi 渲染')
  // 单分类场景改为渲染税率构成
  assert.match(PANEL, /renderTaxInline\(\)/, 'single 场景必须有独立税率渲染')
})

// ---------------------------------------------------------------------------
// ⑤ 异常卡文案不重复
// ---------------------------------------------------------------------------

test('R116_5-13 异常 KPI 卡不重复打印 sub', () => {
  assert.match(KPI_CARD, /hasBadges/, '必须有 hasBadges 判据')
  // 底部 sub 与徽标区必须用同一判据
  assert.match(KPI_CARD, /v-if="sub && hasBadges"/, '底部 sub 必须用 hasBadges')
  const badgesCond = KPI_CARD.match(/const hasBadges = computed\(\s*\(\) => ([^)]+)\)/s)
  assert.ok(badgesCond, 'hasBadges 必须可解析')
  assert.match(badgesCond![1], /mom !== null/, 'hasBadges 必须排除 mom===null')
})

// ---------------------------------------------------------------------------
// ⑥ 其余打磨与零硬编码
// ---------------------------------------------------------------------------

test('R116_5-14 快捷时间切换回显日期框', () => {
  assert.match(PANEL, /onRangeChange[\s\S]{0,200}customRange\.value = resolveRange\(\)/,
    '快捷切换必须回显日期')
})

test('R116_5-15 色阶按金额降序分配', () => {
  assert.match(PANEL, /按总金额降序|sort\(\(a, b\) => b\[1\] - a\[1\]\)/, '必须按金额降序排序')
})

test('R116_5-16 面板零硬编码色值', () => {
  const code = stripComments(PANEL)
  const hex = code.match(/#[0-9a-fA-F]{6}\b/g) || []
  assert.equal(hex.length, 0, `不得硬编码色值，发现 ${hex.join(',')}`)
})

test('R116_5-17 分析面板有独立滚动容器', () => {
  assert.match(PANEL, /data-ia-scroll/, '必须有滚动容器锚点')
  assert.match(PANEL, /\.ia-scroll\s*\{[\s\S]{0,300}overflow-y:\s*auto/, '滚动容器必须 overflow-y:auto')
  assert.match(PANEL, /\.ia-scroll\s*\{[\s\S]{0,300}min-height:\s*0/, '必须有 min-height:0（flex 收缩前提）')
})

test('R116_5-18 历史页挂载同源状态条', () => {
  assert.match(HIST, /StandardParseStatusBar/, '历史页必须挂状态条')
  assert.match(HIST, /data-hist-status-bar/, '必须有状态条锚点')
  assert.match(HIST, /runningFiles/, '状态条数据必须来自共享轮询')
})

test('R116_5-19 图表实例失效时自动重建', () => {
  assert.match(PANEL, /function ensureChart/, '必须有 ensureChart')
  assert.match(PANEL, /isDisposed\(\)/, '必须检查 isDisposed')
  assert.match(PANEL, /getDom\(\) !== el/, '必须检查 DOM 是否更换')
})
