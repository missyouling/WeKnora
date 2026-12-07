/**
 * 第 92 轮单测：全局气泡收口 / 禁用灰 / 方块标签绿底 / Demo 高级模板 / 必填星号 /
 * 附件等宽对齐与滚动 / 真实 PDF 预览。
 *
 * 其中「附件与输入框等宽对齐」是本轮最容易写错的一条：
 * 表单每列是 `[Label L][gap g][控件]`，列间距 G；附件区整体跨列，
 * 若只做 `repeat(C, 1fr)` 就会比输入框宽出 L+g。正确做法是
 * `column-gap = G + L + g`（2 列 112 / 3 列 108）——这里把这条算术锁死。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync, readdirSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const DEMO = read('./StandardMidplatformDemo.vue')
const SFCL = read('../../components/business/StandardFieldConfigList.vue')
const PANEL = read('./FleetCertPanel.vue')
const CONFIRM = read('../../components/business/CompactConfirm.vue')
const THEME = read('../../assets/theme/theme.css')

/** dailyAffairs 目录下的全部 .vue（含子目录）源码。 */
const DA_DIR = new URL('.', import.meta.url)
function dailyAffairsVue(): Array<{ file: string; src: string }> {
  const out: Array<{ file: string; src: string }> = []
  const walk = (dir: URL) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const child = new URL(ent.name, dir)
      if (ent.isDirectory()) walk(new URL(`${ent.name}/`, dir))
      else if (ent.name.endsWith('.vue')) out.push({ file: ent.name, src: readFileSync(child, 'utf8') })
    }
  }
  walk(DA_DIR)
  return out
}

// ---------------------------------------------------------------------------
// ① 全局气泡收口到 CompactConfirm
// ---------------------------------------------------------------------------
test('CompactConfirm：只做 TDesign 原生 Popconfirm 的薄封装（第 93 轮改版）', () => {
  // 第 93 轮撤回自绘气泡：颜色/图标/按钮顺序/间距全部来自组件库，天然与原项目同值
  assert.doesNotMatch(CONFIRM, /overlayClassName: 'da-confirm'/, '不再挂自造类名与自造样式')
  assert.doesNotMatch(CONFIRM, /data-da-confirm-ok|data-da-confirm-cancel/, '不再自绘按钮行')
  assert.match(CONFIRM, /:confirm-btn="\{ content: confirmText, theme: confirmTheme \}"/, '删除按钮走原生 confirm-btn')
  assert.match(CONFIRM, /:cancel-btn="\{ content: cancelText \}"/, '取消按钮走原生 cancel-btn（点击即可关闭）')
  assert.match(CONFIRM, /theme: 'warning'/, '默认 warning 主题 → 橙色 ! 图标')
  assert.match(CONFIRM, /confirmTheme: 'danger'/, '确认按钮实心红')
})

test('全站删除类气泡已迁移：dailyAffairs 内不再有「删除」主题的 t-popconfirm', () => {
  const offenders: string[] = []
  let confirmUsages = 0
  for (const { file: f, src: s } of dailyAffairsVue()) {
    confirmUsages += (s.match(/<CompactConfirm/g) || []).length
    // 仍用 t-popconfirm 且带删除确认按钮的，视为未迁移
    const blocks = s.match(/<t-popconfirm[\s\S]{0,600}?>/g) || []
    for (const b of blocks) {
      if (/"delete"|删除/.test(b) && /confirm-btn/.test(b)) offenders.push(f)
    }
  }
  assert.deepEqual(offenders, [], `仍有未迁移的删除气泡：${offenders.join(', ')}`)
  assert.ok(confirmUsages >= 20, `删除气泡覆盖率不足（${confirmUsages} 处）`)
})

test('气泡文案：单行、去掉「删除后不可恢复」之类的两行废话', () => {
  const bad: string[] = []
  for (const { file: f, src: s } of dailyAffairsVue()) {
    for (const m of s.matchAll(/<CompactConfirm[\s\S]{0,400}?>/g)) {
      const tag = m[0]
      if (/删除后不可恢复|该操作不可恢复|删除后不可恢复。/.test(tag)) bad.push(f)
    }
  }
  assert.deepEqual(bad, [], `仍有冗长文案：${bad.join(', ')}`)
})

