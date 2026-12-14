<!--
  标准积木 ⑤：构成环形 + 右侧限高排行（第 117-B 轮）。

  形态定版：**左环（无内部 legend）+ 右侧限高可滚动排行**。

  两条硬约束来自真实事故：
    ① 环形图**禁止启用 ECharts 内置 legend** —— 分类一多，legend 会自动
       折行并压在环上方，遮挡扇区（第 116.5 轮真机复现）。排行放右侧，
       限高滚动，永不越界。
    ② 单色阶扇区（品牌绿的不同透明度），不是多色彩虹 —— 深浅本身表达份额。
-->
<template>
  <div class="bd-widget">
    <div ref="el" class="bd-chart" data-breakdown-donut-chart />
    <div class="bd-legend" data-breakdown-legend>
      <button
        v-for="(item, i) in items" :key="`${item.name}-${i}`" type="button"
        class="bd-row" :data-breakdown-row="i"
        :title="`${item.name} · ${item.count} 张`" @click="emit('select', i)"
      >
        <span class="bd-dot" :style="{ background: sliceColor(i) }" />
        <span class="bd-name">{{ item.name }}</span>
        <span class="bd-amount">{{ fmtMoney(item.amount) }}</span>
        <span class="bd-ratio">{{ fmtPct(item.ratio) }}</span>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { EChartsCoreOption } from 'echarts'
import type { AnalyticsRankItem } from '@/api/invoice-analytics'
import { categoricalColor, chartPalette } from '@/views/dailyAffairs/chartTheme'
import { useChartHost } from '../useChartHost'

const props = defineProps<{
  widgetId: string
  data: { breakdown?: AnalyticsRankItem[] }
}>()

const emit = defineEmits<{ (e: 'select', index: number): void }>()

const el = ref<HTMLElement | null>(null)
const host = useChartHost(props.widgetId, el)
let bound = false

const items = computed<AnalyticsRankItem[]>(() => props.data.breakdown || [])

/**
 * 扇区颜色：取商务分类色板（第 117-B3 轮）。
 *
 * 旧实现是「品牌绿按透明度分 6 档」，结果 电费/油费/水费/气费 是四块深浅
 * 不同的绿 —— 读者必须比对亮度才能分辨，图例圆点几乎同色。
 * 现在改为色相拉开的多色板：相邻扇区色相角差 ≥ 30°，打印成灰度也有明度差。
 * 第 8 色之后循环回第一色（`categoricalColor` 已处理越界）。
 */
function sliceColor(i: number): string {
  return categoricalColor(i)
}

function buildOption(): EChartsCoreOption {
  const p = chartPalette()
  const data = items.value.map((it, i) => ({
    name: it.name,
    value: Number(it.amount) || 0,
    itemStyle: { color: sliceColor(i), borderColor: 'transparent', borderWidth: 0 },
  }))
  return {
    animationDuration: 400,
    animationDurationUpdate: 350,
    // 必须关闭内置 legend：它会自撑高度并压住扇区。
    legend: { show: false },
    tooltip: {
      trigger: 'item',
      formatter: (params: any) => {
        const v = Number(params?.value) || 0
        const pct = Number(params?.percent) || 0
        return `${params?.name || ''}<br/>${fmtMoney(v)} 元 · ${pct.toFixed(1)}%`
      },
    },
    series: [
      {
        type: 'pie',
        radius: ['56%', '86%'],
        center: ['50%', '50%'],
        avoidLabelOverlap: true,
        label: { show: false },
        labelLine: { show: false },
        // 扇区之间留 1px 白缝：多色相邻时靠缝隙切分，不靠描边色（描边会脏）
        itemStyle: { borderColor: p.canvas, borderWidth: 1 },
        emphasis: {
          scaleSize: 4,
          itemStyle: { shadowBlur: 0 },
        },
        data,
      },
    ],
  }
}

function bind() {
  const inst = host.instance()
  if (!inst || bound) return
  bound = true
  inst.off('click')
  inst.on('click', (params: any) => {
    if (typeof params?.dataIndex === 'number') emit('select', params.dataIndex)
  })
}

function render() {
  if (host.render(buildOption())) bind()
}

watch(() => props.data, render, { deep: true, immediate: true, flush: 'post' })

onBeforeUnmount(() => {
  host.instance()?.off('click')
})

function fmtMoney(v: number): string {
  const n = Number(v)
  if (!Number.isFinite(n)) return '--'
  return n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

function fmtPct(v: number): string {
  const n = Number(v)
  return Number.isFinite(n) ? `${n.toFixed(1)}%` : '--'
}
</script>

<style scoped>
.bd-widget {
  display: grid;
  grid-template-columns: minmax(0, 0.86fr) minmax(0, 1.14fr);
  gap: 12px;
  height: 100%;
  min-height: 0;
}
.bd-chart { width: 100%; height: 100%; min-height: 150px; }
.bd-legend {
  min-height: 0;
  height: 100%;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}
.bd-row {
  display: grid;
  grid-template-columns: 8px minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 26px;
  min-height: 26px;
  padding: 0 4px;
  background: none;
  border: 0;
  border-radius: 4px;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.15s;
}
.bd-row:hover { background: var(--td-bg-color-secondarycontainer); }
.bd-dot { width: 8px; height: 8px; border-radius: 2px; }
.bd-name {
  font-size: 12px;
  color: var(--td-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bd-amount,
.bd-ratio {
  font-size: 11px;
  color: var(--td-text-color-secondary);
  font-variant-numeric: tabular-nums;
}
.bd-ratio { min-width: 40px; text-align: right; color: var(--td-text-color-placeholder); }
</style>