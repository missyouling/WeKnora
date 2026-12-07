<template>
  <!--
    第 69 轮：拖拽热区改为**抽屉面板内部**的绝对定位锚点。

    旧实现 teleport 到 body + `position: fixed; right: <推算宽度>`：
      · `right` 用的是 JS 侧的 drawerWidthPx，而面板实际宽度可能被 CSS
        （min-width:680px）或 TDesign 的 max-width 改写 —— 两者一旦不等，
        灰色竖线就漂到表单中间（真机图 2/3）；
      · 窗口缩放、右侧 assistant 停靠、页面滚动都会让 fixed 坐标失配。
    挂到 `.t-drawer__content-wrapper`（absolute 面板本身）内部后，
    `left: 0` 永远等于抽屉左边框，与宽度/滚动/缩放全部无关。
  -->
  <!--
    [upstream-touch] 第 96 轮：手柄按使用者分流，WeKnora 原生页面 100% 用上游
    `PanelResizeHandle`（hover 才出现的浮动抓手），二开日常事务经
    `handle-variant="da"` 使用 `DaDrawerResizeHandle`（遮罩区贴边细线）。
    两个组件物理隔离，禁止再把二开几何改回上游组件。
  -->
  <teleport v-if="handleHost && drawerVisible && resizable && !maximized" :to="handleHost">
    <DaDrawerResizeHandle v-if="handleVariant === 'da'" class="setting-drawer-panel-handle" edge="left"
      :label="'拖动调整宽度'" :value="drawerWidthPx" :min="minWidth" :max="maxWidth"
      @start="onResizeStart" @resize="onResizeDelta" @end="onResizeEnd" />
    <PanelResizeHandle v-else class="setting-drawer-panel-handle" edge="left" :label="'拖动调整宽度'"
      :value="drawerWidthPx" :min="minWidth" :max="maxWidth"
      @start="onResizeStart" @resize="onResizeDelta" @end="onResizeEnd" />
  </teleport>
  <t-drawer v-model:visible="drawerVisible" v-bind="drawerPassthroughAttrs" :size="effectiveWidth" :z-index="zIndex" placement="right"
    attach="body" destroy-on-close :footer="!hideFooter" :data-setting-drawer-id="drawerDomId"
    :class="drawerClass" @before-close="blurActiveElementBeforeClose">
    <!--
      Custom header. We replace TDesign's default header so we can put a leading
      icon badge and an optional subtitle (description) right next to the title,
      keeping the body uncluttered. The close affordance is the slide-out drawer
      itself + the underlying overlay click — TDesign already wires those up,
      so we don't need a redundant X button.
    -->
    <template #header>
      <div class="setting-drawer__header-block">
        <div class="setting-drawer__header">
          <div v-if="$slots.headerIcon || icon" class="setting-drawer__header-icon">
            <slot name="headerIcon">
              <t-icon v-if="icon" :name="icon" />
            </slot>
          </div>
          <div class="setting-drawer__header-text">
            <div class="setting-drawer__title"><slot name="title">{{ title }}</slot></div>
            <div v-if="description || $slots.subtitle" class="setting-drawer__subtitle">
              <slot name="subtitle">{{ description }}</slot>
            </div>
          </div>
          <div class="setting-drawer__header-tools">
            <div :id="headerActionsId" class="setting-drawer__header-actions"><slot name="header-actions" /></div>
            <t-tooltip v-if="maximizable" :content="maximized ? t('common.exitFullscreen') : t('common.fullscreen')" placement="bottom">
              <button
                type="button"
                class="setting-drawer__maximize"
                :aria-label="maximized ? t('common.exitFullscreen') : t('common.fullscreen')"
                :aria-pressed="maximized"
                @click="maximized = !maximized"
              >
                <t-icon :name="maximized ? 'fullscreen-exit' : 'fullscreen'" />
              </button>
            </t-tooltip>
          </div>
        </div>
        <div v-if="$slots['header-extra']" class="setting-drawer__header-extra">
          <slot name="header-extra" />
        </div>
      </div>
    </template>

    <div class="setting-drawer__body">
      <slot />
    </div>
    <template v-if="!hideFooter" #footer>
      <div v-if="$slots['footer-extra']" class="setting-drawer__footer-extra">
        <slot name="footer-extra" />
      </div>
      <div class="setting-drawer__footer">
        <div class="setting-drawer__footer-left">
          <slot name="footer-left" />
        </div>
        <div class="setting-drawer__footer-right">
          <slot name="footer-right">
            <t-button theme="default" variant="outline" :disabled="cancelDisabled" @click="handleCancel">
              {{ cancelText || t('common.cancel') }}
            </t-button>
            <t-button theme="primary" :loading="confirmLoading" :disabled="confirmDisabled" @click="handleConfirm">
              {{ confirmText || t('common.save') }}
            </t-button>
          </slot>
        </div>
      </div>
    </template>
  </t-drawer>
