<!--
  双行吸顶控制头（第 117-B2 轮）。

  ============================ 形态定版 ============================

    第 1 行 32px：水平视角胶囊条（`AnalyticsScopeBar`）
    第 2 行 32px：左（粒度 / 年份 / 同比 / 口径）｜右（AI 规划 / 导出 / 打印 / 生成报告）
    总高 ≤ 76px（两行 32 + 32 + 底边 1px + 上下各留 5px 呼吸）

  三条规范：
    · §10「主操作唯一实心绿底」：整页只有 `AI 规划` 是实心品牌绿，
      导出 / 打印 / 生成报告一律白底描边；否则四个绿按钮，用户不知道点哪个。
    · 年份与分类下钻 `clearable:false`：它们是分析的前提条件，
      允许清空会出现「年份为空但图还在画」的矛盾状态。
    · 底边只有 1px 细线、无外框无阴影：控制头是「工具条」，不是卡片。
-->
<template>
  <div class="ch" data-analytics-control-bar>
    <!-- 第 1 行：视角胶囊 -->
    <div class="ch__row ch__row--scope">
      <AnalyticsScopeBar
        :root="scopeRoot" :active-key="activeKey" :loading="scopesLoading"
        :show-amount="wideEnough"
        @select="(key) => emit('select-scope', key)"
      />
    </div>

    <!-- 第 2 行：筛选与输出 -->
    <div class="ch__row ch__row--filter">
      <div class="ch__left">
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
          :value="year" :options="yearSelectOptions" size="small" class="ch__year"
          :clearable="false" data-analytics-year @change="onYear"
        />

        <label class="ch__switch" title="叠加去年同期数据">
          <t-switch :value="comparePrevYear" size="small" data-analytics-compare @change="onCompare" />
          <span class="ch__switch-label">同比</span>
        </label>

        <t-radio-group
          :value="basis" variant="default-filled" size="small"
          data-analytics-basis @change="onBasis"
        >
          <t-radio-button value="total">价税合计</t-radio-button>
          <t-radio-button value="amount">不含税</t-radio-button>
        </t-radio-group>
      </div>

      <div class="ch__right">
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
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type {
  AnalyticsBasis,
  AnalyticsGranularity,
  AnalyticsScopeNode,
} from '@/api/invoice-analytics'
import AnalyticsScopeBar from './AnalyticsScopeBar.vue'

const props = withDefaults(defineProps<{
  /** 视角树根节点（`scopes[0]`，即 module:all）。 */
  scopeRoot: AnalyticsScopeNode | null
  activeKey: string
  granularity: AnalyticsGranularity
  year: number
  yearOptions: number[]
  basis: AnalyticsBasis
  comparePrevYear: boolean
  scopesLoading?: boolean
  blueprintLoading?: boolean
  exporting?: boolean
  reporting?: boolean
}>(), {
  scopesLoading: false,
  blueprintLoading: false,
  exporting: false,
  reporting: false,
})

const emit = defineEmits<{
  (e: 'select-scope', key: string): void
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

/**
 * 一级胶囊是否显示金额。
 *
 * 窄屏（≤1440）关掉：一级卡片数量会随用户新建而增长，
 * 带金额时 4 个胶囊就吃掉整行，子分类被挤到横向滚动区外。
 */
const wideEnough = ref(true)
let mq: MediaQueryList | null = null
function syncWide(e: MediaQueryListEvent | MediaQueryList) {
  wideEnough.value = !e.matches
}
onMounted(() => {
  if (typeof window === 'undefined' || !window.matchMedia) return
  mq = window.matchMedia('(max-width: 1440px)')
  syncWide(mq)
  mq.addEventListener('change', syncWide)
})
onBeforeUnmount(() => {
  mq?.removeEventListener('change', syncWide)
  mq = null
})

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
.ch {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  padding: 5px 16px 5px;
  background: var(--td-bg-color-container);
  border-bottom: 1px solid var(--td-component-stroke);
}
.ch__row {
  display: flex;
  align-items: center;
  height: 32px;
  min-height: 32px;
  min-width: 0;
}
.ch__row--scope { gap: 8px; }
.ch__row--filter { justify-content: space-between; gap: 12px; }

.ch__left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: nowrap;
  overflow: hidden;
}
.ch__year { width: 92px; flex-shrink: 0; }
.ch__switch {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
  cursor: pointer;
}
.ch__switch-label {
  font-size: 12px;
  line-height: 1;
  color: var(--td-text-color-secondary);
  white-space: nowrap;
}
.ch__right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

/* 1280 窄屏：收紧间距，保证第 2 行不溢出 */
@media (max-width: 1320px) {
  .ch { padding: 5px 12px; }
  .ch__left { gap: 6px; }
  .ch__right { gap: 6px; }
}
</style>
