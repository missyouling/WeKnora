import test from 'node:test'
import assert from 'node:assert/strict'
import { formatDate, formatDateTime, formatCellDateTime } from './formatDateTime'

const ISO = '2026-11-07T20:12:33.37663+08:00'

test('formatDateTime：ISO8601 带微秒与时区 → YYYY-MM-DD HH:mm:ss', () => {
  assert.equal(formatDateTime(ISO), '2026-11-07 20:12:33')
})

test('formatDateTime：空格分隔的时间戳同样归一', () => {
  assert.equal(formatDateTime('2018-07-01 00:00:00'), '2018-07-01 00:00:00')
})

test('formatDate：日期时间戳 → YYYY-MM-DD', () => {
  assert.equal(formatDate('2018-07-01 00:00:00'), '2018-07-01')
  assert.equal(formatDate(ISO), '2026-11-07')
})

test('formatDate：单位数月日补零、斜杠格式', () => {
  assert.equal(formatDate('2026/7/9'), '2026-07-09')
  assert.equal(formatDate('2026-7-9 09:05:00'), '2026-07-09')
})

test('空值与非法值返回空串，绝不回显原串', () => {
  for (const v of [null, undefined, '', '   ', 'not-a-date']) {
    assert.equal(formatDateTime(v), '')
    assert.equal(formatDate(v), '')
  }
  assert.equal(formatDateTime('？？？'), '')
})

test('任何输出都不含 T / 微秒小数 / +08:00', () => {
  for (const out of [formatDateTime(ISO), formatDate(ISO), formatCellDateTime('创建时间', ISO), formatCellDateTime('入职日期', ISO)]) {
    assert.ok(!/\d{4}-\d{2}-\d{2}T/.test(out), out)
    assert.ok(!/\.\d{5,}/.test(out), out)
    assert.ok(!/[+-]\d{2}:\d{2}/.test(out), out)
  }
})

test('formatCellDateTime：按列名分派', () => {
  assert.equal(formatCellDateTime('创建时间', ISO), '2026-11-07 20:12:33')
  assert.equal(formatCellDateTime('生成时间', ISO), '2026-11-07 20:12:33')
  assert.equal(formatCellDateTime('封存时间', ISO), '2026-11-07 20:12:33')
  assert.equal(formatCellDateTime('入职日期', '2018-07-01 00:00:00'), '2018-07-01')
  assert.equal(formatCellDateTime('离职日期', ISO), '2026-11-07')
  assert.equal(formatCellDateTime('普通列', 'abc'), 'abc')
  assert.equal(formatCellDateTime('创建时间', undefined), '')
})

// 第 58 轮：社保回盘表的「参保时间 / 出生日期 / 工作日期」本质是日期，
// 不能再拖 `00:00:00` 尾巴（真机图 5）。
test('参保时间/出生日期/工作日期只输出 YYYY-MM-DD', () => {
  for (const k of ['养老参保时间', '失业参保时间', '医疗参保时间', '工伤参保时间', '生育参保时间', '出生日期', '工作日期']) {
    assert.equal(formatCellDateTime(k, '2022-10-17 00:00:00'), '2022-10-17', k)
    assert.equal(formatCellDateTime(k, '2022-10-17T00:00:00.000+08:00'), '2022-10-17', k)
  }
  // 真正的「时间」列仍保留时分秒
  assert.equal(formatCellDateTime('创建时间', '2026-11-16 09:08:07'), '2026-11-16 09:08:07')
})

// ---- 第 84 轮：date 类型一律不带 00:00:00 ----
test('dataType=date 时即使列名不含「日期」也只输出 YYYY-MM-DD', () => {
  // 真机：交费截止 = 2026-11-09 00:00:00
  assert.equal(formatCellDateTime('交费截止', '2026-11-09 00:00:00', 'date'), '2026-11-09')
  assert.equal(formatCellDateTime('随便什么名', '2026-11-09T00:00:00Z', 'date'), '2026-11-09')
})

test('dataType=datetime 时保留时分秒', () => {
  assert.equal(formatCellDateTime('交费截止', '2026-11-09 13:05:07', 'datetime'), '2026-11-09 13:05:07')
})

test('「截止 / 到期」类列名兜底截到日（无 dataType 也不带时分秒）', () => {
  for (const label of ['交费截止', '合同到期', '保险到期', '有效期止']) {
    assert.equal(formatCellDateTime(label, '2026-11-09 00:00:00'), '2026-11-09', `${label} 不应带 00:00:00`)
  }
})

test('全站 date 列不出现 00:00:00 尾巴', () => {
  const samples = ['交费截止', '账单周期', '出险日期', '安装日期', '结案日期']
  for (const label of samples) {
    const out = formatCellDateTime(label, '2026-11-09 00:00:00')
    assert.ok(!/00:00:00/.test(out), `${label} 输出了 00:00:00：${out}`)
  }
})
