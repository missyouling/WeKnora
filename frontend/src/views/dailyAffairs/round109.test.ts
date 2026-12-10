// 第 109 轮前端契约测试：
//   1 卡片删除改用页面级 <t-dialog>（不再在悬停角标上挂 Popper）
//   2 新建卡片：自动聚焦 + 文档级 mousedown 捕获（点外部空值即收起）
//   3 明细/枚举 三层列对齐：展开箭头回到第 1 列轨道
//   4 历史记录：文件名无格式徽章 + 历史 scope 隐藏提取/高级开关
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const MGMT = read('./InvoiceManagement.vue')
const FIELD_LIST = read('../../components/business/StandardFieldConfigList.vue')
const DRAWER = read('./InvoiceCardSettingsDrawer.vue')
const HISTORY = read('./InvoiceHistoryPanel.vue')

/** 去注释后的源码（否定断言必须用它：注释会解释被删掉的旧实现）。 */
const code = (src: string) => src
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

function fnBody(src: string, signature: string): string {
  const start = src.indexOf(signature)
  assert.ok(start >= 0, `必须能定位到 ${signature}`)
  const bodyStart = src.indexOf('{', start)
  let depth = 0
  for (let i = bodyStart; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(bodyStart, i + 1)
    }
  }
  throw new Error(`${signature} 大括号未配平`)
}

// ---------------------------------------------------------------------------
// 1 卡片删除：页面级 t-dialog
// ---------------------------------------------------------------------------

test('R109-1 卡片删除改用页面级 t-dialog（不再用 CompactConfirm 包删除按钮）', () => {
  const src = code(MGMT)
  // 删除按钮本身不再被气泡组件包裹
  const delBtnAt = src.indexOf('data-card-delete')
  assert.ok(delBtnAt > 0, '必须保留删除按钮标记')
  const around = src.slice(Math.max(0, delBtnAt - 400), delBtnAt + 200)
  assert.doesNotMatch(around, /CompactConfirm/, '删除按钮不得再挂 CompactConfirm 气泡')
  assert.match(around, /@click\.stop\.prevent="askDeleteCard\(card\)"/, '点击必须阻止冒泡且直达确认弹窗')
  assert.match(around, /@mousedown\.stop/, '按下也必须阻止冒泡')

  // 页面级对话框：标题 + 说明 + 红色删除按钮
  assert.match(src, /<t-dialog[^>]*data-card-delete-dialog/, '必须有独立的删除确认对话框')
  const dlgAt = src.indexOf('data-card-delete-dialog')
  const dlgBlock = src.slice(Math.max(0, dlgAt - 900), dlgAt + 1200)
  assert.match(dlgBlock, /删除卡片/, '对话框必须说明这是删除卡片')
  assert.match(dlgBlock, /该卡片下的分组与字段配置将一并清除/, '必须说明连带清除范围')
  assert.match(dlgBlock, /theme="danger"/, '删除按钮必须是危险色')
})

test('R109-2 删除确认弹窗挂在页面级（与卡片 hover 物理隔离）', () => {
  const src = code(MGMT)
  const dlgAt = src.indexOf('data-card-delete-dialog')
  const before = src.slice(0, dlgAt)
  // 对话框必须出现在 DashboardKpiGroup 之后（不在卡片插槽内部）
  const groupClose = before.lastIndexOf('</DashboardKpiGroup>')
  const groupOpen = before.lastIndexOf('<DashboardKpiGroup')
  assert.ok(groupClose > groupOpen, '对话框必须在卡片组之外渲染')
})

// ---------------------------------------------------------------------------
// 2 新建卡片：自动聚焦 + 点外部收起
// ---------------------------------------------------------------------------

