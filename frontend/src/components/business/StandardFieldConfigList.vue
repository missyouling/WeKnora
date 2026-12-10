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

    <!-- 第 101 轮：
         ① 文案精简：「默认表头」→「表头」、「启用字段」→「字段」、「提取规则」→「正则表达式」；
         ② 开启提取规则时隐藏 列宽 / 表头 / 字段 三列，把空间全部让给正则表达式，
            让长正则尽量完整可见；关闭时恢复原六列。 -->
    <div class="sfcf-head" :class="{ 'has-rule': showExtractRule }">
      <span class="sfcf-h-drag"></span>
      <span class="sfcf-h-name">字段名</span>
      <span class="sfcf-h-type">数据类型</span>
      <span v-if="!showExtractRule" class="sfcf-h-width">列宽(px)</span>
      <span v-if="!showExtractRule" class="sfcf-h-switch">表头</span>
      <span v-if="!showExtractRule" class="sfcf-h-switch">字段</span>
      <span v-if="showExtractRule" class="sfcf-h-rule">正则表达式</span>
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
          :data-sfcf-deletable="deletableOf(row) ? '1' : '0'"
          :data-sfcf-builtin="row.builtinToggle ? '1' : '0'"
          :class="{
            'has-rule': showExtractRule, 'is-locked': row.locked, 'is-dragging': row.key === draggingKey,
            'is-expanded': isExpandedRow(row),
          }"
          draggable="true"
          @dragstart="$emit('drag-start', row)"
          @dragover.prevent
          @drop.prevent="$emit('drop', row)"
          @dragend="$emit('drag-end')">
          <!-- 第 109 轮：第 1 列改为「一个轨道，两种入口」的二选一。
               可展开行（明细 / 枚举）在这里显示展开箭头，普通行显示拖拽手柄 ——
               两者中心都落在同一条竖线上，绝不占用第 2 列的名称输入框空间。
               旧实现把箭头塞在 `.sfcf-name-cell` 里（箭头 24 + gap 4），
               导致这三层横向错位：
                 · 备注（普通行）名称框 left = 拖拽列之后；
                 · 项目明细（可展开行）名称框被箭头右推 28px；
                 · 明细子字段（子行）名称框又回到主行坐标。
               三行名字、类型下拉因此各错一段，看起来像三张不同的表。 -->
          <button v-if="expandableKeys.includes(String(row.name || ''))" type="button"
            class="sfcf-expand" :class="{ 'is-open': expandedKeys.includes(String(row.name || '')) }"
            :title="expandedKeys.includes(String(row.name || '')) ? '收起下一级配置' : '展开下一级配置'"
            :data-sfcf-expand="row.name"
            :aria-expanded="expandedKeys.includes(String(row.name || '')) ? 'true' : 'false'"
            @click.stop="$emit('toggle-expand', row)">
            <t-icon :name="expandedKeys.includes(String(row.name || '')) ? 'chevron-down' : 'chevron-right'"
              size="14px" />
          </button>
          <span v-else class="sfcf-drag" title="拖动排序"><t-icon name="move" size="14px" /></span>

          <!-- 字段名：默认输入框；调用方可用 #name 插槽替换（引用徽标 / 汇总徽标 / 明细开关） -->
          <div class="sfcf-name-cell">
            <slot name="name" :row="row">
              <t-input :model-value="row.label" size="small" class="sfcf-name"
                :placeholder="row.itemsToggle ? row.label : '字段名'" :disabled="identityLocked(row)"
                :title="identityLocked(row) ? '内置字段：名称与数据类型由系统维护，可拖动排序、可调列宽' : ''"
                @update:model-value="(v: string) => $emit('label-change', row, v)" />
            </slot>
          </div>

          <t-select :model-value="row.dataType" size="small" class="sfcf-type" :options="dataTypeOptions"
            :disabled="identityLocked(row)"
            @update:model-value="(v: any) => $emit('type-change', row, String(v || ''))" />

          <t-tooltip v-if="!showExtractRule" content="0=按内容自适应，填写像素可固定列宽" placement="top">
            <t-input-number :model-value="row.width" size="small" class="sfcf-width"
              :min="0" :max="600" :step="10" :decimal-places="0" placeholder="0=自适应"
              theme="normal"
              @update:model-value="(v: any) => $emit('width-change', row, Number(v) || 0)" />
          </t-tooltip>

          <!-- 第 91 轮：每个开关都放进定宽 flex 壳里居中。
               此前开关直接当网格项，开启「提取规则」后列宽变化会把 <t-switch> 拉宽；
               壳只负责居中，开关自身始终是 TDesign 原生 40×22 外观。 -->
          <!-- 表头开关（第 101 轮：项目明细行也必须有真实开关，不再空白占位）。
               开启提取规则时本列整体隐藏（列宽随之让给正则表达式）。 -->
          <span v-if="!showExtractRule" class="sfcf-swcell">
            <t-tooltip content="默认字段：重置字段筛选器时自动勾选" placement="top">
              <t-switch class="sfcf-sw" :model-value="!!row.isDefault" size="small"
                data-sfcf-default-switch
                @update:model-value="(v: any) => $emit('default-change', row, !!v)" />
            </t-tooltip>
          </span>

          <span v-if="!showExtractRule" class="sfcf-swcell">
            <t-switch class="sfcf-sw" :model-value="identityLocked(row) ? true : !!row.enabled" size="small"
              :disabled="identityLocked(row)"
              @update:model-value="(v: any) => { if (!identityLocked(row)) $emit('enabled-change', row, !!v) }" />
          </span>

          <t-tooltip v-if="showExtractRule" :content="row.ruleDisabledReason || '模型未提取到该字段时，用此正则从原文唯一命中回填'"
            placement="top">
            <t-input :model-value="ruleOf(row.name)" size="small" class="sfcf-rule" data-sfcf-rule
              placeholder="未配置" :disabled="!!row.ruleDisabled"
              @update:model-value="(v: string) => $emit('rule-change', row, v)" />
          </t-tooltip>

          <div class="sfcf-op">
            <!-- 第 93 轮：删除确认改用全站唯一的 CompactConfirm（= 原项目 Popconfirm
                 原生形态：橙色 ! + 取消在左 / 删除在右），不再单独维护一套气泡样式。 -->
            <CompactConfirm manual :visible="delName === row.name" placement="left"
              :content="`确定删除字段「${row.label || row.name}」？该字段将不可恢复。`"
              @confirm="$emit('remove', row)" @cancel="$emit('del-visible', '')"
              @update:visible="(v: boolean) => { if (!v) $emit('del-visible', '') }">
              <!-- 第 91 轮：trigger 明确为 click。TDesign 的 Dropdown 默认 **hover** 触发，
                   鼠标点 ⋮ 什么都不发生，用户会以为「没有菜单」；
                   提示气泡是受控 visible（只在选中「删除」后打开），因此不会与 click 抢事件。 -->
              <t-dropdown :key="`${row.name}-${row.builtinToggle ? 1 : 0}-${row.locked ? 1 : 0}`"
                :options="row.menuOptions || defaultMenu(row)" placement="bottom-right"
                min-column-width="104px" trigger="click"
                @click="(ctx: any) => $emit('menu', row, ctx.value)">
                <t-button variant="text" size="small" shape="square">
                  <template #icon><t-icon name="more" size="15px" /></template>
                </t-button>
              </t-dropdown>
            </CompactConfirm>
          </div>
        </div>

        <!-- 展开区（明细子项 / 汇总细项 / 细项列表）：由调用方渲染，保持行网格对齐。
             wrapper 用 display:contents 不产生盒子，但保留 .field-config-list 祖先类，
             让调用方既有的行网格 / 子行样式继续命中（第 85 轮）。 -->
        <div class="sfcf-extras field-config-list">
          <slot name="row-extras" :row="row" />
        </div>
      </template>

      <div v-if="!fields.length" class="sfcf-empty" data-sfcf-empty>
        暂无字段
        <span class="sfcf-empty-hint">用下方「新增字段」从零创建</span>
      </div>

      <slot name="add-extra" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { h } from 'vue'
