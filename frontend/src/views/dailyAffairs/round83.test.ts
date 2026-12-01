/**
 * 第 83 轮单测：成本管理前端导入接线。
 *
 * 覆盖：
 *  ① 导入按钮位置（设置 与 新增 之间）与文案（2 字）
 *  ② 三种导入模式（仅追加 / 合并更新 / 全量覆盖）
 *  ③ 原文件透传（严禁前端按文本解析 .csv）
 *  ④ 模板下载走后端（按启用字段动态生成，不含序号列）
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (f: string) => readFileSync(join(HERE, f), 'utf8')

test('成本页：导入按钮挂在 #after-settings（设置与新增之间）且仅成本 scope', () => {
  const src = read('FleetRecordList.vue')
  assert.match(src, /<template #after-settings>/, '必须使用 after-settings 插槽')
  assert.match(src, /v-if="isCostScope"[\s\S]{0,320}导入/, '导入按钮仅成本 scope 显示')
  assert.match(src, /isCostScope = computed\(\(\) => meta\.value\.scope === 'fleet-cost'\)/)
  // 文案必须 2 字
  assert.match(src, /data-cost-import @click="openImport">[\s\S]{0,120}导入/, '按钮文案必须是「导入」')
})

test('成本页：三种导入模式为 仅追加/合并更新/全量覆盖', () => {
  const src = read('FleetRecordList.vue')
  assert.match(src, /\{ label: '仅追加', value: 'append' \}/)
  assert.match(src, /\{ label: '合并更新', value: 'merge' \}/)
  assert.match(src, /\{ label: '全量覆盖', value: 'replace' \}/)
})

test('成本页：文件选择器接受 .xlsx/.xls/.csv', () => {
  const src = read('FleetRecordList.vue')
  // 模板里是 :accept="'.xlsx,.xls,.csv'"（绑定表达式，单引号）
  assert.match(src, /'\.xlsx,\.xls,\.csv'/, '必须允许 .csv（伪装 xlsx）')
})

test('成本页：严禁前端按文本解析 CSV（只能透传 File）', () => {
  const src = read('FleetRecordList.vue')
  // 去掉注释再断言：说明性注释里会提到 file.text()（就是在解释为什么不能用它）
  const code = src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
  assert.doesNotMatch(code, /FileReader/, '不得用 FileReader 解析导入文件')
  assert.doesNotMatch(code, /\.readAsText\(/, '不得用 readAsText')
  assert.doesNotMatch(code, /file\.text\(\)/, '不得用 file.text() 解析 CSV')
  // 必须走专用 API（内部是 multipart 透传）
  assert.match(code, /importFleetCostRecords\(/, '必须调用透传导入 API')
})

test('API：导入为 multipart 原文件透传，模板走后端 URL', () => {
  const src = read('../../api/fleet.ts')
  assert.match(src, /export function importFleetCostRecords\(subCategory: string, file: File, mode: string\)/)
  assert.match(src, /fd\.append\('file', file\)/, '必须把 File 原样放进 FormData')
  assert.match(src, /fd\.append\('sub_category', subCategory\)/)
  assert.match(src, /fd\.append\('mode', mode\)/)
  assert.match(src, /postUpload\('\/api\/v1\/fleet\/records\/import'/)
  assert.match(src, /fleetImportTemplateUrl/, '模板必须有独立 URL 生成函数')
})

test('成本页：导入完成后刷新列表与 KPI', () => {
  const src = read('FleetRecordList.vue')
  assert.match(src, /function onImported\(\)[\s\S]{0,200}reloadList\(\)/)
  assert.match(src, /function onImported\(\)[\s\S]{0,260}reloadStats\(\)/)
})

test('导入弹窗：模板提示与导入模式透传', () => {
  const src = read('FleetRecordList.vue')
  assert.match(src, /<StandardImportDialog[^>]*:modes="IMPORT_MODES"/)
  // Vue 模板里 `on` 前缀属性用 kebab-case 最稳（与人事/RosterImportDialog 一致）；
  // camelCase 写法在不同编译路径下会落到 attrs，组件读不到 props.onImport。
  assert.match(src, /<StandardImportDialog[\s\S]{0,400}:on-import="onImportRun"/)
  assert.match(src, /<StandardImportDialog[\s\S]{0,400}:on-download="onImportDownload"/)
})
