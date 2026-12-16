// 第 117-B10 轮前端单测：终审收口 9 项的契约锁定。
//
// 覆盖：
//  ① 顶部「数据分析」卡数字与单位分离（单位走 12px 浅灰，与「张」「份」同款）；
//  ② 工具栏粒度改连体方框（radio-button outline）+ 无同比 + 无打印 + 只有生成报告；
//  ③ 同比开关在走势图卡片头（BlueprintRenderer），仍绑工作台状态；
//  ④ 报告弹窗按钮文案精确为「打印」「导出」；
//  ⑤ 双轴图数值标签分离（柱内 insideTop + 折线 top + hideOverlap）；
//  ⑥ 环形图：标签不截断 + 常显模式 + 取消内部滚动；
//  ⑦ 表格：取消内部垂直滚动 + 取消 sticky 表头；
//  ⑧ 卡片支持 auto-height；
//  ⑨ 分析目录零硬编码色值。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DIR = path.join(HERE, '../../components/business/analytics')

function read(rel: string): string {
  return fs.readFileSync(path.join(DIR, rel), 'utf8')
}

/** 去掉注释，只看真正生效的代码（注释里会解释「为什么移除」，那不算违规）。 */
function stripComments(src: string): string {
  return src.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

const MGMT = fs.readFileSync(path.join(HERE, 'InvoiceManagement.vue'), 'utf8')
const FILTER = read('AnalyticsFilterBar.vue')
const RENDERER = read('BlueprintRenderer.vue')
const CARD = read('AnalyticsCard.vue')
const PERIOD = read('widgets/PeriodCompareWidget.vue')
const DUAL = read('widgets/DualAxisMetricWidget.vue')
const DONUT = read('widgets/BreakdownDonutWidget.vue')
const TABLE = read('widgets/LinkedCompareTableWidget.vue')
const REPORT = read('overlays/AnalyticsReportDialog.vue')

// ---------------------------------------------------------------------------
// ① 顶部大卡单位
// ---------------------------------------------------------------------------

test('R117B10-1 数据分析卡：数字与单位分开（单位复用 12px 浅灰样式）', () => {
  // 数字与单位是两个独立状态：单位交给 .dash-kpi-card__num span 渲染，
  // 与「张」「份」完全同款（20px 品牌绿只给数字）。
  assert.match(MGMT, /const analyticsTotalNum = ref/, '必须有独立数字状态')
  assert.match(MGMT, /const analyticsTotalUnit = ref/, '必须有独立单位状态')
  assert.match(MGMT, /analyticsTotalUnit\.value = '万'/, '≥1 万时必须把「万」交给单位')
  assert.match(MGMT, /value: analyticsTotalNum\.value,\s*\n\s*unit: analyticsTotalUnit\.value/,
    '卡片构造必须分别传数字与单位')
  // 不得再把「万」拼进数字串（那会让整串都吃 20px 品牌绿）
  assert.ok(!/analyticsTotalNum\.value = `¥\$\{[^`]*\}万`/.test(MGMT),
    '数字串不得内含「万」')
})

// ---------------------------------------------------------------------------
// ② 工具栏
// ---------------------------------------------------------------------------

test('R117B10-2 粒度改连体方框（outline），与业务页子分类标签同款', () => {
  const code = stripComments(FILTER)
  assert.match(code, /variant="outline"[^>]*\n?\s*data-analytics-granularity|data-analytics-granularity/,
    '必须有粒度单选组')
  assert.match(code, /t-radio-group[\s\S]{0,200}variant="outline"/, '粒度必须用 outline（连体方框）')
  assert.ok(!/variant="default-filled"/.test(code), '不得再用灰底胶囊 default-filled')
  for (const g of ['按月', '按季', '半年', '按年']) {
    assert.ok(FILTER.includes(g), `粒度缺少：${g}`)
  }
})

test('R117B10-3 工具栏只剩 粒度 → 年份 → 视角 + 唯一「生成报告」', () => {
  const code = stripComments(FILTER)
  const iGran = code.indexOf('data-analytics-granularity')
  const iYear = code.indexOf('data-analytics-year')
  const iScope = code.indexOf('data-analytics-scope-select')
  assert.ok(iGran > 0 && iGran < iYear && iYear < iScope, '顺序必须是 粒度 → 年份 → 视角')
  // 同比与打印都已移出工具栏
  assert.ok(!code.includes('data-analytics-compare'), '工具栏不得再有同比开关')
  assert.ok(!code.includes('data-analytics-print'), '工具栏不得再有打印按钮')
  assert.ok(code.includes('data-analytics-report'), '必须保留生成报告')
  // §10：唯一实心绿
  assert.equal((code.match(/theme="primary"\s+variant="base"/g) || []).length, 1,
    '实心主按钮必须只有 1 个')
  assert.ok(!/t-button[^>]*variant="outline"/.test(code), '工具栏不得再有描边按钮')
})

// ---------------------------------------------------------------------------
// ③ 同比开关位置
// ---------------------------------------------------------------------------

test('R117B10-4 同比开关在走势图卡片右上角，仍绑工作台全局状态', () => {
  assert.match(RENDERER, /data-analytics-compare-toggle/, '卡片头必须有同比开关锚点')
  assert.match(RENDERER, /\(e: 'toggle-compare', value: boolean\): void/, '必须声明 toggle-compare')
  assert.match(RENDERER, /function onToggleCompare/, '必须有切换处理')
  // 与「数值」并排（同比在前）
  const iCmp = RENDERER.indexOf('data-analytics-compare-toggle')
  const iVal = RENDERER.indexOf('data-analytics-value-toggle')
  assert.ok(iCmp > 0 && iCmp < iVal, '同比开关必须在数值开关之前')
  // 工作台把事件接到 setComparePrevYear（控制灰柱 + 表格同期列）
  const SHELL = read('StandardSmartAnalytics.vue')
  assert.match(SHELL, /@toggle-compare="ws\.setComparePrevYear"/, '必须接回工作台全局状态')
})

// ---------------------------------------------------------------------------
// ④ 报告弹窗按钮文案
// ---------------------------------------------------------------------------

test('R117B10-5 报告弹窗按钮文案精确为「打印」「导出」', () => {
  assert.match(REPORT, /data-report-print[\s\S]{0,160}>\s*打印\s*</, '打印按钮文案必须是「打印」')
  assert.match(REPORT, /data-report-download[\s\S]{0,160}>\s*导出\s*</, '导出按钮文案必须是「导出」')
  assert.ok(!REPORT.includes('打印 / 另存为 PDF'), '不得再用「打印 / 另存为 PDF」')
  assert.ok(!REPORT.includes('导出 HTML 报告'), '不得再用「导出 HTML 报告」')
})

// ---------------------------------------------------------------------------
// ⑤ 双轴图数值标签
// ---------------------------------------------------------------------------

test('R117B10-6 双轴图：金额柱内顶部 + 折线点上方 + hideOverlap 兜底', () => {
  const code = stripComments(DUAL)
  assert.match(code, /position: 'insideTop'/, '金额标签必须放柱体内部靠顶')
  assert.match(code, /distance: 6/, '金额标签必须留 6px 内边距')
  assert.match(code, /position: 'top'/, '用量标签必须在折线点上方')
  assert.match(code, /distance: 10/, '用量标签必须抬高 10px 避开柱顶')
  assert.match(code, /textBorderWidth: 2/, '用量标签必须有 2px 画布色描边防穿透')
  assert.match(code, /labelLayout: \{ hideOverlap: true \}/, '必须有 hideOverlap 兜底')
  // 两个系列的 position 必须不同（都用 top 就是重叠根因）
  const inside = code.indexOf("position: 'insideTop'")
  const top = code.indexOf("position: 'top'")
  assert.ok(inside > 0 && top > inside, '两系列标签位置必须错开')
})

// ---------------------------------------------------------------------------
// ⑥ 环形图
// ---------------------------------------------------------------------------

test('R117B10-7 环形图：标签不截断 + 常显模式 + 无内部滚动', () => {
  const code = stripComments(DONUT)
  // 不截断
  assert.match(code, /overflow: 'none'/, '标签必须禁止截断')
  assert.match(code, /width: 132/, '标签必须给足 132px 宽度')
  // 标签显隐（第 117-B11 轮改为函数式：默认全显 + 焦点独显）
  assert.match(code, /alwaysLabel\?: boolean/, 'alwaysLabel 兼容位保留')
  assert.match(code, /activeIndex\.value < 0\) return true/, '无焦点时必须全显')
  assert.match(code, /idx === activeIndex\.value/, '有焦点时只显焦点项')
  assert.match(code, /if \(v <= 0\) return false/, '0 值扇区永不标')
  // 无内部滚动
  assert.ok(!/overflow-y: auto/.test(code), '图例列表不得再有内部滚动')
  assert.ok(!/mask-image/.test(code), '不得再用底部渐隐（已无滚动）')
})

// ---------------------------------------------------------------------------
// ⑦ 表格
// ---------------------------------------------------------------------------

test('R117B10-8 表格：取消内部垂直滚动 + 取消 sticky 表头', () => {
  const code = stripComments(TABLE)
  assert.match(code, /\.lt \{[\s\S]{0,260}overflow-x: auto/, '必须保留横向滚动')
  assert.match(code, /\.lt \{[\s\S]{0,300}overflow-y: visible/, '纵向不得内部滚动')
  assert.ok(!/\.lt \{[\s\S]{0,200}height: 100%/.test(code), '容器不得再固定 100% 高')
  assert.ok(!/\.t-table thead\)\s*\{\s*position:\s*sticky/.test(code), '表头不得再 sticky')
})

// ---------------------------------------------------------------------------
// ⑧ 卡片自适应高度
// ---------------------------------------------------------------------------

test('R117B10-9 卡片支持 auto-height（表格类不再卡片内滚）', () => {
  const code = stripComments(CARD)
  assert.match(code, /autoHeight\?: boolean/, '必须支持 autoHeight')
  assert.match(code, /ac__body--auto/, '必须有自适应高度类')
  assert.match(code, /props\.autoHeight \? undefined : \{ height/, '自适应时不写内联高度')
  // 宽表卡在表格视图开启自适应
  assert.match(RENDERER, /:auto-height="wideAutoHeight"/, '宽表卡必须接自适应开关')
  assert.match(RENDERER, /singleSplitView\.value \|\| wideView\.value === 'table'/,
    '单分类与表格视图都必须自适应')
})

// ---------------------------------------------------------------------------
// ⑨ 零硬编码色值
// ---------------------------------------------------------------------------

test('R117B10-10 分析目录零硬编码色值', () => {
  const HEX = /#[0-9a-fA-F]{3,8}\b/g
  function collect(dir: string): string[] {
    const out: string[] = []
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name)
      const st = fs.statSync(p)
      if (st.isDirectory()) out.push(...collect(p))
      else if (/\.(vue|ts)$/.test(name)) out.push(fs.readFileSync(p, 'utf8'))
    }
    return out
  }
  for (const src of collect(DIR)) {
    // 打印稿纸面墨色（analyticsExport.ts 的 PRINT_INK）是导出 HTML 专用常量，豁免
    const code = src.replace(/const PRINT_INK = \{[\s\S]*?\} as const/, 'const PRINT_INK = {} as const')
    const m = code.match(HEX)
    assert.ok(!m, `分析目录不得硬编码色值：${m ? m.slice(0, 4).join(',') : ''}`)
  }
})

// ---------------------------------------------------------------------------
// ⑩ 折叠交互与工具栏高度（第 117-B10 轮补验项）
// ---------------------------------------------------------------------------

test('R117B10-11 表格变高后折叠交互仍保留（收/展用 max-height，非 v-if）', () => {
  const SHELL = read('StandardSmartAnalytics.vue')
  // 折叠必须是过渡而不是卸载：卸载会丢下拉展开态并触发重算
  assert.match(SHELL, /max-height:\s*110px/, '折叠头部必须有 max-height 上限')
  assert.match(SHELL, /is-tucked/, '必须有收起态类')
  assert.match(SHELL, /max-height:\s*0/, '收起态必须把 max-height 归 0')
  assert.ok(!/v-if="!headTucked"/.test(stripComments(SHELL)), '不得用 v-if 卸载折叠区')
  // 余量判据与 wheel 兜底（防死锁）必须仍在
  assert.match(SHELL, /function onCanvasWheel/, '必须有 wheel 兜底')
})

test('R117B10-12 粒度组与年份/视角下拉同尺寸（24px 小号）', () => {
  const code = stripComments(FILTER)
  // 三者在模板里都必须是 size="small"，否则高度不一致
  assert.match(code, /variant="outline"\s+size="small"[\s\S]{0,120}data-analytics-granularity|data-analytics-granularity[\s\S]{0,120}size="small"/,
    '粒度组必须 size=small')
  const yearBlock = code.slice(code.indexOf('data-analytics-year') - 200, code.indexOf('data-analytics-year') + 20)
  assert.match(yearBlock, /size="small"/, '年份下拉必须 size=small')
  const scopeBlock = code.slice(code.indexOf('data-analytics-scope-select') - 200, code.indexOf('data-analytics-scope-select') + 30)
  assert.match(scopeBlock, /size="small"/, '视角下拉必须 size=small')
})
