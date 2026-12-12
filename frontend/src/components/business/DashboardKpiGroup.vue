<template>
  <!-- 加载态骨架：父页面在异步数据源未齐时传 loading，占位避免卡片分批跳变。
       注意 v-if 会让 groupRef 在挂载时不存在 —— 箭头的事件绑定必须能事后补绑，
       否则「先 loading 后出卡片」的页面永远看不到左右箭头（见下方 bindGroup）。 -->
  <div v-if="loading && skeleton" class="dash-kpi-skeleton" aria-hidden="true">
    <div v-for="i in 5" :key="i" class="dash-kpi-skeleton__card" />
  </div>
  <div v-else class="dash-kpi-wrapper">
    <div ref="groupRef" class="dash-kpi-group">
      <div
        v-for="card in cards"
        :key="card.key"
        class="dash-kpi-card"
        :class="[card.cls, card.numCls, { 'is-active': isActive(card), 'is-static': card.static }]"
        :data-kpi-key="card.key"
        @click="onCardClick(card)"
        @pointerdown="onPointerDown(card, $event)"
        @pointermove="onPointerMove"
        @pointerup="clearLongPress"
        @pointerleave="onCardHoverLeave(card, $event)"
        @pointercancel="onCardHoverLeave(card, $event)"
        @pointerenter="onCardHoverEnter(card)"
      >
        <div class="dash-kpi-card__icon">
          <t-icon :name="card.icon" size="22px" />
        </div>
        <div class="dash-kpi-card__body">
          <div class="dash-kpi-card__label">{{ card.label }}</div>
          <div class="dash-kpi-card__num">
            {{ card.value }}<span v-if="card.unit">{{ card.unit }}</span>
          </div>
          <div v-if="card.sub" class="dash-kpi-card__sub" :class="card.subCls">{{ card.sub }}</div>
        </div>
        <!-- 第 98 轮：卡片角标插槽（发票长按编辑态的删除按钮 / 行内改名输入框）。
             其它模块不传插槽时 DOM 完全不变。
             第 104 轮：额外透出 hoverRevealed（悬停满阈值）供调用方决定操作组显隐。 -->
        <slot name="card-overlay" :card="card" :hover-revealed="isHoverRevealed(card)" />
      </div>
      <!-- 第 98 轮：卡片末尾的追加位（发票「+ 添加分类」虚线卡）。 -->
      <slot name="after" />
    </div>
    <!-- 溢出导航：箭头定位在 wrapper（不随滚动内容移动），滚动后仍固定在视口左右边缘 -->
    <button
      v-if="canLeft"
      type="button"
      class="dash-kpi-arrow is-left"
      aria-label="向左滚动"
      @click="scrollByStep(-1)"
    >
      <t-icon name="chevron-left" />
    </button>
    <button
      v-if="canRight"
      type="button"
      class="dash-kpi-arrow is-right"
      aria-label="向右滚动"
      @click="scrollByStep(1)"
    >
      <t-icon name="chevron-right" />
    </button>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, nextTick, watch } from 'vue'
// 概览 KPI 卡片组（中台统一组件）：
// 提炼自 InvoiceManagement.vue 的 type-card 范式 —— flex 左右布局 + 40px 圆角图标底 +
// hover 上浮 + 大字号数值（超长自动降档）。卡片点击由父级通过 card-click 事件联动业务。
//
// cards 数据形状（与发票概览 overviewCards 完全一致，接入零改动）：
//   { key, label, icon, value, unit, sub, cls, numCls, action?, typeValue? }
// - cls：视觉语义类，透传绑定（'' 中性 / is-brand 品牌 / is-warn 告警）
// - numCls：主数值降档类（'' / num-sm / num-xs），超长金额防换行
// - theme：可选语义（brand/success/warning/neutral），内部映射为对应 cls，供新模块复用
// - static：纯展示卡（如「已收录证照」总数卡），不响应点击、无 hover 指针、永不高亮
export interface KpiCard {
  key: string
  label: string
  icon: string
  value: string
  unit?: string
  sub?: string
  /** 副文案附加类（is-warning = 预警色，用于合同到期/即将到期提示）。 */
  subCls?: string
  cls?: string
  numCls?: string
  theme?: 'brand' | 'success' | 'warning' | 'neutral'
  action?: string
  typeValue?: string
  /** 纯展示卡：不可点击、无 hover 上浮、不参与激活态 */
  static?: boolean
  /**
   * 第 99 轮：内置卡标记。内置卡不渲染调用方的悬浮操作组
   * （发票卡片栏的改名/删除按钮），也不响应长按编辑。
   */
  builtin?: boolean
}

