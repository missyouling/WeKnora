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
  <template v-if="ready">
    <PeriodCompareWidget
      v-if="spec.type === 'period_compare'"
      :widget-id="spec.id" :data="payload" :show-prev-year="showPrevYear" :hover-index="hoverIndex"
      @hover="(i) => emit('hover', i)" @leave="emit('leave')" @select="(i) => emit('select-index', i)"
    />
    <MultiSeriesTrendWidget
      v-else-if="spec.type === 'multi_series_trend'"
      :widget-id="spec.id" :data="payload" :hover-index="hoverIndex"
      @hover="(i) => emit('hover', i)" @leave="emit('leave')"
    />
    <DualAxisMetricWidget
      v-else-if="spec.type === 'dual_axis_metric'"
      :widget-id="spec.id" :data="payload" :right-metric="rightMetric" :hover-index="hoverIndex"
      @hover="(i) => emit('hover', i)" @leave="emit('leave')"
    />
    <DimensionRankWidget
      v-else-if="spec.type === 'dimension_rank'"
      :data="payload" @select="(i) => emit('select-rank', i)"
    />
    <BreakdownDonutWidget
      v-else-if="spec.type === 'breakdown_donut'"
      :widget-id="spec.id" :data="payload" @select="(i) => emit('select-rank', i)"
    />
    <LinkedCompareTableWidget
      v-else-if="spec.type === 'linked_compare_table'"
      :data="payload" :mode="spec.table_mode || 'period'" :hover-index="hoverIndex"
      :dimension="spec.dimension || ''"
      @hover="(i: number) => emit('hover', i)" @leave="emit('leave')"
      @open-row="(row: AnalyticsTableRow) => emit('open-row', row)"
    />
  </template>
</template>

<script setup lang="ts">
import { computed } from 'vue'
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

const props = withDefaults(defineProps<{
  /**
   * 积木声明。
   *
   * 第 117-B4 轮起允许为 null：AI 问数被门禁拦截时后端返回 `supported=false`
   * 且 `widget_spec=null`。此时本组件不渲染任何图表（模板里已判空），
   * 由 `AnalyticsAiBar` 展示引导文案 —— 画一个空图框会被误读成「有数据没画出来」。
   */
  widget: BlueprintWidget | null
  data: AnalyticsWidgetData | null
  showPrevYear?: boolean
  hoverIndex?: number
  rightMetric?: 'quantity' | 'avg_unit_price' | 'count'
}>(), {
  showPrevYear: true,
  hoverIndex: -1,
  rightMetric: 'quantity',
})

const emit = defineEmits<{
  (e: 'hover', index: number): void
  (e: 'leave'): void
  /** 图表柱体/节点点击（按分期下标）。 */
  (e: 'select-index', index: number): void
  /** 排行/扇区点击（按排名下标）。 */
  (e: 'select-rank', index: number): void
  (e: 'select-row', row: AnalyticsTableRow): void
  /** 点表格行：分类模式切视角，其余模式由上层打开明细抽屉。 */
  (e: 'open-row', row: AnalyticsTableRow): void
  (e: 'open-detail', record: AnalyticsDrillRecord): void
}>()

/**
 * 可渲染判据：声明与数据都必须在。
 *
 * 两者缺一都不能画：没有声明不知道画什么类型；没有数据画出来是空轴
 * （ECharts 会画出坐标轴与图例，看起来像「金额全是 0」）。
 * 用 `v-if` 包住整条分发链，比在每个分支里判空更不容易漏。
 */
const ready = computed(() => !!props.widget && !!props.data)

/** 模板里用的非空别名（`ready` 为真时二者必然存在）。 */
const spec = computed<BlueprintWidget>(() => props.widget as BlueprintWidget)
const payload = computed<AnalyticsWidgetData>(() => props.data as AnalyticsWidgetData)
</script>
