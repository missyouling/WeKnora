<template>
  <!--
    全站唯一标准字段配置列表（第 85 轮）。

    视觉基准 = 「花名册设置」：
      · 外层浅灰圆角容器（#f7f8fa / 10px），不再有「字段配置」小标题；
      · 多分组时容器顶部是胶囊切换组（选中实心绿底），单分组直接进入表头；
      · 每行字段是一张独立白色圆角卡片（#fff / 8px / #ebeef5），
        拖拽手柄 + 字段名 + 数据类型 + 列宽 + 默认表头 + 启用 + ⋮；
      · showExtractRule 时在同一卡片行内增加「提取规则」正则列，无二级页面；
      · 行列表下方保留紧凑的「新增字段」输入行。

    组件只负责结构与样式，字段数据与业务动作由调用方注入 ——
    人事 / 车队 / 能耗 / 发票全部设置抽屉共用这一份实现。
  -->
  <div class="standard-field-config" data-standard-field-config
    :class="{ 'has-rule': showExtractRule }">
    <!-- 分组胶囊：仅多分组时出现 -->
    <div v-if="groups.length > 1" class="sfcf-groups" data-sfcf-groups>
      <button v-for="g in groups" :key="g.key" type="button" class="sfcf-group-tab"
        :class="{ active: g.key === activeGroup }" :data-sfcf-group="g.key"
        @click="$emit('update:activeGroup', g.key)">
        {{ g.label }}
        <span class="sfcf-group-count">{{ g.count }}</span>
      </button>
    </div>

    <!-- 抽屉内容顶部：高级模式 + 测试（由调用方通过插槽注入，仅提取类卡片） -->
    <div v-if="$slots.toolbar" class="sfcf-toolbar" data-sfcf-toolbar>
      <slot name="toolbar" />
    </div>

    <div class="sfcf-head" :class="{ 'has-rule': showExtractRule }">
      <span class="sfcf-h-drag"></span>
      <span class="sfcf-h-name">字段名</span>
      <span class="sfcf-h-type">数据类型</span>
      <span class="sfcf-h-width">列宽(px)</span>
      <span class="sfcf-h-switch">默认表头</span>
      <span class="sfcf-h-switch">启用字段</span>
      <span v-if="showExtractRule" class="sfcf-h-rule">提取规则</span>
      <span class="sfcf-h-op">操作</span>
    </div>

    <div class="sfcf-list">
      <template v-for="row in fields" :key="row.key">
        <!-- 来源区块标题（派生字段 / 分摊子项）：不是字段行，不与卡片行同构 -->
        <div v-if="row.kind === 'header'" class="sfcf-origin"
          :class="`sfcf-origin--${row.origin || 'derived'}`">
          <span class="sfcf-origin-title">{{ row.title }}</span>
          <span class="sfcf-origin-count">{{ row.count }}</span>
          <span v-if="row.hint" class="sfcf-origin-hint">{{ row.hint }}</span>
        </div>

        <div v-else class="sfcf-row" data-sfcf-row :data-sfcf-field="row.name"
          :class="{ 'has-rule': showExtractRule, 'is-locked': row.locked, 'is-dragging': row.key === draggingKey }"
          draggable="true"
          @dragstart="$emit('drag-start', row)"
          @dragover.prevent
          @drop.prevent="$emit('drop', row)"
          @dragend="$emit('drag-end')">
          <span class="sfcf-drag" title="拖动排序"><t-icon name="move" size="14px" /></span>

          <!-- 字段名：默认输入框；调用方可用 #name 插槽替换（引用徽标 / 汇总徽标 / 明细开关） -->
          <div class="sfcf-name-cell">
            <slot name="name" :row="row">
              <t-input :model-value="row.label" size="small" class="sfcf-name"
                :placeholder="row.itemsToggle ? row.label : '字段名'" :disabled="row.locked"
                :title="row.locked ? '系统内置字段：名称与数据类型由系统维护' : ''"
                @update:model-value="(v: string) => $emit('label-change', row, v)" />
            </slot>
          </div>

          <t-select :model-value="row.dataType" size="small" class="sfcf-type" :options="dataTypeOptions"
            :disabled="row.locked"
            @update:model-value="(v: any) => $emit('type-change', row, String(v || ''))" />

          <t-tooltip content="0=按内容自适应，填写像素可固定列宽" placement="top">
            <t-input-number :model-value="row.width" size="small" class="sfcf-width"
              :min="0" :max="600" :step="10" :decimal-places="0" placeholder="0=自适应"
              theme="normal"
              @update:model-value="(v: any) => $emit('width-change', row, Number(v) || 0)" />
          </t-tooltip>

          <span v-if="row.itemsToggle" class="sfcf-blank"></span>
          <t-tooltip v-else content="默认字段：重置字段筛选器时自动勾选" placement="top">
            <t-switch :model-value="!!row.isDefault" size="small"
              @update:model-value="(v: any) => $emit('default-change', row, !!v)" />
          </t-tooltip>

          <t-switch :model-value="row.locked ? true : !!row.enabled" size="small" :disabled="row.locked"
            @update:model-value="(v: any) => { if (!row.locked) $emit('enabled-change', row, !!v) }" />

          <t-tooltip v-if="showExtractRule" :content="row.ruleDisabledReason || '模型未提取到该字段时，用此正则从原文唯一命中回填'"
            placement="top">
            <t-input :model-value="ruleOf(row.name)" size="small" class="sfcf-rule" data-sfcf-rule
              placeholder="未配置" :disabled="!!row.ruleDisabled"
              @update:model-value="(v: string) => $emit('rule-change', row, v)" />
          </t-tooltip>

          <div class="sfcf-op">
            <t-tooltip v-if="row.locked || !row.deletable" :content="row.lockReason || '系统内置字段，不可删除（可复制）'"
              placement="top">
              <span class="sfcf-used"><t-icon name="lock-on" size="15px" /></span>
            </t-tooltip>
            <t-popconfirm theme="warning" :visible="delName === row.name" placement="left"
              :content="`确定删除字段「${row.label || row.name}」吗？该字段将不可恢复。`"
              :confirm-btn="{ content: '删除', theme: 'danger' }" :cancel-btn="{ content: '取消' }"
              @confirm="$emit('remove', row)" @cancel="$emit('del-visible', '')"
              @visible-change="(v: boolean) => { if (!v) $emit('del-visible', '') }">
              <t-dropdown :options="row.menuOptions || rowMenuOptions" placement="bottom-right" min-column-width="110px"
                @click="(ctx: any) => $emit('menu', row, ctx.value)">
                <t-button variant="text" size="small" shape="square">
                  <template #icon><t-icon name="more" size="15px" /></template>
                </t-button>
              </t-dropdown>
            </t-popconfirm>
          </div>
        </div>

        <!-- 展开区（明细子项 / 汇总细项 / 细项列表）：由调用方渲染，保持行网格对齐。
             wrapper 用 display:contents 不产生盒子，但保留 .field-config-list 祖先类，
             让调用方既有的行网格 / 子行样式继续命中（第 85 轮）。 -->
        <div class="sfcf-extras field-config-list">
          <slot name="row-extras" :row="row" />
        </div>
      </template>

      <div v-if="!fields.length" class="sfcf-empty">暂无字段</div>

      <div v-if="showAdd" class="sfcf-add">
        <t-input v-model="newName" size="small" class="sfcf-add-input" :placeholder="addPlaceholder"
          @enter="commitAdd" />
        <t-button variant="outline" size="small" @click="commitAdd">{{ addLabel }}</t-button>
      </div>
      <slot name="add-extra" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'

