/**
 * 第 87 轮单测：表单左对齐排版 + 附件中台控件 + 规则列 0 裁切 + Demo 1:1 人事骨架。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const FORM = read('../../components/business/StandardDetailForm.vue')
const DRAWER = read('../../components/business/StandardDetailDrawer.vue')
const ATTACH = read('../../components/business/StandardAttachmentField.vue')
const SFCL = read('../../components/business/StandardFieldConfigList.vue')
const DEMO = read('./StandardMidplatformDemo.vue')

// ---------- ① 表单排版：左对齐标签 + 100% 控件 ----------
test('标准表单：标签在输入框左侧同行（固定 84px 右对齐）', () => {
  assert.match(FORM, /data-standard-detail-form/)
  assert.match(FORM, /label-align="right"/, '禁止 label 堆在输入框上方')
  assert.doesNotMatch(FORM, /label-align="top"/, '必须彻底废除 top 对齐')
  assert.match(FORM, /\.t-form__item\)[\s\S]{0,160}flex-direction: row/, '字段项必须横向排列')
  assert.match(FORM, /width: 84px !important/, '标签固定 84px')
  assert.match(FORM, /justify-content: flex-end/, '标签右对齐')
  assert.match(FORM, /white-space: nowrap/, '标签单行不折行')
  assert.match(FORM, /\.t-form__controls\)[\s\S]{0,120}flex: 1 1 auto/, '控件弹性占满剩余')
})

test('标准表单：双列紧凑栅格 + textarea/attachment 跨整行', () => {
  assert.match(FORM, /grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/)
  assert.match(FORM, /column-gap: 20px/)
  assert.match(FORM, /row-gap: 10px/)
  assert.match(FORM, /\.sdf-span-2 \{[\s\S]{0,80}grid-column: 1 \/ -1/)
  assert.match(FORM, /f\.dataType === 'textarea' \|\| f\.dataType === 'attachment'/)
})

test('标准表单：所有输入控件 width 100%（金额/日期/月份不再短一截）', () => {
  const block = FORM.slice(FORM.indexOf('所有控件等宽铺满单元格'), FORM.indexOf('</style>'))
  for (const sel of ['.t-input', '.t-input-number', '.t-select', '.t-date-picker', '.t-textarea']) {
    assert.ok(block.includes(sel), `缺少 ${sel} 的等宽覆盖`)
  }
  assert.match(block, /width: 100% !important/)
})

test('标准表单：8 种数据类型与纯变色校验', () => {
  for (const t of ['textarea', 'month', 'datetime', 'date', 'number', 'amount', 'attachment', 'text']) {
    assert.ok(FORM.includes(`'${t}'`), `缺少类型 ${t}`)
  }
  assert.match(FORM, /statusOf\(f\)/, '校验只变色')
  assert.doesNotMatch(FORM, /error-tip|错误提示条/, '不得出现红字提示条')
})

// ---------- ② 抽屉两种模式共用排版 ----------
test('详情抽屉：form / split 都渲染 StandardDetailForm，无 top 对齐', () => {
  assert.match(DRAWER, /import StandardDetailForm/)
  const uses = DRAWER.match(/<StandardDetailForm/g) || []
  assert.equal(uses.length, 2, 'form 与 split 各一处（同一排版实现）')
  assert.match(DRAWER, /data-sdd-split-left/)
  assert.match(DRAWER, /height: 100%;[\s\S]{0,80}overflow: hidden/, '左预览撑满且无空滚动条')
  assert.doesNotMatch(DRAWER, /label-align="top"/)
})

// ---------- ③ 附件控件 ----------
test('附件字段：中台控件替换原生 file input', () => {
  assert.match(ATTACH, /data-standard-attachment/)
  assert.match(ATTACH, /data-saf-pick[\s\S]{0,220}选择文件/)
  assert.match(ATTACH, /data-saf-preview/, '已上传列表必须有预览入口')
  assert.match(ATTACH, /data-saf-remove/, '已上传列表必须有删除入口')
  assert.match(ATTACH, /\.saf-native \{[\s\S]{0,60}display: none/, '原生 file input 必须隐藏')
  assert.match(ATTACH, /type="file"/)
  // 表单渲染器必须用中台附件控件
  assert.match(FORM, /<StandardAttachmentField/)
})

// ---------- ④ 规则列 0 裁切 ----------
test('字段配置：showExtractRule 网格末列 56px，最小宽度不裁切 ⋮', () => {
  // 第 101 轮：开启提取规则时隐藏 列宽/表头/字段 三列 → 网格收缩为 5 列，
  // 正则列吃满省出的空间（minmax(160px, 2.4fr)），末列仍保底 56px 容纳锁标+⋮。
  assert.match(SFCL, /&\.has-rule \{[\s\S]{0,400}grid-template-columns: 24px minmax\(92px, 1fr\) 96px minmax\(160px, 2\.4fr\) 56px/)
  assert.match(SFCL, /&\.has-rule \{[\s\S]{0,500}gap: 6px/)
  // 末列必须容纳 锁标 15 + 间距 2 + ⋮ 32 = 49 < 56
  assert.match(SFCL, /\.sfcf-op \{[\s\S]{0,160}flex-wrap: nowrap/)
})

// ---------- ⑤ Demo 1:1 人事骨架 ----------
test('Demo 骨架：页头 + 2 张纯净 KPI + 无游离切换按钮', () => {
  assert.match(DEMO, /<StandardPageHeader title="标准样板" subtitle="中台组件标准演示模板" \/>/)
  assert.doesNotMatch(DEMO, /data-demo-open-form|data-demo-open-split/, '不得保留游离的表单/分栏按钮')
  assert.match(DEMO, /label: '表单台账'/)
  assert.match(DEMO, /label: '单据档案'/)
  assert.doesNotMatch(DEMO, /本月新增|无异常文件/, 'KPI 卡片不得有副文案')
})

test('Demo 子标签：实心绿方块（t-radio-group），无下划线 Tab', () => {
  assert.match(DEMO, /<t-radio-group v-model="subView" size="small"/)
  assert.match(DEMO, /在用记录[\s\S]{0,80}归档记录/)
  assert.match(DEMO, /有效单据[\s\S]{0,80}历史单据/)
  assert.doesNotMatch(DEMO, /<t-tabs/, '不得使用下划线 Tab')
})

test('Demo 数据：表单 18 条（15 在用 + 3 归档）/ 单据 11 条（8 有效 + 3 历史），8 种类型全覆盖', () => {
  const formRows = (DEMO.match(/id: 'f\d+'/g) || []).length
  const docRows = (DEMO.match(/id: 'd\d+'/g) || []).length
  assert.equal(formRows, 18, `表单台账应为 18 条（15 在用 + 3 归档，实际 ${formRows}）`)
  // 第 95 轮：单据扩为 8 有效 + 3 历史（d9 仍是 15 附件的滚动验证记录）
  assert.equal(docRows, 11, `单据档案应为 11 条（8 有效 + 3 历史，实际 ${docRows}）`)
  // 第 89 轮：字段用 mkField(name, dataType) 声明，类型清单以 dataTypeOptions 为准
  for (const t of ['text', 'amount', 'date', 'datetime', 'month', 'status', 'attachment', 'textarea']) {
    assert.ok(DEMO.includes(`value: '${t}'`), `数据类型下拉缺少 ${t}`)
  }
})

test('Demo 合计：单行 colspan 跨首两列 + 金额精确合计', () => {
  assert.match(DEMO, /footSpan[\s\S]{0,200}colspan: 2/, '合计文案跨复选框 + 首列')
  assert.match(DEMO, /合计 \(共 \$\{filteredRows\.value\.length\} 条\)/)
  assert.match(DEMO, /toLocaleString\('zh-CN'/, '金额千分位')
  assert.match(DEMO, /white-space: nowrap/, '合计不得竖排折行')
})

test('Demo 六同步：保存字段配置后立即重置可见列', () => {
  // 第 91 轮：配置粒度下沉到「卡片 + 子分类」，保存时两个子分类的可见列一起重算
  assert.match(DEMO, /function onSettingsSaved\(\)/)
  assert.match(DEMO, /visibleByState\.value\[key\] = next\.filter\(\(f\) => f\.enabled && f\.isDefault\)/)
  assert.match(DEMO, /@saved="onSettingsSaved"/)
  assert.match(DEMO, /<StandardFieldConfigList/)
  assert.match(DEMO, /:show-extract-rule="extractMode"/)
})

test('Demo：零后端请求 + 状态色语义唯一出口', () => {
  assert.doesNotMatch(DEMO, /from '@\/api\//)
  // 第 89 轮：状态改为「语义彩色文字」，色阶映射唯一出口是 statusToneOf
  assert.match(DEMO, /function statusToneOf\(/)
  assert.match(DEMO, /:class="`is-\$\{statusToneOf\(/)
})
