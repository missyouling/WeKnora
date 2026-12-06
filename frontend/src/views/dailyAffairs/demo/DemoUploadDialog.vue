<!--
  模拟上传弹窗（第 95 轮，Demo 沙盒专属）。

  目的：演示「模式一 B / 模式一 A」的**源文件入库**链路 —— 上传 → 解析 → 提取 → 入列，
  全程纯前端模拟，零后端请求。

  交互契约（与真机验收脚本对齐）：
    · 拖拽 / 点击示例文件二选一；示例文件是唯一可用的文件源（演示不读本地磁盘）；
    · `单据分类` 必填（红 `*`），未选分类时「开始上传」禁用；
    · 上传后状态按 `上传中 → 解析中 → 提取中 → 提取成功` 逐段推进；
    · 成功后 `done` 事件把 `{ category, sample }` 交给父级入列，父级同时写历史台账。
-->
<template>
  <t-dialog :visible="visible" :header="title" :footer="false" width="520px" destroy-on-close
    data-demo-upload-dialog @close="close">
    <div class="demo-upload">
      <div class="demo-upload-drop" data-demo-upload-drop @click="pickFirstSample">
        <t-icon name="cloud-upload" size="28px" />
        <div class="demo-upload-drop-title">拖拽文件到此处</div>
        <div class="demo-upload-drop-hint">支持 PDF / JPG / PNG，演示环境请点击下方示例文件</div>
      </div>

      <div class="demo-upload-label">示例文件</div>
      <div class="demo-upload-samples">
        <button v-for="s in samples" :key="s.key" type="button" class="demo-upload-sample"
          :class="{ active: sampleKey === s.key }" :data-demo-upload-sample="s.key"
          @click="sampleKey = s.key">
          <t-icon name="file" size="14px" />
          <span class="demo-upload-sample-name">{{ s.label }}</span>
          <span class="demo-upload-sample-pages">{{ s.pages }} 页</span>
        </button>
      </div>

      <div class="demo-upload-field">
        <label class="demo-upload-label is-required">{{ categoryLabel }}</label>
        <t-select v-model="category" :options="categoryOptions" placeholder="请选择"
          :clearable="false" data-demo-upload-category />
      </div>

      <div v-if="status" class="demo-upload-status" data-demo-upload-status>
        <t-icon :name="statusIcon" size="16px" :class="statusClass" />
        <span>{{ status }}</span>
      </div>

      <div class="demo-upload-actions">
        <t-button variant="outline" size="small" data-demo-upload-cancel @click="close">取消</t-button>
        <t-button theme="primary" size="small" data-demo-upload-start
          :disabled="!canStart" :loading="running" @click="start">开始上传</t-button>
      </div>
    </div>
  </t-dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'

export interface UploadSample {
  key: string
  label: string
  fileName: string
  pages: number
}

const props = withDefaults(defineProps<{
  visible: boolean
  title?: string
  categoryLabel?: string
  categories?: string[]
  samples?: UploadSample[]
}>(), {
  title: '上传文件',
  categoryLabel: '单据分类',
  categories: () => [],
  samples: () => [],
})

const emit = defineEmits<{
  (e: 'update:visible', v: boolean): void
  (e: 'done', payload: { category: string; sample: UploadSample }): void
}>()

const STEPS = ['上传中', '解析中', '提取中', '提取成功'] as const

const sampleKey = ref('')
const category = ref('')
const step = ref(-1)
const running = ref(false)
let timer: ReturnType<typeof setTimeout> | null = null

const categoryOptions = computed(() => props.categories.map((c) => ({ label: c, value: c })))
const selected = computed(() => props.samples.find((s) => s.key === sampleKey.value) || null)
const canStart = computed(() => !!selected.value && !!category.value && !running.value)
const status = computed(() => (step.value >= 0 ? STEPS[step.value] : ''))
const statusIcon = computed(() => (step.value === STEPS.length - 1 ? 'check-circle-filled' : 'loading'))
const statusClass = computed(() => (step.value === STEPS.length - 1 ? 'is-done' : 'is-running'))

function clearTimer() {
  if (timer) { clearTimeout(timer); timer = null }
}

function reset() {
  clearTimer()
  sampleKey.value = ''
  category.value = ''
  step.value = -1
  running.value = false
}

function close() {
  if (running.value) return
  emit('update:visible', false)
}

function pickFirstSample() {
  if (!sampleKey.value && props.samples.length) sampleKey.value = props.samples[0].key
}

function start() {
  if (!selected.value || !category.value) {
    MessagePlugin.warning(`请选择示例文件与${props.categoryLabel}`)
    return
  }
  running.value = true
  step.value = 0
  const run = () => {
    if (step.value < STEPS.length - 1) {
      step.value += 1
      timer = setTimeout(run, 420)
      return
    }
    const payload = { category: category.value, sample: selected.value! }
    timer = setTimeout(() => {
      running.value = false
      emit('done', payload)
      emit('update:visible', false)
    }, 320)
  }
  timer = setTimeout(run, 420)
}

watch(() => props.visible, (v) => { if (v) reset() })
onBeforeUnmount(clearTimer)
</script>

<style scoped>
.demo-upload { display: flex; flex-direction: column; gap: 12px; }
.demo-upload-drop {
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px;
  padding: 22px 12px; border: 1px dashed var(--td-component-stroke); border-radius: 6px;
  background: var(--td-bg-color-container-hover); color: var(--td-text-color-secondary);
  cursor: pointer; transition: border-color .2s;
}
.demo-upload-drop:hover { border-color: var(--td-brand-color); }
.demo-upload-drop-title { font-size: 13px; color: var(--td-text-color-primary); }
.demo-upload-drop-hint { font-size: 12px; }
.demo-upload-label { font-size: 13px; color: var(--td-text-color-primary); }
.demo-upload-label.is-required::before { content: '*'; color: var(--td-error-color); margin-right: 2px; }
.demo-upload-samples { display: flex; flex-wrap: wrap; gap: 8px; }
.demo-upload-sample {
  display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px;
  border: 1px solid var(--td-component-stroke); border-radius: 4px; background: #fff;
  font-size: 12px; color: var(--td-text-color-primary); cursor: pointer;
}
.demo-upload-sample.active { border-color: var(--td-brand-color); color: var(--td-brand-color); background: var(--td-brand-color-light); }
.demo-upload-sample-pages { color: var(--td-text-color-placeholder); }
.demo-upload-field { display: flex; flex-direction: column; gap: 6px; }
.demo-upload-status {
  display: flex; align-items: center; gap: 6px; font-size: 13px;
  color: var(--td-text-color-secondary);
}
.demo-upload-status .is-done { color: var(--td-success-color); }
.demo-upload-status .is-running { color: var(--td-brand-color); }
.demo-upload-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px; }
</style>