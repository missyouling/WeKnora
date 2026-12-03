<!--
  DemoFieldConfigList —— Demo 沙盒专属字段配置表（第 89 轮）。

  为什么不直接用 `StandardFieldConfigList`：
    中台那份被人事 / 车队 / 能耗 / 发票共同引用（生产共享组件），本轮要在
    「列宽」与「默认表头」之间插入 `必填` 列、并加入跨卡片引用徽标与只读态。
    按 AGENTS.md §12 沙盒隔离铁律，这些形态只允许在 Demo 独立副本里验证，
    定版后才迁回中台。因此本组件是**独立副本**，不复用、也不修改共享组件的样式。

  视觉仍然对齐中台：浅灰圆角容器 / 白色行卡片 / 胶囊分组 / 实心绿选中态，
  只是多了两列（必填、引用来源徽标）。
-->
<template>
  <div class="dfc" :class="{ 'has-rule': showRules }" data-demo-field-config>
    <!-- 分组胶囊（基础 / 扩展 / 高级）：选中实心绿 -->
    <div v-if="groups.length > 1" class="dfc-groups" data-dfc-groups>
      <button v-for="g in groups" :key="g.key" type="button" class="dfc-group"
        :class="{ active: g.key === activeGroup }" :data-dfc-group="g.key"
        @click="$emit('update:active-group', g.key)">
        {{ g.label }}
        <span class="dfc-group-count">{{ g.count }}</span>
      </button>
    </div>

    <div v-if="showRules" class="dfc-rules" data-dfc-rules>
      <span class="dfc-rules-label">提取规则列</span>
      <t-switch :model-value="true" size="small" disabled />
      <span class="dfc-rules-hint">已开启：字段行内直接编辑正则</span>
    </div>

    <div class="dfc-head" :class="{ 'has-rule': showRules }">
      <span class="dfc-h-drag"></span>
      <span class="dfc-h-name">字段名</span>
      <span class="dfc-h-type">数据类型</span>
      <span class="dfc-h-width">列宽(px)</span>
      <span class="dfc-h-switch">必填</span>
      <span class="dfc-h-switch">默认表头</span>
      <span class="dfc-h-switch">启用字段</span>
      <span v-if="showRules" class="dfc-h-rule">提取规则</span>
      <span class="dfc-h-op">操作</span>
    </div>

    <div class="dfc-list" data-dfc-list>
      <div v-for="(row, idx) in fields" :key="row.name" class="dfc-row"
        :class="{ 'has-rule': showRules, 'is-locked': row.locked, 'is-ref': !!row.refSource, 'is-dragging': dragKey === row.name }"
        :data-dfc-row="row.name" :data-dfc-index="idx" draggable="true"
        @dragstart="onDragStart(row.name)" @dragover.prevent @drop.prevent="onDrop(idx)" @dragend="onDragEnd">
        <span class="dfc-drag" title="拖动排序"><t-icon name="move" size="14px" /></span>

        <div class="dfc-name">
          <t-input :model-value="row.label" size="small" placeholder="字段名"
            :disabled="row.locked" @update:model-value="(v: string) => $emit('label-change', row, v)" />
          <t-tooltip v-if="row.refSource" placement="top"
            :content="`引用自「${cardLabelOf(row.refSource.card)}」的字段 ${row.refSource.field}，源数据类型不可改`">
            <span class="dfc-ref" :data-dfc-ref="row.name">
              <t-icon name="link" size="12px" />{{ cardLabelOf(row.refSource.card) }}
            </span>
          </t-tooltip>
        </div>

        <t-select :model-value="row.dataType" size="small" class="dfc-type" :options="dataTypeOptions"
          :disabled="row.locked || !!row.refSource"
          @update:model-value="(v: any) => $emit('type-change', row, String(v || ''))" />

        <t-tooltip content="0 = 按内容自适应；填像素则锁定该宽度" placement="top">
          <t-input-number :model-value="row.width" size="small" class="dfc-width" theme="normal"
            :min="0" :max="600" :step="10" :decimal-places="0" placeholder="0=自适应"
            @update:model-value="(v: any) => $emit('width-change', row, Number(v) || 0)" />
        </t-tooltip>

        <t-switch :model-value="!!row.required" size="small" :disabled="row.locked"
          :data-dfc-required="row.name"
          @update:model-value="(v: any) => $emit('required-change', row, !!v)" />

        <t-switch :model-value="!!row.isDefault" size="small" :disabled="row.locked"
          :data-dfc-default="row.name"
          @update:model-value="(v: any) => $emit('default-change', row, !!v)" />

        <t-switch :model-value="row.locked ? true : !!row.enabled" size="small" :disabled="row.locked"
          :data-dfc-enabled="row.name"
          @update:model-value="(v: any) => { if (!row.locked) $emit('enabled-change', row, !!v) }" />

        <t-input v-if="showRules" :model-value="ruleOf(row.name)" size="small" class="dfc-rule"
          placeholder="未配置" @update:model-value="(v: string) => $emit('rule-change', row, v)" />

        <div class="dfc-op">
          <t-tooltip v-if="row.locked" :content="row.lockReason || '系统内置字段，不可删除'" placement="top">
            <span class="dfc-lock" :data-dfc-lock="row.name"><t-icon name="lock-on" size="15px" /></span>
          </t-tooltip>

          <t-popconfirm v-else :visible="delName === row.name" theme="warning" placement="left"
            :content="`确定删除字段「${row.label || row.name}」吗？该字段将不可恢复。`"
            :confirm-btn="{ content: '删除', theme: 'danger' }" :cancel-btn="{ content: '取消' }"
            @confirm="confirmRemove(row)" @cancel="closeConfirm"
            @visible-change="(v: boolean) => { if (!v) closeConfirm() }">
            <t-dropdown :options="menuOptions" placement="bottom-right" min-column-width="110px"
              @click="(ctx: any) => onMenu(row, ctx.value)">
              <t-button variant="text" size="small" shape="square" :data-dfc-menu="row.name">
                <template #icon><t-icon name="more" size="15px" /></template>
              </t-button>
            </t-dropdown>
          </t-popconfirm>
        </div>
      </div>

      <div v-if="!fields.length" class="dfc-empty">当前分组暂无字段</div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'

