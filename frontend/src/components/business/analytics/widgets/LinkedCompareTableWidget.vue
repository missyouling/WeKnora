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
  <div ref="rootEl" class="lt" :class="{ 'is-fixed': hasOverflow }" data-linked-compare-table>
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
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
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
  /** 分期模式是否追加「占比」列（第 117-B9 轮：单分类右侧紧凑表 5 列）。 */
  showRatio?: boolean
}>(), {
  mode: 'period',
  hoverIndex: -1,
  dimension: '',
  showRatio: false,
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

// ---------------------------------------------------------------------------
// 条件冻结首列（第 117-B9 轮）
// ---------------------------------------------------------------------------
const rootEl = ref<HTMLElement | null>(null)
/** 表格实际内容是否横向溢出（true 才冻结首列 + 画右分隔线）。 */
const hasOverflow = ref(false)
let overflowRo: ResizeObserver | null = null
let measureRaf = 0

function measureOverflow(): void {
  const el = rootEl.value
  if (!el) return
  /*
    真正的横向滚动容器是 TDesign 的 `.t-table__content`（overflow: auto），
    而不是外层 `.lt` —— 实测 860px 视口下 `.lt` 的 scrollWidth == clientWidth，
    但 `.t-table__content` 为 806 > 455：只量 `.lt` 会永远判成「无溢出」，
    条件冻结就此失效。这里量内层滚动容器。
  */
  const scroller = el.querySelector<HTMLElement>('.t-table__content') || el
  const next = scroller.scrollWidth > scroller.clientWidth + 1
  if (next !== hasOverflow.value) hasOverflow.value = next
}
function scheduleMeasure(): void {
  if (typeof requestAnimationFrame === 'undefined') {
    measureOverflow()
    return
  }
  if (measureRaf) return
  measureRaf = requestAnimationFrame(() => {
    measureRaf = 0
    measureOverflow()
  })
}

onMounted(() => {
  measureOverflow()
  if (typeof ResizeObserver !== 'undefined' && rootEl.value) {
    overflowRo = new ResizeObserver(() => scheduleMeasure())
    overflowRo.observe(rootEl.value)
  }
  if (typeof window !== 'undefined') window.addEventListener('resize', scheduleMeasure)
  // 首帧表格宽度可能还在变化（字体/列宽异步计算），下一帧再校一次
  scheduleMeasure()
})
onBeforeUnmount(() => {
  if (measureRaf && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(measureRaf)
  overflowRo?.disconnect()
  if (typeof window !== 'undefined') window.removeEventListener('resize', scheduleMeasure)
})
watch(
  () => [props.data, props.mode, props.showRatio, props.dimension],
  () => { void nextTick(scheduleMeasure) },
  { deep: true },
)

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
      /*
        首列给 `width` 而不是 `minWidth`（第 117-B7 轮）。

        宽表独占整行（1515px）后，只给 `minWidth` 的列会把**全部剩余宽度**
        吸到自己身上 —— 真机实测「期间」列被拉到 919px，而其右边的分类列
        仍是 78px（表头「能耗发票」被挤成两行）。
        所有列都给明确 `width` 后，浏览器按比例分配多出来的空间，
        整张表均匀铺满、表头也不再折行。
      */
      width: 88,
      // 首列吸左（第 117-B9 轮改为**条件冻结**）：仅当列宽真的溢出、
      // 需要横向滚动时才固定首列；列能完整显示时不冻结也不画右侧竖线。
      ...(hasOverflow.value ? { fixed: 'left' as const } : {}),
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
  // 宽表独占整行后（1515px）每列都按比例放大：这里给「基准宽」，
  // 多出来的空间由浏览器按比例分配 —— 基准宽决定各列的**相对权重**。
  // 期间列基准 88（数字列 96）可避免它分到过宽（真机：120 基准下「期间」被拉到 254px）。
  const amtW = n <= 3 ? 96 : n === 4 ? 84 : 74
  const shareW = n <= 3 ? 56 : n === 4 ? 50 : 44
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
      { colKey: 'current', title: '本期', align: 'right' as const, width: 96, ellipsis: false },
      { colKey: 'ratio', title: '占比', align: 'right' as const, width: 64 },
      { colKey: 'yoy', title: '同比', align: 'right' as const, width: 70 },
    )
    return cols
  }

  const isPlate = firstColTitle.value === '车牌'
  cols.push(
    { colKey: 'current', title: '本期', align: 'right' as const, width: 96, ellipsis: false },
  )
  // 单分类左侧饼图视图的右侧紧凑表：期间 | 本期 | 占比 | 同期 | 同比（第 117-B9 轮）
  if (props.showRatio) {
    cols.push({ colKey: 'ratio', title: '占比', align: 'right' as const, width: 64 })
  }
  cols.push(
    isPlate
      ? { colKey: 'count', title: '次数', align: 'right' as const, width: 64 }
      : { colKey: 'previous', title: '同期', align: 'right' as const, width: 96, ellipsis: false },
    { colKey: 'yoy', title: '同比', align: 'right' as const, width: 70 },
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
/*
  容器（第 117-B10 轮：取消内部垂直滚动）。

  旧写法 `height:100% + overflow:auto`：卡片体 240px，12 期 + 合计约 470px，
  于是表格内部自己滚 —— 页面里出现第二条滚动条，读者分不清滚哪个，
  且「合计」行永远要拖到底才看得见。
  现在容器高度随内容（`height:auto`），只在**横向**溢出时滚（列多时仍需），
  纵向完全交给外层画布。
*/
.lt {
  height: auto;
  min-height: 0;
  overflow-x: auto;
  overflow-y: visible;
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
  /* 表头一律单行（列宽按容器比例收缩时也不折行，避免 61px 的双行表头） */
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
:deep(.t-table__content) { background: transparent; }
/*
  表头（第 117-B10 轮：取消 sticky）。

  表体不再内部滚动后，sticky 表头会吸附到**外层画布**顶部 ——
  滚到一半时表头浮在卡片外面，看起来像从别的卡里掉出来的。
  表体完整展开后表头本就在卡片顶部，不需要吸顶。
*/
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
  行底色 + 吸左首列（第 117-B7 轮重做：修「首列文字与滚动内容重合」）。

  ============================ 重合是怎么发生的 ============================

  吸左首列（`.t-table__cell--fixed-left`）是 `position: sticky; left: 0` 的
  一个**贴在左边、不跟着横向滚动**的单元格。它只有在自己有**不透明背景**时
  才会挡住从它下面滚过去的其它列 —— 否则其它列的数字就"穿透"它的文字，
  真机表现为「电费发票 / 油费发票」首列标题上叠着几串金额。

  第 117-B6 轮把底色写成了 `background: var(--lt-row-bg)`，而 `--lt-row-bg`
  只声明在 `.t-table__row` 上 —— TDesign 1.19 的 body 行并不一定带这个类
  （实测 `tr.className` 只有我们加的 `lt-hover-row`），于是变量未定义：
  `background: var(--lt-row-bg)` 在计算值阶段失效 → 变成 transparent。
  这就是 B6 之后仍然能看到穿透的原因（不是没写，是写了个取不到值的变量）。

  ============================ 现在怎么写 ============================

  不再用变量传值，直接给每个状态一个**具体的颜色**（全部是实体色）：

    · 默认态      → `var(--td-bg-color-container)`（白）
    · 悬停/联动   → `var(--td-brand-color-light)`（淡绿）
    · 合计行      → `var(--td-bg-color-secondarycontainer)`（浅灰）

  ============================ z-index 层级 ============================

  `thead` 自身是 sticky（吸顶）且**会建立层叠上下文**；若它的 z-index 低于
  吸左单元格，滚动时 body 的首列会盖在表头上。层级定为：
    表头 thead 4 > 吸左 td 3 > 普通单元格 auto
  表头里的吸左 th 留在 thead 上下文内（默认 30），相对表头其它格不越界。
*/
/* 默认态：所有单元格同一个实体底色 */
:deep(.t-table td),
:deep(.t-table thead th) {
  background: var(--td-bg-color-container);
  padding-left: 12px;
  padding-right: 12px;
}
/* 普通态悬停 + 图表联动高亮：整行（含吸左首列）同步淡绿 */
:deep(.t-table tbody tr:hover td),
:deep(.t-table tbody tr.lt-hover-row td) {
  background: var(--td-brand-color-light);
}
/* 合计行：底色深一档，悬停时也保持合计行语义（不跟随普通行高亮） */
:deep(.t-table tbody tr.lt-total-row) { font-weight: 600; }
:deep(.t-table tbody tr.lt-total-row td),
:deep(.t-table tbody tr.lt-total-row:hover td) {
  background: var(--td-bg-color-secondarycontainer);
}

/* 吸左首列：仅横向溢出时（.is-fixed）启用 z-index 与右侧 1px 分隔线（第 117-B9 轮） */
.lt.is-fixed :deep(.t-table td.t-table__cell--fixed-left) {
  z-index: 3;
  border-right: 1px solid var(--td-component-stroke);
}
.lt.is-fixed :deep(.t-table thead th.t-table__cell--fixed-left) {
  z-index: 5;
  border-right: 1px solid var(--td-component-stroke);
}
</style>
