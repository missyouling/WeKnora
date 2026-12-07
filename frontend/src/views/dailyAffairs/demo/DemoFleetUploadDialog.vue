<!--
  上传弹窗（第 96 轮，Demo 沙盒专属；视觉 1:1 对齐 `FleetUploadDialog.vue`）。

  为什么复制而不是 import：成熟组件的 transport 直连知识库上传 / 提取接口，
  Demo 必须零业务请求。这里保留它的 **DOM 结构与类名**（fu-type-row / fu-dropzone /
  fu-list / fu-item / t-progress / fu-footer）与同一套状态色，只把 transport 换成
  内存模拟：选择示例文件后按「上传中 → 解析中 → 提取中 → 提取完成」推进。

  契约：
    · 类型必填（红 `*`）；
    · `done` 一次性回传本轮全部文件，父级负责按页拆单与写历史台账；
    · 关闭前不允许中途取消（与成熟组件一致：关闭按钮只收起，不中断已完成任务）。
-->
<template>
  <t-dialog :visible="visible" :header="title" width="640px" :footer="false" placement="center"
    class="fleet-upload-dialog demo-fleet-upload" data-demo-upload-dialog @close="close">
    <div class="fu-body">
      <div class="fu-type-row">
        <span class="fu-type-label"><em class="fu-required">*</em>{{ typeLabel }}</span>
        <t-select v-model="selectedType" :options="typeOptions" :placeholder="typeLabel"
          class="fu-type-select demo-upload-type" style="width: 220px" />
      </div>

      <div class="fu-dropzone" data-demo-upload-drop @click="addSample(samples[0])">
        <t-icon name="upload" size="28px" class="fu-drop-icon" />
        <div class="fu-drop-title">点击选择或拖拽文件到此处</div>
        <div class="fu-drop-sub">支持 PDF / JPG / PNG / WEBP / BMP，可多选（演示使用示例文件）</div>
      </div>

      <div class="demo-upload-samples">
        <button v-for="s in samples" :key="s.key" type="button" class="demo-upload-sample"
          :data-demo-upload-sample="s.key" @click.stop="addSample(s)">
          <t-icon name="file" size="13px" />
          <span>{{ s.label }}</span>
          <em>{{ s.pages }} 页</em>
        </button>
      </div>

      <div v-if="tasks.length" class="fu-list">
        <div v-for="t in tasks" :key="t.key" class="fu-item">
          <t-icon :name="t.status === 'success' ? 'check-circle-filled' : 'file'" size="18px"
            class="fu-item-icon" :style="{ color: t.status === 'success' ? 'var(--td-success-color)' : 'var(--td-brand-color)' }" />
          <div class="fu-item-main">
            <div class="fu-item-head">
              <span class="fu-item-name" :title="t.sample.fileName">{{ t.sample.fileName }}</span>
              <span class="fu-item-size">{{ t.sample.size }}</span>
            </div>
            <div class="fu-item-progress">
              <template v-if="t.status === 'success'">
                <span class="fu-item-status fu-item-status--ok">提取完成</span>
              </template>
              <template v-else>
                <t-progress :percentage="t.progress" :label="false" size="small" />
                <span class="fu-item-label">{{ taskLabel(t) }}</span>
              </template>
            </div>
          </div>
          <t-button variant="text" size="small" shape="square" class="fu-item-del" title="删除该上传任务"
            @click.stop="removeTask(t.key)">
            <template #icon><t-icon name="close" size="16px" /></template>
          </t-button>
        </div>
      </div>

      <div class="fu-footer">
        <span class="fu-footer-tip">演示环境：文件仅在内存中模拟，不产生真实上传</span>
        <t-button variant="outline" size="small" data-demo-upload-close @click="close">关闭</t-button>
      </div>
    </div>
  </t-dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'

export interface DemoUploadSample {
  key: string
  label: string
  fileName: string
  pages: number
  size: string
}

interface UploadTask {
  key: string
  sample: DemoUploadSample
  progress: number
  status: 'uploading' | 'parsing' | 'extracting' | 'success'
}

const props = withDefaults(defineProps<{
  visible: boolean
  title?: string
  typeLabel?: string
  types?: string[]
  samples?: DemoUploadSample[]
}>(), {
  title: '上传文件',
  typeLabel: '单据分类',
  types: () => [],
  samples: () => [],
})

const emit = defineEmits<{
  (e: 'update:visible', v: boolean): void
  (e: 'done', payload: { type: string; samples: DemoUploadSample[] }): void
}>()

const selectedType = ref('')
const tasks = ref<UploadTask[]>([])
const timers = new Map<string, ReturnType<typeof setInterval>>()
let seq = 0
const typeOptions = computed(() => props.types.map((t) => ({ label: t, value: t })))

const taskLabel = (t: UploadTask) => (t.status === 'uploading' ? '上传中' : t.status === 'parsing' ? '解析中' : '提取中')

