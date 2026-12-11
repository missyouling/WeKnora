<template>
  <!--
    跨分类字段选择器（仅「费用清单」用）。

    费用清单是综合汇总列表，自身没有独立存储：每个字段都来自市电账单 / 光伏账单 /
    电费核算 / 水费核算 / 气费核算。所以这里**不提供自由输入**，只允许检索并引用
    其它分类已存在的字段。

    候选项必须带**多级路径**：`[分类 · 分组] 字段名`。
    市电账单有 8 个分组共用同一批列名（「计费电量」在 7 个分组里各有一条），
    只写 `[市电账单] 计费电量` 会出现 8 条完全一样的选项，用户根本不知道
    自己引用的是「市场化购电费」还是「输配电量电费」——取值结果天差地别。

    为什么不用 t-select：它需要「有值」的受控 model 才能稳定触发 change，而本组件是
    「选完即加入、自身不留值」的一次性选择器 —— 受控空值时 change 在某些交互路径下
    不触发（真机复现：选中候选后毫无反应）。改成输入框 + 自绘候选面板，行为确定。
  -->
  <div ref="rootRef" class="source-field-picker">
    <!-- 不能写 @keydown.enter：TDesign 的 t-input 把 keydown 的第一个参数当「输入值字符串」传，
         Vue 的 .enter 修饰符会执行 `'key' in "总电量"` 直接抛 TypeError。用原生 @enter。 -->
    <t-input :model-value="keyword" :placeholder="placeholder" clearable
      @update:model-value="onInput" @focus="open = true" @enter="pickFirst">
      <template #prefixIcon><t-icon name="search" size="16px" /></template>
    </t-input>
    <!-- 第 90 轮：候选面板 teleport 到 body 并按输入框实测矩形定位。
         旧实现是抽屉滚动容器内的 absolute 元素，被 overflow 裁剪成 1 行；
         脱离文档流后不受任意祖先裁剪，并可在底部自动向上避让。 -->
    <teleport to="body">
      <div v-if="open" ref="panelRef" class="sfp-panel sfp-panel--floating"
        :style="panelStyle" data-sfp-panel @mousedown.stop>
        <div v-if="loading" class="sfp-empty">正在加载字段…</div>
        <div v-else-if="!filtered.length" class="sfp-empty">没有匹配的字段</div>
        <button v-for="(o, i) in filtered" :key="o.value" type="button" class="sfp-option"
          :class="{ 'is-active': i === activeIndex }" :title="o.label" @click="pick(o)">
          <!-- 一级：分类 -->
          <span class="sfp-cat">{{ o.category }}</span>
          <!-- 二级：分组（同名候选的唯一区分点） -->
          <span v-if="o.groupLabel" class="sfp-group">· {{ o.groupLabel }}</span>
          <span v-else-if="o.scope === 'invoice-history'" class="sfp-group">· 文件台账</span>
          <span class="sfp-name">{{ o.name }}</span>
        </button>
      </div>
    </teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  loadCategorySubsInScope, listCategoryNamesInScope, type EnergySub,
} from './energyViewColumns'
import { SOURCE_CATEGORIES, type FieldSource } from './tenantBillingSources'

/** 一个候选来源：分类名 + 它所属的 scope（HR 的 5 个分类分属 5 个 scope）。 */
export interface RefSource {
  scope: string
  category: string
}

const props = withDefaults(defineProps<{
  /** 已添加的字段 key（`分类__分组__字段`），用于过滤候选项 */
  exclude?: string[]
  /** 只在这些分类里检索（不传 = 全部来源分类） */
  onlyCategories?: string[]
  /**
   * 第 52 轮：候选字段所在 scope。不传 = 沿用能耗的 energy。
   * 第 53 轮起人事模块改用 `sources`（多 scope），本字段仅保留兼容。
   */
  sourceScope?: string
  /** 候选分类名（配合 sourceScope）；不传时取该 scope 下全部分类。 */
  categories?: string[]
  /**
   * 第 53 轮：多 scope 候选源。HR 5 个列表分布在 5 个 scope
   * （hr-roster / hr-resign / hr-contract / hr-social / hr-fund），
   * 必须逐 scope 取 subs，不能共用一个 scope。
   */
  sources?: RefSource[]
  /** 输入框占位文案。 */
  placeholder?: string
}>(), {
  exclude: () => [],
  onlyCategories: () => [],
  sourceScope: '',
  categories: () => [],
  sources: () => [],
  placeholder: '搜索并添加其它分类的字段（支持「分组 字段」组合，如「市场化 计费电量」）',
})
const emit = defineEmits<{
  (e: 'select', payload: { key: string; label: string; dataType: string; source: FieldSource }): void
}>()

