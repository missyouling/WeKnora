<!--
  发票「数据分析」适配层（第 117-B 轮重写）。

  ============================ 本文件只剩一件事 ============================

  把发票业务的两个上下文喂给中台工作台，并把两个穿透请求抛回业务页：

    · 传入：`kbId`（数据范围）、`companyName`（报告抬头）；
    · 抛出：`drill`（跳业务列表 / 历史记录）、`open-detail`（打开发票详情抽屉）。

  为什么把上一版的 1,851 行删掉：
    上一版把「筛选栏 / 4 张 KPI 卡 / 5 张固定图 / 异常长表 / 导出」全写在本文件里，
    导致 ① 换个业务模块就要复制一遍；② 同一个「分期同比」有三套实现；
    ③ 数据接口一换，UI 与取数逻辑纠缠在同一个文件里无法分别测试。
    现在 ①②③ 全部收敛到 `components/business/analytics/`，
    发票侧只留这一层薄适配 —— 任何业务模块接入都只需再写一个同样薄的适配层。
-->
<template>
  <!--
    高度容器（第 117-B6 轮：消除双滚动条）。

    工作台根组件 `.ssa` 用 `flex:1 + min-height:0` 填满父级剩余空间，
    因此**必须**给它一个确定高度的 flex 父级，否则 `flex:1` 在普通文档流里
    同样退化成内容高度，页面与画布会各出一条滚动条。
    这里包一层 `flex:1; min-height:0; overflow:hidden`：
      · `flex:1`  —— 吃掉业务页主区剩余高度；
      · `min-height:0` —— flex 子项默认 `min-height:auto`，不加这条会被内容顶开；
      · `overflow:hidden` —— 本层不滚动，唯一滚动交给工作台内的画布。
  -->
  <div class="ia-host" data-invoice-analytics-host>
    <StandardSmartAnalytics
      :kb-id="kbId" :company-name="companyName" :initial-context="initialContext"
      @drill="(payload) => emit('drill', payload)"
      @open-detail="(record) => emit('open-detail', record)"
    />
  </div>
</template>

<script setup lang="ts">
import { StandardSmartAnalytics } from '@/components/business/standard'
import type { AnalyticsDrillRecord } from '@/api/invoice-analytics'
import type { AnalyticsContextSnapshot } from '@/components/business/analytics/useAnalyticsWorkspace'

withDefaults(defineProps<{
  kbId: string
  /** 报告抬头公司名（默认「本组织」，页面可从组织设置传入）。 */
  companyName?: string
  /**
   * 初始分析上下文（第 117-B11 轮）。
   *
   * 业务列表点「← 返回数据分析」时传入穿透前的快照，工作台据此恢复原视角。
   */
  initialContext?: AnalyticsContextSnapshot | null
}>(), {
  companyName: '本组织',
  initialContext: null,
})

const emit = defineEmits<{
  /** 业务穿透：跳发票列表 / 历史记录。 */
  (e: 'drill', payload: {
    category?: string
    cardId?: string
    seller?: string
    keyword?: string
    history?: boolean
    context?: AnalyticsContextSnapshot
  }): void
  /** 打开某张原始票据的详情抽屉（由页面复用既有抽屉）。 */
  (e: 'open-detail', record: AnalyticsDrillRecord): void
}>()
</script>

<style scoped>
/* 唯一滚动容器的「宿主」：只负责给出确定高度，自己不滚动 */
.ia-host {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
</style>