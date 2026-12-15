/**
 * 第 66 轮：把 TDesign 的 `tfoot`（合计行）搬出纵向滚动容器。
 *
 * 问题：`.t-table__content` 是 `overflow-y: auto` 的滚动容器，而 thead / tbody /
 * tfoot 全在它内部 —— 垂直滚动条从左到右贯穿整块内容，视觉上直接压在
 * 「合计（共 N 条）」那一行右侧，真机上像一条把合计行切开的黑线。
 *
 * 为什么不能只用 CSS：滚动条画在滚动容器的 padding box 右缘，只要 tfoot 还在
 * 容器内，它就一定处在滚动条的覆盖范围内。唯一解法是把 tfoot 移到容器外。
 *
 * 做法：
 *   1. 在 `.doc-list-view`（position: relative）末尾建一个 `.biz-foot-host`；
 *   2. 把 `tfoot` 按内容签名**克隆**进 host（原件留在表格里被 Vue patch，
 *      但用 CSS + 内联样式双重隐藏）；
 *   3. 给 `.t-table__content` 加 `margin-bottom = 合计行高度`，让纵向滚动条
 *      止于合计行上沿；
 *   4. 横向滚动时同步 `scrollLeft`（表头/数据体/合计行一起平移）。
 *
 * ============================ 第 117-B8 轮 P0 回归修复 ============================
 *
 * 真机现象：切到「水费发票」后底部出现两条合计栏 —— 第一条数值正确，
 * 第二条仍残留「电费发票」的 361,125.67 / 43,385.61 / 404,511.28。
 *
 * 根因（真机 DOM 取证）：
 *   · 旧观察器只监听 `childList | subtree`，**没有监听 attributes / characterData**；
 *   · 切换分类时 Vue 重写 tfoot 的 class 与 style（把 `biz-foot-hidden` 和
 *     `display:none` 一起覆盖掉），旧 tfoot 重新显示 → 与 host 克隆体并存；
 *   · 同时合计文本是文本节点更新（characterData），观察器同样收不到 →
 *     host 克隆体永远停在上一分类的数字。
 *
 * 修复：
 *   1. CSS 直接无条件隐藏 `.doc-list-view .t-table__content tfoot`
 *      （不依赖任何会被 Vue 覆盖的 class/style）；
 *   2. MutationObserver 改监听 view 整棵子树，包含 attributes / characterData，
 *      并忽略 host 自身引起的变更；用 rAF 合并高频变更；
 *   3. scroll 监听改为捕获阶段挂在 view 上，表格重建（tableRenderKey）后
 *      无需重新绑定；每次 hoistOnce 都重新查询当前 `.t-table__content`。
 */

const HOST_CLS = 'biz-foot-host'
/** 原件隐藏标记（兜底：真正隐藏由注入的 CSS + 内联 !important 共同完成） */
const HIDDEN_CLS = 'biz-foot-hidden'
const TABLE_CLS = 'biz-foot-table'

interface HoistState {
  view: HTMLElement
  host: HTMLElement
  hostTable: HTMLTableElement
  /** 最近一次同步的 scrollLeft，避免无意义写入 */
  lastLeft: number
  /** 最近一次克隆的内容签名（tfoot innerHTML + colgroup） */
  lastSig: string
  ro: ResizeObserver | null
  mo: MutationObserver | null
  onScroll: () => void
  rafId: number
  disposed: boolean
}

const states = new WeakMap<HTMLElement, HoistState>()

function ensureHost(view: HTMLElement): { host: HTMLElement; hostTable: HTMLTableElement } {
  let host = view.querySelector<HTMLElement>(`:scope > .${HOST_CLS}`)
  if (!host) {
    host = document.createElement('div')
    host.className = HOST_CLS
    view.appendChild(host)
  }
  let hostTable = host.querySelector<HTMLTableElement>(`:scope > table.${TABLE_CLS}`)
  if (!hostTable) {
    hostTable = document.createElement('table')
    hostTable.className = TABLE_CLS
    host.appendChild(hostTable)
  }
  return { host, hostTable }
}

/** 无合计行（加载中 / 空表 / 该页无汇总）：清掉高度补偿与克隆体，让表格吃满。 */
function resetHost(state: HoistState): void {
  state.view.style.setProperty('--biz-foot-h', '0px')
  if (state.hostTable.childElementCount) state.hostTable.replaceChildren()
  state.lastSig = ''
}

/** 找到当前 DOM 里的主表 / tfoot / colgroup（表格可能被 Vue 整体重建）。 */
function currentTableParts(view: HTMLElement): {
  content: HTMLElement | null
  table: HTMLTableElement | null
  tfoot: HTMLTableElement | null
  colgroup: HTMLTableElement | null
} {
  const content = view.querySelector<HTMLElement>('.t-table__content')
  if (!content) return { content: null, table: null, tfoot: null, colgroup: null }
  const table = content.querySelector<HTMLTableElement>('table')
  if (!table) return { content, table: null, tfoot: null, colgroup: null }
  return {
    content,
    table,
    tfoot: table.querySelector<HTMLTableElement>('tfoot'),
    colgroup: table.querySelector<HTMLTableElement>('colgroup'),
  }
}