/** 一行字段（或来源区块标题）的渲染描述。 */
export interface StandardFieldRow {
  key: string
  kind: 'header' | 'field'
  /** header 专用 */
  title?: string
  count?: number
  hint?: string
  origin?: 'derived' | 'items' | string
  /** field 专用 */
  name?: string
  label?: string
  dataType?: string
  width?: number
  isDefault?: boolean
  enabled?: boolean
  /** 系统内置：名称 / 类型 / 启用不可改 */
  locked?: boolean
  deletable?: boolean
  lockReason?: string
  /** items 字段：默认表头开关无意义，留空占位 */
  itemsToggle?: boolean
  ruleDisabled?: boolean
  ruleDisabledReason?: string
  /** 调用方的原始字段对象（组件不读写，仅随事件原样回传） */
  fd?: any
  /** 该行专属的 ⋮ 菜单项（不同字段可删除性不同） */
  menuOptions?: Array<Record<string, any>>
}

const props = withDefaults(defineProps<{
  fields: StandardFieldRow[]
  groups?: Array<{ key: string; label: string; count: number }>
  activeGroup?: string
  dataTypeOptions?: Array<{ label: string; value: string }>
  /** 是否在同一卡片行内渲染「提取规则」正则列 */
  showExtractRule?: boolean
  /** 字段名 → 正则兜底；未配置为空串 */
  rules?: Record<string, string>
  showAdd?: boolean
  addPlaceholder?: string
  addLabel?: string
  draggingKey?: string
  delName?: string
  /** ⋮ 菜单项（复制 / 删除等由调用方决定） */
  rowMenuOptions?: Array<{ content: string; value: string }>
}>(), {
  groups: () => [],
  activeGroup: '',
  dataTypeOptions: () => [],
  showExtractRule: false,
  rules: () => ({}),
  showAdd: true,
  addPlaceholder: '新增字段名',
  addLabel: '添加',
  draggingKey: '',
  delName: '',
  rowMenuOptions: () => [],
})