</template>

<script lang="ts">
import type { InjectionKey } from 'vue'

// Skill manage (and similar) panels teleport compact header actions here so
// they sit on the title row without each drawer re-declaring the chrome.
export const SETTING_DRAWER_HEADER_ACTIONS_ID: InjectionKey<string> = Symbol('settingDrawerHeaderActionsId')
</script>

<script setup lang="ts">
import { ref, computed, nextTick, provide, useAttrs, useId, onMounted, onUnmounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import PanelResizeHandle from '@/components/PanelResizeHandle.vue'
import DaDrawerResizeHandle from '@/components/business/DaDrawerResizeHandle.vue'
import { getCurrentUser, updateMyPreferences } from '@/api/auth'

interface Props {
  visible: boolean
  title: string
  description?: string
  /** Optional TDesign icon name shown as a leading badge in the header. */
  icon?: string
  /**
   * Initial width when the user has no persisted preference. Accepts any
   * CSS length string (e.g. "560px", "40%").
   */
  width?: string
  /**
   * Whether the drawer can be horizontally resized by dragging the visible
   * handle on its left edge (same affordance as doc-content drawer).
   */
  resizable?: boolean
  /** Min/max bounds for the drag-resize, in px. */
  minWidth?: number
  maxWidth?: number
  /**
   * Show a maximize toggle in the header. Content-heavy drawers (the Markdown
   * editor) need more room than `maxWidth` allows; while maximized the drawer
   * spans the viewport and the drag handle steps aside.
   */
  maximizable?: boolean
  /**
   * localStorage key used to remember the user's chosen width. Set to '' to
   * disable persistence. Default key is namespaced per-consumer using the
   * drawer title.
   */
  storageKey?: string
  /**
   * 第 100 轮：把宽度同步到后端用户偏好（`ui_prefs`）的键名。
   *
   * 为什么需要：localStorage 换浏览器 / 清缓存 / 换设备就全丢，而用户口径是
   * 「配置改了就得一直在」。这里 localStorage 保留为**首屏即时值**（避免抽屉
   * 打开时闪一下宽度），后端是**权威值**：抽屉首次打开时异步拉一次，
   * 有值即覆盖本地并回写 localStorage。
   *
   * 传空串 = 不启用后端同步（上游页面保持原行为，零改动）。
   */
  prefKey?: string
  confirmLoading?: boolean
  cancelDisabled?: boolean
  confirmDisabled?: boolean
  confirmText?: string
  cancelText?: string
  hideFooter?: boolean
  zIndex?: number
  /**
   * 拖拽手柄形态：`upstream`（默认，WeKnora 原生页面）用上游 PanelResizeHandle；
   * `da`（日常事务二开）用 DaDrawerResizeHandle。两者物理隔离。
   */
  handleVariant?: 'upstream' | 'da'
}

defineOptions({ inheritAttrs: false })

const props = withDefaults(defineProps<Props>(), {
  description: '',
  icon: '',
  width: '560px',
  resizable: true,
  minWidth: 480,
  maxWidth: 1200,
  maximizable: false,
  storageKey: '',
  prefKey: '',
  confirmLoading: false,
  cancelDisabled: false,
  confirmDisabled: false,
  confirmText: '',
  cancelText: '',
  hideFooter: false,
  handleVariant: 'upstream',
  zIndex: 2500,
})

const emit = defineEmits<{
  (e: 'update:visible', value: boolean): void
  (e: 'confirm'): void
  (e: 'cancel'): void
}>()

const { t } = useI18n()
const attrs = useAttrs()
const headerActionsId = `sdha${useId().replace(/\W/g, '')}`
provide(SETTING_DRAWER_HEADER_ACTIONS_ID, `#${headerActionsId}`)

const drawerPassthroughAttrs = computed(() => {
  const { class: _class, ...rest } = attrs
  return rest
})

// ---------- visibility ----------
const drawerVisible = computed({
  get: () => props.visible,
  set: (val) => emit('update:visible', val)
})

// ---------- width state ----------
// Storage key derives from the drawer title so different drawers (model
// editor vs MCP service vs web search provider) get independent widths.
// Callers can override via the `storageKey` prop when titles collide.
const resolvedStorageKey = computed(
  () => props.storageKey || `setting-drawer:width:${props.title || 'default'}`
)

const viewportWidth = ref(
  typeof window === 'undefined' ? props.maxWidth : window.innerWidth,
)

const clampWidth = (n: number) => {
  const cap = Math.min(props.maxWidth, viewportWidth.value)
  const floor = Math.min(props.minWidth, cap)
  return Math.max(floor, Math.min(cap, Math.round(n)))
}

const parseWidthToPx = (width: string) => {
  const n = parseInt(width, 10)
  return Number.isFinite(n) ? n : 560
}

const loadStoredWidth = (): number | null => {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(resolvedStorageKey.value)
    if (!raw) return null
    const n = Number(raw)
    if (!Number.isFinite(n)) return null
    return clampWidth(n)
  } catch {
    return null
  }
}

