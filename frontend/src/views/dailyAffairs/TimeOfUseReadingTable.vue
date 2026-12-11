<template>
  <!--
    分时电表四时段录入表（第 112 轮）。

    为什么是一张表而不是四个表单项：用户核对的顺序是「一行一时段」——
    尖/峰/平/谷 的起止度、倍率、该段电量必须能在同一水平线上读完，
    四个上下堆叠的表单项会让「哪段算多少」变成上下对照，抄表时极易串行。
    列结构与列表 `+` 展开的时段子表 1:1 呼应，录入完展开看到的就是同一张表。

    契约：`form` 由父级持有并共享引用 —— 这里直接写字段，父级的
    watch([month, meterId]) / 用电量 / 校验全部自然联动，不需要额外事件。
  -->
  <div class="tou-block">
    <div class="tou-caption" data-tou-caption>分时度数录入</div>
    <div class="tou-table" data-tou-table>
      <div class="tou-row is-head" role="row">
        <span class="tou-cell tou-name">时段</span>
        <span class="tou-cell">起度</span>
        <span class="tou-cell">止度</span>
        <span class="tou-cell tou-rate">倍率</span>
        <span class="tou-cell tou-usage">时段电量 ({{ unitLabel }})</span>
      </div>

      <div v-for="p in TOU_PERIODS" :key="p.key" class="tou-row" role="row"
        data-tou-row :data-tou-key="p.key">
        <span class="tou-cell tou-name" :class="{ 'is-invalid': isInvalid(p.key) }">{{ p.label }}</span>
        <span class="tou-cell">
          <t-input :model-value="textOf(form[p.prevKey])" type="number" size="small"
            placeholder="起度" :status="isInvalid(p.key) ? 'error' : 'default'"
            data-tou-prev @update:model-value="(v: any) => (form[p.prevKey] = Number(v) || 0)" />
        </span>
        <span class="tou-cell">
          <t-input :model-value="textOf(form[p.currKey])" type="number" size="small"
            placeholder="止度" :status="isInvalid(p.key) ? 'error' : 'default'"
            data-tou-curr @update:model-value="(v: any) => (form[p.currKey] = Number(v) || 0)" />
        </span>
        <span class="tou-cell tou-rate" data-tou-rate>{{ rateText }}</span>
        <span class="tou-cell tou-usage" data-tou-usage
          :class="{ 'is-negative': periodUsage(form[p.prevKey], form[p.currKey], rate) < 0 }">
          {{ fmtNum(periodUsage(form[p.prevKey], form[p.currKey], rate)) }}
        </span>
      </div>

      <div class="tou-row is-total" role="row" data-tou-total>
        <span class="tou-cell tou-name">合计</span>
        <span class="tou-cell tou-sum" data-tou-sum-prev>{{ fmtNum(totals.prev) }}</span>
        <span class="tou-cell tou-sum" data-tou-sum-curr>{{ fmtNum(totals.curr) }}</span>
        <span class="tou-cell tou-rate" />
        <span class="tou-cell tou-usage tou-sum" data-tou-sum-usage>{{ fmtNum(totals.usage) }}</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import {
  TOU_PERIODS, fmtNum, invalidTouKeys, periodUsage, safeRate, touTotals,
} from './timeOfUseReadings'

const props = defineProps<{
  /** 父级持有的表单对象（共享引用：这里写字段 = 父级更新） */
  form: Record<string, any>
  /** 当前电表倍率 */
  rate: number | string
  /** 电量单位（电=千瓦时） */
  unitLabel?: string
}>()

const rateText = computed(() => `${safeRate(props.rate)}×`)
const totals = computed(() => touTotals(props.form, props.rate))
const invalidKeys = computed(() => invalidTouKeys(props.form))
const isInvalid = (key: string) => invalidKeys.value.includes(key)

/** 输入框展示：0 显示为 0（不显示空串），其余按输入原样。 */
function textOf(v: unknown): string {
  if (v === null || v === undefined || v === '') return '0'
  return String(v)
}
</script>

<style lang="less" scoped>
/* 列宽按「表头文字 + 输入框最小可用宽度」倒推：
   40 时段 | 1fr 起度 | 1fr 止度 | 56 倍率 | 104 时段电量
   在 680px 抽屉（内容约 600px）下两列各得 ~150px，零横向滚动。 */
.tou-block { display: flex; flex-direction: column; }
.tou-caption {
  margin-bottom: 4px;
  font-size: 12px;
  font-weight: 500;
  color: var(--td-text-color-secondary);
}
.tou-table {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 4px 0 8px;
  font-variant-numeric: tabular-nums;
}
.tou-row {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr) minmax(0, 1fr) 56px 104px;
  align-items: center;
  gap: 8px;
  min-height: 32px;
}
.tou-cell {
  min-width: 0;
  font-size: var(--td-font-size-body-small, 12px);
  color: var(--td-text-color-primary);
  display: flex;
  align-items: center;
  :deep(.t-input) { width: 100%; }
}
.tou-row.is-head .tou-cell {
  height: 28px;
  font-size: 12px;
  color: var(--td-text-color-secondary);
}
.tou-name { justify-content: flex-start; font-weight: 500; }
.tou-row.is-head .tou-name { font-weight: 400; }
.tou-name.is-invalid { color: var(--td-error-color); }
.tou-rate,
.tou-usage { justify-content: flex-end; }
.tou-row.is-head .tou-rate,
.tou-row.is-head .tou-usage { justify-content: flex-end; white-space: nowrap; }
.tou-usage { color: var(--td-text-color-primary); }
.tou-usage.is-negative { color: var(--td-error-color); }
/* 合计行：只做一条 hairline + 浅底阶，不加粗不变色（克制：它是汇总不是重点） */
.tou-row.is-total {
  margin-top: 4px;
  padding-top: 4px;
  border-top: 1px solid var(--td-component-stroke);
  background: var(--td-bg-color-secondarycontainer);
  border-radius: 6px;
  height: 32px;
}
.tou-row.is-total .tou-cell { color: var(--td-text-color-primary); font-weight: 500; }
.tou-row.is-total .tou-name { padding-left: 8px; }
.tou-sum { justify-content: flex-end; }
</style>