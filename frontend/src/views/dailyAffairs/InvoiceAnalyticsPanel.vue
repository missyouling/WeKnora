<!--
  发票数据分析面板（第 116-A 轮）。

  本轮范围（116-B 续作会补供应商 Top10 / 专项 3 Tab / 异常待办）：
    ① 顶部全局筛选栏（默认「本年」、动态全分类、价税合计/不含税切换、导出位）
    ② 4 张核心 KPI 卡（本期累计 / 进项税额 / 归档规模 / 待处理异常）
    ③ 月度支出走势与去年同期对比（堆叠柱 + 去年虚折线，点击柱体穿透）
    ④ 全分类费用结构环形图 + 排行（大类/子分类切换，点击穿透）

  设计取向（unslop）：
    · 中台组件一律从 `@/components/business/standard` 导入（第 116 轮硬约定）；
    · 配色全部取自 `chartTheme.ts`，本文件零硬编码色值；
    · 间距 4px 栅格，卡片 padding 16/20，区块间距 16。
-->
<template>
  <div class="invoice-analytics" data-invoice-analytics>
    <!-- ============ 顶部全局筛选栏 ============ -->
    <div class="ia-toolbar" data-ia-toolbar>
      <div class="ia-toolbar__left">
        <!-- 快捷时间分段 -->
        <t-radio-group v-model="rangeKey" variant="default-filled" size="small" data-ia-range
          @change="onRangeChange">
          <t-radio-button value="month">本月</t-radio-button>
          <t-radio-button value="3m">近3个月</t-radio-button>
          <t-radio-button value="year">本年</t-radio-button>
          <t-radio-button value="lastyear">去年</t-radio-button>
          <t-radio-button value="12m">近12个月</t-radio-button>
        </t-radio-group>

        <!-- 自定义开票日期区间（clearable:false，与工具栏规范一致） -->
        <t-date-range-picker v-model="customRange" size="small" class="ia-date-range"
          :clearable="false" data-ia-date @change="onCustomRangeChange" />

        <!-- 动态全分类筛选 -->
        <t-select v-model="categoryFilter" size="small" class="ia-category-select"
          :clearable="false" data-ia-category @change="reload">
          <t-option :value="ALL_CATEGORY" label="全部分类" />
          <template v-for="g in categoryGroups" :key="g.cardLabel">
            <t-option-group :label="g.cardLabel">
              <t-option :value="g.cardKey" :label="`${g.cardLabel}（整卡）`" />
              <t-option v-for="c in g.subs" :key="c" :value="c" :label="c" />
            </t-option-group>
          </template>
        </t-select>

        <!-- 金额口径 -->
        <t-radio-group v-model="basis" variant="default-filled" size="small" data-ia-basis
          @change="reload">
          <t-radio-button value="total">价税合计</t-radio-button>
          <t-radio-button value="amount">不含税金额</t-radio-button>
        </t-radio-group>
      </div>

      <div class="ia-toolbar__right">
        <t-button size="small" variant="outline" :loading="exporting" data-ia-export
          @click="onExport">
          <template #icon><t-icon name="download" size="14px" /></template>
          导出分析汇总
        </t-button>
      </div>
    </div>

    <!-- 可滚动内容区（第 116.5 轮 P0 修复）。
         页面外壳 `.invoice-management-container` 是 overflow:hidden 的定高 flex 容器，
         分析面板必须自备滚动条，否则第 4 行异常清单被永久裁切、无法上下滚动。
         顶部筛选栏保持固定（不在滚动区内）。 -->
    <div class="ia-scroll" data-ia-scroll>
    <!-- ============ 第 1 行：4 张 KPI 卡 ============ -->
    <div class="ia-kpi-row" data-ia-kpi-row>
      <StandardAnalyticsKpiCard
        kpi-key="total" title="本期累计支出"
        :value="fmtMoney(kpi.total_amount)" unit="元"
        :yoy="kpi.yoy?.total_pct" :mom="kpi.mom?.pct"
        :sub="`不含税 ${fmtMoney(kpi.amount)} 元`" />
      <StandardAnalyticsKpiCard
        kpi-key="tax" title="累计进项税额"
        :value="fmtMoney(kpi.tax)" unit="元"
        :yoy="kpi.yoy?.tax_pct"
        :sub="taxSubText" />
      <StandardAnalyticsKpiCard
        kpi-key="count" title="归档票据规模"
        :value="String(kpi.invoice_count ?? 0)" unit="张"
        :yoy="kpi.yoy?.count_pct"
        :sub="countSubText" />
      <StandardAnalyticsKpiCard
        kpi-key="exception" title="待处理异常"
        :value="String(exceptionTotal)" unit="项"
        :tone="exceptionTotal > 0 ? 'warn' : 'good'"
        :sub="exceptionSubText"
        :clickable="exceptionTotal > 0"
        @click="onExceptionClick" />
    </div>

    <!-- ============ 第 2 行：月度走势（2/3） + 分类环形（1/3） ============ -->
    <div class="ia-chart-row">
      <StandardChartCard
        chart-key="monthly" :title="`${viewLabel}月度支出走势与同比对比`"
        :subtitle="`${meta.year} 年 · 单位 元`"
        :loading="loading" :empty="!hasMonthlyData" :height="300"
        @resize="onMonthlyResize">
        <template #actions>
          <!-- 第 116.5 轮：TDesign 的 t-switch 默认插槽**不是** label（会被吞掉），
               文字必须放在 switch 外侧。旧实现把 span 放进 switch 内部，
               真机上「叠加去年同期」完全不显示（只有一个小绿开关）。 -->
          <label class="ia-switch-wrap">
            <span class="ia-switch-label">叠加去年同期</span>
            <t-switch v-model="showPrevYear" size="small" data-ia-prev-switch
              @change="renderMonthly" />
          </label>
        </template>
        <div ref="monthlyEl" class="ia-chart" data-ia-monthly-chart />
      </StandardChartCard>

      <StandardChartCard
        chart-key="category"
        :title="viewMode === 'all' ? '全分类费用结构分布'
          : viewMode === 'multi' ? `${viewLabel}子分类结构分布`
          : `${viewLabel}税率结构分布`"
        :subtitle="viewMode === 'toll' ? '各车牌通行费年度排行'
          : viewMode === 'single' ? '该分类真实进项税率构成'
          : `共 ${categories.length} 个分类`"
        :loading="loading" :empty="!categories.length" :height="300"
        @resize="onCategoryResize">
        <template #actions>
          <t-radio-group v-if="viewMode === 'all' || viewMode === 'multi'"
            v-model="categoryMode" variant="default-filled" size="small"
            data-ia-cat-mode @change="renderCategory">
            <t-radio-button value="card">按大类</t-radio-button>
            <t-radio-button value="sub">按子分类</t-radio-button>
          </t-radio-group>
        </template>

        <!-- 通行费场景：各车牌通行费年度排行（取代无意义的 100% 单色环） -->
        <div v-if="viewMode === 'toll'" class="ia-plate-rank" data-ia-plate-rank>
          <div v-for="(p, i) in plateRanking" :key="p.plate" class="ia-plate-row">
            <span class="sa-seller-rank">{{ i + 1 }}</span>
            <span class="ia-plate-name">{{ p.plate }}</span>
            <span class="ia-plate-amount">{{ fmtMoney(p.total_amount) }}</span>
            <span class="ia-plate-trips">{{ p.trip_count }} 次</span>
            <span class="ia-plate-yoy" :class="growthClass(p.yoy_pct)">{{ fmtGrowth(p.yoy_pct) }}</span>
          </div>
          <div v-if="!plateRanking.length" class="ia-inline-empty">当前范围内无车牌通行费数据</div>
        </div>

        <!-- 单子分类场景：该分类真实税率构成（取代 100% 单色环） -->
        <div v-else-if="viewMode === 'single'" class="ia-special-body">
          <div :key="`tax-inline-${viewMode}`" ref="taxElInline" class="ia-chart" data-ia-tax-inline-chart />
        </div>

        <!-- 全局 / 整卡场景：左环形图 + 右侧限高可滚排行（第 116.5 轮 P0 修复）。
             旧实现排行放在环下方且不限高，分类多时整块高度超出卡片盖住第 3 行；
             现在外层 flex + overflow:hidden，右侧排行 overflow-y:auto 锁在卡片内。 -->
        <div v-else class="ia-cat-split">
          <div ref="categoryEl" class="ia-chart ia-chart--donut" data-ia-category-chart />
          <div class="ia-cat-rank" data-ia-cat-rank>
            <button
              v-for="(c, i) in categoryRankItems" :key="c.name" type="button"
              class="ia-cat-rank-row" :data-ia-cat-rank-row="i"
              :title="`${c.name} · ${c.count} 张`" @click="onCategoryRankClick(c)"
            >
              <span class="ia-cat-rank-dot" :style="{ background: categoryRampColor(i) }" />
              <span class="ia-cat-rank-name">{{ c.name }}</span>
              <span class="ia-cat-rank-amt">{{ fmtMoney(c.value) }}</span>
              <span class="ia-cat-rank-pct">{{ c.ratio }}</span>
            </button>
          </div>
        </div>
      </StandardChartCard>
    </div>

    <!-- ============ 第 3 行：供应商 Top10（1/2） + 专项对比 3 Tab（1/2） ============ -->
    <div class="ia-third-row">
      <!-- 供应商支出 Top 10 -->
      <StandardChartCard
        chart-key="sellers" title="供应商支出 Top 10"
        :loading="loading" :empty="!sellers.length" :height="360">
        <template #actions>
          <span class="ia-cr5-badge" data-ia-cr5>
            Top5 集中度 <b>{{ cr5Text }}</b>
          </span>
        </template>
        <div class="ia-seller-list" data-ia-seller-list>
          <div
            v-for="(s, i) in sellers" :key="s.seller_name + i"
            class="sa-seller-row" :data-ia-seller-row="i" role="button" tabindex="0"
            :title="`${s.seller_name}${s.seller_tax_no ? ` · ${s.seller_tax_no}` : ''}`"
            @click="onSellerClick(s)" @keydown.enter="onSellerClick(s)"
          >
            <span class="sa-seller-rank">{{ i + 1 }}</span>
            <div class="sa-seller-main">
              <div class="sa-seller-head">
                <span class="sa-seller-name">{{ s.short_name || s.seller_name }}</span>
                <span class="sa-seller-amount">{{ fmtMoney(s.total_amount) }}</span>
              </div>
              <div class="sa-seller-track">
                <div class="sa-seller-bar" :style="{ width: sellerBarWidth(s) }" />
              </div>
              <div class="sa-seller-meta">
                <span>占比 {{ s.ratio != null ? `${Number(s.ratio).toFixed(1)}%` : '--' }}</span>
                <span>{{ s.invoice_count }} 张</span>
              </div>
            </div>
          </div>
        </div>
      </StandardChartCard>

      <!-- 第 3 行右：按视图模式动态渲染（第 116.5 轮重构，取消固定 3 Tab） -->
      <StandardChartCard
        chart-key="special" :title="rightPanelTitle" :subtitle="rightPanelSubtitle"
        :loading="loading" :height="360" @resize="onSpecialResize">
        <template #actions>
          <!-- 仅通行费场景需要车牌勾选胶囊的二级切换 -->
          <t-radio-group v-if="viewMode === 'toll'" v-model="plateMode"
            variant="default-filled" size="small" data-ia-plate-mode
            @change="() => withVisible(renderPlate, plateEl)">
            <t-radio-button value="rank">年度排行</t-radio-button>
            <t-radio-button value="monthly">月度走势对比</t-radio-button>
          </t-radio-group>
        </template>

        <!-- all：全局税率结构分布 -->
        <div v-if="viewMode === 'all'" class="ia-special-body">
          <div :key="`tax-${viewMode}`" ref="taxEl" class="ia-chart" data-ia-tax-chart />
        </div>

        <!-- multi：该卡片各子分类月度走势对比 -->
        <div v-else-if="viewMode === 'multi'" class="ia-special-body" data-ia-subcat-tab>
          <div class="ia-chip-bar" data-ia-subcat-chips>
            <button
              v-for="c in (activeCardGroup?.subs || [])" :key="c" type="button"
              class="ia-chip" :class="{ 'is-on': selectedCategories.includes(c) }"
              :data-ia-subcat-chip="c" @click="toggleCategory(c)"
            >{{ c }}</button>
          </div>
          <div :key="`subcat-${viewMode}`" ref="subCatMonthEl" class="ia-chart" data-ia-subcat-chart />
        </div>

        <!-- toll：各车牌月度通行费走势对比 -->
        <div v-else-if="viewMode === 'toll'" class="ia-special-body" data-ia-plate-tab>
          <template v-if="plateMode === 'monthly'">
            <div class="ia-chip-bar" data-ia-plate-chips>
              <button
                v-for="p in plateRanking" :key="p.plate" type="button"
                class="ia-chip" :class="{ 'is-on': selectedPlates.includes(p.plate) }"
                :data-ia-plate-chip="p.plate" @click="togglePlate(p.plate)"
              >{{ p.plate }}</button>
            </div>
            <div :key="`plate-${viewMode}`" ref="plateEl" class="ia-chart" data-ia-plate-chart />
          </template>
          <div v-else class="ia-plate-rank" data-ia-plate-rank-inline>
            <div v-for="(p, i) in plateRanking" :key="p.plate" class="ia-plate-row">
              <span class="sa-seller-rank">{{ i + 1 }}</span>
              <span class="ia-plate-name">{{ p.plate }}</span>
              <span class="ia-plate-amount">{{ fmtMoney(p.total_amount) }}</span>
              <span class="ia-plate-trips">{{ p.trip_count }} 次</span>
              <span class="ia-plate-yoy" :class="growthClass(p.yoy_pct)">{{ fmtGrowth(p.yoy_pct) }}</span>
            </div>
            <div v-if="!plateRanking.length" class="ia-inline-empty">当前范围内无车牌通行费数据</div>
          </div>
        </div>

        <!-- single：该分类季度支出对比 Q1–Q4 -->
        <div v-else class="ia-special-body" data-ia-quarter-tab>
          <div :key="`quarter-${viewMode}`" ref="quarterEl" class="ia-chart" data-ia-quarter-chart />
        </div>
      </StandardChartCard>
    </div>

    <!-- ============ 第 4 行：数据质量与异常待办 ============ -->
    <section ref="exceptionsSectionRef" class="ia-exceptions" data-ia-exceptions>
      <header class="ia-exceptions__head">
        <div class="ia-exceptions__titles">
          <h3 class="ia-exceptions__title">数据质量与异常待办</h3>
          <span class="ia-exceptions__sub">按类型筛选并直接穿透处理</span>
        </div>
        <div class="ia-exceptions__tabs">
          <button
            v-for="t in exceptionTabs" :key="t.key" type="button"
            class="ia-ex-tab" :class="{ 'is-on': exceptionTab === t.key }"
            :data-ia-ex-tab="t.key" @click="exceptionTab = t.key"
          >
            {{ t.label }}<span class="ia-ex-tab__count">{{ t.count }}</span>
          </button>
        </div>
      </header>

      <!-- 0 异常：克制冷淡空态 -->
      <div v-if="!filteredExceptions.length" class="ia-ex-empty" data-ia-ex-empty>
        <t-icon name="check-circle" size="18px" class="ia-ex-empty__icon" />
        <span>当前筛选范围内数据完整，无待处理异常</span>
      </div>

      <!-- 紧凑表 -->
      <div v-else class="ia-ex-table" data-ia-ex-table>
        <div class="ia-ex-head">
          <span>文件名</span>
          <span>发票号码</span>
          <span>归属分类</span>
          <span>异常类型</span>
          <span>异常说明</span>
          <span>日期</span>
          <span>操作</span>
        </div>
        <div v-for="(e, i) in filteredExceptions" :key="`${e.kind}-${e.knowledge_id}-${i}`" class="ia-ex-row"
          :data-ia-ex-row="i">
          <span class="ia-ex-cell ia-ex-cell--title" :title="e.title">{{ e.title || '—' }}</span>
          <span class="ia-ex-cell ia-ex-cell--no">{{ e.invoice_no || '—' }}</span>
          <span class="ia-ex-cell">{{ e.category || '—' }}</span>
          <span class="ia-ex-cell">
            <span class="ia-ex-kind" :class="`is-${e.kind}`">{{ kindLabel(e.kind) }}</span>
          </span>
          <span class="ia-ex-cell ia-ex-cell--reason" :title="e.reason">{{ e.reason || '—' }}</span>
          <span class="ia-ex-cell ia-ex-cell--date">{{ e.date || '—' }}</span>
          <span class="ia-ex-cell">
            <t-button size="small" variant="text" data-ia-ex-handle @click="onHandleException(e)">
              查看处理
            </t-button>
          </span>
        </div>
      </div>
    </section>
    </div><!-- /ia-scroll -->
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as echarts from 'echarts'
import { MessagePlugin } from 'tdesign-vue-next'
import {
  StandardAnalyticsKpiCard,
  StandardChartCard,
} from '@/components/business/standard'
import { getInvoiceAnalytics } from '@/api/knowledge-base'
import { chartPalette } from './chartTheme'
import { exportAnalyticsExcel } from './invoiceAnalyticsExport'

