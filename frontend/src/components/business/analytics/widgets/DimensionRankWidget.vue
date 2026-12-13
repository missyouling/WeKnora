<!--
  标准积木 ④：维度横向细进度排行（第 117-B 轮）。

  形态定版：**序号 + 名称 + 金额 + 细进度条 + 占比 + 同比**，行可点击下钻。

  为什么用 DOM 而不是再画一张条形图：
    这张表和右侧的联动表在同一个视觉层级，如果也是一张 ECharts，
    屏幕会出现两张同等大小的图互相争夺注意力。排行用 DOM 画细进度条
    （2px 高、品牌色、底槽中性），既省高度又能直接写「占比 / 同比」文本，
    信息密度高于任何条形图。
-->
<template>
  <div class="dr-widget" data-dimension-rank>
    <div v-if="cr5 !== null" class="dr-caption" data-dimension-rank-cr5>
      前 5 名集中度 <b>{{ cr5.toFixed(1) }}%</b>
    </div>
    <div class="dr-list" data-dimension-rank-list>
      <button
        v-for="(item, i) in items" :key="`${item.name}-${i}`" type="button"
        class="dr-row" :data-dimension-rank-row="i"
        :title="`${item.name} · ${item.count} 张 · 占比 ${fmtPct(item.ratio)}`"
        @click="emit('select', i)"
      >
        <span class="dr-rank">{{ i + 1 }}</span>
        <span class="dr-main">
          <span class="dr-head">
            <span class="dr-name">{{ item.label || item.name }}</span>
            <span class="dr-amount">{{ fmtMoney(item.amount) }}</span>
          </span>
          <span class="dr-track">
            <span class="dr-fill" :style="{ width: barWidth(item.ratio) }" />
          </span>
          <span class="dr-meta">
            <span>占比 {{ fmtPct(item.ratio) }}</span>
            <span>{{ item.count }} 张</span>
            <span v-if="item.yoy_pct !== null && item.yoy_pct !== undefined" class="dr-yoy">
              同比 {{ fmtGrowth(item.yoy_pct) }}
            </span>
          </span>
        </span>
      </button>
      <div v-if="!items.length" class="dr-empty">当前视角没有可排行的维度数据</div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { AnalyticsRankItem } from '@/api/invoice-analytics'

const props = defineProps<{
  data: { rank_items?: AnalyticsRankItem[]; cr5_ratio?: number | null }
}>()

const emit = defineEmits<{ (e: 'select', index: number): void }>()

const items = computed<AnalyticsRankItem[]>(() => props.data.rank_items || [])
const cr5 = computed<number | null>(() => {
  const v = props.data.cr5_ratio
  return v === null || v === undefined ? null : Number(v)
})

/** 进度条宽度按占比截断到 100%（后端 ratio 已是 0~100）。 */
function barWidth(ratio: number): string {
  const v = Number(ratio) || 0
  return `${Math.max(0, Math.min(100, v))}%`
}

function fmtPct(v: number): string {
  const n = Number(v)
  return Number.isFinite(n) ? `${n.toFixed(1)}%` : '--'
}

function fmtMoney(v: number): string {
  const n = Number(v)
  if (!Number.isFinite(n)) return '--'
  return n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

function fmtGrowth(v: number): string {
  const n = Number(v)
  if (!Number.isFinite(n)) return '--'
  return `${n > 0 ? '+' : ''}${n.toFixed(1)}%`
}
</script>

<style scoped>
.dr-widget { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.dr-caption {
  flex-shrink: 0;
  padding-bottom: 8px;
  font-size: 11px;
  color: var(--td-text-color-placeholder);
}
.dr-caption b { font-weight: 500; color: var(--td-text-color-secondary); }
.dr-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0 -4px;
}
.dr-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  width: 100%;
  padding: 6px 4px;
  background: none;
  border: 0;
  border-radius: 4px;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.2s;
}
.dr-row:hover { background: var(--td-bg-color-secondarycontainer); }
.dr-rank {
  flex-shrink: 0;
  width: 16px;
  padding-top: 1px;
  font-size: 11px;
  color: var(--td-text-color-placeholder);
  font-variant-numeric: tabular-nums;
}
.dr-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.dr-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.dr-name {
  font-size: 12px;
  color: var(--td-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dr-amount {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--td-text-color-primary);
  font-variant-numeric: tabular-nums;
}
.dr-track {
  display: block;
  height: 2px;
  border-radius: 1px;
  background: var(--td-component-stroke);
  overflow: hidden;
}
.dr-fill { display: block; height: 100%; background: var(--td-brand-color); border-radius: 1px; }
.dr-meta {
  display: flex;
  gap: 12px;
  font-size: 11px;
  color: var(--td-text-color-placeholder);
  font-variant-numeric: tabular-nums;
}
.dr-yoy { color: var(--td-text-color-placeholder); }
.dr-empty {
  padding: 24px 0;
  text-align: center;
  font-size: 12px;
  color: var(--td-text-color-placeholder);
}
</style>