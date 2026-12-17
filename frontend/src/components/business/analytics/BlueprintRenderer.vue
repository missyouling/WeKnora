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
    <!--
      图表区（第 117-B7 轮）：主图与辅助图统一为 6:6 两列对称。

      为什么把联动表移出去：多列宽表要横着放 10+ 列（期间 + 每个分类的
      金额与占比 + 本期/同期/同比），在半栏里只能靠横向滚动看 ——
      真机上最右侧那几列直接被裁掉。现在表格独占一整行（12 列），
      其余图表按 6:6 排；图表数为奇数时**第一张**铺满整行：它是主图
      （趋势柱图），拉宽比把一张排行表拉宽自然，也不会留空洞。
    -->
    <div v-if="chartCards.length" class="bp__grid" data-blueprint-grid>
      <section
        v-for="card in chartCards" :key="card.view.widget.id"
        class="bp__cell" :class="{ 'is-full': card.full }"
        :data-blueprint-slot="card.view.widget.slot"
      >
        <AnalyticsCard
          :chart-key="card.view.widget.id" :title="cardTitle(card.view)"
          :meta="cardMeta(card.view)" :loading="loading"
          :empty="isEmpty(card.view)" :height="240"
        >
          <template #actions>
            <!--
              同比开关（第 117-B10 轮：从工具栏移入本卡右上角）。

              它只影响「这张图怎么读」（灰柱、对比表同期/同比列），
              不属于「查哪些数据」，放在筛选工具栏里语义错位；
              与 `数值` 并排后，读者在这一张卡上就能调完两种读法。
              仍绑定工作台全局 comparePrevYear，切换会联动下方表格。
            -->
            <label
              v-if="card.view.widget.type === 'period_compare'"
              class="bp__toggle" data-analytics-compare-toggle
              role="switch" :aria-checked="showPrevYear ? 'true' : 'false'"
              title="叠加去年同期数据"
            >
              <t-switch :value="showPrevYear" size="small" @change="onToggleCompare" />
              <span class="bp__toggle-label">同比</span>
            </label>
            <!--
              柱顶数值开关：分期柱图与双轴图都提供（第 117-B9 轮补齐双轴图）。
              ARIA：TDesign 的 t-switch 渲染成 div（非原生 input），
              读屏与自动化都读不到状态 —— 显式声明 role/aria-checked。
            -->
            <label
              v-if="card.view.widget.type === 'period_compare'"
              class="bp__toggle" data-analytics-value-toggle
              role="switch" :aria-checked="showValueLabel ? 'true' : 'false'"
              title="在柱顶显示金额数值"
            >
              <t-switch :value="showValueLabel" size="small" @change="onToggleValueLabel" />
              <span class="bp__toggle-label">数值</span>
            </label>
            <label
              v-else-if="card.view.widget.type === 'dual_axis_metric'"
              class="bp__toggle" data-analytics-dual-value-toggle
              role="switch" :aria-checked="showDualValueLabel ? 'true' : 'false'"
              title="在柱体与折线关键点显示数值"
            >
              <t-switch :value="showDualValueLabel" size="small" @change="onToggleDualValueLabel" />
              <span class="bp__toggle-label">数值</span>
            </label>
            <!--
              「不含电费」只在主图（含电费的视角）出现。

              第 117-B8 轮收紧：单分类视角（如 `cat:电费发票`）本身就只有电费，
              再给「不含电费」开关点下去等于把整张图清空 —— 纯误导。只有
              `module:all` 与 `card:invoice-card-energy` 这类多分类视角
              （props.category 为空）才显示。
            -->
            <label
              v-if="card.view === primary && excludeVisible"
              class="bp__exclude" data-analytics-exclude-toggle
            >
              <t-switch :value="excludeActive" size="small" @change="emit('toggle-exclude')" />
              <span class="bp__exclude-label">{{ excludeLabel }}</span>
            </label>
          </template>

          <PeriodCompareWidget
            v-if="card.view.widget.type === 'period_compare'"
            :widget-id="card.view.widget.id" :data="asPeriod(card.view)"
            :show-prev-year="showPrevYear" :hover-index="hoverIndex"
            :show-value-label="showValueLabel" :year="year"
            @hover="onHover" @leave="emit('leave')" @select="onSelectPeriod"
          />
          <DualAxisMetricWidget
            v-else-if="card.view.widget.type === 'dual_axis_metric'"
            :widget-id="card.view.widget.id" :data="asPeriod(card.view)"
            :right-metric="rightMetricOf(card.view)" :hover-index="hoverIndex"
            :show-value-label="showDualValueLabel" :category="scopeCategory" :year="year"
            @hover="onHover" @leave="emit('leave')"
          />
          <MultiSeriesTrendWidget
            v-else-if="card.view.widget.type === 'multi_series_trend'"
            :widget-id="card.view.widget.id" :data="asSeries(card.view)"
            :hover-index="hoverIndex" @hover="onHover" @leave="emit('leave')"
          />
          <DimensionRankWidget
            v-else-if="card.view.widget.type === 'dimension_rank'"
            :data="asRank(card.view)" @select="(i) => onRankSelect(card.view, i)"
          />
          <BreakdownDonutWidget
            v-else-if="card.view.widget.type === 'breakdown_donut'"
            :widget-id="card.view.widget.id" :data="asBreakdown(card.view)"
            @select="(i) => onRankSelect(card.view, i)"
          />
        </AnalyticsCard>
      </section>
    </div>

    <!--
      全宽宽表（12 列）+ 表格 ⇄ 环形双视图（第 117-B7 轮）。

      `分类占比` 环形图原本是独立卡片，但它与「分类对比」表表达的是同一份
      breakdown 数据（一份画成环、一份列成表）。两者并排时读者要在两张卡
      之间来回对；合并成一张卡右上角的双图标切换后，同一处可得两种看法，
      也省掉一张重复的卡片。

      默认「表格视图」：宽表信息密度更高，是主视图。
    -->
    <section v-if="tableNode" class="bp__wide" data-blueprint-slot="table_12">
      <!--
        宽表卡（第 117-B10 轮：高度自适应）。

        表格视图下 12 期 + 合计约 470px，固定 240px 会在卡片里再开一条内部
        滚动条；饼图视图仍需要确定画布高度（ECharts 要尺寸），因此
        `auto-height` 只在表格视图开启，切到饼图时回落 320px。
      -->
      <AnalyticsCard
        :chart-key="tableNode.widget.id" :title="wideTitle" :meta="wideMeta"
        :loading="loading" :empty="isEmpty(tableNode)"
        :auto-height="wideAutoHeight" :height="320"
      >
        <template #actions>
          <div v-if="donutNode && !singleSplitView" class="bp__seg" data-analytics-view-toggle>
            <button
              type="button" class="bp__seg-btn" :class="{ 'is-on': wideView === 'table' }"
              data-analytics-view-table title="表格视图" aria-label="表格视图"
              @click="setWideView('table')"
            >
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                <rect x="2" y="2.5" width="12" height="11" rx="1.5"
                  fill="none" stroke="currentColor" stroke-width="1.2" />
                <path d="M2 6h12M2 9.5h12M6 6v7.5"
                  fill="none" stroke="currentColor" stroke-width="1.2" />
              </svg>
            </button>
            <button
              type="button" class="bp__seg-btn" :class="{ 'is-on': wideView === 'donut' }"
              data-analytics-view-donut title="饼图视图" aria-label="饼图视图"
              @click="setWideView('donut')"
            >
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                <path d="M8 8V2.2A5.8 5.8 0 1 0 13.8 8H8Z"
                  fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
                <path d="M9.4 6.2a3 3 0 0 1 4.2 4.2L9.4 6.2Z"
                  fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
              </svg>
            </button>
          </div>
        </template>

        <div class="bp__wide-body">
          <!--
            单分类分期对比（第 117-B9 轮）：左「本期分期占比环形图」+ 右「紧凑分期对比表」。

            触发条件：单分类视角（scopeCategory 非空）+ 分期表（table_mode=period）
            且没有多分类 / 多车牌拆分列 —— 这类表原本只有 4 列却被拉满 1549px，
            右边一大片空白。拆成 42% / 58% 两栏后，左环回答「哪几个月占比大」，
            右表回答「每月多少钱、同比多少」，同一张卡里两种读法互相联动。
          -->
          <div v-if="singleSplitView" class="bp__split" data-analytics-single-split>
            <div class="bp__split-donut" data-analytics-single-donut>
              <!--
                左环（第 117-B10 轮）：`always-label` 常显全部非零月份引出标签。

                真机反馈：12 个非零月份里只有 5 个有标签（其余要靠逐个悬浮），
                而「哪几个月占比大」正是这张图唯一要回答的问题。
                现在所有非零扇区一次性引线标注；0 值月份不出标签（无占比意义）。
              -->
              <BreakdownDonutWidget
                :widget-id="`${tableNode.widget.id}_period_donut`"
                :data="periodDonutData" :show-legend="false" :always-label="true"
                :hover-index="splitHoverIndex"
                @hover="onSplitHover" @leave="onSplitLeave" @select="onSplitSelect"
              />
            </div>
            <div class="bp__split-table" data-analytics-single-table>
              <LinkedCompareTableWidget
                :data="asTable(tableNode)" mode="period" :show-ratio="true"
                :hover-index="splitHoverIndex" :dimension="tableNode.widget.dimension || ''"
                @hover="onSplitHover" @leave="onSplitLeave" @open-row="onOpenRow"
              />
            </div>
          </div>
          <template v-else>
            <LinkedCompareTableWidget
              v-if="wideView === 'table'"
              :data="asTable(tableNode)" :mode="tableModeOf(tableNode)" :hover-index="hoverIndex"
              :dimension="tableNode.widget.dimension || ''"
              @hover="onHover" @leave="emit('leave')" @open-row="onOpenRow"
            />
            <BreakdownDonutWidget
              v-else-if="donutNode" ref="wideDonutRef"
              :widget-id="donutNode.widget.id" :data="asBreakdown(donutNode)"
              @select="onDonutSelect"
            />
          </template>
        </div>
      </AnalyticsCard>
    </section>

    <!-- 蓝图为空（接口抖动且无聚合结果）：给一句可执行的说明，而不是空白 -->
    <div v-if="!chartCards.length && !tableNode" class="bp__empty" data-blueprint-empty>
      <t-icon name="chart" size="20px" />
      <span>{{ loading ? '正在生成该视角的分析蓝图…' : '当前视角暂无可渲染的分析积木' }}</span>
    </div>
  </div>
