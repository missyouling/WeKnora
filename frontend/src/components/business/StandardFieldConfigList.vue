<template>
  <!--
    全站唯一标准字段配置列表（第 85 轮）。

    视觉基准 = 「花名册设置」：
      · 外层浅灰圆角容器（#f7f8fa / 10px），不再有「字段配置」小标题；
      · 多分组时容器顶部是胶囊切换组（选中实心绿底），单分组直接进入表头；
      · 每行字段是一张独立白色圆角卡片（#fff / 8px / #ebeef5），
        拖拽手柄 + 字段名 + 数据类型 + 列宽 + 默认表头 + 启用 + ⋮；
      · showExtractRule 时在同一卡片行内增加「提取规则」正则列，无二级页面；
      · **第 91 轮起不再有底部新增输入行**：新增字段统一走
        `操作(⋮) -> 复制 -> 改名`，避免同一件事有两个入口。

    组件只负责结构与样式，字段数据与业务动作由调用方注入 ——
    人事 / 车队 / 能耗 / 发票全部设置抽屉共用这一份实现。
  -->
  <div class="standard-field-config" data-standard-field-config
    :class="{ 'has-rule': showExtractRule, 'has-required': showRequired }">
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

    <div class="sfcf-head" :class="{ 'has-rule': showExtractRule, 'has-required': showRequired }">
      <span class="sfcf-h-drag"></span>
      <span class="sfcf-h-name">字段名</span>
      <span class="sfcf-h-type">数据类型</span>
      <span class="sfcf-h-width">列宽(px)</span>
      <span v-if="showRequired" class="sfcf-h-switch">必填</span>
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
          :class="{ 'has-rule': showExtractRule, 'has-required': showRequired, 'is-locked': row.locked, 'is-dragging': row.key === draggingKey }"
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
          <!-- 第 91 轮：每个开关都放进定宽 flex 壳里居中。
               此前开关直接当网格项，开启「提取规则」后列宽变化会把 <t-switch> 拉宽；
               壳只负责居中，开关自身始终是 TDesign 原生 40×22 外观。 -->
          <span v-if="showRequired" class="sfcf-swcell">
            <t-tooltip content="必填：为空时不允许保存，标签前显示红色 *" placement="top">
              <t-switch class="sfcf-sw" :model-value="!!row.required" size="small" :disabled="row.locked"
                :data-sfcf-required="row.name"
                @update:model-value="(v: any) => $emit('required-change', row, !!v)" />
            </t-tooltip>
          </span>

          <span class="sfcf-swcell">
            <t-tooltip content="默认字段：重置字段筛选器时自动勾选" placement="top">
              <t-switch class="sfcf-sw" :model-value="!!row.isDefault" size="small"
                @update:model-value="(v: any) => $emit('default-change', row, !!v)" />
            </t-tooltip>
          </span>

          <span class="sfcf-swcell">
            <t-switch class="sfcf-sw" :model-value="row.locked ? true : !!row.enabled" size="small" :disabled="row.locked"
              @update:model-value="(v: any) => { if (!row.locked) $emit('enabled-change', row, !!v) }" />
          </span>

          <t-tooltip v-if="showExtractRule" :content="row.ruleDisabledReason || '模型未提取到该字段时，用此正则从原文唯一命中回填'"
            placement="top">
            <t-input :model-value="ruleOf(row.name)" size="small" class="sfcf-rule" data-sfcf-rule
              placeholder="未配置" :disabled="!!row.ruleDisabled"
              @update:model-value="(v: string) => $emit('rule-change', row, v)" />
          </t-tooltip>

          <div class="sfcf-op">
            <t-popconfirm theme="warning" :visible="delName === row.name" placement="left"
              :popup-props="{ overlayClassName: 'sfcf-confirm' }"
              :content="`确定删除字段「${row.label || row.name}」吗？该字段将不可恢复。`"
              :confirm-btn="{ content: '删除', theme: 'danger' }" :cancel-btn="{ content: '取消' }"
              @confirm="$emit('remove', row)" @cancel="$emit('del-visible', '')"
              @visible-change="(v: boolean) => { if (!v) $emit('del-visible', '') }">
              <!-- 第 91 轮：trigger 明确为 click。TDesign 的 Dropdown 默认 **hover** 触发，
                   鼠标点 ⋮ 什么都不发生，用户会以为「没有菜单」；
                   提示气泡是受控 visible（只在选中「删除」后打开），因此不会与 click 抢事件。 -->
              <t-dropdown :options="row.menuOptions || defaultMenu(row)" placement="bottom-right"
                min-column-width="104px" trigger="click"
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

      <slot name="add-extra" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { h } from 'vue'
