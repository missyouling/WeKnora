// 第 117-B12.3 轮前端单测：所属期每分类开关 + 月份组件统一 + 上传遇重弹窗 + 新增分类防裁切。
//
// 覆盖：
//  ① 设置抽屉：顶部开关栏含「所属期取上月」开关（按当前分类独立），保存时只在
//     开关变化时提交 `accounting_period_prev_month`；
//  ② 新增分类输入框：移出胶囊横向滚动容器，改为整行可见（确认 / 取消按钮）；
//  ③ 上传弹窗：无恒驻「上传模式」条；遇重弹出冲突框（分类/文件名/开票日期/所属期 +
//     跳过/覆盖更新 + 批量应用），选择覆盖更新后以 upsert 重跑；
//  ④ 月份组件统一：设置抽屉类型选项含月份，详情抽屉 `dataType === 'month'` 走
//     t-date-picker mode="month" value-type="YYYY-MM" 且可清空；
//  ⑤ 搜索覆盖标签：invoice_list_fast.go 的 SQL 关键词下推包含知识库标签表匹配。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const SETTINGS = read('./InvoiceCardSettingsDrawer.vue')
const DETAIL = read('./BusinessSplitDetailDrawer.vue')
const UPLOAD = read('./FleetUploadDialog.vue')
const MGMT = read('./InvoiceManagement.vue')
const LIST_FAST = read('../../../../internal/application/service/invoice_list_fast.go')

test('R117B123-1 设置抽屉：每分类「所属期取上月」开关 + 保存仅提交变化项', () => {
  assert.match(SETTINGS, /data-ics-ap-prev-toggle/, '顶部开关栏必须有 所属期取上月 开关')
  assert.match(SETTINGS, /所属期取上月/, '开关必须有中文标签')
  assert.match(SETTINGS, /关闭：默认取开票当月；开启：默认取开票上月/, '必须带口径 tooltip')
  assert.match(SETTINGS, /accounting_period_prev_month/, '必须持久化 accounting_period_prev_month')
  assert.match(SETTINGS, /const apPrev = ref<Record<string, boolean>>\(\{\}\)/, '按分类维护开关草稿')
  assert.match(SETTINGS, /const apChanged = !props\.historyScope && apVal !== !!apBaseline\.value\[g\.name\]/, '仅在开关变化时提交')
  assert.match(SETTINGS, /\(apChanged \? \{ accounting_period_prev_month: apVal \} : \{\}\)/, '请求体携带开关值')
  assert.match(SETTINGS, /c\.accounting_period_prev_month/, '打开时从分类配置恢复开关')
})

test('R117B123-2 新增分类输入框：整行可见，含确认/取消，不在胶囊滚动容器内', () => {
  assert.match(SETTINGS, /data-ics-add-group-row/, '必须有整行新增分类输入区')
  assert.match(SETTINGS, /data-ics-new-group-ok/, '必须有确认按钮')
  assert.match(SETTINGS, /data-ics-new-group-cancel/, '必须有取消按钮')
  assert.match(SETTINGS, /\.ics-addrow \{[\s\S]*?width: 100%/, '输入行必须占满整行宽度')
  // 旧的裁切实现（把输入框塞在 .ics-groups 里的 is-open 窄胶囊）必须已移除
  assert.doesNotMatch(SETTINGS, /ics-rename-wrap is-open/, '不得再把新增输入框塞进胶囊行')
})

test('R117B123-3 上传弹窗：无恒驻上传模式条，遇重弹冲突框可选跳过/覆盖更新', () => {
  assert.doesNotMatch(UPLOAD, /data-upload-mode-row/, '不得再有恒驻上传模式条')
  assert.doesNotMatch(UPLOAD, /const uploadMode = ref</, '不得再有恒驻上传模式状态')
  assert.match(UPLOAD, /data-upload-conflict/, '必须有遇重冲突选择框')
  assert.match(UPLOAD, /data-conflict-category/, '冲突框展示归属分类')
  assert.match(UPLOAD, /data-conflict-file/, '冲突框展示文件名')
  assert.match(UPLOAD, /data-conflict-date/, '冲突框展示开票日期')
  assert.match(UPLOAD, /data-conflict-period/, '冲突框展示所属期')
  assert.match(UPLOAD, /data-conflict-skip/, '提供跳过（保留原记录）')
  assert.match(UPLOAD, /data-conflict-overwrite/, '提供覆盖更新')
  assert.match(UPLOAD, /data-conflict-apply-all/, '多冲突支持应用到其余')
  assert.match(UPLOAD, /:z-index="4600"/, '冲突框层级必须高于上传弹窗')
  assert.match(UPLOAD, /t\.uploadMode = 'upsert'/, '覆盖更新必须走 upsert')
  assert.match(UPLOAD, /upload_mode: t\.uploadMode/, '上传请求携带 upload_mode')
  assert.match(UPLOAD, /skipAllConflicts\(\)/, '关闭弹窗时未处理冲突按跳过收尾')
})

test('R117B123-4 月份组件统一：设置抽屉类型含月份，详情抽屉 month 走月份选择器', () => {
  assert.match(SETTINGS, /\{ label: '月份', value: 'month' \}/, '字段类型选项含月份')
  assert.match(DETAIL, /f\.dataType === 'month'/, '详情抽屉必须识别 month 类型')
  assert.match(DETAIL, /mode="month" value-type="YYYY-MM" format="YYYY-MM"[^>]*clearable/, '月份选择器支持 YYYY-MM 与清空')
  assert.match(MGMT, /resolveAccountingPeriodOnSave\(/, '手改所属期必须走锁定收窄规则')
})

test('R117B123-5 搜索覆盖标签：SQL 关键词下推匹配知识库标签', () => {
  assert.match(LIST_FAST, /knowledge_tag_relations ktr/, '关键词必须匹配知识库标签关联')
  assert.match(LIST_FAST, /LOWER\(COALESCE\(kt\.name,''\)\) LIKE/, '标签名必须走 LIKE 模糊匹配')
  assert.doesNotMatch(LIST_FAST, /custom_metadata\s*\?\s*'tags'/, '禁用 jsonb ? 运算符')
})
