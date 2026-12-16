<!--
  标准积木 ⑤：构成环形 + 右侧限高排行（第 117-B4 轮：扇区 ↔ 行双向联动）。

  形态定版：**左环（无内部 legend）+ 右侧限高可滚动排行**。

  两条硬约束来自真实事故：
    ① 环形图**禁止启用 ECharts 内置 legend** —— 分类一多，legend 会自动
       折行并压在环上方，遮挡扇区（第 116.5 轮真机复现）。排行放右侧，
       限高滚动，永不越界。
    ② 单色阶扇区会让读者分不清谁是谁（第 117-B3 轮改为多色板）。

  第 117-B4 轮补的是「看哪 ↔ 是哪」的对应关系：
    右侧排行有 8 行、环形只有 8 个扇区，色块相同但位置完全不同 ——
    读者要把视线在左右之间来回找。现在：
      · 悬停某行 → 对应扇区放大并弹出数值（`highlight` + `showTip`）；
      · 悬停某扇区 → 对应行高亮（`activeIndex`）。
    联动只做视觉，不改选中状态（点行仍然是穿透）。
-->
<template>
  <div class="bd-widget" :class="{ 'is-chart-only': !showLegend }" data-breakdown-donut>
    <div ref="el" class="bd-chart" data-breakdown-donut-chart />
    <div v-if="showLegend" class="bd-legend-wrap">
      <!--
        表头（第 117-B7 轮）：`分类 | 金额 | 占比`。

        上一版列表没有表头，读者要靠数字的形状去猜「右边这两列是金额还是占比」；
        加上表头后三列语义自明，也让列宽分配有据可依（金额列右对齐、占比列窄列）。
      -->
      <div class="bd-head" data-breakdown-head>
        <span class="bd-head__dot" aria-hidden="true" />
        <span class="bd-head__name">分类</span>
        <span class="bd-head__amount">金额</span>
        <span class="bd-head__ratio">占比</span>
      </div>
      <div class="bd-legend" data-breakdown-legend>
        <button
          v-for="(item, i) in items" :key="`${item.name}-${i}`" type="button"
          class="bd-row" :class="{ 'is-active': i === activeIndex }"
          :data-breakdown-row="i"
          :title="`${item.name} · ${item.count} 张`"
          @click="emit('select', i)"
          @mouseenter="onRowEnter(i)"
          @mouseleave="onRowLeave"
          @focus="onRowEnter(i)"
          @blur="onRowLeave"
        >
          <span class="bd-dot" :style="{ background: sliceColor(i) }" />
          <span class="bd-name">{{ item.name }}</span>
          <span class="bd-amount">{{ fmtMoney(item.amount) }}</span>
          <span class="bd-ratio">{{ fmtPct(item.ratio) }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { EChartsCoreOption } from 'echarts'
import type { AnalyticsRankItem } from '@/api/invoice-analytics'
import { categoricalColor, chartPalette } from '@/views/dailyAffairs/chartTheme'
import { useChartHost, axisMoney } from '../useChartHost'

const props = withDefaults(defineProps<{
  widgetId: string
  data: { breakdown?: AnalyticsRankItem[] }
  /** 是否渲染右侧图例列表（第 117-B9 轮：单分类左饼右表时只用左环，图例由右表承担）。 */
  showLegend?: boolean
  /** 外部联动高亮下标（-1 表示无；用于表格 ↔ 饼图双向高亮）。 */
  hoverIndex?: number
  /**
   * 兼容位（第 117-B11 轮起无实际作用）。
   *
   * 第 117-B10 轮它控制「是否常显全部标签」；第 117-B11 轮改为**所有饼图
   * 一律默认全引出 + 焦点独显**，因此这个开关不再需要分支。
   * 保留 prop 只为不破坏既有调用方（BlueprintRenderer 仍传 `:always-label`），
   * 后续清理时可一并移除。
   */
  alwaysLabel?: boolean
}>(), {
  showLegend: true,
  hoverIndex: -1,
  alwaysLabel: false,
})

const emit = defineEmits<{
  (e: 'select', index: number): void
  (e: 'hover', index: number): void
  (e: 'leave'): void
}>()

const el = ref<HTMLElement | null>(null)
const host = useChartHost(props.widgetId, el)
let bound = false

const items = computed<AnalyticsRankItem[]>(() => props.data.breakdown || [])

/**
 * 当前联动高亮的扇区下标（-1 = 无）。
 *
 * 只存「视觉焦点」，不存「选中」：选中由点击触发并向上抛（切视角/穿透），
 * 两者混在一个变量里会导致「鼠标划过就把视角切了」。
 */
const activeIndex = ref(-1)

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
    /*
      浮窗彻底关闭（第 117-B7 轮）。

      环形图本身已经有「激活扇区引线标签」给出名称 + 金额 + 占比，
      再弹一个白色浮窗就是同一信息的第二份表达 —— 而且浮窗会盖住圆环
      与旁边列表（真机截图里它正好压在扇区上）。关掉后：
        · 悬停扇区 → 扇区高亮 + 引线标签；
        · 悬停右侧行 → 对应扇区高亮并引线；
      信息不缺，遮挡消失。
    */
    tooltip: { show: false },
    series: [
      {
        type: 'pie',
        /*
          半径与圆心（第 117-B7 轮：并入宽表卡后放大）。

          第 117-B6 轮为了给引线留空间，把外径收到 58% —— 在当时 190px
          高的辅助卡里是对的，但并进宽表卡（240px 高、整行宽）后环显得偏小。
          现在外径放到 70%、内径 46%（环更厚更饱满），圆心回正 50%/50%：
          引线仍有余量（30% ≈ 36px > labelLine 18px + 文字一行高）。
        */
        /*
          半径与圆心（第 117-B10 轮：给「完整引出标签」留空间）。

          标签是「分类名 + ¥金额（xx.x%）」两行，最长的（如「水费发票 ¥4.5万（0.7%）」）
          约 110px 宽；旧配置 42/62 + 居中时，左右两侧只剩 ~19% 画布宽，
          标签放不下就被 ECharts 省略成 `0.7...`。
          现在外径收到 58%、圆心略左（48%）：右侧多让出一点空间给文字，
          同时给 `label.width` 显式放宽（见 label 配置），双保险不截断。
        */
        /*
          半径（第 117-B10 轮）：常显模式再收一档。

          常显时最多要引出 12 条标签（上下各 6 条），比「只引一条」需要更多
          纵向空间；外径收到 54% 后，环外上下各有约 23% 画布高可以排布文字，
          配合 `avoidLabelOverlap` 让 12 条均匀分布、互不压字。
        */
        /*
          半径（第 117-B11 轮：所有饼图都默认全引出）。

          默认态要引出全部非零扇区（分类占比最多 8 条、分期最多 12 条），
          比「只引一条」需要更多环外空间，因此统一收到 36/54；
          环外上下各约 23% 画布高用于排布文字，配合 avoidLabelOverlap 均分。
        */
        radius: ['36%', '54%'],
        center: ['48%', '50%'],
        avoidLabelOverlap: true,
        // 引导线标签（第 117-B5 轮）：
        //
        // 旧版 label 全关，读者只能靠右侧列表的色块去对应扇区 ——
        // 8 个扇区里认错一个就是读错数据。现在给**激活扇区**引出
        // 「名称 + 金额 + 占比」，平时不显示（避免 8 条线糊成一圈）。
        //
        // 为什么用 emphasis.label 而不是常显 label：常显 8 条引线在
        // 300px 高的卡片里会互相压字；只在悬浮/高亮时引一条，既清晰又不吵。
        /*
          引线标签（第 117-B9 轮：修大扇区文字压环 / 引线与文字错位）。

          旧配置 radius 46/70 + labelLine 8/10 + scaleSize 8：环几乎顶满画布，
          92.2% 的大扇区激活时标签被挤到圆环上方压住绿边，引线却甩到下方。
          现在：
            · 半径收到 42%/62%，四周留出引线安全区；
            · 引线 16 + 22（smooth 0.15）：起点紧贴扇区外缘、终点连到文字；
            · 外侧紧凑富文本：分类名 + 金额 + 占比两行，不再拿默认纯文本。
        */
        /*
          标签配置放在 series.label（show:false）+ emphasis.label 只打开 show：
          ECharts 计算外侧标签坐标与 labelLine 时使用 series.label 的
          position/formatter/rich；若这些只写在 emphasis.label 里，文字会按
          默认位置飘在顶部，而引线按 correct angle 画在底部（真机错位根因）。
        */
        label: {
          /*
            标签显隐（第 117-B11 轮：默认全引出 + 焦点独显）。

            三种状态：
              · 无焦点（activeIndex < 0）→ 全部非零扇区都显示引出标签；
              · 有焦点（悬停某行/某扇区）→ **只**显示该扇区，其余隐藏；
              · 退出焦点 → 回到全显。
            用函数式 show 而不是布尔值：ECharts 会在每次 setOption 时逐扇区
            调用它，因此 `activeIndex` 变化后重渲染即可完成「独显/恢复」，
            不必手写两套 option。
          */
          show: (params: any) => {
            const idx = params?.dataIndex
            const v = Number(params?.value) || 0
            if (v <= 0) return false // 0 值扇区无占比意义，永不标
            if (activeIndex.value < 0) return true // 无焦点 → 全显
            return idx === activeIndex.value // 有焦点 → 只显焦点项
          },
          position: 'outside',
          /*
            不截断（第 117-B10 轮）。

            ECharts 默认 `overflow: 'truncate'` 且按画布宽度自动收窄，
            于是「水费发票 ¥4.5万（0.7%）」被切成「0.7...」。
            这里显式 `overflow: 'none'` + 足够宽的 `width`：
            富文本块按内容自然撑开，绝不出现省略号。
          */
          overflow: 'none',
          width: 132,
          formatter: (params: any) => {
            const v = Number(params?.value) || 0
            const pct = Number(params?.percent) || 0
            return `{name|${params?.name || ''}}\n{val|¥${axisMoney(v)}（${pct.toFixed(1)}%）}`
          },
          rich: {
            name: { color: p.text, fontSize: 11, fontWeight: 600, lineHeight: 15, width: 132 },
            val: { color: p.text, fontSize: 11, fontWeight: 400, lineHeight: 15, width: 132 },
          },
        },
        labelLine: {
          // 与 label 同步：显隐由同一个 activeIndex 决定
          show: (params: any) => {
            const idx = params?.dataIndex
            const v = Number(params?.value) || 0
            if (v <= 0) return false
            if (activeIndex.value < 0) return true
            return idx === activeIndex.value
          },
          length: 14,
          length2: 16,
          smooth: 0.15,
          lineStyle: { color: p.axis, width: 1 },
        },
        emphasis: {
          scaleSize: 4,
          // label / labelLine 的显隐已由 series 层的 show 函数统一控制，
          // 这里只负责「焦点扇区轻度放大」，不再重复开关标签（否则会与
          // 焦点独显逻辑打架：emphasis 会把别的扇区也点亮）。
          itemStyle: { shadowBlur: 0 },
        },
        // 扇区之间留 1px 白缝：多色相邻时靠缝隙切分，不靠描边色（描边会脏）
        itemStyle: { borderColor: p.canvas, borderWidth: 1 },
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
  inst.off('mouseover')
  inst.off('mouseout')
  inst.off('globalout')
  inst.on('click', (params: any) => {
    if (typeof params?.dataIndex === 'number') emit('select', params.dataIndex)
  })
  // 扇区 → 行：悬停扇区时让右侧对应行高亮，读者不用再靠颜色去比对。
  inst.on('mouseover', (params: any) => {
    if (params?.componentType === 'series' && typeof params.dataIndex === 'number') {
      activeIndex.value = params.dataIndex
      emit('hover', params.dataIndex)
    }
  })
  inst.on('mouseout', () => {
    activeIndex.value = -1
    emit('leave')
  })
  inst.on('globalout', () => {
    activeIndex.value = -1
    emit('leave')
  })
}

function render() {
  if (host.render(buildOption())) bind()
}

/** 行 → 扇区：高亮并弹出数值提示。 */
function onRowEnter(i: number) {
  activeIndex.value = i
  host.highlight(0, i)
  emit('hover', i)
}

/** 行离开：清掉全部高亮（`downplay` + `hideTip`）。 */
function onRowLeave() {
  activeIndex.value = -1
  host.clearHighlight()
  emit('leave')
}

watch(() => props.data, render, { deep: true, immediate: true, flush: 'post' })

/*
  焦点变化必须重渲染（第 117-B11 轮）。

  label.show / labelLine.show 是函数式配置，ECharts 只在 setOption 时逐扇区
  求值。若只改 activeIndex 而不重渲染，画面上不会发生任何变化 ——
  「焦点独显」就失效了。这里用 flush:'post' 保证在 DOM/高亮更新后重算，
  并跳过 -1 → -1 之类的无意义重复。
*/
let lastActive = -1
watch(activeIndex, (idx) => {
  if (idx === lastActive) return
  lastActive = idx
  render()
})

/** 外部联动（表格行 hover → 饼图扇区高亮 / 引线标签）。 */
watch(() => props.hoverIndex, (idx) => {
  if (idx === undefined || idx < 0) {
    activeIndex.value = -1
    host.clearHighlight()
    return
  }
  activeIndex.value = idx
  host.highlight(0, idx)
})

/**
 * 供父级在「切到饼图视图」后立刻触发一次重算（第 117-B7 轮）。
 *
 * 切换用的是 v-if（重新挂载），正常路径下 ResizeObserver 会接住；
 * 但稳态下容器宽度可能刚好没变化、不触发 resize 回调，
 * 这里显式给一个入口，保证首帧就是饱满尺寸（零白屏）。
 */
function resize() {
  const inst = host.instance()
  if (inst && !inst.isDisposed()) inst.resize()
}

defineExpose({ resize })

onBeforeUnmount(() => {
  const inst = host.instance()
  inst?.off('click')
  inst?.off('mouseover')
  inst?.off('mouseout')
  inst?.off('globalout')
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
/*
  布局（第 117-B7 轮：并入宽表卡后居中收束）。

  合并到整行宽的表格卡后，若仍按 0.86:1.14 铺满 1500px，
  圆环会被拉到 600px 宽、列表也被拉得极长 —— 两者都显得空。
  现在给整体一个 `max-width: 920px` 并居中：圆环大而饱满、
  列表紧凑耐读，左右留白对称。
*/
.bd-widget {
  display: grid;
  /*
    左环给 1fr、右列表 1.05fr（第 117-B10 轮）。

    旧比例 0.86:1.14 让环只有 ~40% 宽，而引出标签要往环外侧延伸
    （左右各约 132px）—— 环一窄，两侧标签就撞到容器边缘被省略。
    现在环列稍宽，标签有地方落；总宽仍受 max-width 约束不散。
  */
  /*
    列宽（第 117-B10 轮）：左环固定占比、右列表**限宽**。

    铺满 1500px 时若两列都按 fr 分，右栏会拉到 ~800px，三列内容只占 420px，
    金额就被推到最右（真机：分类名与金额隔了半个屏）。
    这里左环取 `1fr`（吃掉剩余空间放大），右列表固定 440px —— 三列紧凑，
    余白留在环与列表之间，环也自然更大。
  */
  grid-template-columns: minmax(0, 1fr) 440px;
  gap: 32px;
  height: 100%;
  min-height: 0;
  width: 100%;
  /*
    取消 940px 居中上限（第 117-B10 轮）。

    旧版为「并入宽表卡后别被拉散」设了 940px 居中，但整行宽 1500px 时
    左右各留 ~280px 空白，环与列表挤在中间（真机截图里中间一大片空）。
    现在按容器铺满：环随列宽放大，列表也能拉开三列间距。
  */
  margin: 0;
}
.bd-chart { width: 100%; height: 100%; min-height: 150px; }

/* 只要环形（单分类左饼右表 / 不叠加右侧图例）：单列铺满、取消 920px 居中限制 */
.bd-widget.is-chart-only {
  grid-template-columns: minmax(0, 1fr);
  gap: 0;
  max-width: none;
}

/*
  图例容器（第 117-B10 轮：限制最大宽度）。

  铺满整行后右栏宽达 ~800px，而三列（分类 / 金额 / 占比）只需要约 420px ——
  金额被推到最右、与分类名之间留出一大片空白（真机截图里「电费发票」和
  「5,226,360.48」隔了半个屏）。
  给 460px 上限并左对齐：三列保持紧凑，右侧余白自然落在卡片里。
*/
.bd-legend-wrap {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

/*
  表头行（第 117-B7 轮）：`分类 | 金额 | 占比`。

  列宽与数据行共用同一套轨道（8px 圆点 / 名称 / 金额 76px / 占比 44px），
  这样表头字与下方数字在像素上逐列对齐 —— 不是「大概齐」。
  金额与占比都右对齐（tabular-nums），读者从下往上扫一列数字不会错位。
*/
.bd-head {
  display: grid;
  grid-template-columns: 8px minmax(64px, 1fr) 76px 44px;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  height: 24px;
  padding: 0 4px;
  border-bottom: 1px solid var(--td-component-stroke);
  font-size: var(--app-text-xs);
  color: var(--td-text-color-placeholder);
}
.bd-head__amount,
.bd-head__ratio { text-align: right; }

/*
  图例列表（第 117-B10 轮：取消内部滚动）。

  旧实现 `flex:1 + overflow-y:auto`：9 行 × 26px 塞进 190px 高的卡片体，
  必然出现一条内部滚动条，且底部最后一行被切半（靠 mask 渐隐掩盖）。
  滚动条在卡片内部是「页面里还有一页」的错觉，与「整页只有一个画布滚动」
  的既定原则冲突。现在列表随分类条数自然撑高，卡片高度由内容决定，
  整页只由外层画布统一滚动。
*/
.bd-legend {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
}
.bd-row {
  display: grid;
  grid-template-columns: 8px minmax(64px, 1fr) 76px 44px;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 26px;
  min-height: 26px;
  padding: 0 4px;
  background: none;
  border: 0;
  border-radius: var(--app-radius-xs);
  text-align: left;
  cursor: pointer;
  transition: background-color var(--app-motion-fast);
}
.bd-row:hover { background: var(--td-bg-color-secondarycontainer); }

/*
  联动高亮（第 117-B5 轮改用背景色阶 + 字重，不再用左侧竖条）。

  上一版用 `inset 2px` 品牌色竖条标出当前行 —— 那是典型的 side-tab 反模式：
  在圆角行上贴一条竖边，看起来像「标签页选中态」，而这里表达的其实是
  「鼠标正悬停在这一项」。现在改为：
    · 背景换成品牌浅底（与卡片形成层级）；
    · 名称加粗并转品牌色；
  两者叠加在密集的 9 行列表里足够醒目，且不与「选中」的视觉语言混淆。
*/
.bd-row.is-active { background: var(--td-brand-color-light); }
.bd-row.is-active .bd-name {
  font-weight: 600;
  color: var(--td-brand-color);
}
.bd-dot { width: 8px; height: 8px; border-radius: var(--app-radius-xs); }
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
  line-height: 1;
  color: var(--td-text-color-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bd-amount { text-align: right; }
.bd-ratio { text-align: right; color: var(--td-text-color-placeholder); }
</style>
