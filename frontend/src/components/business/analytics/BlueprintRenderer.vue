<!--
  蓝图画布：按后端 `AnalyticsBlueprint` 渲染 12 列对称网格（第 117-B 轮）。

  ============================ 三条渲染铁律 ============================

  ① **4 种受控槽位，绝不出现 2:1 拼 1:1 的错位**：
       primary_12（通栏主图）→ table_12（通栏联动表）→ aux_left_6 + aux_right_6。
     两个辅助位都有时严格 50/50 且等高；只有一个时**铺满 12 列**，
     不留空洞占位（电话费视角只有一张辅助图，旧版会空出右半边）。

  ② **图表容器恒驻 DOM**：数据为空时传空结构而不是 `v-if` 掉组件 ——
     ECharts 实例绑在 DOM 上，节点一被移除就永久白屏（116.5 轮事故）。
     空态用 `StandardChartCard` 的覆盖式遮罩表达。

  ③ **交互全部向上抛**：hover / 展开 / 下钻 / 切视角都 emit 给工作台，
     积木本身不持有跨组件状态，保证「图表高亮 ↔ 表格高亮」只有一份真相。
-->
<template>
  <div class="bp" data-analytics-blueprint>
    <!-- ① 主图 -->
    <section v-if="primary" class="bp__cell bp__cell--12" data-blueprint-slot="primary_12">
      <StandardChartCard
        :chart-key="primary.widget.id" :title="primary.widget.title"
        :subtitle="primarySubtitle" :loading="loading" :empty="isEmpty(primary)" :height="320"
      >
        <template #actions>
          <label v-if="excludeOption" class="bp__exclude" data-analytics-exclude-toggle>
            <span class="bp__exclude-label">{{ excludeOption.label }}</span>
            <t-switch :value="excludeActive" size="small" @change="emit('toggle-exclude')" />
          </label>
        </template>
        <PeriodCompareWidget
          v-if="primary.widget.type === 'period_compare'"
          :widget-id="primary.widget.id" :data="asPeriod(primary)"
          :show-prev-year="showPrevYear" :hover-index="hoverIndex"
          @hover="onHover" @leave="emit('leave')" @select="onSelectPeriod"
        />
        <DualAxisMetricWidget
          v-else-if="primary.widget.type === 'dual_axis_metric'"
          :widget-id="primary.widget.id" :data="asPeriod(primary)"
          :right-metric="rightMetricOf(primary)" :hover-index="hoverIndex"
          @hover="onHover" @leave="emit('leave')"
        />
        <MultiSeriesTrendWidget
          v-else-if="primary.widget.type === 'multi_series_trend'"
          :widget-id="primary.widget.id" :data="asSeries(primary)" :hover-index="hoverIndex"
          @hover="onHover" @leave="emit('leave')"
        />
      </StandardChartCard>
    </section>

    <!-- ② 联动对比表 -->
    <section v-if="table" class="bp__cell bp__cell--12" data-blueprint-slot="table_12">
      <StandardChartCard
        :chart-key="table.widget.id" :title="table.widget.title || '分期对比表'"
        :subtitle="tableSubtitle" :loading="loading" :empty="isEmpty(table)" :height="380"
      >
        <LinkedCompareTableWidget
          :data="asTable(table)" :mode="tableModeOf(table)" :hover-index="hoverIndex"
          :expanded-row-key="expandedRowKey" :drill-records="drillRecords"
          :drill-loading="drillLoading"
          @hover="onHover" @leave="emit('leave')"
          @toggle="(row) => emit('toggle-row', row)"
          @select="(row) => emit('select-category', row.label)"
          @open-detail="(rec) => emit('open-detail', rec)"
        />
      </StandardChartCard>
    </section>

    <!-- ③ 对称辅助位（两个都有一律 6/6，只有一个则通栏） -->
    <section
      v-if="auxLeft" class="bp__cell" :class="auxRight ? 'bp__cell--6' : 'bp__cell--12'"
      data-blueprint-slot="aux_left_6"
    >
      <StandardChartCard
        :chart-key="auxLeft.widget.id" :title="auxLeft.widget.title || '辅助分析'"
        :subtitle="auxSubtitle" :loading="loading" :empty="isEmpty(auxLeft)" :height="300"
      >
        <DimensionRankWidget
          v-if="auxLeft.widget.type === 'dimension_rank'"
          :data="asRank(auxLeft)" @select="(i) => onRankSelect(auxLeft!, i)"
        />
        <BreakdownDonutWidget
          v-else-if="auxLeft.widget.type === 'breakdown_donut'"
          :widget-id="auxLeft.widget.id" :data="asBreakdown(auxLeft)"
          @select="(i) => onRankSelect(auxLeft!, i)"
        />
        <DualAxisMetricWidget
          v-else-if="auxLeft.widget.type === 'dual_axis_metric'"
          :widget-id="auxLeft.widget.id" :data="asPeriod(auxLeft)"
          :right-metric="rightMetricOf(auxLeft)" :hover-index="hoverIndex"
          @hover="onHover" @leave="emit('leave')"
        />
        <MultiSeriesTrendWidget
          v-else-if="auxLeft.widget.type === 'multi_series_trend'"
          :widget-id="auxLeft.widget.id" :data="asSeries(auxLeft)" :hover-index="hoverIndex"
          @hover="onHover" @leave="emit('leave')"
        />
        <PeriodCompareWidget
          v-else-if="auxLeft.widget.type === 'period_compare'"
          :widget-id="auxLeft.widget.id" :data="asPeriod(auxLeft)"
          :show-prev-year="showPrevYear" :hover-index="hoverIndex"
          @hover="onHover" @leave="emit('leave')" @select="onSelectPeriod"
        />
      </StandardChartCard>
    </section>

    <section
      v-if="auxRight" class="bp__cell" :class="auxLeft ? 'bp__cell--6' : 'bp__cell--12'"
      data-blueprint-slot="aux_right_6"
    >
      <StandardChartCard
        :chart-key="auxRight.widget.id" :title="auxRight.widget.title || '辅助分析'"
        :subtitle="auxSubtitle" :loading="loading" :empty="isEmpty(auxRight)" :height="300"
      >
        <DimensionRankWidget
          v-if="auxRight.widget.type === 'dimension_rank'"
          :data="asRank(auxRight)" @select="(i) => onRankSelect(auxRight!, i)"
        />
        <BreakdownDonutWidget
          v-else-if="auxRight.widget.type === 'breakdown_donut'"
          :widget-id="auxRight.widget.id" :data="asBreakdown(auxRight)"
          @select="(i) => onRankSelect(auxRight!, i)"
        />
        <MultiSeriesTrendWidget
          v-else-if="auxRight.widget.type === 'multi_series_trend'"
          :widget-id="auxRight.widget.id" :data="asSeries(auxRight)" :hover-index="hoverIndex"
          @hover="onHover" @leave="emit('leave')"
        />
        <DualAxisMetricWidget
          v-else-if="auxRight.widget.type === 'dual_axis_metric'"
          :widget-id="auxRight.widget.id" :data="asPeriod(auxRight)"
          :right-metric="rightMetricOf(auxRight)" :hover-index="hoverIndex"
          @hover="onHover" @leave="emit('leave')"
        />
        <PeriodCompareWidget
          v-else-if="auxRight.widget.type === 'period_compare'"
          :widget-id="auxRight.widget.id" :data="asPeriod(auxRight)"
          :show-prev-year="showPrevYear" :hover-index="hoverIndex"
          @hover="onHover" @leave="emit('leave')" @select="onSelectPeriod"
        />
      </StandardChartCard>
    </section>

    <!-- 区块 D：用户固定的分析卡（0 条时整块不渲染） -->
    <AnalyticsPinnedSection
      v-if="pinnedViews.length" class="bp__pinned" :views="pinnedViews"
      :loading="loading" :show-prev-year="showPrevYear" :hover-index="hoverIndex"
      :expanded-row-key="expandedRowKey" :drill-records="drillRecords"
      :drill-loading="drillLoading"
      @hover="onHover" @leave="emit('leave')"
      @move="onMovePin" @remove="onRemovePin"
      @toggle-row="onToggleRow" @select-category="onSelectCategory" @open-detail="onOpenDetailRow"
    />

    <!-- 蓝图为空（接口抖动且无聚合结果）：给一句可执行的说明，而不是空白 -->
    <div v-if="!primary && !table && !auxLeft && !auxRight" class="bp__empty" data-blueprint-empty>
      <t-icon name="chart" size="20px" />
      <span>{{ loading ? '正在生成该视角的分析蓝图…' : '当前视角暂无可渲染的分析积木' }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { StandardChartCard } from '@/components/business/standard'
import type {
  AnalyticsBlueprint,
  AnalyticsDrillRecord,
  AnalyticsRankItem,
  AnalyticsTableRow,
  AnalyticsWidgetData,
  ExcludeTopOption,
} from '@/api/invoice-analytics'
import type { AnalyticsWidgetView } from './useAnalyticsWorkspace'
import { isDeadRing, isWidgetEmpty } from './widgetGuards'
import PeriodCompareWidget from './widgets/PeriodCompareWidget.vue'
import MultiSeriesTrendWidget from './widgets/MultiSeriesTrendWidget.vue'
import DualAxisMetricWidget from './widgets/DualAxisMetricWidget.vue'
import DimensionRankWidget from './widgets/DimensionRankWidget.vue'
import BreakdownDonutWidget from './widgets/BreakdownDonutWidget.vue'
import LinkedCompareTableWidget from './widgets/LinkedCompareTableWidget.vue'
import AnalyticsPinnedSection from './AnalyticsPinnedSection.vue'

const props = withDefaults(defineProps<{
  views: AnalyticsWidgetView[]
  loading?: boolean
  showPrevYear?: boolean
  hoverIndex?: number
  expandedRowKey?: string
  drillRecords?: AnalyticsDrillRecord[]
  drillLoading?: boolean
  excludeOption?: ExcludeTopOption | null
  excludeActive?: boolean
  blueprint?: AnalyticsBlueprint | null
  /** 已固定分析卡（与蓝图积木共用同一份聚合数据）。 */
  pinnedViews?: AnalyticsWidgetView[]
}>(), {
  loading: false,
  showPrevYear: true,
  hoverIndex: -1,
  expandedRowKey: '',
  drillRecords: () => [],
  drillLoading: false,
  excludeOption: null,
  excludeActive: false,
  blueprint: null,
  pinnedViews: () => [],
})

const emit = defineEmits<{
  (e: 'hover', index: number): void
  (e: 'leave'): void
  (e: 'toggle-row', row: AnalyticsTableRow): void
  (e: 'select-category', name: string): void
  (e: 'drill-seller', name: string): void
  (e: 'toggle-exclude'): void
  (e: 'open-detail', record: AnalyticsDrillRecord): void
  (e: 'move-pin', id: string, dir: -1 | 1): void
  (e: 'remove-pin', id: string): void
}>()

/** 空结构常量：数据缺失时也保持组件挂载（ECharts 实例不能因 v-if 被销毁）。 */
const EMPTY_DATA: AnalyticsWidgetData = { id: '', type: 'period_compare' }

/**
 * 有效积木：剔除「单色死环」（判据见 widgetGuards.ts，三处区块共用一份）。
 *
 * 后端画像统计的是全库分类基数，单分类卡片仍可能拿到 1 个扇区的环形图；
 * 这里按实际数据兜底，不进入布局，省出的槽位让另一张辅助图铺满 12 列。
 */
const usableViews = computed(() =>
  props.views.filter((v) => !isDeadRing(v.widget, v.data)),
)

const primary = computed(
  () => usableViews.value.find((v) => v.widget.slot === 'primary_12') || null,
)
const table = computed(
  () => usableViews.value.find((v) => v.widget.type === 'linked_compare_table') || null,
)
const auxLeft = computed(
  () => usableViews.value.find((v) => v.widget.slot === 'aux_left_6') || null,
)
const auxRight = computed(
  () => usableViews.value.find((v) => v.widget.slot === 'aux_right_6') || null,
)

const primarySubtitle = computed(() => subtitleOf(primary.value))
const tableSubtitle = computed(() => {
  const mode = table.value ? tableModeOf(table.value) : 'period'
  return mode === 'category' ? '点分类行切换左侧视角' : '点行展开原始票据明细'
})
const auxSubtitle = computed(() => {
  const bp = props.blueprint
  if (!bp) return ''
  return `口径：${bp.source === 'ai' ? 'AI 规划' : bp.source === 'user' ? '人工微调' : '规则生成'}`
})

function subtitleOf(view: AnalyticsWidgetView | null): string {
  if (!view) return ''
  if (view.widget.type === 'dual_axis_metric') return '左轴金额 · 右轴用量/均价'
  if (view.widget.type === 'multi_series_trend') return '按占比取前若干个对象'
  return '今年实心柱 · 去年灰柱 · 虚折线为同比'
}

/** 统一取聚合数据（缺失时给空结构，保持挂载）。 */
function asPeriod(view: AnalyticsWidgetView): AnalyticsWidgetData {
  return view.data || { ...EMPTY_DATA, id: view.widget.id, type: view.widget.type }
}
function asSeries(view: AnalyticsWidgetView): AnalyticsWidgetData {
  return asPeriod(view)
}
function asRank(view: AnalyticsWidgetView): { rank_items?: AnalyticsRankItem[]; cr5_ratio?: number | null } {
  return view.data ? { rank_items: view.data.rank_items, cr5_ratio: view.data.cr5_ratio } : {}
}
function asBreakdown(view: AnalyticsWidgetView): { breakdown?: AnalyticsRankItem[] } {
  return view.data ? { breakdown: view.data.breakdown } : {}
}
function asTable(view: AnalyticsWidgetView): {
  table_rows?: AnalyticsTableRow[]
  table_total?: AnalyticsTableRow | null
} {
  return view.data ? { table_rows: view.data.table_rows, table_total: view.data.table_total } : {}
}

function tableModeOf(view: AnalyticsWidgetView): 'period' | 'category' | 'dimension_matrix' {
  return view.widget.table_mode || 'period'
}

function rightMetricOf(view: AnalyticsWidgetView): 'quantity' | 'avg_unit_price' | 'count' {
  const m = view.widget.dual_axis?.right_metric
  if (m === 'avg_unit_price' || m === 'count') return m
  return 'quantity'
}

/** 空态判定：与固定卡片、问数卡片共用同一份判据。 */
function isEmpty(view: AnalyticsWidgetView): boolean {
  return isWidgetEmpty(view.widget, view.data)
}

/** 固定卡片的顺序调整与移除（向上抛给工作台持久化）。 */
function onMovePin(id: string, dir: -1 | 1) {
  emit('move-pin', id, dir)
}

function onRemovePin(id: string) {
  emit('remove-pin', id)
}

function onToggleRow(row: AnalyticsTableRow) {
  emit('toggle-row', row)
}

function onSelectCategory(name: string) {
  emit('select-category', name)
}

function onOpenDetailRow(rec: AnalyticsDrillRecord) {
  emit('open-detail', rec)
}

function onHover(index: number) {
  emit('hover', index)
}

/** 主图柱体点击：把对应期间的表格行展开（1:1 对齐，下标即可）。 */
function onSelectPeriod(index: number) {
  const row = table.value?.data?.table_rows?.[index]
  if (row) emit('toggle-row', row)
}

/** 排行/扇区点击：分类维度切视角，其余维度直接穿透到业务列表。 */
function onRankSelect(view: AnalyticsWidgetView, index: number) {
  const dim = view.widget.dimension || 'seller_name'
  const items = view.data?.rank_items || view.data?.breakdown || []
  const item = items[index]
  if (!item) return
  if (dim === 'category') emit('select-category', item.name)
  else emit('drill-seller', item.name)
}
</script>

<style scoped>
.bp {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  gap: 16px;
  align-items: start;
}
.bp__cell { min-width: 0; display: flex; }
.bp__cell > :deep(.sa-chart-card) { flex: 1; min-width: 0; }
.bp__cell--12 { grid-column: span 12; }
.bp__pinned { grid-column: span 12; }
.bp__cell--6 { grid-column: span 6; }

.bp__exclude {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}
.bp__exclude-label {
  font-size: 12px;
  color: var(--td-text-color-secondary);
  white-space: nowrap;
}

.bp__empty {
  grid-column: span 12;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 200px;
  font-size: 13px;
  color: var(--td-text-color-placeholder);
  background: var(--td-bg-color-container);
  border: 1px solid var(--td-component-stroke);
  border-radius: var(--td-radius-medium, 10px);
}

@media (max-width: 1320px) {
  .bp { gap: 12px; }
  .bp__cell--6 { grid-column: span 12; }
}
</style>