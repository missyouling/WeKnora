<!--
  标准分析 KPI 卡（第 116 轮，中台积木）。

  设计取向（unslop 轻量档）：
    · **克制白底**：`--td-bg-color-container` + `1px solid var(--td-component-stroke)` 细描边，
      无阴影、无渐变、无彩色光晕。数据分析页会并排 4 张，任何装饰都会变成噪音。
    · **数字是主角**：主指标 24px/600 + `tabular-nums`，副指标 12px 次级色。
      层级靠**字号与颜色**，不靠加粗堆叠。
    · **同比/环比徽标**：统一「▲ 12.3% / ▼ 4.5%」形态，涨跌只用语义色（红涨绿跌按财务口径
      需谨慎，此处用中性语义：增=品牌绿、减=中性灰，避免与「亏损」误读）。
    · **零基数兜底**：上游传入 null 时显示 `--`，绝不出现 NaN / Infinity。

  props 契约（与后端 analytics.kpi 字段同名，便于直接透传）：
    title / value / unit / yoy / mom / sub / tone / clickable
-->
<template>
  <div
    class="sa-kpi-card"
    :class="[`is-${tone}`, { 'is-clickable': clickable }]"
    :data-analytics-kpi="kpiKey"
    @click="onClick"
  >
    <div class="sa-kpi-card__head">
      <span class="sa-kpi-card__title">{{ title }}</span>
      <t-icon v-if="clickable" name="chevron-right" size="14px" class="sa-kpi-card__arrow" />
    </div>

    <div class="sa-kpi-card__value">
      <span class="sa-kpi-card__num">{{ value }}</span>
      <span v-if="unit" class="sa-kpi-card__unit">{{ unit }}</span>
    </div>

    <div class="sa-kpi-card__badges">
      <span v-if="yoy !== undefined" class="sa-kpi-badge" :class="badgeClass(yoy)">
        <span class="sa-kpi-badge__k">同比</span>
        <span class="sa-kpi-badge__v">{{ formatPct(yoy) }}</span>
      </span>
      <span v-if="mom !== undefined && mom !== null" class="sa-kpi-badge" :class="badgeClass(mom)">
        <span class="sa-kpi-badge__k">环比</span>
        <span class="sa-kpi-badge__v">{{ formatPct(mom) }}</span>
      </span>
      <span v-if="yoy === undefined && (mom === undefined || mom === null)" class="sa-kpi-card__sub">
        {{ sub || '—' }}
      </span>
    </div>

    <!-- 副指标只在「徽标区没有承接 sub」时显示（第 116.5 轮修复重复文案）。
         旧条件 `mom !== undefined` 对默认值 null 恒成立，于是没有同比/环比的卡片
         （如「待处理异常」）会把同一句 sub 打印两遍。现在与徽标区用**同一判据**。 -->
    <div v-if="sub && hasBadges" class="sa-kpi-card__sub">{{ sub }}</div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
const props = withDefaults(defineProps<{
  /** 卡片标识（供 E2E 断言与穿透定位）。 */
  kpiKey?: string
  title: string
  value: string
  unit?: string
  /** 同比涨跌幅（%）。null = 基期为 0，显示 `--`；undefined = 不展示该徽标。 */
  yoy?: number | null
  /** 环比涨跌幅（%）。 */
  mom?: number | null
  /** 一句话副指标。 */
  sub?: string
  /** 视觉语义：neutral（默认）/ warn（异常待处理）。 */
  tone?: 'neutral' | 'warn' | 'good'
  clickable?: boolean
}>(), {
  kpiKey: '',
  unit: '',
  yoy: undefined,
  mom: null,
  sub: '',
  tone: 'neutral',
  clickable: false,
})

const emit = defineEmits<{ (e: 'click'): void }>()

function onClick() {
  if (props.clickable) emit('click')
}

/**
 * 百分比格式化。
 *
 * null / undefined → `--`（基期为 0，同比无意义，绝不显示 Infinity）；
 * 正数带 `+`、负数带 `-`，保留 1 位小数；0 显示 `0.0%`。
 */
function formatPct(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '--'
  const sign = v > 0 ? '+' : ''
  return `${sign}${v.toFixed(1)}%`
}

/** 是否真的有徽标（与模板 badges 区的 v-if 判据逐字一致，避免两处漂移）。 */
const hasBadges = computed(
  () => props.yoy !== undefined || (props.mom !== undefined && props.mom !== null),
)

/** 徽标语义：增=品牌绿、减=中性灰、无数据=静默。 */
function badgeClass(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'is-flat'
  if (v > 0) return 'is-up'
  if (v < 0) return 'is-down'
  return 'is-flat'
}
</script>

<style scoped>
/* 全部间距落在 4px 栅格：padding 16/20、gap 8/12、圆角 10（与控件族一致）。 */
.sa-kpi-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 16px 20px;
  background: var(--td-bg-color-container);
  border: 1px solid var(--td-component-stroke);
  border-radius: var(--td-radius-medium, 10px);
  min-width: 0;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
.sa-kpi-card.is-clickable { cursor: pointer; }
.sa-kpi-card.is-clickable:hover { border-color: var(--td-brand-color); }
/* 告警轻高亮：只换描边与标题色，不加底色光晕（4 张并排时底色会打架）。 */
.sa-kpi-card.is-warn { border-color: var(--td-warning-color, #e37318); }
.sa-kpi-card.is-warn .sa-kpi-card__title { color: var(--td-warning-color, #e37318); }

.sa-kpi-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.sa-kpi-card__title {
  font-size: 13px;
  color: var(--td-text-color-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sa-kpi-card__arrow { color: var(--td-text-color-placeholder); flex-shrink: 0; }

.sa-kpi-card__value {
  display: flex;
  align-items: baseline;
  gap: 4px;
  min-width: 0;
}
.sa-kpi-card__num {
  font-size: 24px;
  font-weight: 600;
  line-height: 1.2;
  color: var(--td-text-color-primary);
  /* 等宽数字：并排 4 卡时小数点纵向对齐 */
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sa-kpi-card__unit {
  font-size: 13px;
  color: var(--td-text-color-secondary);
  flex-shrink: 0;
}

.sa-kpi-card__badges {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  min-height: 20px;
}
.sa-kpi-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.sa-kpi-badge__k { color: var(--td-text-color-placeholder); }
.sa-kpi-badge__v { font-weight: 500; }
.sa-kpi-badge.is-up .sa-kpi-badge__v { color: var(--td-brand-color); }
.sa-kpi-badge.is-down .sa-kpi-badge__v { color: var(--td-text-color-secondary); }
.sa-kpi-badge.is-flat .sa-kpi-badge__v { color: var(--td-text-color-placeholder); }

.sa-kpi-card__sub {
  font-size: 12px;
  color: var(--td-text-color-placeholder);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
