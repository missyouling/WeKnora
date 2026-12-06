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
//   · width === 0          → naturalWidth = max(headerMinWidth, contentWidth, 64)
//                           其中 headerMinWidth = measure(label) + 24 + 10，
//                                contentWidth  = measure(最长采样) + 24 + 8（长文本夹 260）
//
// 第 81 轮修正（上一轮的两处偏差）：
//   ① 纯数字列曾被强行封顶 84px —— 5 字表头（垃圾处置费 / 二次供水费 /
//      污水处理费）在 84px 里放不下，表头被省略。现改为**表头零截断硬下限**：
//      任何列的自然宽都 >= measure(表头) + 24 + 10，与是否数字列无关。
//   ② 富余宽度不再靠 minWidth 倾倒给文本列（那会让「抄表人」虚胖到 108px），
//      改为所有列显式 width + `distributeSurplus` 克制均摊（每列 <=16px），
//      残余空白交给页面追加的 `__spacer__` 弹性列。
// ---------------------------------------------------------------------------

/** 单元格左右 padding 之和（t-size-s 实测 12 + 12）。 */
/**
 * 单元格横向 padding 之和（第 84 轮重校：24 → 18）。
 *
 * 24px 是按「th/td 各 12px」估的，实际 TDesign 默认是 th/td 各 8px +
 * 表格 1px 边框，合计约 17~18px。多估的 6px 乘以十几个短列，
 * 就是整行比内容宽出 100px 的来源。
 */
export const CELL_H_PADDING = 18
/** 表头额外缓冲：给排序图标与视觉呼吸留位。 */
export const HEADER_BUFFER = 6
/** 内容额外缓冲：防止字体渲染差异导致最后一字被省略。 */
export const CONTENT_BUFFER = 6
/** 长文本列上限：备注这类可折行列不参与撑宽，超过即夹住。 */
export const LONG_TEXT_CAP = 220
/** 任何列的自然宽下限。 */
export const MIN_NATURAL_WIDTH = 60

// ---------------------------------------------------------------------------
// 第 94 轮：胶囊 / 标签型列的额外宽（`<t-tag>` 自带的内距与图标，纯文本估算看不见）
//
// 真机现象：发票列表「提取状态」列显示 `提取成功` 时右侧边框贴到单元格边沿，
// 切到 `提取中` / `提取失败`（带 loading / close 图标）就被裁掉一截。
//
// 原因：`naturalWidthOf` 只按**文本**估宽（中文 13.5/字 + 单元格内距 18 + 缓冲 6），
// 而 `<t-tag>` 自己还有左右内距 8+8、1px 边框 ×2，以及状态图标（12px + 4px 间距）。
// 这些都不在文本宽度里，于是标签比单元格宽 4~20px。
//
// 图标按「恒定预留」而不是逐行判断：状态行会在 提取中 ↔ 提取成功 之间切换，
// 逐行算会让列宽随轮询抖动，视觉上像表格在抽搐。
// ---------------------------------------------------------------------------
/** 标签左右内距（`.biz-page .row-status-tag { padding: 0 8px }`）。 */
export const TAG_H_PADDING = 16
/** 标签上下/左右 1px 边框合计。 */
export const TAG_BORDER = 2
/** 状态图标位：12px 图标 + 4px 与文字的间距。 */
export const TAG_ICON = 16
/** 标签列相对纯文本列需要多留的宽度。 */
export const TAG_CHROME = TAG_H_PADDING + TAG_BORDER + TAG_ICON

/**
 * 标签列的内容宽：文本宽 + 标签自身 chrome + 单元格内距 + 缓冲。
 *
 * 与 `contentWidthOf` 同口径，只是额外加上 `TAG_CHROME`。
 */
function tagContentWidthOf(values: ReadonlyArray<string | number | null | undefined>): number {
  let maxW = 0
  for (const v of values) {
    if (v === null || v === undefined) continue
    const s = String(v).trim()
    if (!s) continue
    const w = textRenderWidth(s)
    if (w > maxW) maxW = w
  }
  if (maxW === 0) return 0
  return Math.ceil(maxW + TAG_CHROME + CELL_H_PADDING + CONTENT_BUFFER)
}

