<!--
  标准积木：年度累计支出对比（YTD，第 117-B12.7 轮替代「用量与金额」双轴图）。

  形态定版：**本年累计品牌绿实线（淡绿纵向渐变面积）+ 去年同期浅灰虚线**。
  为什么不是柱图：累计值天然单调递增，两条累计曲线的「开口 / 收敛」直接回答
  「今年比去年花得多还是少」；未来空期按 null 断开，绝不拉一条水平直线制造
  「累计同比暴跌」的假象。
-->
<template>
  <div ref="el" class="cc-chart" data-cumulative-compare-chart />
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { EChartsCoreOption } from 'echarts'
import type { AnalyticsWidgetData } from '@/api/invoice-analytics'
import { chartPalette } from '@/views/dailyAffairs/chartTheme'
import { useChartHost, axisMoney, withAlpha } from '../useChartHost'

const props = withDefaults(defineProps<{
  widgetId: string
  data: AnalyticsWidgetData
  /** 是否在折线节点显示简洁金额（如 68.2万）；默认关闭。 */
  showValueLabel?: boolean
  hoverIndex?: number
  /** 当前查询年份（Tooltip 标题用）。 */
  year?: number
}>(), {
  showValueLabel: false,
  hoverIndex: -1,
})

const emit = defineEmits<{
  (e: 'hover', index: number): void
  (e: 'leave'): void
}>()

const el = ref<HTMLElement | null>(null)
const host = useChartHost(props.widgetId, el)
let bound = false

/** 财务精度金额：千分位 + 两位小数。 */
function fmtExact(v: number): string {
  const n = Number(v) || 0
  return n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/** 简写（万/亿），用于 Tooltip 括号注与节点标签对照。 */
function fmtWan(v: number): string {
  const n = Number(v) || 0
  const abs = Math.abs(n)
  if (abs >= 1e8) return `${(n / 1e8).toFixed(2)}亿`
  if (abs >= 1e4) return `${(n / 1e4).toFixed(1)}万`
  return n.toFixed(2)
}

/** 把 `(number|null)[]` 归一成 ECharts 可消费的 number|null 数组。 */
function toSeries(arr?: (number | null)[]): (number | null)[] {
  return (arr || []).map((v) => (v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v)))
}

/** 当年是否存在去年同期累计数据（全 0 / 缺失时灰线与对比行都不打扰主线）。 */
const hasPrev = computed(() => toSeries(props.data.cum_previous).some((v) => v !== null && v > 0))

function valueLabel(color: string) {
  if (!props.showValueLabel) return { show: false }
  return {
    show: true,
    position: 'top',
    distance: 6,
    fontSize: 10,
    color,
    formatter: (it: any) => {
      const v = Number(it?.value)
      if (!Number.isFinite(v) || v === 0) return ''
      return axisMoney(v)
    },
  }
}

