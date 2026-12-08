<!--
  BusinessFilterBar —— 声明式筛选工具栏中台组件（蓝图 P1-3）。

  由 BusinessListToolbar 升级而来：布局/批量浮条/列显隐沿用既有实现（视觉零变化），
  筛选控件改为 `FilterFieldSpec[]` 声明——页面只写"我要哪几个筛选器、各自什么类型"，
  不再手写 t-select / t-date-range-picker。

  契约：
    - `modelValue` 是扁平的 FilterState（键 = spec.key），组件只做不可变更新；
    - keyword 类型的 spec 渲染在搜索位，其余按声明顺序渲染在筛选区；
    - 组件内严禁出现任何业务 scope 分支判断：文案全部来自 spec 的 placeholder/options。

  用法：
    <BusinessFilterBar v-model="filterState" :fields="filterFields"
      :columns="columns" :visible-keys="visibleKeys" settings-text="设置"
      :primary-action="{ text: '上传发票', icon: 'upload' }" @settings="..." @primary="..." />
-->
<template>
  <BusinessListToolbar :keyword="keywordValue" :search-placeholder="searchPlaceholder"
    :hide-search="hideSearch"
    :selected-count="selectedCount" :hide-batch-bar="hideBatchBar" :show-refresh="showRefresh"
    @update:keyword="v => patch(keywordSpec, v)" @refresh="emit('filter-change')"
    @clear-selection="emit('clear-selection')">
    <template #type-extra>
      <template v-for="f in restSpecs" :key="f.key">
        <!-- 下拉筛选（类型/税率…）：宽度随选项自适应，禁止收缩避免截断 -->
        <div v-if="f.type === 'select'" class="bfs-field">
          <t-select :value="state[f.key]" :options="f.options || []" :placeholder="f.placeholder || '筛选'"
            :clearable="f.clearable === true" class="bfs-select" :class="{ 'is-wide': f.wide }"
            @update:value="(v: any) => patch(f, v)">
            <template #prefixIcon><t-icon :name="f.icon || DEFAULT_FILTER_ICONS.select" size="16px" /></template>
          </t-select>
        </div>

        <!-- 自由输入筛选（分类专属字段，如车牌号）：宽度固定，避免长占位符撑爆工具栏 -->
        <div v-else-if="f.type === 'text'" class="bfs-field bfs-field--text">
          <t-input :value="state[f.key]" :placeholder="f.placeholder || '筛选'"
            :clearable="f.clearable !== false" class="bfs-text"
            @update:value="(v: any) => patch(f, v)">
            <template #prefixIcon><t-icon :name="f.icon || DEFAULT_FILTER_ICONS.text" size="16px" /></template>
          </t-input>
        </div>

        <!-- 日期区间 -->
        <!-- placeholders 是数组形式（起/止两个输入框各自的占位符）。
             单字符串会被 TDesign 当成两端的同一文案，渲染成
             「开票日期 - 开票日期」，读起来像重复渲染。 -->
        <t-date-range-picker v-else-if="f.type === 'date-range'" :value="state[f.key]"
          :placeholder="f.placeholders?.length === 2 ? f.placeholders : (f.placeholder || '日期区间')"
          :clearable="f.clearable !== false" allow-input
          class="bfs-date-range" @change="(v: any) => patch(f, v)">
          <template #prefixIcon><t-icon :name="f.icon || DEFAULT_FILTER_ICONS['date-range']" size="16px" /></template>
        </t-date-range-picker>

        <!-- 账期（按月）：能耗台账的主时间轴是「账期」而非日期，
             月粒度选择器（YYYY-MM），不能套用 date-range 的日粒度区间。 -->
        <div v-else-if="f.type === 'month'" class="bfs-field">
          <t-date-picker :value="state[f.key]" mode="month" format="YYYY-MM" value-type="YYYY-MM"
            :placeholder="f.placeholder || '账期'" :clearable="f.clearable === true" allow-input
            class="bfs-month" @change="(v: any) => patch(f, v)">
            <template #prefixIcon><t-icon :name="f.icon || DEFAULT_FILTER_ICONS.month" size="16px" /></template>
          </t-date-picker>
        </div>

        <!-- 数值区间：最小/最大两个输入 -->
        <div v-else-if="f.type === 'number-range'" class="bfs-field bfs-range">
          <t-input :value="rangePair(state[f.key])[0]" :placeholder="f.placeholders?.[0] || '最小'"
            class="bfs-num" clearable @change="(v: any) => patchRange(f, v, 0)" />
          <span class="bfs-range-sep">-</span>
          <t-input :value="rangePair(state[f.key])[1]" :placeholder="f.placeholders?.[1] || '最大'"
            class="bfs-num" clearable @change="(v: any) => patchRange(f, v, 1)" />
        </div>
      </template>
      <slot name="type-extra" />
    </template>

    <template #columns>
      <slot name="columns">
        <BusinessColumnFilter v-if="columns.length" :columns="columns" :visible-keys="visibleKeys"
          @update:visible-keys="v => emit('columns-change', v)" @reset="emit('reset-columns')"
          @select-all="emit('select-all-columns')" />
      </slot>
    </template>

    <template #right-extra>
      <slot name="right-extra" />
      <t-button v-if="settingsText" variant="outline" size="small" data-biz-settings
        @click="emit('settings')">
        <template #icon><t-icon name="setting" size="14px" /></template>
        {{ settingsText }}
      </t-button>
      <!-- 设置与主操作之间的补充按钮（第 47 轮：人事「导入」固定排在这里） -->
      <slot name="after-settings" />
      <t-button v-if="primaryAction" theme="primary" size="small" @click="emit('primary')">
        <template #icon><t-icon :name="primaryAction.icon || 'add'" size="14px" /></template>
        {{ primaryAction.text }}
      </t-button>
    </template>

    <template #batch-actions>
      <slot name="batch-actions" />
    </template>
  </BusinessListToolbar>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import BusinessListToolbar from './BusinessListToolbar.vue'
