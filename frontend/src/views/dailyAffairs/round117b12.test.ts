// 第 117-B12 轮前端单测：发票「所属期」内置字段全链路契约锁定。
//
// 覆盖：
//  ① 字段标签与别名：唯一键名 accounting_period；
//  ② 详情表单：填表 / 载荷 / 保存后行合并 三个环节都带所属期与锁定标记；
//  ③ 列表：行映射、按所属期筛选（periodFrom/periodTo → period_from/period_to）、目录导出取值；
//  ④ 保存锁定规则：改动所属期 → locked=true；未改保持；清空 → 解锁；
//  ⑤ 设置抽屉支持 month 类型；
//  ⑥ 分析视图口径文案改为「按所属期」；
//  ⑦ 前后端键名一致（Go 侧 subs 与前端同一 key）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(HERE, '../..')

function readIn(rel: string): string {
  return fs.readFileSync(path.join(SRC, rel), 'utf8')
}
function stripComments(src: string): string {
  return src.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

const MGMT = readIn('views/dailyAffairs/InvoiceManagement.vue')
const FORM = readIn('views/dailyAffairs/businessDetailForm.ts')
const LABELS = readIn('views/dailyAffairs/invoiceFieldLabels.ts')
const SETTINGS = readIn('views/dailyAffairs/InvoiceCardSettingsDrawer.vue')
const API = readIn('api/knowledge-base/index.ts')
const RENDERER = readIn('components/business/analytics/BlueprintRenderer.vue')

test('R117B12-1 字段标签与别名：唯一键名 accounting_period', () => {
  assert.match(LABELS, /accounting_period:\s*'所属期'/, '字典必须有 accounting_period → 所属期')
  assert.match(LABELS, /所属期:\s*'accounting_period'/, '中文别名必须归一为 accounting_period')
  // 严禁出现拼写漂移（accountingPeriod 的 snake 也应能映射到中文）
  assert.match(LABELS, /accounting_period_locked:\s*'所属期锁定'/, '锁定标记也应有中文标签')
})

test('R117B12-2 详情表单三环节都带所属期', () => {
  const code = stripComments(FORM)
  assert.match(code, /'accounting_period'/, 'STD_DATA_KEYS 必须包含 accounting_period（禁止被收进 fields 动态桶）')
  assert.match(code, /accounting_period:\s*r\.accounting_period \|\| r\.accountingPeriod \|\| ''/, 'fillDetailForm 必须回填所属期')
  assert.match(code, /accounting_period:\s*String\(d\.accounting_period \|\| ''\)/, 'buildDetailPayload 必须输出所属期')
  assert.match(code, /accounting_period_locked:\s*!!\(?d\.accounting_period_locked\)?/, 'buildDetailPayload 必须输出锁定标记')
  assert.match(code, /accounting_period:\s*updated\?\.accounting_period \?\? row\?\.accounting_period \?\? ''/, 'mergeRowAfterSave 必须同步所属期')
})

test('R117B12-3 列表行映射与目录导出取值', () => {
  const code = stripComments(MGMT)
  // 两处行构造（mapInvoiceRecord + parseCustomMetadata）都要带字段
  const mapCount = (code.match(/accounting_period:\s*r\.accounting_period \|\| ''/g) || []).length
  assert.ok(mapCount >= 1, 'mapInvoiceRecord 必须映射 accounting_period')
  assert.match(code, /accounting_period:\s*inv\.accounting_period \|\| ''/, 'parseCustomMetadata 必须映射 accounting_period')
  assert.match(code, /case 'accounting_period':\s*return row\.accounting_period \|\| ''/, 'catalogValueOf 必须显式处理所属期（导出/打印）')
})

test('R117B12-4 按所属期筛选：声明式 month 控件 + API 参数下推', () => {
  const code = stripComments(MGMT)
  // 第 117-B12 轮：单个「所属期」月控件（1280 下两个起止控件会把工具栏挤溢出）
  assert.match(code, /key:\s*'periodMonth',\s*type:\s*'month'/, '必须有所属期（month 控件）')
  assert.match(code, /period_from:\s*periodMonth\.value \|\| undefined/, '请求必须带 period_from')
  assert.match(code, /period_to:\s*periodMonth\.value \|\| undefined/, '请求必须带 period_to')
  const apiCode = stripComments(API)
  assert.match(apiCode, /period_from\?: string/, 'API 类型必须声明 period_from')
  assert.match(apiCode, /period_to\?: string/, 'API 类型必须声明 period_to')
})

test('R117B12-5 保存锁定规则（第 117-B12.5 收窄）：仅改为非默认值才锁定；未改保持；改回默认/清空解锁', () => {
  const code = stripComments(MGMT)
  assert.match(code, /const origPeriod = String\(\(now as any\)\.accounting_period \|\| ''\)/, '必须比较原所属期')
  assert.match(code, /const nextPeriod = String\(updated\.accounting_period \|\| ''\)/, '必须比较新所属期')
  assert.match(code, /defaultAccountingPeriod\(/, '必须按分类开关计算默认所属期')
  assert.match(code, /resolveAccountingPeriodOnSave\(\{/, '必须走统一锁定收窄纯函数')
  assert.match(code, /updated\.accounting_period_locked = apResolved\.locked/, '锁定标记由收窄结果写入')
})

test('R117B12-6 字段设置抽屉支持月份类型（所属期控件可配置）', () => {
  const code = stripComments(SETTINGS)
  assert.match(code, /\{ label: '月份', value: 'month' \}/, '设置抽屉的类型选项必须包含月份')
})

test('R117B12-7 分析视图口径文案改为「按所属期」', () => {
  const code = stripComments(RENDERER)
  // 第 117-B12.1 轮：全分类统一前一月 → 文案去掉「水电气」限定
  assert.match(code, /按所属期（默认取开票前一月）/, '主图副注必须使用所属期措辞')
  assert.ok(!code.includes('按费用归属月（次月开票计入上月）'), '不得残留旧的「次月开票计入上月」措辞')
})

test('R117B12-8 前后端唯一键名一致（Go subs 使用同一 key）', () => {
  const subtabs = fs.readFileSync(path.join(SRC, '../../internal/handler/invoice_subtabs_migration.go'), 'utf8')
  assert.match(subtabs, /Name:\s*"accounting_period",\s*Label:\s*"所属期",\s*Enabled:\s*true,\s*IsDefault:\s*true,\s*DataType:\s*"month"/,
    '后端标准 subs 必须与前端同一键名与类型')
  const fleet = fs.readFileSync(path.join(SRC, '../../internal/handler/fleet.go'), 'utf8')
  assert.match(fleet, /DaMigrateInvoiceAccountingPeriod117B12/, '启动流程必须调用所属期字段迁移')
})
