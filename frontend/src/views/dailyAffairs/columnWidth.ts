// 列宽工具：字段配置可显式指定列宽（width>0 固定 px；0/未配置 = 按内容自适应），
// 系统对固定宽度做 min/max 兜底，避免用户误输入导致列表显示异常。

export const MIN_COL_WIDTH = 60
// 上限 600：与设置面板的列宽输入框（60~600）保持一致。
// 此前是 400，用户在界面上填 500 会被静默截成 400 —— 「界面能填、保存无效」。
export const MAX_COL_WIDTH = 600
export const AUTO_COL_CAP = 150 // 内容自适应封顶：防长文本列（购买方等中文长文本）撑爆表格
/**
 * 长号码列（18 位身份证 / 19 位工资卡号 / 20 位发票号）的自适应上限。
 *
 * 第 53 轮：AUTO_COL_CAP=150 会把 18 位身份证（18×8+24=168px）也截到 150，
 * 用户看到的是 `5101111969122542...` ——「字段设置里填 250 也没用」的另一半原因。
 * 命中连续 12 位以上 ASCII 号码串时放宽到 240，保证完整显示且不出现省略号。
 */
export const AUTO_CODE_COL_CAP = 240
// 必须**整段值就是一个纯 ASCII 号码串**：身份证 / 银行卡 / 发票号。
// 不能写 /[A-Za-z0-9]{12,}/ —— 长文本里夹一个流水号也会被放宽到 240，
// 备注列会莫名变宽（textareaField 回归用例）。
const LONG_CODE_RE = /^[A-Za-z0-9]{12,}$/

// 内容自适应估算：max(表头宽度, 当前页数据最长内容)，中文 15px/字、ASCII 8px/字，+24 padding。
// 普通文本封顶 150；含长号码串时封顶 240（见 AUTO_CODE_COL_CAP）。
export function estimateColWidth(label: string, values: Array<string | number | null | undefined>): number {
  let maxW = (String(label || '').length + 2) * 15
  let hasLongCode = false
  for (const v of values) {
    if (v == null || v === '') continue
    const s = String(v)
    if (!hasLongCode && LONG_CODE_RE.test(s)) hasLongCode = true
    let len = 0
    for (const ch of s) len += ch.charCodeAt(0) > 255 ? 15 : 8
    const w = len + 24
    if (w > maxW) maxW = w
  }
  return Math.min(Math.ceil(maxW), hasLongCode ? AUTO_CODE_COL_CAP : AUTO_COL_CAP)
}

// 多行文本列宽度：长内容需要折行空间。内容自适应估算基于「最长单行文本」，
// 对多行文本会给出荒谬宽度（要么 150 封顶导致列过窄、要么按整段长度算出巨宽），
// 因此多行文本列走固定中等宽度；用户仍可在字段定义里显式配 width（优先）。
export const TEXTAREA_COL_WIDTH = 260

// 是否多行文本列（data_type === 'textarea'）。
// 多行文本列：关闭 ellipsis 截断、内容换行完整展示（详情/列表/打印一致）。
export function isTextareaColumn(c: { dataType?: string; key?: string } | null | undefined): boolean {
  return String(c?.dataType || '') === 'textarea'
}

// 统一列宽：width>0 → clamp[min,max] 固定；width<=0（含未配置）→ 内容自适应。
// dataType==='textarea' 时走固定中等宽度：内容自适应对多行文本无意义（见上）。
export function colWidthOf(
  width: number | undefined | null,
  label: string,
  values: Array<string | number | null | undefined>,
  dataType?: string,
): number {
  const w = Number(width) || 0
  if (w > 0) return Math.min(Math.max(w, MIN_COL_WIDTH), MAX_COL_WIDTH)
  // 多行文本：内容自适应对它无意义（整段文本长度会算出荒谬宽度），走固定中等宽
  if (dataType === 'textarea') return TEXTAREA_COL_WIDTH
  // 第 80 轮：其余列全部交给内容感知引擎（短数字列 64~84 紧缩、
  // 长文本列按内容撑开不截断），全站列宽只有这一个出口。
  return computeAutoColumnWidth({ label, values, width: 0 })
}

// 列是否关闭 ellipsis 截断：多行文本列必须关（TDesign 的 ellipsis 会用
// TEllipsis 包一层 + overflow hidden，换行样式直接被吃掉，内容仍被截断）。
export function ellipsisOf(c: { dataType?: string } | null | undefined): boolean {
  return !isTextareaColumn(c)
}

// 多行文本单元格的类名：走共享样式 `.biz-cell--multiline`（pre-wrap 折行、
// 不设 max-height，保证列表与详情/打印同样完整显示）。
export function cellClassOf(c: { dataType?: string } | null | undefined): string | undefined {
  return isTextareaColumn(c) ? 'biz-cell--multiline' : undefined
}

// 表格虚拟滚动配置。
//
// `isFixedRowHeight: true` 时 TDesign 假定每行恒为 rowHeight（48px），滚动位置按
// 「行数 × 48」线性推算，绝不会去测量真实行高（useVirtualScroll 的 handleRowMounted
// 在固定行高下直接 return）。多行文本列一旦折行，行高就不再是 48——固定行高会让
// 后续行错位堆叠/留白，长文本被裁在虚拟窗口之外。
//
// 因此：**列表里出现多行文本列时，必须关掉固定行高**，让 TDesign 逐行测量
// （tr 的 onMounted/onUpdated → row-mounted → handleRowMounted）。
// 没有多行文本列时保持 true：固定行高更稳、滚动更顺，且省掉每行一次几何测量。
export function tableScrollOf(
  cols: ReadonlyArray<{ dataType?: string }>,
  opts?: { rowHeight?: number; bufferSize?: number },
): { type: 'virtual'; rowHeight: number; isFixedRowHeight: boolean; bufferSize: number } {
  return {
    type: 'virtual',
    rowHeight: opts?.rowHeight ?? 48,
    isFixedRowHeight: !cols.some((c) => isTextareaColumn(c)),
    bufferSize: opts?.bufferSize ?? 20,
  }
}

