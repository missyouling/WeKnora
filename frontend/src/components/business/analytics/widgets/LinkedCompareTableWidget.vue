<!--
  标准积木 ⑥：双向联动数据表（第 117-B2 轮：行内子表 → 480px 明细抽屉）。

  ============================ 本轮改了什么 ============================

  旧形态是「5 列主表 + 行内展开再嵌 5 列子表」。真实问题：
    右侧只有 5/12 宽度（约 620px），主表已用掉 5 列；再嵌一层 5 列子表，
    每列被压到 60~90px，票号与销售方全部截断成「渝A1…」—— 明细等于没给。

  现在：**点行 → 滑出 480px 明细抽屉**（`AnalyticsDrillDrawer`）。
    宽度足够、可关闭、不与主表争空间；主表只保留最关键的 4 列：
      · 分期模式：期间 | 本期 | 同期 | 同比
      · 分类模式：分类 | 本期 | 占比 | 同比
      · 车牌模式：车牌 | 本期 | 次数 | 同比

  保留的三条契约：
    ① 用官方 `t-table`，行高/边框/表头对齐交给组件；
    ② 悬停行与主图双向联动（`hoverIndex` 唯一真相）；
    ③ 合计行作为**最后一行数据**而不是 footer 插槽（footer 与列宽对不齐）。
-->
<template>
  <div class="lt" data-linked-compare-table>
    <t-table
      :data="displayRows"
      :columns="columns"
      row-key="rowKey"
      size="small"
      hover
      :bordered="false"
      :resizable="false"
      :row-class-name="rowClassName"
      :on-row-mouseenter="onRowEnter"
      :on-row-mouseleave="onRowLeave"
      :on-row-click="onRowClick"
    >
      <template #current="{ row }">
        <span class="lt-num">{{ row.current }}</span>
      </template>
      <template #previous="{ row }">
        <span class="lt-num">{{ row.previous }}</span>
      </template>
      <template #ratio="{ row }">
        <span class="lt-num">{{ row.ratio }}</span>
      </template>
      <template #count="{ row }">
        <span class="lt-num">{{ row.count }}</span>
      </template>
      <template #yoy="{ row }">
        <span class="lt-num" :class="growthClass(row.raw?.yoy_pct)">{{ row.yoy }}</span>
      </template>
    </t-table>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { AnalyticsTableRow } from '@/api/invoice-analytics'

type TableMode = 'period' | 'category' | 'dimension_matrix'

const props = withDefaults(defineProps<{
  data: { table_rows?: AnalyticsTableRow[]; table_total?: AnalyticsTableRow | null }
  mode?: TableMode
  /** 主图传来的高亮行下标（-1 表示无）。 */
  hoverIndex?: number
  /** 维度名（车牌模式时列名显示「车牌」而不是「期间」）。 */
  dimension?: string
}>(), {
  mode: 'period',
  hoverIndex: -1,
  dimension: '',
})

const emit = defineEmits<{
  (e: 'hover', index: number): void
  (e: 'leave'): void
  /** 点行：分类模式切视角，其余模式打开明细抽屉。 */
  (e: 'open-row', row: AnalyticsTableRow): void
}>()

interface DisplayRow {
  rowKey: string
  label: string
  current: string
  previous: string
  ratio: string
  count: string
  yoy: string
  isTotal: boolean
  raw: AnalyticsTableRow
}

