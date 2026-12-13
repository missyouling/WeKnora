<!--
  已固定分析卡区块（第 117-C 轮建立，第 117-B2 轮改用密度专用卡片）。

  形态定版：**2 列对称网格 + 悬浮操作（上移 / 下移 / 取消固定）**。

  三条设计决定：
    ① 0 条固定卡时**整个区块不渲染**（连标题都不出）：空标题比没有更吵。
    ② 顺序与增删都走 `PUT /analytics/blueprint` 持久化，刷新页面保持原样 ——
       用户钉住的东西不能因为一次刷新就消失。
    ③ 操作按钮只在 hover / 键盘 focus 时出现：6 张卡上常驻 18 个按钮会淹没图表。
-->
<template>
  <section v-if="views.length" class="pin" data-analytics-pinned-section>
    <header class="pin__head">
      <h4 class="pin__title">已固定分析</h4>
      <span class="pin__count">{{ views.length }} 张</span>
      <span class="pin__hint">跟随顶部粒度与口径刷新</span>
    </header>

    <div class="pin__grid">
      <article
        v-for="(view, i) in views" :key="view.widget.id" class="pin__item"
        :data-pinned-card="view.widget.id"
      >
        <AnalyticsCard
          :chart-key="view.widget.id" :title="view.widget.title || '已固定分析'"
          :meta="metaOf(view)" :loading="loading" :empty="isEmpty(view)" :height="190"
        >
          <template #actions>
            <div class="pin__ops">
              <t-button
                size="small" variant="text" :disabled="i === 0" :data-pinned-up="view.widget.id"
                title="上移" @click="emit('move', view.widget.id, -1)"
              >
                <template #icon><t-icon name="arrow-up" size="14px" /></template>
              </t-button>
              <t-button
                size="small" variant="text" :disabled="i === views.length - 1"
                :data-pinned-down="view.widget.id" title="下移"
                @click="emit('move', view.widget.id, 1)"
              >
                <template #icon><t-icon name="arrow-down" size="14px" /></template>
              </t-button>
              <t-button
                size="small" variant="text" :data-pinned-remove="view.widget.id" title="取消固定"
                @click="emit('remove', view.widget.id)"
              >取消固定</t-button>
            </div>
          </template>

          <AnalyticsWidgetHost
            :widget="view.widget" :data="asData(view)"
            :show-prev-year="showPrevYear" :hover-index="hoverIndex"
            :right-metric="rightMetricOf(view)"
            @hover="(idx) => emit('hover', idx)" @leave="emit('leave')"
            @open-row="(row: AnalyticsTableRow) => emit('open-row', row)"
            @select-row="(row: AnalyticsTableRow) => emit('select-category', row.label)"
            @open-detail="(rec: AnalyticsDrillRecord) => emit('open-detail', rec)"
          />
        </AnalyticsCard>
      </article>
    </div>
  </section>
</template>

<script setup lang="ts">
import type {
  AnalyticsDrillRecord,
  AnalyticsTableRow,
  AnalyticsWidgetData,
} from '@/api/invoice-analytics'
import type { AnalyticsWidgetView } from './useAnalyticsWorkspace'
import { isWidgetEmpty } from './widgetGuards'
import AnalyticsWidgetHost from './AnalyticsWidgetHost.vue'
import AnalyticsCard from './AnalyticsCard.vue'

withDefaults(defineProps<{
  views: AnalyticsWidgetView[]
  loading?: boolean
  showPrevYear?: boolean
  hoverIndex?: number
}>(), {
  loading: false,
  showPrevYear: true,
  hoverIndex: -1,
})

const emit = defineEmits<{
  (e: 'hover', index: number): void
  (e: 'leave'): void
  (e: 'move', id: string, dir: -1 | 1): void
  (e: 'remove', id: string): void
  (e: 'open-row', row: AnalyticsTableRow): void
  (e: 'select-category', name: string): void
  (e: 'open-detail', record: AnalyticsDrillRecord): void
}>()

/** 缺失数据时给空结构，保持积木挂载（ECharts 实例不能因空数据被卸载）。 */
function asData(view: AnalyticsWidgetView): AnalyticsWidgetData {
  return view.data || { id: view.widget.id, type: view.widget.type }
}

function isEmpty(view: AnalyticsWidgetView): boolean {
  return isWidgetEmpty(view.widget, view.data)
}

/**
 * 前 5 名集中度（%）：优先后端 cr5_ratio，构成积木按 breakdown 自算。
 * 与 `BlueprintRenderer.top5Share` 同一判据，保证主画布与固定卡片口径一致。
 */
function top5Share(view: AnalyticsWidgetView): number | null {
  const cr5 = Number(view.data?.cr5_ratio)
  if (Number.isFinite(cr5) && cr5 > 0) return cr5
  const items = view.data?.breakdown || view.data?.rank_items || []
  if (items.length < 2) return null
  const amounts = items.map((it) => Number(it.amount) || 0)
  const total = amounts.reduce((s, v) => s + v, 0)
  if (total <= 0) return null
  return ((amounts.slice(0, 5).reduce((s, v) => s + v, 0)) / total) * 100
}

/** 说明行：集中度写「前5占 x%」，其余给单位（不出现 CR5 / 来源徽标）。 */
function metaOf(view: AnalyticsWidgetView): string {
  if (view.widget.type === 'dimension_rank' || view.widget.type === 'breakdown_donut') {
    const share = top5Share(view)
    if (share !== null) return `前5占 ${share.toFixed(1)}%`
    return '元'
  }
  return '元'
}

function rightMetricOf(view: AnalyticsWidgetView): 'quantity' | 'avg_unit_price' | 'count' {
  const m = view.widget.dual_axis?.right_metric
  if (m === 'avg_unit_price' || m === 'count') return m
  return 'quantity'
}
</script>

<style scoped>
.pin { display: flex; flex-direction: column; gap: 8px; }
.pin__head { display: flex; align-items: baseline; gap: 8px; }
.pin__title { margin: 0; font-size: 13px; font-weight: 500; color: var(--td-text-color-primary); }
.pin__count { font-size: 11px; color: var(--td-text-color-secondary); font-variant-numeric: tabular-nums; }
.pin__hint { font-size: 11px; color: var(--td-text-color-placeholder); }
.pin__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  align-items: stretch;
}
.pin__item { min-width: 0; display: flex; }
.pin__item > :deep(.ac) { flex: 1; min-width: 0; }

/* 悬浮操作：默认透明，hover / 键盘聚焦才出现，避免按钮淹没图表 */
.pin__ops {
  display: flex;
  align-items: center;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.15s;
}
.pin__item:hover .pin__ops,
.pin__item:focus-within .pin__ops { opacity: 1; }

@media (max-width: 1100px) {
  .pin__grid { grid-template-columns: minmax(0, 1fr); }
}
</style>
