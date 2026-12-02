/**
 * 第 84 轮单测（第二批：任务 2 / 4 / 5 / 7 / 8 + 已完成的 1 / 3）。
 *
 * 覆盖：
 *  ③ 列宽零膨胀（distributeSurplus 全 0 + spacer 列）
 *  ② 保存即刻生效（设置保存后清列缓存）
 *  ④ 切卡零残影（同步清空 + reqSeq 竞态丢弃）
 *  ⑤ date 类型剥离 00:00:00
 *  ⑥ 单位全称 + 按钮 2 字
 *  ⑦ StandardPageHeader 全站挂载
 *  ⑧ 成本起止日期筛选 + 请车记录旧字段清理
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (f: string) => readFileSync(join(HERE, f), 'utf8')

// ---------- ③ 列宽零膨胀 ----------
test('列宽：distributeSurplus 恒返回全 0（数据列零膨胀）', async () => {
  const { distributeSurplus } = await import('./columnWidth')
  const natural = [130, 94, 112, 94, 79, 60, 60]
  for (const container of [400, 800, 1920]) {
    const extra = distributeSurplus(natural, natural.map(() => true), container)
    extra.forEach((e, i) => assert.equal(e, 0, `容器 ${container} 第 ${i} 列不应膨胀（实际 ${e}）`))
  }
})

test('列宽：存在隐形 spacer 列作为唯一富余吸收者', async () => {
  const { withSpacerColumn, SPACER_COL_KEY } = await import('./columnWidth')
  const cols = withSpacerColumn([{ colKey: 'a' }] as any[])
  assert.equal(cols.length, 2)
  const last: any = cols[cols.length - 1]
  assert.equal(last.colKey, SPACER_COL_KEY)
  assert.equal(last.title, '', 'spacer 必须无标题')
  assert.ok(!last.width, 'spacer 不给固定 width（由 minWidth 吸收富余）')
})

test('列宽：三处表格的最后一列不再拿 minWidth 吸富余', () => {
  for (const f of ['FleetRecordList.vue', 'HrManagement.vue', 'InvoiceManagement.vue']) {
    const src = read(f)
    assert.doesNotMatch(src, /i === vis\.length - 1\) base\.minWidth/, `${f} 仍在给最后一列 minWidth`)
    assert.match(src, /withSpacerColumn\(cols\)/, `${f} 必须追加 spacer 列`)
  }
})

// ---------- ② 保存即刻生效 ----------
test('保存免重置：columnStorage 提供按 key / 按前缀两种清理', async () => {
  const mod = await import('./columnStorage')
  assert.equal(typeof mod.clearColumnCache, 'function')
  assert.equal(typeof mod.clearColumnCacheByPrefix, 'function')
})

test('保存免重置：车队/能耗保存成功后都清列缓存再重建列', () => {
  const fleet = read('FleetRecordList.vue')
  assert.match(fleet, /function onSettingsSaved\(\)\s*\{[\s\S]{0,300}clearColumnCache\(\[STORAGE_KEY\.value\]\)/,
    '车队保存必须先清当前视图缓存')
  assert.match(fleet, /clearColumnCacheByPrefix\(`weknora-fleet-/, '并清本菜单全部卡片缓存')

  const util = read('UtilitiesManagement.vue')
  assert.match(util, /clearColumnCacheByPrefix\('weknora-utility-'\)/, '能耗必须清市电/水电煤气缓存')
  assert.match(util, /clearColumnCacheByPrefix\('weknora-solar-'\)/, '能耗必须清光伏缓存')
})

// ---------- ④ 切卡零残影 ----------
test('切卡零残影：切卡瞬间同步清空 rows/total/selected 并置 loading', () => {
  const src = read('FleetRecordList.vue')
  const fn = src.slice(src.indexOf('function onKpiCardClick'), src.indexOf('// ---------------------------------------------------------------------------\n// 列表'))
  assert.match(fn, /rows\.value = \[\]/, '切卡必须同步清空 rows')
  assert.match(fn, /selectedKeys\.value = new Set\(\)/, '切卡必须同步清空勾选')
  assert.match(fn, /loading\.value = true/, '切卡必须立即置 loading')
})

test('切卡零残影：reqSeq 丢弃过期响应', () => {
  const src = read('FleetRecordList.vue')
  assert.match(src, /let listReqSeq = 0/, '必须有序号计数器')
  assert.match(src, /const mySeq = \+\+listReqSeq/, '每次请求自增取号')
  assert.match(src, /if \(mySeq !== listReqSeq\) return/, '过期响应必须丢弃')
  assert.match(src, /if \(mySeq === listReqSeq\) loading\.value = false/, '过期请求不得解除 loading')
})

test('切卡零残影：数据源变化判据包含成本多分类', () => {
  const src = read('FleetRecordList.vue')
  assert.match(src, /\(isArchive\.value \|\| isCostScope\.value\) \? activeCategoryName\.value : meta\.value\.singleCategory/,
    'reqKey 必须用 activeCategoryName，否则切卡片 key 不变故不清空')
})

// ---------- ⑤ date 剥离 ----------
test('date 类型：交费截止等「截止/到期」列不带 00:00:00', async () => {
  const { formatCellDateTime } = await import('./formatDateTime')
  for (const label of ['交费截止', '合同到期', '保险到期', '有效期止']) {
    const out = formatCellDateTime(label, '2026-11-09 00:00:00')
    assert.equal(out, '2026-11-09', `${label} 输出了 ${out}`)
  }
  assert.equal(formatCellDateTime('订单时间', '2026-11-09 13:05:07', 'datetime'), '2026-11-09 13:05:07',
    'datetime 类型必须保留时分秒')
})

test('date 类型：能耗列渲染走中台统一出口', () => {
  const src = read('utilityBillColumns.ts')
  assert.match(src, /formatCellDateTime\(label, v, c\.fieldType\)/,
    '不得再用 /日期/.test(label) 二分法（交费截止会被判成 datetime）')
})

// ---------- ⑥ 单位全称 + 按钮 2 字 ----------
test('单位全称：业主单位常量是全称，不是简称', () => {
  const src = read('TenantBilling.vue')
  assert.match(src, /const OWNER_UNIT = '重庆星达铜业有限公司'/, 'OWNER_UNIT 必须是工商全称')
  assert.doesNotMatch(src, /const OWNER_UNIT = '重庆星达'/, '不得再硬编码简称')
})

test('单位全称：业主视角判断走 sameCompany（全称/简称等价）', () => {
  const src = read('TenantBilling.vue')
  assert.match(src, /isOwnerView = computed\(\(\) => sameCompany\(useUnit\.value, OWNER_UNIT, \[\]\)\)/)
})

test('费用清单：重新核算按钮已 2 字化为「核算」', () => {
  const src = read('TenantBilling.vue')
  assert.match(src, /\{\{ isOwnerView \? '核算' : '生成账单' \}\}/, '按钮文案必须是「核算」')
  assert.doesNotMatch(src, />\s*重新核算\s*</, '模板里不得再有「重新核算」按钮')
})

// ---------- ⑦ StandardPageHeader ----------
test('页头：中台组件存在且主副标题样式统一', () => {
  const src = readFileSync(join(HERE, '../../components/business/StandardPageHeader.vue'), 'utf8')
  assert.match(src, /data-page-header/, '必须有可断言锚点')
  assert.match(src, /font-size: 20px/, '主标题 20px')
  assert.match(src, /font-weight: 600/, '主标题 600')
  assert.match(src, /sph-subtitle/, '必须有副标题')
})

test('页头：4 个顶层入口全部挂载', () => {
  const cases: Array<[string, string, string]> = [
    ['UtilitiesManagement.vue', '能耗管理', '账单归档、水电气核算与费用清单管理'],
    ['FleetManagement.vue', '车队管理', '车辆证照、司机档案、维保记录与车队成本管理'],
    ['HrManagement.vue', '人事管理', '员工花名册、劳动合同、社保公积金与宿舍管理'],
    ['InvoiceManagement.vue', '发票管理', ''],
  ]
  for (const [f, title, sub] of cases) {
    const src = read(f)
    assert.match(src, /<StandardPageHeader/, `${f} 未挂载 StandardPageHeader`)
    assert.ok(src.includes(`title="${title}"`), `${f} 主标题应为「${title}」`)
    if (sub) assert.ok(src.includes(`subtitle="${sub}"`), `${f} 副标题缺失或文案不符`)
  }
})

// ---------- ⑧ 成本日期筛选 + 请车记录清理 ----------
test('成本日期筛选：4 卡片按各自时间主键提供起止日期', () => {
  const src = read('FleetRecordList.vue')
  assert.match(src, /if \(isCostScope\.value\) \{[\s\S]{0,600}key: 'dateRange'/, '成本卡必须提供 dateRange')
  for (const hint of ['订单时间', '开始充电时间', '用车时间', '出险日期']) {
    assert.ok(src.includes(hint), `缺少时间主键提示「${hint}」`)
  }
})

test('后端：列表同时接受 start_date/end_date 与 date_from/date_to', () => {
  const src = readFileSync(join(HERE, '../../../../internal/handler/fleet.go'), 'utf8')
  assert.match(src, /c\.Query\("start_date"\)/, '必须支持 start_date')
  assert.match(src, /c\.Query\("end_date"\)/, '必须支持 end_date')
  assert.match(src, /c\.Query\("date_from"\)/, '兼容 date_from')
})

test('请车记录：旧字段清理迁移存在且幂等', () => {
  const src = readFileSync(join(HERE, '../../../../internal/handler/fleet_round82.go'), 'utf8')
  assert.match(src, /func \(h \*FleetHandler\) hrCleanDispatchLegacyFields84/, '必须有清理函数')
  // 第 85 轮：补清「审批人 / 结束时间」（旧请车台账口径，新体系无对应列）。
  for (const legacy of ['事由', '审批状态', '开始时间', '用车地点', '申请人', '随行人数', '审批人', '结束时间']) {
    assert.ok(src.includes(`"${legacy}": true`), `清理名单必须含「${legacy}」`)
  }
  // 必须只删字段定义、不动记录：函数体内不得出现软删/硬删。
  // （`deleted_at IS NULL` 是查询条件，不能当删除判据 —— 会误报。）
  const fn = src.slice(
    src.indexOf('func (h *FleetHandler) hrCleanDispatchLegacyFields84'),
    src.indexOf('func (h *FleetHandler) hrCleanDispatchLegacyFields84') + 1800,
  )
  assert.doesNotMatch(fn, /Update\("deleted_at"/, '不得软删记录')
  assert.doesNotMatch(fn, /\.Delete\(/, '不得硬删记录')
  assert.match(fn, /Update\("subs"/, '只更新字段定义列表')
})
