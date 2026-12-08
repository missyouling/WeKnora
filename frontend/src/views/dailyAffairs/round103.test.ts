// 第 103 轮前端契约测试：明细子字段可展开增删改 / 上传弹窗任务清理与实时同步 /
// .xml 数电发票全链路（上传放开 + 预览可读）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { toSubsPayload, type EditableField } from './fleetCategorySubs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const SFCL = read('../../components/business/StandardFieldConfigList.vue')
const DRAWER = read('./InvoiceCardSettingsDrawer.vue')
const DIALOG = read('./FleetUploadDialog.vue')
const PREVIEW = read('../../utils/filePreview.ts')

/** 去注释后的源码（仅用于否定断言：注释里会解释被删掉的旧实现）。 */
const code = (src: string) => src
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

// ===========================================================================
// 一、明细子字段：展开增删改（结构 + 持久化）
// ===========================================================================

test('R103-1 字段配置组件提供 opt-in 展开能力（其它模块零变化）', () => {
  assert.match(SFCL, /expandableKeys\?: string\[\]/, '必须有可展开键集合')
  assert.match(SFCL, /expandedKeys\?: string\[\]/, '必须有展开态集合')
  assert.match(SFCL, /\(e: 'toggle-expand', row: StandardFieldRow\): void/)
  // 箭头只在 expandableKeys 命中时渲染，且带 data 锚点供 e2e 断言
  assert.match(SFCL, /v-if="expandableKeys\.includes\(String\(row\.name \|\| ''\)\)"[\s\S]{0,400}data-sfcf-expand/)
  // 默认值必须为空数组：不传的调用方（人事/车队/能耗）行为完全不变
  assert.match(SFCL, /expandableKeys: \(\) => \[\],[\s\S]{0,60}expandedKeys: \(\) => \[\]/)
})