// User's persisted width (px) wins over the prop default.
const userWidthPx = ref<number | null>(loadStoredWidth())

const drawerWidthPx = computed(() =>
  clampWidth(userWidthPx.value ?? parseWidthToPx(props.width)),
)

// ---------- maximize ----------
const maximized = ref(false)

// Leaving the drawer maximized would surprise the next caller of the same
// storage key, so the toggle lives for one open.
watch(drawerVisible, (val) => {
  if (!val) maximized.value = false
})

const effectiveWidth = computed(() =>
  maximized.value ? `${viewportWidth.value}px` : `${drawerWidthPx.value}px`,
)

/**
 * 第 100 轮：把宽度同步到后端用户偏好。
 *
 * fire-and-forget：拖拽结束会连续触发多次，串行 await 会拖慢手柄响应；
 * 失败静默（网络抖动不该打断用户的拖拽体验，localStorage 已兜住本次会话）。
 * 只在有 prefKey 时启用 —— 上游页面不传该 prop，行为零变化。
 */
function syncWidthToBackend(width: number) {
  const key = String(props.prefKey || '').trim()
  if (!key) return
  void updateMyPreferences({ ui_prefs: { [key]: String(width) } }).catch(() => { /* 静默 */ })
}

/** 从后端偏好恢复宽度：有值即覆盖本地（后端是权威值）。 */
async function hydrateWidthFromBackend() {
  const key = String(props.prefKey || '').trim()
  if (!key) return
  try {
    const res: any = await getCurrentUser()
    const prefs = res?.data?.user?.preferences
    const raw = prefs?.ui_prefs?.[key]
    const n = Number(raw)
    if (!Number.isFinite(n) || n <= 0) return
    const next = clampWidth(n)
    userWidthPx.value = next
    try {
      window.localStorage.setItem(resolvedStorageKey.value, String(next))
    } catch { /* 隐私模式忽略 */ }
  } catch { /* 未登录 / 网络异常：保留 localStorage 值 */ }
}

const persistWidth = (width: number) => {
  const next = clampWidth(width)
  userWidthPx.value = next
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(resolvedStorageKey.value, String(next))
    } catch {
      // localStorage can throw in private mode / quota errors.
    }
  }
  syncWidthToBackend(next)
}

// ---------- Custom drag-resize (anchor inside the panel itself) ----------
const drawerResizing = ref(false)
/**
 * 第 69 轮：拖拽热区的挂载点 = 当前抽屉的 `.t-drawer__content-wrapper`。
 *
 * 同一页面可能同时存在多个 drawer 实例（详情/设置/预览都关着但 DOM 还在），
 * 所以按每个 SettingDrawer 实例自己的 id 查找，绝不能取第一个。
 */
const drawerDomId = `sd-${Math.random().toString(36).slice(2, 9)}`
const handleHost = ref<HTMLElement | null>(null)
let hostTimer: ReturnType<typeof setTimeout> | null = null

const resolveHandleHost = (): HTMLElement | null => {
  if (typeof document === 'undefined') return null
  const root = document.querySelector(`[data-setting-drawer-id="${drawerDomId}"]`)
  if (!root) return null
  return (root.querySelector('.t-drawer__content-wrapper') as HTMLElement | null) || null
}