// activeType：父组件当前筛选的分类值（如 filterInvoiceType/filterContractType）。
// 高亮规则：action=all 卡在 activeType 为空时激活；action=type 卡在 typeValue 与 activeType 相等时激活。
// action=stat（纯统计卡）永不激活 —— 它不参与列表筛选。
const props = withDefaults(
  defineProps<{
    cards: KpiCard[]
    activeType?: string
    loading?: boolean
    skeleton?: boolean
    /**
     * 第 98 轮：卡片长按触发阈值（毫秒）。0 = 关闭长按（默认，其它模块零行为变化）。
     * 发票页传 3000，长按进入卡片编辑态（改名 / 删除）。
     */
    longPressMs?: number
    /**
     * 第 104 轮：悬停达显阈值（毫秒）。0 = 关闭（默认，其它模块零行为变化）。
     *
     * 为什么不再用 CSS `:hover`：鼠标一移入就浮现编辑/删除图标，卡片上任何
     * 位置的滑动都会误触，用户还会以为「这张卡随时可编辑」。改为**持续悬停满**
     * 阈值才显示，达成后通过 `card-hover-reveal` 事件与 `hover-revealed`
     * 插槽参数告知调用方；离开立即收起并清计时器。
     */
    hoverRevealMs?: number
    /**
     * 第 104 轮：强制保持某张卡的操作区可见（key）。
     *
     * 删除二次确认气泡打开时必须锁定：鼠标移向气泡会离开卡片 → hover 收起 →
     * 操作组被卸载 → 气泡锚点消失 → 「气泡一闪而逝」。调用方把正在确认的
     * 卡片 key 传进来，本组件就对该卡恒视为已达成。
     */
    pinnedKey?: string
  }>(),
  { skeleton: true, longPressMs: 0, hoverRevealMs: 0, pinnedKey: '' },
)
const emit = defineEmits<{
  (e: 'card-click', card: KpiCard): void
  /** 长按达成（仅 longPressMs > 0 时可能触发）。 */
  (e: 'card-long-press', card: KpiCard): void
  /** 第 104 轮：悬停达显达成（仅 hoverRevealMs > 0 时可能触发）。 */
  (e: 'card-hover-reveal', card: KpiCard): void
}>()

// ---- 第 98 轮：长按（3 秒）识别 ----
//
// 为什么用 pointerdown + 定时器而不是 CSS :active：
//   ① 需要「满 3 秒」的精确判定，CSS 无法在达成时派发事件；
//   ② 长按期间用户可能微移鼠标（手抖），用 pointermove 容差 6px 内不取消；
//   ③ 长按达成后必须**吞掉**随之而来的 click，否则会同时进入编辑态并切换分类。
let longPressTimer: ReturnType<typeof setTimeout> | null = null
let longPressStart = { x: 0, y: 0 }
let longPressFired = false

const clearLongPress = () => {
  if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null }
}

const onPointerDown = (card: KpiCard, e: PointerEvent) => {
  if (!props.longPressMs || card.static) return
  longPressFired = false
  longPressStart = { x: e.clientX, y: e.clientY }
  clearLongPress()
  longPressTimer = setTimeout(() => {
    longPressTimer = null
    longPressFired = true
    emit('card-long-press', card)
  }, props.longPressMs)
}

/** 手抖容差 6px：超出即视为拖动/误触，取消长按计时。 */
const onPointerMove = (e: PointerEvent) => {
  if (!longPressTimer) return
  const dx = Math.abs(e.clientX - longPressStart.x)
  const dy = Math.abs(e.clientY - longPressStart.y)
  if (dx > 6 || dy > 6) clearLongPress()
}

