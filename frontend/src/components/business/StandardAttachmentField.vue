<!--
  标准附件字段（第 87 轮）。

  替换浏览器原生 `<input type="file">` 裸露样式：
  描边上传按钮 + 已上传文件列表 + 行内预览 / 删除图标，无分类下拉。
  `input[type=file]` 仅作为隐藏的原生触发器（display:none），不参与视觉。

  纯展示 + 内存态：不做上传，只维护文件名列表，供表单/演示使用；
  真实上传由业务字段自行接管（车队用 FleetAttachmentBag）。
-->
<template>
  <div class="saf" data-standard-attachment>
    <div class="saf-head">
      <t-button variant="outline" size="small" :disabled="readonly" data-saf-pick @click="pick">
        <template #icon><t-icon name="upload" size="14px" /></template>
        选择文件
      </t-button>
      <span class="saf-hint">{{ files.length ? `${files.length} 个附件` : '未上传' }}</span>
    </div>
    <ul v-if="files.length" class="saf-list">
      <li v-for="(f, i) in files" :key="`${f.name}-${i}`" class="saf-item">
        <t-icon :name="iconOf(f.name)" size="14px" class="saf-icon" />
        <span class="saf-name" :title="f.name">{{ f.name }}</span>
        <button type="button" class="saf-act" title="预览" data-saf-preview @click="previewOf(f)">预览</button>
        <button v-if="!readonly" type="button" class="saf-act saf-act--del" title="删除"
          data-saf-remove @click="removeAt(i)">删除</button>
      </li>
    </ul>
    <input ref="fileRef" class="saf-native" type="file" multiple tabindex="-1" aria-hidden="true"
      @change="onNativePick" />
    <t-dialog v-model:visible="previewVisible" :header="previewName || '附件预览'" :footer="false"
      width="720px" placement="center" class="saf-preview-dialog">
      <div class="saf-preview-box">
        <t-icon name="file-1" size="40px" />
        <span class="saf-preview-name">{{ previewName }}</span>
        <span class="saf-preview-hint">演示占位：接入真实预览器后在此渲染文件内容</span>
      </div>
    </t-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'

export interface AttachmentItem { name: string; size?: number }

const props = withDefaults(defineProps<{
  modelValue?: AttachmentItem[]
  readonly?: boolean
}>(), {
  modelValue: () => [],
  readonly: false,
})

const emit = defineEmits<{ (e: 'update:modelValue', v: AttachmentItem[]): void }>()

const fileRef = ref<HTMLInputElement | null>(null)
const previewVisible = ref(false)
const previewName = ref('')
const files = computed<AttachmentItem[]>(() => (Array.isArray(props.modelValue) ? props.modelValue : []))

function pick() {
  fileRef.value?.click()
}

function onNativePick(e: Event) {
  const input = e.target as HTMLInputElement
  const picked: AttachmentItem[] = Array.from(input.files || []).map((f) => ({ name: f.name, size: f.size }))
  if (picked.length) emit('update:modelValue', [...files.value, ...picked])
  input.value = ''
}

function removeAt(i: number) {
  emit('update:modelValue', files.value.filter((_, idx) => idx !== i))
}

function previewOf(f: AttachmentItem) {
  previewName.value = f.name
  previewVisible.value = true
}

function iconOf(name: string): string {
  if (/\.(png|jpe?g|webp|gif)$/i.test(name)) return 'image'
  if (/\.pdf$/i.test(name)) return 'file-pdf'
  return 'file'
}
</script>

<style lang="less" scoped>
.saf {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  width: 100%;
}

.saf-head {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.saf-hint {
  font-size: 12px;
  color: var(--td-text-color-placeholder);
}

/* 原生控件只做触发器：不可见、不占位 */
.saf-native {
  display: none;
}

.saf-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.saf-item {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 4px 8px;
  border: 1px solid var(--td-component-stroke);
  border-radius: 4px;
  background: var(--td-bg-color-container);
}

.saf-icon {
  flex: 0 0 auto;
  color: var(--td-text-color-secondary);
}

.saf-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  color: var(--td-text-color-primary);
}

.saf-act {
  flex: 0 0 auto;
  padding: 0;
  border: 0;
  background: transparent;
  font-size: 12px;
  color: var(--td-brand-color);
  cursor: pointer;

  &--del { color: var(--td-error-color); }
}

.saf-preview-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 320px;
  border: 1px dashed var(--td-component-stroke);
  border-radius: 8px;
  color: var(--td-text-color-secondary);
  background: var(--td-bg-color-secondarycontainer);
}

.saf-preview-name { font-size: 13px; color: var(--td-text-color-primary); }
.saf-preview-hint { font-size: 12px; color: var(--td-text-color-placeholder); }
</style>