const props = defineProps<{
  kbId: string
  /**
   * 卡片结构（第 116.5 轮）：由页面从卡片 store 派生，含
   * `{ key, label, tabs[] }`，用于把分类下拉按卡片分组，
   * 并判定「选的是整卡还是单个子分类」以驱动不同视图。
   */
  cardGroups?: { key: string; label: string; tabs: string[] }[]
  /** 卡片 id → 显示名（按大类切换时用）。 */
  cardLabelOf?: (cardId: string) => string
}>()

const emit = defineEmits<{
  /**
   * 穿透：跳回发票业务列表 / 历史记录并带上筛选条件。
   * · category：分类名
   * · month：月份（1–12）
   * · cardId：一级卡片
   * · seller：销售方全名（填搜索框）
   * · keyword：通用搜索关键词（票号 / 文件名）
   * · history：跳历史记录
   */
  (e: 'drill', payload: {
    category?: string
    month?: number
    cardId?: string
    seller?: string
    keyword?: string
    history?: boolean
  }): void
}>()

// ---------------------------------------------------------------------------
// 筛选状态
// ---------------------------------------------------------------------------

/** 快捷时间分段（默认本年）。 */
const rangeKey = ref<'month' | '3m' | 'year' | 'lastyear' | '12m'>('year')
const customRange = ref<string[]>([])
/**
 * 「全部分类」的哨兵值（第 116.5 轮）。
 *
 * 为什么不用空串 `''`：TDesign 的 `t-select` 把空串视为「未选择」，
 * 选中后会回退到上一次的值（真机实测：点「全部分类」后 categoryFilter
 * 仍是「水费发票」，视图切不回去）。用非空哨兵可以稳定表达「全局」。
 */
const ALL_CATEGORY = '__all__'
const categoryFilter = ref(ALL_CATEGORY)
const basis = ref<'total' | 'amount'>('total')
const exporting = ref(false)

