<!--
  蓝图画布（第 117-B2 轮：主图 + 联动表 7:5 并排）。

  ============================ 三条渲染铁律 ============================

  ① **主图 + 联动表严格 6:6（50/50）、等高 300px、顶部对齐**：
     旧版是「主图通栏 + 表通栏」上下排，1500px 宽下主图被拉成扁平长条。
     并排后「趋势 ↔ 证据」在同一视线内；比例取 6:6 而不是 7:5，
     是为了与第 2 行次级洞察（同为 6:6）共用一条中缝 —— 上下三线笔直对齐。

  ② **图表容器恒驻 DOM**：数据为空时传空结构而不是 `v-if` 掉组件 ——
     ECharts 实例绑在 DOM 上，节点一被移除就永久白屏（116.5 轮事故）。
     空态用 `AnalyticsCard` 的覆盖式遮罩表达。

  ③ **交互全部向上抛**：hover / 点行 / 切视角都 emit 给工作台，
     积木本身不持有跨组件状态，保证「图表高亮 ↔ 表格高亮」只有一份真相。

  窄屏：<= 1100px 时主区与次级全部折成单列（1280 仍保持并排）。
-->
<template>
  <div class="bp" data-analytics-blueprint>
    <!-- ① 主分析区：主图 + 联动表并排，等高 -->
    <div v-if="primary || tableNode" class="bp__main" :class="{ 'is-single': !tableNode }">
      <section v-if="primary" class="bp__primary" data-blueprint-slot="primary_12">
        <AnalyticsCard
          :chart-key="primary.widget.id" :title="primaryTitle"
          :meta="primaryMeta" :loading="loading" :empty="isEmpty(primary)" :height="240"
        >
          <template #actions>
            <!-- 柱顶数值开关（第 117-B4 轮）：只在分期柱图上出现 -->
            <label
              v-if="primary.widget.type === 'period_compare'"
              class="bp__toggle" data-analytics-value-toggle
              title="在柱顶显示金额数值"
            >
              <t-switch :value="showValueLabel" size="small" @change="onToggleValueLabel" />
              <span class="bp__toggle-label">数值</span>
            </label>
            <label v-if="excludeOption" class="bp__exclude" data-analytics-exclude-toggle>
              <t-switch
                :value="excludeActive" size="small"
                @change="emit('toggle-exclude')"
              />
              <span class="bp__exclude-label">{{ excludeLabel }}</span>
            </label>
          </template>
          <PeriodCompareWidget
            v-if="primary.widget.type === 'period_compare'"
            :widget-id="primary.widget.id" :data="asPeriod(primary)"
            :show-prev-year="showPrevYear" :hover-index="hoverIndex"
            :show-value-label="showValueLabel"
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
          <DimensionRankWidget
            v-else-if="primary.widget.type === 'dimension_rank'"
            :data="asRank(primary)" @select="(i) => onRankSelect(primary!, i)"
          />
          <BreakdownDonutWidget
            v-else-if="primary.widget.type === 'breakdown_donut'"
            :widget-id="primary.widget.id" :data="asBreakdown(primary)"
            @select="(i) => onRankSelect(primary!, i)"
          />
        </AnalyticsCard>
      </section>

      <section v-if="tableNode" class="bp__table" data-blueprint-slot="table_12">
        <AnalyticsCard
          :chart-key="tableNode.widget.id" :title="tableTitle"
          :meta="tableMeta" :loading="loading" :empty="isEmpty(tableNode)" :height="240"
        >
          <LinkedCompareTableWidget
            :data="asTable(tableNode)" :mode="tableModeOf(tableNode)" :hover-index="hoverIndex"
            :dimension="tableNode.widget.dimension || ''"
            @hover="onHover" @leave="emit('leave')" @open-row="onOpenRow"
          />
        </AnalyticsCard>
      </section>
    </div>

    <!-- ② 次级洞察：对称 6 + 6（只在蓝图真有辅助积木时渲染） -->
    <div v-if="auxLeft || auxRight" class="bp__aux">
      <section
        v-if="auxLeft" class="bp__aux-cell" :class="{ 'is-full': !auxRight }"
        data-blueprint-slot="aux_left_6"
      >
        <AnalyticsCard
          :chart-key="auxLeft.widget.id" :title="auxTitle(auxLeft)"
          :meta="auxMeta(auxLeft)" :loading="loading" :empty="isEmpty(auxLeft)" :height="190"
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
        </AnalyticsCard>
      </section>

      <section
        v-if="auxRight" class="bp__aux-cell" :class="{ 'is-full': !auxLeft }"
        data-blueprint-slot="aux_right_6"
      >
        <AnalyticsCard
          :chart-key="auxRight.widget.id" :title="auxTitle(auxRight)"
          :meta="auxMeta(auxRight)" :loading="loading" :empty="isEmpty(auxRight)" :height="190"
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
        </AnalyticsCard>
      </section>
    </div>

    <!-- ③ 区块 D：用户固定的分析卡（0 条时整块不渲染） -->
    <AnalyticsPinnedSection
      v-if="pinnedViews.length" :views="pinnedViews"
      :loading="loading" :show-prev-year="showPrevYear" :hover-index="hoverIndex"
      :drill-loading="drillLoading"
      @hover="onHover" @leave="emit('leave')"
      @move="onMovePin" @remove="onRemovePin"
      @open-row="onOpenRow" @select-category="onSelectCategory" @open-detail="onOpenDetailRow"
    />

    <!-- 蓝图为空（接口抖动且无聚合结果）：给一句可执行的说明，而不是空白 -->
    <div v-if="!primary && !table && !auxLeft && !auxRight" class="bp__empty" data-blueprint-empty>
      <t-icon name="chart" size="20px" />
      <span>{{ loading ? '正在生成该视角的分析蓝图…' : '当前视角暂无可渲染的分析积木' }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import AnalyticsCard from './AnalyticsCard.vue'
import type {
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
  drillLoading?: boolean
  excludeOption?: ExcludeTopOption | null
  excludeActive?: boolean
  /** 已固定分析卡（与蓝图积木共用同一份聚合数据）。 */
  pinnedViews?: AnalyticsWidgetView[]
  /** 当前粒度（主图标题随粒度变化）。 */
  granularity?: string
  /** 当前视角分类名（双轴图标题按计量语义映射）。 */
  category?: string
  /** 当前视角是否「只有 1 个子分类」（决定是否隐藏单行分类对比表）。 */
  singleCategory?: boolean
}>(), {
  loading: false,
  showPrevYear: true,
  hoverIndex: -1,
  drillLoading: false,
  excludeOption: null,
  excludeActive: false,
  pinnedViews: () => [],
  granularity: 'month',
  category: '',
  singleCategory: false,
})

