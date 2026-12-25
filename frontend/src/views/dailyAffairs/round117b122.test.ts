// 第 117-B12.2 轮前端单测：工具栏精简 + 上传模式（仅插入 / 覆盖更新）契约。
//
// 覆盖：
//  ① 发票页工具栏：无日期区间筛选、保留所属期月份筛选、请求恒带 date_range_all=1；
//  ② 历史记录：无日期区间、无所属期、新增关键词搜索（覆盖文件名/归属分类/异常说明）；
//  ③ 上传弹窗：上传模式选择器（仅插入 / 覆盖更新）+ upload_mode 随上传提交；
//  ④ 重复提示必须给出归属分类 + 文件名 + 开票日期/所属期；
//  ⑤ 重提不再把当前标签页分类当 cert_type 传（气费错分根因）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const MGMT = read('./InvoiceManagement.vue')
const HIST = read('./InvoiceHistoryPanel.vue')
const DIALOG = read('./FleetUploadDialog.vue')

test('R117B122-1 发票页工具栏：移除日期区间、保留所属期、请求恒带 date_range_all=1', () => {
  assert.doesNotMatch(MGMT, /key: 'dateRange', type: 'date-range'/, '不得再有开票日期区间筛选')
  assert.doesNotMatch(MGMT, /const dateRange = ref/, '不得再有 dateRange ref')
  assert.match(MGMT, /key: 'periodMonth', type: 'month'/, '必须保留所属期月份筛选')
  assert.match(MGMT, /date_range_all: 1/, '列表请求恒带 date_range_all=1')
})

test('R117B122-2 历史记录：无日期区间 / 无所属期、新增关键词搜索', () => {
  assert.doesNotMatch(HIST, /dateRange/, '历史记录不得再有日期区间')
  assert.doesNotMatch(HIST, /periodMonth/, '历史记录不得有所属期筛选')
  assert.match(HIST, /key: 'keyword', type: 'keyword'/, '历史记录必须有搜索框')
  assert.doesNotMatch(HIST, /:hide-search="true"/, '搜索框必须可见')
  // 关键词覆盖 文件名 / 归属分类 / 异常说明
  assert.match(HIST, /r\.errorNote/, '关键词搜索必须覆盖异常说明')
  assert.match(HIST, /r\.docType/, '关键词搜索必须覆盖归属分类')
})

test('R117B122-3 上传弹窗：默认直接上传；遇重弹冲突框选择跳过/覆盖更新（第 117-B12.3 轮更新断言）', () => {
  // 第 117-B12.3 轮：常驻「上传模式」选择条已移除，改为遇重时弹冲突框。
  assert.doesNotMatch(DIALOG, /data-upload-mode-row/, '不得再有常驻上传模式行')
  assert.doesNotMatch(DIALOG, /const uploadMode = ref</, '不得再有常驻上传模式状态')
  assert.match(DIALOG, /data-upload-conflict/, '必须有遇重冲突选择框')
  assert.match(DIALOG, /跳过（保留原记录）/, '必须提供跳过选项')
  assert.match(DIALOG, /覆盖更新/, '必须提供覆盖更新选项')
  assert.match(DIALOG, /upload_mode: t\.uploadMode/, '上传请求必须携带 upload_mode')
  assert.match(DIALOG, /t\.uploadMode = 'upsert'/, '选择覆盖更新后以 upsert 重跑')
})

test('R117B122-4 重复提示必须给出归属分类 + 文件名 + 开票日期/所属期', () => {
  assert.match(DIALOG, /recovery\?\.file_name/, '提示必须包含文件名')
  assert.match(DIALOG, /recovery\?\.category/, '提示必须包含归属分类')
  assert.match(DIALOG, /recovery\?\.invoice_date/, '提示必须包含开票日期')
  assert.match(DIALOG, /recovery\?\.accounting_period/, '提示必须包含所属期')
})

test('R117B122-5 重提不再把当前标签页分类当 cert_type 传（气费错分根因）', () => {
  assert.doesNotMatch(MGMT, /extractBusinessDocument\([^)]*filterInvoiceType/, '重提不得携带当前标签页分类')
  assert.match(MGMT, /extractBusinessDocument\(kid, fileId, 'invoice'\)/, '轮询自动提取只传 scope')
})