interface Option {
  /** 全局唯一键：分类__分组__字段（不含分组会撞名，见文件头注释） */
  value: string
  /** 展示文本（也用于搜索）：`[分类 · 分组] 字段名` */
  label: string
  /** 搜索用小写串：分类+分组+分组键+字段名+原始键，多关键词按空格分片全命中 */
  haystack: string
  category: string
  group?: string
  groupLabel?: string
  name: string
  dataType: string
  field: string
  /** 来源分类所属 scope（第 114 轮：发票模块含 invoice / invoice-history 两个） */
  scope: string
}

const loading = ref(false)
const keyword = ref('')
const open = ref(false)
const activeIndex = ref(0)
const rootRef = ref<HTMLElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)
/** 输入框实测矩形（视口坐标），用于给 teleport 面板定位。 */
const anchorRect = ref<{ left: number; top: number; bottom: number; width: number }>({ left: 0, top: 0, bottom: 0, width: 260 })
/** 面板最大高度：至少 7 条（7×32+8），最多 280px。 */
const PANEL_MAX_H = 280

const panelStyle = computed(() => {
  const r = anchorRect.value
  const gap = 4
  const spaceBelow = window.innerHeight - r.bottom - gap - 8
  const spaceAbove = r.top - gap - 8
  // 优先向下；下方放不下 200px 且上方更宽裕时向上弹（抽屉底部场景）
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

function measureAnchor() {
  const el = rootRef.value?.getBoundingClientRect()
  if (!el) return
  anchorRect.value = { left: el.left, top: el.top, bottom: el.bottom, width: el.width }
}
/** 复合键 `scope\u0000分类名` → subs（HR 多 scope 下分类名可能重复）。 */
const bySource = ref<Record<string, EnergySub[]>>({})
/** 当前实际参与检索的候选源（scope + 分类名）。 */
const sourceList = ref<RefSource[]>([])

function sourceKey(scope: string, category: string): string {
  return `${scope}\u0000${category}`
}

/** 分组键 → 中文名（同一分组在不同 subs 条目上可能只有一处带 group_label）。 */
function labelOfGroup(subs: EnergySub[]): Map<string, string> {
  const m = new Map<string, string>()
  for (const s of subs) {
    const k = String(s?.group || '').trim()
    if (!k) continue
    const gl = String(s?.group_label || '').trim()
    if (gl && !m.has(k)) m.set(k, gl)
  }
  return m
}

const allOptions = computed<Option[]>(() => {
  const out: Option[] = []
  const excluded = new Set((props.exclude || []).map(String))
  const allow = props.onlyCategories && props.onlyCategories.length ? new Set(props.onlyCategories) : null
  for (const src of sourceList.value) {
    const cat = src.category
    if (allow && !allow.has(cat)) continue
    const subs = bySource.value[sourceKey(src.scope, cat)] || []
    const groupLabels = labelOfGroup(subs)
    for (const sub of subs) {
      if (sub.enabled === false) continue
      const group = String(sub.group || '').trim()
      const groupLabel = String(sub.group_label || groupLabels.get(group) || '').trim()
      const field = String(sub.name)
      // key 必须含分组：市电账单 8 个分组都有 qty/rate/fee，
      // 只用 分类__字段 会让 7 条「计费电量」算出同一个 key，
      // 既被 exclude 一并过滤掉（加一条其余全消失），也无法区分。
      const value = group ? `${cat}__${group}__${field}` : `${cat}__${field}`
      if (excluded.has(value)) continue
      const name = String(sub.label || sub.name)
      const path = groupLabel ? `${cat} · ${groupLabel}` : cat
      out.push({
        value,
        label: `[${path}] ${name}`,
        // 搜索覆盖四层：分类 / 分组中文名 / 分组键 / 字段中文名 / 字段键
        haystack: [cat, groupLabel, group, name, field].filter(Boolean).join(' ').toLowerCase(),
        category: cat,
        group: group || undefined,
        groupLabel: groupLabel || undefined,
        name,
        dataType: String(sub.data_type || 'text'),
        field,
        scope: src.scope,
      })
    }
  }
  return out
})

const filtered = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  if (!kw) return allOptions.value
  // 空格分词 = AND：输入「市场化 计费电量」时分组名与字段名都要命中
  const tokens = kw.split(/\s+/).filter(Boolean)
  return allOptions.value.filter((o) => tokens.every((t) => o.haystack.includes(t)))
})

