// 第 112 轮前端契约：分时电表四时段录入口径（纯函数 + 组件门控 + 保存链路）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  TOU_PERIODS, fmtGrouped, fmtNum, invalidTouKeys, periodUsage, safeRate, touInvalidMessage, touTotals,
} from './timeOfUseReadings'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const DRAWER = read('./MeterRecordDrawer.vue')
const TAB = read('./UtilityMeterTab.vue')
const TABLE = read('./TimeOfUseReadingTable.vue')

/** 2026-10 持睿工业分表1 的真实存量值（真库取证） */
const CR_E001 = {
  deepPrev: 1859, deepCurr: 1898,
  peakPrev: 5525, peakCurr: 5634,
  flatPrev: 7411, flatCurr: 7565,
  valleyPrev: 7393, valleyCurr: 7538,
}

test('R112-1 四时段顺序与后端键一一对应（尖/峰/平/谷 → deep/peak/flat/valley）', () => {
  assert.deepEqual(TOU_PERIODS.map((p) => p.label), ['尖', '峰', '平', '谷'])
  assert.deepEqual(TOU_PERIODS.map((p) => p.key), ['deep', 'peak', 'flat', 'valley'])
  assert.deepEqual(TOU_PERIODS.map((p) => p.prevKey), ['deepPrev', 'peakPrev', 'flatPrev', 'valleyPrev'])
  assert.deepEqual(TOU_PERIODS.map((p) => p.currKey), ['deepCurr', 'peakCurr', 'flatCurr', 'valleyCurr'])
})

test('R112-2 时段电量 =（止度 − 起度）× 倍率，与票面 200 倍率一致', () => {
  // 持睿工业分表1：尖 (1898−1859)×200 = 7,800
  assert.equal(periodUsage(1859, 1898, 200), 7800)
  // 峰 (5634−5525)×200 = 21,800
  assert.equal(periodUsage(5525, 5634, 200), 21800)
  // 浮点尾差必须被吃掉：(0.3−0.1)×1 不能是 0.20000000000000004
  assert.equal(periodUsage(0.1, 0.3, 1), 0.2)
})

test('R112-3 合计行：总起度 22188 / 总止度 22635 / 总电量 89400（真库口径）', () => {
  const t = touTotals(CR_E001, 200)
  assert.equal(t.prev, 22188, '总起度必须是四段上期之和')
  assert.equal(t.curr, 22635, '总止度必须是四段本期之和')
  assert.equal(t.usage, 89400, '总电量必须是四段电量之和')
})

test('R112-4 倍率兜底：0 / 负数 / 非法一律按 1（与后端 computeMeterItem 同口径）', () => {
  assert.equal(safeRate(0), 1)
  assert.equal(safeRate(-5), 1)
  assert.equal(safeRate('x'), 1)
  assert.equal(safeRate('200'), 200)
  assert.equal(periodUsage(0, 10, 0), 10)
})

test('R112-5 负电量必须点名时段（单个 / 多个）', () => {
  assert.deepEqual(invalidTouKeys({ ...CR_E001, peakCurr: 5000 }), ['peak'])
  assert.equal(touInvalidMessage(['peak']), '峰时段止度不能小于起度')
  const multi = { ...CR_E001, deepCurr: 1800, valleyCurr: 7000 }
  assert.deepEqual(invalidTouKeys(multi), ['deep', 'valley'])
  assert.equal(touInvalidMessage(['deep', 'valley']), '尖、谷时段止度不能小于起度')
  assert.equal(touInvalidMessage([]), '')
  // 止度 = 起度（当月零用量）是合法录入
  assert.deepEqual(invalidTouKeys({ deepPrev: 1, deepCurr: 1, peakPrev: 2, peakCurr: 2, flatPrev: 3, flatCurr: 3, valleyPrev: 4, valleyCurr: 4 }), [])
})

test('R112-6 数字展示：整数不带小数、两位封顶、千分位', () => {
  assert.equal(fmtNum(89400), '89400')
  assert.equal(fmtNum(0.2), '0.2')
  assert.equal(fmtGrouped(89400), '89,400')
  assert.equal(fmtGrouped(22188), '22,188')
})

test('R112-7 抽屉只在分时电表下渲染四时段表，普通表走起度/止度', () => {
  assert.match(DRAWER, /v-if="f\.spec\.kind === 'readings' && isTimeMeter"/)
  assert.match(DRAWER, /<TimeOfUseReadingTable :form="form" :rate="formRate"/)
  // 旧的四个堆叠表单项必须已被替换（否则两套 UI 并存）
  assert.ok(!DRAWER.includes('mr-period-pair'), '旧的成对表单项必须删除')
  // 普通表分支仍在
  assert.match(DRAWER, /v-else-if="f\.spec\.kind === 'readings'"/)
  assert.match(DRAWER, /form\.startReading|form\[.startReading.\]/)
})

test('R112-8 录入表结构：表头五列 + 四行 + 合计行，且带稳定测试钩子', () => {
  for (const hook of ['data-tou-table', 'data-tou-caption', 'data-tou-row', 'data-tou-prev',
    'data-tou-curr', 'data-tou-rate', 'data-tou-usage', 'data-tou-total',
    'data-tou-sum-prev', 'data-tou-sum-curr', 'data-tou-sum-usage']) {
    assert.ok(TABLE.includes(hook), `缺少钩子 ${hook}`)
  }
  assert.match(TABLE, /v-for="p in TOU_PERIODS"/, '必须按四时段渲染')
  assert.match(TABLE, /时段电量 \({{ unitLabel }}\)/, '表头必须写明单位')
})

test('R112-9 保存时负电量拦截文案指向具体时段（不再是一句笼统的「止度不得小于起度」）', () => {
  assert.match(TAB, /touInvalidMessage\(labels\)/)
  assert.match(TAB, /invalidTouKeys\(form\.value\)/)
})

test('R112-10 保存载荷仍带四段起止度（落库契约不变）', () => {
  for (const key of ['deep_prev', 'deep_curr', 'peak_prev', 'peak_curr',
    'flat_prev', 'flat_curr', 'valley_prev', 'valley_curr']) {
    assert.ok(TAB.includes(key), `保存载荷缺少 ${key}`)
  }
})

test('R112-11 上月止度自动带出：分时表按四段 deep_curr 等预填起度', () => {
  assert.match(TAB, /prev\?\.deep_curr \?\? 0/)
  assert.match(TAB, /prev\?\.peak_curr \?\? 0/)
  assert.match(TAB, /prev\?\.flat_curr \?\? 0/)
  assert.match(TAB, /prev\?\.valley_curr \?\? 0/)
  // 止度同步预填为起度，避免一打开就是「止度 < 起度」的红色报错
  assert.match(TAB, /form\.value\.deepCurr = form\.value\.deepPrev/)
})
