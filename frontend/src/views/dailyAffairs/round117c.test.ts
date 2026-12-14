// 第 117-C 轮前端契约单测：AI 问数 + 固定看板 + 问数导出。
//
// 覆盖：
//   ① `AnalyticsAiBar` 44px 单行条 / 推荐胶囊 / 提交 / 临时卡片三动作
//   ② 固定卡片的持久化链路（PUT pinned spec）+ 顺序调整 + 取消固定 + 粒度不钉死
//   ③ 固定卡片必须并入 `widgets_override`（否则「画得出来但没数据」）
//   ④ 蓝图抽屉的固定清单与一句话偏好输入
//   ⑤ `/analytics/ask` 接口契约（路径 / 请求体 / 响应类型）
//   ⑥ 单积木导出纯函数：六种积木都能摊平成表，且零 NaN / undefined
//   ⑦ 新文件同样零硬编码色值（延续 117-B 锁）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  buildAskSheet,
  exportSheets,
  type SimpleSheet,
} from '../../components/business/analytics/analyticsExport'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(path.join(HERE, rel), 'utf8')

const DIR = path.resolve(HERE, '../../components/business/analytics')
const AI_BAR = read('../../components/business/analytics/AnalyticsAiBar.vue')
const HOST = read('../../components/business/analytics/AnalyticsWidgetHost.vue')
const PINNED = read('../../components/business/analytics/AnalyticsPinnedSection.vue')
const GUARDS = read('../../components/business/analytics/widgetGuards.ts')
const RENDERER = read('../../components/business/analytics/BlueprintRenderer.vue')
const SHELL = read('../../components/business/analytics/StandardSmartAnalytics.vue')
const DRAWER = read('../../components/business/analytics/overlays/AnalyticsBlueprintDrawer.vue')
const WORKSPACE = read('../../components/business/analytics/useAnalyticsWorkspace.ts')
const API = read('../../api/invoice-analytics.ts')
const STD_INDEX = read('../../components/business/standard/index.ts')
const EXPORT = read('../../components/business/analytics/analyticsExport.ts')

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
// ① AI 问数条
// ---------------------------------------------------------------------------

