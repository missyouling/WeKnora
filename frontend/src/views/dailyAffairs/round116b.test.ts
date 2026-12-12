// 第 116-B 轮前端契约单测（分析面板下半段）。
//
// 覆盖：
//   ① 供应商 Top 10 + CR5 渲染与穿透
//   ② 专项对比 3 Tab（税率结构 / 车牌通行费 / 分类月度走势）与胶囊切换
//   ③ 异常待办 4 分类 Tab 过滤 + KPI 锚点滚动 + 查看处理穿透
//   ④ Excel 多 Sheet 导出构造与零 NaN 兜底
//   ⑤ 零硬编码色值（延续 116-A 锁）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const PANEL = read('./InvoiceAnalyticsPanel.vue')
const MGMT = read('./InvoiceManagement.vue')
const EXPORT = read('./invoiceAnalyticsExport.ts')

/** 剥离三种注释（HTML / 块 / 行）后返回代码体。 */
function stripComments(src: string): string {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')
}

// ---------------------------------------------------------------------------
// ① 供应商 Top 10 + CR5
// ---------------------------------------------------------------------------

test('R116B-1 供应商排行渲染 Top10 + CR5 徽标', () => {
  assert.match(PANEL, /sellers_top10|sellersTop/, '必须使用 sellers_top10 数据')
  assert.match(PANEL, /cr5/i, '必须展示 CR5')
  assert.match(PANEL, /CR5/, '文案必须含 CR5')
})

test('R116B-2 供应商行含排名/简称/进度条/金额/占比/张数', () => {
  assert.match(PANEL, /sa-seller-row|seller-row/, '必须有供应商行容器')
  assert.match(PANEL, /sa-seller-bar|seller-bar/, '必须有水平进度条')
  // 金额与占比、张数都要出现
  assert.match(PANEL, /张/, '必须显示张数')
  assert.match(PANEL, /tabindex|@click/, '供应商行必须可点击')
})