watch(filtered, () => { activeIndex.value = 0 })

// 打开瞬间测量输入框矩形；nextTick 再测一次，避免刚插入 DOM 时拿不到宽度
watch(open, (v) => {
  if (!v) return
  measureAnchor()
  void nextTick(measureAnchor)
})

function onInput(v: string) {
  keyword.value = String(v ?? '')
  open.value = true
  measureAnchor()
}

function pick(o: Option) {
  const source: FieldSource = { category: o.category, field: o.field, mode: 'field' }
  // 第 114 轮：记录来源 scope。发票模块内「历史记录」是 invoice-history 下的分类，
  // 不记 scope 时取值会去 invoice 里找同名桶，引用列整列为空。
  if (o.scope) source.scope = o.scope
  if (o.group) {
    source.group = o.group
    if (o.groupLabel) source.groupLabel = o.groupLabel
  }
  // 原始字段名：费用清单里可能被用户改名，保留它才能回溯「数据取自哪个字段」
  source.label = o.name
  emit('select', { key: o.value, label: o.name, dataType: o.dataType, source })
  // 一次性选择：选完清空，不保留选中态（避免「以为已选、其实没加」）
  keyword.value = ''
  open.value = false
}

function pickFirst() {
  const o = filtered.value[activeIndex.value] || filtered.value[0]
  if (o) pick(o)
}

/** 点击外部收起面板（输入框自身与其面板除外）。 */
function onDocClick(e: MouseEvent) {
  if (!open.value) return
  const target = e.target as Node
  // 输入框仍在 rootRef 内；候选面板已 teleport 出 rootRef，必须单独判断，
  // 否则点击候选会先被当成「点外部」而收起，pick 永远不触发。
  if (rootRef.value?.contains(target)) return
  if (panelRef.value?.contains(target)) return
  open.value = false
}

/** 视口尺寸或滚动容器位置变化时重算面板位置（面板 fixed 定位，不同步会飘走）。 */
function onViewportChange() {
  if (open.value) measureAnchor()
}

/**
 * 加载候选字段。
 *
 * 单独抽成函数是为了支持**二次加载**（第 114 轮踩坑）：候选分类是父组件异步拉来的
 * （发票的引用池要先查两个 scope），组件挂载那一刻 `sources` 还是空数组，旧实现只在
 * onMounted 里算一次 —— 等到分类到达时已经没有任何人再触发加载，面板永远 0 条。
 * 旧代码靠 `sourceScope` 分支「自己列全部分类」侥幸兜住，改成多 scope 后兜不住。
 */
let loadSeq = 0

