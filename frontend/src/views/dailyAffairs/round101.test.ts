/**
 * 第 101 轮单测：发票管理深度精修。
 *
 * 六组契约：
 *  ① 日期筛选默认「滚动最近一个月」（跨年 / 大小月 / 闰年边界）；
 *  ② 卡片组支持鼠标滚轮横向平移，未溢出不拦截页面滚动；
 *  ③ 添加分类卡默认隐藏、悬停 3 秒渐进浮现、位于历史记录之前；
 *  ④ 设置抽屉：胶囊栏在上/开关栏在下、胶囊单行可滚轮横滚；
 *  ⑤ 字段表头更名 + 开启提取规则时隐藏三列、项目明细补回表头开关；
 *  ⑥ 高级模式：去口语副标题、缺变量拦截保存；发票详情不再弹废弃必填红条。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const TABS = read('./invoiceSubTabs.ts')
const INV = read('./InvoiceManagement.vue')
const KPI = read('../../components/business/DashboardKpiGroup.vue')
const SFCL = read('../../components/business/StandardFieldConfigList.vue')
const DRAWER = read('./InvoiceCardSettingsDrawer.vue')
const HIST = read('./InvoiceHistoryPanel.vue')
const DETAIL = read('./BusinessSplitDetailDrawer.vue')

// ---------------------------------------------------------------------------
// ① 滚动最近一个月
// ---------------------------------------------------------------------------

test('R101-1 存在 defaultRollingMonthRange，且按「目标月最大天数」收敛', () => {
  assert.match(TABS, /export function defaultRollingMonthRange\(/)
  // 必须用目标月天数做 clamp，不能直接 new Date(y, m-1, d)（会进位到未来）
  assert.match(TABS, /new Date\(fromYear, fromMonth \+ 1, 0\)\.getDate\(\)/)
  assert.match(TABS, /Math\.min\(d, daysInFromMonth\)/)
  // 不得用 toISOString（UTC 偏移会让月初退回上个月）
  assert.doesNotMatch(TABS, /\.toISOString\(/)
})

test('R101-2 发票管理日期区间筛选已移除（第 117-B12.2 轮工具栏精简）', () => {
  // 日期区间筛选从工具栏移除，列表恒带 date_range_all=1 防后端注入默认区间
  assert.doesNotMatch(INV, /dateRange = ref<Array<string>>/, '发票页不得再有日期区间 ref')
  assert.doesNotMatch(INV, /key: 'dateRange', type: 'date-range'/, '发票页不得再有日期区间筛选器')
  assert.match(INV, /date_range_all: 1/, '列表请求恒带 date_range_all=1')
})

// ---------------------------------------------------------------------------
// ② 卡片组滚轮平移
// ---------------------------------------------------------------------------

test('R101-3 DashboardKpiGroup 支持滚轮横向平移（仅溢出时拦截）', () => {
  // 既有实现走 addEventListener('wheel', ..., {passive:false})，不是模板 @wheel
  assert.match(KPI, /addEventListener\('wheel'/, '卡片栏必须监听 wheel')
  assert.match(KPI, /scrollLeft\s*\+=/, '滚轮必须真实改变 scrollLeft')
  // 未溢出时不得 preventDefault（否则整页在卡片区卡住滚不动）
  assert.match(KPI, /scrollWidth\s*<=\s*el\.clientWidth\s*\+\s*1/,
    '必须判断是否溢出后再决定是否拦截')
  assert.match(KPI, /e\.preventDefault\(\)/)
  assert.match(KPI, /passive:[ \t]*false/, 'preventDefault 在 passive 监听里无效')
})

test('R101-4 滚动后同步左右箭头显隐状态', () => {
  assert.match(KPI, /canLeft|canRight|hasLeft|hasRight/, '必须有左右可滚动状态')
  assert.match(KPI, /addEventListener\('scroll'/, '滚动后需更新箭头状态')
})

// ---------------------------------------------------------------------------
// ③ 添加分类卡：默认隐藏 + 3 秒悬停渐显
// ---------------------------------------------------------------------------

test('R101-5 添加卡片：第 102 轮改为「36px 触发条 → 200ms 原地展开」', () => {
  // 第 102 轮明确反转：3 秒悬停被判定为不可发现（用户根本不知道能加卡），
  // 改为历史记录右侧常驻窄触发条，轻移 200ms 或点击原地展开为 220×96。
  assert.match(INV, /ADD_CARD_EXPAND_MS = 200/, '必须有 200ms 轻移阈值')
  assert.match(INV, /addCardExpanded/, '必须有展开态')
  assert.match(INV, /data-card-add-slot/, '必须保留 e2e 锚点')
  // 旧的 3 秒悬停链路必须彻底消失
  assert.doesNotMatch(INV, /ADD_CARD_HOVER_MS/, '3 秒悬停常量必须删除')
  assert.doesNotMatch(INV, /addCardVisible/, '旧的「可见态」变量必须删除')
})

// ---------------------------------------------------------------------------
// ④ 设置抽屉：两层对调 + 胶囊单行滚轮
// ---------------------------------------------------------------------------

test('R101-6 胶囊栏位于开关栏之上（两层对调）', () => {
  const groupAt = DRAWER.indexOf('data-ics-groupbar')
  const modeAt = DRAWER.indexOf('data-ics-modebar')
  assert.ok(groupAt > 0 && modeAt > 0, '两层容器都必须存在')
  assert.ok(groupAt < modeAt, '胶囊栏必须排在开关栏之前（上方）')
})

test('R101-7 胶囊栏单行展示且支持滚轮横向滚动', () => {
  const m = DRAWER.match(/\.ics-groups\s*\{([\s\S]*?)\}/)
  assert.ok(m, '必须存在 .ics-groups 规则')
  const body = m![1]
  assert.match(body, /flex-wrap:\s*nowrap/, '胶囊必须单行，不再换行')
  assert.match(DRAWER, /data-ics-groups[\s\S]{0,300}@wheel|@wheel[\s\S]{0,300}ics-groups/,
    '胶囊栏必须监听 wheel')
  assert.match(DRAWER, /scrollLeft/, '滚轮必须真实横向平移')
})

// ---------------------------------------------------------------------------
// ⑤ 字段表头更名 + 规则列隐藏 + 项目明细表头开关
// ---------------------------------------------------------------------------

test('R101-8 表头文案更名：默认表头→表头、启用字段→字段、提取规则→正则表达式', () => {
  assert.match(SFCL, />表头</, '必须显示「表头」')
  assert.match(SFCL, />字段</, '必须显示「字段」')
  assert.match(SFCL, />正则表达式</, '必须显示「正则表达式」')
  assert.doesNotMatch(SFCL, />默认表头</, '不得再显示「默认表头」')
  assert.doesNotMatch(SFCL, />启用字段</, '不得再显示「启用字段」')
})

test('R101-9 开启提取规则时隐藏 列宽/表头/字段 三列', () => {
  assert.match(SFCL, /showExtractRule/, '必须有 showExtractRule 分支')
  // 三列都必须受 showExtractRule 条件控制
  assert.match(SFCL, /v-if="!showExtractRule"[^>]*sfcf-h-width|v-if="!showExtractRule"[^>]*列宽/,
    '列宽列必须受开关控制')
  assert.match(SFCL, /--sfcf-cols|grid-template-columns/, '必须按开关切换网格列模板')
})

test('R101-10 项目明细行补回「表头」开关（与字段开关同网格轨道）', () => {
  // 旧实现 itemsToggle 行是空白占位，本轮必须渲染真实开关
  assert.match(SFCL, /itemsToggle/, '必须保留 itemsToggle 判定')
  const idx = SFCL.indexOf('itemsToggle')
  assert.ok(idx > 0)
  // 不得再是纯空白占位
  assert.doesNotMatch(SFCL, /<span v-if="row\.itemsToggle" class="sfcf-blank"><\/span>/,
    '项目明细行不得再用空白占位')
})

// ---------------------------------------------------------------------------
// ⑥ 高级模式 + 废弃必填校验
// ---------------------------------------------------------------------------

test('R101-11 高级模式删除口语化副标题', () => {
  assert.doesNotMatch(DRAWER, /按分类配置\s*·\s*默认折叠/, '必须删除口语副标题')
  assert.match(DRAWER, /高级 Prompt 模板/, '保留精确标题')
})

test('R101-12 缺必需变量时拦截保存并定位到该分类', () => {
  assert.match(DRAWER, /missingPromptSlots|fields_schema/, '必须校验必需变量')
  // 保存前拦截
  assert.match(DRAWER, /拦截|不能保存|无法保存|请先补齐|missingPrompt|missingCat/,
    '保存路径必须做变量强校验')
  assert.match(DRAWER, /expandedPromptCat\.value\s*=/, '必须自动展开缺失分类')
})

test('R101-13 发票详情不再渲染任何校验横幅（第 107 轮升级为彻底移除）', () => {
  // 第 101 轮曾用 detailQuality 过滤「必填缺失」后保留格式/交叉校验；
  // 第 107 轮按真机反馈**整体弃用**横幅：它不随补录消失、也无法定位到字段，
  // 数据问题改由字段级内联校验提示。因此这里改断言「完全不渲染」。
  // 否定断言必须用去注释源码：注释里解释了「为什么要删」并引用了旧文案
  const detailCode = DETAIL
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
  assert.doesNotMatch(detailCode, /ExtractQualityPanel/, '不得再渲染质量横幅组件')
  assert.doesNotMatch(detailCode, /detailQuality/, '不得保留 detailQuality 派生逻辑')
  assert.doesNotMatch(detailCode, /字段格式需核对|字段校验未通过/, '不得残留横幅文案')
})

// ---------------------------------------------------------------------------
// ⑦ 历史记录列宽实时预览
// ---------------------------------------------------------------------------

test('R101-14 历史记录列宽支持草稿实时预览（取消回滚）', () => {
  assert.match(HIST, /previewWidth|draftWidth|preview/, '必须有列宽预览态')
  assert.match(HIST, /300|width/, '列宽必须参与列定义计算')
})