function clearTimers() {
  timers.forEach((timer) => clearInterval(timer))
  timers.clear()
}
function reset() {
  clearTimers()
  tasks.value = []
  selectedType.value = props.types[0] || ''
}
function close() {
  if (tasks.value.some((t) => t.status !== 'success')) {
    MessagePlugin.warning('演示上传进行中，请等待完成')
    return
  }
  clearTimers()
  emit('update:visible', false)
}

function addSample(sample?: DemoUploadSample) {
  if (!sample) return
  if (!selectedType.value) {
    MessagePlugin.warning(`请选择${props.typeLabel}`)
    return
  }
  const key = `t${++seq}`
  const task: UploadTask = { key, sample, progress: 0, status: 'uploading' }
  tasks.value.push(task)
  const timer = setInterval(() => {
    const cur = tasks.value.find((t) => t.key === key)
    if (!cur) return
    cur.progress = Math.min(100, cur.progress + 20)
    cur.status = cur.progress >= 100 ? 'success' : cur.progress >= 60 ? 'extracting' : cur.progress >= 30 ? 'parsing' : 'uploading'
    if (cur.progress >= 100) {
      clearInterval(timer)
      timers.delete(key)
      maybeFinish()
    }
  }, 240)
  timers.set(key, timer)
}

function removeTask(key: string) {
  const timer = timers.get(key)
  if (timer) { clearInterval(timer); timers.delete(key) }
  tasks.value = tasks.value.filter((t) => t.key !== key)
}

function maybeFinish() {
  if (!tasks.value.length || tasks.value.some((t) => t.status !== 'success')) return
  const samples = tasks.value.map((t) => t.sample)
  const type = selectedType.value
  window.setTimeout(() => {
    emit('done', { type, samples })
    emit('update:visible', false)
  }, 520)
}

watch(() => props.visible, (v) => { if (v) reset() })
onBeforeUnmount(clearTimers)
</script>

<style lang="less" scoped>
/* 以下结构与 `.fu-*` 类名与 FleetUploadDialog.vue 保持一致（第 96 轮复用铁律）。 */
.fu-body { padding: 4px 2px 0; }
.fu-type-row {
  display: flex; align-items: center; gap: 10px; margin-bottom: 14px;
  .fu-required { font-style: normal; color: var(--td-error-color); margin-right: 2px; }
  .fu-type-label { font-size: 13px; color: var(--td-text-color-primary); white-space: nowrap; }
}
.fu-dropzone {
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px;
  height: 120px; border: 1px dashed var(--td-component-border); border-radius: 6px;
  background: var(--td-bg-color-secondarycontainer); cursor: pointer;
  transition: border-color .2s, background .2s; margin-bottom: 10px;
  &:hover { border-color: var(--td-brand-color); background: var(--td-brand-color-light); }
  .fu-drop-icon { color: var(--td-brand-color); }
  .fu-drop-title { font-size: 13px; color: var(--td-text-color-primary); }
  .fu-drop-sub { font-size: 12px; color: var(--td-text-color-placeholder); }
}
.demo-upload-samples { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
.demo-upload-sample {
  display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px;
  border: 1px solid var(--td-component-border); border-radius: 6px; background: #fff;
  font-size: 12px; color: var(--td-text-color-primary); cursor: pointer;
  em { font-style: normal; color: var(--td-text-color-placeholder); }
  &:hover { border-color: var(--td-brand-color); color: var(--td-brand-color); }
}
.fu-list { display: flex; flex-direction: column; gap: 8px; max-height: 280px; overflow-y: auto; margin-bottom: 14px; }
.fu-item {
  display: flex; align-items: center; gap: 10px; padding: 8px 10px;
  border: 1px solid var(--td-component-border); border-radius: 6px; background: var(--td-bg-color-container);
  .fu-item-icon { flex: none; }
  .fu-item-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
  .fu-item-head { display: flex; align-items: center; gap: 8px; }
  .fu-item-name { font-size: 13px; color: var(--td-text-color-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .fu-item-size { flex: none; font-size: 12px; color: var(--td-text-color-placeholder); }
  .fu-item-progress {
    display: flex; align-items: center; gap: 8px;
    :deep(.t-progress) { flex: 1; }
    .fu-item-label { flex: none; width: 84px; font-size: 12px; color: var(--td-text-color-secondary); }
    .fu-item-status--ok { font-size: 12px; color: var(--td-success-color); }
  }
  .fu-item-del { flex: none; opacity: 0; color: var(--td-text-color-placeholder); transition: opacity .2s ease; }
  &:hover .fu-item-del, .fu-item-del:focus-visible { opacity: 1; }
}
.fu-footer {
  display: flex; align-items: center; justify-content: flex-end; gap: 12px;
  .fu-footer-tip { flex: 1; font-size: 12px; color: var(--td-text-color-placeholder); }
}
</style>