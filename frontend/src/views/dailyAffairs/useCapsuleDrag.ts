// 胶囊分组「长按激活拖拽排序」（第 115 轮任务 5）。
//
// 为什么抽成 composable（§0.3）：InvoiceCardSettingsDrawer.vue 已 2061 行，
// 长按判定 / 手势互斥 / 拖拽落位这套逻辑有近 200 行，直接写进组件会继续膨胀。
// 抽出来后组件只留「绑定事件 + 渲染 is-dragging 类」，且这套逻辑可被单测直接覆盖。
//
// 手势互斥是本文件的核心难点。同一个胶囊上已经有三套既有手势：
//   ① 单击 → 切换分组（pickGroup）
//   ② 双击 → 进入改名（startRename）
//   ③ 滚轮 → 横向滚动胶囊栏（onGroupsWheel）
// 长按拖拽必须与它们**精准隔离**，任何一处误判都会让用户「想切换却拖起来了」
// 或者「想改名却什么都没发生」。
//
// 采用的判定规则（时间 + 位移双闸门）：
//   · pointerdown 记下起点与时间戳，启动 300ms 定时器；
//   · 定时器到点 → 进入拖拽态（此时才设置 grabbing 光标与描边）；
//   · 300ms 内 pointerup → 判定为点击，正常放行单击/双击；
//   · 300ms 内位移超过阈值（6px）→ 取消定时器（这是拖动滚动或误触，不是长按）；
//   · 拖拽态下 pointerup → 落位并触发排序提交。
//
// 为什么用 pointer 事件而不是 mouse：pointer 事件同时覆盖鼠标、触控笔、
// 触屏，且能统一拿到 pointerId 做 setPointerCapture，避免拖出元素后丢事件。

import { onBeforeUnmount, ref, type Ref } from 'vue'

/** 长按激活阈值（毫秒）。需求明确要求 300ms。 */
export const LONG_PRESS_MS = 300

/** 长按期间允许的最大位移（px）。超过即判定为「拖动/误触」而非长按。 */
export const LONG_PRESS_MOVE_TOLERANCE = 6

/** 拖拽态下，判定「移到某个胶囊上」的水平中心阈值比例。 */
const DROP_CENTER_RATIO = 0.5

export interface CapsuleDragOptions {
  /** 胶囊容器（用于查询子元素位置）。 */
  container: Ref<HTMLElement | null>
  /** 胶囊的 CSS 选择器（需与模板一致）。 */
  itemSelector: string
  /** 当前顺序的 key 列表（用于计算落位目标）。 */
  keys: () => string[]
  /** 每个胶囊的 data 属性名（默认 data-key）。 */
  dataAttr?: string
  /** 落位回调：from/to 为数组下标。 */
  onReorder: (from: number, to: number) => void
}

export interface CapsuleDragState {
  /** 是否已进入拖拽态（决定光标与描边）。 */
  isDragging: Ref<boolean>
  /** 正在拖拽的胶囊 key（用于高亮）。 */
  draggingKey: Ref<string>
  /** 拖拽经过的目标下标（用于插入指示线）。 */
  dropIndex: Ref<number>
  /** 绑定到胶囊元素的 pointerdown。 */
  onPointerDown: (e: PointerEvent, key: string) => void
  /** 绑定到容器的 pointermove / pointerup / pointercancel。 */
  onPointerMove: (e: PointerEvent) => void
  onPointerUp: (e: PointerEvent) => void
  onPointerCancel: (e: PointerEvent) => void
}

/**
 * 创建胶囊拖拽控制器。
 *
 * 返回值里的四个 handler 必须绑到对应元素上；容器需同时绑定 move/up/cancel
 * （拖拽过程中指针可能已经离开原胶囊）。
 */
export function useCapsuleDrag(options: CapsuleDragOptions): CapsuleDragState {
  const isDragging = ref(false)
  const draggingKey = ref('')
  const dropIndex = ref(-1)

  let timer: number | null = null
  let startX = 0
  let startY = 0
  let activeKey = ''
  let activePointerId = -1

  function clearTimer() {
    if (timer !== null) {
      window.clearTimeout(timer)
      timer = null
    }
  }

  /** 找到指针当前悬停的胶囊下标。 */
  function indexAtPoint(clientX: number): number {
    const el = options.container.value
    if (!el) return -1
    const items = Array.from(el.querySelectorAll<HTMLElement>(options.itemSelector))
    for (let i = 0; i < items.length; i++) {
      const rect = items[i].getBoundingClientRect()
      // 以「水平中心」为界：指针越过某个胶囊的中线，就认为目标在它这一侧。
      const mid = rect.left + rect.width * DROP_CENTER_RATIO
      if (clientX < mid) return i
    }
    return items.length - 1
  }

  function reset() {
    clearTimer()
    isDragging.value = false
    draggingKey.value = ''
    dropIndex.value = -1
    activeKey = ''
    activePointerId = -1
  }

  function onPointerDown(e: PointerEvent, key: string) {
    // 只响应主键（左键 / 单指）。右键与中键保持原有行为。
    if (e.button !== 0) return
    clearTimer()
    activeKey = key
    activePointerId = e.pointerId
    startX = e.clientX
    startY = e.clientY
    // 300ms 定时器：到点才进入拖拽态。
    timer = window.setTimeout(() => {
      timer = null
      if (!activeKey) return
      isDragging.value = true
      draggingKey.value = activeKey
      dropIndex.value = options.keys().indexOf(activeKey)
      // 进入拖拽态后捕获指针：拖出元素范围也能持续收到 move/up。
      //
      // 关键（第 115 轮真机踩过）：必须把指针捕获到**容器**上，不能捕获到胶囊按钮上。
      // 捕获到按钮时，后续 pointermove/pointerup 会被直接派发给按钮，
      // 而容器上的 `@pointerup`（冒泡阶段）收不到 —— 表现为「拖拽态正常出现、
      // 指示线也跟着走，但松手后顺序完全没变」。捕获到容器则事件仍在容器内部派发，
      // 容器的冒泡监听能正常收到。
      const el = options.container.value
      if (el) {
        try {
          el.setPointerCapture?.(activePointerId)
        } catch {
          // 某些环境（如已释放的指针）会抛错，忽略即可 —— 不影响后续逻辑。
        }
      }
    }, LONG_PRESS_MS)
  }

  function onPointerMove(e: PointerEvent) {
    if (!activeKey) return
    if (isDragging.value) {
      dropIndex.value = indexAtPoint(e.clientX)
      return
    }
    // 尚未进入拖拽态：位移超阈值即取消长按（这是拖动滚动或误触）。
    const dx = Math.abs(e.clientX - startX)
    const dy = Math.abs(e.clientY - startY)
    if (dx > LONG_PRESS_MOVE_TOLERANCE || dy > LONG_PRESS_MOVE_TOLERANCE) {
      clearTimer()
      activeKey = ''
    }
  }

  function onPointerUp() {
    if (isDragging.value) {
      const from = options.keys().indexOf(draggingKey.value)
      const to = dropIndex.value
      if (from >= 0 && to >= 0 && from !== to) {
        options.onReorder(from, to)
      }
      reset()
      return
    }
    // 未进入拖拽态：这是一次普通点击，交给 click/dblclick 处理。
    clearTimer()
    activeKey = ''
  }

  function onPointerCancel() {
    reset()
  }

  onBeforeUnmount(() => {
    clearTimer()
  })

  return { isDragging, draggingKey, dropIndex, onPointerDown, onPointerMove, onPointerUp, onPointerCancel }
}
