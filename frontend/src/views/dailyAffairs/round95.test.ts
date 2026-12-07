/**
 * 第 95 轮单测：Demo 扩到 4 卡片母版（三大数据处理模式）+ 中台标准定版。
 *
 * 锁死五组契约：
 *  ① 子分类是**真实数据过滤**（在用 15 / 归档 3、有效 8 / 历史 3、票据按类型切）；
 *  ② 票据多页自动拆单：多页挂 `P1/P2`，**单页严禁 P1**；
 *  ③ PDF 页码锚点 `#page=N&view=FitH&navpanes=0`（抽屉里定位到对应页）；
 *  ④ 明细子表钩稽：数量 × 单价 → 小计 → 主表金额（删除行走 CompactConfirm）；
 *  ⑤ 模拟上传入列 + 历史任务重试转绿；历史 ⋮ 菜单的确认气泡必须 `manual`。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import {
  splitReceiptPages, receiptPageLabel, pdfSrcOf, lineSubtotal,
} from './demo/demoReceipt'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const DEMO = read('./StandardMidplatformDemo.vue')
const UPLOAD = read('./demo/DemoFleetUploadDialog.vue')
const LINES = read('./demo/DemoDetailLines.vue')
const DOC = read('../../../../docs/MIDPLATFORM_STANDARD.md')
const HISTORY_DATA = read('./demo/demoHistory.ts')

// ---------------------------------------------------------------------------
// ① 分母：4 张卡 + 15/3、8/3 真实数据
// ---------------------------------------------------------------------------
test('4 张标准场景卡：表单台账 / 单据档案 / 票据分页 / 历史记录', () => {
  assert.match(DEMO, /type CardKey = 'form' \| 'doc' \| 'receipt' \| 'history'/)
  for (const label of ['表单台账', '单据档案', '票据分页', '历史记录']) {
    assert.match(DEMO, new RegExp(`label: '${label}'`), `缺少卡片 ${label}`)
  }
})

test('表单台账：15 条在用 + 3 条归档（首屏 15 条契约不破）', () => {
  const active = (DEMO.match(/\{ id: 'f\d+', card: 'form', archived: false/g) || []).length
  const archived = (DEMO.match(/\{ id: 'f\d+', card: 'form', archived: true/g) || []).length
  assert.equal(active, 15, `在用记录应为 15 条（实际 ${active}）`)
  assert.equal(archived, 3, `归档记录应为 3 条（实际 ${archived}）`)
})

test('单据档案：8 条有效 + 3 条历史，保留 15 附件滚动验证记录', () => {
  const active = (DEMO.match(/\{ id: 'd\d+', card: 'doc', archived: false/g) || []).length
  const archived = (DEMO.match(/\{ id: 'd\d+', card: 'doc', archived: true/g) || []).length
  assert.equal(active, 8, `有效单据应为 8 条（实际 ${active}）`)
  assert.equal(archived, 3, `历史单据应为 3 条（实际 ${archived}）`)
  assert.match(DEMO, /id: 'd9'[\s\S]{0,1600}15 个附件/, '必须保留 15 个附件的滚动验证记录')
})

test('子分类真实过滤：在用/归档按 archived、票据按 sub 切分', () => {
  assert.match(DEMO, /function matchSub\(r: DemoRow\): boolean \{/)
  assert.match(DEMO, /subView\.value === 'archived' \? r\.archived : !r\.archived/)
  assert.match(DEMO, /if \(card === 'receipt'\) return \(r\.sub \|\| 'vat'\) === subView\.value/)
  assert.match(DEMO, /if \(!matchSub\(r\)\) return false/, '列表必须真的按子分类裁剪')
  // 历史记录没有子标签
  assert.match(DEMO, /history: \[\{ key: 'active', label: '历史记录' \}\]/)
  assert.match(DEMO, /v-if="hasSubViews"/)
})

// ---------------------------------------------------------------------------
// ② 票据拆单：多页 P1/P2，单页无标
// ---------------------------------------------------------------------------
test('多页拆单：一份 2 页 PDF → 2 条独立记录', () => {
  assert.deepEqual(splitReceiptPages(2), [
    { pageNo: 1, pageCount: 2 },
    { pageNo: 2, pageCount: 2 },
  ])
  assert.equal(splitReceiptPages(1).length, 1)
  assert.equal(splitReceiptPages(0).length, 1, '非法页数兜底为 1 页')
})

test('分页标：多页挂 P1/P2，单页必须为空串（严禁 P1）', () => {
  assert.equal(receiptPageLabel(1, 2), 'P1')
  assert.equal(receiptPageLabel(2, 2), 'P2')
  assert.equal(receiptPageLabel(1, 1), '', '单页票据不得挂 P1')
  assert.equal(receiptPageLabel(1, 0), '', '非法页数按单页处理')
  assert.equal(receiptPageLabel(3, 3), 'P3')
})

test('Demo 接入：拆单后写入 P1/P2，列表用专属胶囊渲染', () => {
  assert.match(DEMO, /splitReceiptPages\(sample\.pages\)/)
  assert.match(DEMO, /pageLabel: receiptPageLabel\(p\.pageNo, p\.pageCount\)/)
  assert.match(DEMO, /<template #page="\{ row \}: any">/)
  assert.match(DEMO, /class="demo-page-tag" data-demo-page-tag/)
})

// ---------------------------------------------------------------------------
// ③ PDF 页码锚点
// ---------------------------------------------------------------------------
test('PDF 锚点：整本 FitH，分页记录定位到 #page=N', () => {
  assert.equal(pdfSrcOf('demo.pdf'), 'demo.pdf#view=FitH&navpanes=0')
  assert.equal(pdfSrcOf('demo.pdf', 2), 'demo.pdf#page=2&view=FitH&navpanes=0')
  // 已带 hash 的地址不得叠加出两个 #
  assert.equal(pdfSrcOf('demo.pdf#page=9', 1), 'demo.pdf#page=1&view=FitH&navpanes=0')
})

test('Demo 接入：票据抽屉按当前记录页生成 iframe 地址', () => {
  assert.match(DEMO, /const receiptPdfSrc = computed\(\(\) => pdfSrcOf\(samplePdfUrl, currentPageNo\.value\)\)/)
  assert.match(DEMO, /const sourceFileSrc = computed\(\(\) => \(activeCard\.value === 'receipt' \? receiptPdfSrc\.value : samplePdfSrc\)\)/)
  assert.match(DEMO, /<iframe :key="sourceFileSrc" class="demo-src-iframe" :src="sourceFileSrc"/)
  assert.match(DEMO, /currentPageNo\.value = Number\(row\?\.页码 \|\| row\?\.pageNo \|\| 1\)/)
})

// ---------------------------------------------------------------------------
// ④ 明细子表钩稽
// ---------------------------------------------------------------------------
test('小计算法：数量 × 单价，两位小数不留浮点尾巴', () => {
  assert.equal(lineSubtotal(2, 400), 800)
  assert.equal(lineSubtotal(0.1, 3), 0.3)
  assert.equal(lineSubtotal('x', 3), 0)
  assert.equal(lineSubtotal(3, undefined), 0)
})

test('明细组件：行内增改删 + 小计实时 + 删除走 CompactConfirm', () => {
  assert.match(LINES, /data-demo-line-add/)
  assert.match(LINES, /data-demo-line-qty/)
  assert.match(LINES, /data-demo-line-price/)
  assert.match(LINES, /data-demo-line-sub/)
  assert.match(LINES, /lineSubtotal\(line\.qty, line\.price\)/)
  assert.match(LINES, /<CompactConfirm content="确定删除该明细行？"/)
  // 第 96 轮：改为**用户动作后**回传合计，避免打开抽屉就覆盖主表原金额
  assert.match(LINES, /function commit\(next: DetailLine\[\]\) \{/)
  assert.match(LINES, /const sum = Math\.round\(next\.reduce/)
})

test('Demo 接入：明细合计自动回填主表金额，且无明细时不清零', () => {
  assert.match(DEMO, /<DemoDetailLines v-if="\(activeCard === 'doc' \|\| activeCard === 'receipt'\) && !previewOpen"/)
  assert.match(DEMO, /if \(!recordVisible\.value\) return\r?\n\s{2}if \(!detailLines\.value\.length\) return/)
  assert.match(DEMO, /formModel\.value\['金额'\] = total/)
  assert.match(DEMO, /payload\.details = detailLines\.value\.map/)
  assert.match(DEMO, /details: \[\{ name: '更换机油机滤'/, '内置维保记录应带明细样例')
})

// ---------------------------------------------------------------------------
// ⑤ 模拟上传 / 历史重试
// ---------------------------------------------------------------------------
test('上传弹窗：对齐 FleetUploadDialog 的 DOM / 类名 + 四段状态 + done 回传', () => {
  // 第 96 轮复用铁律：不再自造简陋弹窗，结构与成熟组件同名同构
  assert.match(UPLOAD, /class="fu-type-row"/)
  assert.match(UPLOAD, /class="fu-dropzone"/)
  assert.match(UPLOAD, /class="fu-list"/)
  assert.match(UPLOAD, /:header="title" width="640px"/)
  assert.match(UPLOAD, /data-demo-upload-sample/)
  assert.match(UPLOAD, /上传中.*解析中.*提取中/s)
  assert.match(UPLOAD, /emit\('done', \{ type, samples \}\)/)
})

test('上传入列：单据整本 1 条；票据按页拆条；同时写历史台账', () => {
  assert.match(DEMO, /function onUploadDone\(payload: \{ type: string; samples: DemoUploadSample\[\] \}\)/)
  assert.match(DEMO, /整本单条，不分页/)
  assert.match(DEMO, /for \(const sample of samples\) \{/)
  assert.match(DEMO, /const pages: ReceiptPage\[\] = splitReceiptPages\(sample\.pages\)/)
  assert.match(DEMO, /pushHistory\(sample\.fileName, cardLabel\('receipt'\), sample\.pages\)/)
  assert.match(DEMO, /解析状态: '已完成', 提取状态: '提取成功'/)
})

test('历史记录：失败样例可批量重试转绿，且不再有行内 ⋮ 操作列', () => {
  assert.match(HISTORY_DATA, /提取状态: '提取失败'/, '必须内置 1 条失败样例')
  assert.match(DEMO, /function retryExtractSelected\(\)/)
  assert.match(DEMO, /r\['解析状态'\] = '已完成'/)
  assert.match(DEMO, /r\['提取状态'\] = '提取成功'/)
  assert.doesNotMatch(DEMO, /data-demo-history-more/, '第 96 轮删除行内操作列')
  assert.doesNotMatch(DEMO, /colKey: 'ops'/, '表头不得再有操作列')
})

// ---------------------------------------------------------------------------
// ⑥ 中台标准文档定版
// ---------------------------------------------------------------------------
test('标准文档：补齐三大模式对照表与迁移收口清单', () => {
  assert.match(DOC, /三大数据处理模式/)
  assert.match(DOC, /模式一 A/)
  assert.match(DOC, /模式一 B/)
  assert.match(DOC, /模式二/)
  assert.match(DOC, /模式三/)
  assert.match(DOC, /manual/)
  assert.match(DOC, /定版后全站迁移收口清单/)
  assert.match(DOC, /td-token-fallback/)
  assert.match(DOC, /required/)
})