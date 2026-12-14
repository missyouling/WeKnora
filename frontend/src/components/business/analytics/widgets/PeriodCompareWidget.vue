<!--
  标准积木 ①：分期同比并列柱（第 117-B 轮）。

  形态定版：**今年实心品牌绿柱 + 去年中性灰并列柱 + 同比虚折线 + 均值虚线**。

  为什么废弃旧版的「10 色碎堆叠柱」：
    旧图把每个分类堆成一色，一屏 10 种饱和色，读者无法在任何一根柱子上
    读出「今年比去年多了多少」；而分析页最需要回答的恰恰是这个。
    现在只保留两个序列（今年 / 去年），第三层信息（同比）交给一条虚线，
    颜色收敛到「品牌绿 + 中性灰」，信息密度反而更高。
-->
<template>
  <div ref="el" class="pw-chart" data-period-compare-chart />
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
  /** 是否叠加去年同期（控制条「同比去年」开关）。 */
  showPrevYear?: boolean
  /** 由表格联动指定的高亮下标（-1 表示无）。 */
  hoverIndex?: number
  /**
   * 是否在柱顶显示数值（第 117-B4 轮）。
   *
   * 默认开：分析页的主图是「支出对比」，用户第一眼要看的就是每根柱子的钱数；
   * 只给坐标轴刻度时，读者必须靠目测估算（「大概是 40 万还是 45 万」）。
   * 卡片头有开关可关掉 —— 柱子太密时（按年只有 2 根、按月 12 根）标签会挤，
   * 关掉后回到纯图形阅读。
   */
  showValueLabel?: boolean
}>(), {
  showPrevYear: true,
  hoverIndex: -1,
  showValueLabel: true,
})

const emit = defineEmits<{
  (e: 'hover', index: number): void
  (e: 'leave'): void
  (e: 'select', index: number): void
}>()

const el = ref<HTMLElement | null>(null)
const host = useChartHost(props.widgetId, el)
let bound = false

function buildOption(): EChartsCoreOption {
  const p = chartPalette()
  const labels = props.data.labels || []
  const current = props.data.current || []
  const previous = props.data.previous || []
  const yoy = props.data.yoy_pct || []
  const mean = props.data.mean_value

  const series: any[] = [
    {
      name: '本期',
      type: 'bar',
      data: current,
      // 7 列宽（约 900px）下 12 根柱：20px 上限会显得稀疏，32px 才「饱满不拥挤」
      barMaxWidth: 32,
      barGap: '18%',
      barCategoryGap: '42%',
      itemStyle: { color: p.brand, borderRadius: [3, 3, 0, 0] },
      emphasis: { focus: 'series', itemStyle: { color: p.brand } },
      // 柱顶数值（第 117-B4 轮）：只标「本期」—— 同期柱是背景参照，
      // 两根柱都标数字会叠在一起，且读者真正关心的是今年花了多少。
      label: props.showValueLabel
        ? {
            show: true,
            position: 'top',
            distance: 4,
            // 12 根柱时金额文本会互相挤：≥10 个分类就旋转 90° 并缩到 10px，
            // 保证「42.3万」这类 5~6 字标签在 60px 的柱距里也不重叠。
            rotate: labels.length >= 10 ? 90 : 0,
            align: labels.length >= 10 ? 'left' : 'center',
            verticalAlign: labels.length >= 10 ? 'middle' : 'bottom',
            fontSize: labels.length >= 10 ? 10 : 11,
            color: p.text,
            formatter: (it: any) => {
              const v = Number(it?.value)
              if (!Number.isFinite(v) || v === 0) return ''
              return axisMoney(v)
            },
          }
        : { show: false },
      markLine: mean !== null && mean !== undefined && mean > 0
        ? {
            silent: true,
            symbol: 'none',
            // 标签放左端：右侧最后一根柱就在刻度边，insideEndTop 会压住柱顶数值
            label: {
              formatter: `均值 ${axisMoney(mean)}`,
              color: p.text,
              fontSize: 11,
              position: 'insideStartTop',
              padding: [0, 0, 2, 2],
            },
            lineStyle: { color: p.text, type: 'dashed', width: 1, opacity: 0.6 },
            data: [{ yAxis: mean }],
          }
        : undefined,
    },
  ]
  if (props.showPrevYear) {
    series.push({
      name: '去年同期',
      type: 'bar',
      data: previous,
      barMaxWidth: 32,
      barGap: '18%',
      barCategoryGap: '42%',
      itemStyle: { color: p.neutral, borderRadius: [3, 3, 0, 0] },
      emphasis: { focus: 'series' },
    })
  }
  const hasYoy = yoy.some((v) => v !== null && v !== undefined)
  if (props.showPrevYear && hasYoy) {
    series.push({
      name: '同比',
      type: 'line',
      yAxisIndex: 1,
      data: yoy.map((v) => (v === null || v === undefined ? null : Number(v.toFixed(1)))),
      smooth: true,
      symbol: 'circle',
      symbolSize: 5,
      connectNulls: false,
      lineStyle: { color: p.brandDeep, width: 1.5, type: 'dashed' },
      itemStyle: { color: p.brandDeep },
    })
  }

  return {
    animationDuration: 400,
    animationDurationUpdate: 350,
    // top 26：给图例留一行；bottom 0：横轴标签已由 containLabel 计入。
    // 开了柱顶数值时加到 46 —— `containLabel` 只计入坐标轴标签，**不含**
    // series.label，不给余量时最高的那根柱的数值会被裁到画布外（真机可见）。
    grid: {
      left: 4,
      right: hasYoy && props.showPrevYear ? 36 : 8,
      top: props.showValueLabel ? 46 : 26,
      bottom: 0,
      containLabel: true,
    },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'cross', crossStyle: { color: p.axis } },
      valueFormatter: (v: any) => (v === null || v === undefined ? '--' : axisMoney(Number(v))),
    },
    // 图例靠左：右侧要留给右轴（同比 %）刻度，两者都放右上角会互相压字
    legend: {
      show: true,
      left: 0,
      top: 0,
      itemWidth: 10,
      itemHeight: 10,
      icon: 'roundRect',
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
      },
      {
        type: 'value',
        show: hasYoy && props.showPrevYear,
        axisLabel: { color: p.text, fontSize: 11, formatter: '{value}%' },
        splitLine: { show: false },
      },
    ],
    series,
  }
}

function bind() {
  const inst = host.instance()
  if (!inst || bound) return
  bound = true
  inst.off('click')
  inst.off('mouseover')
  inst.off('globalout')
  inst.on('click', (params: any) => {
    if (typeof params?.dataIndex === 'number') emit('select', params.dataIndex)
  })
  inst.on('mouseover', (params: any) => {
    if (params?.componentType === 'series' && typeof params.dataIndex === 'number') {
      emit('hover', params.dataIndex)
    }
  })
  inst.on('globalout', () => emit('leave'))
}

function render() {
  if (host.render(buildOption())) bind()
}

watch(() => props.data, render, { deep: true, immediate: true, flush: 'post' })
watch(() => props.showPrevYear, render, { flush: 'post' })
watch(() => props.showValueLabel, render, { flush: 'post' })
watch(() => props.hoverIndex, (idx) => {
  if (idx === undefined || idx < 0) host.clearHighlight()
  else host.highlight(0, idx)
})

onBeforeUnmount(() => {
  const inst = host.instance()
  inst?.off('click')
  inst?.off('mouseover')
  inst?.off('globalout')
})
</script>

<style scoped>
.pw-chart {
  width: 100%;
  height: 100%;
  min-height: 200px;
}
</style>