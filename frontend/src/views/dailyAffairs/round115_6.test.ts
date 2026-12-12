// 第 115.6 轮前端契约：发票管理浮动栏文案收口 + 全动作自动清选隐藏 + 严格导出选中。
//
// 本轮只做「文案 / 清选交互 / 导出边界」三件事，零版式漂移，
// 因此断言全部落在「源码字符串契约」层面（与既有一致），不引入 DOM 快照。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const MGMT = read('./InvoiceManagement.vue')
const HIST = read('./InvoiceHistoryPanel.vue')
const TRANSFER = read('./InvoiceTransferDialog.vue')
const PDF = read('./useCatalogPdf.ts')

/** 取一个函数体（从 `function/const 名` 起，到下一个同层声明或文件末）。 */
function fnBody(src: string, name: string): string {
  const re = new RegExp(`(?:async function|const|function)\\s+${name}\\b`)
  const m = re.exec(src)
  assert.ok(m, `未找到函数 ${name}`)
  const start = m.index
  const rest = src.slice(start + 1)
  const endRe = /\n(?:async function |function |const [A-Za-z_$][\w$]*\s*=\s*(?:async\s*)?\()/
  const em = endRe.exec(rest)
  return em ? src.slice(start, start + 1 + em.index) : src.slice(start)
}

// ---------------------------------------------------------------------------
// 一、文案：浮动栏按钮为「转移分类」
// 第 116 轮回调：上一轮误改为「转移分组」，本轮恢复为更准确的「转移分类」。
// ---------------------------------------------------------------------------

test('R115.6-1 业务页浮动栏按钮文案为「转移分类」，不再出现「转移分组」', () => {
  assert.match(MGMT, /转移分类/, '浮动栏必须显示「转移分类」')
  assert.ok(!/转移分组/.test(MGMT), '不得残留「转移分组」')
})

test('R115.6-2 转移弹窗标题/提示同步为「分类」口径', () => {
  assert.ok(!/转移分组/.test(TRANSFER), '转移弹窗不得残留「转移分组」')
})

// ---------------------------------------------------------------------------
// 二、业务页 7 个动作全部自动清选
// ---------------------------------------------------------------------------

test('R115.6-3 业务页：导出 Excel 执行后自动清选', () => {
  const body = fnBody(MGMT, 'handleBatchExportExcel')
  assert.match(body, /clearSelectionSafe\(\)/, '导出后必须调用 clearSelectionSafe()')
})

test('R115.6-4 业务页：打印列表执行后自动清选', () => {
  const body = fnBody(MGMT, 'handleBatchCatalog')
  assert.match(body, /clearSelectionSafe\(\)/, '打印列表后必须调用 clearSelectionSafe()')
})

test('R115.6-5 业务页：单页打印执行后自动清选', () => {
  const body = fnBody(MGMT, 'handleBatchPrint')
  assert.match(body, /clearSelectionSafe\(\)/, '单页打印后必须调用 clearSelectionSafe()')
})

test('R115.6-6 业务页：重新解析 / 重新提取 触发后自动清选', () => {
  for (const fn of ['handleReExtract', 'handleExtractOnly']) {
    const body = fnBody(MGMT, fn)
    assert.match(body, /clearSelectionSafe\(\)/, `${fn} 后必须清选`)
  }
})

test('R115.6-7 业务页：删除确认执行成功后清选（取消不清）', () => {
  // 删除成功路径必须清选；clearSelectionSafe 内已处理气泡关闭
  const body = fnBody(MGMT, 'clearSelectionSafe')
  assert.match(body, /selectedRowKeys\.value = \[\]/, 'clearSelectionSafe 必须清空 selectedRowKeys')
  assert.match(body, /delPopVisible\.value = false/, 'clearSelectionSafe 必须关闭删除气泡')
})

// ---------------------------------------------------------------------------
// 三、历史页 6 个动作全部自动清选
// ---------------------------------------------------------------------------

test('R115.6-8 历史页：重新解析 / 重新提取 执行后自动清选', () => {
  for (const fn of ['retryReparseThenExtract', 'retryExtractOnly']) {
    const body = fnBody(HIST, fn)
    assert.match(body, /clearSelection\(\)/, `${fn} 后必须 clearSelection()`)
  }
})

test('R115.6-9 历史页：打印列表 / 源文件打印 / 导出 执行后自动清选', () => {
  for (const fn of ['printList', 'printSourceList', 'exportCsv']) {
    const body = fnBody(HIST, fn)
    assert.match(body, /clearSelection\(\)/, `${fn} 后必须 clearSelection()`)
  }
})

test('R115.6-10 历史页：删除执行后自动清选（已有，防回退）', () => {
  const body = fnBody(HIST, 'removeSelected')
  assert.match(body, /clearSelection\(\)|selectedKeys\.value = \[\]/, '删除后必须清选')
})

// ---------------------------------------------------------------------------
// 四、严格导出选中（移除全量回退）
// ---------------------------------------------------------------------------

test('R115.6-11 业务页导出严格仅导出勾选记录，无 filteredRows 全量回退', () => {
  const body = fnBody(MGMT, 'handleBatchExportExcel')
  // 两种历史写法都要禁：`a || b` 与 `a.length ? a : b`
  assert.ok(
    !/selectedRows\.value\s*\|\|\s*filteredRows/.test(body),
    '不得保留 selectedRows || filteredRows 的全量回退',
  )
  assert.ok(
    !/selectedRows\.value\.length\s*\?\s*selectedRows\.value\s*:\s*filteredRows/.test(body),
    '不得保留「未选中则导出全部」的三元回退',
  )
  // 未选中时必须提示并返回
  assert.match(body, /MessagePlugin\.warning/, '未选中时必须有提示')
})

// ---------------------------------------------------------------------------
// 五、打印能力不被破坏（防回归）
// ---------------------------------------------------------------------------

test('R115.6-12 打印列表仍走六同步列 + 单页打印仍组合渲染多条', () => {
  const cat = fnBody(MGMT, 'handleBatchCatalog')
  assert.match(cat, /visibleColDefs/, '打印列表必须用当前可见列（六同步）')
  const pr = fnBody(MGMT, 'handleBatchPrint')
  assert.match(pr, /for \(const r of rows\)/, '单页打印必须遍历全部选中行')
  assert.match(pr, /copyPages/, '单页打印必须按页合并 PDF')
})

test('R115.6-13 useCatalogPdf 文件头注释已更正为「纵向优先」', () => {
  assert.ok(
    !/固定 A4 横向/.test(PDF),
    '过时注释「固定 A4 横向」必须更正',
  )
  assert.match(PDF, /纵向/, '注释必须说明纵向优先')
})

// ---------------------------------------------------------------------------
// 六、清选视觉态（虚拟滚动表特有）
// ---------------------------------------------------------------------------

test('R115.6-14 清选必须同时清数据源与 DOM 视觉态（虚拟滚动表）', () => {
  // 真机根因：只清 selectedRowKeys 时，虚拟滚动表视口内残留 checked 的 checkbox。
  // 必须递增表格重建键强制重挂载，DOM 才会按空数据重渲染。
  const body = fnBody(MGMT, 'clearSelectionSafe')
  assert.match(body, /selectedRowKeys\.value = \[\]/, '必须清数据源')
  assert.match(body, /tableRenderKey\.value\+\+/, '必须递增表格重建键（清 DOM 视觉残留）')
  assert.match(MGMT, /:key="tableRenderKey"/, '表格必须绑定重建键')
})