import BusinessColumnFilter from './BusinessColumnFilter.vue'
import {
  DEFAULT_FILTER_ICONS,
  patchFilterState,
  rangePair,
  splitFilterSpecs,
  writeRange,
  type FilterFieldSpec,
  type FilterState,
} from './businessFilter'

const props = withDefaults(defineProps<{
  modelValue: FilterState
  fields?: FilterFieldSpec[]
  searchPlaceholder?: string
  /** 第 57 轮：隐藏搜索框（月度账单标签用月份选择器替代关键词搜索）。 */
  hideSearch?: boolean
  /** 列定义（传了才渲染列显隐） */
  columns?: Array<{ key: string; label: string }>
  visibleKeys?: string[]
  selectedCount?: number
  hideBatchBar?: boolean
  showRefresh?: boolean
  /** 有值才渲染设置按钮 */
  settingsText?: string
  /** 主操作按钮（上传/新建…） */
  primaryAction?: { text: string; icon?: string }
}>(), {
  fields: () => [],
  searchPlaceholder: '请输入关键词',
  hideSearch: false,
  columns: () => [],
  visibleKeys: () => [],
  selectedCount: 0,
  hideBatchBar: false,
  showRefresh: true,
  settingsText: '',
  primaryAction: undefined,
})

const emit = defineEmits<{
  (e: 'update:modelValue', v: FilterState): void
  /** 显式刷新（点刷新按钮 / spec.immediate 的控件变更） */
  (e: 'filter-change'): void
  (e: 'columns-change', keys: string[]): void
  (e: 'reset-columns'): void
  (e: 'select-all-columns'): void
  (e: 'settings'): void
  (e: 'primary'): void
  (e: 'clear-selection'): void
}>()

const state = computed<FilterState>(() => props.modelValue || {})
// spec 列表由父级动态声明（分类下拉随数据变化），必须整体响应式，不能 setup 时解构
const split = computed(() => splitFilterSpecs(props.fields))
const keywordSpec = computed(() => split.value.keyword)
const restSpecs = computed(() => split.value.rest)
const keywordValue = computed(() => (keywordSpec.value ? state.value[keywordSpec.value.key] ?? '' : ''))

function patch(spec: FilterFieldSpec | undefined, v: any) {
  if (!spec) return
  emit('update:modelValue', patchFilterState(state.value, spec, v))
  if (spec.immediate) emit('filter-change')
}

function patchRange(spec: FilterFieldSpec, v: any, idx: 0 | 1) {
  const [min, max] = rangePair(state.value[spec.key])
  const next = writeRange(idx === 0 ? v : min, idx === 1 ? v : max)
  emit('update:modelValue', patchFilterState(state.value, spec, next))
  if (spec.immediate) emit('filter-change')
}
</script>

<style scoped>
/* 只补筛选控件自身的样式；工具栏布局沿用 BusinessListToolbar */
.bfs-field { display: flex; align-items: center; gap: 4px; }
/* 自由输入筛选（分类专属字段）：宽度与下拉一致，不随占位符长短跳动 */
/**
 * 第 73 轮：全站工具栏控件尺寸统一（需求 8②）。
 *   搜索框 220px；常规状态/类型筛选 140px；月份 140px；数字 96px。
 * 之前各页面各写一套（有的 150、有的 auto），视觉参差。
 */
.bfs-field--keyword { width: 220px; }
.bfs-field--text { width: 150px; }
.bfs-text { width: 100%; }

.bfs-select { width: 140px; flex-shrink: 0; }
/* 使用单位 / 部门这类长选项给 190px，避免文字被截断（需求 8②） */
.bfs-select.is-wide { width: 190px; }
/* 第 99 轮：日期区间 268px。
   240px 时 TDesign 的 range-input 会把 `2026-12-01 - 2026-12-31` 截成 `2026-12-...`，
   真机 1920×1080 下肉眼可见省略号。268px 是「两个 10 字符日期 + 分隔符 + 两侧图标」
   的实测最小完整宽度；min-width 同步锁死，避免 flex 收缩又把宽度压回去。 */
.bfs-date-range { width: 268px; min-width: 268px; flex-shrink: 0; }
/* 账期选择器：与 date-range 同宽，避免两页工具栏像素不对齐 */
.bfs-month { width: 140px; flex-shrink: 0; }
.bfs-num { width: 96px; flex-shrink: 0; }
.bfs-range-sep { color: var(--td-text-color-placeholder); }
</style>