// ---------------------------------------------------------------------------
// ② 禁用菜单项：标准灰，不再淡红
// ---------------------------------------------------------------------------
test('菜单禁用项：不给 error 主题，全局把 hover/focus/active 一起锁成禁用灰', () => {
  assert.match(SFCL, /\.\.\.\(deletable \? \{ theme: 'error' \} : \{\}\)/, '禁用时不得挂 error 主题')
  // 第 93 轮：规则上移到全局 dropdown-menu.less，且必须覆盖三种交互态
  const MENU = read('../../assets/dropdown-menu.less')
  assert.match(MENU, /&\.t-dropdown__item--disabled,\s*\r?\n\s*&\.t-dropdown__item--disabled:hover,/)
  assert.match(MENU, /&\.t-dropdown__item--disabled:focus,/)
  assert.match(MENU, /&\.t-dropdown__item--disabled:active \{/)
  assert.match(MENU, /color: var\(--td-text-color-disabled\) !important;/)
  assert.match(MENU, /background: transparent !important;/)
  assert.match(MENU, /cursor: not-allowed !important;/)
  // 图标与文字一起锁灰，避免 hover 时继承主色变黑
  assert.match(MENU, /\.t-dropdown__item-icon,\s*\r?\n\s*\.t-dropdown__item-text \{/)
  // FleetCertPanel 同一口径
  assert.match(PANEL, /\.\.\.\(deletable \? \{ theme: 'error' \} : \{\}\)/)
})

// ---------------------------------------------------------------------------
// ③ 方块切换标签：绿底 100% 铺满
// ---------------------------------------------------------------------------
test('方块标签：全站回退 outline 变体，与人事花名册 1:1（第 93 轮）', () => {
  // 灰底容器 + 白色滑块来自 default-filled 变体；能耗等处一律不再使用它
  assert.doesNotMatch(THEME, /t-radio-group__bg-block/, '第 92 轮的滑块 hack 必须撤回')
  const ENERGY = read('./EnergySettingDrawer.vue')
  const RULE = read('./ExtractRulePanel.vue')
  const METER = read('./MeterSettingsPanel.vue')
  for (const [name, src] of [['EnergySettingDrawer', ENERGY], ['ExtractRulePanel', RULE], ['MeterSettingsPanel', METER], ['FleetCertPanel', PANEL]] as const) {
    assert.doesNotMatch(src, /variant="default-filled"/, `${name} 不得再用灰底 filled 变体`)
  }
  // 选中态由全局 outline 规则给品牌绿
  assert.match(THEME, /\.t-radio-group \.t-radio-button\.t-is-checked,[\s\S]{0,200}background: var\(--td-brand-color\);/, '选中按钮自身填品牌色')
  // 能耗标签容器不再做内距/高度补偿
  assert.doesNotMatch(ENERGY, /energy-bill-switch :deep\(\.t-radio-group--filled\)/)
})

// ---------------------------------------------------------------------------
// ④ Demo 高级 Prompt 模板（1:1 对齐能耗）
// ---------------------------------------------------------------------------
test('高级 Prompt 模板：标题 + 变量胶囊 + 示例模板 + 恢复默认模板', () => {
  assert.match(DEMO, />\s*高级 Prompt 模板/, '标题必须为「高级 Prompt 模板」')
  // 第 93 轮：插槽常量上移到 demoSettings（与后端替换契约同源），Demo 只负责渲染
  assert.match(DEMO, /PROMPT_SLOTS,?\s*\r?\n?\} from '\.\/demo\/demoSettings'|PROMPT_SLOTS \} from '\.\/demo\/demoSettings'/)
  assert.match(DEMO, /v-for="item in PROMPT_SLOTS"/)
  assert.match(DEMO, /点击插入变量/)
  assert.match(DEMO, /data-demo-prompt-example @click="applyPromptExample">示例模板/)
  assert.match(DEMO, /data-demo-prompt-reset @click="resetPromptTemplate"/, '恢复默认模板按钮')
  assert.match(DEMO, /\n\s*恢复默认模板\r?\n/, '按钮文案必须是「恢复默认模板」')
  // 恢复默认 = 按当前字段重新生成（与打开高级模式同一实现）
  assert.match(DEMO, /function resetPromptTemplate\(\) \{\s*\r?\n\s*const tpl = buildPromptFor\(advancedSub\.value\)/)
})

test('高级 Prompt：点击变量插入到光标处，而不是无脑追加到末尾', () => {
  assert.match(DEMO, /function insertPromptSlot\(slot: string\)/)
  assert.match(DEMO, /const start = ta\.selectionStart \?\? cur\.length/)
  assert.match(DEMO, /promptModel\.value = cur\.slice\(0, start\) \+ slot \+ cur\.slice\(end\)/)
  assert.match(DEMO, /ta\.setSelectionRange\(pos, pos\)/, '插入后光标落在变量之后')
  // 高级分组下仍隐藏引用搜索
  assert.match(DEMO, /v-if="settingsGroup !== 'advanced'" class="demo-ref-search"/)
})

// ---------------------------------------------------------------------------
// ⑤ 必填红 * 与附件等宽对齐 / 内部滚动
// ---------------------------------------------------------------------------
test('必填星号：按当前配置生成样式表，命中 data-sdf-field 的 label', () => {
  assert.match(DEMO, /const requiredCss = computed\(\(\) => \{/)
  assert.match(DEMO, /drawerFormFields\.value\.filter\(\(f\) => f\.required\)/)
  assert.match(DEMO, /\[data-sdf-field="\$\{n\}"\] \.t-form__label::before\{content:'\*';color:var\(--td-error-color\)/)
  assert.match(DEMO, /watch\(requiredCss, applyRequiredCss, \{ immediate: true \}\)/, '配置变化即时同步')
  assert.match(DEMO, /onBeforeUnmount\(\(\) => \{\s*\r?\n\s*document\.getElementById\(REQUIRED_STYLE_ID\)\?\.remove\(\)/)
})

test('附件网格：column-gap = G + L + g（2 列 112 / 3 列 108），与输入框逐像素对齐', () => {
  // 2 列：表单列间距 20 + Label 84 + gap 8 = 112
  assert.match(DEMO, /\.demo-attach\.is-cols-2 \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); column-gap: 112px; \}/)
  // 3 列：Demo 作用域把表单列间距改为 16 → 16 + 84 + 8 = 108
  assert.match(DEMO, /\.demo-attach\.is-cols-3 \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); column-gap: 108px; \}/)
  assert.match(DEMO, /\.demo-form-wrap\[data-cols='3'\] :deep\(\.sdf-grid\) \{[\s\S]{0,120}column-gap: 16px;/)
  assert.match(DEMO, /\.demo-attach\.is-cols-1 \{ grid-template-columns: minmax\(0, 1fr\); column-gap: 0; \}/)
})

test('附件区：限高 164px 内部滚动，15 个附件的演示记录', () => {
  assert.match(DEMO, /max-height: 164px;/)
  assert.match(DEMO, /overflow-y: auto;/)
  assert.match(DEMO, /scrollbar-width: thin;/)
  // 15 个附件的记录存在
  const block = DEMO.slice(DEMO.indexOf("id: 'd9'"), DEMO.indexOf("备注: '15 个附件，用于验证内部滚动'"))
  assert.ok(block.length > 100, 'd9 必须存在')
  assert.equal((block.match(/\.pdf'|\.jpg'/g) || []).length, 15, `附件应为 15 个（实际 ${(block.match(/\.pdf'|\.jpg'/g) || []).length}）`)
})

// ---------------------------------------------------------------------------
// ⑥ 真实 PDF 预览
// ---------------------------------------------------------------------------
test('真实 PDF：public 下存在合法的 2 页 PDF，iframe 直接加载它', () => {
  const pdfPath = new URL('../../../public/demo-sample.pdf', import.meta.url)
  assert.ok(existsSync(pdfPath), 'frontend/public/demo-sample.pdf 必须存在')
  const buf = readFileSync(pdfPath)
  assert.ok(buf.length > 500, 'PDF 不应是空壳')
  const head = buf.subarray(0, 5).toString('latin1')
  assert.equal(head, '%PDF-', '必须是合法 PDF 头')
  const text = buf.toString('latin1')
  assert.equal((text.match(/\/Type\s*\/Page\b/g) || []).length, 2, '必须是 2 页')
  assert.match(text, /\/Count 2/, '页树 Count 必须为 2')
  assert.match(text, /startxref\s+\d+/, '必须有 xref')
  assert.ok(text.trimEnd().endsWith('%%EOF'), '必须以 %%EOF 结束')

  // Demo 侧：iframe 用 src 加载真实 PDF（不再 srcdoc 拼 HTML）
  assert.match(DEMO, /<iframe :key="sourceFileSrc" class="demo-src-iframe" :src="sourceFileSrc"/)
  assert.match(DEMO, /const samplePdfUrl = `\$\{import\.meta\.env\.BASE_URL\}demo-sample\.pdf`/)
  assert.match(DEMO, /const samplePdfSrc = pdfSrcOf\(samplePdfUrl\)/)
  assert.doesNotMatch(DEMO, /srcdoc/, '不得再走 srcdoc')
})