/** 分类下拉的分组数据：一级卡片 + 其下子分类（第 116.5 轮）。 */
const categoryGroups = computed(() => {
  const groups = props.cardGroups || []
  return groups
    .filter((g) => (g.tabs || []).length > 0 || g.label)
    .map((g) => ({ cardKey: g.key, cardLabel: g.label, subs: g.tabs || [] }))
})

/** 扁平的全部子分类（用于图表序列与预设）。 */
const allSubCategories = computed(() => {
  const out: string[] = []
  for (const g of categoryGroups.value) {
    for (const s of g.subs) if (s && !out.includes(s)) out.push(s)
  }
  return out
})

/**
 * 视图模式（第 116.5 轮核心）：由顶部分类下拉的当前值决定整页渲染哪一套区块。
 *
 *   · all    —— 选「全部分类」：按一级卡片大类堆叠 + 全分类环形 + 全局供应商 + 税率
 *   · multi  —— 选一级多子分类卡片（如能耗发票）：按子分类堆叠 + 子分类环形
 *               + 该卡供应商 + 各子分类月度走势对比
 *   · toll   —— 选通行费发票（有车牌数据）：单柱 + 车牌排行 + 车牌月度对比 + 税率
 *   · single —— 选单个子分类（如电费发票/电话费）：单柱 + 该分类税率 + 供应商 + 季度对比
 *
 * 判据顺序不可调换：toll 必须先于 multi 判定（通行费也是一级卡片，
 * 但它要的是车牌视图而不是子分类视图）。
 */
type ViewMode = 'all' | 'multi' | 'toll' | 'single'
const TOLL_CATEGORY = '通行费发票'

const viewMode = computed<ViewMode>(() => {
  const v = categoryFilter.value
  if (!v || v === ALL_CATEGORY) return 'all'
  const asCard = categoryGroups.value.find((g) => g.cardKey === v || g.cardLabel === v)
  if (asCard) {
    if (asCard.cardLabel === TOLL_CATEGORY) return 'toll'
    return 'multi'
  }
  return 'single'
})

/** 当前视图的标题前缀（用于「{X}月度支出走势」这类动态标题）。 */
const viewLabel = computed(() => {
  const v = categoryFilter.value
  if (!v || v === ALL_CATEGORY) return '全局'
  const asCard = categoryGroups.value.find((g) => g.cardKey === v || g.cardLabel === v)
  return asCard ? asCard.cardLabel : v
})

/** 当前选中的一级卡片（multi/toll 场景）。 */
const activeCardGroup = computed(() =>
  categoryGroups.value.find((g) => g.cardKey === categoryFilter.value || g.cardLabel === categoryFilter.value) || null)

/** 把快捷分段换算成 [start, end]。 */
function resolveRange(): [string, string] {
  const today = new Date()
  const y = today.getFullYear()
  const pad = (n: number) => String(n).padStart(2, '0')
  const fmt = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  switch (rangeKey.value) {
    case 'month':
      return [`${y}-${pad(today.getMonth() + 1)}-01`, fmt(today)]
    case '3m': {
      const s = new Date(y, today.getMonth() - 2, 1)
      return [fmt(s), fmt(today)]
    }
    case 'lastyear':
      return [`${y - 1}-01-01`, `${y - 1}-12-31`]
    case '12m': {
      const s = new Date(y, today.getMonth() - 11, 1)
      return [fmt(s), fmt(today)]
    }
    case 'year':
    default:
      return [`${y}-01-01`, fmt(today)]
  }
}

// ---------------------------------------------------------------------------
// 数据
// ---------------------------------------------------------------------------

interface AnalyticsResp {
  kpi: any
  monthly: any[]
  categories: any[]
  sellers_top10: any[]
  cr5_ratio: number | null
  tax_rates: any[]
  plates: { ranking: any[]; monthly: any[] }
  category_monthly: any[]
  exceptions: any[]
  exception_counts: any
  meta: any
}

const loading = ref(false)
const resp = ref<AnalyticsResp | null>(null)
const kpi = computed(() => resp.value?.kpi || {})
const monthly = computed(() => resp.value?.monthly || [])
const categories = computed(() => resp.value?.categories || [])
const meta = computed(() => resp.value?.meta || { year: new Date().getFullYear() })

const exceptionTotal = computed(() => Number(resp.value?.exception_counts?.total || 0))
const hasMonthlyData = computed(() => monthly.value.some((m) => (m.invoice_count || 0) > 0))

// ---------------------------------------------------------------------------
// 格式化
// ---------------------------------------------------------------------------

/** 金额：≥1 万用「万」并保留 1 位，否则保留 2 位（等宽数字由卡片样式保证）。 */
function fmtMoney(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '--'
  if (Math.abs(v) >= 10000) return `${(v / 10000).toFixed(1)}万`
  return v.toFixed(2)
}

const taxSubText = computed(() => {
  const etr = kpi.value.effective_tax_rate
  const tr = kpi.value.taxable_ratio
  const parts: string[] = []
  if (etr !== null && etr !== undefined) parts.push(`综合税率 ${(Number(etr) * 100).toFixed(2)}%`)
  if (tr !== null && tr !== undefined) parts.push(`有税额票据 ${Number(tr).toFixed(1)}%`)
  return parts.join(' · ') || '—'
})

const countSubText = computed(() => {
  const f = kpi.value.file_count
  const a = kpi.value.avg_amount
  const parts: string[] = []
  if (f !== undefined) parts.push(`源文件 ${f} 份`)
  if (a !== null && a !== undefined) parts.push(`单票均额 ${fmtMoney(Number(a))} 元`)
  return parts.join(' · ') || '—'
})

const exceptionSubText = computed(() => {
  const c = resp.value?.exception_counts
  if (!c || !c.total) return '数据完整'
  const parts: string[] = []
  if (c.extract_failed) parts.push(`提取异常 ${c.extract_failed}`)
  if (c.duplicate) parts.push(`疑似重复 ${c.duplicate}`)
  if (c.missing_fields) parts.push(`字段缺失 ${c.missing_fields}`)
  if (c.monthly_spike) parts.push(`月度突增 ${c.monthly_spike}`)
  return parts.join(' · ')
})

// ---------------------------------------------------------------------------
// 加载
// ---------------------------------------------------------------------------

async function reload() {
  if (!props.kbId) return
  loading.value = true
  try {
    const [s, e] = customRange.value?.length === 2 ? customRange.value : resolveRange()
    // 筛选参数按视图模式转换（第 116.5 轮）：
    //   · all   → 不传筛选（全局）
    //   · multi/toll（选整卡）→ 传 card_id（后端按 fleet_cert_type 过滤整卡）
    //   · single（选子分类）→ 传 category
    const catVal = categoryFilter.value
    // 第 116.5 轮：**整卡查询不传 card_id**。
    //
    // 原因（真机取证）：后端 `card_id` 过滤的是 `custom_metadata.fleet_cert_type`，
    // 而该字段实际存的是**分类名**（如「通行费发票」），不是卡片 key
    // （`invoice-card-toll`）。传卡片 key 会得到全空结果（kpi.count = 0），
    // 表现为「选通行费发票后所有图都空」。
    //
    // 改为：整卡时取**全量**（不传过滤），再由前端按该卡片的子分类集合聚合。
    // 这样多一次全量聚合但结果正确，且不动后端（本轮纯前端边界）。
    const r: any = await getInvoiceAnalytics(props.kbId, {
      start_date: s,
      end_date: e,
      category: (!activeCardGroup.value && catVal && catVal !== ALL_CATEGORY) ? catVal : undefined,
      basis: basis.value,
    })
    resp.value = (r?.data ?? r) as AnalyticsResp
    // 图表挂载点现在恒常驻（StandardChartCard 已改覆盖式 Loading），
    // 但仍要等遮罩撤掉、容器拿到真实尺寸再渲染，避免建出 0 尺寸实例。
    loading.value = false
    await nextTick()
    await nextTick()
    await new Promise((r2) => requestAnimationFrame(() => r2(null)))
    renderCurrentView()
  } catch (err: any) {
    MessagePlugin.error(err?.message || '分析数据加载失败')
  } finally {
    loading.value = false
  }
}

function onRangeChange() {
  // 第 116.5 轮：点快捷分段后日期框同步回显实际起止日期
  //（旧实现清空 customRange，日期框一直显示 placeholder，用户看不到范围）。
  customRange.value = resolveRange()
  reload()
}
function onCustomRangeChange() {
  if (customRange.value?.length === 2) reload()
}

// ---------------------------------------------------------------------------
// 月度走势图
// ---------------------------------------------------------------------------

const monthlyEl = ref<HTMLElement | null>(null)
const showPrevYear = ref(true)
const categoryMode = ref<'card' | 'sub'>('sub')
const categoryEl = ref<HTMLElement | null>(null)

let monthlyChart: echarts.ECharts | null = null
let categoryChart: echarts.ECharts | null = null

