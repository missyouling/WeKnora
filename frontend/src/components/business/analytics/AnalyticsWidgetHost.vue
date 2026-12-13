<!--
  积木分发器（第 117-C 轮）。

  为什么单独抽出来：
    「AI 问数的临时卡片」「固定到视角的看板卡」「蓝图的辅助位」三处都要
    按 `widget.type` 渲染同一套 6 个积木。若各写一遍 v-if 链，
    任何一次新增类型或改事件签名都要改三处，必然漏。
    这里把「类型 → 组件 + 事件」收敛成唯一映射。

  只做分发，不持有状态：展开行、下钻缓存、hover 下标全部由工作台传入，
  保证「图表 ↔ 表格」联动始终只有一份真相。
-->
<template>
  <PeriodCompareWidget
    v-if="widget.type === 'period_compare'"
    :widget-id="widget.id" :data="data" :show-prev-year="showPrevYear" :hover-index="hoverIndex"
    @hover="(i) => emit('hover', i)" @leave="emit('leave')" @select="(i) => emit('select-index', i)"
  />
  <MultiSeriesTrendWidget
    v-else-if="widget.type === 'multi_series_trend'"
    :widget-id="widget.id" :data="data" :hover-index="hoverIndex"
    @hover="(i) => emit('hover', i)" @leave="emit('leave')"
  />
  <DualAxisMetricWidget
    v-else-if="widget.type === 'dual_axis_metric'"
    :widget-id="widget.id" :data="data" :right-metric="rightMetric" :hover-index="hoverIndex"
    @hover="(i) => emit('hover', i)" @leave="emit('leave')"
  />
  <DimensionRankWidget
    v-else-if="widget.type === 'dimension_rank'"
    :data="data" @select="(i) => emit('select-rank', i)"
  />
  <BreakdownDonutWidget
    v-else-if="widget.type === 'breakdown_donut'"
    :widget-id="widget.id" :data="data" @select="(i) => emit('select-rank', i)"
  />
  <LinkedCompareTableWidget
    v-else-if="widget.type === 'linked_compare_table'"
    :data="data" :mode="widget.table_mode || 'period'" :hover-index="hoverIndex"
    :expanded-row-key="expandedRowKey" :drill-records="drillRecords" :drill-loading="drillLoading"
    @hover="(i) => emit('hover', i)" @leave="emit('leave')"
    @toggle="(row) => emit('toggle-row', row)"
    @select="(row) => emit('select-row', row)"
    @open-detail="(rec) => emit('open-detail', rec)"
  />
</template>

<script setup lang="ts">
import type {
  AnalyticsDrillRecord,
  AnalyticsTableRow,
  AnalyticsWidgetData,
  BlueprintWidget,
} from '@/api/invoice-analytics'
import PeriodCompareWidget from './widgets/PeriodCompareWidget.vue'
import MultiSeriesTrendWidget from './widgets/MultiSeriesTrendWidget.vue'
import DualAxisMetricWidget from './widgets/DualAxisMetricWidget.vue'
import DimensionRankWidget from './widgets/DimensionRankWidget.vue'
import BreakdownDonutWidget from './widgets/BreakdownDonutWidget.vue'
import LinkedCompareTableWidget from './widgets/LinkedCompareTableWidget.vue'

withDefaults(defineProps<{
  widget: BlueprintWidget
  data: AnalyticsWidgetData
  showPrevYear?: boolean
  hoverIndex?: number
  rightMetric?: 'quantity' | 'avg_unit_price' | 'count'
  expandedRowKey?: string
  drillRecords?: AnalyticsDrillRecord[]
  drillLoading?: boolean
}>(), {
  showPrevYear: true,
  hoverIndex: -1,
  rightMetric: 'quantity',
  expandedRowKey: '',
  drillRecords: () => [],
  drillLoading: false,
})

const emit = defineEmits<{
  (e: 'hover', index: number): void
  (e: 'leave'): void
  /** 图表柱体/节点点击（按分期下标）。 */
  (e: 'select-index', index: number): void
  /** 排行/扇区点击（按排名下标）。 */
  (e: 'select-rank', index: number): void
  (e: 'select-row', row: AnalyticsTableRow): void
  (e: 'toggle-row', row: AnalyticsTableRow): void
  (e: 'open-detail', record: AnalyticsDrillRecord): void
}>()
</script>