/** 金额千分位。 */
function money(v: unknown): string {
  const n = Number(v)
  if (!Number.isFinite(n)) return '--'
  return n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/** 同比：缺失显示 `--`（基数为 0 时后端返回 null，不能当 0%）。 */
function growthText(v: unknown): string {
  if (v === null || v === undefined) return '--'
  const n = Number(v)
  if (!Number.isFinite(n)) return '--'
  return `${n > 0 ? '+' : ''}${n.toFixed(1)}%`
}

function growthClass(v: unknown): string {
  if (v === null || v === undefined) return 'is-flat'
  const n = Number(v)
  if (!Number.isFinite(n)) return 'is-flat'
  return n > 0 ? 'is-up' : n < 0 ? 'is-down' : 'is-flat'
}

/** 首列名：分类模式「分类」、车牌维度「车牌」、其余「期间」。 */
const firstColTitle = computed(() => {
  if (props.mode === 'category') return '分类'
  if (props.dimension && props.dimension !== 'category') return '车牌'
  return '期间'
})

/**
 * 4 列定版（不含首列）。
 *
 * 为什么是 4 列而不是 7 列：右侧只有约 620px，7 列时每列 80px，
 * 「1,234,567.89」会被截成「1,234…」，读者反而读不出金额。
 * 删掉的「增减」「环比」在明细抽屉与导出表里都有。
 */
const columns = computed(() => {
  if (props.mode === 'category') {
    return [
      { colKey: 'label', title: firstColTitle.value, minWidth: 120, ellipsis: true },
      { colKey: 'current', title: '本期', align: 'right' as const, width: 128 },
      { colKey: 'ratio', title: '占比', align: 'right' as const, width: 72 },
      { colKey: 'yoy', title: '同比', align: 'right' as const, width: 78 },
    ]
  }
  const isPlate = firstColTitle.value === '车牌'
  return [
    { colKey: 'label', title: firstColTitle.value, minWidth: 96, ellipsis: true },
    { colKey: 'current', title: '本期', align: 'right' as const, width: 124 },
    isPlate
      ? { colKey: 'count', title: '次数', align: 'right' as const, width: 64 }
      : { colKey: 'previous', title: '同期', align: 'right' as const, width: 118 },
    { colKey: 'yoy', title: '同比', align: 'right' as const, width: 78 },
  ]
})

/** 合计金额（分类模式下用来算占比）。 */
const totalAmount = computed(() => {
  const t = props.data.table_total
  const rows = props.data.table_rows || []
  const base = Number(t?.current)
  if (Number.isFinite(base) && base > 0) return base
  return rows.reduce((s, r) => s + (Number(r.current) || 0), 0)
})

/** 表格行（数据行 + 合计行）。 */
const displayRows = computed<DisplayRow[]>(() => {
  const out: DisplayRow[] = []
  const rows = props.data.table_rows || []
  for (const r of rows) {
    const cur = Number(r.current) || 0
    out.push({
      rowKey: r.row_key || r.label,
      label: r.label,
      current: money(r.current),
      previous: money(r.previous),
      ratio: totalAmount.value > 0 ? `${((cur / totalAmount.value) * 100).toFixed(1)}%` : '--',
      count: String(r.count ?? 0),
      yoy: growthText(r.yoy_pct),
      isTotal: false,
      raw: r,
    })
  }
  const t = props.data.table_total
  if (t) {
    out.push({
      rowKey: '__total__',
      label: props.mode === 'category' ? '合计' : `合计（${rows.length} 期）`,
      current: money(t.current),
      previous: money(t.previous),
      ratio: '100.0%',
      count: String(t.count ?? 0),
      yoy: growthText(t.yoy_pct),
      isTotal: true,
      raw: t,
    })
  }
  return out
})

function rowClassName({ row }: { row: DisplayRow }): string {
  const classes: string[] = []
  if (row.isTotal) classes.push('lt-total-row')
  const idx = displayRows.value.findIndex((r) => r.rowKey === row.rowKey)
  if (idx >= 0 && idx === props.hoverIndex) classes.push('lt-hover-row')
  return classes.join(' ')
}

function onRowEnter(ctx: { row: DisplayRow; index: number }) {
  if (ctx?.row?.isTotal) return
  emit('hover', ctx.index)
}

function onRowLeave() {
  emit('leave')
}

function onRowClick(ctx: { row: DisplayRow }) {
  const row = ctx?.row
  if (!row || row.isTotal) return
  // 分类模式：点行切到该分类视角（不展开）；其余模式：打开明细抽屉。
  emit('open-row', row.raw)
}
</script>

<style scoped>
.lt {
  height: 100%;
  min-height: 0;
  overflow: auto;
}
.lt-num { font-variant-numeric: tabular-nums; }
.lt-num.is-up { color: var(--td-brand-color); }
.lt-num.is-down { color: var(--td-text-color-secondary); }
.lt-num.is-flat { color: var(--td-text-color-placeholder); }

/* 紧凑行高 34px + 表头吸顶（表体独立滚动时表头不跟着滚走） */
:deep(.t-table) { background: transparent; }
:deep(.t-table__th-cell-inner) {
  font-size: 12px;
  font-weight: 500;
  color: var(--td-text-color-secondary);
}
:deep(.t-table__content) { background: transparent; }
:deep(.t-table thead) { position: sticky; top: 0; z-index: 2; }
:deep(.t-table thead th) { background: var(--td-bg-color-container); }
:deep(.t-table__body tr) { height: 34px; }
:deep(.t-table td) {
  height: 34px;
  padding-top: 0;
  padding-bottom: 0;
  font-size: 12px;
  color: var(--td-text-color-primary);
}
:deep(.t-table__body tr) { cursor: pointer; }
:deep(.lt-total-row) {
  font-weight: 600;
  background: var(--td-bg-color-secondarycontainer);
}
:deep(.lt-hover-row) { background: var(--td-brand-color-light); }
</style>