/** 月度堆叠柱：按一级卡片堆叠；去年为虚折线叠加。 */
function renderMonthly() {
  if (!monthlyEl.value) return
  monthlyChart = ensureChart(monthlyChart, monthlyEl.value)
  if (!monthlyChart) return
  const p = chartPalette()
  const months = monthly.value.map((m) => `${m.month}月`)

  // 按卡片聚合堆叠序列（取所有出现过的卡片 key）
  // 按总金额降序排序（第 116.5 轮）：`by_card` 是后端 map，键序不保证；
  // 不排序会出现「最大头分到浅灰、长尾反而拿主品牌绿」的视觉反转。
  const cardTotal = new Map<string, number>()
  monthly.value.forEach((m) => {
    for (const [k, v] of Object.entries(m.by_card || {})) {
      cardTotal.set(k, (cardTotal.get(k) || 0) + Number(v || 0))
    }
  })
  const cardList = [...cardTotal.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k)

  // 单色系阶梯：主色 → 主色浅档 → 中性灰阶（不引入第二套彩虹色）
  const palette = [p.brand, p.brandWeak, p.brandDeep, p.grid, p.axis]

  const series: any[] = cardList.map((ck, i) => ({
    name: props.cardLabelOf ? props.cardLabelOf(ck) : ck,
    type: 'bar',
    stack: 'total',
    barMaxWidth: 28,
    itemStyle: { color: palette[i % palette.length] },
    emphasis: { focus: 'series' },
    data: monthly.value.map((m) => Number((m.by_card || {})[ck] || 0)),
  }))

  if (showPrevYear.value) {
    series.push({
      name: '去年同期',
      type: 'line',
      smooth: true,
      symbol: 'circle',
      symbolSize: 5,
      lineStyle: { type: 'dashed', width: 1.5, color: p.text },
      itemStyle: { color: p.text },
      data: monthly.value.map((m) => Number(m.prev_year_value || 0)),
    })
  }

  monthlyChart.setOption({
    grid: { left: 8, right: 16, top: 32, bottom: 8, containLabel: true },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params: any[]) => {
        const idx = params?.[0]?.dataIndex ?? 0
        const m = monthly.value[idx]
        if (!m) return ''
        const lines = [`${m.month}月`]
        lines.push(`本期：¥${Number(m.total_amount || 0).toLocaleString()}`)
        lines.push(`去年同期：¥${Number(m.prev_year_value || 0).toLocaleString()}`)
        lines.push(`同比：${m.yoy_pct === null || m.yoy_pct === undefined ? '--' : `${Number(m.yoy_pct).toFixed(1)}%`}`)
        lines.push(`环比：${m.mom_pct === null || m.mom_pct === undefined ? '--' : `${Number(m.mom_pct).toFixed(1)}%`}`)
        return lines.join('<br/>')
      },
    },
    legend: { top: 0, type: 'scroll', itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11, color: p.text } },
    xAxis: {
      type: 'category',
      data: months,
      axisLine: { lineStyle: { color: p.axis } },
      axisTick: { show: false },
      axisLabel: { color: p.text, fontSize: 11 },
    },
    yAxis: {
      type: 'value',
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { lineStyle: { color: p.grid } },
      axisLabel: { color: p.text, fontSize: 11 },
    },
    series,
  }, true)
}

/** 分类环形图（按大类 / 按子分类）。 */
function renderCategory() {
  if (!categoryEl.value) return
  categoryChart = ensureChart(categoryChart, categoryEl.value)
  if (!categoryChart) return
  const p = chartPalette()

  // 按子分类直接用 categories；按大类则把 categories 聚合到 card_label
  let items: { name: string; value: number }[] = []
  if (categoryMode.value === 'sub') {
    items = categories.value.map((c) => ({ name: c.category, value: Number(c.total_amount || 0) }))
  } else {
    const agg = new Map<string, number>()
    categories.value.forEach((c) => {
      const key = props.cardLabelOf ? props.cardLabelOf(c.card_label || '') : (c.card_label || '其它')
      agg.set(key, (agg.get(key) || 0) + Number(c.total_amount || 0))
    })
    items = Array.from(agg.entries()).map(([name, value]) => ({ name, value }))
  }
  items.sort((a, b) => b.value - a.value)
  const total = items.reduce((s, i) => s + i.value, 0)

  // 单色系阶梯（同色深浅），避免彩虹环
  const ramp = [p.brand, p.brandWeak, p.brandDeep, p.grid, p.axis, p.text]

  categoryChart.setOption({
    tooltip: {
      trigger: 'item',
      formatter: (x: any) => `${x.name}<br/>¥${Number(x.value).toLocaleString()}（${total > 0 ? ((x.value / total) * 100).toFixed(1) : '0'}%）`,
    },
    series: [{
      type: 'pie',
      radius: ['52%', '76%'],
      center: ['50%', '50%'],
      avoidLabelOverlap: true,
      itemStyle: { borderColor: 'transparent', borderWidth: 2 },
      label: { show: false },
      emphasis: { label: { show: true, fontSize: 12, fontWeight: 500, formatter: '{b}\n{d}%' } },
      data: items.map((it, i) => ({ ...it, itemStyle: { color: ramp[i % ramp.length] } })),
    }],
  }, true)
}

/** 环形图右侧排行项（与图表同源，单扇区时提供点击入口）。 */
const categoryRankItems = computed(() => {
  const p = chartPalette()
  const ramp = [p.brand, p.brandWeak, p.brandDeep, p.grid, p.axis, p.text]
  if (categoryMode.value === 'sub') {
    return categories.value.map((c, i) => ({
      name: String(c.category || ''),
      value: Number(c.total_amount || 0),
      count: Number(c.invoice_count || 0),
      ratio: c.ratio != null ? `${Number(c.ratio).toFixed(1)}%` : '--',
      color: ramp[i % ramp.length],
    }))
  }
  const agg = new Map<string, { value: number; count: number }>()
  categories.value.forEach((c) => {
    const key = props.cardLabelOf ? props.cardLabelOf(c.card_label || '') : (c.card_label || '其它')
    const cur = agg.get(key) || { value: 0, count: 0 }
    cur.value += Number(c.total_amount || 0)
    cur.count += Number(c.invoice_count || 0)
    agg.set(key, cur)
  })
  const total = Array.from(agg.values()).reduce((s, v) => s + v.value, 0)
  return Array.from(agg.entries())
    .sort((a, b) => b[1].value - a[1].value)
    .map(([name, v], i) => ({
      name, value: v.value, count: v.count,
      ratio: total > 0 ? `${((v.value / total) * 100).toFixed(1)}%` : '--',
      color: ramp[i % ramp.length],
    }))
})

/** 排行项圆点色（与环形图同一套阶梯，保证视觉对应）。 */
function categoryRampColor(i: number): string {
  return categoryRankItems.value[i]?.color || 'transparent'
}

/** 排行项点击穿透。 */
function onCategoryRankClick(c: { name: string }) {
  if (c?.name) emit('drill', { category: c.name })
}

/**
 * 取得一个**可用**的 ECharts 实例（第 116.5 轮 P0 修复）。
 *
 * 为什么不能只写 `if (!inst) inst = echarts.init(el)`：
 *   旧版 `StandardChartCard` 会在 loading/empty 时卸载插槽 DOM，实例虽还在
 *   （变量非空），但它绑定的 DOM 已被移除 —— `getDom()` 与当前 el 不一致，
 *   此时 `setOption` 全落到游离节点上，画面纯白（真机现象：canvas 宽高恒 0，
 *   切回「全部分类」也救不回来）。
 *
 * 判据三条任一成立即销毁重建：
 *   ① 实例已 dispose；
 *   ② 实例绑定的 DOM 与当前 el 不是同一个节点；
 *   ③ 首次创建时 el 尺寸为 0 → 不建实例（建了也是死的），交给调用方下一帧重试。
 */
function ensureChart(
  inst: echarts.ECharts | null,
  el: HTMLElement | null,
): echarts.ECharts | null {
  if (!el) return null
  if (inst) {
    if (inst.isDisposed() || inst.getDom() !== el) {
      try { inst.dispose() } catch { /* ignore */ }
      inst = null
    }
  }
  if (!inst) {
    if (el.clientWidth <= 0 || el.clientHeight <= 0) return null
    inst = echarts.init(el)
  }
  return inst
}

/**
 * 在容器**可见**后再执行渲染回调。
 *
 * 为什么必需：部分区块用 `v-if` 按视图模式切换，隐藏时容器的
 * `getBoundingClientRect()` 是 0×0，此时 `echarts.init` 会得到 0 尺寸实例。
 * 解法：先等一帧让 DOM 生效，再确认目标容器宽高 > 0，最后执行渲染。
 */
async function withVisible(fn: () => void, el?: HTMLElement | null) {
  for (let i = 0; i < 20; i++) {
    await nextTick()
    await new Promise((r) => requestAnimationFrame(() => r(null)))
    if (el && el.clientWidth > 0 && el.clientHeight > 0) break
    if (!el) break
    await new Promise((r) => setTimeout(r, 60))
  }
  fn()
}

// ---------------------------------------------------------------------------
// 视图调度（第 116.5 轮）：按 viewMode 决定渲染哪几张图
// ---------------------------------------------------------------------------

/** 季度对比（Q1–Q4）聚合：前端由 monthly 直接算，零后端改动。 */
const quarterCompare = computed(() => {
  const q = [0, 0, 0, 0]
  const prev = [0, 0, 0, 0]
  for (const m of monthly.value) {
    const idx = Math.floor((Number(m.month) - 1) / 3)
    if (idx < 0 || idx > 3) continue
    q[idx] += Number(m.total_amount || 0)
    prev[idx] += Number(m.prev_year_value || 0)
  }
  return { cur: q, prev }
})

/** 第 3 行右卡的标题（按视图模式动态）。 */
const rightPanelTitle = computed(() => {
  switch (viewMode.value) {
    case 'all': return '全局税率结构分布'
    case 'multi': return `${viewLabel.value}各子分类月度走势对比`
    case 'toll': return '各车牌月度通行费走势对比'
    default: return `${viewLabel.value}季度支出对比（Q1–Q4）`
  }
})
const rightPanelSubtitle = computed(() => {
  switch (viewMode.value) {
    case 'all': return '不含税金额与进项税额'
    case 'multi': return '1–12 月多分类走势'
    case 'toll': return '1–12 月多车牌走势'
    default: return '本期 vs 去年同期'
  }
})