// ---- 第 104 轮：悬停达显（持续悬停满 hoverRevealMs 才浮现操作组） ----
//
// 与长按的区别：长按要求「按住不动」，悬停只要求「指针停留在卡上」。
// 编辑/删除是低频且危险的操作，一移入就浮现会让整排卡片始终闪烁图标，
// 也让误点概率大幅上升；改为「停留 3 秒」后，日常点击切卡完全不受影响。
const hoverRevealedKey = ref('')
let hoverTimer: ReturnType<typeof setTimeout> | null = null
let hoverKey = ''

const clearHoverTimer = () => {
  if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null }
}

const onCardHoverEnter = (card: KpiCard) => {
  if (!props.hoverRevealMs || card.static) return
  if (card.key === hoverRevealedKey.value) return
  hoverKey = card.key
  clearHoverTimer()
  hoverTimer = setTimeout(() => {
    hoverTimer = null
    // 期间已离开 / 已换成别的卡 → 不达成
    if (hoverKey !== card.key) return
    hoverRevealedKey.value = card.key
    emit('card-hover-reveal', card)
  }, props.hoverRevealMs)
}

/** 指针离开卡片：立即收起并清计时器（pinnedKey 锁定的除外）。 */
const onCardHoverLeave = (card: KpiCard, e?: PointerEvent) => {
  clearLongPress()
  // 指针在同一张卡内部移动时 pointerleave 不会触发；但子元素间的
  // relatedTarget 仍在卡内时要忽略（避免图标自身引起的抖动）
  if (e?.relatedTarget) {
    const root = (e.currentTarget as HTMLElement | null)
    if (root && root.contains(e.relatedTarget as Node)) return
  }
  hoverKey = ''
  clearHoverTimer()
  if (props.pinnedKey && props.pinnedKey === card.key) return
  if (hoverRevealedKey.value === card.key) hoverRevealedKey.value = ''
}

/** 该卡的操作区是否应可见：悬停达成，或被调用方锁定（删除气泡打开中）。 */
const isHoverRevealed = (card: KpiCard): boolean =>
  !!props.pinnedKey && props.pinnedKey === card.key
    ? true
    : hoverRevealedKey.value === card.key

// pinnedKey 变化（气泡关闭）后，若指针已不在卡上则收起
watch(() => props.pinnedKey, (v) => {
  if (!v) return
  hoverRevealedKey.value = v
})

// 纯展示卡直接吞掉点击：父级不收到事件，列表不会切到汇总视图
const onCardClick = (card: KpiCard) => {
  // 长按刚触发时吞掉这次 click：否则「进入编辑态」与「切换分类」同时发生
  if (longPressFired) { longPressFired = false; return }
  if (card.static || card.action === 'stat') return
  emit('card-click', card)
}

const isActive = (card: KpiCard): boolean => {
  if (card.static || card.action === 'stat') return false
  if (card.action === 'all') return !props.activeType
  if (card.action === 'type' && card.typeValue) return props.activeType === card.typeValue
  return false
}

// ---- 横向溢出导航：滚动条隐藏后提供左右箭头入口 ----
// 仅当内容溢出（scrollWidth > clientWidth）时箭头才出现，滚动到边界自动隐藏对应箭头。
//
// 绑定时机是这里的核心坑：父级常见写法 `:loading="!ready"` 会让 groupRef 在挂载时
// 根本不存在（v-if 分支），onMounted 里拿不到元素 → scroll 监听与 ResizeObserver
// 全都没绑上，卡片加载出来后箭头永远不出现（真机现象：7 张卡被截断且无箭头）。
// 因此改为「ref 变化 / 卡片数量变化 / loading 变化」三处都尝试补绑。
const groupRef = ref<HTMLElement>()
const canLeft = ref(false)
const canRight = ref(false)
let groupRO: ResizeObserver | null = null
let scrollRaf = 0
let boundEl: HTMLElement | null = null

const updateArrows = () => {
  const el = groupRef.value
  if (!el) return
  canLeft.value = el.scrollLeft > 2
  canRight.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 2
}

const unbindGroup = () => {
  if (boundEl) {
    boundEl.removeEventListener('scroll', updateArrows)
    boundEl.removeEventListener('wheel', onWheel)
  }
  if (groupRO) { groupRO.disconnect(); groupRO = null }
  boundEl = null
}

