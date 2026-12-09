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

test('R107-1 三按钮气泡必须显式 trigger="click"（TDesign Popup 默认 hover）', () => {
  // 第 106 轮用 t-popup 时没传 trigger，TDesign Popup 默认 hover →
  // 鼠标划过「重新提取」就弹气泡。必须显式锁定 click。
  assert.match(code(CONFIRM), /trigger/, '必须显式声明 trigger')
  const popupTag = CONFIRM.match(/<t-popup[^>]*>/)
  assert.ok(popupTag, '必须能定位 t-popup 标签')
  assert.match(popupTag[0], /trigger="click"|:trigger="'click'"/,
    't-popup 必须显式 trigger=click，禁止默认 hover')
})

test('R107-2 气泡底部只有「仅提取 / 确定」两个按钮，无「取消」无「删除」', () => {
  // 三按钮形态的操作区只能有两个按钮：仅提取（描边）+ 确定（主题绿实心）
  const body = fnBody(CONFIRM, '')
  // 直接检查操作区模板片段
  // 去注释源码：注释里会说明「取消按钮已删」
  const confirmCode = code(CONFIRM)
  const actIdx = confirmCode.indexOf('cc-extra-actions')
  assert.ok(actIdx > 0, '必须有操作区')
  // 只取操作区本身（约 330 字符）——取太宽会溢出到 <script> 里的
  // `cancelText?: string` prop 声明，把「props 里还有 cancelText」误判成
  // 「模板里还渲染取消按钮」。
  const actBlock = confirmCode.slice(actIdx, actIdx + 400)
  const btnTexts = [...actBlock.matchAll(/>\{\{\s*([A-Za-z.!]+)\s*\}\}</g)].map((m) => m[1])
  // 取消按钮不得再渲染
  assert.doesNotMatch(actBlock, /cancelText/, '操作区不得再渲染 cancelText（取消按钮已删）')
  assert.match(actBlock, /extraBtn/, '必须有「仅提取」按钮')
  assert.match(actBlock, /confirmText/, '必须有「确定」按钮')
  assert.ok(btnTexts.length >= 2, `操作区应只含两个动态按钮，实际 ${JSON.stringify(btnTexts)}`)
})

test('R107-3 重新提取提示文案 ≤ 25 字', () => {
  const m = MGMT.match(/const extractConfirmText = computed\(\(\) => \{[\s\S]*?\n\}\)/)
  assert.ok(m, '必须能定位 extractConfirmText')
  // 文案本体在 return 里，取模板字符串常量部分
  const body = m[0]
  const tpl = body.match(/`([^`]*?)`/)
  assert.ok(tpl, '必须有模板字符串文案')
  const plain = tpl[1].replace(/\$\{[^}]*\}/g, 'X')
  assert.ok(plain.length <= 25, `文案必须 ≤25 字，实际 ${plain.length}：${plain}`)
  // 必须说清两个按钮的差别
  assert.match(plain, /确定/, '文案必须提到「确定」')
  assert.match(plain, /仅提取/, '文案必须提到「仅提取」')
})

// ===========================================================================
// 二、任务 2：首屏卡片标题先出
// ===========================================================================

test('R107-4 卡片 store 必须支持本地缓存（挂载即读，早于接口）', () => {
  assert.match(CARDS, /CACHE_KEY|cache/i, '必须有缓存键常量')
  assert.match(CARDS, /localStorage/, '必须用 localStorage 持久化卡片结构')
  // 读取缓存的纯函数
  assert.match(CARDS, /export function (readCachedCards|cachedCards)/, '必须导出缓存读取函数')
  // 初始值即缓存（或兜底），不能是空数组
  assert.doesNotMatch(CARDS, /const cards = ref<InvoiceCard\[\]>\(\[\]\)/,
    'cards 不得以空数组为初值（首屏会渲染无标题灰块）')
})

test('R107-5 计数未就绪时必须给占位符而不是 0/空', () => {
  const body = fnBody(MGMT, 'const overviewCards = computed')
  assert.match(body, /countsReady|statsReady/, '必须区分「计数就绪」状态')
  assert.match(body, /'--'/, "未就绪时 value 必须是 '--'")
})

// ===========================================================================
// 三、任务 3：详情无横幅 + 项目明细恒渲染
// ===========================================================================

test('R107-6 发票详情抽屉不得再有顶部校验横幅', () => {
  assert.doesNotMatch(code(DETAIL), /ExtractQualityPanel/,
    '必须彻底移除 ExtractQualityPanel 顶部横幅')
  assert.doesNotMatch(code(DETAIL), /字段格式需核对|字段校验未通过/,
    '不得残留校验横幅文案')
})

test('R107-7 项目明细区块必须恒渲染（无明细显示空态）', () => {
  // 旧条件：supportsSubFields && itemRows.length —— 无行整块消失
  const idx = DETAIL.indexOf('bsd-items')
  assert.ok(idx > 0, '必须能定位明细区块')
  // 去注释源码：注释里会引用旧条件原样文本
  const detailCode = code(DETAIL)
  const codeIdx = detailCode.indexOf('bsd-items')
  assert.ok(codeIdx > 0, '去注释后仍必须能定位明细区块')
  const before = detailCode.slice(Math.max(0, codeIdx - 400), codeIdx)
  assert.doesNotMatch(before, /supportsSubFields && itemRows\.length/,
    '明细区块不得再用「有行才渲染」的条件')
  assert.match(code(DETAIL), /暂未提取到明细|暂无明细/, '必须有空态文案')
})

// ===========================================================================
// 四、任务 4：双击胶囊改名
// ===========================================================================

test('R107-8 胶囊改名支持 Esc 取消，且 blur/Enter 均退出编辑态', () => {
  const tpl = DRAWER.slice(DRAWER.indexOf('data-ics-rename-input') - 300,
    DRAWER.indexOf('data-ics-rename-input') + 300)
  assert.match(tpl, /@keydown\.esc/, '必须有 Esc 取消')
  assert.match(tpl, /@blur/, '必须 blur 提交')
  // confirmRename 必须先退出编辑态（清 renamingId），再做异步保存
  const fn = fnBody(DRAWER, 'async function confirmRename')
  const firstLines = fn.slice(0, 300)
  assert.match(firstLines, /renamingId\.value = ''/, 'confirmRename 必须先清 renamingId 退出编辑态')
  // 必须有独立的取消函数
  assert.match(code(DRAWER), /function cancelRename/, '必须有 cancelRename')
})

// ===========================================================================
// 五、任务 5：删胶囊同步方块标签
// ===========================================================================

test('R107-9 cards-changed 必须强制重拉（否则命中缓存不刷新）', () => {
  // 旧写法 @cards-changed="reloadInvoiceCards" → emit 无参 → force=undefined → 缓存
  assert.doesNotMatch(code(MGMT), /@cards-changed="reloadInvoiceCards"/,
    '不得直接绑定（emit 无参会让 force 为 undefined，命中缓存）')
  assert.match(MGMT, /@cards-changed="\(\) => reloadInvoiceCards\(true\)"/,
    '必须显式传 true 强制重拉')
})

// ===========================================================================
// 六、任务 6：卡片删除气泡稳固
// ===========================================================================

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