</template>



<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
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

const props = withDefaults(defineProps<{
  views: AnalyticsWidgetView[]
  loading?: boolean
  showPrevYear?: boolean
  hoverIndex?: number
  excludeOption?: ExcludeTopOption | null
  excludeActive?: boolean
  /** 当前粒度（主图标题随粒度变化）。 */
  granularity?: string
  /** 当前视角分类名（双轴图标题按计量语义映射）。 */
  category?: string
  /** 当前查询年份（Tooltip 标题「2026年6月」；第 117-B9 轮）。 */
  year?: number
  /** 当前视角是否「只有 1 个子分类」（决定是否隐藏单行分类对比表）。 */
  singleCategory?: boolean
}>(), {
  loading: false,
  showPrevYear: true,
  hoverIndex: -1,
  excludeOption: null,
  excludeActive: false,
  granularity: 'month',
  category: '',
  year: 0,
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
  /** 同比开关（第 117-B10 轮：开关在走势图卡片头，状态仍归工作台）。 */
  (e: 'toggle-compare', value: boolean): void
  (e: 'open-detail', record: AnalyticsDrillRecord): void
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
 * 这种视角下图表只剩主图与辅助图 —— 奇数张时主图自动铺满整行
 * （见 `chartCards` 的 is-full 规则）。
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

/**
 * 单分类分期对比 → 左饼图 + 右紧凑表（第 117-B9 轮）。
 *
 * 判据：当前视角是单分类（props.category 非空）+ 表为 period 模式 +
 * 没有动态拆分列（多分类 / 多车牌宽表继续独占 12 列 + 表格⇄饼图切换）。
 */
const singleSplitView = computed(() => {
  const t = table.value
  if (!t || !props.category) return false
  if (tableModeOf(t) !== 'period') return false
  return !(t.data?.breakdown_columns?.length)
})

/** 左环数据：由分期表行派生（名称=期间，金额=本期，占比按合计兜底）。 */
const periodDonutData = computed<{ breakdown?: AnalyticsRankItem[] }>(() => {
  const t = table.value
  if (!t) return { breakdown: [] }
  const rows = t.data?.table_rows || []
  const totalRaw = Number(t.data?.table_total?.current)
  const total = Number.isFinite(totalRaw) && totalRaw > 0
    ? totalRaw
    : rows.reduce((s, r) => s + (Number(r.current) || 0), 0)
  const breakdown: AnalyticsRankItem[] = rows.map((r) => {
    const amount = Number(r.current) || 0
    return {
      name: String(r.label || ''),
      amount,
      count: Number(r.count) || 0,
      ratio: total > 0 ? (amount / total) * 100 : 0,
      yoy_pct: r.yoy_pct ?? null,
      row_key: r.row_key,
    }
  })
  return { breakdown }
})

/** 左环 ↔ 右表本地联动高亮下标（-1=无）。 */
const splitHoverIndex = ref(-1)
function onSplitHover(i: number) {
  splitHoverIndex.value = i
}
function onSplitLeave() {
  splitHoverIndex.value = -1
}
function onSplitSelect(index: number) {
  const row = table.value?.data?.table_rows?.[index]
  if (row) onOpenRow(row)
}

const auxLeft = computed(
  () => usableViews.value.find((v) => v.widget.slot === 'aux_left_6') || null,
)
const auxRight = computed(
  () => usableViews.value.find((v) => v.widget.slot === 'aux_right_6') || null,
)

/**
 * 环形图（第 117-B7 轮：并入宽表卡）。
 *
 * 有宽表时它不再作为独立卡片渲染，而是作为宽表卡的「饼图视图」；
 * 没有宽表时退回普通图表卡（仍按 6:6 网格排）。
 */
const donutView = computed(
  () => usableViews.value.find((v) => v.widget.type === 'breakdown_donut') || null,
)
const donutNode = computed(() => (table.value ? donutView.value : null))

/** 图表卡清单：主图 + 未被合并的辅助图（顺序 = 主 → 左辅 → 右辅）。 */
const chartViews = computed<AnalyticsWidgetView[]>(() => {
  const out: AnalyticsWidgetView[] = []
  if (primary.value) out.push(primary.value)
  if (auxLeft.value && auxLeft.value !== donutNode.value) out.push(auxLeft.value)
  if (auxRight.value && auxRight.value !== donutNode.value) out.push(auxRight.value)
  return out
})

/**
 * 图表卡的「占满整行」标记：数量为奇数时**第一张**（主图）铺满 12 列。
 *
 * 为什么是第一张而不是最后一张：第一张是趋势柱图，拉宽后仍然好读；
 * 最后一张通常是排行 / 环图 —— 拉满 1500px 宽会显得稀薄。
 */
const chartCards = computed<{ view: AnalyticsWidgetView; full: boolean }[]>(() => {
  const list = chartViews.value
  const odd = list.length % 2 === 1
  return list.map((view, i) => ({ view, full: odd && i === 0 }))
})

/** 宽表卡当前视图：默认表格，可切到饼图。 */
const wideView = ref<'table' | 'donut'>('table')
const wideDonutRef = ref<{ resize?: () => void } | null>(null)

/** 换视角（views 换了引用）时回到默认表格视图，避免把上一视角的环图留下来。 */
watch(() => props.views, () => {
  wideView.value = 'table'
})

/**
 * 切换宽表卡视图。
 *
 * 切到饼图后立刻 `resize()`：饼图用 v-if 重新挂载，首帧容器尺寸未必触发
 * ResizeObserver（容器宽度没变），显式补一次重算保证首帧就是饱满尺寸。
 */
function setWideView(mode: 'table' | 'donut') {
  if (wideView.value === mode) return
  wideView.value = mode
  if (mode === 'donut') {
    void nextTick(() => wideDonutRef.value?.resize?.())
  }
}

/** 饼图扇区 / 行点击（与原先独立环形卡同一行为：分类切视角，其它穿透）。 */
function onDonutSelect(index: number) {
  const v = donutNode.value
  if (v) onRankSelect(v, index)
}

/** 卡片标题 / 说明：主图走上一轮的 primary* 逻辑，其余走 aux*。 */
function cardTitle(view: AnalyticsWidgetView): string {
  return view === primary.value ? primaryTitle.value : auxTitle(view)
}
function cardMeta(view: AnalyticsWidgetView): string {
  return view === primary.value ? primaryMeta.value : auxMeta(view)
}

/**
 * 宽表卡是否高度自适应（第 117-B10 轮）。
 *
 * 三种情况都自适应：
 *   · 单分类左饼右表（左右两栏都不应内部滚动）；
 *   · 表格视图（行数决定高度）；
 * 只有「饼图视图」需要固定高度给 ECharts 画布。
 */
const wideAutoHeight = computed(() => singleSplitView.value || wideView.value === 'table')

/** 宽表卡标题 / 说明：表格视图用表标题，饼图视图用环形标题。 */
const wideTitle = computed(() => {
  if (wideView.value === 'donut' && donutNode.value) return auxTitle(donutNode.value)
  return tableTitle.value
})
const wideMeta = computed(() => {
  if (wideView.value === 'donut' && donutNode.value) return auxMeta(donutNode.value)
  return tableMeta.value
})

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
  const base = props.showPrevYear ? '元 · 灰柱为去年同期' : '元'
  // 第 117-B12 轮：分析归属月统一按「所属期」（水电气默认为开票前一月），
  // 主图顶栏口径提示同步改为所属期措辞 —— 避免仍写「次月开票计入上月」，
  // 与用户手改所属期后的实际归属不一致。
  return utilityAccrualHint.value ? `${base} · 按所属期（水电气默认取开票前一月）` : base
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

/** 是否水/电/气费单分类视角（分析归属月回退 1 个月，第 117-B8 轮）。 */
const utilityAccrualHint = computed(() => /^(电费发票|水费发票|气费发票)$/.test(scopeCategory.value))

/** 「不含电费」开关是否显示：有多分类视角且后端下发了剔除项（第 117-B8 轮收紧）。 */
const excludeVisible = computed(() => !!props.excludeOption && !scopeCategory.value)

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
/**
 * 柱顶数值标签开关（第 117-B6 轮改为默认关闭）。
 *
 * 默认开的代价：12 个月 × 2 组柱 = 24 个数值标签挤在 240px 高的画布里，
 * 柱顶数字互相压字、且把「看趋势」变成了「读数字」——
 * 主图的第一职责是形状，具体数值在下方联动表里逐行可查。
 * 用户想看数字时点一下开关即可（状态在本次会话内保持）。
 */
const showValueLabel = ref(false)

/** 同比开关：上抛给工作台（它持有 comparePrevYear 并驱动重查）。 */
function onToggleCompare(v: any) {
  emit('toggle-compare', !!v)
}

function onToggleValueLabel(v: any) {
  showValueLabel.value = !!v
}

/** 双轴图「数值」开关（第 117-B9 轮，默认关闭）。 */
const showDualValueLabel = ref(false)

function onToggleDualValueLabel(v: any) {
  showDualValueLabel.value = !!v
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

/* 图表区：6 : 6 对称（与宽表卡同一左右边界，三线对齐） */
.bp__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  align-items: stretch;
}
.bp__cell { min-width: 0; display: flex; }
.bp__cell > :deep(.ac) { flex: 1; min-width: 0; }
/* 奇数张时第一张（主图）铺满整行 */
.bp__cell.is-full { grid-column: span 2; }

/* 全宽宽表（12 列）：独占一整行，与上下卡片左右边界一致 */
.bp__wide { min-width: 0; display: flex; }
.bp__wide > :deep(.ac) { flex: 1; min-width: 0; }
/*
  宽表卡内容区（第 117-B10 轮）。

  `height: 100%` 必须保留：饼图视图靠它把 320px 的卡片体传给 ECharts 画布。
  删掉后画布高度塌到 `min-height: 150px`，环半径按 150 算只剩 ~87px
  （真机：圆环缩成一个小圈，右侧列表却撑满整宽）。
  表格视图走 `auto-height`，父级 `.ac__slot` 是 auto，`height: 100%` 自然退化成
  auto，不会反过来限制表格撑开。
*/
.bp__wide-body { height: 100%; min-height: 0; }

/* 单分类分期对比：左饼图 42% + 右紧凑表 58%（第 117-B9 轮） */
/*
  单分类左饼右表（第 117-B10 轮：等高自适应）。

  右表 12 期 + 合计约 470px，左环跟着这一高度居中 —— 用 `align-items: stretch`
  让两栏等高，左环再在自身容器里垂直居中（环不会因为右边变高而贴顶）。
  两栏都不再内部滚动。
*/
.bp__split {
  display: grid;
  grid-template-columns: minmax(0, 42fr) minmax(0, 58fr);
  gap: 16px;
  align-items: stretch;
}
.bp__split-donut {
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 300px;
}
.bp__split-donut > :deep(.bd-widget) { width: 100%; height: 100%; }
.bp__split-table { min-width: 0; }

/* 表格 / 饼图双图标切换（第 117-B7 轮）：克制的小型分段控件，只放两个图标 */
.bp__seg {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  background: var(--td-bg-color-secondarycontainer);
  border-radius: var(--app-radius-sm);
}
.bp__seg-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 22px;
  padding: 0;
  color: var(--td-text-color-placeholder);
  background: transparent;
  border: 0;
  border-radius: var(--app-radius-xs);
  cursor: pointer;
  transition: color var(--app-motion-fast), background-color var(--app-motion-fast);
}
.bp__seg-btn:hover { color: var(--td-text-color-secondary); }
.bp__seg-btn.is-on {
  color: var(--td-brand-color);
  background: var(--td-bg-color-container);
}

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

/* 只有 <=1100px 才折行：1280 下仍然两列并排（这是几何断言的前提） */
@media (max-width: 1100px) {
  .bp__grid { grid-template-columns: minmax(0, 1fr); }
  .bp__cell.is-full { grid-column: span 1; }
  .bp__split { grid-template-columns: minmax(0, 1fr); }
}
</style>
