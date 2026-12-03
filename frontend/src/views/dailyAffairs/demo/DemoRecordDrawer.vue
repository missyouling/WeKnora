<!--
  DemoRecordDrawer —— Demo 沙盒专属编辑/新增抽屉（第 89 轮）。

  与中台 `StandardDetailDrawer` 的差异（全部为 Demo 待验证形态，按 §12 隔离在副本内）：
    · 只保留单栏表单（**彻底废弃双栏**）；
    · 源文件预览折叠在表单下方，默认收起；
    · 点附件「预览」时抽屉**向左扩栏**，左栏为附件预览（文件名 / 1/N / 上一份 / 下一份 / 关闭），
      不弹二级模态；
    · 字段渲染严格按当前卡片的字段配置（顺序、别名、必填 *、数据类型组件）；
    · 校验只变色不出红字；状态字段在抽屉内同样是语义彩色文字。

  抽屉壳仍复用 `SettingDrawer`（原生 Teleport / 焦点管理 / 底栏 / 拖拽锚点都在壳里），
  沙盒只接管内容与排版。
-->
<template>
  <SettingDrawer v-model:visible="innerVisible" :title="title" width="760px" :min-width="680"
    storage-key="weknora-demo-record-width" destroy-on-close cancel-text="取消" confirm-text="保存"
    :confirm-loading="saving" class="demo-record-drawer" data-demo-record-drawer
    @confirm="emit('save')" @cancel="onCancel">
    <div class="drd-body" :class="{ 'has-preview': previewOpen }">
      <!-- 左栏：附件预览（仅在点「预览」后出现） -->
      <aside v-if="previewOpen" class="drd-preview" data-demo-attach-preview>
        <header class="drd-preview-head">
          <div class="drd-preview-title" :title="currentAttachment?.name">
            {{ currentAttachment?.name || '附件预览' }}
          </div>
          <div class="drd-preview-tools">
            <span class="drd-preview-seq" data-demo-attach-seq>{{ previewIndex + 1 }} / {{ attachments.length }}</span>
            <t-button variant="text" size="small" shape="square" data-demo-attach-prev
              :disabled="previewIndex <= 0" @click="emit('preview-step', -1)">
              <template #icon><t-icon name="chevron-left" size="16px" /></template>
            </t-button>
            <t-button variant="text" size="small" shape="square" data-demo-attach-next
              :disabled="previewIndex >= attachments.length - 1" @click="emit('preview-step', 1)">
              <template #icon><t-icon name="chevron-right" size="16px" /></template>
            </t-button>
            <t-button variant="text" size="small" shape="square" data-demo-attach-close @click="emit('preview-close')">
              <template #icon><t-icon name="close" size="16px" /></template>
            </t-button>
          </div>
        </header>
        <div class="drd-preview-stage">
          <div class="drd-paper">
            <div class="drd-paper-title">附件预览</div>
            <div class="drd-paper-sub">{{ currentAttachment?.name || '' }}</div>
            <div v-for="i in 7" :key="i" class="drd-paper-line" :style="{ width: `${94 - i * 8}%` }" />
            <div class="drd-paper-foot">演示数据 · 非真实文件</div>
          </div>
        </div>
      </aside>

      <!-- 右栏：单列表单 -->
      <section class="drd-form">
        <div class="drd-section">{{ sectionTitle }}</div>
        <div class="drd-grid">
          <div v-for="f in fields" :key="f.name" class="drd-item"
            :class="{ 'span-2': f.dataType === 'textarea' || f.dataType === 'attachment', 'is-error': !!errors[f.name] }"
            :data-demo-field="f.name">
            <label class="drd-label">
              <span v-if="f.required" class="drd-required">*</span>{{ f.label }}
              <span v-if="f.refSource" class="drd-ref-tag">引用</span>
            </label>

            <div class="drd-control">
              <t-textarea v-if="f.dataType === 'textarea'" :model-value="textOf(f.name)" :autosize="{ minRows: 2, maxRows: 5 }"
                :disabled="readonly || !!f.refSource" :placeholder="`请输入${f.label}`"
                @update:model-value="(v: string) => change(f.name, v)" />

              <t-date-picker v-else-if="f.dataType === 'date'" :model-value="textOf(f.name)" format="YYYY-MM-DD"
                value-type="YYYY-MM-DD" clearable :disabled="readonly || !!f.refSource" style="width: 100%"
                @update:model-value="(v: any) => change(f.name, v || '')" />

              <t-date-picker v-else-if="f.dataType === 'datetime'" :model-value="textOf(f.name)"
                format="YYYY-MM-DD HH:mm:ss" value-type="YYYY-MM-DD HH:mm:ss" enable-time-picker clearable
                :disabled="readonly || !!f.refSource" style="width: 100%"
                @update:model-value="(v: any) => change(f.name, v || '')" />

              <t-date-picker v-else-if="f.dataType === 'month'" :model-value="textOf(f.name)" mode="month"
                format="YYYY-MM" value-type="YYYY-MM" clearable :disabled="readonly || !!f.refSource" style="width: 100%"
                @update:model-value="(v: any) => change(f.name, v || '')" />

              <!-- 状态：语义彩色文字（与列表单元格同源） -->
              <div v-else-if="f.dataType === 'status' || f.name === '状态'"
                class="drd-status" :class="`is-${statusToneOf(textOf(f.name))}`">
                <t-select :model-value="textOf(f.name)" :options="statusOptions" :disabled="readonly || !!f.refSource"
                  style="width: 100%" @update:model-value="(v: any) => change(f.name, v || '')" />
              </div>

              <!-- 附件：预览 / 删除（删除二次确认） -->
              <div v-else-if="f.dataType === 'attachment'" class="drd-attach">
                <div v-for="(a, i) in attachments" :key="a.name" class="drd-attach-item" :data-demo-attach-item="a.name">
                  <t-icon name="file" size="14px" class="drd-attach-icon" />
                  <span class="drd-attach-name" :title="a.name">{{ a.name }}</span>
                  <t-button variant="text" size="small" data-demo-attach-open @click="emit('preview-open', i)">预览</t-button>
                  <t-popconfirm theme="warning" placement="left" content="删除该附件？"
                    :confirm-btn="{ content: '删除', theme: 'danger' }" :cancel-btn="{ content: '取消' }"
                    @confirm="emit('attach-remove', i)">
                    <t-button variant="text" size="small" theme="danger" data-demo-attach-del>删除</t-button>
                  </t-popconfirm>
                </div>
                <div v-if="!attachments.length" class="drd-attach-empty">暂无附件</div>
              </div>

              <!-- 数字 / 金额：用纯文本输入，才能拦住「中文/字母」并变红 -->
              <t-input v-else-if="f.dataType === 'number' || f.dataType === 'amount'"
                :model-value="textOf(f.name)" :disabled="readonly || !!f.refSource" inputmode="decimal"
                :placeholder="f.dataType === 'amount' ? '0.00' : '0'"
                @update:model-value="(v: string) => change(f.name, v)" />

              <t-input v-else :model-value="textOf(f.name)" :disabled="readonly || !!f.refSource"
                :placeholder="`请输入${f.label}`"
                @update:model-value="(v: string) => change(f.name, v)" />
            </div>
          </div>
        </div>

        <!-- 源文件预览：折叠在表单下方，默认收起 -->
        <div v-if="sourcePreview" class="drd-source" data-demo-source>
          <button type="button" class="drd-source-toggle" data-demo-source-toggle @click="sourceOpen = !sourceOpen">
            <t-icon :name="sourceOpen ? 'chevron-up' : 'chevron-down'" size="14px" />
            {{ sourceOpen ? '收起源文件预览' : '展开源文件预览' }}
          </button>
          <div v-if="sourceOpen" class="drd-source-stage" data-demo-source-panel>
            <div class="drd-paper">
              <div class="drd-paper-title">源文件</div>
              <div class="drd-paper-sub">{{ form['名称'] || '未命名单据' }}</div>
              <div v-for="i in 6" :key="i" class="drd-paper-line" :style="{ width: `${90 - i * 9}%` }" />
              <div class="drd-paper-foot">演示画面 · 非真实文件渲染</div>
            </div>
          </div>
        </div>
      </section>
    </div>
  </SettingDrawer>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import SettingDrawer from '@/components/settings/SettingDrawer.vue'

