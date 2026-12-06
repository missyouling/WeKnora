/**
 * 第 93 轮单测：生产止血 + 基座精准修复。
 *
 * 覆盖四类回归（都是第 92 轮批量替换的副作用）：
 *  ① 模板源码泄露：`@visible-change` 的属性尾巴被当成文本节点渲染到页面上；
 *  ② 危险确认气泡被自造成「无图标 / 取消在右 / 文字取消」，且非受控时点取消关不掉；
 *  ③ 详情抽屉左下角多出一个红色「删除」按钮（底栏应收敛为右侧 取消/保存）；
 *  ④ Demo 高级模板「恢复默认」生成的 Prompt 不含 `{{fields_schema}}` / `{{document_text}}`，
 *     高级参数实际不生效；PDF 预览还挂着一组自造缩放按钮。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'

import { buildExtractPrompt, missingPromptSlots, PROMPT_SLOTS } from './demo/demoSettings'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const DEMO = read('./StandardMidplatformDemo.vue')
const CONFIRM = read('../../components/business/CompactConfirm.vue')
const SFCL = read('../../components/business/StandardFieldConfigList.vue')
const SPLIT_DRAWER = read('./BusinessSplitDetailDrawer.vue')
const INVOICE = read('./InvoiceManagement.vue')

/** dailyAffairs 与 business 组件目录下的全部 .vue（含子目录）。 */
function vueFiles(dir: URL): Array<{ file: string; src: string }> {
  const out: Array<{ file: string; src: string }> = []
  const walk = (d: URL) => {
    for (const ent of readdirSync(d, { withFileTypes: true })) {
      const child = new URL(ent.name, d)
      if (ent.isDirectory()) walk(new URL(`${ent.name}/`, d))
      else if (ent.name.endsWith('.vue')) out.push({ file: ent.name, src: readFileSync(child, 'utf8') })
    }
  }
  walk(dir)
  return out
}

const DA_FILES = vueFiles(new URL('.', import.meta.url))
const BIZ_FILES = vueFiles(new URL('../../components/business/', import.meta.url))

// ---------------------------------------------------------------------------
// ① 模板零泄露（全量静态扫描）
// ---------------------------------------------------------------------------
/**
 * 取出 <template> 内的**文本节点**（跳过标签、属性与注释）。
 *
 * 必须自己扫而不是正则整段匹配：Vue 属性的值里合法地包含箭头函数
 * （`@update:visible="(v) => { if (!v) x = null }"`）与 `>`，直接对整段
 * 文本匹配 `{ if (` 会把所有正常代码全判成泄露。
 */
function templateTextNodes(src: string): string[] {
  const start = src.indexOf('<template>')
  const end = src.lastIndexOf('</template>')
  if (start < 0 || end < 0) return []
  const tpl = src.slice(start + '<template>'.length, end)
  const out: string[] = []
  let buf = ''
  let i = 0
  while (i < tpl.length) {
    const ch = tpl[i]
    if (ch === '<') {
      if (buf.trim()) out.push(buf)
      buf = ''
      if (tpl.startsWith('<!--', i)) {
        const close = tpl.indexOf('-->', i)
        i = close < 0 ? tpl.length : close + 3
        continue
      }
      // 跳过整个标签；属性值里的 > 不能当标签结束
      i += 1
      let quote = ''
      while (i < tpl.length) {
        const c = tpl[i]
        if (quote) { if (c === quote) quote = '' } else if (c === '"' || c === "'") quote = c
        else if (c === '>') { i += 1; break }
        i += 1
      }
      continue
    }
    buf += ch
    i += 1
  }
  if (buf.trim()) out.push(buf)
  return out
}