import { CopyIcon, DeleteIcon } from 'tdesign-icons-vue-next'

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
  /** 是否必填（仅 showRequired 时生效） */
  required?: boolean
  /** 引用字段来源（仅用于 #name 插槽渲染来源标签，不参与列配置计算） */
  refSource?: { card: string; field: string }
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
  /** 第 90 轮：是否渲染「必填」列（Demo 沙盒启用；业务页不传，行为不变） */
  showRequired?: boolean
  groups?: Array<{ key: string; label: string; count: number }>
  activeGroup?: string
  dataTypeOptions?: Array<{ label: string; value: string }>
  /** 是否在同一卡片行内渲染「提取规则」正则列 */
  showExtractRule?: boolean
  /** 字段名 → 正则兜底；未配置为空串 */
  rules?: Record<string, string>
  draggingKey?: string
  delName?: string
}>(), {
  groups: () => [],
  activeGroup: '',
  dataTypeOptions: () => [],
  showExtractRule: false,
  rules: () => ({}),
  draggingKey: '',
  delName: '',
})

// 事件只通过模板里的 $emit 触发（本组件没有命令式 emit 的场景）
defineEmits<{
  (e: 'update:activeGroup', v: string): void
  (e: 'label-change', row: StandardFieldRow, v: string): void
  (e: 'type-change', row: StandardFieldRow, v: string): void
  (e: 'width-change', row: StandardFieldRow, v: number): void
  (e: 'required-change', row: StandardFieldRow, v: boolean): void
  (e: 'default-change', row: StandardFieldRow, v: boolean): void
  (e: 'enabled-change', row: StandardFieldRow, v: boolean): void
  (e: 'rule-change', row: StandardFieldRow, v: string): void
  (e: 'menu', row: StandardFieldRow, value: string): void
  (e: 'remove', row: StandardFieldRow): void
  (e: 'del-visible', name: string): void
  (e: 'drag-start', row: StandardFieldRow): void
  (e: 'drag-end'): void
  (e: 'drop', row: StandardFieldRow): void
}>()

/**
 * ⋮ 默认菜单（第 91 轮统一口径）：图标 + 2 字文案。
 *
 * 内置 / 不可删字段不再用锁图标提示，而是在同一份菜单里把「删除」置灰 ——
 * 入口位置不变、可发现性更好，也不会出现「有锁但不知道能不能删」的歧义。
 */
function defaultMenu(row: StandardFieldRow) {
  const deletable = !row.locked && row.deletable !== false
  return [
    { content: '复制', value: 'copy', prefixIcon: () => h(CopyIcon, { size: '14px' }) },
    {
      content: '删除',
      value: 'delete',
      // 禁用态**不带 error 主题**：TDesign 的 `--theme-error` 会把禁用项染成淡红，
      // 而我们又在全局块里统一了禁用色，两套规则叠加就会出现粉红字。
      ...(deletable ? { theme: 'error' } : {}),
      disabled: !deletable,
      prefixIcon: () => h(DeleteIcon, { size: '14px' }),
    },
  ]
}

