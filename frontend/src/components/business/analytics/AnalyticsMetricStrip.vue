<!--
  50px 扁平指标条（第 117-B2 轮，由 66px 卡片式压缩而来）。

  形态定版：**单行扁平条 + 4 格 1px 竖线分隔 + 上下 1px 细边**。

  为什么再去掉「卡片框感」：
    上一版是 64px 的圆角描边卡片 —— 它仍然是「4 张卡拼成 1 张卡」，
    外框 + 内框 + 每格 6px 上下内边距，加起来 66px 只承载 4 个数字。
    本轮改为一条**贴边扁条**（无圆角外框、上下各 1px 细线），
    高度压到 50px：首屏因此能同时容纳「控制头 + 指标条 + 主图 + 表格」。

  四格信息（严格按此文案，见 `.interface-design/system.md` 文案词典）：
    ① 总支出   主金额 + 同行同比/环比徽标
    ② 进项税额 主金额 + 同行税率注释
    ③ 发票张数 数量 + 同行均额注释
    ④ 异常核查 0 项 → 绿色「正常」（不可点）｜>0 → 告警「N 项 ›」（可点开抽屉）
-->
<template>
  <section class="ms" data-analytics-metric-strip>
    <!-- ① 总支出 -->
    <div class="ms__cell" data-metric-cell="total">
      <span class="ms__label">总支出</span>
      <span class="ms__value">{{ money(metric.total_amount) }}</span>
      <span v-if="metric.yoy_pct !== null" class="ms__delta" :class="toneClass(metric.yoy_pct)">
        同比 {{ growth(metric.yoy_pct) }}
      </span>
      <span v-if="metric.mom_pct !== null" class="ms__delta" :class="toneClass(metric.mom_pct)">
        环比 {{ growth(metric.mom_pct) }}
      </span>
    </div>

    <!-- ② 进项税额 -->
    <div class="ms__cell" data-metric-cell="tax">
      <span class="ms__label">进项税额</span>
      <span class="ms__value">{{ money(metric.tax) }}</span>
      <span v-if="metric.effective_tax_rate !== null" class="ms__delta">
        税率 {{ rate(metric.effective_tax_rate) }}
      </span>
    </div>

    <!-- ③ 发票张数 -->
    <div class="ms__cell" data-metric-cell="count">
      <span class="ms__label">发票张数</span>
      <span class="ms__value">{{ countText }}</span>
      <span v-if="metric.avg_amount !== null" class="ms__delta">
        均 {{ money(metric.avg_amount) }}
      </span>
    </div>

    <!-- ④ 异常核查 -->
    <button
      type="button" class="ms__cell ms__cell--check"
      :class="{ 'is-clean': count === 0, 'is-warn': count > 0 }"
      :disabled="count === 0"
      data-metric-cell="exception" data-analytics-exception-entry
      :title="count === 0 ? '当前视角未发现异常票据' : '查看异常明细'"
      @click="emit('open-exceptions')"
    >
      <span class="ms__label">异常核查</span>
      <span v-if="count === 0" class="ms__value ms__value--ok" data-metric-exception-clean>
        正常
      </span>
      <template v-else>
        <span class="ms__value ms__value--warn" data-metric-exception-count>
          {{ count }} 项
        </span>
        <span class="ms__arrow" aria-hidden="true" />
      </template>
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

/** 张数：千分位 + 「张」单位压在同一行。 */
const countText = computed(() => {
  const n = Number(props.metric.invoice_count) || 0
  return `${n.toLocaleString('zh-CN')}张`
})

/** 金额紧凑：≥1 亿用亿、≥1 万用万，其余 2 位小数；缺失写 `--`。 */
function money(v: number | null | undefined): string {
  const n = Number(v)
  if (!Number.isFinite(n)) return '--'
  const abs = Math.abs(n)
  if (abs >= 1e8) return `¥${(n / 1e8).toFixed(2)}亿`
  if (abs >= 1e4) return `¥${(n / 1e4).toFixed(1)}万`
  return `¥${n.toFixed(2)}`
}

/** 百分比：缺失显示 `--`（不是 0%）。 */
function rate(v: number | null | undefined): string {
  if (v === null || v === undefined) return '--'
  const n = Number(v)
  return Number.isFinite(n) ? `${n.toFixed(1)}%` : '--'
}

function growth(v: number | null | undefined): string {
  if (v === null || v === undefined) return '--'
  const n = Number(v)
  if (!Number.isFinite(n)) return '--'
  return `${n > 0 ? '+' : ''}${n.toFixed(1)}%`
}

/** 涨跌色语义：支出上涨用品牌绿（本系统「涨=绿」按财务台账口径，不是股市红绿）。 */
function toneClass(v: number | null | undefined): string {
  if (v === null || v === undefined) return ''
  return Number(v) >= 0 ? 'is-up' : 'is-down'
}
</script>

<style scoped>
.ms {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  height: 50px;
  min-height: 50px;
  flex-shrink: 0;
  background: var(--td-bg-color-container);
  border-top: 1px solid var(--td-component-stroke);
  border-bottom: 1px solid var(--td-component-stroke);
  overflow: hidden;
}
.ms__cell {
  display: flex;
  align-items: baseline;
  flex-wrap: nowrap;
  gap: 8px;
  min-width: 0;
  padding: 0 16px;
  white-space: nowrap;
  border: 0;
  border-left: 1px solid var(--td-component-stroke);
  background: none;
  text-align: left;
  font: inherit;
  overflow: hidden;
}
.ms__cell:first-child { border-left: 0; }
.ms__cell--check {
  cursor: pointer;
  transition: background-color 0.15s;
  /* 告警格是「标签 + N 项 + ›」三件套，必须同行：任何换行都会把 50px 撑成两行 */
  align-items: center;
}
.ms__cell--check .ms__label { align-self: center; }
.ms__cell--check:disabled { cursor: default; }
.ms__cell--check.is-warn:hover { background: var(--td-bg-color-secondarycontainer); }

.ms__label {
  flex-shrink: 0;
  font-size: 12px;
  line-height: 1;
  color: var(--td-text-color-placeholder);
  white-space: nowrap;
}
.ms__value {
  flex-shrink: 0;
  font-size: 20px;
  line-height: 1;
  font-weight: 500;
  color: var(--td-text-color-primary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.ms__value--ok { font-size: 18px; color: var(--td-brand-color); }
.ms__value--warn { font-size: 18px; color: var(--td-warning-color); }
.ms__delta {
  flex-shrink: 0;
  font-size: 11px;
  line-height: 1;
  color: var(--td-text-color-placeholder);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.ms__delta.is-up { color: var(--td-brand-color); }
.ms__delta.is-down { color: var(--td-text-color-secondary); }
/* 箭头用 1px 描边旋转 45° 画，不用图标组件：
   图标默认 inline-block + 自带 line-height，在 baseline 对齐的扁条里会被挤到第二行。
   纯 CSS 元素可以精确控制尺寸与对齐，且不需要额外 token。 */
.ms__arrow {
  flex: 0 0 auto;
  align-self: center;
  width: 6px;
  height: 6px;
  margin-left: 2px;
  border-top: 1px solid var(--td-text-color-placeholder);
  border-right: 1px solid var(--td-text-color-placeholder);
  transform: rotate(45deg);
}

@media (max-width: 1440px) {
  .ms__cell { padding: 0 12px; gap: 6px; }
  .ms__value { font-size: 18px; }
  /* 窄屏只保留第一个徽标，避免四格互相挤压 */
  .ms__delta ~ .ms__delta { display: none; }
}
</style>
