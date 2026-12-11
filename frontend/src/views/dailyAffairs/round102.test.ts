// 第 102 轮前端契约测试：历史记录文件管理升级 / 添加卡片重设计 / 浮动栏 5 按钮 /
// 外层滚动治理 / 胶囊去渐变与碰壁回弹。
//
// 测试口径：直接对源码做结构性断言（与 round85–round101 同一套写法）。
// 这些断言锁的是「已验收形态」，任何回退都会立刻红灯。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const HIST = read('./InvoiceHistoryPanel.vue')
const INV = read('./InvoiceManagement.vue')
const DRAWER = read('./InvoiceCardSettingsDrawer.vue')
const KPI = read('../../components/business/DashboardKpiGroup.vue')
const SHARED = read('./styles/business-list-shared.css')
const TABS = read('./invoiceSubTabs.ts')

/**
 * 去掉注释后的源码（只用于「否定断言」）。
 *
 * 为什么需要：本轮多处注释在**解释被删除的旧实现**（例如
 * 「旧实现 slice(0, PAGE_SIZE)」「不再显示『无异常文件』」），
 * 直接对原文断言「不含某字符串」会把注释本身判成违规。
 * 只剥整行 // 注释与成块注释，不碰字符串内部（避免误删 URL）。
 */
const code = (src: string) => src
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

// ===========================================================================
// 一、历史记录：默认区间 / 全量加载 / 合计行 / 9 列字段
// ===========================================================================

test('R102-1 历史记录默认筛选 = 滚动最近一个月（清空可查全量）', () => {
  assert.match(HIST, /dateRange:\s*\[\.\.\.defaultRollingMonthRange\(\)\]/,
    '初始 dateRange 必须是滚动最近一个月')
  assert.match(HIST, /import \{ defaultRollingMonthRange \} from '\.\/invoiceSubTabs'/,
    '必须复用发票业务页的同一实现，不得自算')
  // 旧的「空数组 = 全量」默认会让首屏堆 266 条
  assert.doesNotMatch(HIST, /dateRange:\s*\[\]/)
})

