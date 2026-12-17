// 第 117-B8 轮前端契约单测：列表重复合计栏回归 + 3 项 UI 细节精修。
//
// 覆盖：
//   ① 业务列表合计栏：观察器必须监听 attributes / characterData，
//      CSS 无条件隐藏滚动容器内原始 tfoot（杜绝双合计栏 + 旧数字残留）；
//   ② 工具栏删除「价税合计 / 不含税」切换，口径固定 total；
//   ③ 外层灰底容器折叠态顶部保留 12px 缓冲（圆角不被滚动条顶破）；
//   ④ 单分类电费视角不显示「不含电费」开关；
//   ⑤ 水电气费主图副注含归属月口径提示。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(path.join(HERE, rel), 'utf8')

const SHELL = read('../../components/business/analytics/StandardSmartAnalytics.vue')
const FILTER = read('../../components/business/analytics/AnalyticsFilterBar.vue')
const RENDERER = read('../../components/business/analytics/BlueprintRenderer.vue')
const WORKSPACE = read('../../components/business/analytics/useAnalyticsWorkspace.ts')
const HOIST = read('./listFootHoist.ts')

function stripComments(src: string): string {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')
}

// ---------------------------------------------------------------------------
// ① 列表重复合计栏回归
// ---------------------------------------------------------------------------

test('R117B8-1 合计栏提升观察器监听属性与文本变化（修旧克隆体残留 + 双合计栏）', () => {
  const code = stripComments(HOIST)
  // Vue 会重写 tfoot 的 class/style，且合计数字是文本节点更新 —— 两类变更都要能收到。
  assert.match(code, /attributes:\s*true/, '必须监听属性变化（Vue 会覆盖 tfoot 的 class/style）')
  assert.match(code, /characterData:\s*true/, '必须监听文本变化（合计数字更新）')
  assert.match(code, /attributeFilter:\s*\[[^\]]*class[^\]]*style/, '属性过滤必须覆盖 class / style')
  // 无条件隐藏滚动容器内原始 tfoot（不依赖会被 Vue 覆盖的 class）。
  assert.match(HOIST, /\.t-table__content tfoot[\s\S]{0,160}display:\s*none\s*!important/, '注入 CSS 必须无条件隐藏原始 tfoot')
  // 内联隐藏必须是 !important，防止 TDesign 的 sticky footer 规则盖回来。
  assert.match(code, /setProperty\('display',\s*'none',\s*'important'\)/, '原件必须内联 display:none !important')
  // 克隆体只能有一份（replaceChildren 整体替换，不 append 叠加）。
  assert.match(code, /hostTable\.replaceChildren\(frag\)/, 'host 表必须整体替换克隆体（单份）')
  assert.doesNotMatch(code, /hostTable\.appendChild\(/, '不得向 host 表追加多份合计行')
  // 表格被整体重建后仍能重新定位当前 content/table。
  assert.match(code, /view\.querySelector<HTMLElement>\('\.t-table__content'\)/, '每次同步都必须重新查当前 content')
  assert.match(code, /addEventListener\('scroll',\s*state\.onScroll,\s*true\)/, 'scroll 监听必须在捕获阶段挂 view（表格重建后无需重绑）')
})

// ---------------------------------------------------------------------------
// ② 删除价税合计 / 不含税切换
// ---------------------------------------------------------------------------

test('R117B8-2 工具栏不得再有「价税合计 / 不含税」切换控件', () => {
  const code = stripComments(FILTER)
  assert.ok(!/价税合计/.test(code), '工具栏代码不得再出现「价税合计」切换')
  assert.ok(!/不含税/.test(code), '工具栏代码不得再出现「不含税」切换')
  assert.ok(!/data-analytics-basis/.test(code), '口径切换锚点必须删除')
  assert.ok(!/change-basis/.test(code), '不得再声明 change-basis 事件')
  assert.ok(!/onBasis/.test(code), '不得残留 onBasis 回调')
  // 工作台也不再暴露 setBasis，口径固定 total。
  assert.ok(!/setBasis/.test(stripComments(WORKSPACE)), '工作台不得再暴露 setBasis')
  assert.match(WORKSPACE, /const basis = ref<AnalyticsBasis>\('total'\)/, '口径必须固定价税合计（total）')
  // 工作台不再向工具栏传 basis / 监听 change-basis。
  const shellCode = stripComments(SHELL)
  assert.ok(!/:basis="ws\.basis\.value"/.test(shellCode), '工具栏不得再接收 basis prop')
  assert.ok(!/@change-basis=/.test(shellCode), '工具栏不得再监听 change-basis')
})

