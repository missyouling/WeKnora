<!--
  标准积木 ③：量价 / 双指标双轴（第 117-B 轮）。

  用途：电费（金额柱 + 用电量折线 + 均价）、水费、气费、油费。
  形态定版：**左轴金额实心柱 + 右轴数量/均价折线**，共用一个分期横轴。

  为什么必须双轴而不是两张图：
    「这个月电费涨了」有两种完全不同的成因 —— 用量涨了，还是单价涨了。
    两张独立的图需要读者自己记住两条曲线的形状再对比；叠在一张图、
    共享横轴之后，柱高与线高的背离一眼就能看出是单价驱动。
-->
<template>
  <div ref="el" class="dw-chart" data-dual-axis-chart />
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { EChartsCoreOption } from 'echarts'
import type { AnalyticsWidgetData } from '@/api/invoice-analytics'
import { chartPalette } from '@/views/dailyAffairs/chartTheme'
import { useChartHost, axisMoney } from '../useChartHost'

const props = withDefaults(defineProps<{
  widgetId: string
  data: AnalyticsWidgetData
  /** 右轴指标：quantity（用量）| avg_unit_price（加权均价）| count（票数）。 */
  rightMetric?: 'quantity' | 'avg_unit_price' | 'count'
  hoverIndex?: number
  /** 是否显示数值标签（第 117-B9 轮：卡片头轻量「数值」开关，默认关闭）。 */
  showValueLabel?: boolean
  /** 当前视角分类名（决定用量单位与是否补充综合均价；第 117-B9 轮）。 */
  category?: string
  /** 当前查询年份（Tooltip 标题）。 */
  year?: number
}>(), {
  rightMetric: 'quantity',
  hoverIndex: -1,
  showValueLabel: false,
  category: '',
})

const emit = defineEmits<{
  (e: 'hover', index: number): void
  (e: 'leave'): void
}>()

const el = ref<HTMLElement | null>(null)
const host = useChartHost(props.widgetId, el)
let bound = false

/** 视角语义用量单位（第 117-B9 轮）。 */
const usageUnit = computed(() => {
  const c = props.category || ''
  if (/电费/.test(c)) return 'kWh'
  if (/油费/.test(c)) return '升'
  if (/水费/.test(c)) return '吨'
  if (/气费/.test(c)) return 'm³'
  return '单位'
})

/** 单一计量视角（电/水/气/油）：才补「综合均价」一行，混合视角分母不成立。 */
const isSingleMetering = computed(() => /^(电费发票|水费发票|气费发票|油费发票)$/.test(props.category || ''))

/** 右轴指标的展示名与单位。 */
function rightMeta(): { name: string; unit: string; series: number[] } {
  if (props.rightMetric === 'avg_unit_price') {
    return { name: '均价', unit: '元', series: props.data.avg_unit_price || [] }
  }
  if (props.rightMetric === 'count') {
    return { name: '票据数', unit: '张', series: props.data.labels?.map(() => 0) || [] }
  }
  return { name: '用量', unit: usageUnit.value, series: props.data.quantity || [] }
}

