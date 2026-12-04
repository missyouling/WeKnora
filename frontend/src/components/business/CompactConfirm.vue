<!--
  危险操作确认气泡（第 93 轮，全站唯一实现）。

  基准：WeKnora 原项目「知识库列表 -> 批量删除」的确认气泡，也就是 TDesign
  `Popconfirm` 的原生形态 —— 橙色圆形 `!` 警示图标 + 文案 + 底部右对齐
  `取消 / 删除`（取消在左、浅色底；删除在右、实心红底）。

  为什么不再自造样式：第 92 轮曾把正文与按钮全部换成自绘结构（去掉图标、
  按钮顺序反置、取消做成文字按钮），结果与原项目视觉完全不一致，而且非受控
  场景下自绘「取消」只是 emit 事件、没人负责关闭弹层，点击后纹丝不动。

  现在的实现只是 TDesign 原生 Popconfirm 的一层薄封装：
    · 颜色/图标/按钮/间距/圆角全部来自组件库，天然与原项目同值；
    · 关闭由 Popconfirm 自己负责（confirm / cancel / 点击外部 / Esc 都可靠）；
    · `visible` 只在调用方传了才透传（TDesign 用 `hasOwnProperty` 判受控，
      传 `:visible="undefined"` 也会被当成受控 → 弹层永远打不开）。

  用法：
    <CompactConfirm content="确定删除该附件？" @confirm="remove(a)">
      <t-button theme="danger">删除</t-button>
    </CompactConfirm>

  受控用法（⋮ 菜单里点「删除」后再弹）：
    <CompactConfirm :visible="delName === row.name" content="..."
      @confirm="onRemove" @cancel="delName = ''"
      @update:visible="(v) => { if (!v) delName = '' }">
      <span class="anchor" />
    </CompactConfirm>

  自定义正文（如发票多页文件的三选一）用 #content 插槽，图标仍由组件渲染。
-->
<template>
  <t-popconfirm v-bind="controlledBind" :theme="theme" :placement="placement"
    :content="hasContentSlot ? undefined : content"
    :confirm-btn="{ content: confirmText, theme: confirmTheme }"
    :cancel-btn="{ content: cancelText }"
    @confirm="onConfirm" @cancel="onCancel" @visible-change="onPopupVisibleChange">
    <template v-if="hasContentSlot" #content><slot name="content" /></template>
    <slot />
  </t-popconfirm>
</template>

<script setup lang="ts">
import { computed, ref, useSlots, watch } from 'vue'

const props = withDefaults(defineProps<{
  /** 单行文案；使用 #content 插槽时可省略 */
  content?: string
  /** 确认按钮文案（默认「删除」） */
  confirmText?: string
  /** 确认按钮主题：危险操作用 danger（实心红） */
  confirmTheme?: 'danger' | 'warning' | 'default'
  cancelText?: string
  /** 气泡主题决定警示图标：warning/danger 为橙色 `!`，default 为蓝色 `i` */
  theme?: 'default' | 'warning' | 'danger'
  placement?: 'top' | 'bottom' | 'left' | 'right' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
  /** 受控可见（不传则跟随 trigger 点击，由 Popconfirm 自管） */
  visible?: boolean
}>(), {
  content: '',
  confirmText: '删除',
  confirmTheme: 'danger',
  cancelText: '取消',
  theme: 'warning',
  placement: 'top',
  visible: undefined,
})

const emit = defineEmits<{
  (e: 'confirm'): void
  (e: 'cancel'): void
  (e: 'update:visible', v: boolean): void
}>()

const slots = useSlots()
const hasContentSlot = computed(() => !!slots.content)

/** 受控时以外部值为唯一真源；非受控传 undefined，让 Popconfirm 自己管开关。 */
const inner = ref<boolean>(!!props.visible)
watch(() => props.visible, (v) => { if (v !== undefined) inner.value = !!v })

/** 受控时才把 `visible` 放进 props；非受控时完全不出现在 vnode.props 里。 */
const controlledBind = computed<Record<string, unknown>>(
  () => (props.visible === undefined ? {} : { visible: inner.value }),
)

function onPopupVisibleChange(v: boolean) {
  if (props.visible === undefined) return
  inner.value = v
  emit('update:visible', v)
}

function onConfirm() {
  emit('confirm')
}

function onCancel() {
  emit('cancel')
}
</script>