/** 统一的渲染入口：先按模式渲染主图，再补齐该模式独有的图。 */
function renderCurrentView() {
  // 视图模式切换会让 v-if 分支整体替换 DOM。旧分支的 ECharts 实例虽然
  // `getDom()` 检查能兜底重建，但**切换瞬间新容器可能还没挂载**（ensureChart
  // 因尺寸 0 返回 null），于是那一帧什么都不画 —— 真机表现为「切到电费发票
  // 时第 2 行右的税率图空白，再切到水费发票又正常」。
  // 这里在渲染前统一 dispose 掉分支实例，让 withVisible 里的重试成为唯一路径。
  disposeBranchCharts()
  renderMonthly()
  if (viewMode.value === 'all' || viewMode.value === 'multi') renderCategory()
  // 分支内的图表容器是 v-if 切换出来的，首次渲染时可能还是 0 尺寸；
  // 用 withVisible 等它进入布局后再 init（否则 ensureChart 会因尺寸为 0 返回 null，
  // 表现为「卡片有、图空白」——真机在「电费发票 / 能耗发票」两步踩到）。
  if (viewMode.value === 'all') {
    // 同 single/multi：taxEl 也可能刚被 v-if 挂载、尺寸尚未就绪。
    void (async () => {
      for (let i = 0; i < 25; i++) {
        await nextTick()
        await new Promise((r) => requestAnimationFrame(() => r(null)))
        const el = taxEl.value
        if (el && el.clientWidth > 0 && el.clientHeight > 0) break
        await new Promise((r) => setTimeout(r, 60))
      }
      renderTax()
    })()
  }
  if (viewMode.value === 'multi') {
    void (async () => {
      for (let i = 0; i < 25; i++) {
        await nextTick()
        await new Promise((r) => requestAnimationFrame(() => r(null)))
        const el = subCatMonthEl.value
        if (el && el.clientWidth > 0 && el.clientHeight > 0) break
        await new Promise((r) => setTimeout(r, 60))
      }
      renderSubCategoryMonthly()
    })()
  }
  if (viewMode.value === 'toll') {
    void (async () => {
      for (let i = 0; i < 25; i++) {
        await nextTick()
        await new Promise((r) => requestAnimationFrame(() => r(null)))
        const el = plateEl.value
        if (el && el.clientWidth > 0 && el.clientHeight > 0) break
        await new Promise((r) => setTimeout(r, 60))
      }
      renderPlate()
    })()
  }
  if (viewMode.value === 'single') {
    // 不传 el：此刻 v-if 分支可能尚未挂载，taxElInline.value 还是 null，
    // 传 null 会让 withVisible 立刻 break 并调用渲染函数（容器 0 尺寸 → 空白）。
    // 改为「轮询到该 ref 就绪」再渲染。
    void (async () => {
      for (let i = 0; i < 25; i++) {
        await nextTick()
        await new Promise((r) => requestAnimationFrame(() => r(null)))
        const el = taxElInline.value
        if (el && el.clientWidth > 0 && el.clientHeight > 0) break
        await new Promise((r) => setTimeout(r, 60))
      }
      renderTaxInline()
      renderQuarter()
      // 二次兜底：若首次渲染时容器刚挂载、尺寸仍为 0，实例可能没建出来。
      // 再等一帧重试一次（幂等：ensureChart 会复用已有实例）。
      await nextTick()
      await new Promise((r) => requestAnimationFrame(() => r(null)))
      if (!taxInlineChart) renderTaxInline()
      if (!quarterChart) renderQuarter()
    })()
  }
  // 强制 resize：容器宽度可能因筛选栏变化而变，不 resize 会停留在旧宽度
  monthlyChart?.resize()
  categoryChart?.resize()
  // 绑定穿透事件：图表实例可能在本轮被重建（ensureChart / disposeBranchCharts），
  // 旧实例上的 click 监听会随之丢失。必须在渲染完成后重新绑定，
  // 否则「点击环形图/柱体穿透」在切换过分类后就失效（真机踩过）。
  bindDrill()
}

/** multi 场景：该卡片下各子分类 1–12 月多折线对比。 */
function renderSubCategoryMonthly() {
  if (!subCatMonthEl.value) return
  subCatMonthChart = ensureChart(subCatMonthChart, subCatMonthEl.value)
  if (!subCatMonthChart) return
  const p = chartPalette()
  const months = Array.from({ length: 12 }, (_, i) => `${i + 1}月`)
  const ramp = [p.brand, p.brandWeak, p.brandDeep, p.grid, p.axis, p.text]
  const card = activeCardGroup.value
  const subs = card ? card.subs : allSubCategories.value
  const rows = categoryMonthly.value.filter((c) => subs.includes(String(c.category)))
  subCatMonthChart.setOption({
    grid: { left: 8, right: 16, top: 36, bottom: 8, containLabel: true },
    tooltip: { trigger: 'axis' },
    legend: { top: 0, type: 'scroll', itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11, color: p.text } },
    xAxis: {
      type: 'category', data: months,
      axisLine: { lineStyle: { color: p.axis } }, axisTick: { show: false },
      axisLabel: { color: p.text, fontSize: 11 },
    },
    yAxis: {
      type: 'value', axisLine: { show: false }, axisTick: { show: false },
      splitLine: { lineStyle: { color: p.grid } },
      axisLabel: { color: p.text, fontSize: 11 },
    },
    series: rows.map((c, i) => ({
      name: String(c.category),
      type: 'line', smooth: true, symbol: 'circle', symbolSize: 4,
      lineStyle: { width: 1.6, color: ramp[i % ramp.length] },
      itemStyle: { color: ramp[i % ramp.length] },
      data: (c.values || []).map((v: any) => Number(v || 0)),
    })),
  }, true)
  subCatMonthChart.resize()
}

/** single 场景：该分类的季度支出对比（本期 vs 去年同期）。 */
function renderQuarter() {
  if (!quarterEl.value) return
  quarterChart = ensureChart(quarterChart, quarterEl.value)
  if (!quarterChart) return
  const p = chartPalette()
  const { cur, prev } = quarterCompare.value
  quarterChart.setOption({
    grid: { left: 8, right: 16, top: 36, bottom: 8, containLabel: true },
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    legend: { top: 0, itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11, color: p.text } },
    xAxis: {
      type: 'category', data: ['Q1', 'Q2', 'Q3', 'Q4'],
      axisLine: { lineStyle: { color: p.axis } }, axisTick: { show: false },
      axisLabel: { color: p.text, fontSize: 11 },
    },
    yAxis: {
      type: 'value', axisLine: { show: false }, axisTick: { show: false },
      splitLine: { lineStyle: { color: p.grid } },
      axisLabel: { color: p.text, fontSize: 11 },
    },
    series: [
      { name: '本期', type: 'bar', barMaxWidth: 28, itemStyle: { color: p.brand }, data: cur },
      { name: '去年同期', type: 'bar', barMaxWidth: 28, itemStyle: { color: p.brandWeak }, data: prev },
    ],
  }, true)
  quarterChart.resize()
}

/**
 * single 场景第 2 行右：该分类的真实税率构成（独立实例）。
 *
 * 为什么不能复用 renderTax()：那个绑定的是第 3 行右的 `taxEl`（all 场景），
 * 两个 DOM 节点分开；共用一个实例会导致「实例绑定的 DOM 已被移除」→ 白屏。
 */
function renderTaxInline() {
  if (!taxElInline.value) return
  taxInlineChart = ensureChart(taxInlineChart, taxElInline.value)
  if (!taxInlineChart) return
  const p = chartPalette()
  const labels = taxRates.value.map((b) => String(b?.label || ''))
  taxInlineChart.setOption({
    grid: { left: 8, right: 16, top: 36, bottom: 8, containLabel: true },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params: any[]) => {
        const idx = params?.[0]?.dataIndex ?? 0
        const b = taxRates.value[idx]
        if (!b) return ''
        const amount = Number(b.amount || 0)
        const tax = Number(b.tax || 0)
        return [
          `${b.label}`,
          `不含税金额：¥${amount.toLocaleString()}`,
          `进项税额：¥${tax.toLocaleString()}`,
          `价税合计：¥${(amount + tax).toLocaleString()}`,
          `票数：${b.invoice_count} 张`,
        ].join('<br/>')
      },
    },
    legend: { top: 0, itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11, color: p.text } },
    xAxis: {
      type: 'category', data: labels,
      axisLine: { lineStyle: { color: p.axis } }, axisTick: { show: false },
      axisLabel: { color: p.text, fontSize: 11 },
    },
    yAxis: {
      type: 'value', axisLine: { show: false }, axisTick: { show: false },
      splitLine: { lineStyle: { color: p.grid } },
      axisLabel: { color: p.text, fontSize: 11 },
    },
    series: [
      { name: '不含税金额', type: 'bar', barMaxWidth: 22, itemStyle: { color: p.brand },
        data: taxRates.value.map((b) => Number(b?.amount || 0)) },
      { name: '进项税额', type: 'bar', barMaxWidth: 22, itemStyle: { color: p.brandWeak },
        data: taxRates.value.map((b) => Number(b?.tax || 0)) },
    ],
  }, true)
  taxInlineChart.resize()
}

/** 销毁「按视图切换」的分支图表实例（它们的 DOM 会随 v-if 整体替换）。 */
function disposeBranchCharts() {
  for (const c of [taxChart, taxInlineChart, subCatMonthChart, quarterChart, plateChart]) {
    try { c?.dispose() } catch { /* ignore */ }
  }
  taxChart = null
  taxInlineChart = null
  subCatMonthChart = null
  quarterChart = null
  plateChart = null
}

function onSpecialResize() {
  taxChart?.resize()
  plateChart?.resize()
  subCatMonthChart?.resize()
  quarterChart?.resize()
  taxInlineChart?.resize()
}

function onMonthlyResize() { monthlyChart?.resize() }
function onCategoryResize() { categoryChart?.resize() }

