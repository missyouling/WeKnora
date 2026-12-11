<!--
  BusinessSortSelect —— 工具栏排序下拉（第 113 轮）。

  与 `BusinessFilterBar` 的关系：排序**不是筛选**，不进 FilterState，也不进查询参数
  （列表是全量快照在前端排，避免切排序就发一次请求）。因此它作为独立控件挂在
  `BusinessFilterBar` 的 `#type-extra` 插槽里，与筛选器同一行、同一高度。

  尺寸由来（第 114 轮按同排控件实测值校正）：
  · 高度 32 / 圆角 3 / 1px 描边 / 字号 14 / 行高 22 —— 全部取自同排
    `.t-range-input` 与 `.bfs-select .t-input` 的 getComputedStyle，
    因此不再用 `size="small"`（那是 28 高 / 6 圆角 / 12 号字，比旁边矮 4px）。
  · 宽度 232 = 最长文案「价税合计（从高到低）」12 字 ×14px(168) + 前缀图标 24
    + 折叠箭头 24 + 左右内边距 16，留 ~14px 余量。定宽而非 auto：TDesign 的
    select 内部 input 是 width:100%，没有内容宽度可撑，auto 会塌成 0。
-->
<template>
  <div class="bss" data-business-sort>
    <t-select :value="modelValue" :options="options" class="bss-select"
      :popup-props="{ attach: 'body' }" :title="currentLabel" data-business-sort-select
      @update:value="(v: any) => emit('update:modelValue', String(v || ''))">
      <template #prefixIcon>
        <t-icon name="swap" size="16px" />
      </template>
    </t-select>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  modelValue: string
  options: Array<{ label: string; value: string }>
}>()
const emit = defineEmits<{ (e: 'update:modelValue', v: string): void }>()

const currentLabel = computed(
  () => props.options.find((o) => o.value === props.modelValue)?.label || '排序',
)
</script>

<style scoped>
.bss {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
}
/* 禁止收缩：工具栏变窄时筛选器可以挤，排序文案不允许被压成省略号 */
.bss-select {
  width: 232px;
  flex: 0 0 auto;
}
/* 32 / 3 / 14 / 22 与同排日期框、筛选下拉完全一致；显式写死是防止 TDesign
   主题包改版后再次掉回 small 尺寸（本轮的真机症状）。 */
.bss-select :deep(.t-input) {
  height: 32px;
  border-radius: var(--td-radius-default, 3px);
  font-size: 14px;
  line-height: 22px;
}
.bss-select :deep(.t-input__inner) {
  font-size: 14px;
  line-height: 22px;
  white-space: nowrap;
}
.bss-select :deep(.t-input__suffix) {
  color: var(--td-text-color-secondary);
}
</style>