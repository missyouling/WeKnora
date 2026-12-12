<!--
  标准图表卡片容器（第 116 轮，中台积木）。

  职责：给 ECharts 图一个「统一的壳 + 自适应 + 加载/空态」，
  让各分析区块只关心「画什么」，不重复处理容器尺寸与状态。

  为什么内置 ResizeObserver（而不是靠 window.resize）：
    侧栏可拖拽折叠（`DaDrawerResizeHandle`），容器宽度变化**不触发 window.resize**。
    旧页面用 window 监听，拖侧栏后图表恒定格在旧宽度（真机踩过）。
    ResizeObserver 观察的是容器本身，任何来源的尺寸变化都能接住。

  配色：全部由调用方从 `views/dailyAffairs/chartTheme.ts` 取值后传入，
  本组件不定义任何色值（避免出现第二套色板）。
-->
<template>
  <section class="sa-chart-card" :data-chart-card="chartKey">
    <header class="sa-chart-card__head">
      <div class="sa-chart-card__titles">
        <h3 class="sa-chart-card__title">{{ title }}</h3>
        <span v-if="subtitle" class="sa-chart-card__subtitle">{{ subtitle }}</span>
      </div>
      <div class="sa-chart-card__actions">
        <slot name="actions" />
      </div>
    </header>

    <div ref="bodyRef" class="sa-chart-card__body" :style="{ height: `${height}px` }">
      <!-- 加载态：轻量骨架条，不用 spinner（4 张图同时转圈会很吵） -->
      <div v-if="loading" class="sa-chart-card__skeleton">
        <div v-for="i in 3" :key="i" class="sa-chart-card__skeleton-bar" :style="{ width: `${90 - i * 18}%` }" />
      </div>
      <!-- 空态：一句话说明「为什么没有」，不是干巴巴的「暂无数据」 -->
      <div v-else-if="empty" class="sa-chart-card__empty">
        <t-icon name="chart" size="20px" class="sa-chart-card__empty-icon" />
        <span>{{ emptyText }}</span>
      </div>
      <!-- 图表容器：调用方用默认插槽挂载（通常是 <div ref="chartEl" />） -->
      <div v-else class="sa-chart-card__chart">
        <slot />
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'

withDefaults(defineProps<{
  /** 图表标识（供 E2E 断言定位）。 */
  chartKey?: string
  title: string
  subtitle?: string
  /** 图表区高度（px），默认 280。 */
  height?: number
  loading?: boolean
  empty?: boolean
  emptyText?: string
}>(), {
  chartKey: '',
  subtitle: '',
  height: 280,
  loading: false,
  empty: false,
  emptyText: '当前筛选范围内没有可分析的数据',
})

const emit = defineEmits<{ (e: 'resize', width: number, height: number): void }>()

const bodyRef = ref<HTMLElement | null>(null)
let ro: ResizeObserver | null = null

/**
 * 观察图表区尺寸变化并通知调用方重算。
 *
 * 调用方在 `@resize` 里执行 `chart.resize()`（ECharts 标准做法）。
 * 用 rAF 合并连续回调：拖拽侧栏时每秒可能触发上百次，直接 resize 会卡。
 */
let rafId = 0
function scheduleResize(w: number, h: number) {
  if (rafId) cancelAnimationFrame(rafId)
  rafId = requestAnimationFrame(() => {
    rafId = 0
    emit('resize', w, h)
  })
}

onMounted(() => {
  const el = bodyRef.value
  if (!el || typeof ResizeObserver === 'undefined') return
  ro = new ResizeObserver((entries) => {
    for (const e of entries) {
      const r = e.contentRect
      if (r.width > 0 && r.height > 0) scheduleResize(Math.round(r.width), Math.round(r.height))
    }
  })
  ro.observe(el)
})

onBeforeUnmount(() => {
  if (rafId) cancelAnimationFrame(rafId)
  ro?.disconnect()
  ro = null
})
</script>

<style scoped>
.sa-chart-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 20px 20px;
  background: var(--td-bg-color-container);
  border: 1px solid var(--td-component-stroke);
  border-radius: var(--td-radius-medium, 10px);
  min-width: 0;
}
.sa-chart-card__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.sa-chart-card__titles { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.sa-chart-card__title {
  margin: 0;
  font-size: 14px;
  font-weight: 500;
  line-height: 1.4;
  color: var(--td-text-color-primary);
}
.sa-chart-card__subtitle {
  font-size: 12px;
  color: var(--td-text-color-placeholder);
}
.sa-chart-card__actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }

.sa-chart-card__body { position: relative; min-width: 0; }
.sa-chart-card__chart { width: 100%; height: 100%; }

.sa-chart-card__skeleton {
  height: 100%;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 12px;
  padding: 0 8px;
}
.sa-chart-card__skeleton-bar {
  height: 12px;
  border-radius: 6px;
  background: var(--td-bg-color-secondarycontainer);
}

.sa-chart-card__empty {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  font-size: 13px;
  color: var(--td-text-color-placeholder);
}
.sa-chart-card__empty-icon { color: var(--td-text-color-placeholder); }
</style>
