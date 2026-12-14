<!--
  60px 精致双行指标条（第 117-B3 轮重做）。

  ============================ 为什么推翻上一版 ============================

  上一版是「标签 + 主数值 + 徽标全部塞一行、baseline 对齐」的 50px 扁条。
  真机截图暴露两个问题：
    · 四格内容长度差异大（`¥423.4万` vs `1,086张`），baseline 对齐后
      徽标位置参差，视觉上像「四个不同组件硬拼」；
    · 只有一行，标签与数值靠字号区分，信息层级弱 —— 数字没有成为主角。

  本轮改为**每格两行、内部左对齐**：
    第 1 行：12px 浅灰标签（左） + 11px 轻量徽标（右，如 `同比 +38.4%`）
    第 2 行：20px 半粗等宽主数值（tabular-nums）
  四格的标签行与数值行各自严格同一基线（靠固定行高 + 整格垂直居中实现），
  扫视时数字连成一条水平带。

  高度 60px = 标签行 16 + 间隙 4 + 数值行 24 + 上下内边距。
-->
<template>
  <section class="ms" data-analytics-metric-strip>
    <!-- ① 总支出 -->
    <div class="ms__cell" data-metric-cell="total">
      <div class="ms__row ms__row--top">
        <span class="ms__label">总支出</span>
        <span v-if="metric.yoy_pct !== null" class="ms__badge" :class="toneClass(metric.yoy_pct)">
          同比 {{ growth(metric.yoy_pct) }}
        </span>
      </div>
      <div class="ms__row ms__row--value">
        <span class="ms__value">{{ money(metric.total_amount) }}</span>
      </div>
    </div>

    <!-- ② 进项税额 -->
    <div class="ms__cell" data-metric-cell="tax">
      <div class="ms__row ms__row--top">
        <span class="ms__label">进项税额</span>
        <span v-if="metric.effective_tax_rate !== null" class="ms__badge">
          税率 {{ rate(metric.effective_tax_rate) }}
        </span>
      </div>
      <div class="ms__row ms__row--value">
        <span class="ms__value">{{ money(metric.tax) }}</span>
      </div>
    </div>

    <!-- ③ 发票张数 -->
    <div class="ms__cell" data-metric-cell="count">
      <div class="ms__row ms__row--top">
        <span class="ms__label">发票张数</span>
        <span v-if="metric.avg_amount !== null" class="ms__badge">
          均 {{ money(metric.avg_amount) }}
        </span>
      </div>
      <div class="ms__row ms__row--value">
        <span class="ms__value">{{ countText }}</span>
      </div>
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
      <div class="ms__row ms__row--top">
        <span class="ms__label">异常核查</span>
        <span v-if="count > 0" class="ms__badge is-warn-text">{{ breakdownText }}</span>
      </div>
      <div class="ms__row ms__row--value">
        <span v-if="count === 0" class="ms__value ms__value--ok" data-metric-exception-clean>
          正常
        </span>
        <template v-else>
          <span class="ms__value ms__value--warn" data-metric-exception-count>
            {{ count }} 项
          </span>
          <span class="ms__arrow" aria-hidden="true" />
        </template>
      </div>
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

/** 异常构成（第 1 行右侧，替代旧版第 3 行的长句）。 */
const breakdownText = computed(() => {
  const c = props.exceptionCounts
  if (!c || count.value === 0) return ''
  const parts: string[] = []
  if (c.extract_failed) parts.push(`提取 ${c.extract_failed}`)
  if (c.duplicate) parts.push(`重复 ${c.duplicate}`)
  if (c.missing_fields) parts.push(`缺失 ${c.missing_fields}`)
  if (c.monthly_spike) parts.push(`突增 ${c.monthly_spike}`)
  return parts.join(' · ')
})

/** 张数：千分位 + 「张」单位。 */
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

