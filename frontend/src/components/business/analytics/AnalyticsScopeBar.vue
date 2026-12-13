<!--
  水平视角胶囊条（第 117-B2 轮，取代原 192px 左侧竖栏）。

  ============================ 为什么废掉左侧竖栏 ============================

  竖栏把「视角」和「内容」切成两个世界：画布被永久吃掉 192px，而「视角」
  本质是**范围筛选**，属于控制层，不是导航层 —— 发票页自己的分类胶囊
  （`.invoice-subview-bar`）就一直是水平的，分析页再竖一个，同页出现两套语言。

  形态定版：**一级视角胶囊 | 1px 竖线 | 该卡子分类胶囊（横向滚动，绝不折行）**。

  三条硬约束：
    ① 高度恒 32px、单行：`overflow-x:auto` + `flex-wrap:nowrap`，
       子分类再多也只横向滚动，不把控制头撑成两行（否则首屏被吃掉）。
    ② 选中「全部」时右侧不是子分类，而是一个紧凑的分类下钻下拉
       （`clearable:false`：视角是分析前提，允许清空会出现「无视角但图还在」）。
    ③ 键一律直接透传后端下发的 `scope_key`，前端不拼 `card:` / `cat:` 前缀 ——
       键的权威在后端（新建分类要立刻可见）。
-->
<template>
  <div class="sv" data-analytics-scope-bar>
    <div class="sv__scroll" data-analytics-scope-list>
      <!-- 一级视角 -->
      <button
        v-for="top in topLevels" :key="top.key" type="button"
        class="sv__pill" :class="{ 'is-on': top.key === activeKey }"
        :data-scope-key="top.key" :title="topTitle(top)"
        @click="emit('select', top.key)"
      >
        {{ top.label }}
        <span v-if="showAmount" class="sv__pill-amount">{{ compact(top.total_amount) }}</span>
      </button>

      <!-- 分隔线：只在有第二段时出现 -->
      <span v-if="hasSecond" class="sv__divider" aria-hidden="true" />

      <!-- 第二段：子分类胶囊（选中一级卡片时） -->
      <template v-if="children.length">
        <button
          v-for="child in children" :key="child.key" type="button"
          class="sv__chip" :class="{ 'is-on': child.key === activeKey }"
          :data-scope-key="child.key" :title="childTitle(child)"
          @click="emit('select', child.key)"
        >
          {{ child.label }}
        </button>
      </template>

      <!-- 空态：视角树还没回来时给一句说明，而不是一条空条 -->
      <span v-if="!topLevels.length" class="sv__empty">
        {{ loading ? '正在读取视角…' : '当前知识库暂无发票数据' }}
      </span>

      <!-- 第二段：分类下钻下拉（选中「全部」时） -->
      <t-select
        v-else-if="hasSecond" :value="drillValue" :options="drillOptions"
        size="small" class="sv__drill" :clearable="false"
        placeholder="按分类下钻" data-analytics-scope-drill
        @change="onDrill"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { AnalyticsScopeNode } from '@/api/invoice-analytics'

const props = withDefaults(defineProps<{
  /** 视角树根节点（后端 `scopes[0]`）。 */
  root: AnalyticsScopeNode | null
  activeKey: string
  loading?: boolean
  /** 一级胶囊上是否带金额（窄屏关闭，保证胶囊不被数字撑宽）。 */
  showAmount?: boolean
}>(), {
  loading: false,
  showAmount: true,
})

const emit = defineEmits<{ (e: 'select', key: string): void }>()

/** 一级视角（根的子节点；根自身即「全部」时补在最前）。 */
const topLevels = computed<AnalyticsScopeNode[]>(() => {
  const root = props.root
  if (!root) return []
  // 后端根节点就是 module:all（「全部」），它的 children 才是一级卡片。
  return [root, ...(root.children || [])]
})

/** 当前选中的一级卡片（决定第二段展示子分类还是下钻下拉）。 */
const activeTop = computed<AnalyticsScopeNode | null>(() => {
  const key = props.activeKey
  const hit = topLevels.value.find((n) => n.key === key)
  if (hit) return hit
  // 选中的是某个子分类：把它的父级卡片找出来，让第二段继续显示兄弟分类。
  for (const top of topLevels.value) {
    if ((top.children || []).some((c) => c.key === key)) return top
  }
  return null
})

