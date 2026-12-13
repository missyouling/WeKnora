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
import { onBeforeUnmount, ref, watch } from 'vue'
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
}>(), {
  rightMetric: 'quantity',
  hoverIndex: -1,
})

const emit = defineEmits<{
  (e: 'hover', index: number): void
  (e: 'leave'): void
}>()

const el = ref<HTMLElement | null>(null)
const host = useChartHost(props.widgetId, el)
let bound = false

/** 右轴指标的展示名与单位。 */
function rightMeta(): { name: string; unit: string; series: number[] } {
  if (props.rightMetric === 'avg_unit_price') {
    return { name: '均价', unit: '元', series: props.data.avg_unit_price || [] }
  }
  if (props.rightMetric === 'count') {
    return { name: '票据数', unit: '张', series: props.data.labels?.map(() => 0) || [] }
  }
  return { name: '用量', unit: '', series: props.data.quantity || [] }
}

function buildOption(): EChartsCoreOption {
  const p = chartPalette()
  const labels = props.data.labels || []
  const amount = props.data.current || []
  const right = rightMeta()
  return {
    animationDuration: 400,
    animationDurationUpdate: 350,
    grid: { left: 4, right: 8, top: 26, bottom: 4, containLabel: true },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'cross', crossStyle: { color: p.axis } },
    },
    legend: {
      show: true,
      right: 0,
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
        name: '金额',
        nameTextStyle: { color: p.text, fontSize: 11, align: 'right' },
        axisLabel: { color: p.text, fontSize: 11, formatter: (v: number) => axisMoney(v) },
        splitLine: { lineStyle: { color: p.grid } },
      },
      {
        type: 'value',
        name: right.name,
        nameTextStyle: { color: p.text, fontSize: 11, align: 'left' },
        axisLabel: { color: p.text, fontSize: 11 },
        splitLine: { show: false },
      },
    ],
    series: [
      {
        name: '金额',
        type: 'bar',
        data: amount,
        barMaxWidth: 20,
        itemStyle: { color: p.brand, borderRadius: [3, 3, 0, 0] },
        emphasis: { focus: 'series' },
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

watch(() => [props.data, props.rightMetric], render, { deep: true, immediate: true, flush: 'post' })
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
.dw-chart { width: 100%; height: 100%; min-height: 200px; }
</style>