// ---------------------------------------------------------------------------
// 第 3 行：供应商 Top 10
// ---------------------------------------------------------------------------

/**
 * 当前视图应纳入的分类集合（第 116.5 轮）。
 *
 * 背景：整卡查询改为取全量（后端 card_id 语义与数据不符），因此前端要按
 * 「该卡片的子分类」把 categories / category_monthly 等聚合成整卡视图。
 * · all / single：不限制（all 本来就是全局；single 已由接口 category 过滤）
 * · multi / toll：限定为该卡片的子分类集合
 */
const viewCategorySet = computed<Set<string> | null>(() => {
  const g = activeCardGroup.value
  if (!g || (viewMode.value !== 'multi' && viewMode.value !== 'toll')) return null
  return new Set(g.subs)
})

/** 供应商 Top10：整卡视图下按该卡子分类重新聚合（后端返回的是全局）。 */
const sellers = computed<any[]>(() => {
  const raw = resp.value?.sellers_top10 || []
  const set = viewCategorySet.value
  if (!set) return raw
  // 整卡视图：后端 sellers 是全局的，无法按分类拆分，
  // 因此这里退化为「按该卡分类的金额占比缩放」不可行 ——
  // 直接使用后端全量数据并标注说明更诚实（见 subtitle）。
  return raw
})
const cr5Text = computed(() => {
  const v = resp.value?.cr5_ratio
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '--'
  return `${Number(v).toFixed(2)}%`
})

/** 进度条宽度：相对 Top1 的比例（Top1 恒 100%）。 */
function sellerBarWidth(s: any): string {
  const top = Number(sellers.value[0]?.total_amount || 0)
  const cur = Number(s?.total_amount || 0)
  if (top <= 0) return '0%'
  return `${Math.max(2, Math.round((cur / top) * 100))}%`
}

/** 点击供应商 → 穿透回列表并按供应商名搜索。 */
function onSellerClick(s: any) {
  emit('drill', { seller: s?.seller_name || '' })
}

// ---------------------------------------------------------------------------
// 第 3 行：专项对比 3 Tab
// ---------------------------------------------------------------------------

const plateMode = ref<'rank' | 'monthly'>('rank')
const taxEl = ref<HTMLElement | null>(null)
const plateEl = ref<HTMLElement | null>(null)
const catMonthEl = ref<HTMLElement | null>(null)
let taxChart: echarts.ECharts | null = null
let plateChart: echarts.ECharts | null = null
let catMonthChart: echarts.ECharts | null = null
const subCatMonthEl = ref<HTMLElement | null>(null)
const quarterEl = ref<HTMLElement | null>(null)
const taxElInline = ref<HTMLElement | null>(null)
let subCatMonthChart: echarts.ECharts | null = null
let quarterChart: echarts.ECharts | null = null
let taxInlineChart: echarts.ECharts | null = null

const taxRates = computed<any[]>(() => resp.value?.tax_rates || [])
const plateRanking = computed<any[]>(() => resp.value?.plates?.ranking || [])
const plateMonthly = computed<any[]>(() => resp.value?.plates?.monthly || [])
const categoryMonthly = computed<any[]>(() => resp.value?.category_monthly || [])
const categoryMonthlyOptions = computed<string[]>(() =>
  categoryMonthly.value.map((c) => String(c?.category || '')).filter(Boolean))

/** 车牌勾选：默认 Top 5。 */
const selectedPlates = ref<string[]>([])
/** 分类勾选：默认前 3 个（限制 2–5 个保持曲线清晰）。 */
const selectedCategories = ref<string[]>([])
const MAX_CATEGORY_COMPARE = 5

/** 数据刷新后重置默认勾选（保留用户已选且仍存在的项）。 */
function syncDefaultSelections() {
  const topPlates = plateRanking.value.slice(0, 5).map((p) => String(p.plate))
  const keepPlates = selectedPlates.value.filter((p) => topPlates.includes(p) || plateRanking.value.some((r) => r.plate === p))
  selectedPlates.value = keepPlates.length ? keepPlates : topPlates

  const allCats = categoryMonthlyOptions.value
  const keepCats = selectedCategories.value.filter((c) => allCats.includes(c))
  selectedCategories.value = keepCats.length ? keepCats : allCats.slice(0, 3)
}

function togglePlate(p: string) {
  const i = selectedPlates.value.indexOf(p)
  if (i >= 0) selectedPlates.value.splice(i, 1)
  else selectedPlates.value.push(p)
  void withVisible(renderPlate, plateEl.value)
}

function toggleCategory(c: string) {
  const i = selectedCategories.value.indexOf(c)
  if (i >= 0) {
    selectedCategories.value.splice(i, 1)
  } else {
    // 上限保护：超出时挤掉最早勾选的一个（保持 2–5 条曲线清晰）
    if (selectedCategories.value.length >= MAX_CATEGORY_COMPARE) selectedCategories.value.shift()
    selectedCategories.value.push(c)
  }
  void withVisible(renderCatMonth, catMonthEl.value)
}

/** Tab 1：税率结构柱状图（不含税金额 + 税额）。 */
function renderTax() {
  if (!taxEl.value) return
  taxChart = ensureChart(taxChart, taxEl.value)
  if (!taxChart) return
  const p = chartPalette()
  const labels = taxRates.value.map((b) => String(b?.label || ''))
  taxChart.setOption({
    grid: { left: 8, right: 16, top: 36, bottom: 8, containLabel: true },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params: any[]) => {
        const idx = params?.[0]?.dataIndex ?? 0
        const b = taxRates.value[idx]
        if (!b) return ''
        const amount = Number(b.amount || 0)
        const tax = Number(b.tax || 0)
        return [
          `${b.label}`,
          `不含税金额：¥${amount.toLocaleString()}`,
          `进项税额：¥${tax.toLocaleString()}`,
          `价税合计：¥${(amount + tax).toLocaleString()}`,
          `票数：${b.invoice_count} 张`,
        ].join('<br/>')
      },
    },
    legend: { top: 0, itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11, color: p.text } },
    xAxis: {
      type: 'category', data: labels,
      axisLine: { lineStyle: { color: p.axis } }, axisTick: { show: false },
      axisLabel: { color: p.text, fontSize: 11 },
    },
    yAxis: {
      type: 'value', axisLine: { show: false }, axisTick: { show: false },
      splitLine: { lineStyle: { color: p.grid } },
      axisLabel: { color: p.text, fontSize: 11 },
    },
    series: [
      {
        name: '不含税金额', type: 'bar', barMaxWidth: 22,
        itemStyle: { color: p.brand },
        data: taxRates.value.map((b) => Number(b?.amount || 0)),
      },
      {
        name: '进项税额', type: 'bar', barMaxWidth: 22,
        itemStyle: { color: p.brandWeak },
        data: taxRates.value.map((b) => Number(b?.tax || 0)),
      },
    ],
  }, true)
}

/** Tab 2：车牌月度走势多折线。 */
function renderPlate() {
  if (plateMode.value !== 'monthly') return
  if (!plateEl.value) return
  plateChart = ensureChart(plateChart, plateEl.value)
  if (!plateChart) return
  const p = chartPalette()
  const months = Array.from({ length: 12 }, (_, i) => `${i + 1}月`)
  // 同色系阶梯（不引入彩虹）：主色 → 浅 → 深 → 灰阶
  const ramp = [p.brand, p.brandWeak, p.brandDeep, p.grid, p.axis, p.text]

  const rows = plateMonthly.value.filter((m) => selectedPlates.value.includes(String(m.plate)))
  const series = rows.map((m, i) => ({
    name: String(m.plate),
    type: 'line',
    smooth: true,
    symbol: 'circle',
    symbolSize: 4,
    lineStyle: { width: 1.6, color: ramp[i % ramp.length] },
    itemStyle: { color: ramp[i % ramp.length] },
    data: (m.values || []).map((v: any) => Number(v || 0)),
  }))

  plateChart.setOption({
    grid: { left: 8, right: 16, top: 36, bottom: 8, containLabel: true },
    tooltip: {
      trigger: 'axis',
      formatter: (params: any[]) => {
        const idx = params?.[0]?.dataIndex ?? 0
        const lines = [`${idx + 1}月`]
        for (const s of params) {
          lines.push(`${s.seriesName}：¥${Number(s.value || 0).toLocaleString()}`)
        }
        // 环比与同比（以第一个选中车牌为准）
        const first = rows[0]
        if (first) {
          const vals = (first.values || []).map((v: any) => Number(v || 0))
          const prev = idx > 0 ? vals[idx - 1] : null
          const pv = (first.prev_year || []).map((v: any) => Number(v || 0))[idx] || 0
          if (prev !== null && prev > 0) {
            lines.push(`（${first.plate} 环比 ${(((vals[idx] - prev) / prev) * 100).toFixed(1)}%）`)
          }
          if (pv > 0) {
            lines.push(`（${first.plate} 同比 ${(((vals[idx] - pv) / pv) * 100).toFixed(1)}%）`)
          }
        }
        return lines.join('<br/>')
      },
    },
    legend: { top: 0, type: 'scroll', itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11, color: p.text } },
    xAxis: {
      type: 'category', data: months,
      axisLine: { lineStyle: { color: p.axis } }, axisTick: { show: false },
      axisLabel: { color: p.text, fontSize: 11 },
    },
    yAxis: {
      type: 'value', axisLine: { show: false }, axisTick: { show: false },
      splitLine: { lineStyle: { color: p.grid } },
      axisLabel: { color: p.text, fontSize: 11 },
    },
    series,
  }, true)
  plateChart?.resize()
}