async function loadOptions() {
  // 序号守卫：候选源变化会触发多次加载（先是 8 个业务分类、随后补上历史记录）。
  // 没有它时**先发起的那次可能后返回**，把后来含历史记录的完整结果覆盖掉 ——
  // 面板里永远搜不到「历史记录」字段（第 114 轮真机复现）。
  const mySeq = ++loadSeq
  loading.value = true
  try {
    const scope = String(props.sourceScope || 'energy')
    let sources: RefSource[] = []
    if (props.sources.length) {
      // 第 53 轮：多 scope 候选（人事 5 个列表互引）
      sources = props.sources
        .map((s) => ({ scope: String(s.scope || ''), category: String(s.category || '') }))
        .filter((s) => s.scope && s.category)
    } else if (props.onlyCategories.length) {
      sources = props.onlyCategories.map((c) => ({ scope, category: String(c) }))
    } else if (props.categories.length) {
      sources = props.categories.map((c) => ({ scope, category: String(c) }))
    } else if (props.sourceScope) {
      let cats: string[] = []
      try { cats = await listCategoryNamesInScope(scope) } catch { cats = [] }
      sources = cats.map((c) => ({ scope, category: c }))
    } else {
      sources = SOURCE_CATEGORIES.map((c) => ({ scope: 'energy', category: c }))
    }
    sourceList.value = sources
    const entries = await Promise.all(
      sources.map(async (s) => {
        const key = sourceKey(s.scope, s.category)
        try {
          return [key, await loadCategorySubsInScope(s.scope, s.category)] as const
        } catch {
          return [key, [] as EnergySub[]] as const
        }
      }),
    )
    const map: Record<string, EnergySub[]> = {}
    for (const [key, subs] of entries) map[key] = subs || []
    if (mySeq !== loadSeq) return // 已有更新的一次加载在跑，丢弃本次结果
    bySource.value = map
  } finally {
    if (mySeq === loadSeq) loading.value = false
  }
}

/** 候选来源的稳定指纹：父组件数据到达后据此重新拉 subs。 */
const sourcesKey = computed(() => [
  props.sourceScope,
  props.onlyCategories.join('|'),
  props.categories.join('|'),
  (props.sources || []).map((s) => `${s.scope}/${s.category}`).join('|'),
].join('::'))

onMounted(async () => {
  document.addEventListener('mousedown', onDocClick)
  await loadOptions()
})

watch(sourcesKey, (v, prev) => {
  if (v === prev) return
  // 候选源变了（异步到达 / 切换分组）：重新加载，否则面板一直是空的
  void loadOptions()
})

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocClick)
  window.removeEventListener('resize', onViewportChange)
  window.removeEventListener('scroll', onViewportChange, true)
})
</script>

<style lang="less" scoped>
.source-field-picker {
  position: relative;
  width: 100%;
}
.sfp-panel {
  position: absolute;
  z-index: 3000;
  left: 0;
  right: 0;
  top: calc(100% + 4px);
  max-height: 280px;
  overflow-y: auto;
  padding: 4px;
  border: 1px solid var(--td-component-stroke);
  border-radius: 6px;
  background: var(--td-bg-color-container);
  box-shadow: var(--td-shadow-2);
}

/* 第 90 轮：teleport 到 body 的浮层版本 —— 位置/宽度/最大高度全部由 panelStyle 内联给出，
   这里只兜底滚动与滚动条观感，确保 5~7 条候选可完整看到。 */
.sfp-panel--floating {
  position: fixed;
  left: auto;
  right: auto;
  top: auto;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.sfp-option {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 6px 8px;
  border: none;
  border-radius: 4px;
  background: transparent;
  cursor: pointer;
  text-align: left;
  font-size: 12px;
  color: var(--td-text-color-primary);

  &:hover,
  &.is-active { background: var(--td-bg-color-secondarycontainer); }
}
.sfp-cat {
  flex: none;
  max-width: 84px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 0 4px;
  border-radius: 2px;
  font-size: 11px;
  line-height: 16px;
  color: var(--td-brand-color);
  background: var(--td-brand-color-light);
}
/* 分组层级：与分类徽标同一行、弱化一档，让「同名 8 条」一眼可分 */
.sfp-group {
  flex: none;
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  line-height: 16px;
  color: var(--td-text-color-secondary);
}
.sfp-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sfp-empty {
  padding: 10px 0;
  text-align: center;
  font-size: 12px;
  color: var(--td-text-color-placeholder);
}
</style>
