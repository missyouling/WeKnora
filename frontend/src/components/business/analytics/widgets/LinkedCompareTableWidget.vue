<!--
  标准积木 ⑥：双向联动数据表（第 117-B4 轮：矩阵表补动态列与占比）。

  ============================ 这一轮补了什么 ============================

  第 117-B2 轮把「行内子表」改成了 480px 明细抽屉，解决了「票号被截成 INV-2…」。
  但真库取证暴露了第二个问题：**表只有 4 列，把最有价值的拆分信息丢了**。

  真实数据形态（KB 3919e8d5 通行费 1619 张）：
    · 全局视角：每月一张行，金额混着电费/油费/通行费 —— 读者看不出「这个月涨
      是因为通行费还是电费」。后端已经算好 `cells`（每格金额 + 行内占比），
      前端却一个格子都没渲染。
    · 分类视角：分类一行，只有「本期 / 占比 / 同比」—— 12 个月的趋势完全看不到，
      而 `period_columns` 已经把这些列的名字送过来了。

  现在按后端声明的列结构渲染三组列：
    ① 首列（期间 / 分类 / 车牌）—— **吸左固定**，横向滚动时不跟着走；
    ② 中间：`breakdown_columns`（按一级卡片 / 子分类 / 车牌拆）+ 每格占比；
    ③ 右侧：本期 / 占比 / 同比（保留原有口径）。
  分类模式改用 `period_columns` 横排 12 个月，把「一年内的形状」直接摊开。

  三条保留的契约：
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
      <!-- 首列：吸左（sticky），带行内占比的细进度条 -->
      <template #label="{ row }">
        <div class="lt-first">
          <span class="lt-first-text" :title="row.label">{{ row.label }}</span>
          <span
            v-if="row.sharePct !== null" class="lt-first-bar"
            :style="{ width: barWidth(row.sharePct) }" aria-hidden="true"
          />
        </div>
      </template>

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

      <!-- 动态拆分列：每格「金额 + 行内占比」，占比在第二行小字 -->
      <template
        v-for="col in breakdownColumns" :key="`cell-${col.key}`"
        #[cellSlotName(col.key)]="{ row }"
      >
        <span class="lt-cell">
          <span class="lt-cell-amount">{{ cellOf(row, col.key).amount }}</span>
          <span v-if="cellOf(row, col.key).share" class="lt-cell-share">
            {{ cellOf(row, col.key).share }}
          </span>
        </span>
      </template>

      <!-- 期间列（分类模式横排 12 个月） -->
      <template
        v-for="(p, pi) in periodColumns" :key="`p-${pi}`"
        #[periodSlotName(pi)]="{ row }"
      >
        <span class="lt-num">{{ row.periods?.[pi] ?? '--' }}</span>
      </template>
    </t-table>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type {
  AnalyticsTableColumn,
  AnalyticsTableCell,
  AnalyticsTableRow,
} from '@/api/invoice-analytics'

type TableMode = 'period' | 'category' | 'dimension_matrix'