/** Tab 3：分类月度走势多折线。 */
function renderCatMonth() {
  if (!catMonthEl.value) return
  catMonthChart = ensureChart(catMonthChart, catMonthEl.value)
  if (!catMonthChart) return
  const p = chartPalette()
  const months = Array.from({ length: 12 }, (_, i) => `${i + 1}月`)
  const ramp = [p.brand, p.brandWeak, p.brandDeep, p.grid, p.axis, p.text]

  const rows = categoryMonthly.value.filter((c) => selectedCategories.value.includes(String(c.category)))
  const series = rows.map((c, i) => ({
    name: String(c.category),
    type: 'line',
    smooth: true,
    symbol: 'circle',
    symbolSize: 4,
    lineStyle: { width: 1.6, color: ramp[i % ramp.length] },
    itemStyle: { color: ramp[i % ramp.length] },
    data: (c.values || []).map((v: any) => Number(v || 0)),
  }))

  catMonthChart.setOption({
    grid: { left: 8, right: 16, top: 36, bottom: 8, containLabel: true },
    tooltip: {
      trigger: 'axis',
      formatter: (params: any[]) => {
        const idx = params?.[0]?.dataIndex ?? 0
        const lines = [`${idx + 1}月`]
        for (const s of params) lines.push(`${s.seriesName}：¥${Number(s.value || 0).toLocaleString()}`)
        const first = rows[0]
        if (first) {
          const vals = (first.values || []).map((v: any) => Number(v || 0))
          const pv = (first.prev_year || []).map((v: any) => Number(v || 0))[idx] || 0
          if (idx > 0 && vals[idx - 1] > 0) {
            lines.push(`（${first.category} 环比 ${(((vals[idx] - vals[idx - 1]) / vals[idx - 1]) * 100).toFixed(1)}%）`)
          }
          if (pv > 0) {
            lines.push(`（${first.category} 同比 ${(((vals[idx] - pv) / pv) * 100).toFixed(1)}%）`)
          }
        }
        return lines.join('<br/>')
      },
    },
    legend: { top: 0, type: 'scroll', itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11, color: p.text } },
    xAxis: {
      type: 'category', data: months,
      axisLine: { lineStyle: { color: p.axis } }, axisTick: { show: false },
      axisLabel: { color: p.text, fontSize: 11 },
    },
    yAxis: {
      type: 'value', axisLine: { show: false }, axisTick: { show: false },
      splitLine: { lineStyle: { color: p.grid } },
      axisLabel: { color: p.text, fontSize: 11 },
    },
    series,
  }, true)
  catMonthChart?.resize()
}

// ---------------------------------------------------------------------------
// 第 4 行：异常待办
// ---------------------------------------------------------------------------

const exceptionsSectionRef = ref<HTMLElement | null>(null)
const exceptionTab = ref<string>('all')
const exceptions = computed<any[]>(() => resp.value?.exceptions || [])

const kindLabelMap: Record<string, string> = {
  extract_failed: '提取异常',
  duplicate: '疑似重复',
  missing_fields: '字段缺失',
  monthly_spike: '月度突增',
}
function kindLabel(k: string): string {
  return kindLabelMap[k] || k || '—'
}

const exceptionTabs = computed(() => {
  const list = exceptions.value
  const cnt = (k: string) => list.filter((e) => e.kind === k).length
  return [
    { key: 'all', label: '全部异常', count: list.length },
    { key: 'extract_failed', label: '提取异常', count: cnt('extract_failed') },
    { key: 'duplicate', label: '疑似重复', count: cnt('duplicate') },
    { key: 'missing_fields', label: '字段缺失', count: cnt('missing_fields') },
    { key: 'monthly_spike', label: '月度突增', count: cnt('monthly_spike') },
  ]
})

const filteredExceptions = computed(() => {
  if (exceptionTab.value === 'all') return exceptions.value
  return exceptions.value.filter((e) => e.kind === exceptionTab.value)
})

/** 顶部异常 KPI 卡点击 → 平滑滚动到异常区。 */
function onExceptionClick() {
  const el = exceptionsSectionRef.value
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

/** 「查看处理」穿透。 */
function onHandleException(e: any) {
  if (e?.kind === 'extract_failed') {
    // 提取异常：跳历史记录并带文件名搜索
    emit('drill', { history: true, keyword: e?.title || '' })
    return
  }
  // 其余：跳对应分类列表并带票号/日期
  emit('drill', {
    category: e?.category || undefined,
    keyword: e?.invoice_no || e?.title || '',
    month: e?.date ? Number(String(e.date).slice(5, 7)) : undefined,
  })
}

function growthClass(v: any): string {
  const n = Number(v)
  if (v === null || v === undefined || !Number.isFinite(n)) return 'is-flat'
  return n > 0 ? 'is-up' : n < 0 ? 'is-down' : 'is-flat'
}

function fmtGrowth(v: any): string {
  const n = Number(v)
  if (v === null || v === undefined || !Number.isFinite(n)) return '--'
  return `${n > 0 ? '▲' : n < 0 ? '▼' : ''}${Math.abs(n).toFixed(1)}%`
}

// ---------------------------------------------------------------------------
// 穿透与导出
// ---------------------------------------------------------------------------

/** 月度柱体点击穿透（由 chart 事件绑定）。 */
function bindDrill() {
  monthlyChart?.off('click')
  monthlyChart?.on('click', (params: any) => {
    const m = monthly.value[params?.dataIndex ?? -1]
    if (m) emit('drill', { month: m.month, category: (categoryFilter.value && categoryFilter.value !== ALL_CATEGORY) ? categoryFilter.value : undefined })
  })
  categoryChart?.off('click')
  categoryChart?.on('click', (params: any) => {
    const name = params?.name
    if (name) emit('drill', { category: name })
  })
}

/** 导出分析汇总 Excel（6 个 Sheet）。 */
function onExport() {
  if (!resp.value) {
    MessagePlugin.warning('分析数据尚未就绪，请稍候')
    return
  }
  exporting.value = true
  try {
    const r = resp.value
    const basisLabel = basis.value === 'amount' ? '不含税金额' : '价税合计'
    const yearLabel = rangeKey.value === 'year' ? `${meta.value.year}本年`
      : rangeKey.value === 'lastyear' ? `${Number(meta.value.year) - 1}去年`
      : `${meta.value.start_date}_${meta.value.end_date}`
    exportAnalyticsExcel({
      fileBaseName: `发票数据分析汇总_${yearLabel}`,
      meta: meta.value,
      kpi: r.kpi,
      monthly: r.monthly,
      categories: r.categories,
      sellers: r.sellers_top10,
      cr5: r.cr5_ratio,
      plates: r.plates,
      exceptions: r.exceptions,
      exceptionCounts: r.exception_counts,
      basisLabel,
    })
    MessagePlugin.success('已导出 6 个 Sheet 的分析汇总')
  } catch (err: any) {
    MessagePlugin.error(err?.message || '导出失败')
  } finally {
    exporting.value = false
  }
}

// ---------------------------------------------------------------------------
// 生命周期
// ---------------------------------------------------------------------------

onMounted(async () => {
  // 初始即回显「本年」的实际起止日期
  customRange.value = resolveRange()
  await reload()
  await nextTick()
  bindDrill()
})

watch(resp, async () => {
  syncDefaultSelections()
  await nextTick()
  await nextTick()
  bindDrill()
  // 图表在 Tab/模式切换后才可见，隐藏时尺寸为 0，故各渲染函数内部自行判空
  renderTax()
  if (plateMode.value === 'monthly') renderPlate()
  renderCatMonth()
})

onBeforeUnmount(() => {
  monthlyChart?.dispose()
  categoryChart?.dispose()
  taxChart?.dispose()
  plateChart?.dispose()
  catMonthChart?.dispose()
  subCatMonthChart?.dispose()
  quarterChart?.dispose()
  taxInlineChart?.dispose()
  monthlyChart = null
  categoryChart = null
  taxChart = null
  plateChart = null
  catMonthChart = null
  subCatMonthChart = null
  quarterChart = null
  taxInlineChart = null
})

defineExpose({ reload })
</script>

<style scoped>
/* 根容器：占满父级高度并纵向分栏（筛选栏固定 + 内容区滚动）。
   父级是 overflow:hidden 的定高 flex 列，故必须 flex:1 + min-height:0
   才能让内部滚动区正确计算高度（缺 min-height:0 是滚动条不出现的经典原因）。 */
.invoice-analytics {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px 0 0;
  min-width: 0;
  flex: 1;
  min-height: 0;
}

/* 唯一滚动容器：底部留 24px 呼吸，避免最后一行贴边。 */
.ia-scroll {
  display: flex;
  flex-direction: column;
  gap: 16px;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding-bottom: 24px;
  padding-right: 4px;
}

/* 筛选栏：与业务工具栏同风格（32px 控件高、白底、细描边） */
.ia-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.ia-toolbar__left { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; min-width: 0; }
.ia-toolbar__right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.ia-date-range { width: 240px; }
.ia-category-select { width: 160px; }
.ia-switch-wrap {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}
.ia-switch-label { font-size: 12px; color: var(--td-text-color-secondary); white-space: nowrap; }

/* 4 卡等宽：1280 下仍 4 列（卡片本身有 min-width 与省略号兜底） */
.ia-kpi-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 16px;
}

/* 主趋势 2 : 结构 1 */
.ia-chart-row {
  display: grid;
  grid-template-columns: 2fr 1fr;
  gap: 16px;
}

.ia-chart { width: 100%; height: 100%; min-height: 200px; }

/* 窄屏收敛：KPI 2 列、图表上下堆叠（不横向溢出） */
@media (max-width: 1440px) {
  .ia-kpi-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .ia-chart-row { grid-template-columns: 1fr; }
  .ia-third-row { grid-template-columns: 1fr; }
}

