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
/* 第 89 轮：视觉规格对齐 WeKnora 原生知识库文档详情抽屉（doc-content.vue 的
   `.doc-drawer-resize-handle` / `.doc-drawer-resize-line`）：
     · 热区 12px 宽，**跨骑在抽屉边缘**（half in / half out），不做任何外移；
     · 抓手是一条 2px × 48px、圆角 1px 的细竖线，默认 --td-component-border @55%，
       悬停 / 聚焦 / 拖拽时变实为品牌色 —— 原生抽屉就是这个观感；
     · 旧实现是 6px × 56px 的灰色胶囊、整体平移 ±12px 浮在抽屉外侧，
       在业务抽屉上被看成一条「粗灰污染条」，已删除。 */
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

  // 跨骑边缘：热区中心 = 抽屉边框
  &--left { left: -6px; }
  &--right { right: -6px; }

  // 竖向加长热区（细线本身只有 48px 高，鼠标沿边缘上下也能抓住）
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
  &:focus-visible &__grip {
    opacity: 1;
    background: var(--td-brand-color);
  }

  &.is-dragging &__grip {
    opacity: 1;
    background: var(--td-brand-color);
  }
}
</style>
