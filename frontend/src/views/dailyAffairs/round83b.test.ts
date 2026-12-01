/**
 * 第 83 轮回归单测（两个阻塞项）。
 *
 * ① 合计行：金额列必须可合计，但「比率」语义（折扣率/单价/税率）不可合计
 * ② 列表隔离：成本 4 卡片必须按当前卡片传 sub_category，禁止串页
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (f: string) => readFileSync(join(HERE, f), 'utf8')

// ---- ① 合计判定 ----
import { isSummableColumn } from './listSummary'

test('金额列可合计：油品折扣（金额）必须进入合计行', () => {
  const col = { key: '油品折扣', label: '油品折扣', fieldType: 'amount' }
  assert.equal(isSummableColumn(col as any), true, '「油品折扣」是金额，必须可合计（真机曾空白）')
})

test('金额列可合计：应收 / 实付 / 油量 / 充电量 / 总费用', () => {
  for (const [key, label, fieldType] of [
    ['油品应收金额', '油品应收金额', 'amount'],
    ['实付金额', '实付金额', 'amount'],
    ['油量', '油量', 'number'],
    ['充电量', '充电量', 'number'],
    ['总费用', '总费用', 'amount'],
    ['运费', '运费', 'amount'],
    ['理赔金额', '理赔金额', 'amount'],
  ]) {
    assert.equal(isSummableColumn({ key, label, fieldType } as any), true, `${label} 必须可合计`)
  }
})

test('比率语义不可合计：折扣率 / 折扣比例 / 单价 / 税率 / 倍率', () => {
  for (const label of ['折扣率', '折扣比例', '单价', '税率', '倍率', '起度', '止度']) {
    assert.equal(isSummableColumn({ key: label, label, fieldType: 'amount' } as any), false,
      `${label} 是比率/读数，不应进合计`)
  }
})

test('号码类永不可合计：卡号 / 账号 / 订单号 / 充电订单号 / 手机号', () => {
  for (const label of ['卡号', '账号', '订单号', '充电订单号', '手机号', '司机编号']) {
    assert.equal(isSummableColumn({ key: label, label, fieldType: 'number' } as any), false,
      `${label} 是号码，即便误标 number 也不能求和`)
  }
})

test('listSummary：NON_SUMMABLE_LABEL 不得再出现裸「折扣」', () => {
  const src = read('listSummary.ts')
  const m = src.match(/const NON_SUMMABLE_LABEL = \/(.+)\//)
  assert.ok(m, '必须存在 NON_SUMMABLE_LABEL')
  const body = m![1]
  assert.ok(!/(?<!率)(?<!比例)折扣(?!率|比例)/.test(body),
    '正则里不得有裸「折扣」（会误伤金额型的油品折扣）')
  assert.ok(/折扣率/.test(body), '必须保留「折扣率」拦截')
})

test('listSummary：amount 与 number 都参与 raw 取值（否则合计恒 0）', () => {
  const src = read('fleetColumns.ts')
  assert.match(src, /dataType === 'number' \|\| dataType === 'amount'/, 'raw 必须同时认 number 与 amount')
})

// ---- ② 列表隔离 ----
test('成本 4 卡片：列表必须按当前卡片传 sub_category（禁止串页）', () => {
  const src = read('FleetRecordList.vue')
  assert.match(
    src,
    /sub_category: \(isArchive\.value \|\| isCostScope\.value\) \? activeCategoryName\.value \|\| undefined : undefined/,
    '成本管理必须与档案类一样按当前分类过滤',
  )
})

test('成本 4 卡片：pageSize 随菜单切换重置（否则合计只算当前页）', () => {
  const src = read('FleetRecordList.vue')
  assert.match(src, /pageSize\.value = rt === 'cost' \? 100 : 20/, '切到成本必须把每页条数提到 100')
})
