<!--
  标准积木 ⑥：双向联动对比表（第 117-B 轮）。

  形态定版：**分期对比表 + 行悬停与主图互相高亮 + 行内懒加载展开原始票据**。

  三条设计决定：
    ① 用官方 `t-table`（不手搓网格）：行高、边框、表头对齐交给组件，
       二开只负责哪些列显示、展开行里放什么。
    ② 展开态由外部状态**完全受控**（`expandedRowKeys` 由父级给），
       因此「点击图表柱体 → 表格自动展开对应行」和「点击表格行」
       走的是同一条路径，不会出现两套互相打架的展开逻辑。
    ③ 合计行作为**最后一行数据**而不是 footer 插槽：footer 与列宽
       对不齐（需要手动补偿像素），而数据分析里「合计」必须与上面每一列
       严格对齐，否则读者会怀疑数字算错了。
-->
<template>
  <div class="lt-widget" data-linked-compare-table>
    <t-table
      :data="displayRows"
      :columns="columns"
      row-key="rowKey"
      size="small"
      hover
      :bordered="false"
      :resizable="false"
      :expanded-row-keys="expandedKeys"
      :expand-icon="false"
      :row-class-name="rowClassName"
      :on-row-mouseenter="onRowEnter"
      :on-row-mouseleave="onRowLeave"
      :on-row-click="onRowClick"
    >
      <template #yoy="{ row }">
        <span class="lt-num" :class="growthClass(row.raw?.yoy_pct)">{{ row.yoy }}</span>
      </template>
      <template #mom="{ row }">
        <span class="lt-num" :class="growthClass(row.raw?.mom_pct)">{{ row.mom }}</span>
      </template>
      <template #op="{ row }">
        <t-button
          v-if="!row.isTotal"
          size="small"
          variant="text"
          :data-linked-expand="row.rowKey"
          @click.stop="emit('toggle', row.raw)"
        >{{ expandedKeys.includes(row.rowKey) ? '收起' : '明细' }}</t-button>
        <span v-else class="lt-muted">—</span>
      </template>
      <template #expandedRow="{ row }">
        <div class="lt-drill" :data-linked-drill="row.rowKey">
          <div v-if="drillLoading" class="lt-drill__state">正在读取该行原始票据…</div>
          <div v-else-if="!drillRecords.length" class="lt-drill__state">该期间内没有可展开的票据</div>
          <t-table
            v-else
            :data="drillRows"
            :columns="drillColumns"
            row-key="knowledge_id"
            size="small"
            :bordered="false"
          >
            <template #detail="{ row: drow }">
              <t-button size="small" variant="text" data-linked-detail @click.stop="emit('open-detail', drow.raw)">
                查看详情
              </t-button>
            </template>
          </t-table>
        </div>
      </template>
    </t-table>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type {
  AnalyticsDrillRecord,
  AnalyticsTableRow,
} from '@/api/invoice-analytics'

type TableMode = 'period' | 'category' | 'dimension_matrix'

const props = withDefaults(defineProps<{
  data: { table_rows?: AnalyticsTableRow[]; table_total?: AnalyticsTableRow | null }
  mode?: TableMode
  /** 主图/其它积木传来的高亮行下标（-1 表示无）。 */
  hoverIndex?: number
  /** 当前展开行（受控）。 */
  expandedRowKey?: string
  drillRecords?: AnalyticsDrillRecord[]
  drillLoading?: boolean
}>(), {
  mode: 'period',
  hoverIndex: -1,
  expandedRowKey: '',
  drillRecords: () => [],
  drillLoading: false,
})

const emit = defineEmits<{
  (e: 'hover', index: number): void
  (e: 'leave'): void
  (e: 'toggle', row: AnalyticsTableRow): void
  (e: 'select', row: AnalyticsTableRow): void
  (e: 'open-detail', record: AnalyticsDrillRecord): void
}>()

interface DisplayRow {
  rowKey: string
  label: string
  current: string
  previous: string
  diff: string
  yoy: string
  mom: string
  count: string
  isTotal: boolean
  raw: AnalyticsTableRow
}

