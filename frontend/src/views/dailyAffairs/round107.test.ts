// 第 107 轮前端契约测试：
//   1 重新提取：纯点击触发 + 仅两按钮（仅提取 / 确定）+ 文案 ≤25 字
//   2 首屏卡片标题先出：缓存兜底 + 计数占位
//   3 详情抽屉：无顶部校验横幅 + 项目明细恒渲染（空态兜底）
//   4 双击胶囊改名：Esc 取消 / blur 提交 / 退出编辑态
//   5 删胶囊后强制重拉卡片（方块标签同步）
//   6 卡片删除气泡：三重防护（click.stop.prevent / mousedown.stop / 保护窗口）
//   7 Prompt：恢复内置默认 + 复制通用提示词模板
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const CONFIRM = read('../../components/business/CompactConfirm.vue')
const MGMT = read('./InvoiceManagement.vue')
const DRAWER = read('./InvoiceCardSettingsDrawer.vue')
const DETAIL = read('./BusinessSplitDetailDrawer.vue')
const CARDS = read('./invoiceCards.ts')

/** 去注释后的源码（否定断言必须用它：注释会解释被删掉的旧实现）。 */
const code = (src: string) => src
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

/** 按大括号配平截取函数体。 */
function fnBody(src: string, signature: string): string {
  const start = src.lastIndexOf(signature)
  assert.ok(start > 0, `必须能定位到 ${signature}`)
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

// ===========================================================================
// 一、任务 1：纯点击触发 + 两按钮
// ===========================================================================

test('R107-1 第 115.5 轮：双按钮气泡整体移除，不再需要 trigger 配置', () => {
  // 第 107 轮为修「hover 误弹」显式锁 trigger=click；第 115.5 轮弃用气泡后
  // t-popup 分支整体删除，该约束随之失效。这里改为反向锁定「已无 t-popup」。
  assert.ok(!/<t-popup/.test(code(CONFIRM)), 't-popup 双按钮分支应已移除')
  assert.match(code(CONFIRM), /<t-popconfirm/, '主路径必须仍是 t-popconfirm')
})

test('R107-2 第 115.5 轮：气泡操作区（cc-extra-actions）已随分支删除', () => {
  assert.ok(!/cc-extra-actions/.test(code(CONFIRM)), '气泡操作区样式应已删除')
  assert.ok(!/extraBtn/.test(code(CONFIRM)), 'extraBtn prop 应已删除')
})

test('R107-3 第 115.5 轮：extractConfirmText 已删除（文案随气泡一并移除）', () => {
  assert.ok(!/const extractConfirmText/.test(MGMT), 'extractConfirmText 应已删除')
  // 两个动作改为按钮文案直出，语义在按钮上自解释
  assert.match(MGMT, /重新解析/, '「重新解析」按钮文案必须在')
  assert.match(MGMT, /重新提取/, '「重新提取」按钮文案必须在')
})


test('R107-10 卡片删除按钮必须三重防护', () => {
  const idx = MGMT.indexOf('data-card-delete')
  assert.ok(idx > 0, '必须有删除按钮')
  const btn = MGMT.slice(Math.max(0, idx - 500), idx + 300)
  assert.match(btn, /@click\.stop\.prevent/, '删除按钮必须 click.stop.prevent')
  assert.match(btn, /@mousedown\.stop/, '删除按钮必须 mousedown.stop')
})

test('R107-11 待确认态必须锁定操作组（不依赖下一帧 prop）', () => {
  const idx = MGMT.indexOf('card-hover-ops')
  const block = MGMT.slice(Math.max(0, idx - 600), idx + 200)
  assert.match(block, /deleteCardTarget\?\.key === card\.key/,
    '操作组锁定必须直接判 deleteCardTarget，不能只依赖 pinnedKey')
})

test('R107-12 CompactConfirm 必须有打开后保护窗口（guardMs）', () => {
  assert.match(code(CONFIRM), /guardMs/, '必须有 guardMs 保护窗口')
  // 默认 0：老用法零回归
  assert.match(code(CONFIRM), /guardMs:\s*0/, 'guardMs 默认必须为 0（老用法零回归）')
})

// ===========================================================================
// 七、任务 7：Prompt 模板拆分
// ===========================================================================

test('R107-13 高级模式必须有「复制通用提示词模板」与「恢复内置默认」', () => {
  assert.match(code(DRAWER), /data-ics-prompt-copy-generic|复制通用提示词模板/,
    '必须有复制通用提示词模板入口')
  assert.match(code(DRAWER), /恢复内置默认/, '文案必须改为「恢复内置默认」')
  // 通用模板必须含三要素
  assert.match(DRAWER, /GENERIC_PROMPT_TEMPLATE/, '必须有通用模板常量')
  const i = DRAWER.indexOf('GENERIC_PROMPT_TEMPLATE')
  const block = DRAWER.slice(i, i + 2500)
  assert.match(block, /\{\{fields_schema\}\}/, '通用模板必须含 {{fields_schema}}')
  assert.match(block, /\{\{document_text\}\}/, '通用模板必须含 {{document_text}}')
  assert.match(block, /JSON/i, '通用模板必须说明 JSON 输出规范')
})

test('R107-14 恢复内置默认必须优先用后端内置业务 Prompt', () => {
  const fn = fnBody(DRAWER, 'function resetPrompt')
  assert.match(fn, /builtinPrompt|builtin_prompt/, '必须优先使用后端内置业务 Prompt')
  // 兜底仍可回落本地生成
  assert.match(fn, /buildExtractPrompt/, '无内置 Prompt 时必须回落本地生成')
})
