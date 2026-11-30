/**
 * 第 81 轮：列宽自适应引擎精准校准。
 *
 * 上一轮（第 80 轮）的两处偏差：
 *   ① 纯数字列被强行封顶 84px —— 5 字表头（垃圾处置费 / 二次供水费 /
 *      污水处理费）在 84px 里放不下，表头被省略成「垃圾处置…」；
 *   ② 只有「纯数字列」紧缩、其余文本列拿 minWidth 吸收富余宽 ——
 *      宽屏下富余宽全灌进少数几列，`抄表人`（李永娇 3 字）被拉到 108px 虚胖，
 *      而配置 160 的固定列仍可能被 table-layout:fixed 等比拉伸。
 *
 * 本轮口径（唯一）：所有列都算 naturalWidth，全部显式 width；
 * 富余宽度只做「克制均摊」（每列 <=16px），剩下的交给 spacer 弹性列。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (f: string) => readFileSync(join(HERE, f), 'utf8')

import {
  CELL_H_PADDING,
  HEADER_BUFFER,
  CONTENT_BUFFER,
  LONG_TEXT_CAP,
  MIN_NATURAL_WIDTH,
  computeAutoColumnWidth,
  headerMinWidthOf,
  naturalWidthOf,
  distributeSurplus,
  textRenderWidth,
} from './columnWidth'

// ---------- 常量口径 ----------
test('常量口径：padding 24 / 表头 buffer 10 / 内容 buffer 8 / 长文本上限 260', () => {
  assert.equal(CELL_H_PADDING, 24)
  assert.equal(HEADER_BUFFER, 10)
  assert.equal(CONTENT_BUFFER, 8)
  assert.equal(LONG_TEXT_CAP, 260)
  assert.equal(MIN_NATURAL_WIDTH, 64)
})

// ---------- ① 5 字表头零截断（上一轮 84px 封顶的直接受害者）----------
for (const label of ['垃圾处置费', '二次供水费', '污水处理费']) {
  test(`表头零截断：${label} 自然宽 >= 102px（84px 封顶必须废除）`, () => {
    const w = computeAutoColumnWidth({ label, values: ['0', '0.00'], width: 0 })
    assert.ok(w >= 102, `${label} 只给到 ${w}px，5 字表头会省略`)
    assert.ok(w <= 116, `${label} 给到 ${w}px 过宽，短数字列不该虚胖`)
    // 表头文本本身必须放得下
    assert.ok(w >= textRenderWidth(label) + CELL_H_PADDING, '表头渲染宽度必须被容纳')
  })
}

// ---------- ② 精确自然宽（实测目标区间）----------
const CASES: Array<{ label: string; value: string; lo: number; hi: number }> = [
  { label: '账单月份', value: '2026-10', lo: 86, hi: 100 },
  { label: '抄表日期', value: '2026-11-02', lo: 104, hi: 118 },
  { label: '水表名称', value: '公租房19-23-14', lo: 130, hi: 152 },
  { label: '水表编号', value: 'W19235', lo: 86, hi: 102 },
  { label: '抄表人', value: '李永娇', lo: 78, hi: 94 },
  { label: '抄表方式', value: '手动抄表', lo: 88, hi: 102 },
];
for (const c of CASES) {
  test(`自然宽精准：${c.label}（${c.value}）落在 ${c.lo}~${c.hi}px`, () => {
    const w = computeAutoColumnWidth({ label: c.label, values: [c.value], width: 0 })
    assert.ok(w >= c.lo && w <= c.hi, `${c.label} 得到 ${w}px，期望 ${c.lo}~${c.hi}`)
  })
}

// 真实量级的值：起度约 4 位、倍率 3 位、单价两位小数、补差 0
const NUMERIC_CASES: Array<[string, string]> = [
  ['起度', '1200'], ['止度', '1350'], ['倍率', '200'], ['单价', '5.22'], ['补差', '0'],
]
for (const [label, value] of NUMERIC_CASES) {
  test(`短数字列紧缩：${label}（${value}）落在 64~82px`, () => {
    const w = computeAutoColumnWidth({ label, values: [value], width: 0 })
    assert.ok(w >= 64 && w <= 82, `${label} 得到 ${w}px`)
  })
}

// ---------- ③ 长文本不截断 + 上限 ----------
test('长文本：公租房19-23-14 完整容纳（不省略）', () => {
  const w = computeAutoColumnWidth({ label: '水表名称', values: ['公租房19-23-14'], width: 0 })
  assert.ok(w >= textRenderWidth('公租房19-23-14') + CELL_H_PADDING, '长文本必须完整显示')
})

test('长文本：超长备注被 LONG_TEXT_CAP=260 夹住（不撑爆表格）', () => {
  const long = '这是一段非常长的备注文字'.repeat(20)
  const w = computeAutoColumnWidth({ label: '备注', values: [long], width: 0 })
  assert.equal(w, LONG_TEXT_CAP, `超长文本应夹到 ${LONG_TEXT_CAP}`)
})

// ---------- ④ width > 0 严格固定（富余宽度绝不拉伸）----------
test('width>0 严格返回配置值（160 就是 160）', () => {
  assert.equal(computeAutoColumnWidth({ label: '使用单位', values: ['重庆星达铜业有限公司'], width: 160 }), 160)
  assert.equal(computeAutoColumnWidth({ label: '使用单位', values: ['重庆星达铜业有限公司'], width: 160, containerWidth: 3000 }), 160)
  assert.equal(computeAutoColumnWidth({ label: '单价', values: ['5.22'], width: 90, containerWidth: 3000 }), 90)
})

test('width>0 仍受 60~600 安全夹取（防误输入撑爆）', () => {
  assert.equal(computeAutoColumnWidth({ label: 'X', values: ['1'], width: 10 }), 60)
  assert.equal(computeAutoColumnWidth({ label: 'X', values: ['1'], width: 9999 }), 600)
})

// ---------- ⑤ 富余宽度克制均摊 ----------
test('distributeSurplus：富余均摊给自适应列，每列增幅 <= 16px', () => {
  const natural = [130, 94, 112, 94, 79, 64, 64];
  const extra = distributeSurplus(natural, [false, true, true, true, true, true, true], 800)
  // 总自然宽 637，容器 800 → 富余 163，6 个自适应列均摊 27.2 → 被 16 上限截断后每列 16
  assert.equal(extra.length, natural.length)
  extra.forEach((e, i) => {
    if (![false, true, true, true, true, true, true][i]) assert.equal(e, 0, '固定列增幅必须为 0')
    else assert.ok(e <= 16, `自适应列增幅 ${e} 超过 16px 上限`)
  })
  assert.ok(extra.some((e) => e > 0), '富余应该被分摊掉一部分')
})

test('distributeSurplus：无富余时全部为 0（sum >= container 不拉伸）', () => {
  const extra = distributeSurplus([200, 200, 200], [true, true, true], 600)
  assert.deepEqual(extra, [0, 0, 0])
  const extra2 = distributeSurplus([200, 200, 200], [true, true, true], 500)
  assert.deepEqual(extra2, [0, 0, 0], '容器更窄时也不能压缩列宽')
})

test('distributeSurplus：无自适应列时富余不分配给固定列', () => {
  const extra = distributeSurplus([160, 160], [false, false], 1000)
  assert.deepEqual(extra, [0, 0])
})

// ---------- ⑥ 辅助函数 ----------
test('headerMinWidthOf = measure(label) + 24 + 10', () => {
  assert.equal(headerMinWidthOf('垃圾处置费'), textRenderWidth('垃圾处置费') + CELL_H_PADDING + HEADER_BUFFER)
})

test('naturalWidthOf 取 header/content/64 三者最大', () => {
  const w = naturalWidthOf('抄表人', ['李永娇'])
  assert.equal(w, Math.max(headerMinWidthOf('抄表人'), textRenderWidth('李永娇') + CELL_H_PADDING + CONTENT_BUFFER, MIN_NATURAL_WIDTH))
})

test('空行集：仍按表头保底，不塌成 64', () => {
  const w = computeAutoColumnWidth({ label: '垃圾处置费', values: [], width: 0 })
  assert.ok(w >= 102, `空数据也必须有 5 字表头的宽度，实际 ${w}`)
})

// ---------- ⑦ 结构断言：页面必须传真实行值 + 全部列显式 width ----------
test('UtilityMeterTab：列宽计算必须传真实行值（严禁空数组）', () => {
  const src = read('UtilityMeterTab.vue')
  assert.doesNotMatch(src, /colWidthOf\([^)]*,\s*\[\s*\]\s*\)/, '严禁 colWidthOf(..., [])')
  assert.match(src, /displayRows\.value\.slice/, '必须从 displayRows 采样真实值')
})

test('UtilityMeterTab：不得再用 minWidth 双轨（改为全部 width）', () => {
  const src = read('UtilityMeterTab.vue')
  assert.doesNotMatch(src, /minWidth:\s*autoW/, '富余宽度不再靠 minWidth 倾倒给文本列')
  assert.match(src, /width:/, '所有业务列都显式给 width')
})

test('UtilityMeterTab：存在 __spacer__ 弹性填充列', () => {
  const src = read('UtilityMeterTab.vue')
  assert.match(src, /__spacer__/, '必须追加 spacer 弹性列吸收剩余空白')
})