// 滚轮横向滚动（第 32 轮 / 第 104 轮平滑化）：
// 卡片溢出时（scrollWidth > clientWidth），鼠标滚轮 / 触控板的纵向增量转成横向滚动，
// 否则用户会以为右侧卡片「被截断」且不知道有箭头。未溢出时什么都不做，
// 页面纵向滚动保持原样（不能让整页在卡片区卡住）。
// passive:false 是必须的 —— preventDefault 在 passive 监听里无效。
//
// 第 104 轮改造：旧实现是 `scrollLeft += delta` 瞬时跳变，与左右箭头的
// easeInOutQuad 平滑滚动**观感割裂**（箭头滑、滚轮跳），连续滚轮还会互相打断。
// 现在两者共用同一条 rAF 缓动：滚轮只累加**目标位**，由同一条动画追过去，
// 因此连续滚动是连续加速而不是一顿一顿；触边时改为轻量回弹位移。
const BOUNCE_LIMIT = 18
const BOUNCE_DAMPING = 0.35
const BOUNCE_RELEASE_MS = 90
const bounceOffset = ref(0)
let bounceTimer: ReturnType<typeof setTimeout> | null = null

/** 系统要求减少动效时不做回弹（也不做缓动，直接定位）。 */
const motionAllowed = () =>
  typeof window === 'undefined' || !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/** 把回弹位移画到卡片组上（translate 不触发布局，弱机也不掉帧）。 */
const paintBounce = (px: number) => {
  const el = groupRef.value
  if (!el) return
  el.style.transform = px ? `translateX(${px}px)` : ''
}

const releaseBounce = () => {
  if (bounceTimer) { clearTimeout(bounceTimer); bounceTimer = null }
  if (!bounceOffset.value) return
  bounceOffset.value = 0
  paintBounce(0)
}

// 平滑滚动的目标位：滚轮与箭头共用
let scrollTarget = 0

const onWheel = (e: WheelEvent) => {
  const el = groupRef.value
  if (!el) return
  if (el.scrollWidth <= el.clientWidth + 1) return
  const delta = e.deltaY || e.deltaX
  if (!delta) return
  e.preventDefault()

  const max = el.scrollWidth - el.clientWidth
  // 目标位以「当前动画目标」为基准，连续滚轮才是累加而非重置
  const base = scrollRaf ? scrollTarget : el.scrollLeft
  const next = Math.max(0, Math.min(max, base + delta))
  const pushingOut = (el.scrollLeft <= 0 && delta < 0)
    || (el.scrollLeft >= max - 1 && delta > 0)

  if (pushingOut && motionAllowed()) {
    // 已到边界仍继续推 → 轻量回弹（阻尼累加，限幅 18px）
    bounceOffset.value = Math.max(-BOUNCE_LIMIT, Math.min(BOUNCE_LIMIT, bounceOffset.value + delta * BOUNCE_DAMPING))
    paintBounce(bounceOffset.value)
    if (bounceTimer) clearTimeout(bounceTimer)
    bounceTimer = setTimeout(releaseBounce, BOUNCE_RELEASE_MS)
    return
  }

  releaseBounce()
  scrollTarget = next
  if (!motionAllowed()) {
    el.scrollLeft = next
    updateArrows()
    return
  }
  animateTo(next)
}

/** 从当前位置缓动到 target（与箭头共用；scrollRaf 非 0 表示动画进行中）。 */
const animateTo = (target: number) => {
  const el = groupRef.value
  if (!el) return
  if (scrollRaf) cancelAnimationFrame(scrollRaf)
  const start = el.scrollLeft
  const delta = target - start
  if (Math.abs(delta) < 1) {
    updateArrows()
    scrollRaf = 0
    return
  }
  // 时长随距离自适应：滚轮小步长（~100px）用 180ms，箭头 260px 用 260ms，
  // 避免「滚一格要等 260ms」的黏滞感。
  const dur = Math.max(120, Math.min(260, Math.abs(delta) * 0.9))
  const t0 = performance.now()
  const tick = (now: number) => {
    const p = Math.min(1, (now - t0) / dur)
    const eased = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2
    el.scrollLeft = start + delta * eased
    updateArrows()
    if (p < 1) {
      scrollRaf = requestAnimationFrame(tick)
    } else {
      scrollRaf = 0
      scrollTarget = el.scrollLeft
    }
  }
  scrollRaf = requestAnimationFrame(tick)
}