/**
 * 标签列的自适应自然宽 = max(表头下限, 标签内容宽, 64)。
 *
 * 表头（`提取状态`）本身就是纯文本，仍走 `headerMinWidthOf`；
 * 内容侧换成标签口径，保证 `<t-tag>` 左右边框 100% 完整、0px 裁切。
 */
export function tagNaturalWidthOf(
  label: string,
  values: ReadonlyArray<string | number | null | undefined>,
): number {
  const header = headerMinWidthOf(label)
  const content = Math.min(tagContentWidthOf(values), LONG_TEXT_CAP)
  return Math.max(header, content, MIN_NATURAL_WIDTH)
}

/** @deprecated 第 81 轮起不再对数字列单独封顶，保留导出仅为兼容旧引用。 */
export const NUMERIC_COL_MIN = MIN_NATURAL_WIDTH
/** @deprecated 同上：84px 封顶已废除（它截断 5 字表头）。 */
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
/**
 * 文本渲染宽度（第 84 轮按 13px 实际字体重校）。
 *
 * 旧值「中文 15 / 其余 8」是按 14px 粗估，比 TDesign 表格默认 13px 的
 * 实际渲染宽约 10%。偏大的估算叠加 14 个短列，会让整个表头比内容宽出
 * 一截 —— 表现为「紧凑列看着也不紧凑」。
 */
export function textRenderWidth(text: unknown): number {
  const s = String(text ?? '')
  let w = 0
  for (const ch of s) w += ch.charCodeAt(0) > 255 ? 13.5 : 7.8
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
  /** 表格容器宽度（仅作上下文，富余宽度由 distributeSurplus 处理） */
  containerWidth?: number
}

/**
 * 表头硬下限：`measure(label) + padding + buffer`。
 *
 * 这是「表头零省略」的唯一保证。5 字表头（垃圾处置费）→ 75 + 24 + 10 = 109px，
 * 上一轮被 84px 封顶后显示成「垃圾处置…」，就是缺了这道下限。
 */
export function headerMinWidthOf(label: string): number {
  return Math.ceil(textRenderWidth(label) + CELL_H_PADDING + HEADER_BUFFER)
}

/**
 * 内容宽：`measure(最长采样) + padding + buffer`，长文本按 LONG_TEXT_CAP 夹住。
 *
 * 空白/未采样时返回 0，由调用方与表头下限取大 —— 空表格也不该塌成 64px。
 */
function contentWidthOf(values: ReadonlyArray<string | number | null | undefined>): number {
  let maxW = 0
  for (const v of values) {
    if (v === null || v === undefined) continue
    const s = String(v).trim()
    if (!s) continue
    const w = textRenderWidth(s)
    if (w > maxW) maxW = w
  }
  if (maxW === 0) return 0
  return Math.ceil(maxW + CELL_H_PADDING + CONTENT_BUFFER)
}

/**
 * 一列的自适应自然宽 = max(表头下限, 内容宽, 64)。
 *
 * 注意这里**不区分数字列与文本列**：数字列的表头同样要完整显示，
 * 而数字内容本身窄（`5.22` 32px），自然宽会落到表头下限（64~82），
 * 所以「短数字列紧缩」与「表头不省略」可以同时成立。
 */
export function naturalWidthOf(
  label: string,
  values: ReadonlyArray<string | number | null | undefined>,
): number {
  const header = headerMinWidthOf(label)
  const content = Math.min(contentWidthOf(values), LONG_TEXT_CAP)
  return Math.max(header, content, MIN_NATURAL_WIDTH)
}

