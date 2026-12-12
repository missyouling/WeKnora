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
      <!-- 图表容器**恒常驻**（第 116.5 轮 P0 修复）。
           旧实现用 `v-if/v-else-if/v-else` 三选一，加载态与空态都会**卸载**默认插槽
           的 DOM —— 而 ECharts 实例是绑在那个 DOM 上的，节点一被移除，
           `chart.getDom()` 就与当前 DOM 脱钩，切分类/切时间后图表永久白屏，
           切回「全部分类」也救不回来（真机复现）。
           现在插槽永不卸载，加载/空态改为**覆盖式遮罩**叠在上面，
           图表的挂载节点生命周期因此完全稳定。 -->
      <div class="sa-chart-card__chart">
        <slot />
      </div>

      <!-- 加载遮罩：轻量骨架条，不用 spinner（4 张图同时转圈会很吵） -->
      <div v-if="loading" class="sa-chart-card__overlay sa-chart-card__skeleton">
        <div v-for="i in 3" :key="i" class="sa-chart-card__skeleton-bar" :style="{ width: `${90 - i * 18}%` }" />
      </div>
      <!-- 空态遮罩：一句话说明「为什么没有」，不是干巴巴的「暂无数据」 -->
      <div v-else-if="empty" class="sa-chart-card__overlay sa-chart-card__empty">
        <t-icon name="chart" size="20px" class="sa-chart-card__empty-icon" />
        <span>{{ emptyText }}</span>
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

/* 覆盖式遮罩：不参与布局、不卸载插槽，仅盖在图表之上。
   背景用容器底色（不透明），确保遮罩期间看不到半渲染的旧图。 */
.sa-chart-card__overlay {
  position: absolute;
  inset: 0;
  background: var(--td-bg-color-container);
  border-radius: var(--td-radius-default, 6px);
  z-index: 1;
}

.sa-chart-card__skeleton {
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