const bindGroup = (el?: HTMLElement | null) => {
  if (!el) return
  if (boundEl === el) { updateArrows(); return }
  unbindGroup()
  boundEl = el
  el.addEventListener('scroll', updateArrows, { passive: true })
  el.addEventListener('wheel', onWheel, { passive: false })
  // 同时观察自身与父容器：内容变宽不一定改变自身宽度（flex 子项 min-width 固定时
  // 只有 scrollWidth 变），父容器 resize 也要重算。
  groupRO = new ResizeObserver(() => updateArrows())
  groupRO.observe(el)
  if (el.parentElement) groupRO.observe(el.parentElement)
  updateArrows()
}

// 手动 rAF 驱动滚动动画：原生 scrollBy({behavior:'smooth'}) 的滚动事件时序不可靠
// （真实窄窗/动画中断场景下箭头状态不随滚动更新），改为每帧设置 scrollLeft 并强制
// 刷新箭头状态，滚动结束保证左右箭头与边界严格同步。
// 步长固定 260px：与需求给定的滚动距离一致，且小于单卡最小宽度 200+gap，不会跳过整卡。
/**
 * 平滑滚到最右端（第 105 轮）。
 *
 * 为什么需要：最右侧的「+ 添加卡片」触发条展开成 220×96 完整卡片时，
 * 它自己会把容器撑宽 184px，而滚动位置还停在原处 —— 展开后的卡片
 * 有半个身子落在可视区外，用户看到的是被右边界裁掉一半的输入框。
 * 这里在展开瞬间把 scrollLeft 推到 scrollWidth - clientWidth，
 * 左侧卡片顺势左移，添加卡 100% 完整露出。
 *
 * 复用与箭头/滚轮同一条 animateTo（同一条 rAF 缓动），
 * 不另写一套，避免三处滚动观感不一致。
 */
const scrollToEnd = () => {
  const el = groupRef.value
  if (!el) return
  const max = el.scrollWidth - el.clientWidth
  if (max <= 0) return
  scrollTarget = max
  if (!motionAllowed()) {
    el.scrollLeft = max
    updateArrows()
    return
  }
  animateTo(max)
  // 动画结束后再校一次：若期间容器宽度又变了（例如添加卡展开的 CSS 过渡
  // 比本动画更慢），补滚到新的最右端，保证添加卡始终完整露出。
  setTimeout(() => {
    const el2 = groupRef.value
    if (!el2) return
    const m2 = el2.scrollWidth - el2.clientWidth
    if (m2 > 0 && Math.abs(el2.scrollLeft - m2) > 2) {
      scrollTarget = m2
      animateTo(m2)
    }
  }, 400)
}

/**
 * 主动把某张卡「钉住」（第 106 轮）。
 *
 * 为什么需要它：卡片右上角的删除确认气泡是受控态，父级点「删除」图标时
 * 立刻置 `deleteCardVisible=true`，但 `pinnedKey` 是 **prop**，要等下一帧
 * 父级重渲染才传进来。而指针移向气泡会先触发 `pointerleave` ——
 * 那一帧里 `hoverRevealedKey` 已被清空、`pinnedKey` 还没到，
 * `isHoverRevealed()` 返回 false → 操作组被 `v-if` 卸载 → Popper 锚点消失
 * → 气泡一闪而逝。
 *
 * 父级在打开气泡**之前**同步调用它，把 `hoverRevealedKey` 就地钉住，
 * 中间那一帧就不会出现「既没悬停也没 pin」的空洞。
 */
const pinCard = (key: string) => {
  if (!key) return
  hoverKey = key
  clearHoverTimer()
  hoverRevealedKey.value = key
}

defineExpose({ scrollToEnd, pinCard })

const SCROLL_STEP = 260
const scrollByStep = (dir: -1 | 1) => {
  const el = groupRef.value
  if (!el) return
  const target = Math.max(0, Math.min(el.scrollWidth - el.clientWidth, el.scrollLeft + SCROLL_STEP * dir))
  if (Math.abs(target - el.scrollLeft) < 1) {
    updateArrows()
    return
  }
  scrollTarget = target
  if (!motionAllowed()) {
    el.scrollLeft = target
    updateArrows()
    return
  }
  animateTo(target)
}

