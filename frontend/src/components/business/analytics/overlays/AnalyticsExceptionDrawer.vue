<!--
  异常核查抽屉（第 117-B 轮）。

  形态定版：**480px 右侧滑出 + 5 个胶囊筛选 + 紧凑行 + 查看处理穿透**。

  为什么把异常表从主屏搬进抽屉：
    旧版异常清单是主屏最底部一张通栏长表，条目多时把整页撑高两屏，
    而它只在「有问题」时才需要看 —— 常态下是纯粹的占位负担。
    现在指标条第 4 格显示「正常 / N 项」，用户想核查才滑出抽屉，
    主屏因此可以专心呈现图表。
-->
<template>
  <StandardDetailDrawer
    :visible="visible" title="数据核查" mode="form" width="480px" :min-width="360"
    hide-footer storage-key="weknora-analytics-exception-drawer-width"
    data-analytics-exception-drawer
    @update:visible="emit('update:visible', $event)"
  >
    <div class="ex">
      <!-- 胶囊筛选（计数为 0 的类型也保留：用户需要确认「确实没有」） -->
      <div class="ex__tabs" data-exception-tabs>
        <button
          v-for="t in tabs" :key="t.key" type="button" class="ex__tab"
          :class="{ 'is-on': active === t.key }" :data-exception-tab="t.key"
          @click="active = t.key"
        >
          {{ t.label }}<span class="ex__tab-count">{{ t.count }}</span>
        </button>
      </div>

      <div v-if="!filtered.length" class="ex__empty" data-exception-empty>
        <t-icon name="check-circle" size="18px" />
        <span>{{ active === 'all' ? '当前视角数据完整，无待处理异常' : '该类型下没有异常记录' }}</span>
      </div>

      <div v-else class="ex__list">
        <article v-for="(item, i) in filtered" :key="`${item.kind}-${item.knowledge_id}-${i}`"
          class="ex__row" :data-exception-row="i">
          <header class="ex__row-head">
            <span class="ex__kind" :class="`is-${item.kind}`">{{ kindLabel(item.kind) }}</span>
            <span class="ex__date">{{ item.date || '—' }}</span>
          </header>
          <p class="ex__title" :title="item.title">{{ item.title || '（无文件名）' }}</p>
          <p class="ex__reason">{{ item.reason || '—' }}</p>
          <footer class="ex__row-foot">
            <!-- 月度突增没有单张票：元信息给「视角 · 月份」，不再显示「未分类 · 无票号」 -->
            <span class="ex__meta">{{ metaText(item) }}</span>
            <t-button size="small" variant="text" data-exception-handle
              @click="emit('handle', item)">{{ isSpike(item) ? '查看当月明细' : '查看处理' }}</t-button>
          </footer>
        </article>
      </div>
    </div>
  </StandardDetailDrawer>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import type { AnalyticsExceptionCounts, AnalyticsExceptionItem } from '@/api/invoice-analytics'
import StandardDetailDrawer from '@/components/business/StandardDetailDrawer.vue'

const props = defineProps<{
  visible: boolean
  exceptions: AnalyticsExceptionItem[]
  counts: AnalyticsExceptionCounts
  /** 当前视角名（月度突增的元信息要写「哪个视角的哪个月」）。 */
  scopeLabel?: string
}>()

const emit = defineEmits<{
  (e: 'update:visible', value: boolean): void
  (e: 'handle', item: AnalyticsExceptionItem): void
}>()

const active = ref('all')

const tabs = computed(() => [
  { key: 'all', label: '全部', count: props.counts?.total || 0 },
  { key: 'extract_failed', label: '提取异常', count: props.counts?.extract_failed || 0 },
  { key: 'duplicate', label: '疑似重复', count: props.counts?.duplicate || 0 },
  { key: 'missing_fields', label: '字段缺失', count: props.counts?.missing_fields || 0 },
  { key: 'monthly_spike', label: '月度突增', count: props.counts?.monthly_spike || 0 },
])

const filtered = computed(() => {
  if (active.value === 'all') return props.exceptions || []
  return (props.exceptions || []).filter((e) => e.kind === active.value)
})

/**
 * 是否是「月度突增」。
 *
 * 它是**期间级**异常：由「某月金额 >= 年内月均 × 1.8」判定出来，
 * 天然没有单张票的 `knowledge_id`。旧版把它和单票异常混在一条渲染路径里，
 * 于是元信息显示「未分类 · 无票号」，点「查看处理」还会去调单文件详情接口
 * 并报「该记录缺少源文件标识」。
 */
function isSpike(item: AnalyticsExceptionItem): boolean {
  return item.kind === 'monthly_spike'
}

/**
 * 行元信息。
 *
 * 单票异常：分类 · 票号（原样保留）。
 * 月度突增：视角名 · 异常月份 —— 这两个信息才能定位「去看哪个月的票」。
 */
function metaText(item: AnalyticsExceptionItem): string {
  if (isSpike(item)) {
    const scope = props.scopeLabel || '当前视角'
    const month = item.date || '异常月份'
    return `${scope} · ${month}`
  }
  return `${item.category || '未分类'} · ${item.invoice_no || '无票号'}`
}

function kindLabel(kind: string): string {
  const map: Record<string, string> = {
    extract_failed: '提取异常',
    duplicate: '疑似重复',
    missing_fields: '字段缺失',
    monthly_spike: '月度突增',
  }
  return map[kind] || kind
}
</script>

<style scoped>
.ex { display: flex; flex-direction: column; gap: 12px; height: 100%; min-height: 0; }
.ex__tabs { display: flex; flex-wrap: wrap; gap: 6px; flex-shrink: 0; }
.ex__tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  font-size: 12px;
  line-height: 20px;
  color: var(--td-text-color-secondary);
  background: var(--td-bg-color-secondarycontainer);
  border: 1px solid transparent;
  border-radius: 4px;
  cursor: pointer;
  transition: color 0.2s, background-color 0.2s, border-color 0.2s;
}
.ex__tab.is-on {
  color: var(--td-brand-color);
  background: var(--td-bg-color-container);
  border-color: var(--td-brand-color);
}
.ex__tab-count {
  font-size: 11px;
  color: var(--td-text-color-placeholder);
  font-variant-numeric: tabular-nums;
}
.ex__empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 48px 0;
  font-size: 12px;
  color: var(--td-text-color-placeholder);
}
.ex__list { display: flex; flex-direction: column; gap: 8px; overflow-y: auto; min-height: 0; }
.ex__row {
  padding: 10px 12px;
  border: 1px solid var(--td-component-stroke);
  border-radius: 6px;
  background: var(--td-bg-color-container);
}
.ex__row-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.ex__kind {
  font-size: 11px;
  line-height: 18px;
  padding: 0 6px;
  border-radius: 3px;
  color: var(--td-text-color-secondary);
  background: var(--td-bg-color-secondarycontainer);
}
.ex__kind.is-extract_failed { color: var(--td-error-color); background: var(--td-error-color-1); }
.ex__kind.is-duplicate { color: var(--td-warning-color); background: var(--td-warning-color-1); }
.ex__kind.is-missing_fields { color: var(--td-warning-color); background: var(--td-warning-color-1); }
.ex__date { font-size: 11px; color: var(--td-text-color-placeholder); font-variant-numeric: tabular-nums; }
.ex__title {
  margin: 6px 0 2px;
  font-size: 12px;
  color: var(--td-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ex__reason { margin: 0; font-size: 12px; color: var(--td-text-color-secondary); }
.ex__row-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 6px;
}
.ex__meta { font-size: 11px; color: var(--td-text-color-placeholder); }
</style>