test('R109-3 新建卡片进入编辑态后自动聚焦输入框', () => {
  const body = fnBody(code(MGMT), 'function startAddCard')
  assert.match(body, /nextTick/, '必须等 DOM 到位再聚焦')
  assert.match(body, /\.focus\(/, '必须真正调用 focus')
})

test('R109-4 新建态挂载文档级 mousedown 捕获，点外部空值即收起', () => {
  const src = code(MGMT)
  assert.match(src, /addEventListener\('mousedown'[^)]*true\)/, '必须用捕获阶段 mousedown（不受冒泡阻断影响）')
  assert.match(src, /removeEventListener\('mousedown'/, '退出时必须移除监听')
  const body = fnBody(src, 'function onAddCardOutside')
  assert.match(body, /trim\(\)/, '必须按 trim 后是否为空分流')
  assert.match(body, /cancelAddCard\(\)/, '空值必须取消并恢复触发条')
  assert.match(body, /commitAddCard\(\)/, '非空必须自动提交')
  assert.match(body, /card-add-slot/, '必须按新建区域判定「点外部」')
})

// ---------------------------------------------------------------------------
// 3 三层列对齐
// ---------------------------------------------------------------------------

test('R109-5 展开箭头回到第 1 列手柄轨道（不再挤占字段名格）', () => {
  const src = code(FIELD_LIST)
  const nameCellAt = src.indexOf('class="sfcf-name-cell"')
  assert.ok(nameCellAt > 0)
  // 名称格到类型下拉之间不得再出现展开按钮
  const typeAt = src.indexOf('class="sfcf-type"', nameCellAt)
  const nameCellBlock = src.slice(nameCellAt, typeAt)
  assert.doesNotMatch(nameCellBlock, /sfcf-expand/, '展开箭头不得留在字段名格内')

  // 箭头与拖拽手柄同一轨道：二选一渲染，都落在第 1 列
  const dragAt = src.indexOf('class="sfcf-drag"')
  const expandAt = src.indexOf('class="sfcf-expand"')
  assert.ok(dragAt > 0 && expandAt > 0, '两个入口都必须存在')
  assert.ok(expandAt < nameCellAt, '箭头必须渲染在名称格之前（第 1 列）')
  assert.match(src, /\.sfcf-expand\s*\{[^}]*grid-column:\s*1/, '箭头必须显式落在第 1 列')
})

test('R109-6 明细 / 枚举 子行各有自洽的网格轨道', () => {
  const src = code(DRAWER)
  // 第 110 轮：两个面板改为「与主行合并成一张卡 + 自己的列语义」。
  // 子行不再照抄主行 7 列（会空出 116px），也不再靠负边距回拽坐标。
  assert.match(src, /\.ics-sub-row,\n\.ics-enum-row \{[\s\S]{0,120}?display: grid/,
    '两类子行必须共用同一套 grid 基座')
  assert.match(src, /\.ics-sub-row \{\s*grid-template-columns: 20px minmax\(0, 1\.5fr\) 112px 44px 28px/,
    '明细子字段行 5 列')
  assert.match(src, /\.ics-enum-row \{\s*grid-template-columns: 20px minmax\(0, 1fr\) 44px 28px/,
    '枚举选项行 4 列')
  assert.ok(!src.includes('margin: 0 -11px 0 -35px'), '横向负边距补偿必须已删除')
  // 子行的名称列 / 类型列必须显式落列
  assert.match(src, /\.ics-sub-label \{ grid-column: 2/, '子字段名称必须落在第 2 列')
  assert.match(src, /\.ics-sub-type \{ grid-column: 3/, '子字段类型必须落在第 3 列')
  assert.match(src, /\.ics-enum-label \{ grid-column: 2/, '枚举选项文案必须落在第 2 列')
})

// ---------------------------------------------------------------------------
// 4 历史记录精简
// ---------------------------------------------------------------------------

test('R109-7 文件名单元格不再渲染格式徽章', () => {
  const src = code(HISTORY)
  assert.doesNotMatch(src, /hist-file-icon/, '文件名前的 PDF/XML 徽章必须移除')
  // 文件格式仍有独立列
  assert.match(src, /data-hist-format/, '独立的「文件格式」列必须保留')
})

test('R109-8 历史 scope 不渲染提取规则 / 高级模式开关', () => {
  const src = code(DRAWER)
  // modebar 必须带 historyScope 条件
  const at = src.indexOf('data-ics-modebar')
  assert.ok(at > 0, '必须有开关栏')
  const tagStart = src.lastIndexOf('<div', at)
  const tag = src.slice(tagStart, at + 40)
  assert.match(tag, /v-if="!historyScope"/, '历史 scope 必须隐藏整个开关栏')
})
