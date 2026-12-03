/**
 * 列宽预算引擎（第 89 轮，Demo 沙盒专属）。
 *
 * 为什么单独一份、不改进 `columnWidth.ts`：
 *   `columnWidth.ts` 被人事 / 能耗 / 车队 / 发票 / 账单全部引用，属于生产共享逻辑。
 *   按 AGENTS.md §12 沙盒隔离铁律，Demo 的算法试验必须在独立文件里完成，
 *   待用户验收定版后再整体迁移，不得边改边影响现有模块。
 *
 * 与生产版的差异（本文件的立意）：
 *   · 生产版是「固定宽 + 隐形 spacer 吸富余」，width=0 的列按内容算一次自然宽；
 *   · 本版是**预算驱动**：先算每列「完整显示所需宽度 idealW」与「表头不折行下限 minW」，
 *     再拿容器可用宽度做全局判断 ——
 *       ① 放得下：所有自适应列直接给 idealW，内容 100% 完整，富余交给 `__spacer__`；
 *       ② 放不下：短内容列（idealW <= SHORT_COL_MAX）保持 idealW 不截断，
 *          只压缩长内容列，并按 idealW 占比分配剩余宽度，压到 minW 为止。
 *     这样「全 0 列宽」不会再被一刀切成 `FP-2…`、`3,260…`。
 */

/** 单元格左右 padding 之和（表格 td 实测 8 + 8）。 */
export const CELL_H_PADDING = 16
/** 表头额外缓冲（排序图标 + 呼吸位）。 */
export const HEADER_BUFFER = 8
/** 内容额外缓冲（防字体渲染差异导致最后一字被省略）。 */
export const CONTENT_BUFFER = 8
/** 短内容列阈值：idealW 不超过它时，预算不足也不压缩。 */
export const SHORT_COL_MAX = 140
/** 任何列的绝对下限（再小连表头都放不下）。 */
export const MIN_COL_WIDTH = 56
/** 单列可配置上限（与设置抽屉的 max 一致）。 */
export const MAX_COL_WIDTH = 600

export interface BudgetColumnInput {
  /** 列唯一键 */
  key: string
  /** 表头文案 */
  label: string
  /** 配置宽：> 0 视为手动锁定；0 或缺省视为自适应 */
  width?: number
  /** 该列所有可见单元格的**渲染文本**（调用方负责格式化，进函数前就已是最终显示值） */
  values?: ReadonlyArray<string | number | null | undefined>
}

export interface BudgetColumnOutput {
  key: string
  /** 最终列宽（px，整数） */
  width: number
  /** 完整显示所需宽度 */
  idealWidth: number
  /** 表头不折行下限 */
  minWidth: number
  /** 是否被压缩到需要省略号 + Tooltip（仅长内容列可能为 true） */
  ellipsis: boolean
  /** 是否为手动锁定列 */
  fixed: boolean
}

/** 单段文本的渲染宽度：中文/全角 13.5px，ASCII 7.8px（与 TDesign 13px 字号对齐）。 */
export function textWidth(text: unknown): number {
  const s = String(text ?? '')
  let w = 0
  for (const ch of s) w += ch.charCodeAt(0) > 255 ? 13.5 : 7.8
  return w
}

/** 单行文本的实际行数按 1 处理（多行文本列由调用方先压成首行）。 */
function idealOf(label: string, values: ReadonlyArray<string | number | null | undefined>): number {
  const head = textWidth(label) + HEADER_BUFFER + CELL_H_PADDING
  let longest = 0
  for (const v of values || []) {
    const w = textWidth(v)
    if (w > longest) longest = w
  }
  const body = longest > 0 ? longest + CONTENT_BUFFER + CELL_H_PADDING : 0
  return Math.round(Math.max(head, body))
}

function minOf(label: string): number {
  return Math.round(Math.max(MIN_COL_WIDTH, textWidth(label) + HEADER_BUFFER + CELL_H_PADDING))
}

/**
 * 预算分配主函数。
 *
 * @param cols 列输入（顺序即表格列顺序）
 * @param available 表格可用宽度（容器内宽，不含边框）
 * @returns 与输入等长、同序的输出
 */
export function budgetColumnWidths(
  cols: ReadonlyArray<BudgetColumnInput>,
  available: number,
): BudgetColumnOutput[] {
  const base = cols.map((c) => {
    const fixed = Number(c.width) > 0
    const manual = fixed ? Math.min(MAX_COL_WIDTH, Math.max(MIN_COL_WIDTH, Math.round(Number(c.width)))) : 0
    const idealWidth = fixed ? manual : Math.max(minOf(c.label), idealOf(c.label, c.values || []))
    const minWidth = Math.min(minOf(c.label), idealWidth)
    return { key: c.key, fixed, manual, idealWidth, minWidth, ellipsis: false }
  })

  const usable = Number.isFinite(available) && available > 0 ? available : 0
  const totalIdeal = base.reduce((s, c) => s + c.idealWidth, 0)

  // ① 空间充足：全部给完整宽，谁也不截断（富余由 __spacer__ 吸收）
  if (usable === 0 || totalIdeal <= usable) {
    return base.map((c) => ({
      key: c.key,
      width: c.fixed ? c.manual : c.idealWidth,
      idealWidth: c.idealWidth,
      minWidth: c.minWidth,
      ellipsis: false,
      fixed: c.fixed,
    }))
  }

  // ② 空间不足：短内容列保完整，长内容列按占比分配剩余宽度
  const shorts = base.filter((c) => !c.fixed && c.idealWidth <= SHORT_COL_MAX)
  const longs = base.filter((c) => !c.fixed && c.idealWidth > SHORT_COL_MAX)
  const fixedSum = base.filter((c) => c.fixed).reduce((s, c) => s + c.manual, 0)
  const shortSum = shorts.reduce((s, c) => s + c.idealWidth, 0)
  const longIdealSum = longs.reduce((s, c) => s + c.idealWidth, 0)
  const remaining = Math.max(0, usable - fixedSum - shortSum)

  const widthOf = new Map<string, number>()
  for (const c of base) if (c.fixed) widthOf.set(c.key, c.manual)
  for (const c of shorts) widthOf.set(c.key, c.idealWidth)
  for (const c of longs) {
    // 剩余宽度按 idealW 占比分配；不足时退到 minW（此时整表横向滚动，但表头仍可读）
    const share = longIdealSum > 0 ? Math.floor((remaining * c.idealWidth) / longIdealSum) : 0
    widthOf.set(c.key, Math.max(c.minWidth, Math.min(c.idealWidth, share || c.minWidth)))
  }

  return base.map((c) => {
    const width = widthOf.get(c.key) ?? c.idealWidth
    return {
      key: c.key,
      width,
      idealWidth: c.idealWidth,
      minWidth: c.minWidth,
      ellipsis: width < c.idealWidth,
      fixed: c.fixed,
    }
  })
}

/** 预算后的列总宽（用于判断是否会出现横向滚动条）。 */
export function totalWidthOf(out: ReadonlyArray<BudgetColumnOutput>): number {
  return out.reduce((s, c) => s + c.width, 0)
}