const emit = defineEmits<{
  (e: 'update:activeGroup', v: string): void
  (e: 'label-change', row: StandardFieldRow, v: string): void
  (e: 'type-change', row: StandardFieldRow, v: string): void
  (e: 'width-change', row: StandardFieldRow, v: number): void
  (e: 'default-change', row: StandardFieldRow, v: boolean): void
  (e: 'enabled-change', row: StandardFieldRow, v: boolean): void
  (e: 'rule-change', row: StandardFieldRow, v: string): void
  (e: 'menu', row: StandardFieldRow, value: string): void
  (e: 'remove', row: StandardFieldRow): void
  (e: 'del-visible', name: string): void
  (e: 'drag-start', row: StandardFieldRow): void
  (e: 'drag-end'): void
  (e: 'drop', row: StandardFieldRow): void
  (e: 'add', name: string): void
}>()

const newName = ref('')

function ruleOf(name?: string): string {
  if (!name) return ''
  return props.rules[name] || ''
}

function commitAdd() {
  const name = newName.value.trim()
  if (!name) return
  emit('add', name)
  newName.value = ''
}
</script>

<style lang="less" scoped>
/* 颜色为任务指定的视觉锚点（花名册设置基准），集中在此处定义避免散落。 */
.standard-field-config {
  --sfcf-bg: #f7f8fa;
  --sfcf-card: #fff;
  --sfcf-line: #ebeef5;
  --sfcf-brand: #00a870;

  background: var(--sfcf-bg);
  border-radius: 10px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.sfcf-groups {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.sfcf-group-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 12px;
  border: 1px solid var(--sfcf-line);
  border-radius: 14px;
  background: var(--sfcf-card);
  color: var(--td-text-color-primary);
  font-size: var(--td-font-size-body-small);
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;

  &.active {
    background: var(--sfcf-brand);
    border-color: var(--sfcf-brand);
    color: #fff;

    .sfcf-group-count { background: rgba(255, 255, 255, 0.22); color: #fff; }
  }
}

.sfcf-group-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 9px;
  background: var(--sfcf-bg);
  color: var(--td-text-color-secondary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.sfcf-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 24px;
}

.sfcf-head,
.sfcf-row {
  display: grid;
  gap: 8px;
  align-items: center;
  /* 拖拽 | 名称 | 类型 | 列宽 | 默认 | 启用 | 操作 */
  grid-template-columns: 24px minmax(120px, 1fr) 108px 58px 56px 60px 68px;

  &.has-rule {
    /* 拖拽 | 名称 | 类型 | 列宽 | 默认 | 启用 | 提取规则 | 操作
       第 87 轮：按 680px 最小抽屉反算 —— 固定列 24+96+52+52+52+56 = 332，
       7 个 6px 间距 = 42，剩余全部给「名称 / 提取规则」两列弹性分配，
       保证最右侧锁标 + ⋮（56px 末列）在最小宽度下也 0 裁切。 */
    grid-template-columns: 24px minmax(92px, 1fr) 96px 52px 52px 52px minmax(88px, 1fr) 56px;
    gap: 6px;
  }
}

.sfcf-head {
  padding: 0 10px;
  font-size: var(--td-font-size-body-small);
  color: var(--td-text-color-secondary);

  > span { white-space: nowrap; }
  .sfcf-h-width, .sfcf-h-switch, .sfcf-h-type, .sfcf-h-op, .sfcf-h-rule { text-align: center; }
}

.sfcf-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.sfcf-row {
  min-height: 40px;
  padding: 4px 10px;
  box-sizing: border-box;
  background: var(--sfcf-card);
  border: 1px solid var(--sfcf-line);
  border-radius: 8px;

  &.is-dragging { opacity: 0.5; }
  &.is-locked { background: var(--sfcf-card); }

  .sfcf-drag {
    display: flex;
    align-items: center;
    color: var(--td-text-color-placeholder);
    cursor: grab;
    &:active { cursor: grabbing; }
  }

  .sfcf-name-cell { min-width: 0; }
  .sfcf-name, .sfcf-type, .sfcf-width, .sfcf-rule { width: 100%; min-width: 0; }

  > *:nth-child(4) { justify-self: stretch; }
  > *:nth-child(5),
  > *:nth-child(6) { justify-self: center; }
  &.has-rule > *:nth-child(7) { justify-self: stretch; }
  &.has-rule > *:nth-child(8) { justify-self: center; }
}

.sfcf-op {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-width: 0;
  flex-wrap: nowrap;
  white-space: nowrap;
}

.sfcf-used {
  display: inline-flex;
  align-items: center;
  color: var(--td-text-color-placeholder);
  cursor: not-allowed;
}

.sfcf-blank { display: block; }

.sfcf-origin {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 6px;
  font-size: 12px;
  line-height: 18px;

  &--derived {
    background: var(--td-bg-color-secondarycontainer);
    border-left: 3px solid var(--td-gray-color-6, #8b95a1);
  }
  &--items {
    background: var(--td-brand-color-1, #e8f8f0);
    border-left: 3px solid var(--td-brand-color);
    .sfcf-origin-title { color: var(--td-brand-color-7, #046a37); }
  }
}

.sfcf-origin-title { font-weight: 600; }
.sfcf-origin-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 9px;
  background: var(--sfcf-card);
  color: var(--td-text-color-secondary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.sfcf-origin-hint { color: var(--td-text-color-placeholder); }

.sfcf-empty {
  padding: 14px 4px;
  color: var(--td-text-color-placeholder);
  font-size: var(--td-font-size-body-small);
}

.sfcf-add {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 2px;
}

.sfcf-add-input { flex: 1; min-width: 0; }

/* 行下方展开区容器：不产生盒子，只作为调用方样式的祖先锚点 */
.sfcf-extras { display: contents; }
</style>