/**
 * 计算一列的最终像素宽（全站唯一出口）。
 *
 * `width > 0` → 严格取配置值（仅做 60~600 安全夹取，绝不因容器宽而拉伸）；
 * `width === 0`（或未配置） → `naturalWidthOf`。
 *
 * `containerWidth` 参数在此函数内**不参与计算** —— 富余宽度由
 * `distributeSurplus` 统一处理，避免「同一列在不同容器下算出不同宽」。
 * 保留该参数只是为了让调用方把上下文传进来（便于将来扩展）。
 */
export function computeAutoColumnWidth(args: AutoColumnWidthArgs): number {
  const configured = Number(args.width) || 0
  if (configured > 0) {
    return Math.min(Math.max(configured, MIN_COL_WIDTH), MAX_COL_WIDTH)
  }
  return naturalWidthOf(args.label, args.values)
}

/**
 * 带「内容形态」的列宽计算（第 94 轮）。
 *
 * 三条分支，与 `colWidthOf` 保持同一套口径（只是多了标签型）：
 *   · `kind === 'tag'`      → 内容侧按标签口径加宽（`<t-tag>` 的内距/边框/图标）
 *   · `dataType=textarea`   → 多行文本固定中等宽（内容自适应对整段文本无意义）
 *   · 其余                  → `computeAutoColumnWidth`（第 84 轮紧凑口径，不变）
 *
 * 用户显式配了 width 时三种分支都**严格听用户的**（第 84 轮口径），
 * 否则「字段设置里填 120 保存后变成 154」会成为新的口径漂移。
 */
export function columnWidthFor(
  args: AutoColumnWidthArgs & { kind?: 'text' | 'tag'; dataType?: string },
): number {
  const configured = Number(args.width) || 0
  if (args.kind === 'tag') {
    if (configured > 0) return Math.min(Math.max(configured, MIN_COL_WIDTH), MAX_COL_WIDTH)
    return tagNaturalWidthOf(args.label, args.values)
  }
  // 多行文本：与 colWidthOf 同口径（配置了 px 仍优先）
  if (args.dataType === 'textarea' && configured <= 0) return TEXTAREA_COL_WIDTH
  return computeAutoColumnWidth(args)
}

/**
 * 隐形弹性列 key（吸收表格右侧富余空白）。
 *
 * 为什么需要：所有数据列都给固定 `width` 后，表格总宽可能小于容器宽。
 * 若不给一个弹性列，TDesign 会把富余**按比例灌回数据列**（短列虚胖）；
 * 给一列无标题、无竖线、只吃富余的隐形列，视觉上就是右侧留白，
 * 且它不参与六同步（不进字段配置/筛选/导出/打印）。
 */
export const SPACER_COL_KEY = '__spacer__'

/**
 * 给列集合追加隐形弹性列（必须放在最后）。
 *
 * `minWidth: 1` + 不给 `width` 让 TDesign 把它当唯一的可伸展列；
 * 数据列全是固定宽，于是富余 100% 落在它身上。
 */
export function withSpacerColumn<T extends Record<string, any>>(cols: T[]): T[] {
  cols.push({
    colKey: SPACER_COL_KEY,
    title: '',
    minWidth: 1,
    cell: () => '',
    className: 'da-spacer-col',
  } as unknown as T)
  return cols
}

/**
 * 富余宽度分配 —— **第 84 轮起彻底归零，不再给任何数据列加宽**。
 *
 * 历史包袱：第 81 轮把「每列最多 +16px」当成克制方案，但只要容器比内容宽，
 * 十几个短列各吃 16px 就是 200+px 的虚胖（`使用单位` 配了 160 也会被顶宽）。
 * 用户要的是「紧凑优先」：固定列（配了 px）与自适应列（width=0）
 * **一律按自然/配置宽渲染**，富余空白 100% 交给最右侧隐形 `__spacer__` 列吸收。
 *
 * 保留函数签名是为了不改 10+ 个页面的调用点（返回值恒为全 0）。
 */
export function distributeSurplus(
  naturalWidths: ReadonlyArray<number>,
  _autoFlags: ReadonlyArray<boolean>,
  _containerWidth: number,
): number[] {
  return naturalWidths.map(() => 0)
}