test('R102-2 取消 20 条硬截断，渲染全部匹配行', () => {
  assert.doesNotMatch(code(HIST), /PAGE_SIZE/, '不得再有单页常量')
  assert.doesNotMatch(code(HIST), /visibleCount/, '不得再有「加载更多」计数')
  assert.doesNotMatch(code(HIST), /filteredRows\.value\.slice\(/, '不得对筛选结果做 slice 截断')
  assert.match(HIST, /:data="filteredRows"/, '表格数据必须直接取全量筛选结果')
})

test('R102-3 表尾补齐「合计（共 N 条）」统计行', () => {
  assert.match(HIST, /buildFootRow\(summaryColumns\.value, filteredRows\.value, \{ onlyLabel: true \}\)/,
    '必须复用业务列表同一套合计行实现（只写首列文案）')
  assert.match(HIST, /footSpanOf\(summaryColumns\.value\)/, '首列必须横向合并')
  assert.match(HIST, /:foot-data="footData"/)
  assert.match(HIST, /:rowspan-and-colspan-in-footer="footSpan"/)
})

test('R102-4 字段体系补齐 9 列，异常说明默认隐藏', () => {
  const labels = ['文件名', '文件格式', '文件大小', '归属分类', '关联记录', '解析状态', '提取状态', '上传时间', '异常说明']
  for (const l of labels) {
    assert.ok(HIST.includes(`${l}`), `字段标签缺少「${l}」`)
  }
  // 9 个列模板必须都有，否则列配置打开了也没有渲染分支
  for (const key of ['fileName', 'fileFormat', 'fileSize', 'docType', 'linkedCount', 'parseStatus', 'extractStatus', 'createdAt', 'errorNote']) {
    assert.match(HIST, new RegExp(`<template #${key}="\\{ row \\}: any">`), `缺少 #${key} 列模板`)
  }
  // 文件名列不再夹带文件大小（第 102 轮把它拆成独立列）
  assert.doesNotMatch(HIST, /hist-file-size/, '文件名列不得再内嵌文件大小')
  // 异常说明默认不进可见列
  assert.match(HIST, /const HIST_DEFAULT_VISIBLE = HIST_DEFAULT_ORDER\.filter\(\(k\) => k !== 'errorNote'\)/)
})

// ===========================================================================
// 二、历史记录详情抽屉（1:1 对齐发票详情）
// ===========================================================================

test('R102-5 抽屉换用 BusinessSplitDetailDrawer，且不再有全屏查看 / 旧预览链路', () => {
  assert.match(HIST, /import BusinessSplitDetailDrawer from '\.\/BusinessSplitDetailDrawer\.vue'/)
  assert.match(HIST, /<BusinessSplitDetailDrawer v-model:visible="detailVisible"/)
  // 旧实现：StandardDetailDrawer + FilePreviewDialog + 全屏查看按钮，三者必须彻底移除
  assert.doesNotMatch(code(HIST), /FilePreviewDialog/, '不得再用预签名 URL 的预览弹窗')
  assert.doesNotMatch(code(HIST), /全屏查看/, '右上角多余的「全屏查看」按钮必须删除')
  assert.doesNotMatch(code(HIST), /StandardDetailDrawer/, '不得再自拼一套只读抽屉')
  assert.doesNotMatch(code(HIST), /togglePreview/, '自有预览开关必须移除，交给抽屉内置')
})

test('R102-6 状态为语义彩色纯文本，归属分类是下拉，只读项用纯文本', () => {
  // 解析/提取状态：span 纯文本 + 语义色，绝不放输入框
  assert.match(HIST, /<template #field-parseStatus>[\s\S]{0,200}class="hist-status"/,
    '解析状态必须是纯文本 span')
  assert.match(HIST, /<template #field-extractStatus>[\s\S]{0,200}class="hist-status"/,
    '提取状态必须是纯文本 span')
  assert.doesNotMatch(HIST, /#field-parseStatus>[\s\S]{0,200}<t-input/, '解析状态不得用输入框')
  assert.doesNotMatch(HIST, /#field-extractStatus>[\s\S]{0,200}<t-input/, '提取状态不得用输入框')
  // 归属分类：t-select
  assert.match(HIST, /<template #field-docType>[\s\S]{0,200}<t-select v-model="detailForm\.data\.docType"/)
  // 5 个内置只读项：纯文本（异常说明也必须只读，否则改了不会被保存 = 假可编辑）
  for (const k of ['fileFormat', 'fileSize', 'linkedCount', 'createdAt', 'errorNote']) {
    assert.match(HIST, new RegExp(`<template #field-${k}>[\\s\\S]{0,200}class="hist-ro`),
      `${k} 必须是只读纯文本`)
  }
})

test('R102-7 保存：文件名只走 display-title，归属分类四键同源', () => {
  assert.match(HIST, /renameKnowledgeDisplayTitle\(props\.kbId, row\.id, nextTitle\)/,
    '改名必须走只写 title 的专用接口')
  assert.match(HIST, /meta\.invoice_category = nextDocType/)
  assert.match(HIST, /meta\.fleet_cert_type = nextDocType/)
  assert.match(HIST, /invoice_type: nextDocType, category: nextDocType/,
    'invoices 内的两个键也要同步')
  // 绝不能走通用更新接口（会带 custom_metadata 把提取结果冲掉）
  assert.doesNotMatch(HIST, /updateKnowledgeInfo/, '不得使用会覆盖元数据的通用更新接口')
})

// ===========================================================================
// 三、添加卡片重设计
// ===========================================================================

test('R102-8 添加卡片：36px 触发条 → 220×96 展开，200ms 轻移', () => {
  assert.match(INV, /ADD_CARD_EXPAND_MS = 200/, '轻移阈值必须是 200ms')
  // 3 秒悬停逻辑必须彻底消失
  assert.doesNotMatch(INV, /ADD_CARD_HOVER_MS/, '旧 3 秒悬停常量必须删除')
  assert.doesNotMatch(INV, /setTimeout\([\s\S]{0,80}\}, 3000\)/, '不得再有 3 秒计时器')
  assert.doesNotMatch(INV, /onKpiHoverStart|keepAddCardVisible/, '旧悬停事件委托必须删除')
  // 折叠 36 / 展开 220 且高度 96
  const slot = INV.match(/\.card-add-slot \{([\s\S]*?)\}/)
  assert.ok(slot, '必须有 .card-add-slot 规则')
  assert.match(slot![1], /width:\s*36px/, '折叠态宽 36px')
  assert.match(slot![1], /height:\s*96px/, '高度必须与业务卡一致 96px')
  const expanded = INV.match(/\.card-add-slot\.is-expanded \{([\s\S]*?)\}/)
  assert.ok(expanded, '必须有展开态规则')
  assert.match(expanded![1], /width:\s*220px/, '展开态宽 220px（与业务卡同尺寸）')
  assert.match(expanded![1], /padding:\s*18px 20px/, '内边距与业务卡一致')
  // 文案与图标
  assert.match(INV, /添加卡片/, '文案必须是「添加卡片」')
  assert.match(INV, /class="card-add-icon"[\s\S]{0,120}<t-icon name="add"/, '展开态必须带 + 图标底座')
})

test('R102-9 全业务卡可改名/删除，历史记录仍锁定', () => {
  // 插槽门禁：业务卡 builtin 恒 false
  assert.match(INV, /builtin: false,/, '业务卡的插槽门禁必须放开')
  for (const fn of ['startRenameCard', 'onCardLongPress', 'askDeleteCard']) {
    const body = INV.slice(INV.indexOf(`function ${fn}`))
    const guard = body.slice(0, 400)
    assert.match(guard, /target\.system/, `${fn} 必须按 system 判定锁定`)
    assert.doesNotMatch(guard, /target\.builtin/, `${fn} 不得再按 builtin 拒绝`)
  }
})

// ===========================================================================
// 四、浮动工具栏 5 按钮 + 外层滚动治理
// ===========================================================================

test('R102-10 浮动栏：第 115.5 轮起恢复「重新解析」并保留其余动作', () => {
  // 第 102 轮曾把「重新解析」合并进气泡；第 115.5 轮弃用气泡、直出两个按钮，
  // 「重新解析」作为独立按钮回归（锚点 data-invoice-batch-reparse）。
  assert.match(INV, /data-invoice-batch-reparse/, '「重新解析」按钮必须回归并带锚点')
  assert.match(INV, /data-invoice-export-excel/, '必须保留导出 Excel')
  for (const label of ['重新解析', '重新提取', '单页打印', '打印列表', '导出 Excel', '删除']) {
    assert.ok(INV.includes(label), `浮动栏缺少「${label}」`)
  }
  assert.match(INV, /XLSX\.writeFile/, '导出必须真实产出 .xlsx')
})

test('R102-11 重新提取是二合一串联（解析 → 等完成 → 提取）', () => {
  assert.match(INV, /const REEXTRACT_POLL_MS = 2500/)
  assert.match(INV, /waitParseSettled/)
  assert.match(INV, /reparseKnowledge\(kid\)/, '必须先重新解析')
  assert.match(INV, /extractBusinessDocument\(kbId\.value, kid, 'invoice'/, '解析完成后再提取')
})

test('R102-12 打印列表标题按当前卡片 + 子分类命名', () => {
  assert.match(INV, /`发票 - \$\{cardLabel\}`/, '无子分类时标题为「发票 - 卡片名」')
  assert.match(INV, /`发票 - \$\{cardLabel\} · \$\{subLabel\}`/, '有子分类时带子分类名')
  assert.doesNotMatch(INV, /generateCatalogPdf\(\{ title: '发票目录'/, '不得再写死「发票目录」')
})

test('R102-13 滚动链止于表格内部（根治外层粗滚动条闪烁）', () => {
  assert.match(SHARED, /\.t-table__content \{[\s\S]{0,200}overscroll-behavior: contain/,
    '表格滚动区必须 contain，阻断滚动传播')
  // 历史记录面板不得再用固定 min-height 把页面撑破
  assert.doesNotMatch(HIST, /\.hist-list-scroll \{ min-height: 320px; \}/)
  assert.match(HIST, /\.hist-list-scroll \{ min-height: 0; \}/)
  assert.match(HIST, /:max-height="'100%'" sticky-header/, '历史表格必须内部滚动 + 表头 sticky')
})

// ===========================================================================
// 五、胶囊去渐变 + 碰壁回弹 / 历史卡配色
// ===========================================================================

test('R102-14 胶囊栏删除常驻 mask 渐变', () => {
  const block = DRAWER.match(/\.ics-groups \{([\s\S]*?)\}/)
  assert.ok(block, '必须有 .ics-groups 规则')
  assert.doesNotMatch(block![1], /mask-image/, '常驻渐隐遮罩必须删除（4 个胶囊时左端会发白）')
  assert.match(block![1], /flex-wrap:\s*nowrap/, '单行展示保持不变')
})

test('R102-15 触边橡皮筋回弹（尊重 prefers-reduced-motion）', () => {
  assert.match(DRAWER, /const BOUNCE_LIMIT = 12/, '位移上限 12px')
  assert.match(DRAWER, /BOUNCE_DAMPING = 0\.25/, '阻尼 0.25')
  assert.match(DRAWER, /translateX\(\$\{px\}px\)/, '必须用 translateX 位移')
  assert.match(DRAWER, /prefers-reduced-motion/, '必须尊重减少动效偏好')
  // 未溢出时不触发
  assert.match(DRAWER, /if \(el\.scrollWidth <= el\.clientWidth \+ 1\) return/)
})

test('R102-16 历史卡：无「无异常文件」文案，异常整卡语义变色', () => {
  assert.doesNotMatch(code(INV), /无异常文件/, '「无异常文件」文案必须删除')
  assert.match(INV, /is-warn-surface/, '异常时必须整卡变色（独立类，不影响其它模块）')
  assert.match(KPI, /\.dash-kpi-card\.is-warn-surface \{[\s\S]{0,200}var\(--td-warning-color-1\)/,
    '整卡告警底色必须走语义令牌')
})

test('R102-17 滚动最近一个月边界（跨年 / 大月推小月）', () => {
  assert.match(TABS, /export function defaultRollingMonthRange/)
  // 实现对「目标月最大天数」做收敛，绝不让 Date 进位
  assert.match(TABS, /const daysInFromMonth = new Date\(fromYear, fromMonth \+ 1, 0\)\.getDate\(\)/)
  assert.match(TABS, /const fromDay = Math\.min\(d, daysInFromMonth\)/)
})