import { CopyIcon, DeleteIcon, LockOnIcon } from 'tdesign-icons-vue-next'
import CompactConfirm from './CompactConfirm.vue'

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
  /** 引用字段来源（仅用于 #name 插槽渲染来源标签，不参与列配置计算） */
  refSource?: { card: string; field: string }
  /** 系统内置：名称 / 类型 / 启用不可改 */
  locked?: boolean
  /**
   * 第 98 轮：该字段当前是否为「内置」（可逆）。
   * true 时 ⋮ 菜单显示「取消内置」；false/缺省显示「内置」。
   */
  builtinToggle?: boolean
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
  draggingKey?: string
  delName?: string
  /**
   * 第 103 轮：可展开的行（按字段名）。用于「项目明细」这类带下一级结构的字段 ——
   * 展开/收起由调用方决定（它有子字段数据），组件只负责渲染箭头与抛事件。
   * 不传 = 所有行都不可展开，其它模块零行为变化。
   */
  expandableKeys?: string[]
  /** 当前处于展开态的行（字段名）。 */
  expandedKeys?: string[]
}>(), {
  groups: () => [],
  activeGroup: '',
  dataTypeOptions: () => [],
  showExtractRule: false,
  rules: () => ({}),
  draggingKey: '',
  delName: '',
  expandableKeys: () => [],
  expandedKeys: () => [],
})

// 事件只通过模板里的 $emit 触发（本组件没有命令式 emit 的场景）
defineEmits<{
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
  /** 第 103 轮：展开/收起该行的下一级结构（明细子字段）。 */
  (e: 'toggle-expand', row: StandardFieldRow): void
}>()

