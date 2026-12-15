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
  /** 当前查询年份（Tooltip 标题「2026年6月」用；第 117-B9 轮）。 */
  year?: number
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

/** 财务精度金额：千分位 + 两位小数。 */
function fmtExact(v: number): string {
  const n = Number(v) || 0
  return n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/** 简写（万/亿），用于 Tooltip 括号注与柱顶标签对照。 */
function fmtWan(v: number): string {
  const n = Number(v) || 0
  const abs = Math.abs(n)
  if (abs >= 1e8) return `${(n / 1e8).toFixed(2)}亿`
  if (abs >= 1e4) return `${(n / 1e4).toFixed(1)}万`
  return n.toFixed(2)
}

/**
 * 柱顶数值标签配置（第 117-B9 轮）。
 *
 * 12 个月双柱时每根柱宽约 20px，横向写「54.4万」必然与相邻柱/对侧柱压字：
 * 因此 ≥8 个分类统一旋转 90° 竖排（每列只占约 10px 宽），字号固定 10px。
 */
function valueLabelConfig(color: string, count: number): any {
  if (!props.showValueLabel) return { show: false }
  const vertical = count >= 8
  return {
    show: true,
    position: 'top',
    distance: 4,
    rotate: vertical ? 90 : 0,
    align: vertical ? 'left' : 'center',
    verticalAlign: vertical ? 'middle' : 'bottom',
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
      /*
        柱顶数值（第 117-B9 轮：本期绿柱与去年同期灰柱**同步**开启）。

        旧版只标本期：读者看「今年 54.4 万」时还要自己去找下面那根灰柱的
        高度，同比对比少了另一半数字。现在两个系列共用同一套紧凑标签配置
        （10px；≥8 个分类时旋转 90° 竖排），绿灰两柱各标自己的值，互不压字。
      */
      label: valueLabelConfig(p.text, labels.length),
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
      // 去年同期灰柱与本期同步显示柱顶数值（第 117-B9 轮）
      label: valueLabelConfig(p.text, labels.length),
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
      top: props.showValueLabel ? 50 : 26,
      bottom: 0,
      containLabel: true,
    },
    /*
      轴指示器：从 `cross` 改为 `shadow`（第 117-B7 轮）。

      `cross` 会同时在 X 轴与 Y 轴画出十字虚线，并在左右 Y 轴生成一个
      深蓝底的坐标值块（如 673,103.45）——它随鼠标上下乱跑，既遮挡刻度
      又与 tooltip 里的数值重复。`shadow` 只在当前类目上打一条竖向阴影带，
      鼠标停在哪根柱子上就从视觉上框住哪一组，配上 tooltip 已经足够。
    */
    /*
      Tooltip（第 117-B9 轮：财务精度）。

      旧版走默认 axis 聚合 + `axisMoney`，只显示「54万 / -5」这类粗糙值：
        · 读者拿不到两位小数的对账金额；
        · 「同比」只给一个数，没有差额与方向箭头；
        · 也看不出这条数属于哪一年哪一期。
      现在自定义 formatter 出四行：年份+期间、本期精确金额（括号注万）、
      去年同期精确金额、同比变化（↑/↓ + 百分比 + 增减额）。
    */
    tooltip: {
      trigger: 'axis',
      confine: true,
      axisPointer: { type: 'shadow' },
      formatter: (params: any) => {
        const list = Array.isArray(params) ? params : [params]
        if (!list.length) return ''
        const idx = Number(list[0]?.dataIndex ?? 0)
        const lb = String(list[0]?.axisValue ?? labels[idx] ?? '')
        const year = props.year || new Date().getFullYear()
        const cur = Number(current[idx]) || 0
        const prev = Number(previous[idx]) || 0
        const dot = (c: string) =>
          `<span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${c};margin-right:6px"></span>`
        const lines: string[] = [
          `<div style="font-weight:600;margin-bottom:4px;color:${p.text}">${year}年${lb}</div>`,
          `<div style="color:${p.text}">${dot(p.brand)}本期支出：¥${fmtExact(cur)} 元` +
            `${Math.abs(cur) >= 1e4 ? `（${fmtWan(cur)}）` : ''}</div>`,
        ]
        if (props.showPrevYear) {
          lines.push(
            `<div style="color:${p.text}">${dot(p.neutral)}去年同期：¥${fmtExact(prev)} 元` +
              `${Math.abs(prev) >= 1e4 ? `（${fmtWan(prev)}）` : ''}</div>`,
          )
          if (prev > 0) {
            const diff = cur - prev
            const pct = (diff / prev) * 100
            const arrow = diff >= 0 ? '↑' : '↓'
            const pctTxt = `${pct >= 0 ? '+' : '-'}${Math.abs(pct).toFixed(1)}%`
            const diffTxt = `${diff >= 0 ? '+' : '-'}¥${fmtExact(Math.abs(diff))}`
            lines.push(
              `<div style="color:${p.text};margin-top:2px">同比变化：${arrow} ${pctTxt} (${diffTxt})</div>`,
            )
          } else {
            lines.push(`<div style="color:${p.text};margin-top:2px">同比变化：--</div>`)
          }
        }
        return lines.join('')
      },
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
        // 显式关掉 Y 轴指示器（含它的坐标值块）—— 见 tooltip 注释
        axisPointer: { show: false },
      },
      {
        type: 'value',
        show: hasYoy && props.showPrevYear,
        axisLabel: { color: p.text, fontSize: 11, formatter: '{value}%' },
        splitLine: { show: false },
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
  /*
    裁剪到容器内（第 117-B7 轮）：ECharts 的 tooltip 是绝对定位 div，
    隐藏后（opacity:0）仍保留上次的宽度与坐标；容器变窄后它会停在
    容器外、把页面撑出横向滚动条。tooltip 已设 confine（限制在图表内），
    所以这里裁剪不会切掉任何可见内容。
  */
  overflow: hidden;
}
</style>