// ref 就绪 / 卡片增减 / loading 结束，三处都要重新绑定 + 重算（含字体加载后的抖动兜底）
watch(groupRef, (el) => { nextTick(() => bindGroup(el as HTMLElement | null)) }, { flush: 'post' })
watch(() => props.cards.length, () => { nextTick(() => { bindGroup(groupRef.value); setTimeout(updateArrows, 80) }) })
watch(() => props.loading, () => { nextTick(() => { bindGroup(groupRef.value); setTimeout(updateArrows, 80) }) })

onMounted(() => { nextTick(() => bindGroup(groupRef.value)) })

onBeforeUnmount(() => {
  if (scrollRaf) cancelAnimationFrame(scrollRaf)
  clearHoverTimer()
  if (bounceTimer) clearTimeout(bounceTimer)
  unbindGroup()
})
</script>

<style lang="less" scoped>
/* 加载骨架（第 101 轮重做）：
   与真实卡片**同尺寸同底色**（220×96 / var(--wk-kpi-bg)），只降低不透明度做柔和过渡，
   不再用「flex:1 撑满 + 100px + 纯灰 component 色」—— 那会在数据到达瞬间
   从 5 块远景灰砖跳变成 4 张 220 宽卡片，产生明显跳动与突兀灰影。 */
.dash-kpi-skeleton {
  display: flex;
  gap: 14px;
  padding: 0;
}
.dash-kpi-skeleton__card {
  flex: 0 0 auto;
  width: 220px;
  min-width: 220px;
  height: 96px;
  box-sizing: border-box;
  border-radius: var(--td-radius-large);
  border: 1px solid var(--td-component-stroke);
  background: var(--wk-kpi-bg, var(--td-bg-color-container));
  opacity: 0.55;
  animation: dash-kpi-breathe 1.4s ease-in-out infinite;
}
@keyframes dash-kpi-breathe {
  0%, 100% { opacity: 0.55; }
  50% { opacity: 0.32; }
}
/* 尊重系统的减少动效偏好 */
@media (prefers-reduced-motion: reduce) {
  .dash-kpi-skeleton__card { animation: none; }
}
.dash-kpi-wrapper {
  position: relative;
  /* 负外边距抵消内部 group 的垂直 padding，保证与旧版整体布局间距一致 */
  margin-top: -12px;
  margin-bottom: -12px;
}
.dash-kpi-group {
  display: flex;
  flex-wrap: nowrap;
  /* 卡片等高：flex 默认 align-items:stretch，但卡片是 flex-shrink:0 的块，
     高度仍由内容决定 —— 有副文本的卡（发票「已收录」/车队「历史记录」）
     比没有副文本的卡高 20px，同一行里就会出现参差。
     显式 stretch + 卡片 align-self:stretch，让所有卡统一取行高，
     这样能耗 / 发票 / 车队 12 个菜单的卡片尺寸才真正一致。 */
  align-items: stretch;
  overflow-x: auto;
  overflow-y: hidden;
  gap: 14px;
  /* 垂直/水平内边距：为 hover 上浮与 box-shadow（--td-shadow-1 最大 blur 10px）
     提供完整渲染空间，避免边缘卡片阴影/边框被 overflow 裁剪出平齐断层；
     对外布局的位移由外层 wrapper 的等量负外边距抵消 */
  padding: 12px 8px;
  /* 隐藏横向滚动条（Windows 原生滚动条占高度且不美观），保留滚轮/触控板滑动 */
  -ms-overflow-style: none;
  scrollbar-width: none;
}
/* 第 104 轮：卡片组回弹位移用 translate，不触发布局；不加 transition，
   位移由 rAF/定时器驱动（加 transition 会让阻尼累加变成迟钝的拖影）。 */
