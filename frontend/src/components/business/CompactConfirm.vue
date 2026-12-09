<!--
  危险操作确认气泡（第 93 轮引入，第 94 轮修受控触发）。

  基准：WeKnora 原项目「知识库列表 -> 批量删除」的确认气泡 —— TDesign
  `Popconfirm` 的原生形态：橙色圆形 `!` 图标 + 文案 + 底部右对齐
  `取消 / 删除`（取消在左、浅灰底；删除在右、实心红）。

  两种使用形态（第 94 轮把边界彻底分开）：

  ① 非受控 / 直接点击态 —— **不传 `visible`**（附件垃圾桶、浮动栏批量删除）：
     `visible` 这个键根本不进 vnode.props，Popconfirm 自己管开关；
     点一下弹一次，取消 / 删除 / 点外部 / Esc 都可靠关闭。

  ② 受控态 —— **传了 `visible`**，显隐只由外部值决定：
     · `manual`（`⋮` 菜单包裹模式）：内部 Popup 的 trigger 从 click 改成
       context-menu，点击插槽（`⋮`）绝不弹气泡，只有外部把 `visible` 置 true
       （用户点了菜单里的「删除」）才弹。
     · 不带 `manual`（直接点击型，如分组标题上的 × ）：保留 click 触发，
       点击时先 emit `update:visible(true)` 交给父级校验，父级置 true 才真正弹出。

  第 93 轮的回归根因：组件内部维护了 `visible` 的**本地副本**。点击 `⋮` 时
  Popconfirm 自己 emit `visible-change(true)`，副本被置 true，而它又作为
  `:visible` 传回 Popconfirm —— 于是「点菜单的同时弹确认气泡」。现在受控态
  直接把外部值透传，组件不持有任何可见性状态。

  用法：
    <CompactConfirm content="确定删除该附件？" @confirm="remove(a)">
      <t-button theme="danger">删除</t-button>
    </CompactConfirm>

    <CompactConfirm manual :visible="delName === row.name" content="..."
      @confirm="onRemove" @cancel="delName = ''"
      @update:visible="(v) => { if (!v) delName = '' }">
      <t-dropdown ...>…⋮…</t-dropdown>
    </CompactConfirm>

  自定义正文（如发票多页文件的三选一）用 #content 插槽，图标仍由组件渲染。
-->
<template>
  <!--
    三按钮形态（第 106 轮）：
      Popconfirm 原生只有「取消 / 确认」两个按钮。需要三个动作时
      （重新提取：取消 / 仅提取 / 确定）改用自绘操作区 ——
      仍在同一个 Popup 气泡里，只是底部按钮由本组件渲染。

    为什么不用两个 Popconfirm 或叠两个按钮：
      气泡里必须一次看全三个选项，用户才能比较「跳过解析」与「走全流程」的差别；
      拆成两处入口会让人只点更明显的那个（与第 102 轮合并二合一的教训同源）。
  -->
  <t-popup v-if="hasExtra" v-bind="extraPopupBind" :placement="placement"
    :popup-props="popupProps" @visible-change="onPopupVisibleChange">
    <template #content>
      <div class="cc-extra" data-cc-extra>
        <div class="cc-extra-body">
          <span class="cc-extra-icon" aria-hidden="true">
            <svg viewBox="0 0 16 16" width="16" height="16" fill="none">
              <circle cx="8" cy="8" r="7.2" stroke="currentColor" stroke-width="1.4" />
              <path d="M8 4.6v4.2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
              <circle cx="8" cy="11.4" r="0.9" fill="currentColor" />
            </svg>
          </span>
          <span class="cc-extra-text">
            <slot v-if="hasContentSlot" name="content" />
            <template v-else>{{ content }}</template>
          </span>
        </div>
        <div class="cc-extra-actions">
          <t-button size="small" variant="outline" data-cc-cancel @click="onCancel">{{ cancelText }}</t-button>
          <t-button size="small" variant="outline" data-cc-extra-btn @click="onExtra">{{ extraBtn!.content }}</t-button>
          <t-button size="small" theme="primary" data-cc-confirm @click="onConfirm">{{ confirmText }}</t-button>
        </div>
      </div>
    </template>
    <slot />
  </t-popup>

  <t-popconfirm v-else v-bind="controlledBind" :theme="theme" :placement="placement"
    :content="hasContentSlot ? undefined : content"
    :confirm-btn="{ content: confirmText, theme: confirmTheme }"
    :cancel-btn="{ content: cancelText }"
    :popup-props="popupProps"
    @confirm="onConfirm" @cancel="onCancel" @visible-change="onPopupVisibleChange">
    <template v-if="hasContentSlot" #content><slot name="content" /></template>
    <slot />
  </t-popconfirm>
</template>

