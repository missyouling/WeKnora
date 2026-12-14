<!--
  标准积木 ②：多对象走势对比（第 117-B 轮）。

  用途：车牌（通行费）/ 子分类 / 任意动态维度的多折线。
  形态定版：**顶部勾选胶囊 + 单色阶多折线**。

  为什么胶囊默认只勾 Top5：
    车牌动辄十几块，全画出来每条线只剩 2px 间距，读不出任何趋势。
    默认只勾前 5，用户想看哪块再点开 —— 这与后端 `top_n`（默认 5）一致。
-->
<template>
  <div class="ms-widget">
    <div v-if="allNames.length" class="ms-chips" data-multi-series-chips>
      <button
        v-for="name in allNames" :key="name" type="button"
        class="ms-chip" :class="{ 'is-on': !hidden.has(name) }"
        :data-multi-series-chip="name" @click="toggle(name)"
      >{{ name }}</button>
    </div>
    <div ref="el" class="ms-chart" data-multi-series-chart />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import type { EChartsCoreOption } from 'echarts'
import type { AnalyticsWidgetData } from '@/api/invoice-analytics'
import { categoricalColor, chartPalette } from '@/views/dailyAffairs/chartTheme'
import { useChartHost, axisMoney } from '../useChartHost'

const props = withDefaults(defineProps<{
  widgetId: string
  data: AnalyticsWidgetData
  /** 表格联动的高亮下标（-1 表示无）。 */
  hoverIndex?: number
}>(), {
  hoverIndex: -1,
})

const emit = defineEmits<{
  (e: 'hover', index: number): void
  (e: 'leave'): void
}>()

const el = ref<HTMLElement | null>(null)
const host = useChartHost(props.widgetId, el)
/** 被用户关掉的序列（默认全开：后端已按 top_n 裁剪过）。 */
const hidden = reactive(new Set<string>())
let bound = false

const allNames = computed(() => (props.data.series || []).map((s) => s.name))

function toggle(name: string) {
  if (hidden.has(name)) hidden.delete(name)
  else if (hidden.size < allNames.value.length - 1) hidden.add(name)
  render()
}

function buildOption(): EChartsCoreOption {
  const p = chartPalette()
  const labels = props.data.labels || []
  const series = (props.data.series || []).filter((s) => !hidden.has(s.name))
  // 多色分类板（第 117-B3 轮）：车牌/子分类必须靠色相分辨，不能靠深浅。
  // 第一条仍是品牌绿（最值得看的对象），后续按色相拉开。
  return {
    animationDuration: 400,
    animationDurationUpdate: 350,
    color: series.map((_, i) => categoricalColor(i)),
    grid: { left: 4, right: 8, top: 26, bottom: 0, containLabel: true },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'cross', crossStyle: { color: p.axis } },
      valueFormatter: (v: any) => (v === null || v === undefined ? '--' : axisMoney(Number(v))),
    },
    legend: {
      show: true,
      type: 'scroll',
      left: 0,
      top: 0,
      itemWidth: 10,
      itemHeight: 3,
      textStyle: { color: p.text, fontSize: 11 },
    },
    xAxis: {
      type: 'category',
      data: labels,
      axisLine: { lineStyle: { color: p.axis } },
      axisTick: { show: false },
      axisLabel: { color: p.text, fontSize: 11 },
    },
    yAxis: {
      type: 'value',
      axisLabel: { color: p.text, fontSize: 11, formatter: (v: number) => axisMoney(v) },
      splitLine: { lineStyle: { color: p.grid } },
    },
    series: series.map((s, i) => ({
      name: s.name,
      type: 'line',
      data: s.values,
      smooth: true,
      symbol: 'circle',
      symbolSize: 4,
      lineStyle: { width: i === 0 ? 2 : 1.5, color: categoricalColor(i) },
      itemStyle: { color: categoricalColor(i) },
      emphasis: { focus: 'series' },
    })),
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

watch(() => props.data, render, { deep: true, immediate: true, flush: 'post' })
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
.ms-widget { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.ms-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding-bottom: 8px;
  flex-shrink: 0;
}
.ms-chip {
  padding: 2px 8px;
  font-size: 11px;
  line-height: 18px;
  color: var(--td-text-color-secondary);
  background: var(--td-bg-color-secondarycontainer);
  border: 1px solid transparent;
  border-radius: 4px;
  cursor: pointer;
  transition: color 0.2s, background-color 0.2s, border-color 0.2s;
}
.ms-chip.is-on {
  color: var(--td-brand-color);
  background: var(--td-bg-color-container);
  border-color: var(--td-brand-color);
}
.ms-chart { flex: 1; min-height: 140px; width: 100%; }
</style>