// ---------------------------------------------------------------------------
// 第 80 轮：内容感知自适应列宽引擎（width === 0 的唯一口径）
//
// 旧实现的两个真机问题：
//   ① 短数字列（倍率 / 单价 / 补差 / 起度 / 止度 / 床位数）走 estimateColWidth
//      后统一撑到 120~150px，一屏只能放 6~7 列，页面被拉得很长；
//   ② 长文本列被 AUTO_COL_CAP=150 封顶，`公租房19-23-14` 显示成
//      `公租房19-23-...`，用户以为数据被截断了。
//
// 本引擎的规则（全站唯一出口）：
//   · width > 0            → 严格按用户配置的像素宽（仅做 60~600 安全夹取）
//   · width === 0 纯数字列 → clamp(内容宽, 64, 84)，短数字列绝不虚胖
//   · width === 0 其它列   → clamp(max(表头宽, 最大单元格宽) + 28, minW, maxW)
//                           默认 maxW=600（与字段配置上限一致），不提前砍内容
// ---------------------------------------------------------------------------

/** 短数字列的宽度区间：`倍率`/`单价`/`补差`/`起度`/`止度`/`床位数` 都落在这里。 */
export const NUMERIC_COL_MIN = 64
export const NUMERIC_COL_MAX = 84

/** 纯数字/金额/百分比（允许千分位与负号），用于判定「短数字列」。 */
const NUMERIC_VALUE_RE = /^-?[\d,]+(?:\.\d+)?%?$/

/**
 * 该列是否「纯数字列」（全部非空值都是数字/金额/百分比）。
 *
 * 页面用它决定表格列用 `width` 还是 `minWidth`：
 * 纯数字列必须用 width —— TDesign 会把富余宽度摊到 minWidth 列上，
 * 一旦单价列拿 minWidth，实测宽度就从 88 涨到 108，短数字列又虚胖了。
 */
export function isNumericColumn(values: ReadonlyArray<string | number | null | undefined>): boolean {
  let has = false
  for (const v of values) {
    if (v === null || v === undefined || String(v).trim() === '') continue
    has = true
    if (!NUMERIC_VALUE_RE.test(String(v))) return false
  }
  return has
}

/**
 * 单个字符串的**渲染宽度估算**（不含 padding）。
 *
 * 中文/全角字符按 15px，ASCII 半角按 8px —— 与 `estimateColWidth` 同一口径，
 * 保证两套算法给出的宽度不会互相打架。
 */
export function textRenderWidth(text: unknown): number {
  const s = String(text ?? '')
  let w = 0
  for (const ch of s) w += ch.charCodeAt(0) > 255 ? 15 : 8
  return w
}

export interface AutoColumnWidthArgs {
  /** 表头文案 */
  label: string
  /** 当前页（或采样行）该列的渲染文本 */
  values: ReadonlyArray<string | number | null | undefined>
  /** 字段配置里的列宽：>0 固定；===0 自适应 */
  width?: number | null
  /** 自适应下限，默认 NUMERIC_COL_MIN(64) */
  minW?: number
  /** 自适应上限，默认 MAX_COL_WIDTH(600) */
  maxW?: number
}

/**
 * 计算一列的最终像素宽（全站唯一出口）。
 *
 * 纯数字列额外收紧到 64~84：一屏能放下更多列，且数字右对齐后视觉不散。
 * 其它列按「表头与最长内容取大 + 28 padding」计算，不做 150 封顶 ——
 * 这是「长文本不被截断」与「短数字不虚胖」能同时成立的关键。
 */
export function computeAutoColumnWidth(args: AutoColumnWidthArgs): number {
  const configured = Number(args.width) || 0
  // width > 0：严格落实用户配置（仍夹在安全区间，防 9999 撑爆表格）
  if (configured > 0) {
    return Math.min(Math.max(configured, MIN_COL_WIDTH), MAX_COL_WIDTH)
  }

  const headerW = textRenderWidth(args.label)
  let maxCellW = 0
  let allNumeric = true
  let hasValue = false
  for (const v of args.values) {
    if (v === null || v === undefined || String(v).trim() === '') continue
    hasValue = true
    const s = String(v)
    if (allNumeric && !NUMERIC_VALUE_RE.test(s)) allNumeric = false
    const w = textRenderWidth(s)
    if (w > maxCellW) maxCellW = w
  }

  // 纯数字列（且确有数值）：只容纳数字与表头，收紧到 64~84
  if (hasValue && allNumeric) {
    const want = Math.max(headerW, maxCellW) + 28
    const lo = args.minW ?? NUMERIC_COL_MIN
    const hi = args.maxW ?? NUMERIC_COL_MAX
    return Math.min(Math.max(Math.ceil(want), lo), Math.min(hi, NUMERIC_COL_MAX))
  }

  const want = Math.max(headerW, maxCellW) + 28
  const lo = args.minW ?? NUMERIC_COL_MIN
  const hi = args.maxW ?? MAX_COL_WIDTH
  return Math.min(Math.max(Math.ceil(want), lo), hi)
}
