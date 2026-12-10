// 第 111 轮前端契约测试：
//   1 「项目明细」六同步门控：编辑抽屉只在当前分类启用 items 时才渲染该区块
//   2 抽屉每次打开 / 切胶囊：所有可折叠项回到折叠态
//   3 新增字段即时保存：动态字段必须原样进入 PUT 载荷（pickDynamicFields 真调用）
//   4 Esc 嵌套收敛：浮层打开时只关浮层，不连带关闭抽屉
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pickDynamicFields } from './businessDetailForm'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const MGMT = read('./InvoiceManagement.vue')
const SETTINGS = read('./InvoiceCardSettingsDrawer.vue')
const DETAIL = read('./BusinessSplitDetailDrawer.vue')
const SHELL = read('../../components/business/StandardDetailDrawer.vue')

const code = (src: string) => src
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

function fnBody(src: string, signature: string): string {
  const start = src.indexOf(signature)
  assert.ok(start >= 0, `必须能定位到 ${signature}`)
  const bodyStart = src.indexOf('{', start)
  let depth = 0
  for (let i = bodyStart; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(bodyStart, i + 1)
    }
  }
  throw new Error(`${signature} 大括号未配平`)
}

// ---------------------------------------------------------------------------
// 1 项目明细：六同步门控
// ---------------------------------------------------------------------------

test('R111-1 详情抽屉的明细区块由「当前分类是否启用 items」决定，不再无条件渲染', () => {
  assert.match(MGMT, /:supports-sub-fields="detailItemsEnabled"/,
    '必须绑定 computed，不能写死 supports-sub-fields')
  assert.ok(!/\ssupports-sub-fields\s+item-label/.test(code(MGMT)),
    '不得保留无条件布尔属性写法')
})

test('R111-2 门控只认当前分类，找不到分类时按「无明细」处理（不做兜底）', () => {
  const fn = fnBody(MGMT, 'const itemsFieldEnabledOfRow = (row: InvoiceRow | null): boolean =>')
  assert.match(fn, /if \(!row\) return false/, '无当前行必须返回 false')
  assert.match(fn, /if \(!targetType\) return false/, '没有分类名必须返回 false')
  assert.match(fn, /String\(c\.name \|\| ''\) === targetType/, '必须按分类名精确匹配')
  assert.match(fn, /itemsF\.enabled !== false/, '必须读 items 的启用开关')
  // 绝不回退到「第一个分类」——那会把别的分类的配置套到当前票上
  assert.ok(!/\|\|\s*cats\[0\]/.test(fn), '门控不得兜底到 cats[0]')
})

test('R111-3 明细子列取值仍走同一口径（门控不改变子列来源）', () => {
  assert.match(MGMT, /const itemSubFields = computed\(\(\) => subFieldsOfRow\(currentRow\.value\)\)/)
  assert.match(MGMT, /const sfs: any\[\] = itemsF\?\.sub_fields \|\| \[\]/)
})

// ---------------------------------------------------------------------------
// 2 折叠态：打开抽屉 / 切胶囊一律重置
// ---------------------------------------------------------------------------

test('R111-4 设置抽屉每次打开都清空展开态（明细 / 枚举面板全部收起）', () => {
  const watch = fnBody(SETTINGS, 'watch(() => props.visible, (v) => {')
  assert.match(watch, /expandedItems\.value = \{\}/, '必须清空 expandedItems')
  assert.match(watch, /advancedMode\.value = false/, '高级模式必须关闭')
  assert.match(watch, /extractMode\.value = false/, '提取规则开关必须关闭')
  assert.match(watch, /expandedPromptCat\.value = ''/, '手风琴必须全部折叠')
})

test('R111-5 切换胶囊分组同样重置展开态（换了一组字段，旧的展开无意义）', () => {
  const pick = fnBody(SETTINGS, 'function pickGroup(name: string)')
  assert.match(pick, /expandedItems\.value = \{\}/)
  assert.match(pick, /expandedPromptCat\.value = ''/)
  assert.match(pick, /advancedMode\.value = false/)
})