function buildOption(): EChartsCoreOption {
  const p = chartPalette()
  const labels = props.data.labels || []
  const cumCur = toSeries(props.data.cum_current)
  const cumPrev = toSeries(props.data.cum_previous)
  const deltaArr = props.data.cum_delta || []
  const yoyArr = props.data.cum_yoy_pct || []
  const showLabel = !!props.showValueLabel

  const series: any[] = [
    {
      name: '本年累计',
      type: 'line',
      data: cumCur,
      smooth: true,
      symbol: 'circle',
      symbolSize: 5,
      // 未来空期为 null：自然断开，绝不连线成水平直线
      connectNulls: false,
      lineStyle: { color: p.brand, width: 2 },
      itemStyle: { color: p.brand },
      // 轻盈淡绿纵向渐变面积（颜色全部来自 chartTheme 令牌）
      areaStyle: {
        color: {
          type: 'linear',
          x: 0, y: 0, x2: 0, y2: 1,
          colorStops: [
            { offset: 0, color: withAlpha(p.brand, 0.2) },
            { offset: 1, color: withAlpha(p.brand, 0.02) },
          ],
        },
      },
      emphasis: { focus: 'series' },
      label: valueLabel(p.brandDeep),
    },
  ]
  if (hasPrev.value) {
    series.push({
      name: '去年同期累计',
      type: 'line',
      data: cumPrev,
      smooth: true,
      symbol: 'circle',
      symbolSize: 4,
      connectNulls: true,
      lineStyle: { color: p.neutral, width: 1.5, type: 'dashed' },
      itemStyle: { color: p.neutral },
      emphasis: { focus: 'series' },
      label: valueLabel(p.text),
    })
  }

  return {
    animationDuration: 400,
    animationDurationUpdate: 350,
    grid: { left: 4, right: 8, top: showLabel ? 48 : 26, bottom: 0, containLabel: true },
    labelLayout: { hideOverlap: true },
    tooltip: {
      trigger: 'axis',
      confine: true,
      // 严禁 cross 十字线与 Y 轴蓝底坐标块；仅竖线指示当前期
      axisPointer: { type: 'line' },
      formatter: (params: any) => {
        const list = Array.isArray(params) ? params : [params]
        if (!list.length) return ''
        const idx = Number(list[0]?.dataIndex ?? 0)
        const lb = String(list[0]?.axisValue ?? labels[idx] ?? '')
        const year = props.year || new Date().getFullYear()
        const title = /^\d{4}$/.test(lb) ? `${lb}年` : `${year}年${lb}`
        const cur = cumCur[idx]
        const prevVal = cumPrev[idx]
        const dot = (c: string) =>
          `<span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${c};margin-right:6px"></span>`
        const lines: string[] = [
          `<div style="font-weight:600;margin-bottom:4px;color:${p.text}">${title}</div>`,
        ]
        if (cur === null || cur === undefined) {
          lines.push(`<div style="color:${p.text}">${dot(p.brand)}截至该期本年累计：--</div>`)
        } else {
          lines.push(
            `<div style="color:${p.text}">${dot(p.brand)}截至该期本年累计：¥${fmtExact(cur)} 元` +
              `${Math.abs(cur) >= 1e4 ? `（${fmtWan(cur)}）` : ''}</div>`,
          )
        }
        if (hasPrev.value && prevVal !== null && prevVal !== undefined) {
          lines.push(
            `<div style="color:${p.text}">${dot(p.neutral)}去年同期累计：¥${fmtExact(prevVal)} 元` +
              `${Math.abs(prevVal) >= 1e4 ? `（${fmtWan(prevVal)}）` : ''}</div>`,
          )
          if (cur !== null && cur !== undefined && prevVal > 0) {
            const deltaVal = deltaArr[idx]
            const delta = deltaVal === null || deltaVal === undefined ? cur - prevVal : Number(deltaVal)
            const pctVal = yoyArr[idx]
            if (delta === 0) {
              lines.push(`<div style="color:${p.text};margin-top:2px">累计变化：持平</div>`)
            } else {
              const up = delta > 0
              const color = up ? 'var(--td-error-color)' : 'var(--td-success-color)'
              const arrow = up ? '↑' : '↓'
              const verb = up ? '超支' : '节省'
              let pctTxt = ''
              if (pctVal !== null && pctVal !== undefined) {
                const pv = Number(pctVal)
                pctTxt = `（${pv >= 0 ? '+' : '-'}${Math.abs(pv).toFixed(1)}%）`
              }
              lines.push(
                `<div style="color:${color};margin-top:2px">累计变化：${arrow} ${verb} ¥${fmtExact(Math.abs(delta))}${pctTxt}</div>`,
              )
            }
          }
        }
        return lines.join('')
      },
    },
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
    ],
    series,
  }
}

function bind() {
  const inst = host.instance()
  if (!inst || bound) return
  bound = true
  inst.off('mouseover')
  inst.off('globalout')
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
watch(() => props.showValueLabel, render, { flush: 'post' })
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
.cc-chart {
  width: 100%;
  height: 100%;
  min-height: 200px;
  overflow: hidden;
}
</style>