/**
 * 单次同步：把 `content` 里的 tfoot **克隆**进 host，并把原件隐藏。
 *
 * 为什么克隆而不是移动真节点：移动后 Vue 的 diff 会认为该节点已不在原位，
 * 下一次数据刷新直接把它移除 —— 真机上表现为「合计行整体消失」。
 * 原件留在表格里继续被 Vue patch（只用于提供最新内容），克隆体每次按内容
 * 签名增量刷新。
 */
function hoistOnce(state: HoistState): void {
  if (state.disposed) return
  const { view, hostTable } = state
  const { content, table, tfoot, colgroup } = currentTableParts(view)
  if (!content || !table) {
    resetHost(state)
    return
  }

  // 没有合计行（加载中 / 空表 / 该页无汇总）：清掉高度补偿
  if (!tfoot) {
    resetHost(state)
    return
  }

  // 双重隐藏原件：CSS 规则无条件隐藏；内联 !important 再兜一层
  // （Vue 会重写 class/style，属性变化会被下方的 attributes 监听取到并重跑本函数）。
  if (!tfoot.classList.contains(HIDDEN_CLS)) tfoot.classList.add(HIDDEN_CLS)
  if (tfoot.style.getPropertyValue('display') !== 'none' || tfoot.style.getPropertyPriority('display') !== 'important') {
    tfoot.style.setProperty('display', 'none', 'important')
  }

  // 内容签名：只有合计行真的变了才重建克隆（避免自触发死循环）
  const sig = `${tfoot.innerHTML}|${colgroup?.innerHTML || ''}|${tfoot.childElementCount}`
  if (sig !== state.lastSig) {
    state.lastSig = sig
    const frag = document.createDocumentFragment()
    if (colgroup) frag.appendChild(colgroup.cloneNode(true))
    const clone = tfoot.cloneNode(true) as HTMLTableElement
    clone.classList.remove(HIDDEN_CLS)
    clone.removeAttribute('style')
    frag.appendChild(clone)
    hostTable.replaceChildren(frag)
  }

  // 高度补偿：滚动条止于合计行上沿。
  // 注意**必须量克隆体**：原件已被 display:none，量它恒为 0（footer 会消失）。
  const cloneFoot = hostTable.querySelector('tfoot')
  const h = Math.max(0, Math.round(cloneFoot?.getBoundingClientRect().height || 0))
  if (view.style.getPropertyValue('--biz-foot-h') !== `${h}px`) {
    view.style.setProperty('--biz-foot-h', `${h}px`)
  }
  // 与主表同宽（百分比列宽需要同一分母）
  const w = Math.round(table.getBoundingClientRect().width)
  if (w > 0 && hostTable.style.width !== `${w}px`) hostTable.style.width = `${w}px`
  syncLeft(state, content)
}

/** 横向滚动同步：数据体横向滚动时，合计行跟着平移。 */
function syncLeft(state: HoistState, knownContent?: HTMLElement | null): void {
  const content = knownContent || state.view.querySelector<HTMLElement>('.t-table__content')
  if (!content) return
  const left = content.scrollLeft
  if (left === state.lastLeft) return
  state.lastLeft = left
  const next = left ? `translateX(${-left}px)` : ''
  if (state.hostTable.style.transform !== next) state.hostTable.style.transform = next
}

/**
 * 安装监听：页面挂载后调用一次（幂等）。
 *
 * `viewRef` 指向 `.doc-list-view`（注意：不是 `.doc-list-scroll`，后者是外框）。
 */
export function installListFootHoist(view: HTMLElement | null | undefined): void {
  if (!view || states.has(view)) return
  const { host, hostTable } = ensureHost(view)

  const state: HoistState = {
    view, host, hostTable, lastLeft: -1, lastSig: '',
    ro: null, mo: null, onScroll: () => {}, rafId: 0, disposed: false,
  }
  states.set(view, state)

  const schedule = () => {
    if (state.disposed || state.rafId) return
    state.rafId = requestAnimationFrame(() => {
      state.rafId = 0
      hoistOnce(state)
    })
  }
  state.onScroll = () => {
    if (!state.disposed) syncLeft(state)
  }

  // 捕获阶段监听：scroll 不冒泡，但捕获阶段可以在父节点收到子滚动容器的 scroll；
  // 表格被整体重建后也无需重新绑定。
  view.addEventListener('scroll', state.onScroll, true)

  if (typeof ResizeObserver !== 'undefined') {
    state.ro = new ResizeObserver(() => hoistOnce(state))
    state.ro.observe(view)
  }
  if (typeof MutationObserver !== 'undefined') {
    state.mo = new MutationObserver((mutations) => {
      // 忽略 host 自身（克隆/宽度/位移）引起的变更，避免自触发循环
      const external = mutations.some((m) => !state.host.contains(m.target))
      if (external) schedule()
    })
    state.mo.observe(view, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden'],
    })
  }

  hoistOnce(state)
  // 首次布局尚未稳定（字体/列宽异步计算），下一帧再校一次
  requestAnimationFrame(() => { if (!state.disposed) hoistOnce(state) })
}