export interface DemoDrawerField {
  name: string
  label: string
  dataType: string
  required?: boolean
  refSource?: { card: 'form' | 'doc'; field: string }
}
export interface DemoAttachment { name: string }

const props = withDefaults(defineProps<{
  visible: boolean
  title: string
  sectionTitle?: string
  fields: DemoDrawerField[]
  form: Record<string, any>
  errors?: Record<string, boolean>
  attachments?: DemoAttachment[]
  previewIndex?: number
  previewOpen?: boolean
  sourcePreview?: boolean
  saving?: boolean
  readonly?: boolean
}>(), {
  sectionTitle: '档案信息',
  errors: () => ({}),
  attachments: () => [],
  previewIndex: 0,
  previewOpen: false,
  sourcePreview: false,
  saving: false,
  readonly: false,
})

const emit = defineEmits<{
  (e: 'update:visible', v: boolean): void
  (e: 'update:preview-open', v: boolean): void
  (e: 'field-change', name: string, value: any): void
  (e: 'preview-open', index: number): void
  (e: 'preview-close'): void
  (e: 'preview-step', delta: number): void
  (e: 'attach-remove', index: number): void
  (e: 'save'): void
  (e: 'cancel'): void
}>()

const innerVisible = computed({
  get: () => props.visible,
  set: (v: boolean) => emit('update:visible', v),
})

const sourceOpen = ref(false)
// 每次打开抽屉，源文件预览都回到收起态（与「默认折叠」一致）
watch(() => props.visible, (v) => { if (v) sourceOpen.value = false })