// ---------------------------------------------------------------------------
// ③ 折叠态圆角保护
// ---------------------------------------------------------------------------

test('R117B8-3 外层灰底容器折叠态保留 12px 顶部缓冲（圆角不被滚动条顶破）', () => {
  assert.match(SHELL, /\.ssa\s*\{[\s\S]{0,900}border-radius:\s*var\(--app-radius-xl\)/, '外层容器必须 12px 圆角')
  assert.match(SHELL, /\.ssa\s*\{[\s\S]{0,900}overflow:\s*hidden/, '外层容器必须 overflow:hidden')
  assert.match(SHELL, /\.ssa\s*\{[\s\S]{0,1200}padding-top:\s*12px/, '外层容器必须常驻 12px 顶部缓冲')
  // 头部上边距已上移，不再把 12px 写在 .ssa__head（否则折叠态缓冲会跟着归零）。
  assert.match(SHELL, /padding:\s*0 calc\(16px \+ var\(--ssa-gutter, 0px\)\) 10px 16px/, '头部只保留左右+底部内边距')
  assert.match(SHELL, /\.ssa__head\.is-tucked\s*\{[\s\S]{0,220}max-height:\s*0/, '折叠态头部仍须归零')
  // 画布自身圆角 + 左右底 16px 间距，滚动条不顶到外容器圆角。
  assert.match(SHELL, /\.ssa__scroll\s*\{[\s\S]{0,800}border-radius:\s*var\(--app-radius-xl\)/, '画布必须保留圆角')
  assert.match(SHELL, /\.ssa__scroll\s*\{[\s\S]{0,800}margin:\s*0 16px 16px/, '画布必须留出左右底安全间距')
})

// ---------------------------------------------------------------------------
// ④ 单分类电费隐藏「不含电费」
// ---------------------------------------------------------------------------

test('R117B8-4 单分类电费视角不显示「不含电费」开关', () => {
  const code = stripComments(RENDERER)
  assert.match(code, /const excludeVisible = computed\(\(\) => !!props\.excludeOption && !scopeCategory\.value\)/,
    '剔除开关必须排除单分类视角（scopeCategory 非空）')
  assert.ok(!/v-if="card\.view === primary && excludeOption"/.test(code),
    '不得再用旧的仅判断 excludeOption 的显示条件')
  assert.match(code, /v-if="card\.view === primary && excludeVisible"/, '模板必须使用收紧后的 excludeVisible')
})

// ---------------------------------------------------------------------------
// ⑤ 水电气费主图副注口径提示
// ---------------------------------------------------------------------------

test('R117B8-5 水电气费单分类主图副注含归属月提示', () => {
  const code = stripComments(RENDERER)
  // 第 117-B12 轮：归属月口径统一为「所属期」措辞（水电气默认取开票前一月）
  assert.match(code, /按所属期（水电气默认取开票前一月）/, '主图副注必须有归属月口径提示')
  assert.match(code, /电费发票\|水费发票\|气费发票/, '提示必须仅限水电气费三个分类')
  // 提示必须进 primaryMeta（主图顶栏副注），不能另起一行占位。
  const metaStart = code.indexOf('const primaryMeta = computed(')
  const metaEnd = code.indexOf('const tableTitle = computed(')
  assert.ok(metaStart > 0 && metaEnd > metaStart, '找不到 primaryMeta')
  assert.match(code.slice(metaStart, metaEnd), /utilityAccrualHint/, '归属月提示必须接在主图副注')
})