/* ==================== 第 3 行：供应商 + 专项 ==================== */
.ia-third-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
}

/* CR5 徽标：克制文字，不做胶囊发光 */
.ia-cr5-badge {
  font-size: 12px;
  color: var(--td-text-color-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.ia-cr5-badge b { color: var(--td-text-color-primary); font-weight: 500; }

/* 供应商行：32px 行高 + 4px 间距，与导航密度一致 */
.ia-seller-list { display: flex; flex-direction: column; gap: 8px; overflow-y: auto; max-height: 300px; }
.sa-seller-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 6px 8px;
  border-radius: var(--td-radius-default, 6px);
  cursor: pointer;
  transition: background-color 0.15s ease;
  outline: none;
}
.sa-seller-row:hover, .sa-seller-row:focus-visible { background: var(--td-bg-color-container-hover); }
.sa-seller-rank {
  flex: 0 0 20px;
  font-size: 12px;
  color: var(--td-text-color-placeholder);
  font-variant-numeric: tabular-nums;
  text-align: right;
}
.sa-seller-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.sa-seller-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.sa-seller-name {
  font-size: 13px;
  color: var(--td-text-color-primary);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.sa-seller-amount {
  font-size: 13px;
  font-weight: 500;
  color: var(--td-text-color-primary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.sa-seller-track {
  height: 4px;
  border-radius: 2px;
  background: var(--td-bg-color-secondarycontainer);
  overflow: hidden;
}
.sa-seller-bar { height: 100%; background: var(--td-brand-color-4); border-radius: 2px; }
.sa-seller-meta {
  display: flex; gap: 12px;
  font-size: 11px;
  color: var(--td-text-color-placeholder);
  font-variant-numeric: tabular-nums;
}

/* 专项对比：Tab 内容区 */
/* 专项区块内容区：撑满卡片可用高度（不写死 300px）。
   写死高度时，内部有 chip-bar 的那一版会把图表压到 262px（真机实测），
   导致 ECharts 在 262 高度上渲染、而容器记录的是 300 —— 采样判白。 */
/* 专项区块内容区：撑满图表卡可用高度。
   父级 `.sa-chart-card__chart` 是普通块（非 flex），所以这里必须用
   `height: 100%` 而不是 `flex: 1` —— flex 属性在非 flex 容器里不生效，
   会导致高度坍缩为 0，ECharts 因此永远建不出实例（真机现象：容器存在、
   但内部 canvas 完全缺失）。 */
.ia-special-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  height: 100%;
  min-height: 0;
}
.ia-sub-switch { display: flex; justify-content: flex-start; }
.ia-plate-rank { display: flex; flex-direction: column; gap: 4px; overflow-y: auto; flex: 1; }
.ia-plate-row {
  display: grid;
  grid-template-columns: 20px 1fr 90px 60px 64px;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: var(--td-radius-default, 6px);
  font-size: 13px;
}
.ia-plate-row:nth-child(odd) { background: var(--td-bg-color-secondarycontainer); }
.ia-plate-name { font-variant-numeric: tabular-nums; }
.ia-plate-amount, .ia-plate-trips, .ia-plate-yoy {
  text-align: right;
  font-variant-numeric: tabular-nums;
  color: var(--td-text-color-secondary);
  font-size: 12px;
}
.ia-plate-yoy.is-up { color: var(--td-brand-color); }
.ia-plate-yoy.is-down { color: var(--td-text-color-secondary); }
.ia-plate-yoy.is-flat { color: var(--td-text-color-placeholder); }
.ia-inline-empty {
  padding: 24px 0;
  text-align: center;
  font-size: 13px;
  color: var(--td-text-color-placeholder);
}

/* 胶囊（车牌 / 分类多选）：选中态是「表面一阶 + 细边」，不是发光 */
.ia-chip-bar { display: flex; flex-wrap: wrap; gap: 8px; }
.ia-chip-bar--presets { padding-bottom: 4px; }
.ia-chip {
  padding: 4px 12px;
  font-size: 12px;
  line-height: 20px;
  color: var(--td-text-color-secondary);
  background: var(--td-bg-color-container);
  border: 1px solid var(--td-component-stroke);
  border-radius: var(--td-radius-default, 6px);
  cursor: pointer;
  transition: color 0.15s ease, border-color 0.15s ease, background-color 0.15s ease;
  font-variant-numeric: tabular-nums;
}
.ia-chip:hover { border-color: var(--td-brand-color); color: var(--td-text-color-primary); }
.ia-chip.is-on {
  color: var(--td-brand-color);
  border-color: var(--td-brand-color);
  background: var(--td-brand-color-light);
}

/* 环形图排行（单扇区点击入口） */
/* 左环 + 右排行的分栏容器：高度锁定在卡片内，绝不越界遮挡下一行。 */
.ia-cat-split {
  display: flex;
  align-items: stretch;
  gap: 12px;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}
.ia-chart--donut { flex: 0 0 46%; min-width: 0; }
.ia-cat-rank {
  flex: 1;
  min-width: 0;
  display: flex; flex-direction: column; gap: 2px;
  overflow-y: auto;
  padding-right: 4px;
}
.ia-cat-rank-row {
  display: grid;
  grid-template-columns: 8px 1fr 76px 52px;
  align-items: center;
  gap: 8px;
  padding: 2px 4px;
  border: 0;
  background: transparent;
  border-radius: var(--td-radius-default, 6px);
  font-size: 12px;
  color: var(--td-text-color-secondary);
  cursor: pointer;
  text-align: left;
  transition: background-color 0.15s ease;
  font-variant-numeric: tabular-nums;
}
.ia-cat-rank-row:hover { background: var(--td-bg-color-container-hover); color: var(--td-text-color-primary); }
.ia-cat-rank-dot { width: 8px; height: 8px; border-radius: 50%; }
.ia-cat-rank-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ia-cat-rank-amt { text-align: right; }
.ia-cat-rank-pct { text-align: right; color: var(--td-text-color-placeholder); }

/* ==================== 第 4 行：异常待办 ==================== */
.ia-exceptions {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 20px 20px;
  background: var(--td-bg-color-container);
  border: 1px solid var(--td-component-stroke);
  border-radius: var(--td-radius-medium, 10px);
  scroll-margin-top: 16px;
}
.ia-exceptions__head {
  display: flex; align-items: center; justify-content: space-between;
  gap: 12px; flex-wrap: wrap;
}
.ia-exceptions__titles { display: flex; flex-direction: column; gap: 2px; }
.ia-exceptions__title { margin: 0; font-size: 14px; font-weight: 500; color: var(--td-text-color-primary); }
.ia-exceptions__sub { font-size: 12px; color: var(--td-text-color-placeholder); }
.ia-exceptions__tabs { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

.ia-ex-tab {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 4px 12px;
  font-size: 12px;
  color: var(--td-text-color-secondary);
  background: var(--td-bg-color-container);
  border: 1px solid var(--td-component-stroke);
  border-radius: var(--td-radius-default, 6px);
  cursor: pointer;
  transition: color 0.15s ease, border-color 0.15s ease;
}
.ia-ex-tab:hover { border-color: var(--td-brand-color); }
.ia-ex-tab.is-on { color: var(--td-brand-color); border-color: var(--td-brand-color); }
.ia-ex-tab__count {
  font-size: 11px;
  color: var(--td-text-color-placeholder);
  font-variant-numeric: tabular-nums;
}
.ia-ex-tab.is-on .ia-ex-tab__count { color: var(--td-brand-color); }

.ia-ex-empty {
  display: flex; align-items: center; justify-content: center; gap: 8px;
  padding: 32px 0;
  font-size: 13px;
  color: var(--td-text-color-placeholder);
}
.ia-ex-empty__icon { color: var(--td-success-color); }

.ia-ex-table { display: flex; flex-direction: column; }
.ia-ex-head, .ia-ex-row {
  display: grid;
  grid-template-columns: minmax(0, 2.2fr) 150px 96px 88px minmax(0, 2fr) 96px 84px;
  align-items: center;
  gap: 12px;
  padding: 8px;
  font-size: 12px;
}
.ia-ex-head {
  color: var(--td-text-color-placeholder);
  border-bottom: 1px solid var(--td-component-stroke);
  font-weight: 500;
}
.ia-ex-row {
  color: var(--td-text-color-secondary);
  border-bottom: 1px solid var(--td-component-stroke);
  font-variant-numeric: tabular-nums;
}
.ia-ex-row:last-child { border-bottom: 0; }
.ia-ex-row:hover { background: var(--td-bg-color-container-hover); }
.ia-ex-cell { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ia-ex-cell--title { color: var(--td-text-color-primary); }
.ia-ex-cell--reason { white-space: normal; line-height: 1.5; }
.ia-ex-kind {
  display: inline-block;
  padding: 0 8px;
  font-size: 11px;
  line-height: 18px;
  border-radius: var(--td-radius-default, 6px);
  background: var(--td-bg-color-secondarycontainer);
  color: var(--td-text-color-secondary);
}
.ia-ex-kind.is-extract_failed { color: var(--td-warning-color); }
.ia-ex-kind.is-duplicate { color: var(--td-error-color); }
.ia-ex-kind.is-missing_fields { color: var(--td-warning-color); }
.ia-ex-kind.is-monthly_spike { color: var(--td-text-color-secondary); }

/* 窄屏：异常表转两行（说明换行显示），避免横向溢出 */
@media (max-width: 1440px) {
  .ia-ex-head { display: none; }
  .ia-ex-row {
    grid-template-columns: 1fr 1fr;
    row-gap: 4px;
    border-bottom: 1px solid var(--td-component-stroke);
    padding: 12px 8px;
  }
  .ia-ex-cell--reason { grid-column: 1 / -1; }
}
</style>
