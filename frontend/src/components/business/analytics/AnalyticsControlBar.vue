<!--
  44px 吸顶控制条（第 117-B 轮）。

  形态定版：**左（折叠开关 + 视角名 + 粒度 + 年份 + 同比 + 口径）｜右（4 个输出动作）**。

  两条规范：
    · §10「主操作唯一实心绿底」：整条上只有 `AI 规划` 是实心品牌绿，
      导出 / 打印 / 图文报告一律白底描边；否则一屏四个绿按钮，用户不知道该点哪个。
    · 年份下拉 `clearable:false`：年份是分析的前提条件，允许清空会出现
      「年份为空但图还在画」的矛盾状态。
-->
<template>
  <div class="cb" data-analytics-control-bar>
    <div class="cb__left">
      <t-button
        size="small" variant="text" shape="square" class="cb__collapse"
        :title="collapsed ? '展开视角栏' : '收起视角栏'" data-analytics-nav-toggle
        @click="emit('toggle-nav')"
      >
        <template #icon><t-icon name="view-list" size="16px" /></template>
      </t-button>

      <div class="cb__scope" :title="scopeTitle">
        <span class="cb__scope-name" data-analytics-scope-title>{{ scopeTitle }}</span>
        <span class="cb__scope-sub" data-analytics-scope-sub>{{ subtitle }}</span>
      </div>

      <t-radio-group
        :value="granularity" variant="default-filled" size="small"
        data-analytics-granularity @change="onGranularity"
      >
        <t-radio-button value="month">按月</t-radio-button>
        <t-radio-button value="quarter">按季</t-radio-button>
        <t-radio-button value="half_year">按半年</t-radio-button>
        <t-radio-button value="year">按年</t-radio-button>
      </t-radio-group>

      <t-select
        :value="year" :options="yearSelectOptions" size="small" class="cb__year"
        :clearable="false" data-analytics-year @change="onYear"
      />

      <label class="cb__switch" title="叠加去年同期对比">
        <span class="cb__switch-label">同比去年</span>
        <t-switch :value="comparePrevYear" size="small" data-analytics-compare
          @change="onCompare" />
      </label>

      <t-radio-group
        :value="basis" variant="default-filled" size="small"
        data-analytics-basis @change="onBasis"
      >
        <t-radio-button value="total">价税合计</t-radio-button>
        <t-radio-button value="amount">不含税</t-radio-button>
      </t-radio-group>
    </div>

    <div class="cb__right">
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
        导出对比表
      </t-button>
      <t-button size="small" variant="outline" data-analytics-print @click="emit('print')">
        <template #icon><t-icon name="print" size="14px" /></template>
        打印
      </t-button>
      <t-button size="small" variant="outline" :loading="reporting" data-analytics-report
        @click="emit('report')">
        <template #icon><t-icon name="file" size="14px" /></template>
        生成图文报告
      </t-button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { AnalyticsBasis, AnalyticsGranularity } from '@/api/invoice-analytics'

const props = withDefaults(defineProps<{
  scopeTitle: string
  subtitle?: string
  granularity: AnalyticsGranularity
  year: number
  yearOptions: number[]
  basis: AnalyticsBasis
  comparePrevYear: boolean
  collapsed?: boolean
  blueprintLoading?: boolean
  exporting?: boolean
  reporting?: boolean
}>(), {
  subtitle: '',
  collapsed: false,
  blueprintLoading: false,
  exporting: false,
  reporting: false,
})

const emit = defineEmits<{
  (e: 'toggle-nav'): void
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
.cb {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: 44px;
  min-height: 44px;
  padding: 0 12px;
  background: var(--td-bg-color-container);
  border-bottom: 1px solid var(--td-component-stroke);
  flex-wrap: nowrap;
  overflow: hidden;
}
.cb__left {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  flex-wrap: nowrap;
}
.cb__collapse { flex-shrink: 0; color: var(--td-text-color-secondary); }
.cb__scope {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  max-width: 300px;
  flex-shrink: 1;
}
.cb__scope-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--td-text-color-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cb__scope-sub {
  font-size: 11px;
  color: var(--td-text-color-placeholder);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cb__year { width: 100px; flex-shrink: 0; }
.cb__switch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  cursor: pointer;
}
.cb__switch-label {
  font-size: 12px;
  color: var(--td-text-color-secondary);
  white-space: nowrap;
}
.cb__right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

/* 1280 窄屏：收紧间距并隐藏副标题，保证 44px 单行不溢出 */
@media (max-width: 1440px) {
  .cb__left { gap: 8px; }
  .cb__scope-sub { display: none; }
}
@media (max-width: 1320px) {
  .cb__switch-label { display: none; }
}
</style>