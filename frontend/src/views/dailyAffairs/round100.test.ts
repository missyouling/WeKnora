/**
 * 第 100 轮单测：设置抽屉全中文化 / 多胶囊双行布局 / 设为内置 / 手风琴高级 Prompt /
 * 历史记录设置对齐。
 *
 * 六组契约：
 *  ① 字段名 100% 中文（后端种子 + 前端字典兜底双保险）；
 *  ② 抽屉顶部两层结构：模式控制栏（开关）在上、全宽胶囊栏在下，胶囊 flex-wrap 换行；
 *  ③ ⋮ 菜单第三项文案为「设为内置」（已内置时为「取消内置」）；
 *  ④ 高级模式 = 按分类手风琴，默认全部折叠、互斥展开；
 *  ⑤ 历史记录设置与其它卡片同款（含提取规则 / 高级模式）；
 *  ⑥ 抽屉宽度与列筛选状态走后端偏好持久化。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const DRAWER = read('./InvoiceCardSettingsDrawer.vue')
const INV = read('./InvoiceManagement.vue')
const SFCL = read('../../components/business/StandardFieldConfigList.vue')
const HIST = read('./InvoiceHistoryPanel.vue')
const SUBS = read('./fleetCategorySubs.ts')
const LABELS = read('./invoiceFieldLabels.ts')
const SETTING_DRAWER = read('../../components/settings/SettingDrawer.vue')

// ---------------------------------------------------------------------------
// ① 全中文化
// ---------------------------------------------------------------------------

test('R100-1 中文字典覆盖全部发票契约键（含 camel 与 snake 双形态）', () => {
  const must = [
    'invoiceNo', 'invoiceDate', 'invoiceType', 'amount', 'taxRate', 'tax',
    'totalAmount', 'buyerName', 'buyerTaxNo', 'sellerName', 'sellerTaxNo',
    'issuer', 'remark', 'extractStatus', 'tags',
  ]
  for (const k of must) {
    assert.match(LABELS, new RegExp(`\\b${k}:\\s*'[^']+'`), `字典缺少 ${k} 的中文名`)
  }
  // snake_case 同义键必须也在（AI 标准字典链路）
  for (const k of ['invoice_no', 'invoice_date', 'total_amount', 'tax_rate', 'extract_status']) {
    assert.match(LABELS, new RegExp(`${k}:\\s*'[^']+'`), `字典缺少 snake 键 ${k}`)
  }
})

test('R100-2 中文化由「后端落库 + 展示层兜底」承担，映射层保持纯函数', () => {
  // 映射层必须保持 subs ⇄ 编辑态的严格互逆（空 label 不下发），
  // 否则用户保存一次就把字典值写进库、往返凭空多出 label。
  assert.doesNotMatch(SUBS, /invoiceFieldLabel\(name\)/,
    'fromSubsPayload 不得注入中文（破坏 P0 往返契约）')
  // 展示层兜底：列表表头与设置抽屉都必须经字典
  assert.match(INV, /invoiceFieldLabel\(String\(s\.name\)\)/, '列表表头必须走中文字典')
  assert.match(DRAWER, /invoiceFieldLabel\(f\.name\)/, '抽屉字段名必须走中文字典')
})

test('R100-3 抽屉字段行 label 兜底中文（不裸露英文 key）', () => {
  assert.match(DRAWER, /invoiceFieldLabel/, '抽屉必须引入中文字典')
  // fieldRows 的 label 计算必须经字典，而不是直接 f.name
  assert.match(DRAWER, /label:\s*String\(f\.label \|\| ''\)\.trim\(\) \|\| invoiceFieldLabel\(f\.name\)/,
    'label 必须「用户值 → 字典 → name」三级兜底')
})

// ---------------------------------------------------------------------------
// ② 两层布局 + 胶囊换行
// ---------------------------------------------------------------------------

test('R100-4 抽屉顶部为「胶囊栏 + 模式控制栏」两层结构', () => {
  assert.match(DRAWER, /data-ics-modebar/, '必须有独立的模式控制栏')
  assert.match(DRAWER, /data-ics-groupbar/, '必须有独立的胶囊分组栏')
  // 第 101 轮上下对调：胶囊栏在上（主语义：在哪一类上工作），开关栏在下
  const modeAt = DRAWER.indexOf('data-ics-modebar')
  const groupAt = DRAWER.indexOf('data-ics-groupbar')
  assert.ok(groupAt > 0 && modeAt > groupAt, '胶囊栏必须排在模式控制栏之前（上方）')
})

test('R100-5 胶囊栏单行展示且可用滚轮横向滚动（第 101 轮反转）', () => {
  // 取 .ics-groups 规则块本体（注释里也提到 overflow-x，必须只匹配声明区）
  const m = DRAWER.match(/\.ics-groups\s*\{([\s\S]*?)\}/)
  assert.ok(m, '必须存在 .ics-groups 规则')
  const body = m![1]
  // 第 101 轮：换行会把抽屉头部撑成两层、把字段表头挤下去，改为单行 + 滚轮横滚
  assert.match(body, /flex-wrap:\s*nowrap/, '胶囊必须单行，不得换行')
  assert.match(body, /overflow-x:\s*auto/, '必须允许横向滚动（滚轮驱动）')
  assert.match(body, /scrollbar-width:\s*none/, '必须隐藏原生粗滚动条')
  // 旧的「开关与胶囊同排 nowrap」布局必须彻底消失
  assert.doesNotMatch(DRAWER, /\.ics-toolbar\s*\{/, '旧的 .ics-toolbar 单行布局必须移除')
})

test('R100-6 模式控制栏右对齐且开关不换行', () => {
  assert.match(DRAWER, /\.ics-modebar\s*\{[^}]*justify-content:\s*flex-end/s, '模式栏必须右对齐')
  // 第 117-B12.3 轮：顶部新增第三个开关「所属期取上月」，允许换行避免被 flex 压缩裁切；
  // 开关自身仍不可被压缩（flex 子项保持原尺寸）。
  assert.match(DRAWER, /\.ics-modebar\s*\{[^}]*flex-wrap:\s*wrap/s, '三开关并排时允许整组换行，不得裁切')
  assert.match(DRAWER, /row-gap:\s*6px/, '换行后保持行间距')
})

// ---------------------------------------------------------------------------
// ③「设为内置」文案
// ---------------------------------------------------------------------------

test('R100-7 ⋮ 菜单第三项文案为「设为内置」', () => {
  assert.match(SFCL, /content:\s*row\.builtinToggle \? '取消内置' : '设为内置'/,
    '非内置态必须显示「设为内置」')
  assert.doesNotMatch(SFCL, /content:\s*row\.builtinToggle \? '取消内置' : '内置'/,
    '不得再显示裸「内置」')
})

// ---------------------------------------------------------------------------
// ④ 手风琴高级 Prompt
// ---------------------------------------------------------------------------

test('R100-8 高级模式为按分类手风琴，默认全部折叠', () => {
  assert.match(DRAWER, /data-ics-accordion/, '必须有手风琴容器')
  // 折叠态由 expandedPromptCat 控制，默认空串（= 全部折叠）
  assert.match(DRAWER, /const expandedPromptCat = ref\(''\)/, '默认必须全部折叠')
  assert.match(DRAWER, /function togglePromptCat\(/, '必须有点击展开/收起')
})

test('R100-9 手风琴互斥：展开一个即收起其它', () => {
  assert.match(DRAWER, /expandedPromptCat\.value = expandedPromptCat\.value === name \? '' : name/,
    '展开某分类时必须把其它分类收起')
})

test('R100-10 每个手风琴项都带变量胶囊与恢复默认按钮', () => {
  // 变量胶囊、示例模板、恢复默认三者必须在手风琴项内（不能只在单条 advanced 里）
  const accStart = DRAWER.indexOf('data-ics-accordion')
  const accBlock = DRAWER.slice(accStart, accStart + 6000)
  assert.match(accBlock, /data-ics-slot/, '手风琴项内必须有变量胶囊')
  assert.match(accBlock, /data-ics-prompt-reset/, '手风琴项内必须有恢复默认模板')
  assert.match(accBlock, /PROMPT_SLOTS/, '变量胶囊必须来自 PROMPT_SLOTS 常量')
})

// ---------------------------------------------------------------------------
// ⑤ 历史记录设置对齐
// ---------------------------------------------------------------------------

test('R100-11 历史记录设置复用卡片设置抽屉（含提取规则 / 高级模式）', () => {
  assert.match(HIST, /InvoiceCardSettingsDrawer/, '历史记录必须复用卡片设置抽屉')
  assert.match(HIST, /:history-scope="true"/, '必须以 history-scope 模式打开')
})

test('R100-12 历史记录字段配置按 builtin_key 定位（防双行读错）', () => {
  assert.match(HIST, /builtin_key/, '必须按 builtin_key 定位权威行')
})

// ---------------------------------------------------------------------------
// ⑥ 后端偏好持久化
// ---------------------------------------------------------------------------

test('R100-13 抽屉宽度同步写后端偏好（不只 localStorage）', () => {
  assert.match(SETTING_DRAWER, /ui_prefs|uiPrefs/, '必须同步 ui_prefs 到后端')
  assert.match(SETTING_DRAWER, /updateMyPreferences/, '必须调用偏好更新接口')
})