const emit = defineEmits<{
  (e: 'hover', index: number): void
  (e: 'leave'): void
  /** 点表格行：分类模式切视角，其余模式打开明细抽屉。 */
  (e: 'open-row', row: AnalyticsTableRow, mode: string): void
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
 * 这里按实际数据兜底，不进入布局，省出的槽位让另一张辅助图铺满。
 */
const usableViews = computed(() =>
  props.views.filter((v) => !isDeadRing(v.widget, v.data)),
)

const primary = computed(
  () => usableViews.value.find((v) => v.widget.slot === 'primary_12') || null,
)

/**
 * 联动表（第 117-B4 轮：单分类视角不渲染）。
 *
 * 单分类视角（例如「办公费」只有自己一个子分类）下，后端仍会下发一张
 * `table_mode=category` 的对比表 —— 但它只有 1 行数据 + 1 行合计，
 * 两行数字完全相同。它既不能做对比，又占掉主图右侧一半宽度。
 * 这种视角改为让主图铺满整行（`.bp__main.is-single`）。
 */
const table = computed(() => {
  const hit = usableViews.value.find((v) => v.widget.type === 'linked_compare_table') || null
  if (!hit) return null
  if (props.singleCategory && (hit.widget.table_mode || 'period') === 'category') {
    const rows = hit.data?.table_rows || []
    if (rows.length <= 1) return null
  }
  return hit
})
const tableNode = computed(() => table.value)
const auxLeft = computed(
  () => usableViews.value.find((v) => v.widget.slot === 'aux_left_6') || null,
)
const auxRight = computed(
  () => usableViews.value.find((v) => v.widget.slot === 'aux_right_6') || null,
)

// ---------------------------------------------------------------------------
// 卡片文案（全部走《极简中文文案词典》：主标题短、说明压同一行）
// ---------------------------------------------------------------------------

/**
 * 主图标题：随粒度变（月度 / 季度 / 半年度 / 年度）。
 *
 * 刻意**不用**蓝图下发的 title：后端给的是「全局总览分期支出与同比」这类
 * 把视角名 + 维度名 + 比较口径拼起来的长标题，同屏 4 张卡时会把卡片头撑爆，
 * 也与其它卡片的短名（供应商排行 / 分类占比）不成体系。
 * 视角名已经在第 1 行胶囊里高亮，标题不需要再说一遍。
 */
const primaryTitle = computed(() => {
  const view = primary.value
  if (!view) return ''
  switch (props.granularity) {
    case 'quarter':
      return '季度支出走势'
    case 'half_year':
      return '半年度走势'
    case 'year':
      return '年度支出走势'
    default:
      return '月度支出走势'
  }
})

/** 主图说明：单位 + 同比口径，压在同一行。 */
const primaryMeta = computed(() => {
  const view = primary.value
  if (!view) return '元'
  if (view.widget.type === 'dual_axis_metric') return `元 · 右轴${dualAxisUnit.value}`
  if (view.widget.type === 'multi_series_trend') return '元'
  return props.showPrevYear ? '元 · 灰柱为去年同期' : '元'
})

const tableTitle = computed(() => {
  const mode = table.value ? tableModeOf(table.value) : 'period'
  if (mode === 'category') return '分类对比'
  if (table.value?.widget.dimension && table.value.widget.dimension !== 'category') return '车牌对比'
  return '分期对比'
})

/** 表说明：把「点行会怎样」说清楚（但不再单独占一行副标题）。 */
const tableMeta = computed(() => {
  const mode = table.value ? tableModeOf(table.value) : 'period'
  return mode === 'category' ? '点行切分类' : '点行看明细'
})

/** 辅助卡标题：按类型给固定短名（不信任后端的长标题）。 */
function auxTitle(view: AnalyticsWidgetView): string {
  const dim = view.widget.dimension || ''
  if (view.widget.type === 'dimension_rank') {
    if (dim === 'seller_name') return '供应商排行'
    if (dim === 'plate_no') return '车牌排行'
    if (dim === 'tax_rate') return '税率排行'
    if (dim === 'category') return '分类排行'
    return '维度排行'
  }
  if (view.widget.type === 'breakdown_donut') {
    if (dim === 'seller_name') return '供应商占比'
    if (dim === 'tax_rate') return '税率分布'
    if (dim === 'plate_no') return '车牌占比'
    return '分类占比'
  }
  if (view.widget.type === 'dual_axis_metric') return dualAxisTitle.value
  if (view.widget.type === 'multi_series_trend') {
    return dim === 'plate_no' ? '车牌通行费' : '多对象走势'
  }
  if (view.widget.type === 'period_compare') return '分期走势'
  return view.widget.title || '辅助分析'
}

/**
 * 前 5 名集中度（%）。
 *
 * 优先用后端 `cr5_ratio`（排行积木有）；构成积木后端不返回该字段，
 * 这里按 breakdown 自算 —— 后端已按金额降序返回，前 5 之和 / 总和即可。
 * 这是**展示层聚合**，不改变任何账目口径（明细仍逐条来自库内聚合）。
 */
function top5Share(view: AnalyticsWidgetView): number | null {
  const cr5 = Number(view.data?.cr5_ratio)
  if (Number.isFinite(cr5) && cr5 > 0) return cr5
  const items = view.data?.breakdown || view.data?.rank_items || []
  if (items.length < 2) return null
  const amounts = items.map((it) => Number(it.amount) || 0)
  const total = amounts.reduce((s, v) => s + v, 0)
  if (total <= 0) return null
  const top5 = amounts.slice(0, 5).reduce((s, v) => s + v, 0)
  return (top5 / total) * 100
}

/** 当前视角的分类名（用于把「用量」映射成行业语义词）。 */
const scopeCategory = computed(() => props.category || '')

/**
 * 双轴图标题：按计量语义映射，绝不写死「电量与均价」。
 *
 * 旧版四张辅助卡统一叫「电量与均价」，于是在油费视角显示「电量」——
 * 油费根本没有电量。标题必须说该视角自己的计量对象。
 */
const dualAxisTitle = computed(() => {
  const c = scopeCategory.value
  if (/电费/.test(c)) return '电量与金额'
  if (/油费/.test(c)) return '油量与金额'
  if (/水费|气费/.test(c)) return '用量与金额'
  if (/快递|办公|电话|收据/.test(c)) return '数量与金额'
  // 整卡（能耗 / 其它票据 / 全局）：卡内混合多种计量，用中性词
  return '用量与金额'
})

/** 双轴右轴的单位语义（与标题同源）。 */
const dualAxisUnit = computed(() => {
  const c = scopeCategory.value
  if (/电费/.test(c)) return '用电量'
  if (/油费/.test(c)) return '加油量'
  if (/水费|气费/.test(c)) return '用量'
  if (/快递|办公|电话|收据/.test(c)) return '数量'
  return '用量'
})

/** 辅助卡说明：集中度写成「前5占 91.8%」（不出现 CR5）。 */
function auxMeta(view: AnalyticsWidgetView): string {
  if (view.widget.type === 'dimension_rank' || view.widget.type === 'breakdown_donut') {
    const share = top5Share(view)
    if (share !== null) return `前5占 ${share.toFixed(1)}%`
    return '元'
  }
  if (view.widget.type === 'dual_axis_metric') return `元 · 右轴${dualAxisUnit.value}`
  return '元'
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
/**
 * 联动表数据（第 117-B4 轮：必须带上动态列声明）。
 *
 * 曾经这里只挑 `table_rows` / `table_total` 两个字段，于是后端算好的
 * `breakdown_columns` 与 `period_columns` 在**这一层被丢掉** ——
 * 真机表现就是「后端明明返回了拆分列，前端表格还是 4 列」。
 * 现在整份 data 透传（表格组件自己按需取字段），新增列不会再被中间层吃掉。
 */
function asTable(view: AnalyticsWidgetView): AnalyticsWidgetData {
  return view.data || { ...EMPTY_DATA, id: view.widget.id, type: view.widget.type }
}

function tableModeOf(view: AnalyticsWidgetView): 'period' | 'category' | 'dimension_matrix' {
  return view.widget.table_mode || 'period'
}

function rightMetricOf(view: AnalyticsWidgetView): 'quantity' | 'avg_unit_price' | 'count' {
  const m = view.widget.dual_axis?.right_metric
  if (m === 'avg_unit_price' || m === 'count') return m
  return 'quantity'
}

/**
 * 剔除开关的可见文案：「不含电费」。
 *
 * 后端 `exclude_top_option.label` 是「剔除电费发票看日常」这类带解释的长句
 * （它是给 AI 蓝图看的描述，不是给卡片头看的按钮文案）。
 * 卡片头只有 28px 高、右侧还要放开关，必须压到 4~5 个字：
 * 取分类名去掉「发票」后缀，前缀「不含」。
 */
const excludeLabel = computed(() => {
  const opt = props.excludeOption
  if (!opt) return ''
  const raw = String(opt.category || opt.label || '').trim()
  const name = raw.replace(/发票$/, '')
  return name ? `不含${name}` : '不含'
})

/** 空态判定：与固定卡片、问数卡片共用同一份判据。 */
function isEmpty(view: AnalyticsWidgetView): boolean {
  return isWidgetEmpty(view.widget, view.data)
}

/**
 * 柱顶数值标签开关（第 117-B4 轮）。
 *
 * 状态放在本组件而不是工作台：它是**纯展示偏好**，不参与取数，
 * 也不需要跨视角持久化（切视角后仍保留当前开关，符合「用户刚设过的偏好」直觉）。
 */
const showValueLabel = ref(true)

function onToggleValueLabel(v: any) {
  showValueLabel.value = !!v
}

/** 固定卡片的顺序调整与移除（向上抛给工作台持久化）。 */
function onMovePin(id: string, dir: -1 | 1) {
  emit('move-pin', id, dir)
}

function onRemovePin(id: string) {
  emit('remove-pin', id)
}

function onOpenDetailRow(rec: AnalyticsDrillRecord) {
  emit('open-detail', rec)
}

function onSelectCategory(name: string) {
  emit('select-category', name)
}

function onHover(index: number) {
  emit('hover', index)
}

/** 点表格行：分类模式切视角，其余模式交给工作台打开明细抽屉。 */
function onOpenRow(row: AnalyticsTableRow) {
  const mode = table.value ? tableModeOf(table.value) : 'period'
  emit('open-row', row, mode)
}

/** 主图柱体点击：与表格行 1:1 对齐（同一分期下标）。 */
function onSelectPeriod(index: number) {
  const row = table.value?.data?.table_rows?.[index]
  if (row) onOpenRow(row)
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
  display: flex;
  flex-direction: column;
  gap: 12px;
}

/* 主分析区：6 : 6 严格对称（第 117-B3 轮由 7:5 改回 50/50）。
   为什么必须是 6:6 而不是 7:5：第 2 行次级洞察是 6:6，两行比例不同时
   中缝会错开 40~60px，视觉上像「两套网格硬拼在一起」。
   统一 50/50 后，上下两行的左边、中缝、右边三线笔直对齐。 */
.bp__main {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  align-items: stretch;
}
/* 无联动表时主图铺满整行（单分类视角 / 表被判定无对比价值） */
.bp__main.is-single { grid-template-columns: minmax(0, 1fr); }
.bp__primary,
.bp__table {
  min-width: 0;
  display: flex;
}
.bp__primary > :deep(.ac),
.bp__table > :deep(.ac) { flex: 1; min-width: 0; }

/* 次级洞察：对称 6 + 6；只有一个时铺满 */
.bp__aux {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  align-items: stretch;
}
.bp__aux-cell { min-width: 0; display: flex; }
.bp__aux-cell > :deep(.ac) { flex: 1; min-width: 0; }
.bp__aux-cell.is-full { grid-column: span 2; }

.bp__exclude {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
}
.bp__exclude-label {
  font-size: 12px;
  color: var(--td-text-color-secondary);
  white-space: nowrap;
}

/* 柱顶数值开关：与「不含电费」同款轻量形态，避免卡片头出现两种控件风格 */
.bp__toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
}
.bp__toggle-label {
  font-size: 12px;
  color: var(--td-text-color-secondary);
  white-space: nowrap;
}

.bp__empty {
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

/* 只有 <=1100px 才折行：1280 下 7:5 仍然并排（这是本轮几何断言的前提） */
@media (max-width: 1100px) {
  .bp__main { grid-template-columns: minmax(0, 1fr); }
  .bp__aux { grid-template-columns: minmax(0, 1fr); }
  .bp__aux-cell.is-full { grid-column: span 1; }
}
</style>
