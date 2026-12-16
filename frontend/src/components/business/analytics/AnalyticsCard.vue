<!--
  分析卡片容器（第 117-B2 轮）。

  ============================ 与 StandardChartCard 的分工 ============================

  `StandardChartCard` 是**全站通用**的图表壳（16/20px 内边距、标题 + 副标题两行、
  操作区独立一行）。它服务的是「一屏两三张图」的页面，那里的呼吸感是对的。

  但分析工作台同屏要放 6 张图 + 1 张表，继续用它会立刻崩：
    · 16px 20px 内边距 × 7 个容器 = 一屏被留白吃掉 280px；
    · 「标题 + 副标题」两行头在 7 个卡片里重复 7 次，副标题还多是
      「点行展开明细」这类说明书式文案 —— 占高度、不产生信息。

  所以这里另立一个**密度专用**容器（不改 StandardChartCard：它被其它模块复用，
  且不在本轮允许改动的范围内）：
    · 内边距 12px 16px，卡片间距 12px（4px 栅格）；
    · 卡片头**恒为 28px 单行**：标题 + 内联单位/说明 + 右侧操作；
    · 零阴影、1px 描边、圆角 10px；
    · 加载/空态为覆盖式遮罩，插槽**永不卸载**（ECharts 实例绑在 DOM 上）。

  仍然保留 `data-chart-card` 锚点：既有的真机脚本按它数卡片、查重叠。
-->
<template>
  <section class="ac" :data-chart-card="chartKey" :data-analytics-card="chartKey">
    <header class="ac__head">
      <h3 class="ac__title" :title="title">{{ title }}</h3>
      <!-- 单位与辅助说明压在同一行：12px 浅灰，不占第二行 -->
      <span v-if="meta" class="ac__meta">{{ meta }}</span>
      <div class="ac__actions">
        <slot name="actions" />
      </div>
    </header>

    <!--
      高度两种模式（第 117-B10 轮）：
        · 默认固定 `height` px —— 图表要确定画布高度才能 init；
        · `auto-height` —— 表格类内容按行数自然撑开，不再出现卡片内部滚动条。
          此时不写内联高度（内联 0 会被当成显式 0），交给 `.ac__body--auto`。
    -->
    <div class="ac__body" :class="{ 'ac__body--auto': autoHeight }" :style="bodyStyle">
      <div class="ac__slot">
        <slot />
      </div>

      <!-- 覆盖式遮罩：不参与布局、不卸载插槽，仅盖在图表之上 -->
      <div v-if="loading" class="ac__overlay ac__skeleton">
        <div
          v-for="i in 3" :key="i" class="ac__skeleton-bar"
          :style="{ width: `${90 - i * 18}%` }"
        />
      </div>
      <div v-else-if="empty" class="ac__overlay ac__empty">
        <t-icon name="chart" size="18px" class="ac__empty-icon" />
        <span>{{ emptyText }}</span>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(defineProps<{
  /** 图表标识（E2E 定位与快照登记用）。 */
  chartKey?: string
  title: string
  /** 单位或辅助说明（如 `元`、`前5占 91.8%`），与标题同一行。 */
  meta?: string
  /** 图表区高度（px）。`autoHeight` 为真时忽略。 */
  height?: number
  /**
   * 高度自适应内容（第 117-B10 轮）。
   *
   * 表格类卡片用它：12 期 + 合计约 470px，固定 240px 会在卡片内部再开一条
   * 滚动条 —— 页面里出现第二条滚动条，读者分不清该滚哪个。自适应后整页
   * 只由外层画布统一滚动。
   */
  autoHeight?: boolean
  loading?: boolean
  empty?: boolean
  emptyText?: string
}>(), {
  chartKey: '',
  meta: '',
  height: 240,
  autoHeight: false,
  loading: false,
  empty: false,
  emptyText: '当前范围内没有可分析的数据',
})

const bodyStyle = computed(() => (props.autoHeight ? undefined : { height: `${props.height}px` }))
</script>

<style scoped>
.ac {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 12px 16px;
  background: var(--td-bg-color-container);
  border: 1px solid var(--td-component-stroke);
  border-radius: var(--td-radius-medium, 10px);
}

/* 单行 28px 卡片头：标题 / 说明 / 操作 三者同一基线 */
.ac__head {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 28px;
  min-height: 28px;
  flex-shrink: 0;
  min-width: 0;
}
.ac__title {
  margin: 0;
  flex-shrink: 0;
  font-size: 14px;
  font-weight: 500;
  line-height: 1.3;
  color: var(--td-text-color-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ac__meta {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  line-height: 1.3;
  color: var(--td-text-color-placeholder);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ac__actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  margin-left: auto;
}

.ac__body { position: relative; min-width: 0; }
/* 自适应高度：高度由内容决定，配合表格/列表取消内部滚动 */
.ac__body--auto { height: auto; }
.ac__slot { width: 100%; height: 100%; }
.ac__body--auto > .ac__slot { height: auto; }

.ac__overlay {
  position: absolute;
  inset: 0;
  background: var(--td-bg-color-container);
  border-radius: var(--td-radius-default, 6px);
  z-index: 1;
}
.ac__skeleton {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 12px;
  padding: 0 8px;
}
.ac__skeleton-bar {
  height: 12px;
  border-radius: 6px;
  background: var(--td-bg-color-secondarycontainer);
}
.ac__empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  font-size: 12px;
  color: var(--td-text-color-placeholder);
}
.ac__empty-icon { color: var(--td-text-color-placeholder); }
</style>