export interface DemoFieldRow {
  name: string
  label: string
  dataType: string
  width: number
  required: boolean
  isDefault: boolean
  enabled: boolean
  locked?: boolean
  lockReason?: string
  refSource?: { card: 'form' | 'doc'; field: string }
}

const props = withDefaults(defineProps<{
  fields: DemoFieldRow[]
  groups?: Array<{ key: string; label: string; count: number }>
  activeGroup?: string
  showRules?: boolean
  rules?: Record<string, string>
  dataTypeOptions: Array<{ label: string; value: string }>
  cardLabelOf: (card: 'form' | 'doc') => string
}>(), {
  groups: () => [],
  activeGroup: '',
  showRules: false,
  rules: () => ({}),
})

const emit = defineEmits<{
  (e: 'update:active-group', v: string): void
  (e: 'label-change', row: DemoFieldRow, v: string): void
  (e: 'type-change', row: DemoFieldRow, v: string): void
  (e: 'width-change', row: DemoFieldRow, v: number): void
  (e: 'required-change', row: DemoFieldRow, v: boolean): void
  (e: 'default-change', row: DemoFieldRow, v: boolean): void
  (e: 'enabled-change', row: DemoFieldRow, v: boolean): void
  (e: 'rule-change', row: DemoFieldRow, v: string): void
  (e: 'reorder', from: number, to: number): void
  (e: 'copy', row: DemoFieldRow): void
  (e: 'remove', row: DemoFieldRow): void
}>()

const menuOptions = [
  { content: '复制字段', value: 'copy' },
  { content: '删除字段', value: 'delete' },
]

const dragKey = ref('')
const delName = ref('')

const ruleOf = (name: string) => props.rules[name] || ''

function onDragStart(name: string) { dragKey.value = name }
function onDragEnd() { dragKey.value = '' }
function onDrop(to: number) {
  const from = props.fields.findIndex((f) => f.name === dragKey.value)
  dragKey.value = ''
  if (from < 0 || from === to) return
  emit('reorder', from, to)
}

function onMenu(row: DemoFieldRow, value: string) {
  if (value === 'copy') { emit('copy', row); return }
  if (value === 'delete') {
    if (row.locked) return
    delName.value = row.name
  }
}
function confirmRemove(row: DemoFieldRow) {
  delName.value = ''
  emit('remove', row)
}
function closeConfirm() { delName.value = '' }
</script>

<style scoped lang="less">
/* 列宽基线：24 + minmax(120,1fr) + 104 + 76 + 44 + 52 + 56 + [120] + 52 */
.dfc {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  border-radius: 10px;
  background: var(--td-bg-color-secondarycontainer);
}

.dfc-groups { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dfc-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 12px;
  border: 0;
  border-radius: 999px;
  background: var(--td-bg-color-container);
  color: var(--td-text-color-secondary);
  font-size: 13px;
  cursor: pointer;
  &.active { background: var(--td-brand-color); color: #fff; }
}
.dfc-group-count { font-size: 11px; opacity: 0.8; }

.dfc-rules { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--td-text-color-secondary); }
.dfc-rules-label { font-weight: 500; }
.dfc-rules-hint { color: var(--td-text-color-placeholder); }

.dfc-head,
.dfc-row {
  display: grid;
  grid-template-columns: 22px minmax(150px, 1fr) 96px 64px 40px 46px 50px 44px;
  align-items: center;
  gap: 6px;
  &.has-rule { grid-template-columns: 22px minmax(150px, 1fr) 96px 64px 40px 46px 50px 110px 44px; }
}

.dfc-head {
  padding: 0 10px;
  font-size: 12px;
  color: var(--td-text-color-placeholder);
}

.dfc-list { display: flex; flex-direction: column; gap: 8px; }

.dfc-row {
  padding: 8px 10px;
  border: 1px solid var(--td-component-stroke);
  border-radius: 8px;
  background: var(--td-bg-color-container);
  &.is-locked { background: var(--td-bg-color-secondarycontainer); }
  &.is-dragging { opacity: 0.6; }
}

.dfc-drag { color: var(--td-text-color-placeholder); cursor: grab; display: inline-flex; }
.dfc-name { display: flex; align-items: center; gap: 6px; min-width: 0; }
.dfc-ref {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: 0 0 auto;
  padding: 0 6px;
  height: 20px;
  border-radius: 999px;
  background: var(--td-brand-color-1);
  color: var(--td-brand-color-7);
  font-size: 11px;
  white-space: nowrap;
}
.dfc-op { display: flex; align-items: center; justify-content: center; }
.dfc-lock { color: var(--td-text-color-placeholder); display: inline-flex; }
.dfc-empty { padding: 16px; text-align: center; font-size: 12px; color: var(--td-text-color-placeholder); }
</style>
