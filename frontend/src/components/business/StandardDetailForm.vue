<!--
  标准详情表单渲染器（第 87 轮）。

  1:1 对齐人事管理（`BusinessSplitDetailDrawer` 的 `.bsd-fields`）：
    · 标签在输入框**左侧同行**：固定 84px、右对齐、单行不折行；
    · 双列紧凑栅格 `minmax(0,1fr) 1fr`，间距 10px×20px；
    · 所有输入控件 width:100%，金额 / 日期 / 月份不再短一截；
    · `textarea` / `attachment` 跨整行（label 仍左对齐同行）；
    · 绿色竖条分组标题（`.sdd-section-title`）；
    · 校验只变色不出红字（`:status`）。

  被 `StandardDetailDrawer`（form / split 两种模式）与活体 Demo 共用，
  是「唯一表单排版实现」。
-->
<template>
  <div class="sdf" data-standard-detail-form>
    <section v-if="sectionTitle" class="sdf-section">
      <div class="sdd-section-title" data-sdf-section>{{ sectionTitle }}</div>
    </section>
    <t-form :data="form" label-align="right" class="sdf-form">
      <div class="sdf-grid" :class="{ 'is-single': !twoColumn }">
        <t-form-item v-for="f in fields" :key="f.name" :label="f.label"
          :class="{ 'sdf-span-2': isWideField(f) }" :data-sdf-field="f.name">
          <slot :name="`field-${f.name}`" :field="f" :form="form">
            <StandardAttachmentField v-if="f.dataType === 'attachment'"
              :model-value="attachmentOf(f.name)" :readonly="readonly"
              @update:model-value="(v) => setAttachment(f.name, v)" />
            <t-textarea v-else-if="f.dataType === 'textarea'" v-model="form[f.name]"
              :autosize="{ minRows: 2, maxRows: 6 }" :status="statusOf(f)"
              :placeholder="f.placeholder || ''" class="sdf-ctl" />
            <t-date-picker v-else-if="f.dataType === 'month'" v-model="form[f.name]" mode="month"
              value-type="YYYY-MM" format="YYYY-MM" :allow-input="false" clearable
              :status="statusOf(f)" class="sdf-ctl" />
            <t-date-picker v-else-if="f.dataType === 'datetime'" v-model="form[f.name]"
              enable-time-picker value-type="YYYY-MM-DD HH:mm:ss" format="YYYY-MM-DD HH:mm:ss"
              clearable allow-input :status="statusOf(f)" class="sdf-ctl" />
            <t-date-picker v-else-if="f.dataType === 'date'" v-model="form[f.name]"
              value-type="YYYY-MM-DD" format="YYYY-MM-DD" clearable allow-input
              :status="statusOf(f)" class="sdf-ctl" />
            <t-input-number v-else-if="f.dataType === 'number' || f.dataType === 'amount'"
              v-model="form[f.name]" :min="0" :decimal-places="f.dataType === 'amount' ? 2 : 2"
              :allow-input="false" theme="normal" :status="statusOf(f)" class="sdf-ctl" />
            <t-input v-else v-model="form[f.name]" :status="statusOf(f)"
              :placeholder="f.placeholder || ''" class="sdf-ctl" />
          </slot>
        </t-form-item>
      </div>
    </t-form>
  </div>
</template>

<script setup lang="ts">
import StandardAttachmentField, { type AttachmentItem } from './StandardAttachmentField.vue'

export interface DetailDrawerField {
  name: string
  label: string
  dataType?: 'text' | 'textarea' | 'number' | 'amount' | 'date' | 'datetime' | 'month' | 'attachment' | string
  placeholder?: string
}

const props = withDefaults(defineProps<{
  fields: DetailDrawerField[]
  /** 纯数据对象（字段名 → 值），由调用方持有 */
  form: Record<string, any>
  /** 字段名 → 是否有错（纯变色，不出红字） */
  errors?: Record<string, boolean>
  sectionTitle?: string
  readonly?: boolean
  /** 是否两列；窄容器（分栏右栏）传 false 退化为单列，标签仍左对齐 */
  twoColumn?: boolean
}>(), {
  errors: () => ({}),
  sectionTitle: '',
  readonly: false,
  twoColumn: true,
})

/** textarea / attachment 跨整行（双列栅格里永远占满一行）。 */
function isWideField(f: DetailDrawerField): boolean {
  return f.dataType === 'textarea' || f.dataType === 'attachment'
}

function statusOf(f: DetailDrawerField): 'error' | undefined {
  return props.errors[f.name] ? 'error' : undefined
}

function attachmentOf(name: string): AttachmentItem[] {
  const v = props.form[name]
  return Array.isArray(v) ? v : []
}

function setAttachment(name: string, v: AttachmentItem[]) {
  props.form[name] = v
}
</script>

<style lang="less" scoped>
.sdf {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.sdd-section-title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 2px 0 4px;
  font-size: var(--app-text-md);
  font-weight: 600;
  color: var(--td-text-color-primary);

  &::before {
    content: '';
    width: 3px;
    height: 14px;
    border-radius: 2px;
    background: var(--td-brand-color);
  }
}

.sdf-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 20px;
  row-gap: 10px;
  grid-auto-flow: dense;
  align-items: start;

  &.is-single {
    grid-template-columns: minmax(0, 1fr);
  }
}

.sdf-span-2 {
  grid-column: 1 / -1;
}

.sdf-form :deep(.t-form__item) {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 8px;
  min-width: 0;
  margin-bottom: 0 !important;
}

/* 标签：左侧同行、固定 84px、右对齐、单行不折行 */
.sdf-form :deep(.t-form__label) {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  width: 84px !important;
  max-width: 84px;
  flex: 0 0 84px;
  margin: 0 !important;
  padding: 0 !important;
  font-size: 13px;
  line-height: 20px;
  font-weight: 400;
  color: var(--td-text-color-secondary, #4b5563);
  white-space: nowrap;
  overflow: visible;
  text-align: right;
}

.sdf-form :deep(.t-form__label) > label { cursor: default; }

.sdf-form :deep(.t-form__controls) {
  flex: 1 1 auto;
  margin-left: 0 !important;
  min-width: 0;
}

.sdf-form :deep(.t-form__controls-content) { min-width: 0; width: 100%; }

/* 所有控件等宽铺满单元格：金额 / 日期 / 月份 / 下拉不再比文本框短一截 */
.sdf-form :deep(.sdf-ctl),
.sdf-form :deep(.t-input),
.sdf-form :deep(.t-input-number),
.sdf-form :deep(.t-select),
.sdf-form :deep(.t-date-picker),
.sdf-form :deep(.t-date-range-picker),
.sdf-form :deep(.t-textarea) {
  width: 100% !important;
  min-width: 0;
}
</style>
