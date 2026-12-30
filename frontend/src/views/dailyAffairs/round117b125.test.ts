// 第 117-B12.5 轮前端单测：所属期默认值计算 + 保存锁定收窄纯函数。
//
// 事故：
//   · 详情抽屉把「所属期改回分类默认规则值 / 仅补空所属期」误置 locked=true；
//   · accounting_period_locked 泄漏进 fields 动态桶。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  defaultAccountingPeriod,
  resolveAccountingPeriodOnSave,
  pickDynamicFields,
  STD_DATA_KEYS,
} from './businessDetailForm'

test('R117B125-1 defaultAccountingPeriod：当月/上月/跨年/非法日期', () => {
  assert.equal(defaultAccountingPeriod('2026-12-05', false), '2026-12')
  assert.equal(defaultAccountingPeriod('2026-12-05', true), '2026-11')
  assert.equal(defaultAccountingPeriod('2026-01-08', true), '2025-12')
  assert.equal(defaultAccountingPeriod('2026-01-08', false), '2026-01')
  assert.equal(defaultAccountingPeriod('', true), '')
  assert.equal(defaultAccountingPeriod('2026-02-30', false), '', '非法日期必须返回空串，禁止伪造')
  assert.equal(defaultAccountingPeriod('not-a-date', true), '')
})

test('R117B125-2 未改所属期（仅改其它字段）绝不误锁', () => {
  const r = resolveAccountingPeriodOnSave({
    origPeriod: '2026-11', nextPeriod: '2026-11', defaultPeriod: '2026-11', origLocked: false,
  })
  assert.deepEqual(r, { period: '2026-11', locked: false })
})

test('R117B125-3 手动改为非默认值 → 锁定；再改回默认值 → 解锁', () => {
  const locked = resolveAccountingPeriodOnSave({
    origPeriod: '2026-10', nextPeriod: '2026-11', defaultPeriod: '2026-10', origLocked: false,
  })
  assert.deepEqual(locked, { period: '2026-11', locked: true })
  const back = resolveAccountingPeriodOnSave({
    origPeriod: '2026-11', nextPeriod: '2026-10', defaultPeriod: '2026-10', origLocked: true,
  })
  assert.deepEqual(back, { period: '2026-10', locked: false }, '改回默认规则值必须解除锁定')
})

test('R117B125-4 默认值即使被「改动」也不锁定（含空值补默认）', () => {
  const r1 = resolveAccountingPeriodOnSave({
    origPeriod: '', nextPeriod: '2026-11', defaultPeriod: '2026-11', origLocked: false,
  })
  assert.deepEqual(r1, { period: '2026-11', locked: false }, '空值补默认值不应锁定')
  const r2 = resolveAccountingPeriodOnSave({
    origPeriod: '2026-11', nextPeriod: '2026-11', defaultPeriod: '2026-11', origLocked: true,
  })
  assert.deepEqual(r2, { period: '2026-11', locked: false }, '既有误锁等于默认值时应解除')
})

test('R117B125-5 清空所属期 → 回到分类默认值并解除锁定', () => {
  const r = resolveAccountingPeriodOnSave({
    origPeriod: '2026-11', nextPeriod: '', defaultPeriod: '2026-10', origLocked: true,
  })
  assert.deepEqual(r, { period: '2026-10', locked: false })
  const empty = resolveAccountingPeriodOnSave({
    origPeriod: '', nextPeriod: '', defaultPeriod: '', origLocked: true,
  })
  assert.deepEqual(empty, { period: '', locked: false })
})

test('R117B125-6 已有非默认锁定值未改动 → 保留锁定', () => {
  const r = resolveAccountingPeriodOnSave({
    origPeriod: '2026-11', nextPeriod: '2026-11', defaultPeriod: '2026-10', origLocked: true,
  })
  assert.deepEqual(r, { period: '2026-11', locked: true })
})

test('R117B125-7 accounting_period_locked 不得泄漏进 fields 动态桶', () => {
  assert.ok(STD_DATA_KEYS.includes('accounting_period_locked'))
  const dyn = pickDynamicFields({
    invoiceNo: '1', accounting_period: '2026-11', accounting_period_locked: false, customX: 'v',
  })
  assert.equal('accounting_period_locked' in dyn, false)
  assert.equal('accounting_period' in dyn, false)
  assert.equal(dyn.customX, 'v')
})