/** 卸载监听（页面卸载时调用）。 */
export function disposeListFootHoist(view: HTMLElement | null | undefined): void {
  if (!view) return
  const state = states.get(view)
  if (!state) return
  state.disposed = true
  if (state.rafId) cancelAnimationFrame(state.rafId)
  view.removeEventListener('scroll', state.onScroll, true)
  state.ro?.disconnect()
  state.mo?.disconnect()
  state.hostTable.replaceChildren()
  state.view.style.setProperty('--biz-foot-h', '0px')
  states.delete(view)
}

/**
 * 注入结构样式（幂等）。
 *
 * 为什么不写进 `business-list-shared.css`：该文件由各页在 `<style>` 块里
 * `@import`，而 Vite 开发态对 SFC 内的 CSS `@import` 不会内联 —— 开发环境
 * 里那一整套 `.biz-page .doc-list-scroll` 规则**根本没有生效**（实测
 * computedStyle 显示 `flex: 0 1 auto / overflow: visible`），列表因此被
 * 外层 `overflow: hidden` 裁掉且无法滚动。这里用一次 style 注入保证
 * 开发 / 生产两种构建下结构一致，且不与既有规则冲突（数值同源）。
 */
const STYLE_ID = 'biz-list-foot-hoist-style'
const STRUCT_CSS = `
.biz-page .doc-list-scroll {
  flex: 1 1 auto; min-height: 0; min-width: 0;
  overflow: hidden; display: flex; flex-direction: column;
}
.biz-page .doc-list-view {
  position: relative; flex: 1; min-height: 0;
  display: flex; flex-direction: column;
  --biz-foot-h: 0px;
}
.biz-page .doc-list-view .t-table {
  flex: 1 1 auto; min-height: 0; height: 100%; max-height: 100%;
  display: flex; flex-direction: column;
}
.biz-page .doc-list-view .t-table__content {
  flex: 1 1 auto; min-height: 0; overflow-y: auto;
  margin-bottom: var(--biz-foot-h);
}
.biz-page .doc-list-view .t-table__content > table { flex: 1 1 auto; }
/* 第 117-B8 轮：无条件隐藏滚动容器内的原始 tfoot（不依赖会被 Vue 覆盖的 class） */
.biz-page .doc-list-view .t-table__content tfoot,
.biz-page .doc-list-view .t-table__content tfoot.biz-foot-hidden { display: none !important; }
.biz-page .doc-list-view .biz-foot-host {
  position: absolute; left: 0; right: 0; bottom: 0;
  height: var(--biz-foot-h); overflow: hidden; z-index: 2;
  background: var(--td-bg-color-container);
}
.biz-page .doc-list-view .biz-foot-host > table.biz-foot-table {
  border-collapse: collapse; table-layout: fixed; min-width: 100%;
  font-size: var(--td-font-size-body-small); will-change: transform;
}
.biz-page .doc-list-view .biz-foot-host > table.biz-foot-table td {
  box-sizing: border-box; padding: 0 8px; height: 40px;
  border-top: 1px solid var(--td-component-stroke);
  background: var(--td-bg-color-secondarycontainer);
  color: var(--td-text-color-primary); font-weight: 600;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
`

function injectStyle(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return
  const el = document.createElement('style')
  el.id = STYLE_ID
  el.textContent = STRUCT_CSS
  document.head.appendChild(el)
}

let globalObserver: MutationObserver | null = null
const watched = new WeakSet<HTMLElement>()

function sweep(): void {
  if (typeof document === 'undefined') return
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('.doc-list-view'))) {
    if (watched.has(el)) continue
    // 只接管带 t-table 的中台列表（弹窗里的三段表不在此列）
    if (!el.querySelector('.t-table__content')) continue
    watched.add(el)
    installListFootHoist(el)
  }
}

export function installListFootHoistAll(): void {
  if (typeof document === 'undefined') return
  injectStyle()
  sweep()
  if (globalObserver || typeof MutationObserver === 'undefined') return
  globalObserver = new MutationObserver(() => sweep())
  globalObserver.observe(document.body, { childList: true, subtree: true })
  // 字体/列宽异步就绪后补一次
  requestAnimationFrame(() => sweep())
  setTimeout(() => sweep(), 600)
}
