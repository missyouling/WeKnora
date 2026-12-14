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
    ② 选中「全部」时第二段**留空**：全局下钻靠右侧「分类对比」表点行完成，
       不再放一个「按分类下钻」下拉 —— 它与一级卡片 → 子分类胶囊是同一件事的
       第二种表达，两条路径并存只会让用户犹豫「到底该点哪个」。
    ③ 键一律直接透传后端下发的 `scope_key`，前端不拼 `card:` / `cat:` 前缀 ——
       键的权威在后端（新建分类要立刻可见）。
-->
<template>
  <div class="sv" data-analytics-scope-bar>
    <div class="sv__scroll" data-analytics-scope-list>
      <!-- 一级视角 -->
      <button
        v-for="top in topLevels" :key="top.key" type="button"
        class="sv__pill" :class="{ 'is-on': isTopActive(top) }"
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
        <!--
          「← 返回全局」（第 117-B6 轮）。

          真机问题：用户从「全局总览」点进「通行费发票」再点某个子分类后，
          想回全局只能去点最左边那个胶囊 —— 而它在视觉上属于「一级视角组」，
          读者不认为它承担「返回」职责（更像「另一个同级选项」）。
          这里在二级组最左侧放一个明确的返回入口，位置符合「面包屑回退」的直觉。

          只在**二级组存在时**显示：此时用户一定处于「某个卡片内部」，
          返回全局是他最可能的下一步动作。
        -->
        <button
          type="button" class="sv__back" data-analytics-back-global
          title="返回全局总览"
          @click="emit('select', 'module:all')"
        >
          <span class="sv__back-arrow" aria-hidden="true" />
          返回全局
        </button>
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

/**
 * 非分析卡片（不进视角胶囊）。
 *
 * `历史记录` 是一张**业务操作卡**（上传历史 + 失败重试），它的 `scope_key`
 * 里没有任何可分析数据（实测 invoice_count = 0）。放进分析视角条会造成
 * 两个后果：① 点进去是一屏空图；② 它与「视角」不是同一类概念，混在一起
 * 让一级胶囊的语义变得不可预测。
 */
const NON_ANALYTIC_KEYS = new Set(['history', 'card:invoice-card-history', 'module:history'])

function isAnalyticCard(node: AnalyticsScopeNode): boolean {
  if (NON_ANALYTIC_KEYS.has(node.key)) return false
  if (/历史记录/.test(node.label || '')) return false
  return true
}

/** 一级视角（根的子节点；根自身即「全部」时补在最前）。 */
const topLevels = computed<AnalyticsScopeNode[]>(() => {
  const root = props.root
  if (!root) return []
  // 后端根节点就是 module:all（「全部」），它的 children 才是一级卡片。
  return [root, ...(root.children || []).filter(isAnalyticCard)]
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
 *
 * 第 117-B4 轮：子分类只有 1 个时不渲染第二段。
 * 一个孤零零的胶囊既不能表达「有多个分类可选」，又占掉一行高度；
 * 而点击一级卡片时 `selectScope` 已经直通到那个唯一分类，用户不会停在这一层。
 * 顺序**完全透传后端**（`fleet_categories.sort_order`），前端绝不按金额重排 ——
 * 否则分析页与业务列表页的标签顺序会不一致，用户会觉得「位置跳了」。
 */
const children = computed<AnalyticsScopeNode[]>(() => {
  const top = activeTop.value
  if (!top || top.key === props.root?.key) return []
  const kids = (top.children || []).filter(isAnalyticCard)
  return kids.length > 1 ? kids : []
})

/** 是否需要第二段（仅当有 ≥2 个子分类）。 */
const hasSecond = computed(() => children.value.length > 0)

/**
 * 一级胶囊是否高亮（第 117-B4 轮）。
 *
 * 旧版只判 `top.key === activeKey`。但单子分类卡片被直通到 `cat:xxx` 之后，
 * 一级胶囊会全部灭掉 —— 用户看到「一个都没选中」，不知道自己现在在哪一层。
 * 现在把「当前选中的是某卡片的子分类」也视为该卡片被选中。
 */
function isTopActive(top: AnalyticsScopeNode): boolean {
  if (top.key === props.activeKey) return true
  return (top.children || []).some((c) => c.key === props.activeKey)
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
/*
  「← 返回全局」（第 117-B6 轮）。

  视觉上刻意比子分类胶囊**更轻**：无底色、只在中性灰文字 + 悬停转品牌色。
  理由：它是「回退」而不是「一个可选项」，如果给它和胶囊同等的填充度，
  读者会以为它也是同级筛选条件之一。箭头用 1px 描边旋转 45° 画，
  避免为一个小箭头引入图标组件（固定行高里图标容易撑破行盒）。
*/
.sv__back {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 6px;
  font-size: 12px;
  line-height: 1;
  color: var(--td-text-color-placeholder);
  background: none;
  border: 0;
  border-radius: 4px;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.15s, background-color 0.15s;
}
.sv__back:hover {
  color: var(--td-brand-color);
  background: var(--td-bg-color-secondarycontainer);
}
.sv__back-arrow {
  width: 6px;
  height: 6px;
  border-left: 1px solid currentColor;
  border-bottom: 1px solid currentColor;
  transform: rotate(45deg);
}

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

.sv__empty {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--td-text-color-placeholder);
}
</style>
