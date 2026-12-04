<!--
  紧凑型危险操作确认气泡（第 92 轮，全站唯一实现）。

  基准：`发票管理` 列表浮动栏的删除气泡 —— 紧凑宽度、单行文案、小尺寸按钮、
  红底实心「删除」+ 轻量文字「取消」。此前各模块用 TDesign 默认 Popconfirm，
  自带图标 + 两行文案 + 大按钮，既啰嗦又不统一。

  用法（替代 `<t-popconfirm theme="warning" :content=... :confirm-btn=... />`）：

    <CompactConfirm content="确定删除该记录？" @confirm="doDelete">
      <t-button>删除</t-button>
    </CompactConfirm>

  受控用法（菜单里点「删除」后再弹）：
    <CompactConfirm :visible="delName === row.name" content="...">
      <span class="opaque-anchor" />
    </CompactConfirm>

  样式说明：内距沿用 TDesign 默认（与发票气泡同值），只有正文最小宽度与按钮间距
  在全局块里统一 —— 气泡被 teleport 到 body，scoped 样式管不到。
-->
<template>
  <!--
    注意：不能写 `:visible="undefined"`。TDesign 用 `hasOwnProperty(vnode.props, 'visible')`
    判断是否受控 —— 只要 props 里出现该键，即使值是 undefined 也算受控，
    弹层永远打不开（真机踩过）。所以非受控时用 v-bind 整个不传这个键。
  -->
  <t-popconfirm v-bind="controlledBind" theme="default" :placement="placement"
    :confirm-btn="null" :cancel-btn="null"
    :popup-props="{ overlayClassName: 'da-confirm', overlayStyle: { width: 'auto' } }"
    @visible-change="onPopupVisibleChange">
    <template #content>
      <div class="da-confirm-body" data-da-confirm-body>
        <div class="da-confirm-title" data-da-confirm-title>{{ content }}</div>
        <div class="da-confirm-actions">
          <t-button size="small" theme="danger" data-da-confirm-ok @click="onConfirm">
            {{ confirmText }}
          </t-button>
          <t-button size="small" variant="text" data-da-confirm-cancel @click="onCancel">取消</t-button>
        </div>
      </div>
    </template>
    <slot />
  </t-popconfirm>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'

const props = withDefaults(defineProps<{
  /** 单行文案，如「确定删除「电压等级」？」 */
  content: string
  /** 确认按钮文案（默认「删除」） */
  confirmText?: string
  placement?: 'top' | 'bottom' | 'left' | 'right' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
  /** 受控可见（不传则跟随 trigger 点击） */
  visible?: boolean
}>(), {
  confirmText: '删除',
  placement: 'top',
  visible: undefined,
})

const emit = defineEmits<{
  (e: 'confirm'): void
  (e: 'cancel'): void
  (e: 'update:visible', v: boolean): void
}>()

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
  if (props.visible !== undefined) {
    inner.value = false
    emit('update:visible', false)
  }
}

function onCancel() {
  emit('cancel')
  if (props.visible !== undefined) {
    inner.value = false
    emit('update:visible', false)
  }
}
</script>

<style lang="less">
/**
 * 全局口径（气泡 teleport 到 body，必须写在非 scoped 块）：
 *   · 内距沿用 TDesign 默认（与发票管理的气泡完全同值）；
 *   · 正文最小宽度 200px —— 与发票 `.del-pop-body { min-width: 200px }` 一致；
 *   · 文案单行、13px/1.5；按钮行右对齐、间距 8px、尺寸 small。
 */
.da-confirm .t-popconfirm__content {
  /* 与发票 `del-pop` 完全同值：TDesign 默认的四边 16px，不再自定义内距 */
  padding: 16px;
}
/* 发票的紧凑气泡没有警示图标，这里一并去掉（图标会让标题行变高、也更啰嗦） */
.da-confirm .t-popconfirm__body > .t-icon {
  display: none;
}
.da-confirm .da-confirm-body {
  min-width: 200px;
}
.da-confirm .da-confirm-title {
  font-size: 13px;
  line-height: 1.5;
  color: var(--td-text-color-primary);
  margin-bottom: 12px;
}
.da-confirm .da-confirm-actions {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 8px;
}
</style>
