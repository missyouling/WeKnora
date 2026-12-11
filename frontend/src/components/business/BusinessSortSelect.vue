<!--
  BusinessSortSelect —— 工具栏排序下拉（第 113 轮）。

  与 `BusinessFilterBar` 的关系：排序**不是筛选**，不进 FilterState，也不进查询参数
  （列表是全量快照在前端排，避免切排序就发一次请求）。因此它作为独立控件挂在
  `BusinessFilterBar` 的 `#type-extra` 插槽里，与筛选器同一行、同一高度。

  尺寸由来：最长的排序文案是「价税合计（从高到低）」12 个汉字，12px 字号约 144px，
  加上前缀图标 16 + 间距 8 + 折叠箭头 16 + 左右内边距 16 → 决定 208px 的定宽。
  用定宽而不是 `width: auto`：TDesign 的 select 内部 input 是 `width: 100%`，
  没有内容宽度可撑，auto 会塌成 0 —— 反而必须靠 JS 测宽，得不偿失。
-->
<template>
  <div class="bss" data-business-sort>
    <t-select :value="modelValue" :options="options" size="small" class="bss-select"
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
  width: 208px;
  flex: 0 0 auto;
}
.bss-select :deep(.t-input) {
  height: 28px;
  border-radius: 6px;
}
.bss-select :deep(.t-input__inner) {
  font-size: 12px;
  white-space: nowrap;
  overflow: visible;
  text-overflow: clip;
}
.bss-select :deep(.t-input__suffix) {
  color: var(--td-text-color-secondary);
}
</style>