.dash-kpi-group {
  will-change: transform;
}
@media (prefers-reduced-motion: reduce) {
  .dash-kpi-group { will-change: auto; }
}
/* 左右溢出导航箭头：仅在内容溢出时浮现，半透明不遮卡片主体，hover 强化为主题色 */
.dash-kpi-arrow {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid var(--td-component-stroke);
  border-radius: 50%;
  background: var(--td-bg-color-container);
  color: var(--td-text-color-secondary);
  box-shadow: var(--td-shadow-1);
  cursor: pointer;
  opacity: 0.85;
  transition: all 0.18s ease;
}
.dash-kpi-arrow:hover {
  background: var(--td-bg-color-container-hover);
  color: var(--td-brand-color);
  box-shadow: var(--td-shadow-2);
  opacity: 1;
}
.dash-kpi-arrow.is-left { left: 4px; }
.dash-kpi-arrow.is-right { right: 4px; }
.dash-kpi-card {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 18px 20px;
  flex-shrink: 0;
  /* 第 98 轮：卡片内角标插槽（编辑态遮罩 / 删除按钮）需要绝对定位上下文。
     其它模块不传插槽，此属性对布局零影响。 */
  position: relative;
  /* 卡片统一高度（第 34 轮）：
     ① align-self:stretch —— 同一行内所有卡取同一行高（有副文本的卡不再比
        没副文本的高 20px）；
     ② min-height 固定 —— 跨**菜单/模块**也要同高。只靠 stretch 时，行高由
        该组内最高卡决定：车辆档案组有「历史记录」带副文本 → 全组 104px；
        加油充电组没有副文本 → 全组 83px。两个菜单的卡片看起来就"不一样大"。
        给一个统一最小高度后，有无副文本都是同一尺寸，副文本只是在这个高度内
        垂直居中排布。 */
  align-self: stretch;
  box-sizing: border-box;
  /* 固定尺寸（第 34 轮）：
     · height 写死 96px —— 有/无副文本、组内最高卡多高都不影响，
       跨菜单跨模块统一（发票/能耗/车队 12 菜单实测均为 96px）；
     · width 写死 220px —— 只设 min-width 时，标题长的卡（「道路运输经营许可证」）
       会被内容撑到 222px，与相邻的 200px 卡看起来"不一样宽"。
       固定宽度后标题超长走 ellipsis，卡片网格严格对齐。 */
  width: 220px;
  height: 96px;
  min-width: 220px;
  background: var(--wk-kpi-bg);
  border: 1px solid transparent;
  border-radius: var(--td-radius-large);
  cursor: pointer;
  transition: all 0.18s ease;
}
.dash-kpi-card:hover {
  background: var(--wk-kpi-hover-bg);
  border-color: var(--td-brand-color);
  transform: translateY(-1px);
  box-shadow: var(--wk-kpi-shadow);
}
/* 纯展示卡（如「已收录证照」总数）：不暗示可点击 —— 无手型、无上浮、无高亮边框 */
.dash-kpi-card.is-static {
  cursor: default;
}
.dash-kpi-card.is-static:hover {
  background: var(--wk-kpi-bg);
  border-color: transparent;
  transform: none;
  box-shadow: none;
}
/* 筛选态常驻高亮：与 hover 同级醒目（主题色边框 + 浅色底 + 阴影），
   鼠标移开后保持，作为当前列表所处分类的视觉锚点 */
.dash-kpi-card.is-active {
  background: var(--td-brand-color-light);
  border-color: var(--td-brand-color);
  box-shadow: var(--wk-kpi-shadow);
}
.dash-kpi-card__icon {
  flex-shrink: 0;
  width: 40px;
  height: 40px;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--wk-kpi-icon-bg);
  color: var(--td-brand-color);
  box-shadow: var(--wk-kpi-icon-shadow, 0 1px 3px rgba(0, 0, 0, 0.06));
}
.dash-kpi-card__body {
  flex: 1;
  min-width: 0;
}
.dash-kpi-card__label {
  /* 卡片宽度固定后，超长标题（「道路运输经营许可证」）必须省略，
     否则会把 220px 撑破或换行导致卡片内容溢出 */
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 14px;
  font-weight: 500;
  color: var(--td-text-color-primary);
  margin-bottom: 4px;
}
.dash-kpi-card__num {
  font-size: 20px;
  font-weight: 600;
  color: var(--td-brand-color);
  white-space: nowrap;
}
.dash-kpi-card__num.num-sm { font-size: 17px; }
.dash-kpi-card__num.num-xs { font-size: 14px; }
.dash-kpi-card__num span {
  font-size: 12px;
  font-weight: 400;
  color: var(--td-text-color-secondary);
  margin-left: 2px;
}
.dash-kpi-card__sub.is-warning {
  color: var(--td-warning-color);
  font-weight: 600;
}

