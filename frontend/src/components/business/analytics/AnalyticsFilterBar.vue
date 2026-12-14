<!--
  筛选与输出控制栏（第 117-B5 轮：从 `AnalyticsControlBar` 拆出）。

  ============================ 为什么要拆 ============================

  第 117-B2 轮的 `AnalyticsControlBar` 是「两行合一」：
    第 1 行视角胶囊、第 2 行筛选与输出。
  它成立的前提是「胶囊 + 筛选栏」紧贴在一起，中间没有别的东西。

  本轮把 4 张独立小卡片插到两者之间，层级变成：
    视角胶囊 → 4 张小卡片 → 筛选栏 → 画布
  此时「控制头」这个整体概念已经不存在了：胶囊属于「范围」，
  小卡片属于「结果摘要」，筛选栏属于「查询参数」，三者语义各不相同，
  继续塞进一个组件里只会让 props 列表继续膨胀（现在已有 12 个）。

  因此拆成两个组件，各自只关心自己的职责：
    · `AnalyticsScopeBar` —— 视角胶囊（已有，直接复用）
    · `AnalyticsFilterBar` —— 本文件：粒度 / 年份 / 同比 / 口径 + 四个输出动作

  ============================ 三条保留的规范 ============================

  §10「主操作唯一实心绿底」：整页只有 `AI 规划` 是实心品牌绿，
  导出 / 打印 / 生成报告一律白底描边。

  年份与粒度 `clearable: false`：它们是分析的前提条件，
  允许清空会出现「年份为空但图还在画」的矛盾状态。

  底边不画线：筛选栏现在位于 4 张卡片与画布之间，
  它自己不是「区块边界」，加线会让三层看起来像三个独立区块。
-->
<template>
  <div class="fb" data-analytics-filter-bar>
    <div class="fb__left">
      <t-radio-group
        :value="granularity" variant="default-filled" size="small"
        data-analytics-granularity @change="onGranularity"
      >
        <t-radio-button value="month">按月</t-radio-button>
        <t-radio-button value="quarter">按季</t-radio-button>
        <t-radio-button value="half_year">半年</t-radio-button>
        <t-radio-button value="year">按年</t-radio-button>
      </t-radio-group>

      <t-select
        :value="year" :options="yearSelectOptions" size="small" class="fb__year"
        :clearable="false" data-analytics-year @change="onYear"
      />

      <label class="fb__switch" title="叠加去年同期数据">
        <t-switch :value="comparePrevYear" size="small" data-analytics-compare @change="onCompare" />
        <span class="fb__switch-label">同比</span>
      </label>

      <t-radio-group
        :value="basis" variant="default-filled" size="small"
        data-analytics-basis @change="onBasis"
      >
        <t-radio-button value="total">价税合计</t-radio-button>
        <t-radio-button value="amount">不含税</t-radio-button>
      </t-radio-group>
    </div>

    <div class="fb__right">
      <t-button
        size="small" theme="primary" variant="base" :loading="blueprintLoading"
        data-analytics-ai-plan @click="emit('open-blueprint')"
      >
        <template #icon><t-icon name="chart-bubble" size="14px" /></template>
        AI 规划
      </t-button>
      <t-button size="small" variant="outline" :loading="exporting" data-analytics-export
        @click="emit('export')">
        <template #icon><t-icon name="download" size="14px" /></template>
        导出
      </t-button>
      <t-button size="small" variant="outline" data-analytics-print @click="emit('print')">
        <template #icon><t-icon name="print" size="14px" /></template>
        打印
      </t-button>
      <t-button size="small" variant="outline" :loading="reporting" data-analytics-report
        @click="emit('report')">
        <template #icon><t-icon name="file" size="14px" /></template>
        生成报告
      </t-button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { AnalyticsBasis, AnalyticsGranularity } from '@/api/invoice-analytics'

const props = withDefaults(defineProps<{
  granularity: AnalyticsGranularity
  year: number
  yearOptions: number[]
  basis: AnalyticsBasis
  comparePrevYear: boolean
  blueprintLoading?: boolean
  exporting?: boolean
  reporting?: boolean
}>(), {
  blueprintLoading: false,
  exporting: false,
  reporting: false,
})

const emit = defineEmits<{
  (e: 'change-granularity', value: AnalyticsGranularity): void
  (e: 'change-year', value: number): void
  (e: 'change-basis', value: AnalyticsBasis): void
  (e: 'change-compare', value: boolean): void
  (e: 'open-blueprint'): void
  (e: 'export'): void
  (e: 'print'): void
  (e: 'report'): void
}>()

const yearSelectOptions = computed(() =>
  props.yearOptions.map((y) => ({ label: `${y} 年`, value: y })),
)

function onGranularity(v: any) {
  emit('change-granularity', String(v) as AnalyticsGranularity)
}

function onYear(v: any) {
  const n = Number(v)
  if (Number.isFinite(n) && n > 0) emit('change-year', n)
}

function onBasis(v: any) {
  emit('change-basis', (String(v) === 'amount' ? 'amount' : 'total') as AnalyticsBasis)
}

function onCompare(v: any) {
  emit('change-compare', !!v)
}
</script>

<style scoped>
.fb {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: 32px;
  min-height: 32px;
  min-width: 0;
}

.fb__left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: nowrap;
  overflow: hidden;
}
.fb__year { width: 92px; flex-shrink: 0; }
.fb__switch {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
  cursor: pointer;
}
.fb__switch-label {
  font-size: var(--app-text-sm);
  line-height: 1;
  color: var(--td-text-color-secondary);
  white-space: nowrap;
}
.fb__right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

/* 1280 窄屏：收紧间距，保证不溢出 */
@media (max-width: 1320px) {
  .fb__left { gap: 6px; }
  .fb__right { gap: 6px; }
}
</style>