/**
 * ⋮ 默认菜单（第 91 轮统一口径）：图标 + 2 字文案。
 *
 * 内置 / 不可删字段不再用锁图标提示，而是在同一份菜单里把「删除」置灰 ——
 * 入口位置不变、可发现性更好，也不会出现「有锁但不知道能不能删」的歧义。
 *
 * 第 98 轮：新增第三项可逆「内置 / 取消内置」。
 * 非内置字段显示「内置」（点击后名称/类型灰显只读、删除置灰）；
 * 已是内置字段显示「取消内置」，随时还原为普通可编辑/可删除字段。
 * 状态变更随设置抽屉底部「保存」统一落库，不做即时写库。
 */
function defaultMenu(row: StandardFieldRow) {
  const deletable = deletableOf(row)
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
    {
      content: row.builtinToggle ? '取消内置' : '设为内置',
      value: row.builtinToggle ? 'unset-builtin' : 'set-builtin',
      prefixIcon: () => h(LockOnIcon, { size: '14px' }),
    },
  ]
}

function ruleOf(name?: string): string {
  if (!name) return ''
  return props.rules[name] || ''
}

/**
 * 字段身份是否只读（名称 / 数据类型 / 启用开关）。
 *
 * 两个来源必须合并：`locked` 是系统级不可变字段（状态列等，由 scope 白名单决定），
 * `builtinToggle` 是用户本轮主动勾选的「内置」（可逆）。两者在界面上表现一致
 * （灰显只读 + 删除置灰），但只有后者能从 ⋮ 菜单还原。
 */
function identityLocked(row: StandardFieldRow): boolean {
  return !!row.locked || !!row.builtinToggle
}

/**
 * 该行是否处于展开态（第 110 轮）。
 *
 * 展开行要与下方的子面板合并成**一张卡**：行负责上/左/右 1px 描边与上方圆角，
 * 面板负责下/左/右与下方圆角。旧实现两者各自独立描边、中间还隔着 6px 行距，
 * 看起来像浮在主行下的一块独立卡片。
 */
function isExpandedRow(row: StandardFieldRow): boolean {
  const name = String(row.name || '')
  return props.expandableKeys.includes(name) && props.expandedKeys.includes(name)
}

/** 该行是否可删除（⋮ 菜单「删除」是否可用）—— 供 e2e 断言与调试读取。 */
function deletableOf(row: StandardFieldRow): boolean {
  return !identityLocked(row) && row.deletable !== false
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
    /* 第 101 轮：开启提取规则时隐藏 列宽 / 表头 / 字段 三列，
       列模板随之收缩为「拖拽 | 名称 | 类型 | 正则表达式 | 操作」五列。

       正则列取 minmax(160px, 2.4fr) —— 比名称列（1fr）宽 2.4 倍，
       把省出的 3 列（58+56+60 含间距约 192px）全部让给正则输入框，
       长规则尽量完整可见；名称列保底 92px 不塌陷。 */
    grid-template-columns: 24px minmax(92px, 1fr) 96px minmax(160px, 2.4fr) 56px;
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

  /* 第 110 轮：展开行 = 「主行 + 下方面板」这张卡的上半部分。
     描边用 box-shadow 环而不是 border —— border 会吃掉内容盒 1px，
     让本行的名称框/类型列与上下普通行错开（第 109 轮刚把三层对齐做到 ≤2px）。
     只画上 / 左 / 右三边，底边交给面板的 border-top 当分割线。 */
  &.is-expanded {
    border-radius: 8px 8px 0 0;
    box-shadow:
      0 -1px 0 var(--td-component-stroke),
      -1px 0 0 var(--td-component-stroke),
      1px 0 0 var(--td-component-stroke);
    position: relative;
    z-index: 1;
  }

  .sfcf-drag {
    display: flex;
    align-items: center;
    color: var(--td-text-color-placeholder);
    cursor: grab;
    &:active { cursor: grabbing; }
  }

  .sfcf-name-cell {
    min-width: 0;
    /* 第 109 轮：名称格只放输入框/插槽，不再掺入箭头 ——
       它必须与普通行、子字段行、枚举选项行共用同一 left/right。 */
    display: flex;
    align-items: center;
  }
  /* 展开箭头：宽度与拖拽列一致（24px）并显式落第 1 列，
     与 `.sfcf-drag` 共用同一条中心线。 */
  .sfcf-expand {
    grid-column: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    padding: 0;
    border: none;
    border-radius: 4px;
    background: transparent;
    color: var(--td-text-color-secondary);
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease;
  }
  .sfcf-expand:hover { background: var(--td-bg-color-container-hover); }
  .sfcf-expand.is-open { color: var(--td-brand-color); }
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
  display: flex;
  align-items: baseline;
  gap: 8px;
}
/* 空态补充说明：告诉用户「从哪创建」而不是只留一句「暂无字段」 */
.sfcf-empty-hint {
  color: var(--td-text-color-placeholder);
  opacity: 0.75;
}

/* 行下方展开区容器：不产生盒子，只作为调用方样式的祖先锚点 */
.sfcf-extras { display: contents; }
</style>

<style lang="less">
/**
 * 第 93 轮：禁用「删除」项的鼠标态锁死写在全局 `@/assets/dropdown-menu.less`
 * （下拉被 teleport 到 body，这里的选择器根本命中不到），本组件不再重复声明。
 */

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

</style>