/** 涨跌色：支出上涨用品牌绿（财务台账口径，非股市红绿）。 */
function toneClass(v: number | null | undefined): string {
  if (v === null || v === undefined) return ''
  return Number(v) >= 0 ? 'is-up' : 'is-down'
}
</script>

<style scoped>
.ms {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  /*
    左右内边距必须与画布（.ssa__scroll）完全一致：画布是 16px，
    指标条不加的话它的 4 格会顶到容器边缘，与下方卡片的左右边界
    错开 16px（实测 1920 下差 31px = 16 内边距 + 15 滚动条槽位）。

    第 117-B4 轮：右侧补上画布的滚动条槽位宽（`--ssa-gutter`，父级实测下发）。
    上一版这里写的是 `scrollbar-gutter: stable` —— 但本组件是 grid、不是滚动
    容器，Chrome 仍会对 `overflow:hidden` 的盒子应用该属性，于是在**没有滚动条**
    的指标条右侧硬留出 15px 空白，看起来就是一块白台阶。
    现在改为显式 padding 补偿：gutter 为 0（浮动滚动条）时不留，非 0 时精确对齐。
  */
  padding-left: 16px;
  padding-right: calc(16px + var(--ssa-gutter, 0px));
  height: 60px;
  min-height: 60px;
  flex-shrink: 0;
  background: var(--td-bg-color-container);
  border-top: 1px solid var(--td-component-stroke);
  border-bottom: 1px solid var(--td-component-stroke);
  overflow: hidden;
}

/* 每格两行：标签行 16px + 数值行 24px，整格垂直居中 */
.ms__cell {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 4px;
  min-width: 0;
  padding: 0 16px;
  border: 0;
  border-left: 1px solid var(--td-component-stroke);
  background: none;
  text-align: left;
  font: inherit;
  overflow: hidden;
}
.ms__cell:first-child { border-left: 0; }
.ms__cell--check { cursor: pointer; transition: background-color 0.15s; }
.ms__cell--check:disabled { cursor: default; }
.ms__cell--check.is-warn:hover { background: var(--td-bg-color-secondarycontainer); }

/* 两行都强制单行 + 固定行高：四格标签基线、数值基线才能各自对齐 */
.ms__row {
  display: flex;
  align-items: center;
  min-width: 0;
  white-space: nowrap;
}
.ms__row--top { height: 16px; justify-content: space-between; gap: 8px; }
.ms__row--value { height: 24px; gap: 4px; }

.ms__label {
  flex-shrink: 0;
  font-size: 12px;
  line-height: 16px;
  color: var(--td-text-color-placeholder);
}
.ms__badge {
  flex-shrink: 0;
  font-size: 11px;
  line-height: 16px;
  color: var(--td-text-color-placeholder);
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ms__badge.is-up { color: var(--td-brand-color); }
.ms__badge.is-down { color: var(--td-text-color-secondary); }
.ms__badge.is-warn-text { color: var(--td-warning-color); }

.ms__value {
  font-size: 20px;
  line-height: 24px;
  font-weight: 600;
  color: var(--td-text-color-primary);
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.01em;
  white-space: nowrap;
}
.ms__value--ok { color: var(--td-brand-color); }
.ms__value--warn { color: var(--td-warning-color); }

/* 箭头用 1px 描边旋转 45°：图标组件在固定行高里会撑破行盒 */
.ms__arrow {
  flex: 0 0 auto;
  width: 6px;
  height: 6px;
  margin-left: 2px;
  border-top: 1px solid var(--td-text-color-placeholder);
  border-right: 1px solid var(--td-text-color-placeholder);
  transform: rotate(45deg);
}

@media (max-width: 1440px) {
  .ms {
    padding-left: 12px;
    padding-right: calc(12px + var(--ssa-gutter, 0px));
  }
  .ms__cell { padding: 0 12px; }
  .ms__value { font-size: 18px; }
  /* 窄屏隐藏装饰性徽标，只保留异常构成（它是可操作信息） */
  .ms__badge { display: none; }
  .ms__cell--check .ms__badge { display: block; }
}
</style>
