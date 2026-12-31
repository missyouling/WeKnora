// 第 115 轮前端契约（第一批）：气泡同帧关闭 / 下拉去 × / 解析完成 / 分类字典独立刷新。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseStatusText } from './invoiceRefFields'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const MGMT = read('./InvoiceManagement.vue')
const HIST = read('./InvoiceHistoryPanel.vue')
const CONFIRM = read('../../components/business/CompactConfirm.vue')
const BAR = read('./BusinessFilterBar.vue')

test('R115-1 第 115.5 轮：双按钮气泡已移除，CompactConfirm 回归单确认气泡', () => {
  // 双按钮分支（closeExtraNow / extraOpen / onExtra）随浮动栏直出改造一并删除。
  assert.ok(!/closeExtraNow/.test(CONFIRM), 'closeExtraNow 应已移除')
  assert.ok(!/extraOpen/.test(CONFIRM), 'extraOpen 应已移除')
  assert.ok(!/onExtra/.test(CONFIRM), "onExtra 应已移除")
  // 主路径仍在：单确认气泡 + 受控绑定
  assert.match(CONFIRM, /function onConfirm\(\) \{\s*emit\('confirm'\)/)
  assert.match(CONFIRM, /t-popconfirm/)
})

test('R115-2 下拉筛选一律不带 × 清空（日期范围保留清空）', () => {
  // 历史「全部来源」
  assert.match(HIST, /key: 'docType', type: 'select'[\s\S]{0,200}clearable: false/)
  // 中台：select 只在显式 true 时才 clearable
  assert.match(BAR, /:clearable="f\.clearable === true"/)
  // 日期范围必须仍可清空（要能清掉近一月默认筛选看全量）
  assert.match(BAR, /t-date-range-picker[\s\S]{0,320}:clearable="f\.clearable !== false"/)
  // 详情/编辑抽屉里的「发票类型」「归属分类」不再挂清空
  assert.ok(!/v-model="editForm\.invoice_type"[^>]*clearable/.test(MGMT))
})

test('R115-3 解析状态完成态文案统一为「解析完成」', () => {
  assert.equal(parseStatusText('completed'), '解析完成')
  assert.match(HIST, /if \(s === 'completed'\) return '解析完成'/)
  assert.ok(!/return '已完成'/.test(HIST), '历史列表不得再出现「已完成」')
})

test('R115-4 分类字典独立刷新（不被卡片加载失败拖住）', () => {
  assert.match(MGMT, /const refreshInvoiceCats = async \(\) =>/)
  // 事件入口必须先刷字典、再做列重建
  assert.match(MGMT, /const onCategoriesChanged = \(\) => \{[\s\S]{0,200}refreshInvoiceCats\(\)[\s\S]{0,80}reloadColumns\(true\)/)
  // reloadColumns 内部同样兜底走同一个刷新函数
  assert.match(MGMT, /cats = await refreshInvoiceCats\(\)/)
})

test('R115-5 历史记录表头遮罩与业务列表同一套实测值', () => {
  assert.match(HIST, /useTableHeaderFix\('\.doc-list-view thead th'\)/)
  assert.match(HIST, /<div class="doc-list-view" :style="headerFixStyle">/)
  assert.match(HIST, /measureTableHeaderFix\(\)/)
})

// ---- 第 115 轮任务 5：胶囊长按拖拽排序 ----

test('R115-6 长按 300ms 才进入拖拽态，且位移超阈值取消', () => {
  const DRAG = read('./useCapsuleDrag.ts')
  assert.match(DRAG, /export const LONG_PRESS_MS = 300/)
  assert.match(DRAG, /export const LONG_PRESS_MOVE_TOLERANCE = 6/)
  // 定时器到点才置 isDragging —— 不能一按下就进入拖拽
  assert.match(DRAG, /timer = window\.setTimeout\(\(\) => \{[\s\S]{0,400}isDragging\.value = true/)
  // 位移超阈值必须取消定时器（否则拖动滚动会被误判成长按）
  assert.match(DRAG, /dx > LONG_PRESS_MOVE_TOLERANCE \|\| dy > LONG_PRESS_MOVE_TOLERANCE[\s\S]{0,120}clearTimer\(\)/)
  // 只响应主键，右键/中键保持原行为
  assert.match(DRAG, /if \(e\.button !== 0\) return/)
})

test('R115-7 胶囊拖拽只改本地顺序，保存时才持久化 sort_order', () => {
  const DRAWER = read('./InvoiceCardSettingsDrawer.vue')
  // 模板绑定：pointerdown 传 key，容器接 move/up/cancel
  assert.match(DRAWER, /@pointerdown="\(e: PointerEvent\) => capsuleDrag\.onPointerDown\(e, g\.name\)"/)
  assert.match(DRAWER, /@pointermove="capsuleDrag\.onPointerMove"/)
  assert.match(DRAWER, /@pointerup="capsuleDrag\.onPointerUp"/)
  // 拖拽态类名与 data-key 锚点
  assert.match(DRAWER, /'is-dragging': capsuleDrag\.isDragging\.value/)
  assert.match(DRAWER, /:data-key="g\.name"/)
  // 只在 saveAll 里发 sort 请求，且必须带 dirty 守卫
  assert.match(DRAWER, /if \(groupOrderDirty\.value && groups\.value\.length > 0\) \{[\s\S]{0,160}sortFleetCategories\(/)
  // 打开抽屉必须重置 dirty，避免「没拖也提交一次 sort」
  assert.match(DRAWER, /groupOrderDirty\.value = false[\s\S]{0,80}void loadAll\(\)/)
})

test('R115-8 拖拽视觉只用品牌色描边 + grabbing（无新色值/阴影/缩放）', () => {
  const DRAWER = read('./InvoiceCardSettingsDrawer.vue')
  assert.match(DRAWER, /\.is-dragging \{[\s\S]{0,200}cursor: grabbing/)
  assert.match(DRAWER, /\.is-dragging \{[\s\S]{0,240}var\(--td-brand-color\)/)
  // 拖拽态样式块内不得出现硬编码色值
  const m = DRAWER.match(/\.is-dragging \{[\s\S]*?\n\}/)
  assert.ok(m, '应存在 .is-dragging 样式块')
  assert.ok(!/#[0-9a-fA-F]{3,6}/.test(m![0]), '拖拽态不得硬编码色值')
  assert.ok(!/box-shadow/.test(m![0]), '拖拽态不得加阴影')
})

// ---- 第 115 轮任务 6：批量转移 ----

test('R115-9 转移弹窗具备二级分组下拉/字段差异提示/异销售方警示', () => {
  const DLG = read('./InvoiceTransferDialog.vue')
  // 二级分组：分组行 disabled，只作标题
  assert.match(DLG, /group: true, disabled: true/)
  // 字段结构差异提示条
  assert.match(DLG, /data-ivt-schema-warning/)
  // 异销售方警示条
  assert.match(DLG, /data-ivt-seller-warning/)
  // 同销售方全迁选项（第 117-B12.9 轮：优先展示当前所选销售方，不受 count > 1 过滤）
  assert.match(DLG, /selectedSellerKeys/)
  assert.ok(DLG.indexOf('selectedSellerKeys') < DLG.indexOf('filter((s) => s.count > 1)'))
  // 不一致时禁用确定
  assert.match(DLG, /disabled: !targetCategory\.value \|\| !!schemaMismatch\.value/)
})

test('R115-10 页面接入转移入口，完成后强制刷新字典与列表', () => {
  // 浮动栏按钮
  assert.match(MGMT, /data-invoice-batch-transfer/)
  assert.match(MGMT, /const openTransferDialog = \(\) =>/)
  // 完成后先刷分类字典、再刷列表、再清选择
  assert.match(MGMT, /const onTransferDone = async \(\) => \{[\s\S]{0,200}await refreshInvoiceCats\(\)[\s\S]{0,160}await loadFiles\(true\)/)
  // 单条转移等价于编辑抽屉改归属：弹窗的 rows 直接复用 selectedRows
  assert.match(MGMT, /:rows="selectedRows"/)
})