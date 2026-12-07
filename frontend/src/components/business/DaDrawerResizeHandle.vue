<!--
  日常事务（二开）专属抽屉拖拽手柄（第 96 轮）。

  背景：第 89/90 轮把二开想要的「遮罩区贴边细线 + 悬停品牌绿」直接改进了
  WeKnora 上游 `components/PanelResizeHandle.vue`，导致原项目侧边栏 `menu.vue`
  也常驻一条灰色竖线（上游手柄本应只在 hover 时出现）。第 96 轮已把上游组件
  100% 还原，二开几何单独收进本文件。

  像素基准：知识库 `doc-content.vue` 的抽屉手柄（1920×1080 / 抽屉宽 760 实测）
    · 热区盒 [抽屉左缘 -12px, 抽屉左缘]，宽 12 / 全高，line 居中；
    · 细线 2×48 / 圆角 1 / 静止 opacity .55 / hover 与拖拽 → 品牌绿；
    · 线整体落在抽屉**外侧**遮罩区，与白边留 5px 间隔。

  仅允许日常事务二开抽屉壳引用（`StandardSettingDrawer` / `StandardDetailDrawer`
  经 `SettingDrawer handle-variant="da"` 挂载）；WeKnora 原生页面禁止引用。
-->
<template>
  <div class="da-drawer-resize-handle" :class="[`da-drawer-resize-handle--${edge}`, { 'is-dragging': dragging }]"
    role="separator" aria-orientation="vertical" :aria-label="label" tabindex="0"
    :aria-valuenow="value" :aria-valuemin="min" :aria-valuemax="max"
    @pointerdown="start" @pointermove="move" @pointerup="finish" @pointercancel="finish"
    @lostpointercapture="finish" @keydown="onKeydown">
    <span class="da-drawer-resize-handle__grip" aria-hidden="true" />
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
    // 应用字号设置会用 CSS zoom；指针坐标是视觉像素。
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
.da-drawer-resize-handle {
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