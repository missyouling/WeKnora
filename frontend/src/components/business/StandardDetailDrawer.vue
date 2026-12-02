<!--
  StandardDetailDrawer —— 全站唯一「新增 / 编辑 / 详情」抽屉基座（第 86 轮）。

  两种模式：
    · mode="form"  普通双列表单抽屉：默认 760px / 最小 680px；内建 8 种数据类型渲染
                   （text / textarea / number / amount / date / datetime / month / attachment），
                   `textarea` 与 `attachment` 跨整行；校验只变色不出红字提示条。
    · mode="split" 左图右表分栏抽屉：默认 1100px / 最小 960px；左侧 #preview 插槽
                   （PDF / 图片），右侧默认插槽（业务表单）。

  统一契约（业务页面禁止再私写 <t-drawer>）：
    · 拖拽手柄 = 上游 PanelResizeHandle（由 SettingDrawer 统一挂载）；
    · 标题样式 = SettingDrawer 的 16px/600，业务只传 4 字级短标题（「合同详情」「新增记录」）；
    · 分组标题 = `.sdd-section-title` 绿色竖条 + 14px/600；
    · 底栏 = 唯一通栏固定 Footer（顶分隔线 / 右对齐 / 白底描边「取消」+ 唯一 #00a870 实心「保存」）；
    · 只读模式只留「关闭」，不渲染保存。
-->
<template>
  <SettingDrawer v-model:visible="innerVisible" :title="title" :width="resolvedWidth"
    :min-width="resolvedMinWidth" :max-width="maxWidth" :storage-key="storageKey"
    destroy-on-close :confirm-loading="saving" :confirm-disabled="confirmDisabled"
    :cancel-text="readonly ? '关闭' : '取消'" :hide-footer="hideFooter"
    class="standard-detail-drawer" :data-detail-mode="mode" data-standard-detail-drawer
    @confirm="emit('save')" @cancel="onCancel">
    <template #title>
      <slot name="title">
        <span class="sdd-title">{{ title }}</span>
      </slot>
    </template>

    <!-- 分栏模式：左预览 / 右表单 -->
    <div v-if="mode === 'split'" class="sdd-split">
      <div class="sdd-split-left">
        <slot name="preview" />
      </div>
      <div class="sdd-split-right">
        <slot />
      </div>
    </div>

    <!-- 普通表单模式：没有默认插槽时按 fields 内建渲染 -->
    <div v-else class="sdd-form">
      <div v-if="$slots.default" class="sdd-form-slot">
        <slot />
      </div>
      <template v-else>
        <section v-if="sectionTitle" class="sdd-section">
          <div class="sdd-section-title" data-sdd-section>{{ sectionTitle }}</div>
        </section>
        <t-form :data="formData" label-align="top" class="sdd-form-form">
          <div class="sdd-grid">
            <t-form-item v-for="f in fields" :key="f.name" :label="f.label" :class="{ 'sdd-span-2': isWideField(f) }">
              <slot :name="`field-${f.name}`" :field="f" :form="formData">
                <t-textarea v-if="f.dataType === 'textarea'" v-model="formData[f.name]"
                  :autosize="{ minRows: 2, maxRows: 6 }" :status="statusOf(f)" :placeholder="f.placeholder || ''" />
                <t-date-picker v-else-if="f.dataType === 'month'" v-model="formData[f.name]" mode="month"
                  value-type="YYYY-MM" format="YYYY-MM" :allow-input="false" clearable :status="statusOf(f)" />
                <t-date-picker v-else-if="f.dataType === 'datetime'" v-model="formData[f.name]"
                  enable-time-picker value-type="YYYY-MM-DD HH:mm:ss" format="YYYY-MM-DD HH:mm:ss"
                  clearable allow-input :status="statusOf(f)" />
                <t-date-picker v-else-if="f.dataType === 'date'" v-model="formData[f.name]"
                  value-type="YYYY-MM-DD" format="YYYY-MM-DD" clearable allow-input :status="statusOf(f)" />
                <t-input-number v-else-if="f.dataType === 'number' || f.dataType === 'amount'"
                  v-model="formData[f.name]" :min="0" :decimal-places="f.dataType === 'amount' ? 2 : 4"
                  :allow-input="false" theme="normal" :status="statusOf(f)" />
                <div v-else-if="f.dataType === 'attachment'" class="sdd-attachment" :class="{ 'is-error': !!errors[f.name] }">
                  <t-upload :theme="'custom'" :auto-upload="false" :disabled="readonly" accept="*/*">
                    <t-button variant="outline" size="small" :disabled="readonly">选择文件</t-button>
                  </t-upload>
                  <span class="sdd-attachment-hint">{{ formData[f.name] || '未上传' }}</span>
                </div>
                <t-input v-else v-model="formData[f.name]" :status="statusOf(f)" :placeholder="f.placeholder || ''" />
              </slot>
            </t-form-item>
          </div>
        </t-form>
      </template>
    </div>

    <template #footer-left>
      <slot name="footer-left" />
    </template>
    <template #footer-right>
      <slot name="footer-right">
        <t-button variant="outline" size="small" data-sdd-cancel @click="onCancel">
          {{ readonly ? '关闭' : '取消' }}
        </t-button>
        <t-button v-if="!readonly" theme="primary" size="small" data-sdd-save
          :loading="saving" :disabled="confirmDisabled" @click="emit('save')">保存</t-button>
      </slot>
    </template>
  </SettingDrawer>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import SettingDrawer from '@/components/settings/SettingDrawer.vue'