const statusOptions = [
  { label: '正常', value: '正常' },
  { label: '预警', value: '预警' },
  { label: '停用', value: '停用' },
  { label: '空置', value: '空置' },
]

const textOf = (name: string): string => {
  const v = props.form?.[name]
  if (v === null || v === undefined) return ''
  return String(v)
}
const change = (name: string, value: any) => emit('field-change', name, value)

const currentAttachment = computed<DemoAttachment | undefined>(() => props.attachments[props.previewIndex])

/** 状态语义色：正常=成功 / 预警=警告 / 停用=错误 / 空置=次要。 */
function statusToneOf(v: string): 'ok' | 'warn' | 'danger' | 'idle' {
  if (v === '正常') return 'ok'
  if (v === '预警') return 'warn'
  if (v === '停用') return 'danger'
  return 'idle'
}

function onCancel() {
  emit('cancel')
  emit('update:visible', false)
}
</script>

<style scoped lang="less">
.drd-body {
  display: flex;
  gap: 16px;
  height: 100%;
  min-height: 0;
  &.has-preview { align-items: stretch; }
}

.drd-form { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 10px; }

.drd-section {
  font-size: 13px;
  font-weight: 600;
  color: var(--td-text-color-primary);
  padding-left: 8px;
  border-left: 3px solid var(--td-brand-color);
  line-height: 1.2;
}

.drd-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 20px;
  row-gap: 10px;
}

.drd-item {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  &.span-2 { grid-column: 1 / -1; align-items: flex-start; }
}

.drd-label {
  flex: 0 0 84px;
  font-size: 13px;
  color: var(--td-text-color-primary);
  text-align: right;
  white-space: nowrap;
  line-height: 32px;
}

.drd-required { color: var(--td-error-color); margin-right: 2px; }
.drd-ref-tag {
  margin-left: 4px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--td-brand-color-1);
  color: var(--td-brand-color-7);
  font-size: 10px;
}

.drd-control { flex: 1 1 auto; min-width: 0; }

/* 校验只变色 */
.drd-item.is-error :deep(.t-input),
.drd-item.is-error :deep(.t-textarea__inner),
.drd-item.is-error :deep(.t-input__wrap),
.drd-item.is-error :deep(.t-select .t-input),
.drd-item.is-error :deep(.t-date-picker .t-input) {
  border-color: var(--td-error-color) !important;
}

/* 状态语义色：作用于 Select 内部输入框文字 */
.drd-status {
  &.is-ok :deep(.t-input__inner) { color: var(--td-success-color); }
  &.is-warn :deep(.t-input__inner) { color: var(--td-warning-color); }
  &.is-danger :deep(.t-input__inner) { color: var(--td-error-color); }
  &.is-idle :deep(.t-input__inner) { color: var(--td-text-color-secondary); }
}

.drd-attach { display: flex; flex-direction: column; gap: 4px; }
.drd-attach-item {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 8px;
  border: 1px solid var(--td-component-stroke);
  border-radius: 6px;
}
.drd-attach-icon { color: var(--td-text-color-secondary); flex: 0 0 auto; }
.drd-attach-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}
.drd-attach-empty { font-size: 12px; color: var(--td-text-color-placeholder); }

.drd-source { margin-top: 4px; border-top: 1px dashed var(--td-component-stroke); padding-top: 8px; }
.drd-source-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 0;
  background: transparent;
  padding: 0;
  font-size: 12px;
  color: var(--td-text-color-secondary);
  cursor: pointer;
}
.drd-source-stage { margin-top: 8px; }

/* 左栏附件预览 */
.drd-preview {
  flex: 0 0 46%;
  max-width: 46%;
  display: flex;
  flex-direction: column;
  min-height: 0;
  border: 1px solid var(--td-component-stroke);
  border-radius: 8px;
  overflow: hidden;
  background: var(--td-bg-color-secondarycontainer);
}
.drd-preview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  background: var(--td-bg-color-container);
  border-bottom: 1px solid var(--td-component-stroke);
}
.drd-preview-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--td-text-color-primary);
}
.drd-preview-tools { display: flex; align-items: center; gap: 2px; flex: 0 0 auto; }
.drd-preview-seq { font-size: 11px; color: var(--td-text-color-secondary); margin-right: 4px; }
.drd-preview-stage { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 12px; }

.drd-paper {
  display: flex;
  flex-direction: column;
  gap: 10px;
  height: 100%;
  min-height: 220px;
  padding: 20px 18px;
  border: 1px solid var(--td-component-stroke);
  border-radius: 4px;
  background: var(--td-bg-color-container);
}
.drd-paper-title { font-size: 15px; font-weight: 600; text-align: center; color: var(--td-text-color-primary); }
.drd-paper-sub { font-size: 12px; text-align: center; color: var(--td-text-color-secondary); }
.drd-paper-line { height: 8px; border-radius: 4px; background: var(--td-bg-color-component); }
.drd-paper-foot { margin-top: auto; font-size: 11px; text-align: right; color: var(--td-text-color-placeholder); }
</style>
