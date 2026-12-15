<!--
  标准积木 ②：多对象走势对比（第 117-B4 轮：胶囊全量 + 占比 Tooltip）。

  用途：车牌（通行费）/ 子分类 / 任意动态维度的多折线。
  形态定版：**顶部勾选胶囊（全量，可横向滚动）+ 多色折线**。

  ============================ 这一轮补了什么 ============================

  ① 胶囊改为**全量**。上一版依赖后端 `top_n` 裁剪（默认 5），真库取证发现
     通行费有 8 个有效车牌，其中 渝A75R1C / 渝AAU0092 / 川AE75938 三个金额
     不小却被截掉 —— 用户在图例里根本看不到它们，以为数据丢了。
     后端已把默认 topN 提到 30（`invoice_analytics_v2_widgets.go`），
     前端也不再用「只勾前 5」的隐式限制：全部列出，勾选状态由用户控制。
     胶囊条改为**单行横向滚动**，20 个车牌也不会把图表挤到只剩 120px 高。

  ② Tooltip 补「当月占比」。原 Tooltip 只给每条线的金额，读者仍然要心算
     「这个月通行费里，渝A75R1C 占多少」。占比是这一层最常被问的问题，
     而分母（当月所有序列之和）在同一个 Tooltip 里就能算出来，不需要后端再跑 SQL。
-->
<template>
  <div class="ms-widget">
    <div v-if="allNames.length" class="ms-chips" data-multi-series-chips>
      <button
        v-for="name in allNames" :key="name" type="button"
        class="ms-chip" :class="{ 'is-on': !hidden.has(name) }"
        :data-multi-series-chip="name"
        :title="`${name}${hidden.has(name) ? '（已隐藏）' : ''}`"
        @click="toggle(name)"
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

/**
 * 每个下标上的「当月合计」（只统计当前可见序列）。
 *
 * 用途：Tooltip 里的占比分母。只算可见序列是刻意的 —— 用户关掉某几条线之后，
 * 他看到的「占比」应该相对**屏幕上这些线**而言，否则各项占比加起来不到 100%，
 * 会被当成算错了。
 */
function visibleTotals(series: { values: number[] }[], len: number): number[] {
  const out = new Array<number>(len).fill(0)
  for (const s of series) {
    for (let i = 0; i < len; i++) out[i] += Number(s.values?.[i] || 0)
  }
  return out
}

function buildOption(): EChartsCoreOption {
  const p = chartPalette()
  const labels = props.data.labels || []
  const series = (props.data.series || []).filter((s) => !hidden.has(s.name))
  const totals = visibleTotals(series, labels.length)

  /**
   * 颜色必须按「原始序列下标」取，不能按过滤后的下标。
   *
   * 否则用户关掉第 1 条线之后，原来的第 2 条会从橙色变成绿色 ——
   * 同一条线换个颜色，读者会以为看错了图。这里先建 name → 原始下标的映射。
   */
  const colorOf = (name: string): string => {
    const idx = allNames.value.indexOf(name)
    return categoricalColor(idx >= 0 ? idx : 0)
  }

  return {
    animationDuration: 400,
    animationDurationUpdate: 350,
    color: series.map((s) => colorOf(s.name)),
    grid: { left: 4, right: 8, top: 8, bottom: 0, containLabel: true },
    tooltip: {
      trigger: 'axis',
      confine: true,
      // 折线图用 `line`（竖向指示线）；同样不画 Y 轴坐标值块（第 117-B7 轮）
      axisPointer: { type: 'line' },
      // 自定义 formatter：既要金额，也要「占当月合计的比例」。
      //
      // 字号不写死像素：formatter 产出的是**内联 HTML 字符串**，拿不到 scoped CSS，
      // 也读不到 CSS 变量（ECharts 在 canvas 外的 tooltip 容器里渲染）。
      // 用 `font-size:inherit` 让每行继承 ECharts tooltip 容器的字号（12px），
      // 主题换字号时 Tooltip 会跟着变，且不新增字面值。
      formatter: (params: any) => {
        const arr = Array.isArray(params) ? params : [params]
        if (!arr.length) return ''
        const idx = Number(arr[0]?.dataIndex) || 0
        const total = totals[idx] || 0
        const head = `<div style="font-size:inherit;color:${p.text};margin-bottom:4px">${arr[0]?.axisValueLabel || ''}</div>`
        const rows = arr
          .filter((it: any) => it?.value !== null && it?.value !== undefined)
          .map((it: any) => {
            const v = Number(it.value) || 0
            const pct = total > 0 ? (v / total) * 100 : 0
            return `<div style="display:flex;align-items:center;gap:6px;font-size:inherit;line-height:18px">
              <span style="width:8px;height:8px;border-radius:var(--app-radius-xs);background:${it.color};flex-shrink:0"></span>
              <span style="flex:1;color:${p.text}">${it.seriesName}</span>
              <span style="font-variant-numeric:tabular-nums;color:${p.text}">${axisMoney(v)}</span>
              <span style="font-variant-numeric:tabular-nums;color:${p.text};opacity:.6;min-width:38px;text-align:right">${pct.toFixed(0)}%</span>
            </div>`
          })
          .join('')
        return head + rows
      },
    },
    // 图例关闭：顶部胶囊已经承担「图例 + 开关」双重职责，
    // 再放一个 ECharts legend 会出现两套开关，且 scroll 型 legend 会吃掉 20px 高度。
    legend: { show: false },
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
      axisPointer: { show: false },
    },
    series: series.map((s) => ({
      name: s.name,
      type: 'line',
      data: s.values,
      smooth: true,
      symbol: 'circle',
      symbolSize: 4,
      lineStyle: { width: 1.8, color: colorOf(s.name) },
      itemStyle: { color: colorOf(s.name) },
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
/*
  胶囊条：单行横向滚动（第 117-B4 轮）。
  车牌可能有 20+ 个，`flex-wrap:wrap` 会把它撑成 3~4 行，图表高度被吃到 120px 以下；
  改为 nowrap + overflow-x，条高恒定 22px，图表始终拿到剩余全部高度。
*/
.ms-chips {
  display: flex;
  flex-wrap: nowrap;
  gap: 4px;
  padding-bottom: 6px;
  flex-shrink: 0;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
}
.ms-chips::-webkit-scrollbar { display: none; }
.ms-chip {
  flex-shrink: 0;
  padding: 2px 8px;
  font-size: var(--app-text-xs);
  line-height: 18px;
  color: var(--td-text-color-secondary);
  background: var(--td-bg-color-secondarycontainer);
  border: 1px solid transparent;
  border-radius: var(--app-radius-xs);
  cursor: pointer;
  white-space: nowrap;
  transition: color var(--app-motion-base), background-color var(--app-motion-base), border-color var(--app-motion-base);
}
.ms-chip.is-on {
  color: var(--td-brand-color);
  background: var(--td-bg-color-container);
  border-color: var(--td-brand-color);
}
.ms-chart { flex: 1; min-height: 140px; width: 100%;   /*
    裁剪到容器内（第 117-B7 轮）：ECharts 的 tooltip 是绝对定位 div，
    隐藏后（opacity:0）仍保留上次的宽度与坐标；容器变窄后它会停在
    容器外、把页面撑出横向滚动条。tooltip 已设 confine（限制在图表内），
    所以这里裁剪不会切掉任何可见内容。
  */
  overflow: hidden;
}
</style>