/** 金额千分位。 */
function money(v: unknown): string {
  const n = Number(v)
  if (!Number.isFinite(n)) return '--'
  return n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/** 增减额：保留符号，0 不显示符号。 */
function signedMoney(v: unknown): string {
  const n = Number(v)
  if (!Number.isFinite(n)) return '--'
  const s = Math.abs(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return n > 0 ? `+${s}` : n < 0 ? `-${s}` : '0.00'
}

/** 同比/环比：缺失显示 `--`（基数为 0 时后端返回 null，不能当 0%）。 */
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

const columns = computed(() => {
  if (props.mode === 'category') {
    return [
      { colKey: 'label', title: '分类', width: 180, ellipsis: true },
      { colKey: 'current', title: '本期（元）', align: 'right' as const, width: 140 },
      { colKey: 'count', title: '票据数', align: 'right' as const, width: 90 },
      { colKey: 'yoy', title: '同比', align: 'right' as const, width: 100 },
      { colKey: 'op', title: '', align: 'right' as const, width: 72 },
    ]
  }
  return [
    { colKey: 'label', title: '期间', width: 120, ellipsis: true },
    { colKey: 'current', title: '本期（元）', align: 'right' as const, width: 140 },
    { colKey: 'previous', title: '同期（元）', align: 'right' as const, width: 140 },
    { colKey: 'diff', title: '增减（元）', align: 'right' as const, width: 130 },
    { colKey: 'yoy', title: '同比', align: 'right' as const, width: 100 },
    { colKey: 'mom', title: '环比', align: 'right' as const, width: 100 },
    { colKey: 'count', title: '票据数', align: 'right' as const, width: 90 },
    { colKey: 'op', title: '', align: 'right' as const, width: 72 },
  ]
})

/** 表格行（数据行 + 合计行）。 */
const displayRows = computed<DisplayRow[]>(() => {
  const out: DisplayRow[] = []
  const rows = props.data.table_rows || []
  for (const r of rows) {
    out.push({
      rowKey: r.row_key || r.label,
      label: r.label,
      current: money(r.current),
      previous: props.mode === 'category' ? '—' : money(r.previous),
      diff: props.mode === 'category' ? '—' : signedMoney(r.diff),
      yoy: growthText(r.yoy_pct),
      mom: props.mode === 'category' ? '—' : growthText(r.mom_pct),
      count: String(r.count ?? 0),
      isTotal: false,
      raw: r,
    })
  }
  const t = props.data.table_total
  if (t) {
    out.push({
      rowKey: '__total__',
      label: `合计（${rows.length} 期）`,
      current: money(t.current),
      previous: props.mode === 'category' ? '—' : money(t.previous),
      diff: props.mode === 'category' ? '—' : signedMoney(t.diff),
      yoy: growthText(t.yoy_pct),
      mom: '—',
      count: String(t.count ?? 0),
      isTotal: true,
      raw: t,
    })
  }
  return out
})

/** 展开态：只允许展开真实数据行（合计行没有 period_key）。 */
const expandedKeys = computed<string[]>(() => (props.expandedRowKey ? [props.expandedRowKey] : []))

/** 明细行（预格式化，避免在模板里堆格式化函数）。 */
const drillRows = computed(() =>
  (props.drillRecords || []).map((r) => ({
    knowledge_id: r.knowledge_id,
    invoice_no: r.invoice_no || '—',
    invoice_date: r.invoice_date || '—',
    seller: r.seller_short || r.seller_name || '—',
    total: money(r.total_amount),
    raw: r,
  })),
)

const drillColumns = [
  { colKey: 'invoice_no', title: '发票号码', width: 150, ellipsis: true },
  { colKey: 'invoice_date', title: '开票日期', width: 110 },
  { colKey: 'seller', title: '销售方', ellipsis: true },
  { colKey: 'total', title: '价税合计（元）', align: 'right' as const, width: 140 },
  { colKey: 'detail', title: '', align: 'right' as const, width: 96 },
]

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
  // 分类汇总模式：点击某分类直接切左侧视角（不展开明细）。
  if (props.mode === 'category') {
    emit('select', row.raw)
    return
  }
  emit('toggle', row.raw)
}
</script>

<style scoped>
.lt-widget {
  min-height: 0;
  max-height: 360px;
  overflow: auto;
}
.lt-num { font-variant-numeric: tabular-nums; }
.lt-num.is-up { color: var(--td-brand-color); }
.lt-num.is-down { color: var(--td-text-color-secondary); }
.lt-num.is-flat { color: var(--td-text-color-placeholder); }
.lt-muted { color: var(--td-text-color-placeholder); }
.lt-drill { padding: 4px 0 8px 24px; }
.lt-drill__state {
  padding: 12px 0;
  font-size: 12px;
  color: var(--td-text-color-placeholder);
}
:deep(.lt-total-row) {
  font-weight: 600;
  background: var(--td-bg-color-secondarycontainer);
}
:deep(.lt-hover-row) {
  background: var(--td-brand-color-light);
}
</style>