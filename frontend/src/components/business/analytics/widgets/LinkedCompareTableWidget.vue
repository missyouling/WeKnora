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
      <!-- 首列：只放名称（第 117-B5 轮：移除占比细条与粗竖条） -->
      <template #label="{ row }">
        <span class="lt-first-text" :title="row.label">{{ row.label }}</span>
      </template>

      <template #current="{ row }">
        <span class="lt-num lt-num--amount">{{ row.current }}</span>
      </template>
      <template #previous="{ row }">
        <span class="lt-num lt-num--amount">{{ row.previous }}</span>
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

      <!--
        动态拆分列（第 117-B6 轮：金额列与占比列分开）。

        金额列只放金额（右对齐、不截断）；占比列只放百分比（定宽、次要色）。
        两列共用同一个 cellMap，不额外算数。
      -->
      <template
        v-for="col in breakdownColumns" :key="`cell-${col.key}`"
        #[cellSlotName(col.key)]="{ row }"
      >
        <span class="lt-num lt-num--amount">{{ cellOf(row, col.key).amount }}</span>
      </template>
      <template
        v-for="col in breakdownColumns" :key="`share-${col.key}`"
        #[shareSlotName(col.key)]="{ row }"
      >
        <span class="lt-num lt-num--share">{{ cellOf(row, col.key).share || '--' }}</span>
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

