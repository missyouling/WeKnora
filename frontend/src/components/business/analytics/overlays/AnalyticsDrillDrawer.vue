<!--
  明细抽屉（第 117-B2 轮，取代联动表的行内子表）。

  ============================ 为什么必须独立成抽屉 ============================

  联动表在 7:5 布局里只有 5/12 宽（约 620px）。旧版在行内再嵌一张 5 列子表：
    票号 150 + 日期 110 + 销售方 + 金额 140 + 操作 96 —— 可用宽度不足，
    销售方列被压到 40px，票号截成「INV-2…」，读者拿不到任何可用信息。

  抽屉 480px 的取舍：比表格宽，但窄于「看板级」宽度 —— 它是**证据层**，
  不是第二个工作台；打开时右侧主画布仍可见，用户能对照着看。

  三条契约：
    ① 只读、懒加载：打开才请求（`ensureDrill` 有缓存，二次打开零请求）；
    ② 行可点「查看详情」直达发票详情抽屉（业务穿透仍由页面层处理）；
    ③ 空态说明「为什么没有」，而不是干巴巴的「暂无数据」。
-->
<template>
  <StandardDetailDrawer
    :visible="visible" :title="header" mode="form" width="480px" :min-width="360"
    hide-footer storage-key="weknora-analytics-drill-drawer-width"
    data-analytics-drill-drawer
    @update:visible="emit('update:visible', $event)"
  >
    <div class="dd" data-analytics-drill-body>
      <div class="dd__meta">
        <span class="dd__label">{{ row?.label || '—' }}</span>
        <span v-if="countText" class="dd__count" data-drill-count>{{ countText }}</span>
        <span v-if="amountText" class="dd__amount" data-drill-amount>{{ amountText }}</span>
      </div>

      <div v-if="loading" class="dd__state" data-drill-loading>
        <t-loading size="small" />
        <span>正在读取该范围的原始票据…</span>
      </div>

      <div v-else-if="!records.length" class="dd__state" data-drill-empty>
        <t-icon name="file" size="18px" />
        <span>该范围内没有可展开的票据</span>
      </div>

      <div v-else class="dd__list">
        <article
          v-for="(rec, i) in records" :key="rec.knowledge_id || i"
          class="dd__row" :data-drill-row="i"
        >
          <div class="dd__row-main">
            <span class="dd__row-title" :title="rec.title">{{ rec.title || '（无文件名）' }}</span>
            <span class="dd__row-amount">{{ money(rec.total_amount) }}</span>
          </div>
          <div class="dd__row-meta">
            <span class="dd__row-no">{{ rec.invoice_no || '无票号' }}</span>
            <span class="dd__row-dot">·</span>
            <span class="dd__row-date">{{ rec.invoice_date || '无日期' }}</span>
            <span class="dd__row-dot">·</span>
            <span class="dd__row-seller" :title="rec.seller_name">
              {{ rec.seller_short || rec.seller_name || '未知销售方' }}
            </span>
          </div>
          <div class="dd__row-foot">
            <span class="dd__row-cat">{{ rec.category || '未分类' }}</span>
            <t-button
              size="small" variant="text" :data-drill-detail="i"
              @click="emit('open-detail', rec)"
            >查看详情</t-button>
          </div>
        </article>
      </div>
    </div>
  </StandardDetailDrawer>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { AnalyticsDrillRecord, AnalyticsTableRow } from '@/api/invoice-analytics'
import StandardDetailDrawer from '@/components/business/StandardDetailDrawer.vue'

const props = withDefaults(defineProps<{
  visible: boolean
  /** 触发抽屉的表格行（决定标题与金额摘要）。 */
  row?: AnalyticsTableRow | null
  records?: AnalyticsDrillRecord[]
  loading?: boolean
}>(), {
  row: null,
  records: () => [],
  loading: false,
})

const emit = defineEmits<{
  (e: 'update:visible', value: boolean): void
  (e: 'open-detail', record: AnalyticsDrillRecord): void
}>()

const header = computed(() => {
  const label = props.row?.label
  return label ? `${label} 明细` : '票据明细'
})

const countText = computed(() =>
  props.loading ? '' : `${props.records.length} 张`,
)

const amountText = computed(() => {
  const cur = Number(props.row?.current)
  if (!Number.isFinite(cur) || cur <= 0) return ''
  return `合计 ${money(cur)}`
})

function money(v: unknown): string {
  const n = Number(v)
  if (!Number.isFinite(n)) return '--'
  return `¥${n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`
}
</script>

<style scoped>
.dd { display: flex; flex-direction: column; gap: 12px; height: 100%; min-height: 0; }

.dd__meta {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--td-component-stroke);
  flex-shrink: 0;
}
.dd__label { font-size: 14px; font-weight: 500; color: var(--td-text-color-primary); }
.dd__count {
  font-size: 12px;
  color: var(--td-text-color-placeholder);
  font-variant-numeric: tabular-nums;
}
.dd__amount {
  margin-left: auto;
  font-size: 12px;
  color: var(--td-text-color-secondary);
  font-variant-numeric: tabular-nums;
}

.dd__state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 48px 0;
  font-size: 12px;
  color: var(--td-text-color-placeholder);
}

.dd__list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow-y: auto;
  min-height: 0;
}

/* 紧凑明细行：标题 + 金额同行，元信息一行，操作右下 */
.dd__row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border: 1px solid var(--td-component-stroke);
  border-radius: 6px;
  background: var(--td-bg-color-container);
}
.dd__row-main {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.dd__row-title {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: var(--td-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dd__row-amount {
  flex-shrink: 0;
  font-size: 13px;
  font-weight: 500;
  color: var(--td-text-color-primary);
  font-variant-numeric: tabular-nums;
}
.dd__row-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 11px;
  color: var(--td-text-color-placeholder);
  font-variant-numeric: tabular-nums;
}
.dd__row-no { flex-shrink: 0; }
.dd__row-date { flex-shrink: 0; }
.dd__row-dot { flex-shrink: 0; opacity: 0.6; }
.dd__row-seller {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dd__row-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.dd__row-cat {
  font-size: 11px;
  line-height: 18px;
  padding: 0 6px;
  border-radius: 3px;
  color: var(--td-text-color-secondary);
  background: var(--td-bg-color-secondarycontainer);
}
</style>
