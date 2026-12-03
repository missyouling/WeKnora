<!--
  DemoRefPicker —— Demo 沙盒的「搜索并引用其它卡片字段」（第 90 轮）。

  与生产 `SourceFieldPicker` 视觉一致（同款输入框 + 浮层候选、分类标签 + 字段名），
  但候选来自**内存**而非后端：Demo 是零后端请求的活体样板，不能为了演示引用
  去拉 `fleet/cert-groups` 与 `subs`。
  面板同样 teleport 到 body 并向上/向下自动避让 —— 与生产修复保持同一交互契约。
-->
<template>
  <div ref="rootRef" class="demo-ref-picker" data-demo-ref-picker>
    <t-input :model-value="keyword" :placeholder="placeholder" clearable
      @update:model-value="onInput" @focus="open = true" @enter="pickFirst">
      <template #prefixIcon><t-icon name="search" size="16px" /></template>
    </t-input>

    <teleport to="body">
      <div v-if="open" ref="panelRef" class="drp-panel" :style="panelStyle" data-demo-ref-panel @mousedown.stop>
        <div v-if="!filtered.length" class="drp-empty">没有匹配的字段</div>
        <button v-for="o in filtered" :key="o.key" type="button" class="drp-option"
          :data-demo-ref-option="o.key" :title="o.label" @click="pick(o)">
          <span class="drp-cat">{{ cardLabel(o.card) }}</span>
          <span class="drp-name">{{ o.label }}</span>
        </button>
      </div>
    </teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

export interface DemoRefOption {
  key: string
  label: string
  name: string
  card: 'form' | 'doc'
  dataType: string
}

const props = withDefaults(defineProps<{
  options: DemoRefOption[]
  exclude?: string[]
  placeholder?: string
}>(), {
  exclude: () => [],
  placeholder: '搜索并引用其它卡片的字段',
})

const emit = defineEmits<{ (e: 'select', o: DemoRefOption): void }>()

const keyword = ref('')
const open = ref(false)
const rootRef = ref<HTMLElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)
const anchorRect = ref({ left: 0, top: 0, bottom: 0, width: 260 })
const PANEL_MAX_H = 260

const cardLabel = (c: 'form' | 'doc') => (c === 'form' ? '表单台账' : '单据档案')

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  const excluded = new Set(props.exclude || [])
  return props.options
    .filter((o) => !excluded.has(o.key))
    .filter((o) => !kw || o.label.toLowerCase().includes(kw) || o.name.toLowerCase().includes(kw))
})

const panelStyle = computed(() => {
  const r = anchorRect.value
  const gap = 4
  const spaceBelow = window.innerHeight - r.bottom - gap - 8
  const spaceAbove = r.top - gap - 8
  const up = spaceBelow < 200 && spaceAbove > spaceBelow
  const maxH = Math.max(140, Math.min(PANEL_MAX_H, up ? spaceAbove : spaceBelow))
  const style: Record<string, string> = {
    position: 'fixed',
    left: `${Math.round(r.left)}px`,
    width: `${Math.round(r.width)}px`,
    maxHeight: `${Math.round(maxH)}px`,
    zIndex: '4000',
  }
  if (up) style.bottom = `${Math.round(window.innerHeight - r.top + gap)}px`
  else style.top = `${Math.round(r.bottom + gap)}px`
  return style
})

function measure() {
  const el = rootRef.value?.getBoundingClientRect()
  if (!el) return
  anchorRect.value = { left: el.left, top: el.top, bottom: el.bottom, width: el.width }
}

function onInput(v: string) {
  keyword.value = String(v ?? '')
  open.value = true
  measure()
}

function pick(o: DemoRefOption) {
  emit('select', o)
  keyword.value = ''
  open.value = false
}

function pickFirst() {
  const o = filtered.value[0]
  if (o) pick(o)
}

function onDocClick(e: MouseEvent) {
  if (!open.value) return
  const t = e.target as Node
  if (rootRef.value?.contains(t) || panelRef.value?.contains(t)) return
  open.value = false
}
function onViewportChange() { if (open.value) measure() }

watch(open, (v) => { if (v) { measure(); void nextTick(measure) } })

onMounted(() => {
  document.addEventListener('mousedown', onDocClick)
  window.addEventListener('resize', onViewportChange)
  window.addEventListener('scroll', onViewportChange, true)
})
onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocClick)
  window.removeEventListener('resize', onViewportChange)
  window.removeEventListener('scroll', onViewportChange, true)
})
</script>

<style scoped lang="less">
.demo-ref-picker { width: 100%; }

.drp-panel {
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 4px;
  border: 1px solid var(--td-component-stroke);
  border-radius: 6px;
  background: var(--td-bg-color-container);
  box-shadow: var(--td-shadow-2);
}

.drp-empty { padding: 10px; font-size: 12px; color: var(--td-text-color-placeholder); }

.drp-option {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 32px;
  padding: 0 8px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  font-size: 12px;
  color: var(--td-text-color-primary);
  cursor: pointer;
  text-align: left;
  &:hover { background: var(--td-bg-color-secondarycontainer); }
}

.drp-cat {
  flex: 0 0 auto;
  padding: 0 6px;
  height: 18px;
  line-height: 18px;
  border-radius: 9px;
  background: var(--td-brand-color-1);
  color: var(--td-brand-color-7);
  font-size: 11px;
}

.drp-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
