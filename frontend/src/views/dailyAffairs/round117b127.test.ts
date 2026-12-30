// 第 117-B12.7 轮前端契约单测：年度累计支出对比（YTD）与双轴图全面下线。
//
// 覆盖：
//   ① CumulativeCompareWidget 存在且锚点 / 双折线 / 渐变面积 / null 截断 / Tooltip 契约；
//   ② 视觉与交互：数值开关默认关闭、Tooltip 精确金额 + 去年累计 + 超支/节省箭头语义；
//   ③ 蓝图渲染器与分发器只认 cumulative_compare，不再出现任何用量/电量图表；
//   ④ 报告弹窗与导出：新图可入选/预览/导出，旧 dual / 用量列彻底移除；
//   ⑤ 零硬编码色值、零「用量与金额 / 电量与金额 / kWh / 吨」残留。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(path.join(HERE, rel), 'utf8')
const DIR = path.resolve(HERE, '../../components/business/analytics')

const CUM = read('../../components/business/analytics/widgets/CumulativeCompareWidget.vue')
const RENDERER = read('../../components/business/analytics/BlueprintRenderer.vue')
const HOST = read('../../components/business/analytics/AnalyticsWidgetHost.vue')
const GUARDS = read('../../components/business/analytics/widgetGuards.ts')
const REPORT = read('../../components/business/analytics/overlays/AnalyticsReportDialog.vue')
const EXPORT = read('../../components/business/analytics/analyticsExport.ts')
const API_TYPES = read('../../api/invoice-analytics.ts')

function stripComments(src: string): string {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
}

function collect(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) collect(full, out)
    else if (/\.(vue|ts)$/.test(name)) out.push(full)
  }
  return out
}