const props = withDefaults(defineProps<{
  data: {
    table_rows?: AnalyticsTableRow[]
    table_total?: AnalyticsTableRow | null
    /** 动态拆分列声明（全局拆卡片 / 多子分类拆分类 / 通行费拆车牌）。 */
    breakdown_columns?: AnalyticsTableColumn[]
    /** 分类模式的期间列名（按月 1~12 / 按季 Q1~Q4 / 半年 H1~H2 / 按年）。 */
    period_columns?: string[]
  }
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
  /** 本行占视角总金额的百分比（0~100，后端算好，首列细条用）。 */
  sharePct: number | null
  /** 动态拆分格（已格式化成字符串，避免模板里反复算）。 */
  cellMap: Record<string, { amount: string; share: string }>
  /** 分类模式的期间金额（已格式化）。 */
  periods: string[]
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

/** 后端下发的动态拆分列（无则空数组，退化为 4 列定版）。 */
const breakdownColumns = computed<AnalyticsTableColumn[]>(
  () => props.data.breakdown_columns || [],
)

/** 后端下发的期间列（仅分类模式会有）。 */
const periodColumns = computed<string[]>(() => props.data.period_columns || [])

/** t-table 的具名插槽名不能含任意字符：列 key 里可能有车牌号的中文/字母数字。 */
function cellSlotName(key: string): string {
  return `cell_${key.replace(/[^0-9a-zA-Z]/g, '_')}`
}

function periodSlotName(i: number): string {
  return `period_${i}`
}

/** 取某行某列的格子（找不到时给 `--`）。 */
function cellOf(row: DisplayRow, key: string): { amount: string; share: string } {
  return row.cellMap[key] || { amount: '--', share: '' }
}

/**
 * 列定义。
 *
 * 三组列按「先看什么」排序：首列（我是谁）→ 拆分（花在哪）→ 汇总（多少 / 涨跌）。
 * 拆分列宽度取 92px：`1,234,567.89` 需要 88px，再窄就会截断成 `1,234…`；
 * 期间列取 76px（只放 6~7 位数字）。
 */
const columns = computed(() => {
  const cols: any[] = [
    {
      colKey: 'label',
      title: firstColTitle.value,
      minWidth: 132,
      // 首列吸左：横向滚动时它不动，读者永远知道自己在看哪一行
      fixed: 'left' as const,
      ellipsis: false,
    },
  ]

  // ① 动态拆分列（全局拆卡片 / 多子分类拆分类 / 通行费拆车牌）
  for (const c of breakdownColumns.value) {
    cols.push({
      colKey: cellSlotName(c.key),
      title: c.label,
      align: 'right' as const,
      width: 92,
      ellipsis: true,
    })
  }

  // ② 期间列（分类模式横排 12 个月；有拆分列时不叠加，否则横向无限长）
  if (!breakdownColumns.value.length && periodColumns.value.length) {
    for (let i = 0; i < periodColumns.value.length; i++) {
      cols.push({
        colKey: periodSlotName(i),
        title: periodColumns.value[i],
        align: 'right' as const,
        width: 76,
        ellipsis: true,
      })
    }
  }

  // ③ 汇总列
  if (props.mode === 'category') {
    cols.push(
      { colKey: 'current', title: '本期', align: 'right' as const, width: 124 },
      { colKey: 'ratio', title: '占比', align: 'right' as const, width: 72 },
      { colKey: 'yoy', title: '同比', align: 'right' as const, width: 78 },
    )
    return cols
  }

  const isPlate = firstColTitle.value === '车牌'
  cols.push(
    { colKey: 'current', title: '本期', align: 'right' as const, width: 124 },
    isPlate
      ? { colKey: 'count', title: '次数', align: 'right' as const, width: 64 }
      : { colKey: 'previous', title: '同期', align: 'right' as const, width: 118 },
    { colKey: 'yoy', title: '同比', align: 'right' as const, width: 78 },
  )
  return cols
})

/** 合计金额（无后端 share_pct 时用来兜底算占比）。 */
const totalAmount = computed(() => {
  const t = props.data.table_total
  const rows = props.data.table_rows || []
  const base = Number(t?.current)
  if (Number.isFinite(base) && base > 0) return base
  return rows.reduce((s, r) => s + (Number(r.current) || 0), 0)
})

/** 首列细进度条宽度（share_pct 已由后端算好，缺失时按合计兜底）。 */
function barWidth(pct: number): string {
  const v = Math.max(0, Math.min(100, Number(pct) || 0))
  // 最小 2%：占比极小的行也留一条可见的痕迹，否则看起来像没渲染
  return `${Math.max(2, v)}%`
}

/** 把一行的 cells 数组按列 key 索引并格式化。 */
function buildCellMap(
  cells: AnalyticsTableCell[] | undefined,
  cols: AnalyticsTableColumn[],
): Record<string, { amount: string; share: string }> {
  const map: Record<string, { amount: string; share: string }> = {}
  if (!cells?.length) return map
  for (let i = 0; i < cols.length; i++) {
    const c = cells[i]
    if (!c) continue
    const v = Number(c.value) || 0
    map[cols[i].key] = {
      amount: v > 0 ? money(v) : '--',
      // 行内占比：0 金额格不显示 0.0%（那会让整行充满噪声）
      share: v > 0 ? `${(Number(c.share_pct) || 0).toFixed(0)}%` : '',
    }
  }
  return map
}

/** 表格行（数据行 + 合计行）。 */
const displayRows = computed<DisplayRow[]>(() => {
  const out: DisplayRow[] = []
  const rows = props.data.table_rows || []
  const cols = breakdownColumns.value
  const pCols = periodColumns.value

  for (const r of rows) {
    const cur = Number(r.current) || 0
    // 后端给了 share_pct 就用它（分母含剔除条件），没给才按合计兜底
    const sharePct = Number.isFinite(Number(r.share_pct)) && Number(r.share_pct) > 0
      ? Number(r.share_pct)
      : (totalAmount.value > 0 ? (cur / totalAmount.value) * 100 : null)
    out.push({
      rowKey: r.row_key || r.label,
      label: r.label,
      current: money(r.current),
      previous: money(r.previous),
      ratio: totalAmount.value > 0 ? `${((cur / totalAmount.value) * 100).toFixed(1)}%` : '--',
      count: String(r.count ?? 0),
      yoy: growthText(r.yoy_pct),
      sharePct,
      cellMap: buildCellMap(r.cells, cols),
      periods: pCols.map((_, i) => {
        // 分类模式的期间金额：后端把每月金额放在 cells 里（kind=period 时同构）
        const c = r.cells?.[i]
        return c ? money(c.value) : '--'
      }),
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
      sharePct: 100,
      cellMap: buildCellMap(t.cells, cols),
      periods: pCols.map((_, i) => {
        const c = t.cells?.[i]
        return c ? money(c.value) : '--'
      }),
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

/* 首列：名称 + 行内占比细条（条压在文字下方 2px，不占行高） */
.lt-first {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
  height: 100%;
  padding-bottom: 1px;
}
.lt-first-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.lt-first-bar {
  position: absolute;
  left: 0;
  bottom: 0;
  height: 2px;
  border-radius: var(--app-radius-xs);
  background: var(--td-brand-color);
  opacity: 0.45;
}

/* 拆分格：金额在上、行内占比在下（两行 22px，仍能塞进 34px 行高） */
.lt-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  justify-content: center;
  line-height: 1.15;
  min-width: 0;
}
.lt-cell-amount {
  font-size: var(--app-text-sm);
  color: var(--td-text-color-primary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.lt-cell-share {
  font-size: var(--app-text-2xs);
  color: var(--td-text-color-placeholder);
  font-variant-numeric: tabular-nums;
}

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

/* 吸左首列：t-table 的 fixed 会生成 .t-table__cell--fixed-left，
   这里补一层底色与右侧分隔阴影 —— 否则滚动时下方列会从首列底部透出来。 */
:deep(.t-table__cell--fixed-left) {
  background: var(--td-bg-color-container);
}
:deep(.lt-total-row .t-table__cell--fixed-left) {
  background: var(--td-bg-color-secondarycontainer);
}
:deep(.lt-hover-row .t-table__cell--fixed-left) {
  background: var(--td-brand-color-light);
}
:deep(.t-table__cell--fixed-left::after) {
  content: '';
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 6px;
  transform: translateX(100%);
  background: linear-gradient(to right, rgba(0, 0, 0, 0.06), transparent);
  pointer-events: none;
}
</style>