/** 千分位两位小数（金额 / 用量）。 */
function fmtExact(v: number): string {
  const n = Number(v) || 0
  return n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/**
 * 用量千分位（第 117-B12.6 轮）：
 * 市电账单本期电量是整数 kWh（929,130），不需要多余的 `.00`；
 * 非整数（如油费升数/水费吨数偶有小数）仍保留 2 位小数。
 */
function fmtQty(v: number): string {
  const n = Number(v)
  if (!Number.isFinite(n)) return ''
  if (Math.abs(n - Math.round(n)) < 1e-9) {
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  }
  return fmtExact(n)
}

function fmtWan(v: number): string {
  const n = Number(v) || 0
  const abs = Math.abs(n)
  if (abs >= 1e8) return `${(n / 1e8).toFixed(2)}亿`
  if (abs >= 1e4) return `${(n / 1e4).toFixed(1)}万`
  return n.toFixed(2)
}

function buildOption(): EChartsCoreOption {
  const p = chartPalette()
  const labels = props.data.labels || []
  const amount = props.data.current || []
  const right = rightMeta()
  const showLabel = !!props.showValueLabel
  return {
    animationDuration: 400,
    animationDurationUpdate: 350,
    grid: { left: 4, right: 8, top: showLabel ? 56 : 26, bottom: 0, containLabel: true },
    /*
      标签防重叠兜底（第 117-B10 轮）：柱内金额与折线顶部用量在极端月份
      （柱极矮或折线点与柱顶重合）仍可能擦边，hideOverlap 让 ECharts
      自动隐藏被压住的那个，宁可少一个数字也不糊成一团。
    */
    labelLayout: { hideOverlap: true },
    // 轴指示器改 `shadow`：只框住当前类目，不再画十字虚线 + Y 轴坐标值块（第 117-B7 轮）
    tooltip: {
      trigger: 'axis',
      confine: true,
      axisPointer: { type: 'shadow' },
      /*
        Tooltip（第 117-B9 轮）：金额精确到分并带「元」，用量按视角语义带单位，
        单一计量视角再补「综合均价 = 金额 / 用量」（4 位小数）。
      */
      formatter: (params: any) => {
        const list = Array.isArray(params) ? params : [params]
        if (!list.length) return ''
        const idx = Number(list[0]?.dataIndex ?? 0)
        const lb = String(list[0]?.axisValue ?? labels[idx] ?? '')
        const year = props.year || new Date().getFullYear()
        const amt = Number(amount[idx]) || 0
        const rv = Number(right.series[idx])
        const hasQty = Number.isFinite(rv) && rv > 0
        const dot = (c: string) =>
          `<span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${c};margin-right:6px"></span>`
        const lines: string[] = [
          `<div style="font-weight:600;margin-bottom:4px;color:${p.text}">${year}年${lb}</div>`,
          `<div style="color:${p.text}">${dot(p.brand)}金额：¥${fmtExact(amt)} 元` +
            `${Math.abs(amt) >= 1e4 ? `（${fmtWan(amt)}）` : ''}</div>`,
        ]
        if (props.rightMetric === 'avg_unit_price') {
          lines.push(`<div style="color:${p.text}">${dot(p.brandDeep)}均价：¥${fmtExact(rv)} 元</div>`)
        } else if (props.rightMetric === 'count') {
          lines.push(`<div style="color:${p.text}">${dot(p.brandDeep)}票据数：${Math.round(rv)} 张</div>`)
        } else {
          lines.push(
            `<div style="color:${p.text}">${dot(p.brandDeep)}用量：${hasQty ? fmtQty(rv) : '—'} ${right.unit}</div>`,
          )
          if (isSingleMetering.value) {
            // 综合均价：金额（价税合计）/ 用量，4 位小数；无用量时显示 —（不出现 Infinity/NaN）
            const priceLine = hasQty && Number.isFinite(amt)
              ? `综合均价：¥${(amt / rv).toFixed(4)} 元/${right.unit}`
              : `综合均价：— 元/${right.unit}`
            lines.push(`<div style="color:${p.text};margin-top:2px">${priceLine}</div>`)
          }
        }
        return lines.join('')
      },
    },
    // 图例靠左：右侧要留给右轴刻度，两者都放右上角会互相压字
    legend: {
      show: true,
      left: 0,
      top: 0,
      itemWidth: 10,
      itemHeight: 10,
      textStyle: { color: p.text, fontSize: 11 },
    },
    xAxis: {
      type: 'category',
      data: labels,
      axisLine: { lineStyle: { color: p.axis } },
      axisTick: { show: false },
      axisLabel: { color: p.text, fontSize: 11 },
    },
    yAxis: [
      {
        type: 'value',
        axisLabel: { color: p.text, fontSize: 11, formatter: (v: number) => axisMoney(v) },
        splitLine: { lineStyle: { color: p.grid } },
        axisPointer: { show: false },
      },
      {
        type: 'value',
        axisLabel: { color: p.text, fontSize: 11 },
        splitLine: { show: false },
        axisPointer: { show: false },
      },
    ],
    series: [
      {
        name: '金额',
        type: 'bar',
        data: amount,
        barMaxWidth: 32,
        barCategoryGap: '46%',
        itemStyle: { color: p.brand, borderRadius: [3, 3, 0, 0] },
        emphasis: { focus: 'series' },
        /*
          金额柱数值（第 117-B10 轮：改柱内顶部）。

          旧版金额与用量都用 `position: 'top'` —— 折线点与柱顶几乎等高，
          两串数字必然叠在一起（真机：3 月柱顶 `72.4万` 与折线 `558万` 糊成一团）。
          现在金额放进柱体内部靠顶（`insideTop`，柱够高时绝对安全），
          并用画布反色文字（`chartPalette().canvas` 即卡片底色）保证深绿柱上可读。
        */
        label: showLabel
          ? {
              show: true,
              position: 'insideTop',
              distance: 6,
              fontSize: 10,
              color: p.canvas,
              formatter: (it: any) => {
                const v = Number(it?.value)
                if (!Number.isFinite(v) || v === 0) return ''
                return axisMoney(v)
              },
            }
          : { show: false },
      },
      {
        name: right.name,
        type: 'line',
        yAxisIndex: 1,
        data: right.series,
        smooth: true,
        symbol: 'circle',
        symbolSize: 5,
        lineStyle: { color: p.brandDeep, width: 1.5 },
        itemStyle: { color: p.brandDeep },
        emphasis: { focus: 'series' },
        /*
          用量折线数值（第 117-B10 轮）：点正上方 + 2px 画布色描边。

          描边不是装饰：折线本身会从文字背后穿过，纯深绿文字压在深绿线上就糊了；
          2px 卡片底色描边把文字从线和柱里「抠」出来。
        */
        label: showLabel
          ? {
              show: true,
              position: 'top',
              distance: 10,
              fontSize: 10,
              color: p.brandDeep,
              textBorderColor: p.canvas,
              textBorderWidth: 2,
              formatter: (it: any) => {
                const v = Number(it?.value)
                if (!Number.isFinite(v) || v === 0) return ''
                return axisMoney(v)
              },
            }
          : { show: false },
      },
    ],
  }
}

function bind() {
  const inst = host.instance()
  if (!inst || bound) return
  bound = true
  inst.off('mouseover')
  inst.off('globalout')
  inst.on('mouseover', (params: any) => {
    if (typeof params?.dataIndex === 'number') emit('hover', params.dataIndex)
  })
  inst.on('globalout', () => emit('leave'))
}

function render() {
  if (host.render(buildOption())) bind()
}

watch(
  () => [props.data, props.rightMetric, props.showValueLabel, props.category, props.year],
  render,
  { deep: true, immediate: true, flush: 'post' },
)
watch(() => props.hoverIndex, (idx) => {
  if (idx === undefined || idx < 0) host.clearHighlight()
  else host.highlight(0, idx)
})

onBeforeUnmount(() => {
  const inst = host.instance()
  inst?.off('mouseover')
  inst?.off('globalout')
})
</script>

<style scoped>
.dw-chart { width: 100%; height: 100%; min-height: 180px;   /*
    裁剪到容器内（第 117-B7 轮）：ECharts 的 tooltip 是绝对定位 div，
    隐藏后（opacity:0）仍保留上次的宽度与坐标；容器变窄后它会停在
    容器外、把页面撑出横向滚动条。tooltip 已设 confine（限制在图表内），
    所以这里裁剪不会切掉任何可见内容。
  */
  overflow: hidden;
}
</style>