.dash-kpi-card__sub {
  font-size: 12px;
  /* 行高压到 16px 且不占额外外边距：卡片高度写死 96px 后，
     副文本必须在剩余空间内放下（图标 40 / 标题 18 / 数值 23 + 副文本 16 = 97，
     由 flex 居中消化 1px 误差）。 */
  line-height: 16px;
  color: var(--td-text-color-secondary);
  margin-top: 2px;
}
/* 第 102 轮：**卡片整体**语义变色（opt-in，仅 invoice 历史记录卡使用）。
   与既有 `is-warn` 的区别：`is-warn` 只改图标底与数字色（车队/能耗页面在用），
   这里要的是「整张卡一眼看出有异常」—— 淡橙描边 + 柔和底色 + 图标数字同色。
   命名独立（is-warn-surface）是为了不改变其它模块的既有观感。 */
.dash-kpi-card.is-warn-surface {
  background: var(--td-warning-color-1);
  border-color: var(--td-warning-color-3, var(--td-warning-color));
}
.dash-kpi-card.is-warn-surface:hover {
  background: var(--td-warning-color-2, var(--td-warning-color-1));
  border-color: var(--td-warning-color);
}
.dash-kpi-card.is-warn-surface .dash-kpi-card__icon {
  background: var(--td-warning-color-2, var(--td-warning-color-1));
  color: var(--td-warning-color);
}
.dash-kpi-card.is-warn-surface .dash-kpi-card__num { color: var(--td-warning-color); }

/* 第 116.5 轮：历史记录卡三态语义色（红 > 黄 > 绿，严格优先级由页面判定）。
   红色态 = 有解析/提取失败；黄色态沿用上面的 is-warn-surface = 有在途任务；
   绿色态 is-ok-surface 不额外加底色（默认观感即绿），只把数字压回主文本色，
   避免「全都正常」时整排卡片出现一块绿色噪音（unslop：chrome 保持安静）。 */
.dash-kpi-card.is-error-surface {
  background: var(--td-error-color-1);
  border-color: var(--td-error-color-3, var(--td-error-color));
}
.dash-kpi-card.is-error-surface:hover {
  background: var(--td-error-color-2, var(--td-error-color-1));
  border-color: var(--td-error-color);
}
.dash-kpi-card.is-error-surface .dash-kpi-card__icon {
  background: var(--td-error-color-2, var(--td-error-color-1));
  color: var(--td-error-color);
}
.dash-kpi-card.is-error-surface .dash-kpi-card__num { color: var(--td-error-color); }

.dash-kpi-card.is-ok-surface .dash-kpi-card__num { color: var(--td-text-color-primary); }

/* 语义化视觉类（兼容既有 cls 透传 + theme 语义） */
.dash-kpi-card.is-brand .dash-kpi-card__icon,
.dash-kpi-card.theme-brand .dash-kpi-card__icon {
  background: var(--td-brand-color-1);
}
.dash-kpi-card.is-warn .dash-kpi-card__icon,
.dash-kpi-card.theme-warning .dash-kpi-card__icon {
  background: var(--td-warning-color-1);
  color: var(--td-warning-color);
}
.dash-kpi-card.is-warn .dash-kpi-card__num,
.dash-kpi-card.theme-warning .dash-kpi-card__num {
  color: var(--td-warning-color);
}
.dash-kpi-card.theme-success .dash-kpi-card__icon {
  background: var(--td-success-color-1);
  color: var(--td-success-color);
}
.dash-kpi-card.theme-success .dash-kpi-card__num {
  color: var(--td-success-color);
}
.dash-kpi-card.theme-neutral .dash-kpi-card__icon {
  background: var(--td-bg-color-container);
  color: var(--td-text-color-secondary);
}
.dash-kpi-card.theme-neutral .dash-kpi-card__num {
  color: var(--td-text-color-primary);
}
</style>