<script setup lang="ts">
import { computed, getCurrentInstance, useSlots } from 'vue'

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
  /**
   * 受控可见。**是否传这个 prop 决定使用形态**（不是它的值）：
   * 传了 → 受控；不传 → 非受控/直接点击。受控态初始值就是 `false`，
   * 所以绝不能用 `if (props.visible)` 判断形态。
   */
  visible?: boolean
  /**
   * 受控态下禁用「点击插槽自动打开」——`⋮` 下拉菜单包裹模式必须传。
   *
   * 不传时保留 click 触发（直接点击型：点 × / 按钮先交给父级校验再弹）。
   */
  manual?: boolean
  /**
   * 第三按钮（第 106 轮）。传了它就切到三按钮形态：
   *   `取消`（描边，左） / `{extraBtn.content}`（描边，中） / `{confirmText}`（主题绿实心，右）
   *
   * 用于「重新提取」这类有三个真实意图的操作（取消 / 跳过解析只提取 / 走全流程）。
   * 不传时保持 Popconfirm 原生两按钮，既有用法零回归。
   */
  extraBtn?: { content: string }
}>(), {
  content: '',
  confirmText: '删除',
  confirmTheme: 'danger',
  cancelText: '取消',
  theme: 'warning',
  placement: 'top',
  visible: undefined,
  manual: false,
  extraBtn: undefined,
})

const emit = defineEmits<{
  (e: 'confirm'): void
  (e: 'cancel'): void
  (e: 'extra'): void
  (e: 'update:visible', v: boolean): void
}>()

const slots = useSlots()
const hasContentSlot = computed(() => !!slots.content)
/** 是否走三按钮形态（由是否传 `extraBtn` 决定）。 */
const hasExtra = computed(() => !!props.extraBtn && !!props.extraBtn.content)

/**
 * 是否受控 —— 看 `visible` 是否真的出现在 vnode.props 里。
 *
 * 不能用 `props.visible !== undefined`：Vue 3 会把声明过的 boolean prop 缺省值
 * 规范成 `false`，`props.visible` 永远不是 undefined，两种形态就分不开了。
 */
const instance = getCurrentInstance()
const controlled = computed(() => {
  const vnodeProps = (instance?.vnode.props || {}) as Record<string, unknown>
  return 'visible' in vnodeProps
})

/**
 * 受控时才把 `visible` 放进 props，且**直接用外部值**（组件不持有副本）。
 *
 * 这正是第 93 轮的回归点：旧实现维护 `inner` 副本，点击 `⋮` 时 Popconfirm 自己
 * emit `visible-change(true)` 把副本置 true，副本又作为 `:visible` 回灌 ——
 * 菜单与确认气泡同时出现。受控语义本就该父级说了算。
 */
const controlledBind = computed<Record<string, unknown>>(
  () => (controlled.value ? { visible: !!props.visible } : {}),
)

/**
 * 受控 + manual：把内部 Popup 的触发方式改成 `context-menu`。
 *
 * Popconfirm 把 `trigger: 'click'` 写死在自己的 popupProps 默认值里，并绑在
 * **插槽元素**上，所以左键点 `⋮` 会连带打开气泡。TDesign Popup 的 trigger 只认
 * hover/click/focus/mousedown/context-menu，没有 "manual"；`context-menu` 是唯一
 * 不响应左键的值，右键在业务里从不用于打开确认气泡，等价于完全手动。
 */
const popupProps = computed<Record<string, unknown>>(
  () => (controlled.value && props.manual ? { trigger: 'context-menu' } : {}),
)

/**
 * 显隐变化回传。
 *
 * 受控态只向上通知，不本地改状态（父级改 `visible` 才会真的关）；
 * 非受控态 Popconfirm 自己管，这里不转发，否则会凭空多出 update:visible 事件。
 */
function onPopupVisibleChange(v: boolean) {
  if (!controlled.value) return
  emit('update:visible', v)
}

function onConfirm() {
  emit('confirm')
}

function onCancel() {
  emit('cancel')
}

function onExtra() {
  emit('extra')
}

/**
 * 三按钮形态（`t-popup`）的绑定。
 *
 * 与 `controlledBind` 的差别：t-popup 的受控 prop 也叫 `visible`，语义一致，
 * 但**没有** `theme` / `confirm-btn` / `cancel-btn` 这些 Popconfirm 专属 prop，
 * 因此只透传 `visible`。
 */
const extraPopupBind = computed<Record<string, unknown>>(
  () => (controlled.value ? { visible: !!props.visible } : {}),
)
</script>

<style>
/* 三按钮确认气泡（第 106 轮）。
   视觉基准 = TDesign Popconfirm 原生气泡（白底 / 8px 圆角 / hairline 描边 /
   橙色警示图标 + 右对齐操作区），只是把底部操作区从两个按钮扩到三个。
   所有尺寸走 4px 栅格，颜色取设计令牌，不引入新色值。 */
.cc-extra {
  max-width: 340px;
  padding: 12px;
}
.cc-extra-body {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.cc-extra-icon {
  flex: 0 0 auto;
  display: inline-flex;
  /* 与首行文字视觉居中对齐：正文行高 20、图标 16，差 4 的一半 */
  margin-top: 2px;
  color: var(--td-warning-color);
}
.cc-extra-text {
  flex: 1;
  min-width: 0;
  font-size: var(--td-font-size-body-medium);
  line-height: 20px;
  color: var(--td-text-color-primary);
}
.cc-extra-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 12px;
}
</style>
