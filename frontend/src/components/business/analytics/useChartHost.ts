/**
 * ECharts 宿主：图表实例的统一生命周期 + 快照登记（第 117-B 轮）。
 *
 * ============================ 解决什么 ============================
 *
 * 117-B 的单页工作台有 4~6 张图同时在场，切视角 / 切粒度 / 折叠左栏都会
 * 触发重绘。如果每个积木各写一份 `echarts.init` + `ResizeObserver`，
 * 就必然出现三类老问题（前几轮都踩过）：
 *
 *   ① `v-if` 卸载容器后实例与 DOM 脱钩 → 切回来永久白屏；
 *   ② 只监听 `window.resize` → 左栏折叠（容器变宽）不触发，图表定格旧宽度；
 *   ③ `init` 时容器宽高为 0 → 得到 0 尺寸死实例。
 *
 * 本文件把三者一次性封死：
 *   · `ensure()` 逐条判 `isDisposed / getDom() !== el / 尺寸 <= 0`；
 *   · `ResizeObserver` 观察容器自身（任何来源的尺寸变化都能接住）；
 *   · 尺寸为 0 时不建实例，用 rAF 重试，最多 20 帧。
 *
 * 另外提供**实例登记表**：导出 / 打印 / 图文报告需要把当前画布上的图
 * 一次性抓成 2x PNG 快照，没有登记表就只能靠 `document.querySelector`
 * 反查画布，既脆弱又拿不到实例配置。
 */
import * as echarts from 'echarts'
import { onBeforeUnmount, watch, type Ref } from 'vue'
import { chartPalette } from '@/views/dailyAffairs/chartTheme'

/** 全局实例登记表（key = 积木 id）。 */
const registry = new Map<string, echarts.ECharts>()

/** 一张图表快照。 */
export interface ChartSnapshot {
  id: string
  dataUrl: string
  width: number
  height: number
}

/**
 * 抓取当前所有已挂载图表的 PNG 快照。
 *
 * `pixelRatio` 默认 2（打印与报告都需要高清，1x 在 A4 上会发虚）。
 * 已 dispose 的实例与空图（无 option）直接跳过，避免把空白图塞进报告。
 */
export function collectChartSnapshots(pixelRatio = 2): ChartSnapshot[] {
  const out: ChartSnapshot[] = []
  for (const [id, inst] of registry) {
    if (!inst || inst.isDisposed()) continue
    const opt = inst.getOption()
    if (!opt || (Array.isArray(opt) && opt.length === 0)) continue
    try {
      const el = inst.getDom()
      const w = el?.clientWidth || 0
      const h = el?.clientHeight || 0
      if (w <= 0 || h <= 0) continue
      const dataUrl = inst.getDataURL({
        type: 'png',
        pixelRatio,
        // 画布底色取主题容器色：PNG 透明底在 A4 打印里会变成黑底/灰底。
        backgroundColor: chartPalette().canvas,
      })
      if (!dataUrl || dataUrl.length < 100) continue
      out.push({ id, dataUrl, width: w, height: h })
    } catch {
      // 单张图快照失败不能拖垮整个导出（例如某图刚被 dispose）。
    }
  }
  return out
}

/** 当前已登记的图表数量（供单测与调试）。 */
export function chartRegistrySize(): number {
  return registry.size
}

/**
 * 在组件内创建一个图表宿主。
 *
 * 用法：
 * ```ts
 * const el = ref<HTMLElement | null>(null)
 * const host = useChartHost('w_primary_period', el)
 * watch(data, () => host.render(buildOption(data.value)), { immediate: true })
 * ```
 */