test('R116B-3 点击供应商穿透带出搜索关键词', () => {
  assert.match(PANEL, /emit\('drill'/, '必须 emit drill')
  assert.match(PANEL, /seller/, 'drill payload 必须含 seller 维度')
  assert.match(MGMT, /seller/, '页面必须处理 seller 穿透')
})

// ---------------------------------------------------------------------------
// ② 专项对比 3 Tab
// ---------------------------------------------------------------------------

test('R116B-4 专项区块已改为分类驱动动态视图（第 116.5 轮）', () => {
  // 旧断言要求固定 3 个 Tab；本轮按指令移除「专项对比分析」，
  // 改为由顶部分类下拉驱动的 4 种视图，同样覆盖税率/车牌/分类月度三类图表。
  assert.ok(!PANEL.includes('专项对比分析'), '不得再有「专项对比分析」标题')
  assert.match(PANEL, /viewMode/, '必须有视图模式判定')
  assert.match(PANEL, /全局税率结构分布/, '必须有税率视图')
  assert.match(PANEL, /各车牌月度通行费走势对比/, '必须有车牌月度视图')
  assert.match(PANEL, /各子分类月度走势对比/, '必须有子分类月度视图')
})

test('R116B-5 税率结构 Tab 用 tax_rates 且 Tooltip 含价税合计', () => {
  assert.match(PANEL, /tax_rates|taxRates/, '必须用 tax_rates 数据')
  assert.match(PANEL, /价税合计/, 'Tooltip 必须展示价税合计')
})

test('R116B-6 车牌 Tab 含年度排行 / 月度走势对比二级切换', () => {
  assert.match(PANEL, /年度排行/, '必须有年度排行')
  assert.match(PANEL, /月度走势对比/, '必须有月度走势对比')
  assert.match(PANEL, /plates\.monthly|plateMonthly/, '月度对比必须用 plates.monthly')
})

test('R116B-7 车牌月度对比支持勾选胶囊且默认 Top5', () => {
  assert.match(PANEL, /selectedPlates|plateSelected/, '必须有车牌勾选状态')
  assert.match(PANEL, /slice\(0, 5\)|slice\(0,5\)/, '默认勾选 Top 5')
})

test('R116B-8 分类月度走势改由卡片子分类胶囊驱动', () => {
  // 第 116.5 轮：固定预设（能耗四类 / 油费 vs 通行费）随 3 Tab 一并移除，
  // 改为「选中某卡片后，其下全部子分类自动成为胶囊」——更动态、无死预设。
  assert.match(PANEL, /category_monthly|categoryMonthly/, '必须用 category_monthly 数据')
  assert.match(PANEL, /data-ia-subcat-chip/, '必须有子分类勾选胶囊')
  assert.match(PANEL, /activeCardGroup/, '胶囊集合必须来自当前卡片的子分类')
})

// ---------------------------------------------------------------------------
// ③ 异常待办
// ---------------------------------------------------------------------------

test('R116B-9 异常清单含 4 分类 Tab + 数量角标', () => {
  assert.match(PANEL, /全部异常/, '必须有全部异常')
  assert.match(PANEL, /提取异常/, '必须有提取异常')
  assert.match(PANEL, /疑似重复/, '必须有疑似重复')
  assert.match(PANEL, /字段缺失/, '必须有字段缺失')
  assert.match(PANEL, /月度突增/, '必须有月度突增')
})

test('R116B-10 异常表列完整（文件名/票号/分类/类型/说明/日期/操作）', () => {
  for (const col of ['文件名', '发票号码', '归属分类', '异常类型', '异常说明', '日期', '操作']) {
    assert.ok(PANEL.includes(col), `异常表必须有「${col}」列`)
  }
  assert.match(PANEL, /查看处理/, '必须有「查看处理」按钮')
})

test('R116B-11 异常 0 条时显示克制冷淡空态', () => {
  assert.match(PANEL, /数据完整/, '必须有「数据完整」空态文案')
})

test('R116B-12 顶部异常 KPI 点击平滑滚动到异常区', () => {
  assert.match(PANEL, /scrollIntoView/, '必须用 scrollIntoView')
  assert.match(PANEL, /behavior:\s*'smooth'/, '必须 smooth 滚动')
  assert.match(PANEL, /exceptionsSectionRef|exceptionRef|data-ia-exceptions/, '必须有异常区锚点')
})

test('R116B-13 查看处理穿透：提取异常走历史记录，其余走分类列表', () => {
  assert.match(PANEL, /extract_failed/, '必须区分 extract_failed')
  assert.match(PANEL, /history/, '提取异常必须能跳历史记录')
  assert.match(MGMT, /history|HISTORY_CARD_KEY/, '页面必须支持跳历史记录')
})

// ---------------------------------------------------------------------------
// ④ Excel 导出
// ---------------------------------------------------------------------------

test('R116B-14 导出使用既有 XLSX 库，不新增重型依赖', () => {
  // 导出逻辑在独立文件 invoiceAnalyticsExport.ts，面板只调用它
  assert.match(EXPORT, /from 'xlsx'/, '必须复用既有 xlsx 库')
  assert.match(PANEL, /exportAnalyticsExcel/, '面板必须调用导出工具')
  assert.ok(!/exceljs|sheetjs-style/.test(EXPORT + PANEL), '不得引入新重型依赖')
})

test('R116B-15 导出含 6 个 Sheet', () => {
  for (const sheet of ['概览KPI', '月度支出趋势', '分类费用汇总', '供应商Top10', '车牌通行费汇总', '异常待办清单']) {
    assert.ok(EXPORT.includes(sheet), `导出必须有「${sheet}」Sheet`)
  }
})

test('R116B-16 导出数值零 NaN/undefined 兜底', () => {
  const code = stripComments(EXPORT)
  assert.match(code, /Number\.isFinite/, '必须有数值兜底函数')
  assert.match(code, /function num\(/, '必须有 num() 兜底')
})

// ---------------------------------------------------------------------------
// ⑤ 配色与结构约束（延续 116-A）
// ---------------------------------------------------------------------------

test('R116B-17 面板仍零硬编码色值', () => {
  const code = stripComments(PANEL)
  const hex = code.match(/#[0-9a-fA-F]{6}\b/g) || []
  assert.equal(hex.length, 0, `不得硬编码色值，发现 ${hex.join(',')}`)
})

test('R116B-18 新图表全部走 StandardChartCard', () => {
  const cards = (PANEL.match(/<StandardChartCard/g) || []).length
  assert.ok(cards >= 4, `应有 ≥4 个图表卡（月度+环形+供应商+专项），实际 ${cards}`)
})

test('R116B-19 中台组件仍从标准入口导入', () => {
  assert.match(PANEL, /from '@\/components\/business\/standard'/, '必须从标准入口导入')
})