/** 文本节点里出现这些片段，说明模板语法被截断、源码直接渲染到了页面上。 */
const LEAK_PATTERNS: Array<[RegExp, string]> = [
  [/\{\s*if\s*\(/, '出现 JS 语句残片 { if ('],
  [/\}\s*"\s*>/, '出现属性尾巴 }">'],
  [/delPopRow|delItemPop|fieldDelPop/, '出现组件内部状态名'],
]

function findTemplateLeaks(src: string): string[] {
  const hits: string[] = []
  for (const node of templateTextNodes(src)) {
    for (const [re, label] of LEAK_PATTERNS) {
      if (re.test(node)) hits.push(`${label}：${node.trim().slice(0, 60)}`)
    }
  }
  return hits
}

test('模板静态扫描：<template> 文本节点内不得出现源码残片（扫描器自检）', () => {
  // 自检：第 92 轮真实事故片段必须被扫出来，否则后面的 0 命中毫无意义
  const bad = `<template><div>
    <CompactConfirm @cancel="x = null"> { if (!v) delPopRow = null }">
    </CompactConfirm></div></template>`
  assert.ok(findTemplateLeaks(bad).length >= 2, '扫描器必须能识别属性尾巴与 JS 残片')
  // 正常写法（属性里含箭头函数 + 大于号）不能被误判
  const good = `<template><CompactConfirm @update:visible="(v: boolean) => { if (!v) a = null }">
    <span v-if="a > 1">共 {{ a }} 条</span></CompactConfirm></template>`
  assert.deepEqual(findTemplateLeaks(good), [], '合法属性表达式不得误报')
})

test('模板静态扫描：全站 .vue 零源码泄露', () => {
  const offenders: string[] = []
  for (const { file, src } of [...DA_FILES, ...BIZ_FILES]) {
    for (const hit of findTemplateLeaks(src)) offenders.push(`${file}: ${hit}`)
  }
  assert.deepEqual(offenders, [], offenders.join('\n'))
})

test('模板静态扫描：CompactConfirm 开闭标签必须成对（不能只剩半个）', () => {
  const offenders: string[] = []
  for (const { file, src } of [...DA_FILES, ...BIZ_FILES]) {
    const opens = (src.match(/<CompactConfirm(?![^>]*\/>)/g) || []).length
    const closes = (src.match(/<\/CompactConfirm>/g) || []).length
    if (opens !== closes) offenders.push(`${file}: ${opens} 开 / ${closes} 闭`)
  }
  assert.deepEqual(offenders, [], offenders.join('\n'))
  // 两个重灾区必须仍在使用受控气泡（菜单点删除 → 气泡真正打开）
  const HISTORY = read('./FleetUploadHistoryDrawer.vue')
  assert.match(HISTORY, /:visible="delPopRow\?\.id === row\.id"/, '历史抽屉删除气泡必须受控')
  assert.match(HISTORY, /@update:visible="\(v: boolean\) => \{ if \(!v\) delPopRow = null \}"/)
  const PANEL = read('./FleetCertPanel.vue')
  assert.match(PANEL, /:visible="delItemPop\?\.id === item\.id"/, '分类删除气泡必须受控')
  assert.deepEqual(findTemplateLeaks(HISTORY), [], '历史抽屉不得再有源码残片')
  assert.deepEqual(findTemplateLeaks(PANEL), [], '分类面板不得再有源码残片')
})

// ---------------------------------------------------------------------------
// ② 确认气泡 = 原项目 Popconfirm 原生形态
// ---------------------------------------------------------------------------
test('CompactConfirm：橙色 ! + 原生双按钮（取消在左 / 删除在右），不自绘', () => {
  assert.match(CONFIRM, /<t-popconfirm/, '必须是 TDesign Popconfirm 薄封装')
  assert.match(CONFIRM, /theme: 'warning'/, 'warning 主题 → 橙色圆形 ! 图标')
  assert.match(CONFIRM, /:confirm-btn="\{ content: confirmText, theme: confirmTheme \}"/)
  assert.match(CONFIRM, /:cancel-btn="\{ content: cancelText \}"/, '取消走原生按钮（自带关闭行为）')
  assert.doesNotMatch(CONFIRM, /data-da-confirm-ok|data-da-confirm-cancel|<div class="da-confirm-actions">/,
    '不得再自绘按钮行（自绘的取消在非受控场景关不掉弹层）')
  assert.doesNotMatch(CONFIRM, /\.da-confirm /, '不得再维护自造样式')
  // 取消必须真正传下去，不能被「受控才关」的守卫吞掉
  assert.doesNotMatch(CONFIRM, /function onCancel\(\) \{\s*\r?\n\s*if \(props\.visible === undefined\) return/,
    '取消不得在非受控时直接 return')
})

test('确认气泡全站统一：字段配置也换掉自造 .sfcf-confirm', () => {
  assert.match(SFCL, /<CompactConfirm/, '字段删除确认走统一组件')
  assert.doesNotMatch(SFCL, /sfcf-confirm/, '旧的自造气泡样式类必须清干净')
  assert.doesNotMatch(SFCL, /<t-popconfirm/, '不得再保留第二套气泡实现')
})

// ---------------------------------------------------------------------------
// ③ 详情抽屉底栏只保留 取消 / 保存
// ---------------------------------------------------------------------------
test('详情抽屉：左下角不再有红色「删除」按钮', () => {
  assert.doesNotMatch(SPLIT_DRAWER, /<CompactConfirm content="确定删除该记录？"/, '删除按钮已移除')
  assert.doesNotMatch(SPLIT_DRAWER, /theme="danger">删除<\/t-button>/, '不得残留红色删除按钮')
  assert.doesNotMatch(SPLIT_DRAWER, /import CompactConfirm from/, '无用导入一并清掉')
  // footer-left 仍保留「重新提取」这类只读动作
  assert.match(SPLIT_DRAWER, /<template #footer-left>[\s\S]{0,400}重新提取/)
})

// ---------------------------------------------------------------------------
// ④ Demo 高级模板：两个必需插槽必须真实出现在默认模板里
// ---------------------------------------------------------------------------
const FIELDS = [
  { name: 'amount', label: '金额', dataType: 'amount', enabled: true, required: true },
  { name: 'plate', label: '车牌号', dataType: 'text', enabled: true },
  { name: 'hidden', label: '禁用字段', dataType: 'text', enabled: false },
]

test('buildExtractPrompt：默认模板同时含 {{fields_schema}} 与 {{document_text}}', () => {
  assert.deepEqual([...PROMPT_SLOTS], ['{{fields_schema}}', '{{document_text}}'])
  const tpl = buildExtractPrompt({
    scopeLabel: '车辆费用结算单',
    fields: FIELDS,
    rules: { plate: '[京津沪渝][A-Z][·]?[A-Z0-9]{5,6}' },
  })
  assert.ok(tpl.includes('{{fields_schema}}'), '缺少字段 Schema 注入点')
  assert.ok(tpl.includes('{{document_text}}'), '缺少原文注入点')
  assert.match(tpl, /车辆费用结算单/, '必须带上当前子分类')
  assert.match(tpl, /1\. 金额（金额，必填）/, '字段行必须含类型与必填')
  assert.match(tpl, /车牌号（单行文本，兜底正则 /, '配置了正则的字段要写明兜底正则')
  assert.doesNotMatch(tpl, /禁用字段/, '禁用字段不得进入模板')
  assert.deepEqual(missingPromptSlots(tpl), [], '默认模板不应缺任何插槽')
})

test('missingPromptSlots：用户删掉插槽时必须能报出来', () => {
  assert.deepEqual(missingPromptSlots('只有原文 {{document_text}}'), ['{{fields_schema}}'])
  assert.deepEqual(missingPromptSlots('只有 schema {{fields_schema}}'), ['{{document_text}}'])
  assert.deepEqual(missingPromptSlots('两个都没有'), ['{{fields_schema}}', '{{document_text}}'])
  assert.deepEqual(missingPromptSlots(''), ['{{fields_schema}}', '{{document_text}}'])
})

test('Demo：「恢复默认模板」用 buildPromptFor，且缺失插槽有轻量提醒', () => {
  assert.match(DEMO, /const tpl = buildPromptFor\(advancedSub\.value\)/)
  assert.match(DEMO, /if \(!tpl\) \{[\s\S]{0,120}MessagePlugin\.warning/)
  assert.match(DEMO, /const promptMissing = computed\(\(\) => missingPromptSlots\(promptModel\.value\)\)/)
  assert.match(DEMO, /data-demo-prompt-warn/, '缺失插槽必须有可见提醒')
  assert.match(DEMO, /模板缺少必需变量/)
})

// ---------------------------------------------------------------------------
// ⑤ Demo 源文件预览：无自造工具栏，iframe 带适应宽度参数
// ---------------------------------------------------------------------------
test('Demo PDF 预览：删自造缩放/全屏，iframe 用 #view=FitH 适应宽度', () => {
  assert.doesNotMatch(DEMO, /data-demo-src-zoom|data-demo-src-zoom-in|data-demo-src-zoom-out|data-demo-src-full/,
    '顶栏自造按钮组必须删除')
  assert.doesNotMatch(DEMO, /srcZoom|sourceFull|zoomSource/, '相关状态与函数必须清干净')
  assert.match(DEMO, /#view=FitH/, '必须带适应宽度参数')
  assert.match(DEMO, /<iframe :key="sourceFileSrc" class="demo-src-iframe" :src="sourceFileSrc"/)
  // 舞台不能再 auto 滚（否则 iframe 边框会把横向滚动条撑出来）
  assert.match(DEMO, /\.demo-src-stage \{[\s\S]{0,160}overflow: hidden;/)
})

test('Demo PDF 资源：中文矢量文本（字体子集 + ToUnicode），无问号占位', () => {
  const buf = readFileSync(new URL('../../../public/demo-sample.pdf', import.meta.url))
  const text = buf.toString('latin1')
  assert.equal((text.match(/\/Type\s*\/Page\b/g) || []).length, 2, '必须是 2 页')
  assert.match(text, /\/FontFile2/, '必须嵌入 TrueType 字体（否则中文显示为 ?）')
  assert.match(text, /\/ToUnicode/, '必须带 ToUnicode 映射（复制/检索得到中文而不是乱码）')
  assert.match(text, /\/Count 2/)
  assert.ok(text.trimEnd().endsWith('%%EOF'))
  assert.doesNotMatch(text, /\?\?\?\?\?/, '不得残留 ????? 占位')
})

// ---------------------------------------------------------------------------
// ⑥ 发票批量删除气泡：取消在左、危险操作在右
// ---------------------------------------------------------------------------
test('发票批量删除气泡：取消在左（默认浅色），删除在右（实心红）', () => {
  const block = INVOICE.slice(
    INVOICE.indexOf('<div class="del-pop-actions">'),
    INVOICE.indexOf('</div>', INVOICE.indexOf('<div class="del-pop-actions">')),
  )
  const cancelAt = block.indexOf('>取消</t-button>')
  const delAt = block.indexOf('theme="danger" @click="confirmPageDelete">删除</t-button>')
  assert.ok(cancelAt >= 0, '必须有不带 theme 的「取消」按钮')
  assert.ok(delAt > cancelAt, '「删除」必须排在「取消」右侧')
  assert.doesNotMatch(block, /variant="text" @click="closeDelPop"/, '取消不得再是纯文字按钮')
})
