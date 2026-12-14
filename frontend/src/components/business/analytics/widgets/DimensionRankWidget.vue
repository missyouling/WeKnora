<!--
  标准积木 ④：维度排行（第 117-B 轮建立，第 117-B2 轮压成单行）。

  形态定版：**序号 + 名称 + 金额 + 占比 同一行（28px），2px 进度条压在行底**。

  为什么用 DOM 而不是再画一张条形图：
    这张表和联动表在同一视觉层级，如果也是一张 ECharts，屏幕会出现两张
    同等大小的图互相争夺注意力。排行用 DOM 画细进度条（2px、品牌色、
    中性底槽），既省高度又能直接写「占比」文本，信息密度高于任何条形图。

  本轮为什么把三行压成一行：
    上一版每行是「名称+金额 / 进度条 / 占比+张数+同比」三行 ≈ 52px，
    5 行就吃掉 260px，而辅助卡内画布只有 190px —— 必然出现内部滚动条。
    现在单行 28px + 行底进度条：5 行 = 140px，刚好装下且留白均匀。
-->
<template>
  <div class="dr-widget" data-dimension-rank>
    <div class="dr-list" data-dimension-rank-list>
      <button
        v-for="(item, i) in items" :key="`${item.name}-${i}`" type="button"
        class="dr-row" :data-dimension-rank-row="i"
        :title="`${item.name} · ${item.count} 张 · 占比 ${fmtPct(item.ratio)}`"
        @click="emit('select', i)"
      >
        <span class="dr-rank">{{ i + 1 }}</span>
        <span class="dr-name">{{ displayName(item) }}</span>
        <span class="dr-amount">{{ fmtMoney(item.amount) }}</span>
        <span class="dr-ratio">{{ fmtPct(item.ratio) }}</span>
        <!-- 进度条压在行底：不占额外高度，但仍能一眼看出份额差 -->
        <span class="dr-track">
          <span class="dr-fill" :style="{ width: barWidth(item.ratio) }" />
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
  data: { rank_items?: AnalyticsRankItem[] }
}>()

const emit = defineEmits<{ (e: 'select', index: number): void }>()

const items = computed<AnalyticsRankItem[]>(() => props.data.rank_items || [])

/**
 * 重名消歧（第 117-B3 轮）。
 *
 * 真实问题：油费发票的供应商排行里出现两行「中石油」—— 它们其实是
 * 「中石油重庆分公司」与「中石油四川分公司」，后端 `seller_short` 把
 * 地区后缀截掉了。看起来像重复脏数据，用户无法区分也无法判断该点哪个。
 *
 * 处理：先统计简称出现次数；重复的那些**回退到完整名称**（`item.name`）。
 * 不在这里做「智能截断」或加序号 —— 那会制造出并不存在的公司名。
 */
const nameCount = computed(() => {
  const map = new Map<string, number>()
  for (const it of items.value) {
    const label = it.label || it.name
    map.set(label, (map.get(label) || 0) + 1)
  }
  return map
})

/** 行显示名：重名时用完整名称，否则用后端给的简称。 */
function displayName(item: AnalyticsRankItem): string {
  const label = item.label || item.name
  const dup = (nameCount.value.get(label) || 0) > 1
  return dup ? (item.name || label) : label
}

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
</script>

<style scoped>
.dr-widget { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.dr-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  margin: 0 -4px;
}

/* 单行 28px：序号 / 名称 / 金额 / 占比；进度条绝对定位在行底 */
.dr-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 28px;
  min-height: 28px;
  padding: 0 4px;
  background: none;
  border: 0;
  border-radius: 4px;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.15s;
}
.dr-row:hover { background: var(--td-bg-color-secondarycontainer); }

.dr-rank {
  flex-shrink: 0;
  width: 14px;
  font-size: 11px;
  color: var(--td-text-color-placeholder);
  font-variant-numeric: tabular-nums;
}
.dr-name {
  flex: 1;
  min-width: 0;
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
.dr-ratio {
  flex-shrink: 0;
  width: 44px;
  text-align: right;
  font-size: 11px;
  color: var(--td-text-color-placeholder);
  font-variant-numeric: tabular-nums;
}

.dr-track {
  position: absolute;
  left: 4px;
  right: 4px;
  bottom: 1px;
  height: 2px;
  border-radius: 1px;
  background: var(--td-component-stroke);
  overflow: hidden;
}
.dr-fill {
  display: block;
  height: 100%;
  background: var(--td-brand-color);
  border-radius: 1px;
}

.dr-empty {
  padding: 24px 0;
  text-align: center;
  font-size: 12px;
  color: var(--td-text-color-placeholder);
}
</style>
