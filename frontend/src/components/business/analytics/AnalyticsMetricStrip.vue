<!--
  64px 紧凑指标条（第 117-B 轮）。

  形态定版：**单行白底细描边 + 4 格细竖线分隔**。

  为什么废掉 4 张 140px 巨型 KPI 卡：
    旧版 4 张大卡占掉整屏第一屏的高度，而它们承载的信息只有 4 个数字 ——
    用户要滚到第二屏才能看到真正的图表。分析页的主角是图，不是数字卡。
    现在压到 64px 单行：数字照样齐全（含同比/环比/副指标），
    首屏立刻能看见主图，这才符合「图表优先」的信息层级。
-->
<template>
  <section class="metric" data-analytics-metric-strip>
    <!-- ① 本期支出 -->
    <div class="metric__cell" data-metric-cell="total">
      <span class="metric__label">本期支出</span>
      <div class="metric__row">
        <span class="metric__value">{{ compact(metric.total_amount) }}</span>
        <span v-if="metric.yoy_pct !== null" class="metric__delta" :class="toneClass(metric.yoy_pct)">
          同比 {{ growth(metric.yoy_pct) }}
        </span>
      </div>
      <span class="metric__sub">
        环比 {{ growth(metric.mom_pct) }} · 不含税 {{ compact(metric.amount) }}
      </span>
    </div>

    <!-- ② 进项税额 -->
    <div class="metric__cell" data-metric-cell="tax">
      <span class="metric__label">进项税额</span>
      <div class="metric__row">
        <span class="metric__value">{{ compact(metric.tax) }}</span>
        <span v-if="metric.effective_tax_rate !== null" class="metric__delta">
          税率 {{ rate(metric.effective_tax_rate) }}
        </span>
      </div>
      <span class="metric__sub">
        有税额票据占比 {{ rate(metric.taxable_ratio) }}
      </span>
    </div>

    <!-- ③ 有效票据 -->
    <div class="metric__cell" data-metric-cell="count">
      <span class="metric__label">有效票据</span>
      <div class="metric__row">
        <span class="metric__value">{{ metric.invoice_count }}</span>
        <span class="metric__delta">张</span>
      </div>
      <span class="metric__sub">
        单票均额 {{ compact(metric.avg_amount) }} · 来源 {{ metric.file_count }} 份
      </span>
    </div>

    <!-- ④ 数据核查（0 项显示「正常」，>0 显示告警数字并可滑出抽屉） -->
    <button
      type="button" class="metric__cell metric__cell--check"
      :class="{ 'is-clean': count === 0, 'is-warn': count > 0 }"
      :disabled="count === 0"
      data-metric-cell="exception" data-analytics-exception-entry
      :title="count === 0 ? '当前视角未发现异常票据' : '查看异常明细'"
      @click="emit('open-exceptions')"
    >
      <span class="metric__label">数据核查</span>
      <div class="metric__row">
        <span v-if="count === 0" class="metric__value metric__value--ok" data-metric-exception-clean>
          正常
        </span>
        <template v-else>
          <span class="metric__value metric__value--warn" data-metric-exception-count>
            {{ count }} 项
          </span>
          <t-icon name="chevron-right" size="16px" class="metric__arrow" />
        </template>
      </div>
      <span class="metric__sub">{{ checkSub }}</span>
    </button>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { AnalyticsExceptionCounts, AnalyticsMetricStrip } from '@/api/invoice-analytics'

const props = defineProps<{
  metric: AnalyticsMetricStrip
  exceptionCounts: AnalyticsExceptionCounts
}>()

const emit = defineEmits<{ (e: 'open-exceptions'): void }>()

/** 异常总数（以后端计数为准，不信 metric_strip 的冗余字段）。 */
const count = computed(() => Number(props.exceptionCounts?.total) || 0)

const checkSub = computed(() => {
  const c = props.exceptionCounts
  if (!c || count.value === 0) return '提取 / 重复 / 缺失均无'
  const parts: string[] = []
  if (c.extract_failed) parts.push(`提取 ${c.extract_failed}`)
  if (c.duplicate) parts.push(`重复 ${c.duplicate}`)
  if (c.missing_fields) parts.push(`缺失 ${c.missing_fields}`)
  if (c.monthly_spike) parts.push(`突增 ${c.monthly_spike}`)
  return parts.join(' · ')
})

/** 金额紧凑：≥1 亿用亿、≥1 万用万，其余保留 2 位。 */
function compact(v: number | null | undefined): string {
  const n = Number(v)
  if (!Number.isFinite(n)) return '--'
  if (Math.abs(n) >= 1e8) return `${(n / 1e8).toFixed(2)}亿`
  if (Math.abs(n) >= 1e4) return `${(n / 1e4).toFixed(1)}万`
  return n.toFixed(2)
}

/** 百分比：缺失显示 `--`（不是 0%）。 */
function rate(v: number | null | undefined): string {
  if (v === null || v === undefined) return '--'
  const n = Number(v)
  return Number.isFinite(n) ? `${n.toFixed(2)}%` : '--'
}

function growth(v: number | null | undefined): string {
  if (v === null || v === undefined) return '--'
  const n = Number(v)
  if (!Number.isFinite(n)) return '--'
  return `${n > 0 ? '+' : ''}${n.toFixed(1)}%`
}

function toneClass(v: number | null | undefined): string {
  if (v === null || v === undefined) return ''
  return Number(v) >= 0 ? 'is-up' : 'is-down'
}
</script>

<style scoped>
.metric {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  height: 64px;
  min-height: 64px;
  background: var(--td-bg-color-container);
  border: 1px solid var(--td-component-stroke);
  border-radius: var(--td-radius-medium, 10px);
  overflow: hidden;
}
.metric__cell {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
  min-width: 0;
  padding: 6px 16px;
  border: 0;
  border-left: 1px solid var(--td-component-stroke);
  background: none;
  text-align: left;
  font: inherit;
}
.metric__cell:first-child { border-left: 0; }
.metric__cell--check {
  cursor: pointer;
  transition: background-color 0.2s;
}
.metric__cell--check:disabled { cursor: default; }
.metric__cell--check.is-warn:hover { background: var(--td-bg-color-secondarycontainer); }

.metric__label {
  font-size: 11px;
  line-height: 1.2;
  color: var(--td-text-color-placeholder);
  white-space: nowrap;
}
.metric__row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.metric__value {
  font-size: 20px;
  line-height: 1.15;
  font-weight: 500;
  color: var(--td-text-color-primary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.metric__value--ok { font-size: 18px; color: var(--td-brand-color); }
.metric__value--warn { font-size: 18px; color: var(--td-warning-color); }
.metric__delta {
  font-size: 11px;
  color: var(--td-text-color-placeholder);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.metric__delta.is-up { color: var(--td-brand-color); }
.metric__delta.is-down { color: var(--td-text-color-secondary); }
.metric__arrow { color: var(--td-text-color-placeholder); }
.metric__sub {
  font-size: 11px;
  line-height: 1.2;
  color: var(--td-text-color-placeholder);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

@media (max-width: 1320px) {
  .metric__cell { padding: 6px 12px; }
  .metric__value { font-size: 18px; }
  .metric__sub { font-size: 10px; }
}
</style>