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
          <t-option value="" label="全部分类" />
          <t-option v-for="c in categoryOptions" :key="c" :value="c" :label="c" />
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
        chart-key="monthly" title="月度支出走势与同比对比"
        :subtitle="`${meta.year} 年 · 单位 元`"
        :loading="loading" :empty="!hasMonthlyData" :height="300"
        @resize="onMonthlyResize">
        <template #actions>
          <t-switch v-model="showPrevYear" size="small" data-ia-prev-switch
            @change="renderMonthly">
            <span class="ia-switch-label">叠加去年同期</span>
          </t-switch>
        </template>
        <div ref="monthlyEl" class="ia-chart" data-ia-monthly-chart />
      </StandardChartCard>

      <StandardChartCard
        chart-key="category" title="全分类费用结构分布"
        :subtitle="`共 ${categories.length} 个分类`"
        :loading="loading" :empty="!categories.length" :height="300"
        @resize="onCategoryResize">
        <template #actions>
          <t-radio-group v-model="categoryMode" variant="default-filled" size="small"
            data-ia-cat-mode @change="renderCategory">
            <t-radio-button value="card">按大类</t-radio-button>
            <t-radio-button value="sub">按子分类</t-radio-button>
          </t-radio-group>
        </template>
        <div ref="categoryEl" class="ia-chart" data-ia-category-chart />
      </StandardChartCard>
    </div>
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

const props = defineProps<{
  kbId: string
  /** 分类下拉的可选项（由页面从卡片 store 派生，动态含自定义分类）。 */
  categoryOptions?: string[]
  /** 卡片 id → 显示名（按大类切换时用）。 */
  cardLabelOf?: (cardId: string) => string
}>()

const emit = defineEmits<{
  /** 穿透：跳回发票业务列表并带上筛选条件。 */
  (e: 'drill', payload: { category?: string; month?: number; cardId?: string }): void
}>()

// ---------------------------------------------------------------------------
// 筛选状态
// ---------------------------------------------------------------------------

/** 快捷时间分段（默认本年）。 */
const rangeKey = ref<'month' | '3m' | 'year' | 'lastyear' | '12m'>('year')
const customRange = ref<string[]>([])
const categoryFilter = ref('')
const basis = ref<'total' | 'amount'>('total')
const exporting = ref(false)

const categoryOptions = computed(() => props.categoryOptions || [])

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
    const r: any = await getInvoiceAnalytics(props.kbId, {
      start_date: s,
      end_date: e,
      category: categoryFilter.value || undefined,
      basis: basis.value,
    })
    resp.value = (r?.data ?? r) as AnalyticsResp
    // 图表容器在 StandardChartCard 的 loading/empty 分支里不存在，
    // 必须等 loading 置 false 且 DOM 更新完再 init，否则 echarts.init 拿不到元素
    // （真机现象：canvas 完全缺失、宽高为 0）。
    loading.value = false
    await nextTick()
    await nextTick()
    renderMonthly()
    renderCategory()
  } catch (err: any) {
    MessagePlugin.error(err?.message || '分析数据加载失败')
  } finally {
    loading.value = false
  }
}

function onRangeChange() {
  customRange.value = []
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
  if (!monthlyChart) monthlyChart = echarts.init(monthlyEl.value)
  const p = chartPalette()
  const months = monthly.value.map((m) => `${m.month}月`)

  // 按卡片聚合堆叠序列（取所有出现过的卡片 key）
  const cardKeys = new Set<string>()
  monthly.value.forEach((m) => Object.keys(m.by_card || {}).forEach((k) => cardKeys.add(k)))
  const cardList = Array.from(cardKeys)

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
  if (!categoryChart) categoryChart = echarts.init(categoryEl.value)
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
    legend: {
      orient: 'vertical', right: 0, top: 'middle', type: 'scroll',
      itemWidth: 10, itemHeight: 10,
      textStyle: { fontSize: 11, color: p.text },
      formatter: (name: string) => (name.length > 8 ? `${name.slice(0, 8)}…` : name),
    },
    series: [{
      type: 'pie',
      radius: ['48%', '72%'],
      center: ['36%', '50%'],
      avoidLabelOverlap: true,
      itemStyle: { borderColor: 'transparent', borderWidth: 2 },
      label: { show: false },
      emphasis: { label: { show: true, fontSize: 12, fontWeight: 500, formatter: '{b}\n{d}%' } },
      data: items.map((it, i) => ({ ...it, itemStyle: { color: ramp[i % ramp.length] } })),
    }],
  }, true)
}

function onMonthlyResize() { monthlyChart?.resize() }
function onCategoryResize() { categoryChart?.resize() }

// ---------------------------------------------------------------------------
// 穿透与导出
// ---------------------------------------------------------------------------

function onExceptionClick() {
  // 116-B 会滚动到异常待办表；本轮先给轻提示（表尚未建）
  MessagePlugin.info(`共 ${exceptionTotal.value} 项待处理异常，异常清单将在下一阶段接入`)
}

/** 月度柱体点击穿透（由 chart 事件绑定）。 */
function bindDrill() {
  monthlyChart?.off('click')
  monthlyChart?.on('click', (params: any) => {
    const m = monthly.value[params?.dataIndex ?? -1]
    if (m) emit('drill', { month: m.month, category: categoryFilter.value || undefined })
  })
  categoryChart?.off('click')
  categoryChart?.on('click', (params: any) => {
    const name = params?.name
    if (name) emit('drill', { category: name })
  })
}

function onExport() {
  // 116-B 接入 Excel 多表导出；本轮先明确告知
  exporting.value = false
  MessagePlugin.info('导出分析汇总将在下一阶段接入')
}

// ---------------------------------------------------------------------------
// 生命周期
// ---------------------------------------------------------------------------

onMounted(async () => {
  await reload()
  await nextTick()
  bindDrill()
})

watch(resp, async () => {
  await nextTick()
  bindDrill()
})

onBeforeUnmount(() => {
  monthlyChart?.dispose()
  categoryChart?.dispose()
  monthlyChart = null
  categoryChart = null
})

defineExpose({ reload })
</script>

<style scoped>
.invoice-analytics {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 16px 0 24px;
  min-width: 0;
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
.ia-switch-label { font-size: 12px; color: var(--td-text-color-secondary); }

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

.ia-chart { width: 100%; height: 100%; min-height: 240px; }

/* 窄屏收敛：KPI 2 列、图表上下堆叠（不横向溢出） */
@media (max-width: 1440px) {
  .ia-kpi-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .ia-chart-row { grid-template-columns: 1fr; }
}
</style>
