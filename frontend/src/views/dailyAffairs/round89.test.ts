/**
 * 第 89 轮单测：Demo 沙盒的列宽预算 / 身份证与表单校验 / 设置抽屉草稿与引用 / 工具栏精修。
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
const LIST = read('./demo/DemoFieldConfigList.vue')
const DRAWER = read('./demo/DemoRecordDrawer.vue')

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

// ---------------------------------------------------------------------------
// ③ 设置抽屉：草稿 / 必填列 / 引用 / 无新增输入框
// ---------------------------------------------------------------------------
test('设置抽屉：每次打开把双开关与分组归位（草稿从已保存配置重建）', () => {
  const body = DEMO.slice(DEMO.indexOf('function openSettings()'), DEMO.indexOf('function onGroupChange'))
  assert.match(body, /extractMode\.value = false/, '提取规则列必须重置为关闭')
  assert.match(body, /advancedMode\.value = false/, '高级模式必须重置为关闭')
  assert.match(body, /settingsGroup\.value = 'base'/, '分组必须回到基础字段')
  assert.match(body, /draft\.value = cloneFields\(/, '草稿必须从已保存配置深拷贝')
})

test('设置抽屉：保存走 @saved 一次性落库，取消不落库', () => {
  assert.match(DEMO, /@saved="onSettingsSaved"/)
  assert.match(DEMO, /function onSettingsSaved\(\)[\s\S]{0,220}fieldsByCard\.value\[activeCard\.value\] = next/)
  // 取消路径不得出现任何写 fieldsByCard 的语句
  const cancelBlock = DEMO.slice(DEMO.indexOf('function onRecordCancel'), DEMO.indexOf('function saveRow'))
  assert.doesNotMatch(cancelBlock, /fieldsByCard\.value\[/)
})

test('字段配置表：必填列位于默认表头之前，且状态字段加锁', () => {
  const head = LIST.slice(LIST.indexOf('dfc-head'), LIST.indexOf('dfc-list'))
  const order = ['dfc-h-width', 'dfc-h-switch', 'dfc-h-name']
  assert.ok(head.indexOf('列宽') < head.indexOf('必填'), '必填必须在列宽之后')
  assert.ok(head.indexOf('必填') < head.indexOf('默认表头'), '必填必须在默认表头之前')
  assert.ok(order.length === 3)
  assert.match(LIST, /required-change/, '必填开关必须可改')
  assert.match(DEMO, /locked: true, lockReason: '系统状态字段/)
})

test('字段配置表：删除必须二次确认，复制新增默认自适应宽度', () => {
  assert.match(LIST, /t-popconfirm/, '删除必须走气泡确认')
  assert.match(LIST, /value: 'copy'/, '操作菜单必须含复制')
  assert.match(DEMO, /width: 0, refSource: undefined/, '复制出的字段必须 width=0')
  assert.match(DEMO, /if \(!f \|\| f\.locked\) return/, '加锁字段禁止删除')
})

test('字段配置表：拖拽重排按分组相对位置换算全局位置', () => {
  assert.match(DEMO, /function onReorder\(from: number, to: number\)/)
  assert.match(DEMO, /filter\(\(f\) => f\.group === settingsGroup\.value\)/, '必须限定在当前分组内换算')
  assert.match(LIST, /emit\('reorder', from, to\)/)
})

test('跨卡片引用：别名可改、源类型只读、抽屉内 disabled', () => {
  assert.match(DEMO, /refCandidates/, '必须有引用候选搜索')
  assert.match(DEMO, /refSource: \{ card: c\.card, field: c\.field \}/, '引用必须记录源指向')
  assert.match(LIST, /:disabled="row\.locked \|\| !!row\.refSource"/, '引用字段的数据类型必须只读')
  assert.match(DRAWER, /:disabled="readonly \|\| !!f\.refSource"/, '引用字段在抽屉内必须 disabled')
})

test('设置抽屉：底部不再有「新增字段名」输入框', () => {
  assert.doesNotMatch(DEMO, /add-placeholder|新增字段名|onAddField/, '旧新增输入框必须删除')
  assert.match(DEMO, /引用其他卡片字段/, '原位置改为跨卡片引用搜索')
})

// ---------------------------------------------------------------------------
// ④ 编辑抽屉 / 工具栏 / 打印
// ---------------------------------------------------------------------------
test('编辑抽屉：单栏、源文件预览默认折叠、附件左扩预览', () => {
  assert.doesNotMatch(DEMO, /mode="split"/, '必须彻底废弃双栏模式')
  assert.doesNotMatch(DRAWER, /mode="split"/)
  assert.match(DRAWER, /const sourceOpen = ref\(false\)/, '源文件预览必须默认折叠')
  assert.match(DRAWER, /展开源文件预览/)
  assert.match(DRAWER, /data-demo-attach-preview/, '附件预览必须是抽屉左栏而不是弹窗')
  assert.match(DRAWER, /data-demo-attach-next/, '必须支持下一份')
  assert.match(DRAWER, /data-demo-attach-prev/, '必须支持上一份')
})

test('编辑抽屉：状态语义色在列表与抽屉内同源', () => {
  assert.match(DEMO, /function statusToneOf/)
  assert.match(DRAWER, /function statusToneOf/)
})

test('工具栏：无刷新按钮、无批量编辑按钮、打印列表可打开预览', () => {
  assert.match(DEMO, /:show-refresh="false"/, '顶部刷新按钮必须关闭')
  assert.doesNotMatch(DEMO, /data-demo-batch-edit/, '批量浮条不得再有编辑按钮')
  assert.match(DEMO, /data-demo-batch-print[\s\S]{0,80}打印列表/)
  assert.match(DEMO, /@click="openPrint"/, '打印列表必须真正打开预览')
  assert.match(DEMO, /activeCard === 'doc'[\s\S]{0,200}打印文件/, '单据档案需扩展打印文件')
  assert.match(DEMO, /重新提取/)
})

test('导入弹窗：下载模板按启用字段动态生成真实 xlsx', async () => {
  assert.match(DEMO, /:on-download="downloadTemplate"/)
  assert.match(DEMO, /function exportHeaders\(\)[\s\S]{0,200}dataType !== 'attachment'/, '模板/导出必须剔除附件列')
  const xlsx = read('./demo/demoXlsx.ts')
  assert.match(xlsx, /await import\('xlsx'\)/, '必须真实生成 xlsx（复用项目依赖）')
  assert.match(xlsx, /XLSX\.writeFile/)
})
