<!--
  StandardDetailDrawer —— 全站唯一「新增 / 编辑 / 详情」抽屉基座（第 86 轮，87 轮重排版）。

  两种模式：
    · mode="form"  普通表单抽屉：默认 760px / 最小 680px；
    · mode="split" 左图右表分栏：默认 1100px / 最小 960px。

  排版统一由 `StandardDetailForm` 渲染（1:1 对齐人事管理）：
    · 标签在输入框左侧同行（84px 右对齐，不折行）；
    · 双列紧凑栅格，所有控件 width:100%；
    · textarea / attachment 跨整行；附件走中台附件组件，无原生 file input 暴露；
    · 绿色竖条分组标题；校验只变色不出红字。

  底栏：唯一通栏固定 Footer（顶分隔线 / 右对齐 / 白底描边「取消」+ 主题绿实心「保存」；
  只读只留「关闭」）。拖拽手柄由 SettingDrawer 统一挂载 `PanelResizeHandle`。
-->
<template>
  <SettingDrawer v-model:visible="innerVisible" :title="title" :width="resolvedWidth"
    handle-variant="da"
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

    <!-- 分栏模式：左预览（撑满、无空滚动条）/ 右表单（同一套标准排版） -->
    <div v-if="mode === 'split'" class="sdd-split">
      <div class="sdd-split-left" data-sdd-split-left>
        <slot name="preview" />
      </div>
      <div class="sdd-split-right" data-sdd-split-right>
        <slot>
          <StandardDetailForm :fields="fields" :form="form" :errors="errors"
            :section-title="sectionTitle" :readonly="readonly" :two-column="false" />
        </slot>
      </div>
    </div>

    <!-- 普通表单模式 -->
    <div v-else class="sdd-form">
      <slot>
        <StandardDetailForm :fields="fields" :form="form" :errors="errors"
          :section-title="sectionTitle" :readonly="readonly" :two-column="true" />
      </slot>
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
import { computed, onBeforeUnmount, watch } from 'vue'
import SettingDrawer from '@/components/settings/SettingDrawer.vue'
import StandardDetailForm, { type DetailDrawerField } from './StandardDetailForm.vue'

export type { DetailDrawerField }

const props = withDefaults(defineProps<{
  visible: boolean
  /** 4 字级极简标题（「合同详情」「新增记录」） */
  title: string
  /** form = 普通双列表单；split = 左图右表 */
  mode?: 'form' | 'split'
  width?: string
  minWidth?: number
  maxWidth?: number
  storageKey?: string
  saving?: boolean
  dirty?: boolean
  readonly?: boolean
  hideFooter?: boolean
  form?: Record<string, any>
  fields?: DetailDrawerField[]
  errors?: Record<string, boolean>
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

function onCancel() {
  emit('cancel')
  emit('update:visible', false)
}

/**
 * Esc 的嵌套收敛（第 111 轮）。
 *
 * TDesign 的 Drawer 默认 `closeOnEscKeydown`，文档级监听会直接把抽屉关掉。
 * 于是「在下拉里按 Esc 收浮层」会连带关掉整个抽屉，用户刚填的一整屏内容
 * 随之丢弃（第 110 轮 d108 B3 的真因：Esc 之后保存点了 0 次 PUT）。
 *
 * 这里在**捕获阶段**拦一层：只要屏幕上还有打开的浮层（下拉 / 气泡 / 级联面板），
 * Esc 就只关浮层 —— 阻止事件继续传到 Drawer，并把焦点移出控件以收起浮层。
 * 没有浮层时放行，保持「Esc = 取消」的既有习惯。
 */
function hasOpenPopup(): boolean {
  const nodes = Array.from(document.querySelectorAll('.t-popup'))
  return nodes.some((el) => {
    const r = el.getBoundingClientRect()
    if (r.width < 20 || r.height < 10) return false
    const cs = getComputedStyle(el)
    return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0'
  })
}

function onEscCapture(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !props.visible) return
  if (!hasOpenPopup()) return
  e.stopPropagation()
  // 让 TDesign 自己收起浮层：它按 blur 关闭
  const active = document.activeElement as HTMLElement | null
  if (active && typeof active.blur === 'function') active.blur()
}

watch(() => props.visible, (v) => {
  if (typeof document === 'undefined') return
  if (v) document.addEventListener('keydown', onEscCapture, true)
  else document.removeEventListener('keydown', onEscCapture, true)
}, { immediate: true })

onBeforeUnmount(() => {
  if (typeof document === 'undefined') return
  document.removeEventListener('keydown', onEscCapture, true)
})
</script>

<style lang="less" scoped>
.sdd-title {
  font-size: var(--app-text-lg);
  font-weight: 600;
  color: var(--td-text-color-primary);
}

.sdd-split {
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr);
  gap: 16px;
  height: 100%;
  min-height: 0;
}

/* 左预览：撑满容器高度，自身不产生滚动条 */
.sdd-split-left {
  min-width: 0;
  min-height: 0;
  height: 100%;
  overflow: hidden;
  display: flex;
}

.sdd-split-right {
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  padding-left: 16px;
  border-left: 1px solid var(--td-component-stroke);
}
</style>

<style lang="less">
/* 抽屉统一动效口径：展开 / 收起 240ms、标准缓动。 */
.standard-detail-drawer {
  --td-anim-duration-slow: 240ms;
  --td-anim-duration-base: 200ms;

  .t-drawer__content-wrapper {
    transition-duration: 240ms;
    transition-timing-function: cubic-bezier(0.38, 0, 0.24, 1);
  }
}
</style>
