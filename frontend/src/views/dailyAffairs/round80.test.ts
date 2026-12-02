/**
 * 第 80 轮单测：
 *  ① 工业表计分组键归一（production ↔ 工商业 视为同类，防第 77 轮归一后 UI 空表）
 *  ② 表计类型筛选「全部类型」哨兵值（'__all__' 不得被 t-select 当未选中）
 *  ③ 内容感知自适应列宽（width=0：短数字紧缩、长文本不截断；width>0 严格固定）
 *  ④ 抽屉底栏统一 / 起止度两列 / 无红字校验的结构断言
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (f: string) => readFileSync(join(HERE, f), 'utf8')

import {
  METER_KIND_ALL_SENTINEL,
  meterKindFilterOptions,
  meterKindOf,
  sameMeterKind,
} from './meterKind'
import { computeAutoColumnWidth, textRenderWidth } from './columnWidth'

// ---------- ① 工业表计分组键归一 ----------
test('meterKindOf：production 与 工商业 归一到同一分组键', () => {
  assert.equal(meterKindOf('production'), meterKindOf('工商业'))
  assert.equal(meterKindOf('工商业'), '工商业')
})

test('sameMeterKind：第 77 轮归一后的「工商业」与旧值 production 视为同类', () => {
  assert.equal(sameMeterKind('工商业', 'production'), true)
  assert.equal(sameMeterKind('production', '工商业'), true)
  assert.equal(sameMeterKind('工商业', '工商业'), true)
  assert.equal(sameMeterKind('dorm', '工商业'), false)
  assert.equal(sameMeterKind('custom1', 'production'), false)
})

test('meterKindOf：空值与未知类型不误判为工商业', () => {
  assert.equal(meterKindOf(''), '')
  assert.equal(meterKindOf(undefined), '')
  assert.equal(meterKindOf('custom1'), 'custom1')
})

// ---------- ② 「全部类型」哨兵 ----------
test('METER_KIND_ALL_SENTINEL 必须是非空哨兵（t-select 空串会显示 placeholder）', () => {
  assert.equal(METER_KIND_ALL_SENTINEL, '__all__')
  assert.notEqual(METER_KIND_ALL_SENTINEL, '')
})

test('meterKindFilterOptions：首项为 全部类型/__all__，其余为真实类型', () => {
  const opts = meterKindFilterOptions(['工商业', 'dorm'])
  assert.deepEqual(opts[0], { label: '全部类型', value: METER_KIND_ALL_SENTINEL })
  assert.deepEqual(opts.slice(1), [
    { label: '工商业', value: '工商业' },
    { label: 'dorm', value: 'dorm' },
  ])
})

// ---------- ③ 内容感知自适应列宽 ----------
// 全角字符约 2 倍半角；用统一估算函数验证相对关系
test('textRenderWidth：中文全角宽 > 数字半角宽', () => {
  const cn = textRenderWidth('水表名称')
  const num = textRenderWidth('1234')
  assert.ok(cn > num, `中文 ${cn} 应大于数字 ${num}`)
})

test('computeAutoColumnWidth：短数字列紧缩到 54~76px（不虚胖）', () => {
  // 第 84 轮口径：字符宽 13.5/7.8、padding 18、buffer 6、自然宽下限 60。
  // 上界从 84 收到 76（用户实测目标「起度/止度/倍率/单价/补差 54~68」的上沿）。
  for (const v of ['1', '200', '5.22', '0.00']) {
    const w = computeAutoColumnWidth({ label: '倍率', values: [v], width: 0 })
    assert.ok(w >= 54 && w <= 76, `${v} → ${w}px 应落在 54~76`)
  }
})

test('computeAutoColumnWidth：长文本列撑足宽度（公租房19-23-14 不被截断）', () => {
  const w = computeAutoColumnWidth({
    label: '水表名称',
    values: ['公租房19-23-14'],
    width: 0,
  })
  assert.ok(w >= textRenderWidth('公租房19-23-14'), `长文本列 ${w}px 必须容纳完整文本`)
})

test('computeAutoColumnWidth：width>0 严格按配置像素返回', () => {
  assert.equal(computeAutoColumnWidth({ label: '使用单位', values: ['重庆星达铜业'], width: 130 }), 130)
  assert.equal(computeAutoColumnWidth({ label: '单价', values: ['5.22'], width: 90 }), 90)
})

test('computeAutoColumnWidth：0 不再回退统一 120/140 固定宽', () => {
  const short = computeAutoColumnWidth({ label: '补差', values: ['0'], width: 0 })
  const long = computeAutoColumnWidth({ label: '水表名称', values: ['公租房19-23-14'], width: 0 })
  assert.notEqual(short, 120)
  assert.notEqual(short, long, '不同内容必须算出不同宽度')
})

test('computeAutoColumnWidth：表头比内容宽时以表头为准', () => {
  const w = computeAutoColumnWidth({ label: '交易后余额', values: ['1'], width: 0 })
  assert.ok(w >= textRenderWidth('交易后余额'), '表头不得被截断')
})

test('computeAutoColumnWidth：第 81 轮起 minW/maxW 由固定口径取代', () => {
  // 第 84 轮口径：下限 MIN_NATURAL_WIDTH=60，长文本上限 LONG_TEXT_CAP=220
  const tiny = computeAutoColumnWidth({ label: 'A', values: ['1'], width: 0 })
  assert.ok(tiny >= 60, `最小宽不得低于 60，实际 ${tiny}`)
  const huge = computeAutoColumnWidth({ label: 'X', values: ['超'.repeat(120)], width: 0 })
  assert.equal(huge, 220, '超长内容必须被 LONG_TEXT_CAP=220 夹住')
})

test('computeAutoColumnWidth：空行集不崩且不小于表头宽', () => {
  const w = computeAutoColumnWidth({ label: '车牌号', values: [], width: 0 })
  assert.ok(w >= textRenderWidth('车牌号'))
})

// ---------- ④ 结构与铁律断言 ----------
test('MeterSettingsPanel 分组键必须归一（禁止 g.key === m.meter_kind 裸比较）', () => {
  const src = read('MeterSettingsPanel.vue')
  assert.match(src, /meterKindOf|sameMeterKind/, '必须走归一函数，否则第 77 轮归一后 UI 恒空')
  assert.doesNotMatch(
    src,
    /groups\.find\(g => g\.key === m\.meter_kind\)/,
    '裸比较会让 key=production 永远匹配不到 meter_kind=工商业',
  )
})

test('MeterSettingsPanel 统一保存必须有 dirty 守卫（未修改标签不得提交）', () => {
  const src = read('MeterSettingsPanel.vue')
  assert.match(src, /dirty/i, '保存链路必须存在 dirty 判据')
  // 防空数组覆写：保存前必须校验本介质已加载
  assert.match(src, /loadedCategories|loadedCategory|loadedSet/, '必须记录已加载介质，未加载不得保存')
})

test('空值渲染铁律：MeterSettingsPanel 不得出现「—」占位', () => {
  const src = read('MeterSettingsPanel.vue')
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
  assert.doesNotMatch(code, />\s*—\s*</, '空值必须渲染空白，不得输出 —')
})

test('能耗记录抽屉：起度/止度必须同一网格行（两列布局）', () => {
  const src = read('MeterRecordDrawer.vue')
  assert.match(src, /起度/, '抽屉必须含起度')
  assert.match(src, /止度/, '抽屉必须含止度')
  // 禁止把起度/止度各自包成整行（field--full 之类）
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
  assert.doesNotMatch(code, /起度[\s\S]{0,200}full-width/, '起度不得占用整行')
})

test('能耗记录抽屉：校验只变色不输红字文案', () => {
  const src = read('MeterRecordDrawer.vue')
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
  assert.doesNotMatch(code, /止度不得小于起度|止度不能小于起度/, '禁止红字文案，只用 status=error')
  assert.match(code, /status/, '必须有 status 错误态绑定')
})

test('能耗记录抽屉：不得出现冗余辅助文案', () => {
  const src = read('MeterRecordDrawer.vue')
  for (const banned of ['自动计算', '补差金额，可为负', '（止度 - 起度）', '选填']) {
    assert.ok(!src.includes(banned), `禁止出现冗余文案「${banned}」`)
  }
})

test('BusinessFilterBar 全部类选项必须用非空哨兵值', () => {
  const src = read('BusinessFilterBar.vue')
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
  // 不得把「全部XX」选项的 value 写成空串
  assert.doesNotMatch(code, /label:\s*['"]全部[^'"]*['"]\s*,\s*value:\s*['"]{2}/,
    '「全部XX」选项的 value 不得为空的字符串，否则 t-select 会显示 placeholder')
})