/** 占比列插槽名（与金额列成对出现）。 */
function shareSlotName(key: string): string {
  return `share_${key.replace(/[^0-9a-zA-Z]/g, '_')}`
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
      minWidth: 92,
      // 首列吸左：横向滚动时它不动，读者永远知道自己在看哪一行
      fixed: 'left' as const,
      ellipsis: false,
    },
  ]

  // ① 动态拆分列（全局拆卡片 / 多子分类拆分类 / 通行费拆车牌）
  //
  // 第 117-B6 轮：每个分类拆成**独立金额列 + 独立占比列**（原先金额与占比
  // 上下叠在同一个单元格里）。
  //
  // 为什么必须拆开：同一格里「1,234.56」上面压着「12.3%」，两个数字共用
  // 76px 宽，金额只能截断成「1,23…」；且读者要逐列扫读金额时，视线被
  // 每格第二行的百分比不断打断。
  //
  // 列宽按**分类数自适应**（第 117-B6 轮真机实测）：
  //   表格卡在 6:6 布局里只有约 695px 可用宽。3 个分类时若每列都给 88px，
  //   总宽 776px 必然横向溢出、右侧「本期/同期/同比」被裁掉。
  //   因此分类越多，单列越窄：≤3 个给 84/50，4 个给 76/46，≥5 个给 68/42。
  const n = breakdownColumns.value.length
  const amtW = n <= 3 ? 78 : n === 4 ? 72 : 66
  const shareW = n <= 3 ? 46 : n === 4 ? 44 : 40
  for (const c of breakdownColumns.value) {
    cols.push({
      colKey: cellSlotName(c.key),
      title: c.label,
      align: 'right' as const,
      width: amtW,
      /*
        金额列**不允许省略号**（第 117-B6 轮真机修正）。

        `ellipsis: true` 会把「334,875.00」截成「334,87…」—— 一个被截断的
        金额比没有更糟：读者无法判断它是 334,875 还是 334,870。
        关掉 ellipsis 后由 CSS 缩字号容纳（见 .lt-num--amount 的
        font-size + letter-spacing），宁可字小也要完整可读。
      */
      ellipsis: false,
    })
    cols.push({
      colKey: shareSlotName(c.key),
      title: '占比',
      align: 'right' as const,
      width: shareW,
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
      { colKey: 'current', title: '本期', align: 'right' as const, width: 84, ellipsis: false },
      { colKey: 'ratio', title: '占比', align: 'right' as const, width: 56 },
      { colKey: 'yoy', title: '同比', align: 'right' as const, width: 56 },
    )
    return cols
  }

  const isPlate = firstColTitle.value === '车牌'
  cols.push(
    { colKey: 'current', title: '本期', align: 'right' as const, width: 84, ellipsis: false },
    isPlate
      ? { colKey: 'count', title: '次数', align: 'right' as const, width: 64 }
      : { colKey: 'previous', title: '同期', align: 'right' as const, width: 84, ellipsis: false },
    { colKey: 'yoy', title: '同比', align: 'right' as const, width: 56 },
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
    // 合计行的动态列 / 期间列必须逐列累加（第 117-B5 轮）。
    //
    // 为什么不能直接用后端 table_total.cells：后端只为「数据行」填了 cells，
    // 合计行只给了 current/previous/count。直接读 `t.cells[i]` 会得到 undefined
    // → 整行变成 `--`，这正是真机上「合计行每个分类列都是 --」的成因。
    // 这里在前端按列累加各数据行（金额与张数都是可加的），保证有数据列绝不为空。
    const sumCells = cols.map((_, i) => {
      let amt = 0
      let cnt = 0
      for (const r of rows) {
        const c = r.cells?.[i]
        if (!c) continue
        amt += Number(c.value) || 0
        cnt += Number(c.count) || 0
      }
      return { amt, cnt }
    })
    const sumPeriods = pCols.map((_, i) => {
      let amt = 0
      for (const r of rows) {
        const c = r.cells?.[i]
        if (!c) continue
        amt += Number(c.value) || 0
      }
      return amt
    })

    out.push({
      rowKey: '__total__',
      label: props.mode === 'category' ? '合计' : `合计（${rows.length} 期）`,
      current: money(t.current),
      previous: money(t.previous),
      ratio: '100.0%',
      count: String(t.count ?? 0),
      yoy: growthText(t.yoy_pct),
      sharePct: 100,
      cellMap: cols.reduce<Record<string, { amount: string; share: string }>>((acc, c, i) => {
        const v = sumCells[i].amt
        // 合计行的「行内占比」是 100%（该列合计 / 该列合计），显示出来没有信息，
        // 因此留空 —— 只给金额。
        acc[c.key] = { amount: v > 0 ? money(v) : '0.00', share: '' }
        return acc
      }, {}),
      periods: sumPeriods.map((v) => money(v)),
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
/* 占比列（第 117-B6 轮独立成列）：次要色 + 定宽右对齐，扫读时不与金额争注意力 */
.lt-num--share {
  color: var(--td-text-color-placeholder);
  font-size: var(--app-text-xs);
}

/*
  分类金额列（第 117-B6 轮）：窄列里完整显示 9 位金额。

  78px 列宽在 12px 内边距后只剩 54px，而「3,385,416.74」在 13px 字号下
  需要约 82px。三种处理方式里只有一种可接受：
    · 省略号（原方案）→ 「3,385,4…」无法判断真实数值，**最差**；
    · 横向滚动 → 表格永远看不全，读者要来回拖；
    · 缩字号 + 收字距 → 数字仍完整、仍等宽对齐，只是小一号。**采用这个**。
  11px + -0.02em 后 9 位金额约 50px，能放进 54px 可用宽。
*/
.lt-num--amount {
  display: inline-block;
  font-size: var(--app-text-xs);
  letter-spacing: -0.02em;
  white-space: nowrap;
  overflow: visible;
}

/* 首列：只放名称，不再有占比细条 */
.lt-first-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 拆分格：金额在上、行内占比在下（两行 22px，仍能塞进 34px 行高） */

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
/*
  行底色统一（第 117-B6 轮重做）。

  ============================ 为什么上一版不一致 ============================

  吸左首列（`.t-table__cell--fixed-left`）为了「防止横向滚动时下层透出」，
  被单独指定了 `background: var(--td-bg-color-container)`。而 TDesign 的
  悬停高亮只加在 `<tr>` 上 —— `<td>` 自己有背景色时会把 `tr` 的背景**完全盖住**。
  真机表现：鼠标悬停某行，右侧所有列变淡绿，**唯独首列仍是白底**，
  看起来像「首列没被选中」。

  ============================ 现在怎么统一 ============================

  用**行级 CSS 变量**做单一真相：`tr` 上声明 `--lt-row-bg`，
  所有 `td`（含吸左首列）统一 `background: var(--lt-row-bg)`。
  这样无论 TDesign 加什么行类、无论单元格是否吸左，底色都来自同一个值，
  物理上不可能再出现「某列不同步」。
*/
:deep(.t-table__row) {
  --lt-row-bg: var(--td-bg-color-container);
  background: var(--lt-row-bg);
}
/* 普通态悬停：TDesign 会给行加 hover 类，同时覆盖我们自己的 lt-hover-row */
:deep(.t-table__row:hover),
:deep(.lt-hover-row) {
  --lt-row-bg: var(--td-brand-color-light);
}
/* 合计行：底色更深一档，悬停时也保持合计行的语义（不跟随普通行高亮） */
:deep(.lt-total-row) {
  --lt-row-bg: var(--td-bg-color-secondarycontainer);
  font-weight: 600;
}
:deep(.lt-total-row:hover) {
  --lt-row-bg: var(--td-bg-color-secondarycontainer);
}

/* 所有单元格统一吃行级变量（含吸左首列） */
:deep(.t-table__row > td) {
  background: var(--lt-row-bg);
  /* 统一列内边距（第 117-B6 轮）：原先是 TDesign 默认 8px 左右，
     金额列右对齐时数字几乎贴住列边界，视觉上「右挤左空」。 */
  padding-left: 12px;
  padding-right: 12px;
}

/*
  覆盖 TDesign 自身给 td 的底色（第 117-B6 轮真机实测）。

  上面的 `.t-table__row > td` 特异性是 (0,2,1)，而 TDesign 的
  `.t-table td` / `.t-table--hover tbody tr:hover td` 等规则在
  同一层级里特异性更高（或带 `!important`），于是普通单元格仍是白底，
  只有首列（`.t-table__cell--fixed-left` 单独声明过）跟上了行底色 ——
  真机表现正是「首列淡绿、其余列全白」。

  这里把「行底色」提到 `.t-table` 作用域内的所有 td 上，并显式压过 hover 态。
  不用 `!important`：只要选择器前缀带上 `.t-table` 就足以胜出。
*/
:deep(.t-table td),
:deep(.t-table tbody tr td),
:deep(.t-table--hover tbody tr:hover td) {
  background: var(--lt-row-bg);
  padding-left: 12px;
  padding-right: 12px;
}
/* 吸左首列必须显式继承行底色（它有自己的 background 优先级） */
:deep(.t-table__cell--fixed-left) {
  background: var(--lt-row-bg);
}
</style>
