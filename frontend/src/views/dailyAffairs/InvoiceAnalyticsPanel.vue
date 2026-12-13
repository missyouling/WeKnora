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
  <StandardSmartAnalytics
    :kb-id="kbId" :company-name="companyName"
    @drill="(payload) => emit('drill', payload)"
    @open-detail="(record) => emit('open-detail', record)"
  />
</template>

<script setup lang="ts">
import { StandardSmartAnalytics } from '@/components/business/standard'
import type { AnalyticsDrillRecord } from '@/api/invoice-analytics'

withDefaults(defineProps<{
  kbId: string
  /** 报告抬头公司名（默认「本组织」，页面可从组织设置传入）。 */
  companyName?: string
}>(), {
  companyName: '本组织',
})

const emit = defineEmits<{
  /** 业务穿透：跳发票列表 / 历史记录。 */
  (e: 'drill', payload: {
    category?: string
    cardId?: string
    seller?: string
    keyword?: string
    history?: boolean
  }): void
  /** 打开某张原始票据的详情抽屉（由页面复用既有抽屉）。 */
  (e: 'open-detail', record: AnalyticsDrillRecord): void
}>()
</script>