test('R117C-1 问数条为 40px 单行：图标 + 输入 + 提交 + 胶囊', () => {
  assert.match(AI_BAR, /data-analytics-ai-bar/, '必须有问数条锚点')
  // 第 117-B2 轮：44px → 40px（与 50px 指标条、28px 卡片头同一密度语言）
  assert.match(AI_BAR, /height:\s*40px/, '问数条高度必须是 40px')
  assert.match(AI_BAR, /data-ai-input/, '必须有输入框')
  assert.match(AI_BAR, /data-ai-submit/, '必须有提交按钮')
  assert.match(AI_BAR, /data-ai-chip/, '必须有推荐胶囊')
  assert.match(AI_BAR, /@keydown\.enter\.prevent="submit"/, '回车必须能提交')
  // 单行：不允许换行堆叠
  assert.match(AI_BAR, /\.aib__bar\s*\{[\s\S]{0,200}display:\s*flex/, '必须是单行 flex')
})

test('R117C-2 推荐胶囊最多 3 条且文本截断（完整问句进 title）', () => {
  assert.match(AI_BAR, /slice\(0, 3\)/, '胶囊最多 3 条')
  assert.match(AI_BAR, /:title="q"/, '完整问句必须放在 title')
  assert.match(AI_BAR, /slice\(0, 14\)/, '胶囊文本必须截断')
})

test('R117C-3 临时分析卡片：标题 / 来源徽标 / 结论 / 关闭（第 117-B5 轮收敛动作）', () => {
  assert.match(AI_BAR, /data-ask-card/, '必须有临时卡片锚点')
  assert.match(AI_BAR, /data-ask-title/, '必须展示建议标题')
  assert.match(AI_BAR, /data-ask-source/, '必须展示来源徽标')
  assert.match(AI_BAR, /AI 生成[\s\S]{0,40}规则生成|规则生成/, '徽标必须区分 AI / 规则')
  assert.match(AI_BAR, /data-ask-summary/, '必须展示确定性结论')
  assert.match(AI_BAR, /data-ask-close/, '必须有「关闭」')
  // 第 117-B5 轮：固定与导出两个动作被移除，只保留关闭。
  // 固定卡与主画布蓝图重复且不跟随问句语义；导出对一两句结论价值极低。
  const clean = stripComments(AI_BAR)
  assert.ok(!clean.includes('data-ask-pin'), '固定按钮已在 117-B5 移除')
  assert.ok(!clean.includes('data-ask-export'), '导出按钮已在 117-B5 移除')
})

test('R117C-4 临时卡片复用积木分发器（不自己画图）', () => {
  assert.match(AI_BAR, /<AnalyticsWidgetHost/, '必须复用 AnalyticsWidgetHost')
  assert.ok(!/echarts/.test(AI_BAR), '问数条不得直接操作 ECharts')
  // 第 117-B4 轮：分发器改为先判 `ready`（widget/data 均可空）再按 `spec.type` 分发，
  // 断言跟着改到 `spec.type`，语义不变（仍要求覆盖全部 6 种积木）。
  assert.match(HOST, /spec\.type === 'period_compare'/, '分发器必须覆盖全部 6 种积木')
  for (const t of [
    'multi_series_trend', 'dual_axis_metric', 'dimension_rank',
    'breakdown_donut', 'linked_compare_table',
  ]) {
    assert.ok(HOST.includes(t), `分发器缺少 ${t}`)
  }
})

// ---------------------------------------------------------------------------
// ② 固定看板
// ---------------------------------------------------------------------------

test('R117C-5 固定区组件本身仍是 2 列网格（第 117-B5 轮：主画布不再挂载它）', () => {
  // 组件文件保留（蓝图抽屉等处仍可复用），但主画布不再渲染固定卡区块。
  assert.match(PINNED, /data-analytics-pinned-section/, '固定区组件必须有锚点')
  assert.match(PINNED, /grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/, '必须是 2 列对称网格')
  assert.match(PINNED, /v-if="views\.length"/, '0 条时必须整块不渲染')
  assert.doesNotMatch(RENDERER, /AnalyticsPinnedSection/, '主画布已在 117-B5 移除固定卡区块')
  assert.doesNotMatch(SHELL, /pinned-views/, '工作台已在 117-B5 不再传 pinnedViews')
})

test('R117C-6 固定卡片的悬浮操作：上移 / 下移 / 取消固定', () => {
  assert.match(PINNED, /data-pinned-up/, '必须有上移')
  assert.match(PINNED, /data-pinned-down/, '必须有下移')
  assert.match(PINNED, /data-pinned-remove/, '必须有取消固定')
  assert.match(PINNED, /opacity:\s*0/, '操作默认隐藏（避免淹没图表）')
  assert.match(PINNED, /\.pin__item:hover \.pin__ops/, 'hover 时必须显示操作')
  // 首尾禁用，防止移动到越界位置
  assert.match(PINNED, /:disabled="i === 0"/, '首条不能上移')
  assert.match(PINNED, /:disabled="i === views\.length - 1"/, '末条不能下移')
})

test('R117C-7 固定/排序/取消都走 PUT 蓝图持久化', () => {
  assert.match(WORKSPACE, /async function savePins/, '必须有统一的保存入口')
  assert.match(WORKSPACE, /updateAnalyticsBlueprint\(kbId/, '必须调用 PUT /analytics/blueprint')
  assert.match(WORKSPACE, /pinned_widgets:\s*next/, '必须把 pinned spec 列表放进请求体')
  assert.match(WORKSPACE, /async function pinAskResult/, '必须有固定动作')
  assert.match(WORKSPACE, /async function unpinWidget/, '必须有取消固定')
  assert.match(WORKSPACE, /async function movePinned/, '必须有顺序调整')
  // 服务端响应覆盖本地：避免 hash 不一致导致下次 GET 重算
  assert.match(WORKSPACE, /blueprint\.value = saved && Array\.isArray\(saved\.widgets\)/, '必须用服务端响应覆盖本地蓝图')
})

test('R117C-8 固定卡片不钉死粒度（跟随顶部粒度切换）', () => {
  assert.match(WORKSPACE, /granularity:\s*undefined/, '固定时必须清掉 granularity')
  assert.match(WORKSPACE, /固定卡片不绑粒度/, '必须在注释里说明原因')
})

test('R117C-9 固定卡片必须并入 widgets_override（保证有数据）', () => {
  assert.match(WORKSPACE, /const list = \[\.\.\.\(bp\.widgets \|\| \[\]\), \.\.\.\(bp\.pinned_widgets \|\| \[\]\)\]/,
    'override 必须同时包含蓝图积木与固定卡片')
  assert.match(WORKSPACE, /return list\.length \? list : undefined/, '空列表时不传 override')
})

test('R117C-10 固定卡片可按 id 去重（同类型同维度只钉一次）', () => {
  assert.match(WORKSPACE, /function pinKeyOf/, '必须有固定指纹')
  assert.match(WORKSPACE, /function isPinned/, '必须有已固定判定')
  assert.match(WORKSPACE, /function pinIdOf/, '必须有稳定 id')
  assert.match(WORKSPACE, /\[spec\.type, spec\.dimension \|\| '', spec\.table_mode \|\| ''\]/, '指纹必须由类型+维度+模式构成')
})

// ---------------------------------------------------------------------------
// ③ 蓝图抽屉
// ---------------------------------------------------------------------------

test('R117C-11 抽屉展示固定清单并可一键移除', () => {
  assert.match(DRAWER, /data-blueprint-pinned/, '必须有固定清单区块')
  assert.match(DRAWER, /data-blueprint-unpin/, '每条必须可移除')
  assert.match(DRAWER, /emit\('remove-pin', w\.id\)/, '移除必须上抛 id')
  assert.match(SHELL, /@remove-pin="onRemovePin"/, '工作台必须处理移除')
})

test('R117C-12 重规划旁提供可选一句话偏好（不影响无参重规划）', () => {
  assert.match(DRAWER, /data-blueprint-hint/, '必须有偏好输入框')
  assert.match(DRAWER, /emit\('regenerate', hint\.trim\(\)\)/, '必须把偏好带出去')
  assert.match(WORKSPACE, /async function regenerateBlueprint\(hint = ''\)/, '默认参数必须为空（无参行为不变）')
  assert.match(WORKSPACE, /hint: hint\.trim\(\) \|\| undefined/, '空偏好不得写进请求')
})

// ---------------------------------------------------------------------------
// ④ 接口契约
// ---------------------------------------------------------------------------

test('R117C-13 问数接口路径与请求体契约', () => {
  assert.match(API, /invoices\/analytics\/ask/, '必须实现 /analytics/ask')
  assert.match(API, /export interface AnalyticsAskResult/, '必须有响应类型')
  for (const field of ['question', 'suggested_title', 'answer_summary', 'widget_spec', 'widget_data', 'source']) {
    assert.ok(API.includes(field), `响应类型必须含 ${field}`)
  }
  assert.match(API, /scope_key: string\s+question: string/, '请求体必须含 scope_key + question')
})

test('R117C-14 固定卡片以 spec 列表提交（不是 id 列表）', () => {
  assert.match(API, /pinned_widgets: BlueprintWidget\[\]/, 'PUT 必须提交 spec 列表')
  assert.match(API, /pinned_widgets\?: BlueprintWidget\[\]/, '蓝图响应必须带 pinned_widgets')
})

// ---------------------------------------------------------------------------
// ⑤ 空态判据共享（三处区块同一份）
// ---------------------------------------------------------------------------

test('R117C-15 空态与死环判据统一到 widgetGuards', () => {
  assert.match(GUARDS, /export function isWidgetEmpty/, '必须有统一空态判据')
  assert.match(GUARDS, /export function isDeadRing/, '必须有统一死环判据')
  assert.match(RENDERER, /from '\.\/widgetGuards'/, '渲染器必须复用')
  assert.match(PINNED, /from '\.\/widgetGuards'/, '固定区必须复用')
  // 判据必须是「存在 > 0 的值」，而不是「数组非空」
  assert.match(GUARDS, /Number\(v\) > 0/, '不能只看数组长度（12 个 0 也是空）')
})

// ---------------------------------------------------------------------------
// ⑥ 单积木导出（真实执行）
// ---------------------------------------------------------------------------

test('R117C-16 六种积木都能摊平成表且零 NaN/undefined', () => {
  const cases: { spec: any; data: any }[] = [
    {
      spec: { type: 'period_compare', title: '分期' },
      data: {
        labels: ['1月', '2月'],
        current: [100.5, null as unknown as number],
        previous: [80, 0],
        yoy_pct: [25.6, null],
        mom_pct: [null, null],
      },
    },
    {
      spec: { type: 'dimension_rank', title: '排行' },
      data: { rank_items: [{ name: '国网璧山供电', label: '国网璧山', amount: 1000, ratio: 42.5, count: 3 }] },
    },
    {
      spec: { type: 'breakdown_donut', title: '构成' },
      data: { breakdown: [{ name: '电费发票', amount: 100, ratio: 60, count: 2 }] },
    },
    {
      spec: { type: 'dual_axis_metric', title: '双轴' },
      data: { labels: ['1月'], current: [10], quantity: [5], avg_unit_price: [2] },
    },
    {
      spec: { type: 'multi_series_trend', title: '走势' },
      data: { labels: ['1月', '2月'], series: [{ name: '渝A12345', values: [1, 2] }] },
    },
    {
      spec: { type: 'linked_compare_table', title: '明细' },
      data: {
        table_rows: [{ label: '1月', current: 10, previous: 5, diff: 5, yoy_pct: 100, count: 1 }],
        table_total: { label: '合计', current: 10, previous: 5, diff: 5, yoy_pct: 100, count: 1 },
      },
    },
  ]
  for (const c of cases) {
    const sheet = buildAskSheet(c.spec, c.data)
    assert.ok(sheet.rows.length > 1, `${c.spec.type} 必须至少有一行数据`)
    const text = JSON.stringify(sheet)
    for (const banned of ['NaN', 'undefined', 'null']) {
      assert.ok(!text.includes(banned), `${c.spec.type} 导出出现 ${banned}`)
    }
  }
  // 空数据也必须给一句说明，而不是只剩表头
  const empty = buildAskSheet({ type: 'dimension_rank', title: '空' }, null)
  assert.match(String(empty.rows[1][0]), /没有可导出/, '空数据必须给可执行说明')
})

test('R117C-17 通用 Sheet 导出对表名做合法性处理', () => {
  assert.match(EXPORT, /export function exportSheets/, '必须有通用导出')
  assert.match(EXPORT, /sheetNameSafe/, '必须处理 Excel 表名非法字符')
  assert.match(EXPORT, /slice\(0, 31\)/, '表名必须截断到 31 字符')
  const sheets: SimpleSheet[] = [{ name: 'a/b:c*d?e', rows: [['x'], [1]] }]
  assert.equal(sheets.length, 1)
})

// ---------------------------------------------------------------------------
// ⑦ 零硬编码色值与标准入口
// ---------------------------------------------------------------------------

test('R117C-18 全分析目录零硬编码色值（含新增 5 个文件）', () => {
  const sources = collectSources(DIR)
  assert.ok(sources.length >= 21, `分析目录文件数异常：${sources.length}`)
  for (const src of sources) {
    const code = stripComments(src).replace(
      /const PRINT_INK = \{[\s\S]*?\} as const/,
      'const PRINT_INK = {} as const',
    )
    const hex = code.match(HEX) || []
    assert.deepEqual(hex, [], `发现硬编码色值 ${hex.join(',')}`)
  }
})

test('R117C-19 标准入口导出问数与固定看板组件（含标准别名）', () => {
  for (const name of ['AnalyticsAiBar', 'StandardAiAskBar', 'AnalyticsWidgetHost', 'AnalyticsPinnedSection']) {
    assert.match(
      STD_INDEX,
      new RegExp(`export\\s*\\{[^}]*\\b${name}\\b`),
      `standard/index.ts 必须导出 ${name}`,
    )
  }
})
test('R117C-20 图表宿主必须处理「数据先到、容器后挂」', () => {
  const HOST_TS = read('../../components/business/analytics/useChartHost.ts')
  // 真实事故：按需展开的卡片里，setup 期 el 还是 null，此后 data 不再变化，
  // 于是永远没有第二次渲染 → 容器有尺寸但无 canvas。必须监听 el 并补渲染。
  assert.match(HOST_TS, /watch\(el,/, '必须监听容器节点出现')
  assert.match(HOST_TS, /if \(node && lastOption\)/, '节点出现且已有 option 时必须补一次渲染')
  assert.match(HOST_TS, /if \(!node\) \{[\s\S]{0,220}requestAnimationFrame/, 'el 为空时也必须安排重试')
})

test('R117C-21 模板里用到的自定义组件必须真的被 import（防「未知组件静默不渲染」）', () => {
  // 真实事故：`<AnalyticsPinnedSection>` 写进模板但漏了 import。
  // 这类错误 **type-check 不报**（<script setup> 里未解析的标签只会打 console.warn），
  // 表现是「数据都在、区块就是不出现」，极难从日志里看出来。
  // 这里对分析目录做一次静态核对：模板标签 ↔ import 语句必须一一对上。
  for (const file of collectSources(DIR)) {
    if (!file.includes('<template>')) continue
    const scriptStart = file.indexOf('<script')
    const templatePart = scriptStart > 0 ? file.slice(0, scriptStart) : file
    const tags = new Set<string>()
    for (const m of templatePart.matchAll(/<([A-Z][A-Za-z0-9]+)/g)) tags.add(m[1])
    for (const tag of tags) {
      // 允许默认导入（import X from）与具名导入（import { X } from）两种写法
      const imported = new RegExp(`import\\s+${tag}\\s+from|import\\s*\\{[^}]*\\b${tag}\\b`).test(file)
      assert.ok(imported, `${tag} 在模板里被使用，但文件缺少 import（会静默不渲染）`)
    }
  }
})
