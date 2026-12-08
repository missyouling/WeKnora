/**
 * 第 96 轮单测：上游隔离、明细行对齐、Demo 复用发票 / 历史记录成熟逻辑。
 *
 * 四组契约：
 *  ① `PanelResizeHandle.vue` 必须与 WeKnora 上游 100% 一致（侧边栏不再常驻灰线），
 *     二开几何只存在于 `business/DaDrawerResizeHandle.vue`，经 `handle-variant` 接入；
 *  ② `StandardFieldConfigList` 的明细行必须占住「默认表头」轨道，不得多一格导致 ⋮ 折行；
 *  ③ Demo 票据分页复用发票真实字段 / FleetUploadDialog 结构 / 发票打印外壳；
 *  ④ Demo 历史记录删除操作列、状态语义色、批量重解析/重提取、字段与设置入口齐全。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const DEMO = read('./StandardMidplatformDemo.vue')
const SFCL = read('../../components/business/StandardFieldConfigList.vue')
const SETTING = read('../../components/settings/SettingDrawer.vue')
const DA_HANDLE = read('../../components/business/DaDrawerResizeHandle.vue')
const UPSTREAM_HANDLE = read('../../components/PanelResizeHandle.vue')
const STD_SETTING = read('../../components/business/StandardSettingDrawer.vue')
const STD_DETAIL = read('../../components/business/StandardDetailDrawer.vue')
const UPLOAD = read('./demo/DemoFleetUploadDialog.vue')
const PRINT = read('./demo/DemoPrintPreview.vue')
const HISTORY_DATA = read('./demo/demoHistory.ts')
const INVOICE_DATA = read('./demo/demoInvoice.ts')
const DOC = read('../../../../docs/MIDPLATFORM_STANDARD.md')

// ---------------------------------------------------------------------------
// ① 上游隔离
// ---------------------------------------------------------------------------
test('上游手柄：PanelResizeHandle 保持原项目悬浮抓手（不再常驻细线）', () => {
  assert.match(UPSTREAM_HANDLE, /width: 8px;/, '上游热区宽 8px')
  assert.match(UPSTREAM_HANDLE, /--grip-offset: -12px;/, '上游抓手偏移')
  assert.match(UPSTREAM_HANDLE, /opacity: 0;/, '静止态不可见（侧边栏无灰线）')
  assert.doesNotMatch(UPSTREAM_HANDLE, /left: -12px;/, '不得残留二开遮罩区偏移')
  assert.doesNotMatch(UPSTREAM_HANDLE, /opacity: 0\.55/, '不得残留二开常驻透明度')
  assert.doesNotMatch(UPSTREAM_HANDLE, /DaDrawerResizeHandle/, '上游不得引用二开组件')
})

test('二开手柄：DaDrawerResizeHandle 复刻知识库抽屉几何且独立成文件', () => {
  assert.match(DA_HANDLE, /width: 12px;/)
  assert.match(DA_HANDLE, /&--left \{ left: -12px; \}/)
  assert.match(DA_HANDLE, /width: 2px;/)
  assert.match(DA_HANDLE, /opacity: 0\.55;/)
  assert.match(DA_HANDLE, /background: var\(--td-brand-color\);/)
  assert.match(DA_HANDLE, /role="separator"/)
})

test('手柄分流：默认上游，二开抽屉壳显式 handle-variant="da"', () => {
  assert.match(SETTING, /handleVariant\?: 'upstream' \| 'da'/)
  assert.match(SETTING, /handleVariant: 'upstream'/, '默认必须是上游形态')
  assert.match(SETTING, /<DaDrawerResizeHandle v-if="handleVariant === 'da'"/)
  assert.match(SETTING, /<PanelResizeHandle v-else/)
  assert.match(STD_SETTING, /handle-variant="da"/)
  assert.match(STD_DETAIL, /handle-variant="da"/)
})

// ---------------------------------------------------------------------------
// ② 明细行网格对齐
// ---------------------------------------------------------------------------
test('明细行：表头开关落在「表头」轨道，⋮ 不再折行（第 101 轮补回真实开关）', () => {
  const iWidth = SFCL.indexOf('class="sfcf-width"')
  const iSwitch = SFCL.indexOf('data-sfcf-default-switch')
  assert.ok(iWidth > 0 && iSwitch > iWidth, '表头开关必须在列宽之后（表头列位置）')
  // 第 101 轮：items 行不再是空白占位，改为真实可切换的表头开关
  assert.doesNotMatch(SFCL, /class="sfcf-blank"/, '不得再保留空白占位格')
  // 表头开关必须对**所有**行渲染（含 items），只有 showExtractRule 时才隐藏
  assert.match(SFCL, /<span v-if="!showExtractRule" class="sfcf-swcell">[\s\S]{0,300}data-sfcf-default-switch/,
    '表头开关必须由 showExtractRule 控制，而不是 itemsToggle')
  assert.doesNotMatch(SFCL, /v-if="row\.itemsToggle"[\s\S]{0,80}sfcf-blank/, '不得再按 itemsToggle 分叉占位')
})

test('Demo 字段配置：明细类型进入下拉并驱动 itemsToggle', () => {
  assert.match(DEMO, /\{ label: '明细', value: 'items' \}/)
  assert.match(DEMO, /itemsToggle: f\.dataType === 'items'/)
  assert.match(DEMO, /mkField\('项目明细', 'items'/)
})

// ---------------------------------------------------------------------------
// ③ 票据分页复用发票管理
// ---------------------------------------------------------------------------
test('票据字段：1:1 对齐发票管理真实字段，不含虚假的名称/编号', () => {
  for (const label of ['发票号码', '开票日期', '发票类型', '金额', '税率', '税额', '价税合计', '购买方', '购买方税号', '销售方', '销售方税号', '开票人', '提取状态', '标签', '项目明细']) {
    assert.match(DEMO, new RegExp(`mkField\\('${label}'`), `票据字段缺少 ${label}`)
  }
  const receiptBlock = DEMO.slice(DEMO.indexOf('  receipt: ['), DEMO.indexOf('  history: ['))
  assert.doesNotMatch(receiptBlock, /mkField\('编号'|mkField\('名称'/, '票据卡不得再保留虚假名称/编号字段')
})

test('票据演示数据：同源三页 P1/P2/P3 + 单页无标', () => {
  assert.match(INVOICE_DATA, /页码: 1, 总页数: 3/)
  assert.match(INVOICE_DATA, /页码: 2, 总页数: 3/)
  assert.match(INVOICE_DATA, /页码: 3, 总页数: 3/)
  assert.match(INVOICE_DATA, /页码: 1, 总页数: 1/)
  assert.match(INVOICE_DATA, /receiptPageLabel\(r\.页码, r\.总页数\)/)
  assert.match(INVOICE_DATA, /项目明细:/)
})

test('上传弹窗：复用 FleetUploadDialog 结构与状态色，废弃自造弹窗', () => {
  assert.doesNotMatch(DEMO, /DemoUploadDialog/, '旧自造弹窗必须移除')
  assert.match(DEMO, /<DemoFleetUploadDialog/)
  assert.match(UPLOAD, /class="fu-type-row"/)
  assert.match(UPLOAD, /class="fu-dropzone"/)
  assert.match(UPLOAD, /class="fu-list"/)
  assert.match(UPLOAD, /class="fu-item"/)
  assert.match(UPLOAD, /fu-item-status--ok/)
  assert.match(UPLOAD, /width="640px"/)
})

test('打印预览：复用发票 .invoice-print-* 外壳，列表/单页双模式', () => {
  assert.match(DEMO, /<DemoPrintPreview/)
  assert.match(PRINT, /class="invoice-print-mask"/)
  assert.match(PRINT, /class="invoice-print-dialog"/)
  assert.match(PRINT, /class="invoice-print-header"/)
  assert.match(PRINT, /class="invoice-print-footer"/)
  assert.match(PRINT, /mode === 'list'/)
  assert.match(PRINT, /data-demo-print-list/)
  assert.match(PRINT, /data-demo-print-pdf/)
  assert.match(DEMO, /pdfSrcOf\(samplePdfUrl, Number\(target\['页码'\] \|\| 1\)\)/)
})

// ---------------------------------------------------------------------------
// ④ 历史记录规范
// ---------------------------------------------------------------------------
test('历史列表：无操作列 / 无行内 ⋮，状态列语义彩色', () => {
  assert.doesNotMatch(DEMO, /colKey: 'ops'/, '表头不得再有操作列')
  assert.doesNotMatch(DEMO, /data-demo-history-more/, '行内不得再有 ⋮')
  assert.match(DEMO, /const STATUS_COLOR: Record<'ok' \| 'warn' \| 'danger' \| 'idle', string>/)
  assert.match(DEMO, /style: \{ color: STATUS_COLOR\[tone\] \}/)
  assert.match(DEMO, /'待提取'\) return 'warn'/, '待提取必须是橙色而非正文灰')
  assert.match(DEMO, /mkField\('解析状态', 'status'/)
  assert.match(DEMO, /mkField\('提取状态', 'status'/)
})

test('历史工具：搜索 + 上传日期区间 + 分类/状态；字段与设置并存', () => {
  assert.match(DEMO, /if \(activeCard\.value === 'history'\) \{/)
  assert.match(DEMO, /placeholders: \['上传开始', '上传结束'\]/)
  assert.match(DEMO, /key: 'category', type: 'select'/)
  assert.match(DEMO, /key: 'status', type: 'select'/)
  assert.match(DEMO, /const settingsText = computed\(\(\) => '设置'\)/, '历史记录也必须有设置入口')
  assert.match(DEMO, /`\$\{cardLabel\(activeCard\)\}设置`/)
})

test('历史批量动作：重新提取 / 重新解析 / 打印列表 / 导出 / 删除', () => {
  assert.match(DEMO, /function retryExtractSelected\(\)/)
  assert.match(DEMO, /function retryParseSelected\(\)/)
  assert.match(DEMO, /@click="retryExtractSelected">重新提取/)
  assert.match(DEMO, /@click="retryParseSelected">重新解析/)
  assert.match(DEMO, /data-demo-batch-print[\s\S]{0,80}打印列表/)
  assert.match(DEMO, /data-demo-batch-export @click="exportRows">导出/)
  assert.match(DEMO, /确定删除所选 \$\{selectedKeys\.length\} 条记录/)
  assert.match(HISTORY_DATA, /canRetryParse/)
  assert.match(HISTORY_DATA, /canRetryExtract/)
})

test('历史数据：成功 / 提取失败 / 解析失败 / 待提取四态齐备', () => {
  assert.match(HISTORY_DATA, /提取状态: '提取成功'/)
  assert.match(HISTORY_DATA, /提取状态: '提取失败'/)
  assert.match(HISTORY_DATA, /解析状态: '解析失败'/)
  assert.match(HISTORY_DATA, /提取状态: '待提取'/)
})

// ---------------------------------------------------------------------------
// ⑤ 规范固化
// ---------------------------------------------------------------------------
test('规范：两条永久铁律已入库（文档版）', () => {
  // AGENTS.md 被仓库 .gitignore（本地规范），CI 无此文件；铁律同步固化在文档里。
  assert.match(DOC, /## 0\. 两条永久铁律/)
  assert.match(DOC, /### 0\.1 绝对不动 WeKnora 原项目/)
  assert.match(DOC, /### 0\.2 Demo 复用优先/)
  assert.match(DOC, /DaDrawerResizeHandle/)
  assert.match(DOC, /严禁抛开现有成熟组件凭空重造简陋轮子/)
})