export function useChartHost(id: string, el: Ref<HTMLElement | null>) {
  let inst: echarts.ECharts | null = null
  let ro: ResizeObserver | null = null
  let rafId = 0
  let retry = 0
  let disposed = false
  /** 最近一次 option：实例重建（容器换节点）后要能立刻重绘，不能等下次数据变化。 */
  let lastOption: echarts.EChartsCoreOption | null = null

  function drop() {
    if (inst && !inst.isDisposed()) {
      try {
        inst.dispose()
      } catch {
        // dispose 失败不影响后续重建。
      }
    }
    inst = null
    registry.delete(id)
  }

  /** 三条判据任一成立即销毁重建；尺寸为 0 时返回 null 并安排重试。 */
  function ensure(): echarts.ECharts | null {
    const node = el.value
    if (disposed) return null
    if (!node) {
      // 节点还没挂载：同样要安排重试，否则「数据先到、组件后挂」会永久空白。
      if (lastOption && retry < 20) {
        retry += 1
        rafId = requestAnimationFrame(() => {
          rafId = 0
          if (lastOption) render(lastOption)
        })
      }
      return null
    }
    if (inst) {
      if (inst.isDisposed() || inst.getDom() !== node) {
        drop()
      }
    }
    if (!inst) {
      if (node.clientWidth <= 0 || node.clientHeight <= 0) {
        // 容器还没进入布局（切视角首帧）：重试而不是建一个 0 尺寸死实例。
        if (retry < 20) {
          retry += 1
          rafId = requestAnimationFrame(() => {
            rafId = 0
            if (lastOption) render(lastOption)
          })
        }
        return null
      }
      inst = echarts.init(node)
      registry.set(id, inst)
      /*
        把实例挂到容器节点上（第 117-B7 轮）。
        用途有二：① 真机验收里可以直接从 DOM 读到这次渲染的 option
        （例如确认柱图的 axisPointer 不是 cross、环形图 tooltip 已关）；
        ② 调试时在控制台 `$0.__daChart.getOption()` 就能看当前配置，
        不必再靠代码里打日志。
      */
      ;(node as unknown as { __daChart?: unknown }).__daChart = inst
    }
    return inst
  }

  /** 观察容器自身尺寸（左栏折叠、抽屉推挤都会触发）。 */
  function observe() {
    if (ro || typeof ResizeObserver === 'undefined') return
    const node = el.value
    if (!node) return
    ro = new ResizeObserver(() => {
      if (!inst || inst.isDisposed()) {
        // 容器宽度从 0 变成可见时，实例可能还没建出来。
        if (lastOption) render(lastOption)
        return
      }
      const w = node.clientWidth
      const h = node.clientHeight
      if (w > 0 && h > 0) {
        /*
          尺寸变化前先收起悬浮提示（第 117-B7 轮）。

          ECharts 的 tooltip 是绝对定位的 div，坐标按「上次鼠标位置」算死。
          容器一变窄（视口缩小 / 切到饼图视图再切回），这个 div 仍停在旧坐标，
          会伸到容器外 → 触发横向滚动条。真机实测：1920→1280 时页面右侧
          多出一条 120px 的横向滚动（越界元素正是 tooltip 的 DOM）。
          收起后再 resize，提示框不会残余。
        */
        try { inst.dispatchAction({ type: 'hideTip' }) } catch { /* 忽略 */ }
        inst.resize()
      }
    })
    ro.observe(node)
  }

  /**
   * 容器节点迟到时必须重试。
   *
   * 真实事故（第 117-C 轮）：AI 问数的临时卡片是「数据先到、组件后挂」——
   * 组件 setup 期的 immediate 渲染拿到的是 `el === null`（还没 mount），
   * 而此后 props.data 不再变化，于是**永远没有第二次渲染**，
   * 卡片里图表区域一片空白（容器有 1338×260，就是没有 canvas）。
   *
   * 修法：监听 el 本身。节点一出现且已有 option，就立刻补一次渲染。
   * 这比「靠数据变化再触发」可靠：组件挂载顺序不归积木管。
   */
  watch(el, (node) => {
    if (node && lastOption) {
      retry = 0
      render(lastOption)
    }
  }, { flush: 'post' })

  /** 渲染（`notMerge=true` 保证换视角后不残留上一视角的 series）。 */
  function render(option: echarts.EChartsCoreOption): boolean {
    lastOption = option
    observe()
    const c = ensure()
    if (!c) return false
    retry = 0
    c.setOption(option, true)
    return true
  }

  /** 高亮某个数据点（图表 → 表格联动）。 */
  function highlight(seriesIndex: number, dataIndex: number) {
    if (!inst || inst.isDisposed() || dataIndex < 0) return
    inst.dispatchAction({ type: 'highlight', seriesIndex, dataIndex })
    inst.dispatchAction({ type: 'showTip', seriesIndex, dataIndex })
  }

  /** 取消全部高亮（表格 → 图表联动的复位）。 */
  function clearHighlight() {
    if (!inst || inst.isDisposed()) return
    inst.dispatchAction({ type: 'downplay' })
    inst.dispatchAction({ type: 'hideTip' })
  }

  /** 当前实例（导出、外部 resize 用；可能为 null）。 */
  function instance(): echarts.ECharts | null {
    return inst
  }

  onBeforeUnmount(() => {
    disposed = true
    if (rafId) cancelAnimationFrame(rafId)
    ro?.disconnect()
    ro = null
    drop()
  })

  return { render, highlight, clearHighlight, instance }
}

/**
 * 金额轴刻度中文简写：≥1 万用「万」，≥1 亿用「亿」。
 *
 * 为什么不用 `toLocaleString` 的 compact：它输出「1.2万」但在不同浏览器
 * 的小数位不一致（Chrome 1 位、Safari 可能 2 位），一张图里出现两种写法
 * 会被当成 bug。这里统一定死 1 位小数并去掉末尾 `.0`。
 */
export function axisMoney(v: number): string {
  const n = Number(v) || 0
  const abs = Math.abs(n)
  if (abs >= 1e8) return `${trimZero(n / 1e8)}亿`
  if (abs >= 1e4) return `${trimZero(n / 1e4)}万`
  return String(Math.round(n))
}

function trimZero(v: number): string {
  const s = (Math.round(v * 10) / 10).toFixed(1)
  return s.endsWith('.0') ? s.slice(0, -2) : s
}

/**
 * 给色值叠加透明度，生成**单色阶**（环形图扇区 / 排行条底槽）。
 *
 * 为什么不直接上多色：构成图若用 8 种饱和色，整屏会变成色卡，读者记不住
 * 「哪个颜色是哪个分类」，还要在图例和排行榜之间来回对照。用同一品牌色
 * 的不同透明度，深浅本身就能表达「份额顺序」，且与中性底色不会打架。
 *
 * 入参只接受 `#RRGGBB`（chartTheme 的契约），其他形态原样返回 ——
 * 避免把 `var(--td-*)` 这类未解析值悄悄拼成非法色。
 */
export function withAlpha(hex: string, alpha: number): string {
  const m = /^#([0-9a-fA-F]{6})$/.exec(String(hex || '').trim())
  if (!m) return hex
  const n = parseInt(m[1], 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  const a = Math.max(0, Math.min(1, alpha))
  return `rgba(${r}, ${g}, ${b}, ${Math.round(a * 100) / 100})`
}