test('R111-6 详情抽屉每次打开都把「源文件预览」折叠回去', () => {
  const idx = DETAIL.indexOf('watch(() => props.visible, (v) => {')
  assert.ok(idx > 0, '必须有 visible 监听')
  const body = DETAIL.slice(idx, idx + 220)
  assert.match(body, /if \(!v\) return/)
  assert.match(body, /previewExpanded\.value = false/)
  // 原有「换记录即折叠」的兜底保留
  assert.match(DETAIL, /watch\(\(\) => props\.row\?\.knowledgeId, \(\) => \{ previewExpanded\.value = false \}\)/)
})

test('R111-7 折叠态重置不影响「刚切成枚举自动展开」的当次便利', () => {
  const fn = fnBody(SETTINGS, 'function onTypeChange(')
  assert.match(fn, /if \(type === 'enum'\) expandedItems\.value = /,
    '切换为枚举时仍要在当次自动展开')
})

// ---------------------------------------------------------------------------
// 3 新增字段即时保存：动态字段必须进载荷
// ---------------------------------------------------------------------------

test('R111-8 pickDynamicFields 必须原样带出后加的自定义字段', () => {
  const data = {
    invoiceNo: '123', amount: 1, taxRate: 0.13, tax: 0.13, totalAmount: 1.13,
    buyerName: '甲', sellerName: '乙', issuer: '丙', remark: '', extractStatus: 'ok',
    tags: '', fileName: 'a.pdf', field1: '大学', enum_probe: ['甲', '乙'],
  }
  const out = pickDynamicFields(data)
  assert.equal(out.field1, '大学', '新增枚举字段必须进入 fields 桶')
  assert.deepEqual(out.enum_probe, ['甲', '乙'], '多选数组必须原样保留')
  assert.ok(!('invoiceNo' in out), '标准键不得混进动态桶')
  assert.ok(!('tax' in out), '税额同义键不得混进动态桶')
})

test('R111-9 保存链路用同一份表单对象组装载荷（不读旧快照）', () => {
  const fn = fnBody(MGMT, 'const persistEditForm = async (force: boolean) => {')
  assert.match(fn, /data: editForm\.value\.data \|\| \{\}/, '必须取当前 editForm')
  assert.match(fn, /buildDetailPayload\(/, '载荷必须统一走 buildDetailPayload')
  // 若出现「按字段清单重建 data」的写法，就会漏掉后加的字段 —— 明确禁止
  assert.ok(!/editFieldDefs\.map\(/.test(fn), '保存不得按字段清单重建数据')
})

// ---------------------------------------------------------------------------
// 4 Esc 嵌套收敛
// ---------------------------------------------------------------------------

test('R111-10 浮层打开时 Esc 只关浮层，不关闭抽屉', () => {
  const fn = fnBody(SHELL, 'function onEscCapture(e: KeyboardEvent)')
  assert.match(fn, /e\.key !== 'Escape'/, '必须只处理 Esc')
  assert.match(fn, /hasOpenPopup\(\)/, '必须先判断是否有浮层')
  assert.match(fn, /e\.stopPropagation\(\)/, '必须阻止事件继续传到 Drawer')
  assert.match(fn, /\.blur\(\)/, '必须让焦点移出以便收起浮层')
})

test('R111-11 Esc 监听只在抽屉打开期间挂载，关闭/卸载即移除', () => {
  assert.match(SHELL, /document\.addEventListener\('keydown', onEscCapture, true\)/)
  assert.match(SHELL, /document\.removeEventListener\('keydown', onEscCapture, true\)/)
  assert.match(SHELL, /onBeforeUnmount\(\(\) => \{[\s\S]{0,200}removeEventListener\('keydown', onEscCapture, true\)/)
})

test('R111-12 浮层判断必须排除隐藏节点（display/visibility/opacity）', () => {
  const fn = fnBody(SHELL, 'function hasOpenPopup(): boolean')
  assert.match(fn, /\.t-popup/)
  assert.match(fn, /display !== 'none'/)
  assert.match(fn, /visibility !== 'hidden'/)
  assert.match(fn, /opacity !== '0'/)
})