test('R103-2 设置抽屉渲染明细子字段编辑区（新增/改名/类型/显隐/排序/删除）', () => {
  assert.match(DRAWER, /:expandable-keys="expandableKeys" :expanded-keys="expandedItemsKeys"/)
  assert.match(DRAWER, /@toggle-expand="onToggleItems"/)
  assert.match(DRAWER, /data-ics-sub-list/, '必须有子字段列表锚点')
  assert.match(DRAWER, /data-ics-sub-add/, '必须有「新增子字段」入口')
  assert.match(DRAWER, /data-ics-sub-label/, '子字段名称可编辑')
  assert.match(DRAWER, /data-ics-sub-type/, '子字段数据类型可改')
  assert.match(DRAWER, /data-ics-sub-switch/, '子字段必须可显隐')
  assert.match(DRAWER, /data-ics-sub-del/, '子字段必须可删除')
  // 删除必须二次确认（CompactConfirm + 明确文案）
  assert.match(DRAWER, /<CompactConfirm manual :visible="subDelKey === sf\.key"[\s\S]{0,220}@confirm="removeSubField/)
  // 拖拽排序
  assert.match(DRAWER, /draggable="true"[\s\S]{0,200}@drop\.prevent="dropSubField\(subHost\(row\), i\)"/)
  // 默认折叠：expandedItems 初始为空对象
  assert.match(DRAWER, /const expandedItems = ref<Record<string, boolean>>\(\{\}\)/)
})

test('R103-3 子字段随底部「保存」落库（toSubsPayload 带 sub_fields）', () => {
  const field: EditableField = {
    name: 'items', label: '项目明细', enabled: true, isDefault: true,
    dataType: 'items', width: 0,
    subFields: [
      { key: 'name', label: '项目名称', dataType: 'text', width: 0 },
      { key: 'sub_9', label: '备注列', dataType: 'text', width: 0, enabled: false },
    ],
  }
  const payload = toSubsPayload([field]) as any[]
  const items = payload.find((p) => p.name === 'items')
  assert.ok(items, 'items 字段必须出现在 payload 里')
  assert.ok(Array.isArray(items.sub_fields), '必须下发 sub_fields')
  assert.equal(items.sub_fields.length, 2)
  assert.equal(items.sub_fields[0].key, 'name')
  assert.equal(items.sub_fields[0].label, '项目名称')
  // 显隐关闭必须显式下发 false（缺省 = 启用，这是后端 IsEnabled 的口径）
  assert.equal(items.sub_fields[1].enabled, false)
  // 非 items 字段不得携带 sub_fields（脏数据会被后端判为无效）
  const plain = toSubsPayload([{ ...field, name: 'invoiceNo', dataType: 'text' } as EditableField]) as any[]
  assert.equal(plain.find((p) => p.name === 'invoiceNo')!.sub_fields, undefined)
})

// ===========================================================================
// 二、上传弹窗：任务清理 + 实时同步
// ===========================================================================

test('R103-4 再次打开自动清理已结束任务，仅保留进行中', () => {
  // 第 104 轮：清理逻辑抽成 clearFinishedTasks()，打开与关闭两侧都调用。
  // 因此断言改为「watch(visible) 里调用了它」+「清理函数本身只保留在途状态」。
  const block = DIALOG.slice(DIALOG.indexOf("watch(() => props.visible"), DIALOG.indexOf("watch(() => props.defaultType"))
  assert.match(block, /if \(v\) clearFinishedTasks\(\)/, '打开时必须清理已结束项')
  const fn = DIALOG.slice(DIALOG.indexOf('function clearFinishedTasks'), DIALOG.indexOf('watch(() => props.visible'))
  assert.match(fn, /filter\(inFlight\)/, '清理必须只保留在途任务')
  for (const st of ['queued', 'uploading', 'parsing', 'extracting']) {
    assert.ok(DIALOG.includes(`'${st}'`), `进行中状态 ${st} 必须保留`)
  }
  // 清理后要立刻重算上报，避免父级状态条残留
  assert.match(fn, /emitProgress\(\)/)
})

test('R103-5 上传启动瞬间即上报（queued 也算进行中，状态条零延迟）', () => {
  const fn = DIALOG.slice(DIALOG.indexOf('function emitProgress'), DIALOG.indexOf('let autoCloseTimer'))
  assert.ok(fn.includes("t.status === 'queued'"), 'queued 必须参与上报（这是状态条迟到的根因）')
  assert.match(fn, /stage: \(t\.status === 'queued' \? 'uploading' : t\.status\)/, 'queued 映射成 uploading 阶段')
})

// ===========================================================================
// 三、.xml 数电发票
// ===========================================================================

test('R103-6 发票场景放开 .xml，其它场景不放', () => {
  assert.match(DIALOG, /isInvoice\.value\s*\n?\s*\?\s*'\.pdf,\.xml,\.png/, '仅发票 accept 含 xml')
  assert.match(DIALOG, /acceptAttr/, 'accept 必须是 computed（按 scope 切换）')
  assert.match(DIALOG, /支持 PDF \/ XML \/ JPG \/ PNG \/ WEBP \/ BMP，可多选/, '提示文案必须列出 XML')
  // 文件类型白名单：发票加 xml，其它仍不含
  assert.match(DIALOG, /isInvoice\.value\s*\n?\s*\?\s*\/\\\.\(pdf\|xml\|png\|jpg\|jpeg\|webp\|bmp\)\$\/i/)
})

test('R103-7 .xml 走专用确定性接口，且不再被 LLM 提取覆盖', () => {
  assert.match(DIALOG, /createInvoiceFromXML\(props\.kbId, \{/)
  // 拿到 id 后直接收尾：不能在 XML 分支继续走「轮询解析 + LLM 提取」
  const branch = DIALOG.slice(DIALOG.indexOf('if (isXml && isInvoice.value) {'), DIALOG.indexOf('// 轮询解析（无真实百分比接口，模拟递增）'))
  assert.match(branch, /t\.status = 'success'/)
  assert.match(branch, /return/)
  assert.ok(!branch.includes('extractQueue'), 'XML 分支不得排入 LLM 提取队列')
})

test('R103-8 xml 预览按高亮文本渲染（不白屏、不触发下载）', () => {
  assert.match(PREVIEW, /register\('text', \[[\s\S]*?'xml'[\s\S]*?\]\)/, 'xml 必须映射成 text 预览')
  assert.match(PREVIEW, /xml: 'application\/xml'/, 'mime 必须是 application/xml')
})