function ruleOf(name?: string): string {
  if (!name) return ''
  return props.rules[name] || ''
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

  /* 第 90 轮：必填列（44px），开关列一律 width:auto + 居中，禁止被网格横向拉宽 */
  &.has-required { grid-template-columns: 24px minmax(120px, 1fr) 108px 58px 44px 56px 60px 68px; }

  &.has-rule {
    /* 拖拽 | 名称 | 类型 | 列宽 | 默认 | 启用 | 提取规则 | 操作
       第 87 轮：按 680px 最小抽屉反算 —— 固定列 24+96+52+52+52+56 = 332，
       7 个 6px 间距 = 42，剩余全部给「名称 / 提取规则」两列弹性分配，
       保证最右侧锁标 + ⋮（56px 末列）在最小宽度下也 0 裁切。 */
    grid-template-columns: 24px minmax(92px, 1fr) 96px 52px 52px 52px minmax(88px, 1fr) 56px;
    gap: 6px;

    &.has-required {
      /* 24+96+52+44+52+52+56 = 376 固定 + 8×6 间距 = 424，余下给名称与规则两列弹性 */
      grid-template-columns: 24px minmax(92px, 1fr) 96px 52px 44px 52px 52px minmax(88px, 1fr) 56px;
    }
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

/**
 * 第 90 轮：隐藏**空的**行后附加容器。
 *
 * 它本来是给「明细子项 / 汇总细项」用的展开区，业务页对每一行都会渲染这个节点，
 * 其 CSS 自带 `padding-bottom: 8px`；没有子项时它依然占 9px，
 * 于是每两行之间凭空多出 9px 与一条视觉分隔感 —— 这正是「卡片间多余横线/行距过大」的来源。
 * 只隐藏真正为空的实例（`:empty`），有子项时行为完全不变。
 */
/* 空壳时不允许占位：把间距从「容器 padding」改成「内容自带 margin」，
   没有子项时高度为 0，行距只剩 .sfcf-list 的 6px gap。 */
.sfcf-extras {
  padding-bottom: 0;
}
.sfcf-extras > *:last-child {
  margin-bottom: 8px;
}

.sfcf-row {
  min-height: 40px;
  padding: 4px 10px;
  box-sizing: border-box;
  background: var(--sfcf-card);
  /* 第 90 轮：卡片不再描边 —— 白卡与浅灰容器本身就能区分，
     描边会在相邻两行之间形成「双横线」。分隔只靠 .sfcf-list 的 row-gap。 */
  border: 0;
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
  /* 开关壳：网格项只负责居中，绝不向外拉伸开关本体 */
  .sfcf-swcell {
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: 0;
    width: 100%;
  }
  .sfcf-sw {
    flex: 0 0 auto;
    width: auto;
    min-width: 0;
    max-width: 44px;
  }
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

/* 行下方展开区容器：不产生盒子，只作为调用方样式的祖先锚点 */
.sfcf-extras { display: contents; }
</style>

<style lang="less">
/**
 * 第 92 轮：下拉菜单禁用项统一为「标准灰 + 禁止光标」。
 *
 * TDesign 对 `--theme-error.t--disabled` 只声明了 `color`，且项目里的 error 主题
 * 规则排在其后，禁用项真机实测渲染成 rgb(227,77,89) 的淡红、光标还是 pointer。
 * 这里用双类选择器把文字、图标与光标一起锁死；调用方也不再给禁用项挂 error 主题。
 */
.t-dropdown__item.t-dropdown__item--disabled,
.t-dropdown__item.t-dropdown__item--disabled .t-icon,
.t-dropdown__item.t-dropdown__item--disabled .t-dropdown__item-text {
  color: var(--td-text-color-disabled);
  cursor: not-allowed;
}
.t-dropdown__item.t-dropdown__item--disabled:hover {
  background: transparent;
}

/**
 * 第 90 轮：分组胶囊样式**全局化**（限定在字段配置容器与 Demo 沙盒容器内）。
 *
 * 为什么不能只留在 scoped 块：活体 Demo 用同一套生产字段列表，但分组条由页面自己
 * 渲染（切到「高级」时列表要让位给 Prompt 编辑器），scoped 样式命中不到页面节点，
 * 于是第 89 轮出现了「两种绿」。这里把胶囊与计数徽标提成一份全局定义，
 * 生产与 Demo 共用同一组颜色变量与圆角，视觉必然同值。
 */
.standard-field-config .sfcf-groups,
.demo-groups {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.standard-field-config .sfcf-group-tab,
.demo-groups .sfcf-group-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 12px;
  border: 1px solid var(--sfcf-line, #ebeef5);
  border-radius: 14px;
  background: var(--sfcf-card, #fff);
  color: var(--td-text-color-primary);
  font-size: var(--td-font-size-body-small);
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;

  &.active {
    background: var(--sfcf-brand, #00a870);
    border-color: var(--sfcf-brand, #00a870);
    color: #fff;
  }
}

.standard-field-config .sfcf-group-count,
.demo-groups .sfcf-group-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 9px;
  background: var(--sfcf-bg, #f7f8fa);
  color: var(--td-text-color-secondary);
  font-size: 11px;
  line-height: 1;
}

.standard-field-config .sfcf-group-tab.active .sfcf-group-count,
.demo-groups .sfcf-group-tab.active .sfcf-group-count {
  background: rgba(255, 255, 255, 0.22);
  color: #fff;
}

/**
 * 第 91 轮：删字段确认气泡的统一口径。
 *
 * 气泡被 teleport 到 body，页面作用域管不到，必须写在全局块里。
 * 与 Demo 的 `.demo-popconfirm` 数值一致：内距 14/16/12、按钮间距 8px、
 * 按钮最小宽 60 / 高 30 / 圆角 6 —— 三处危险操作（删字段 / 删附件 / 批量删除）
 * 长得完全一样。
 */
.sfcf-confirm .t-popconfirm__content {
  padding: 14px 16px 12px;
  min-width: 220px;
  max-width: 320px;
}
.sfcf-confirm .t-popconfirm__body {
  align-items: flex-start;
  gap: 8px;
}
.sfcf-confirm .t-popconfirm__icon--warning,
.sfcf-confirm .t-popconfirm__icon--danger {
  margin-top: 2px;
}
.sfcf-confirm .t-popconfirm__inner {
  font-size: 13px;
  line-height: 20px;
  color: var(--td-text-color-primary);
}
.sfcf-confirm .t-popconfirm__buttons {
  margin-top: 12px;
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.sfcf-confirm .t-popconfirm__content .t-button {
  min-width: 60px;
  height: 30px;
  border-radius: 6px;
}
.sfcf-confirm .t-popconfirm__buttons .t-button + .t-button {
  margin-left: 0;
}
</style>
