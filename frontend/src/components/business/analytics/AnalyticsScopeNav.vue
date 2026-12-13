<!--
  左侧视角导航树（第 117-B 轮）。

  形态定版：**192px 固定宽 + 全局总览置顶 + 一级卡片可折叠 + 子分类动态**。

  为什么必须是「动态树」而不是写死的分类列表：
    用户会自己新建分类（如「电话费」）。写死列表的后果是：数据已经进了库，
    左侧却看不到入口，只能靠下拉框凑合 —— 这正是 116.5 轮踩过的坑。
    现在整棵树来自 `GET /analytics/scopes`，后端按分类字典动态构建，
    前端只负责缩进与折叠。
-->
<template>
  <aside class="sn" :data-analytics-scope-nav="activeKey">
    <div class="sn__head">
      <span class="sn__title">分析视角</span>
      <span class="sn__count">{{ flatCount }}</span>
    </div>
    <div class="sn__body" data-analytics-scope-list>
      <template v-for="entry in nodes" :key="entry.node.key">
        <div
          class="sn-row" :class="rowClass(entry)"
          :style="{ paddingLeft: `${8 + entry.depth * 12}px` }"
          :data-scope-key="entry.node.key"
          role="button" tabindex="0"
          :title="rowTitle(entry.node)"
          @click="onSelect(entry.node)"
          @keydown.enter="onSelect(entry.node)"
        >
          <!-- 折叠箭头只在有子节点的卡片上出现；占位宽度固定，标签才能对齐 -->
          <button
            v-if="entry.depth === 1 && (entry.node.children || []).length"
            type="button" class="sn-caret" :class="{ 'is-open': isOpen(entry.node.key) }"
            :data-scope-caret="entry.node.key"
            @click.stop="toggle(entry.node.key)"
          >
            <t-icon name="chevron-right" size="14px" />
          </button>
          <span v-else class="sn-caret sn-caret--ph" />

          <span class="sn-label">{{ entry.node.label }}</span>
          <span class="sn-meta">
            <span class="sn-amount">{{ compact(entry.node.total_amount) }}</span>
            <span class="sn-ratio">{{ ratioText(entry.node.ratio) }}</span>
          </span>
        </div>

        <!-- 二级：子分类 -->
        <template v-if="entry.depth === 1 && isOpen(entry.node.key)">
          <div
            v-for="child in entry.node.children || []" :key="child.key"
            class="sn-row sn-row--child"
            :class="{ 'is-active': child.key === activeKey }"
            :style="{ paddingLeft: `${8 + (entry.depth + 1) * 12}px` }"
            :data-scope-key="child.key"
            role="button" tabindex="0"
            :title="rowTitle(child)"
            @click="onSelect(child)"
            @keydown.enter="onSelect(child)"
          >
            <span class="sn-dot" />
            <span class="sn-label">{{ child.label }}</span>
            <span class="sn-meta">
              <span class="sn-amount">{{ compact(child.total_amount) }}</span>
            </span>
          </div>
        </template>
      </template>

      <div v-if="!nodes.length" class="sn-empty">
        {{ loading ? '正在读取视角…' : '当前知识库暂无发票数据' }}
      </div>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import type { AnalyticsScopeNode } from '@/api/invoice-analytics'

const props = withDefaults(defineProps<{
  nodes: { node: AnalyticsScopeNode; depth: number }[]
  activeKey: string
  loading?: boolean
}>(), {
  loading: false,
})

const emit = defineEmits<{ (e: 'select', key: string): void }>()

/** 展开的一级卡片集合（默认全展开：卡片数量很少，展开后一次点击即可切换）。 */
const open = reactive(new Set<string>())

watch(
  () => props.nodes,
  (list) => {
    for (const e of list) {
      if (e.depth === 1 && (e.node.children || []).length) open.add(e.node.key)
    }
  },
  { immediate: true, deep: false },
)

const flatCount = computed(() => props.nodes.filter((n) => n.depth === 2).length)

function isOpen(key: string): boolean {
  return open.has(key)
}

function toggle(key: string) {
  if (open.has(key)) open.delete(key)
  else open.add(key)
}

function rowClass(entry: { node: AnalyticsScopeNode; depth: number }): string {
  return entry.depth === 0 ? 'sn-row--root' : ''
}

function onSelect(node: AnalyticsScopeNode) {
  emit('select', node.key)
}

function rowTitle(node: AnalyticsScopeNode): string {
  const amount = Number(node.total_amount) || 0
  return `${node.label} · ${node.invoice_count} 张 · ¥${amount.toFixed(2)}`
}

/** 金额紧凑写法：≥1 亿用亿、≥1 万用万，其余两位小数。 */
function compact(v: number): string {
  const n = Number(v) || 0
  if (n >= 1e8) return `${(n / 1e8).toFixed(1)}亿`
  if (n >= 1e4) return `${(n / 1e4).toFixed(1)}万`
  return n.toFixed(0)
}

function ratioText(ratio: number): string {
  const n = Number(ratio) || 0
  return `${(n * 100).toFixed(1)}%`
}
</script>

<style scoped>
.sn {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: var(--td-bg-color-container);
  border-right: 1px solid var(--td-component-stroke);
}
.sn__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 12px 8px;
  flex-shrink: 0;
}
.sn__title { font-size: 12px; font-weight: 500; color: var(--td-text-color-secondary); }
.sn__count {
  font-size: 11px;
  color: var(--td-text-color-placeholder);
  font-variant-numeric: tabular-nums;
}
.sn__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 0 12px;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.sn-row {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 32px;
  padding-right: 10px;
  border: 0;
  border-left: 2px solid transparent;
  background: none;
  cursor: pointer;
  transition: background-color 0.2s, border-color 0.2s;
}
.sn-row:hover { background: var(--td-bg-color-secondarycontainer); }
.sn-row.is-active {
  background: var(--td-brand-color-light);
  border-left-color: var(--td-brand-color);
}
.sn-row.is-active .sn-label { color: var(--td-brand-color); font-weight: 500; }
.sn-row--root .sn-label { font-size: 13px; color: var(--td-text-color-primary); font-weight: 500; }
.sn-caret {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  padding: 0;
  border: 0;
  background: none;
  color: var(--td-text-color-placeholder);
  cursor: pointer;
  transition: transform 0.2s;
}
.sn-caret.is-open { transform: rotate(90deg); }
.sn-caret--ph { cursor: default; }
.sn-dot {
  width: 3px;
  height: 3px;
  flex-shrink: 0;
  margin: 0 6px 0 2px;
  border-radius: 50%;
  background: var(--td-text-color-placeholder);
}
.sn-label {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--td-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sn-meta { display: flex; align-items: baseline; gap: 4px; flex-shrink: 0; }
.sn-amount {
  font-size: 11px;
  color: var(--td-text-color-secondary);
  font-variant-numeric: tabular-nums;
}
.sn-ratio {
  font-size: 10px;
  color: var(--td-text-color-placeholder);
  font-variant-numeric: tabular-nums;
}
.sn-empty {
  padding: 24px 12px;
  font-size: 12px;
  color: var(--td-text-color-placeholder);
  text-align: center;
}
</style>