// 第 116.6 轮：三项 P0 止血的前端契约测试（第 117-B 轮已随分析页重构同步迁移）。
//
// 116.6 的契约是「整卡必须带 card_id、不得同时带 category、全部分类用哨兵值」。
// 117-B 把查询维度从「card_id + category + 日期区间」整体换成 v2 的
// **视角键 `scope_key`**（`module:all` / `card:{id}` / `cat:{name}`），
// 于是这三条契约在新架构下的等价形态是：
//   ① 卡片视角必须把 `card:{id}` 传给后端（而不是拉全量再前端过滤）；
//   ② 卡片与分类是**同一条键轴上的互斥取值**，不可能同时传；
//   ③ 「全部」用固定键 `module:all`，不是空串。
//
// 断言因此改为校验 `useAnalyticsWorkspace` + `invoice-analytics.ts` 的键轴，
// 并对「旧版双参数」加负向断言，防止有人把 card_id/category 又加回来。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const PANEL = fs.readFileSync(path.join(HERE, 'InvoiceAnalyticsPanel.vue'), 'utf8')
const WORKSPACE = fs.readFileSync(
  path.join(HERE, '../../components/business/analytics/useAnalyticsWorkspace.ts'), 'utf8')
const API = fs.readFileSync(path.join(HERE, '../../api/invoice-analytics.ts'), 'utf8')
// 第 117-B7 轮：视角胶囊条下线 → 视角选择并入工具栏的分组下拉（AnalyticsFilterBar）。
const NAV_SRC = fs.readFileSync(
  path.join(HERE, '../../components/business/analytics/AnalyticsFilterBar.vue'), 'utf8')

test('R116_6-1 查询以 scope_key 单轴驱动（视角键完全由后端下发）', () => {
  assert.match(WORKSPACE, /scope_key:\s*activeScopeKey\.value/, '查询必须把当前视角键传给后端')
  assert.match(API, /scope_key/, '接口层必须声明 scope_key')
  // 视角键（含 card: / cat: 前缀）由后端树返回，前端只透传、不自造。
  // 第 117-B7 轮：胶囊条 → 工具栏内的分组下拉（选项的 value 就是接口下发的键）。
  assert.match(NAV_SRC, /value: k\.key/, '选项必须直接使用接口下发的键')
  assert.match(NAV_SRC, /value: only\?\.key \|\| card\.key/, '单子分类也必须直接用接口下发的键')
  assert.match(NAV_SRC, /emit\('select-scope', key\)/, '选中必须直接上抛接口下发的键')
  assert.ok(!/'card:'|`card:\$\{/.test(NAV_SRC), '前端不得自行拼接 card: 前缀（键的权威在后端）')
})

test('R116_6-2 不得残留旧版双参数与前端口径过滤层', () => {
  assert.ok(!PANEL.includes('viewCategorySet'), '前端聚合层不得残留')
  assert.ok(!/card_id:/.test(WORKSPACE), '工作台不得再传旧版 card_id')
  assert.ok(!/start_date/.test(WORKSPACE), '工作台不得再传旧版时间区间')
  assert.ok(!PANEL.includes('ALL_CATEGORY'), '旧版「全部分类」哨兵已由 module:all 取代')
})

test('R116_6-3 卡片与分类在同一键轴上互斥（不会 AND 叠加）', () => {
  // 视角键是单一字符串，物理上不可能同时表达「整卡 + 单分类」。
  assert.match(API, /type:\s*'module' \| 'card' \| 'category'/, '视角类型必须三选一')
  // 第 117-B11 轮：默认视角改为「有快照则恢复快照，否则全局总览」
  assert.match(WORKSPACE, /activeScopeKey = ref\(bootCtx\?\.scopeKey \|\| 'module:all'\)/,
    '默认视角必须是全局总览（有快照时恢复快照）')
  // 切视角只改一个键，且重算剔除集合（上一视角的剔除不该带到新视角）
  const idx = WORKSPACE.indexOf('async function selectScope')
  assert.ok(idx > 0, '必须有 selectScope')
  const body = WORKSPACE.slice(idx, idx + 500)
  // 第 117-B4 轮起：单子分类卡片会先解析成它的唯一子分类（target），
  // 再写进 activeScopeKey —— 断言改成「写的是解析后的那个键」。
  assert.match(body, /activeScopeKey\.value = target/, '切视角只改键')
  assert.match(body, /excludeCategories\.value = \[\]/, '切视角必须清空剔除分类')
})

test('R116_6-4 「全部」用固定键 module:all，不是空串', () => {
  assert.match(API, /module:all/, '接口层必须以 module:all 作为全局键（与后端常量一致）')
  assert.match(WORKSPACE, /'module:all'/, '工作台默认键必须是 module:all')
  assert.ok(!/activeScopeKey = ref\(''\)/.test(WORKSPACE), '不得用空串表示「全部」')
})