// 打开后再挂：t-drawer 有 v-if 与入场动画，靠 watch + 轮询拿首次可用的面板节点。
watch(drawerVisible, (open) => {
  if (hostTimer) { clearTimeout(hostTimer); hostTimer = null }
  if (!open) { handleHost.value = null; return }
  let tries = 0
  const tick = () => {
    const host = resolveHandleHost()
    if (host) { handleHost.value = host; return }
    if (tries++ < 40) hostTimer = setTimeout(tick, 80)
  }
  nextTick(tick)
})

const drawerClass = computed(() => [
  'setting-drawer',
  attrs.class,
  { 'setting-drawer--resizing': drawerResizing.value },
])

let resizeStartWidth = 0

/** PanelResizeHandle 的 start：记录面板**实测宽度**（CSS 可能改写 props 宽度）。 */
function onResizeStart() {
  drawerResizing.value = true
  const panel = handleHost.value || document.querySelector(`[data-setting-drawer-id="${drawerDomId}"] .t-drawer__content-wrapper`)
  const measured = panel ? Math.round(panel.getBoundingClientRect().width) : 0
  resizeStartWidth = measured > 0 ? clampWidth(measured) : drawerWidthPx.value
  if (measured > 0) userWidthPx.value = resizeStartWidth
}

/** delta = 指针相对起点的水平位移（向右为正）；手柄在左缘，向左拖变宽。 */
function onResizeDelta(delta: number) {
  userWidthPx.value = clampWidth(resizeStartWidth - delta)
}

function onResizeEnd() {
  drawerResizing.value = false
  persistWidth(drawerWidthPx.value)
}

function cleanupResize() {
  if (hostTimer) { clearTimeout(hostTimer); hostTimer = null }
  drawerResizing.value = false
}

function onWindowResize() {
  viewportWidth.value = window.innerWidth
}

onMounted(() => {
  window.addEventListener('resize', onWindowResize, { passive: true })
  // 第 100 轮：首屏先按 localStorage 渲染（不闪），随后拉后端权威值覆盖。
  void hydrateWidthFromBackend()
})

onUnmounted(() => {
  window.removeEventListener('resize', onWindowResize)
  cleanupResize()
})

function blurActiveElementBeforeClose() {
  // TDesign textarea autosize calls getComputedStyle on blur/resize; if the
  // drawer is already tearing down (destroy-on-close), that node may no longer
  // be an Element and the promise rejects uncaught.
  if (document.activeElement instanceof HTMLElement) {
    document.activeElement.blur()
  }
}

const handleConfirm = () => emit('confirm')
const handleCancel = () => {
  blurActiveElementBeforeClose()
  emit('cancel')
  emit('update:visible', false)
}
</script>

<style lang="less" scoped>
/* ---------- Header ---------- */
.setting-drawer__header-block {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  width: 100%;
  gap: 8px;
}

.setting-drawer__header {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 1;
  min-width: 0;
}

.setting-drawer__header-icon {
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--td-brand-color) 10%, transparent);
  color: var(--td-brand-color);
  font-size: var(--app-text-lg);
  transition: background var(--app-motion-base) ease;
}

.setting-drawer__header-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  flex: 1;
  min-width: 0;
}

.setting-drawer__header-tools {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.setting-drawer__maximize {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: var(--app-radius-sm);
  background: transparent;
  color: var(--td-text-color-secondary);
  font-size: var(--app-text-lg);
  cursor: pointer;
  transition: background var(--app-motion-fast) ease, color var(--app-motion-fast) ease;

  &:hover {
    background: var(--td-bg-color-container-hover);
    color: var(--td-text-color-primary);
  }

  &:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--td-brand-color) 25%, transparent);
  }
}

.setting-drawer__header-actions {
  flex-shrink: 0;
  display: flex;
  align-items: center;

  &:empty {
    display: none;
  }

  :deep(.t-button) {
    white-space: nowrap;
  }
}

.setting-drawer__header-extra {
  width: 100%;
  min-width: 0;
}

