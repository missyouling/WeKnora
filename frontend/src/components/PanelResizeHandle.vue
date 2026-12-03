<template>
  <div class="panel-resize-handle" :class="[`panel-resize-handle--${edge}`, { 'is-dragging': dragging }]"
    role="separator" aria-orientation="vertical" :aria-label="label" tabindex="0"
    :aria-valuenow="value" :aria-valuemin="min" :aria-valuemax="max"
    @pointerdown="start" @pointermove="move" @pointerup="finish" @pointercancel="finish"
    @lostpointercapture="finish" @keydown="onKeydown">
    <span class="panel-resize-handle__grip" aria-hidden="true" />
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'

defineProps<{ edge: 'left' | 'right'; label: string; value: number; min: number; max: number }>()
const emit = defineEmits<{ start: []; resize: [delta: number, keyboard: boolean]; end: [] }>()
const dragging = ref(false)
let drag: { element: HTMLElement; pointerId: number; x: number; scale: number; cursor: string; userSelect: string } | null = null

function start(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0 || drag) return
  event.preventDefault()
  const element = event.currentTarget as HTMLElement
  element.setPointerCapture(event.pointerId)
  drag = {
    element, pointerId: event.pointerId, x: event.clientX,
    // The app's font-size setting uses CSS zoom; pointer coordinates are visual pixels.
    scale: element.getBoundingClientRect().width / element.offsetWidth || 1,
    cursor: document.body.style.cursor, userSelect: document.body.style.userSelect,
  }
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
  dragging.value = true
  emit('start')
}

function move(event: PointerEvent) {
  if (!drag || event.pointerId !== drag.pointerId) return
  emit('resize', (event.clientX - drag.x) / drag.scale, false)
}

function finish(event?: PointerEvent) {
  if (!drag || (event && event.pointerId !== drag.pointerId)) return
  const previous = drag
  drag = null
  if (previous.element.hasPointerCapture(previous.pointerId)) previous.element.releasePointerCapture(previous.pointerId)
  document.body.style.cursor = previous.cursor
  document.body.style.userSelect = previous.userSelect
  dragging.value = false
  emit('end')
}

function onKeydown(event: KeyboardEvent) {
  if (drag || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return
  event.preventDefault()
  emit('start')
  emit('resize', event.key === 'ArrowRight' ? 20 : -20, true)
  emit('end')
}

onBeforeUnmount(() => finish())
</script>

<style scoped lang="less">
/* 第 90 轮：按原项目知识库文档详情抽屉的**浏览器实测几何**重定锚点。
 *
 * 基准来源：把 doc-content.vue 的 `.doc-drawer-resize-handle` / `-line` 原样复刻到
 * 空白页实测（1920×1080，抽屉宽 760）：
 *   handle 盒 [抽屉左缘 -12, 抽屉左缘]，width 12 / height 100%（flex 居中）
 *   line   2×48 / radius 1px / dx = -7（即线右缘距抽屉白边 5px）
 *   bg     var(--td-component-border) / opacity .55 / hover 与拖拽 → var(--td-brand-color) @1
 * 关键差异：线必须整体落在抽屉**外侧**的遮罩区，与白边留 5px 间隔；
 * 第 89 轮把热区跨骑在边框上（line dx = -1），视觉上压在白边上发亮，已纠正。
 */
.panel-resize-handle {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 12px;
  z-index: 10;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: col-resize;
  touch-action: none;
  outline: none;
  /* 盒内 line 居中 → line 左缘 = 边缘 -7px（与原生一致） */
  &--left { left: -12px; }
  &--right { right: -12px; }

  // 竖向加长热区：细线只有 48px 高，鼠标沿整条边缘也能抓住
  &::before {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    right: 0;
  }

  &__grip {
    flex-shrink: 0;
    width: 2px;
    height: 48px;
    border-radius: 1px;
    background: var(--td-component-border);
    opacity: 0.55;
    transition: opacity var(--app-motion-fast) ease, background-color var(--app-motion-fast) ease;
    pointer-events: none;
  }

  &:hover &__grip,
  &:focus-visible &__grip,
  &.is-dragging &__grip {
    opacity: 1;
    background: var(--td-brand-color);
  }
}
</style>
