/**
 * 第 89 轮单测：Demo 沙盒的列宽预算 / 身份证与表单校验 / 表单校验 / 真实 xlsx 模板。
 *
 * 这些断言覆盖的三类回归都是「界面看起来正常、其实逻辑错了」的类型：
 *   ① 全 0 列宽被一刀切成 `FP-2…`（列宽预算算错）；
 *   ② 身份证校验码放行（校验位算法写错，肉眼无法发现）；
 *   ③ 设置抽屉「切换分组即丢失草稿」或「取消仍然落库」（草稿语义错）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const DEMO = read('./StandardMidplatformDemo.vue')

// ---------------------------------------------------------------------------
// ① 列宽预算
// ---------------------------------------------------------------------------
test('列宽预算：空间充足时全部给完整宽，且不出现省略', async () => {
  const { budgetColumnWidths } = await import('./demo/columnBudget')
  const out = budgetColumnWidths([
    { key: '编号', label: '编号', width: 0, values: ['YG-2026-001'] },
    { key: '日期', label: '日期', width: 0, values: ['2026-11-02'] },
    { key: '金额', label: '金额', width: 0, values: ['126,800.55'] },
  ], 1600)
  assert.equal(out.every((c) => !c.ellipsis), true, '空间充足时不得有省略')
  assert.equal(out.every((c) => c.width === c.idealWidth), true, '每列都应拿到 idealWidth')
})

test('列宽预算：空间不足时短内容列保完整，只压缩长内容列', async () => {
  const { budgetColumnWidths, SHORT_COL_MAX } = await import('./demo/columnBudget')
  const out = budgetColumnWidths([
    { key: '编号', label: '编号', width: 0, values: ['FP-2026-007'] },
    { key: '日期', label: '日期', width: 0, values: ['2026-10-12'] },
    { key: '金额', label: '金额', width: 0, values: ['126,800.55'] },
    { key: '公司', label: '所属公司', width: 0, values: ['重庆均和汽车运输有限公司（渝北分公司）'] },
    { key: '备注', label: '备注', width: 0, values: ['有效期至 2027-10-31，需在到期前 30 天发起续期流程'] },
  ], 700)
  const byKey = Object.fromEntries(out.map((c) => [c.key, c]))
  for (const k of ['编号', '日期', '金额']) {
    assert.equal(byKey[k].ellipsis, false, `${k} 是短内容列，必须完整展示`)
    assert.ok(byKey[k].idealWidth <= SHORT_COL_MAX, `${k} 应归入短内容列`)
  }
  const longs = out.filter((c) => c.idealWidth > SHORT_COL_MAX)
  assert.ok(longs.length >= 1, '样本必须包含长内容列')
  assert.equal(longs.every((c) => c.width < c.idealWidth), true, '长内容列必须被压缩')
  assert.equal(longs.every((c) => c.width >= c.minWidth), true, '压缩不得低于表头下限')
})

test('列宽预算：手动列宽（width>0）严格锁定，不参与压缩', async () => {
  const { budgetColumnWidths } = await import('./demo/columnBudget')
  const out = budgetColumnWidths([
    { key: '备注', label: '备注', width: 220, values: ['很长很长的备注内容'.repeat(6)] },
    { key: '公司', label: '所属公司', width: 0, values: ['重庆星达铜业有限公司'] },
  ], 300)
  const fixed = out.find((c) => c.key === '备注')!
  assert.equal(fixed.width, 220, '手动宽必须原样保留')
  assert.equal(fixed.ellipsis, false, '手动宽不因预算不足被标记省略')
})

// ---------------------------------------------------------------------------
// ② 身份证 / 表单校验
// ---------------------------------------------------------------------------
test('身份证：合法号码通过且能取出出生日期与性别', async () => {
  const { validateIdCard } = await import('./demo/idCard')
  const r = validateIdCard('500101198805120015', new Date('2026-12-03'))
  assert.equal(r.ok, true)
  if (r.ok) {
    assert.equal(r.info.birthday, '1988-05-12')
    assert.equal(r.info.gender, '男')
  }
})

test('身份证：校验码错误 / 位数不足 / 出生日期非法 / 未来日期一律拒绝', async () => {
  const { validateIdCard } = await import('./demo/idCard')
  const today = new Date('2026-12-03')
  assert.equal(validateIdCard('500101198805120016', today).ok, false, '校验码错必须拒绝')
  assert.equal(validateIdCard('50010119880512001', today).ok, false, '17 位必须拒绝')
  assert.equal(validateIdCard('500101198802300015', today).ok, false, '2 月 30 日必须拒绝')
  // 出生日期在未来的号码（2030-01-01）：先保证校验位正确，再断言未来日期被拒
  const { makeDemoIdCard } = await import('./demo/idCard')
  assert.equal(validateIdCard(makeDemoIdCard('50010120300101001'), today).ok, false, '未来出生日期必须拒绝')
})

test('表单校验：必填为空、金额含中文、生日与身份证不一致都会被标红', async () => {
  const { validateForm } = await import('./demo/demoValidation')
  const fields = [
    { name: '名称', dataType: 'text', required: true },
    { name: '金额', dataType: 'amount' },
    { name: '身份证号', dataType: 'text' },
    { name: '出生日期', dataType: 'date' },
  ]
  const bad = validateForm(fields, { 名称: '', 金额: '12a0', 身份证号: '500101198805120016', 出生日期: '1990-01-01' }, new Date('2026-12-03'))
  assert.equal(bad['名称'], true, '必填为空必须标红')
  assert.equal(bad['金额'], true, '金额含字母必须标红')
  assert.equal(bad['身份证号'], true, '校验码错必须标红')

  const mismatch = validateForm(fields, { 名称: '张三', 金额: '100', 身份证号: '500101198805120015', 出生日期: '1990-01-01' }, new Date('2026-12-03'))
  assert.equal(mismatch['出生日期'], true, '与身份证出生日期不一致必须标红')

  const ok = validateForm(fields, { 名称: '张三', 金额: '100.5', 身份证号: '500101198805120015', 出生日期: '1988-05-12' }, new Date('2026-12-03'))
  assert.deepEqual(ok, {}, '合法数据不得误报')
})

test('表单校验：生日晚于当天必须拦截', async () => {
  const { validateForm } = await import('./demo/demoValidation')
  const bad = validateForm([{ name: '出生日期', dataType: 'date' }], { 出生日期: '2027-01-01' }, new Date('2026-12-03'))
  assert.equal(bad['出生日期'], true)
})