.setting-drawer__title {
  font-size: var(--app-text-lg);
  font-weight: 600;
  line-height: 1.4;
  color: var(--td-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.setting-drawer__subtitle {
  font-size: var(--app-text-sm);
  line-height: 1.45;
  color: var(--td-text-color-secondary);
}

/* ---------- Body ---------- */
.setting-drawer__body {
  display: flex;
  flex-direction: column;
  gap: 4px;
  /* The Body is the entry-animation host. Children (.form-item) get
     a subtle staggered slide-in to echo the model-card hover transform. */
  animation: setting-drawer-body-in 0.28s ease both;
}

@keyframes setting-drawer-body-in {
  from {
    opacity: 0;
    transform: translateY(4px);
  }

  to {
    opacity: 1;
    transform: translateY(0);
  }
}

/* ---------- Sections (consumed by ModelEditorDialog & friends) ---------- */
.setting-drawer__body :deep(.setting-drawer__section) {
  padding: 12px 0 16px;
  border-bottom: 1px solid var(--td-component-stroke);
  display: flex;
  flex-direction: column;
  gap: 14px;
  animation: setting-drawer-section-in 0.32s ease both;

  &:first-child {
    padding-top: 0;
    animation-delay: 0.04s;
  }

  &:nth-child(2) {
    animation-delay: 0.08s;
  }

  &:nth-child(3) {
    animation-delay: 0.12s;
  }

  &:last-child {
    border-bottom: none;
    padding-bottom: 0;
  }
}

@keyframes setting-drawer-section-in {
  from {
    opacity: 0;
    transform: translateY(6px);
  }

  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.setting-drawer__body :deep(.setting-drawer__section-title) {
  font-size: var(--app-text-md);
  font-weight: 600;
  color: var(--td-text-color-primary);
  margin: 0 0 4px;
  user-select: none;
  display: flex;
  align-items: center;
  gap: 8px;

  /* A subtle leading bar — replaces the previous all-caps + letter-spacing
     trick (which mangles Chinese). Gives the section title a consistent
     visual anchor without yelling at the user. */
  &::before {
    content: '';
    width: 3px;
    height: 14px;
    background: var(--td-brand-color);
    border-radius: 2px;
  }
}

/* ---------- Footer ---------- */
.setting-drawer__footer-extra {
  margin-bottom: 12px;
  min-width: 0;
  text-align: left;
}

.setting-drawer__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
}

.setting-drawer__footer-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
}

.setting-drawer__footer-right {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}
</style>

<!--
  Non-scoped block: t-drawer renders header/footer wrappers outside the
  scoped style boundary in some TDesign builds, so we tweak chrome (border,
  padding) at the global level — namespaced under `.setting-drawer` to avoid
  bleeding into other drawers in the app.
-->
<style lang="less">
.setting-drawer {
  max-width: 100vw;

  /* 第 74 轮：拖拽热区有 12px 落在面板左缘之外（与知识库文档详情抽屉同几何），
     面板本身绝不能裁掉它 —— 滚动仍由 .t-drawer__content 承担。 */
  .t-drawer__content-wrapper {
    overflow: visible;
  }

  .t-drawer__content {
    min-width: 0;
    max-width: 100vw;
    overflow-x: hidden;
    // 纵向三段布局（header / body / footer）：body 用 flex:1 + overflow-y 自己滚，
    // 这样底部按钮栏永远贴住抽屉下沿，滚到底不会压住最后一行的边框。
    display: flex;
    flex-direction: column;
    height: 100%;
  }

  .t-drawer__header {
    // 72px 的抽屉头在一屏设置里太重：图标 32px、上下各 14px，再加标题与副标题
    // 两行。收到 60px（图标 28px、内边距 10px）够了，标题字号刻意不动——再小
    // 就和正文里的字段标签一样大，层级会塌。
    padding: 10px 18px;
    border-bottom: 1px solid var(--td-component-stroke);
    flex: 0 0 auto;
  }

  .t-drawer__body {
    padding: 16px 18px;
    // 滚动条必须落在抽屉内容区内部：
    //   · 头部（标题栏）与底部（取消/保存）常驻不动；
    //   · 只有 body 滚动，滚到底时内容不会被 footer 遮住、也不会把 footer 顶走。
    // 旧版没有约束高度，长表单会把整页撑高，滚动条跑到抽屉外层（真机问题 1）。
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  .t-drawer__footer {
    padding: 10px 18px;
    border-top: 1px solid var(--td-component-stroke);
    box-shadow: 0 -2px 8px rgba(15, 23, 42, 0.04);
    // 与 body 的 flex:1 配套：footer 不参与压缩，底部边线与抽屉下沿严丝合缝
    flex: 0 0 auto;
  }
}

/* 拖拽手柄由 PanelResizeHandle 自带（热区 / 抓手 / 悬停态），这里只钉宿主位置：
   挂在 `.t-drawer__content-wrapper`（absolute）内部，热区贴抽屉左缘。 */
.setting-drawer-panel-handle {
  z-index: 20;
}

.t-drawer.setting-drawer--resizing .t-drawer__content {
  transition: none !important;
}
</style>