test('R117B127-1 年度累计组件：锚点 / 双折线 / 渐变面积 / 未来空期断开', () => {
  const code = stripComments(CUM)
  assert.match(CUM, /data-cumulative-compare-chart/, '必须有图表锚点')
  assert.match(code, /name: '本年累计'/, '必须有本年累计折线')
  assert.match(code, /name: '去年同期累计'/, '必须有去年同期累计折线')
  assert.match(code, /connectNulls: false/, '本年累计未来空期必须断开不连线')
  assert.match(code, /type: 'dashed'/, '去年同期累计必须是浅灰虚线')
  assert.match(code, /areaStyle: \{/, '本年累计必须有面积填充')
  assert.match(code, /colorStops: \[/, '面积必须是纵向渐变')
  assert.match(code, /withAlpha\(p\.brand/, '渐变颜色必须取 chartTheme 令牌')
  // 无去年同期数据时不渲染灰线
  assert.match(code, /if \(hasPrev\.value\)/, '无去年同期数据不得渲染灰线干扰主线')
})

test('R117B127-2 Tooltip：按所属期累计、精确金额 + 万元简写、超支/节省箭头语义', () => {
  const code = stripComments(CUM)
  assert.match(code, /axisPointer: \{ type: 'line' \}/, 'axisPointer 必须为 line')
  assert.ok(!/type:\s*'cross'/.test(code), '严禁 cross 十字线')
  assert.match(code, /confine: true/, 'Tooltip 必须 confine')
  assert.match(code, /截至该期本年累计：¥\$\{fmtExact\(cur\)\} 元/, '必须展示截至该期本年累计精确金额')
  assert.match(code, /去年同期累计：¥\$\{fmtExact\(prevVal\)\} 元/, '必须展示去年同期累计精确金额')
  assert.match(code, /fmtWan\(/, '必须含万元简写')
  assert.match(code, /const verb = up \? '超支' : '节省'/, '必须区分超支/节省')
  assert.match(code, /const arrow = up \? '↑' : '↓'/, '必须带上/下箭头')
  assert.match(code, /累计变化：\$\{arrow\} \$\{verb\}/, '累计变化行格式')
  assert.match(code, /Math\.abs\(pv\)\.toFixed\(1\)/, '累计同比保留 1 位小数')
  // 空值归一：NaN 输入必须归 null（toSeries），Tooltip 不对 null 做除法
  assert.match(code, /Number\.isNaN\(Number\(v\)\) \? null : Number\(v\)/, '非法数值必须归一为 null')
  assert.match(code, /截至该期本年累计：--/, '未来空期 Tooltip 优雅降级为 --')
  assert.match(code, /showValueLabel\?: boolean/, '数值开关 prop')
  assert.match(code, /showValueLabel:\s*false/, '数值开关默认关闭')
  assert.match(code, /labelLayout: \{ hideOverlap: true \}/, '数值标签必须有 hideOverlap 防重叠')
  assert.match(code, /axisMoney\(v\)/, '节点标签用 68.2万 简洁金额')
})

test('R117B127-3 渲染器/分发器：只认 cumulative_compare，标题副标题定版，旧双轴消失', () => {
  const code = stripComments(RENDERER)
  assert.match(RENDERER, /CumulativeCompareWidget/, '渲染器必须引入年度累计组件')
  assert.match(RENDERER, /type === 'cumulative_compare'/, '渲染器必须按新类型渲染')
  assert.match(RENDERER, /年度累计支出对比/, '标题必须是年度累计支出对比')
  assert.match(RENDERER, /元 · 实线本年累计 \/ 灰虚线去年同期 · 按所属期/, '副标题文案必须定版')
  assert.match(RENDERER, /data-analytics-cumulative-value-toggle/, '右上角数值开关锚点')
  assert.match(RENDERER, /const showCumulativeValueLabel = ref\(false\)/, '数值开关默认关闭')
  for (const banned of ['dual_axis_metric', 'DualAxisMetricWidget', 'dualAxisTitle', 'dualAxisUnit',
    '电量与金额', '用量与金额', '用量与均价', '电量与均价', 'kWh']) {
    assert.ok(!code.includes(banned), `渲染器不得残留 ${banned}`)
  }
  // Host 分发器同步替换
  assert.match(HOST, /CumulativeCompareWidget/, 'Host 必须渲染年度累计组件')
  assert.ok(!/dual_axis_metric|DualAxisMetricWidget|rightMetric/.test(HOST), 'Host 不得残留双轴分支')
  // 空态判据按 cum_current
  assert.match(GUARDS, /case 'cumulative_compare':[\s\S]{0,80}cum_current/, '空态必须按 cum_current 判定')
})

test('R117B127-4 报告与导出：新图可入选/预览，旧用量列与双轴分支彻底移除', () => {
  assert.match(REPORT, /cumulative: '年度累计支出对比'/, '报告选图/移除文案必须识别年度累计支出对比')
  assert.ok(!REPORT.includes("dual: '用量与金额'"), '报告不得残留旧双轴文案')
  const exportCode = stripComments(EXPORT)
  assert.ok(!/dual_axis_metric/.test(exportCode), '导出不得保留双轴分支')
  assert.ok(!/hasQty|avg_unit_price|quantity/.test(exportCode), '导出不得保留用量/均价列')
  assert.match(exportCode, /case 'cumulative_compare'/, '导出必须支持年度累计支出对比')
  assert.match(exportCode, /本年累计（元）/, '导出必须含本年累计列')
  assert.match(exportCode, /累计同比/, '导出必须含累计同比列')
})

test('R117B127-5 整个分析目录与类型定义不再出现任何用量/电量双轴图表', () => {
  for (const p of collect(DIR).concat([path.join(HERE, '../../api/invoice-analytics.ts')])) {
    const src = readFileSync(p, 'utf8')
    const code = stripComments(src)
    for (const banned of ['dual_axis_metric', 'DualAxisMetricWidget', '电量与金额', '用量与金额', '用量与均价', '电量与均价']) {
      assert.ok(!code.includes(banned), `${path.basename(p)} 不得残留 ${banned}`)
    }
  }
  // 类型定义包含新类型；旧原型字段移除
  assert.ok(API_TYPES.includes('cumulative_compare'), 'BlueprintWidgetType 必须包含 cumulative_compare')
  assert.ok(API_TYPES.includes('cum_current?: (number | null)[]'), 'WidgetData 必须声明 cum_current')
  assert.ok(!API_TYPES.includes('quantity?: number[]'), 'WidgetData 不得保留 quantity')
  assert.ok(!API_TYPES.includes('DualAxisSpec'), '不得保留 DualAxisSpec')
})

test('R117B127-6 零硬编码色值（颜色全部来自 chartPalette 令牌）', () => {
  const styleStart = CUM.indexOf('<style')
  const styleBlock = styleStart >= 0 ? CUM.slice(styleStart) : ''
  assert.equal(/#[0-9a-fA-F]{6}\b/.test(styleBlock), false, '组件样式不得出现硬编码色值')
  const script = stripComments(CUM)
  assert.equal(/#[0-9a-fA-F]{6}\b/.test(script.replace(/\/\*[\s\S]*?\*\//g, '')), false,
    '组件脚本不得出现硬编码色值')
  assert.match(CUM, /const p = chartPalette\(\)/, '必须从 chartTheme.ts 取色')
})