/**
 * 第二段的子分类。
 *
 * 关键：根节点（`module:all`）的 children **就是一级卡片**，已经在第一段渲染过了，
 * 不能再当子分类渲染一遍（否则「全部」视角下会出现两排一模一样的胶囊）。
 * 因此根节点的第二段一律为空，改用分类下钻下拉。
 */
const children = computed<AnalyticsScopeNode[]>(() => {
  const top = activeTop.value
  if (!top || top.key === props.root?.key) return []
  return top.children || []
})

/** 是否需要第二段（有子分类，或选中「全部」需要下钻入口）。 */
const hasSecond = computed(() => {
  if (children.value.length) return true
  return props.activeKey === (props.root?.key || 'module:all')
})

/** 下钻下拉的选项：全部一级卡片下的全部分类（扁平，按卡片分组标签）。 */
const drillOptions = computed(() => {
  const out: { label: string; value: string }[] = []
  for (const top of topLevels.value) {
    for (const child of top.children || []) {
      out.push({ label: `${top.label} · ${child.label}`, value: child.key })
    }
  }
  return out
})

/** 下拉当前值：选中「全部」时为空（不显示具体分类）。 */
const drillValue = computed(() =>
  children.value.some((c) => c.key === props.activeKey) ? props.activeKey : undefined,
)

function onDrill(v: any) {
  const key = String(v || '')
  if (key) emit('select', key)
}

/** 金额紧凑写法：≥1 亿用亿、≥1 万用万，其余整数。 */
function compact(v: number): string {
  const n = Number(v) || 0
  if (n >= 1e8) return `${(n / 1e8).toFixed(1)}亿`
  if (n >= 1e4) return `${(n / 1e4).toFixed(1)}万`
  return n.toFixed(0)
}

function topTitle(node: AnalyticsScopeNode): string {
  const amount = Number(node.total_amount) || 0
  return `${node.label} · ${node.invoice_count} 张 · ¥${amount.toFixed(2)}`
}

function childTitle(node: AnalyticsScopeNode): string {
  return topTitle(node)
}
</script>

<style scoped>
.sv {
  display: flex;
  align-items: center;
  height: 32px;
  min-height: 32px;
  min-width: 0;
  overflow: hidden;
}

/* 单行横向滚动：绝不折行撑高控制头 */
.sv__scroll {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  height: 100%;
  overflow-x: auto;
  overflow-y: hidden;
  flex-wrap: nowrap;
  scrollbar-width: thin;
}
.sv__scroll::-webkit-scrollbar { height: 3px; }
.sv__scroll::-webkit-scrollbar-thumb {
  background: var(--td-component-stroke);
  border-radius: 2px;
}

/* 一级视角：方块胶囊，与发票页分类标签同款视觉语言 */
.sv__pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  height: 26px;
  padding: 0 10px;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  color: var(--td-text-color-primary);
  background: var(--td-bg-color-container);
  border: 1px solid var(--td-component-stroke);
  border-radius: 4px;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.15s, border-color 0.15s, background-color 0.15s;
}
.sv__pill:hover { border-color: var(--td-brand-color-3); color: var(--td-brand-color); }
.sv__pill.is-on {
  color: var(--td-brand-color);
  background: var(--td-brand-color-light);
  border-color: var(--td-brand-color);
}
.sv__pill-amount {
  font-size: 11px;
  font-weight: 400;
  color: var(--td-text-color-placeholder);
  font-variant-numeric: tabular-nums;
}
.sv__pill.is-on .sv__pill-amount { color: var(--td-brand-color); opacity: 0.75; }

/* 1px 竖线：第二段的起点 */
.sv__divider {
  flex-shrink: 0;
  width: 1px;
  height: 14px;
  margin: 0 2px;
  background: var(--td-component-stroke);
}

/* 子分类胶囊：比一级更轻（无金额、浅底），保持层级差 */
.sv__chip {
  flex-shrink: 0;
  height: 24px;
  padding: 0 9px;
  font-size: 12px;
  line-height: 1;
  color: var(--td-text-color-secondary);
  background: var(--td-bg-color-secondarycontainer);
  border: 1px solid transparent;
  border-radius: 4px;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.15s, border-color 0.15s, background-color 0.15s;
}
.sv__chip:hover { color: var(--td-brand-color); }
.sv__chip.is-on {
  color: var(--td-brand-color);
  background: var(--td-bg-color-container);
  border-color: var(--td-brand-color);
}

.sv__drill { flex-shrink: 0; width: 168px; }
.sv__empty {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--td-text-color-placeholder);
}
</style>
