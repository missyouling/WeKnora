// 第 116.6 轮：三项 P0 止血的前端契约测试。
//
// 本轮是「极速止血」，前端只改了两处：
//   ① `InvoiceAnalyticsPanel.vue` 整卡恢复传 card_id（配合后端 SQL 过滤）；
//   ② 移除 116.5 轮为「整卡拉全量」临时加的前端聚合层。
//
// 这里只锁这两条契约，不重复覆盖 116.5 已有的视觉/交互断言。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const PANEL = fs.readFileSync(path.join(HERE, 'InvoiceAnalyticsPanel.vue'), 'utf8')

test('R116_6-1 整卡查询必须传 card_id（不再拉全量）', () => {
  // 116.5 轮曾因后端 card_id 语义不符而「整卡不传过滤」，导致整卡视图
  // 仍显示全局金额。116.6 后端已支持 card_id → 子分类集合的 SQL IN 过滤，
  // 前端必须恢复传参，否则整卡口径永远是全局。
  assert.match(
    PANEL,
    /card_id:\s*isCardScope\s*\?/,
    '整卡场景必须把 cardId 传给 getInvoiceAnalytics',
  )
  assert.match(
    PANEL,
    /const isCardScope = !!asCard && \(viewMode\.value === 'multi' \|\| viewMode\.value === 'toll'\)/,
    'isCardScope 必须只覆盖 multi / toll 两种整卡视图',
  )
})

test('R116_6-2 不得残留 116.5 的「整卡拉全量」前端聚合层', () => {
  // viewCategorySet 是 116.5 的临时妥协：后端拿不到卡片过滤，
  // 于是前端按子分类集合「假装」过滤。后端修复后它必须消失，
  // 否则会形成第二份过滤口径（与 SQL 侧不一致时产生错算）。
  assert.ok(
    !PANEL.includes('viewCategorySet'),
    'viewCategorySet 已随 card_id 后端修复一并移除，不得残留',
  )
  // 供应商 Top10 必须直接取后端结果，不再做前端二次裁剪。
  assert.match(
    PANEL,
    /const sellers = computed<any\[\]>\(\(\) => resp\.value\?\.sellers_top10 \|\| \[\]\)/,
    '供应商排行必须直接使用后端口径',
  )
})

test('R116_6-3 整卡与单分类的筛选参数互斥', () => {
  // 同一次请求里同时带 card_id 与 category 会让后端两个条件 AND 叠加，
  // 结果恒为空（用户看到「整卡无数据」）。二者必须互斥。
  assert.match(
    PANEL,
    /category:\s*!isCardScope && catVal && catVal !== ALL_CATEGORY \? catVal : undefined/,
    '整卡时不得同时传 category',
  )
})

test('R116_6-4 「全部分类」仍用哨兵值而非空串', () => {
  // TDesign 把空串当「未选择」，会让下拉回退到上一次的值（116.5 真机踩过）。
  assert.match(PANEL, /const ALL_CATEGORY = '__all__'/, '全部分类哨兵值必须保留')
  assert.match(
    PANEL,
    /if \(!v \|\| v === ALL_CATEGORY\) return 'all'/,
    'viewMode 必须把哨兵值识别为全局视图',
  )
})