export interface DetailDrawerField {
  name: string
  label: string
  dataType?: 'text' | 'textarea' | 'number' | 'amount' | 'date' | 'datetime' | 'month' | 'attachment' | string
  placeholder?: string
}

const props = withDefaults(defineProps<{
  visible: boolean
  /** 4 字级极简标题（「合同详情」「新增记录」） */
  title: string
  /** form = 普通双列表单；split = 左图右表 */
  mode?: 'form' | 'split'
  /** 自定义宽度（默认按 mode 取基准） */
  width?: string
  minWidth?: number
  maxWidth?: number
  storageKey?: string
  saving?: boolean
  /** 脏检查：false 时禁用保存 */
  dirty?: boolean
  readonly?: boolean
  hideFooter?: boolean
  /** 普通模式：纯数据对象（字段名 → 值） */
  form?: Record<string, any>
  fields?: DetailDrawerField[]
  /** 字段名 → 是否有错（纯变色校验，不出红字提示条） */
  errors?: Record<string, boolean>
  /** 普通模式的分组标题（绿色竖条） */
  sectionTitle?: string
}>(), {
  mode: 'form',
  width: '',
  minWidth: 0,
  maxWidth: 1400,
  storageKey: 'weknora-standard-detail-drawer-width',
  saving: false,
  dirty: undefined,
  readonly: false,
  hideFooter: false,
  form: () => ({}),
  fields: () => [],
  errors: () => ({}),
  sectionTitle: '',
})

const emit = defineEmits<{
  (e: 'update:visible', v: boolean): void
  (e: 'save'): void
  (e: 'cancel'): void
}>()

/** 宽度基准：普通表单 760/680，分栏 1100/960（全站唯一口径）。 */
const BASE = {
  form: { width: '760px', min: 680 },
  split: { width: '1100px', min: 960 },
} as const
const resolvedWidth = computed(() => props.width || BASE[props.mode].width)
const resolvedMinWidth = computed(() => props.minWidth || BASE[props.mode].min)
const confirmDisabled = computed(() => props.dirty === false)

const innerVisible = computed({
  get: () => props.visible,
  set: (v: boolean) => emit('update:visible', v),
})

/** 表单是纯对象：直接读写，由父级持有引用（Demo / 简单页面）。 */
const formData = computed<Record<string, any>>(() => props.form)

/** textarea / attachment 跨整行（双列栅格里永远占满一行）。 */
function isWideField(f: DetailDrawerField): boolean {
  return f.dataType === 'textarea' || f.dataType === 'attachment'
}

/** 纯变色校验：有错给 status=error，不渲染任何红字提示条。 */
function statusOf(f: DetailDrawerField): 'error' | undefined {
  return props.errors[f.name] ? 'error' : undefined
}

function onCancel() {
  emit('cancel')
  emit('update:visible', false)
}
</script>

<style lang="less" scoped>
.sdd-title {
  font-size: var(--app-text-lg);
  font-weight: 600;
  color: var(--td-text-color-primary);
}

.sdd-split {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 16px;
  height: 100%;
  min-height: 0;
}

.sdd-split-left,
.sdd-split-right {
  min-width: 0;
  min-height: 0;
  overflow: auto;
}

.sdd-split-right {
  padding-left: 16px;
  border-left: 1px solid var(--td-component-stroke);
}

.sdd-section-title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 2px 0 10px;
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

.sdd-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 16px;
}

.sdd-span-2 {
  grid-column: 1 / -1;
}

.sdd-form-form {
  :deep(.t-form__item) { margin-bottom: 0; }
  :deep(.t-form__label) { padding-bottom: 4px; }
}

.sdd-attachment {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 32px;
  padding: 0 2px;
  border-radius: var(--td-radius-default, 3px);

  &.is-error {
    box-shadow: inset 0 0 0 1px var(--td-error-color);
  }
}

.sdd-attachment-hint {
  color: var(--td-text-color-placeholder);
  font-size: var(--app-text-sm);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>

<style lang="less">
/* 抽屉统一动效口径：展开 / 收起 240ms、标准缓动；分栏模式左右分栏各自滚动。 */
.standard-detail-drawer {
  --td-anim-duration-slow: 240ms;
  --td-anim-duration-base: 200ms;

  .t-drawer__content-wrapper {
    transition-duration: 240ms;
    transition-timing-function: cubic-bezier(0.38, 0, 0.24, 1);
  }
}
</style>
