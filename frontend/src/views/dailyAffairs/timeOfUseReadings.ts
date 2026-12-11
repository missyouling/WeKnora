/**
 * 分时电表四时段（尖 / 峰 / 平 / 谷）读数口径 —— 纯函数，可单测。
 *
 * 数据契约（2026-10 存量实测，必须逐字一致）：
 *   · 后端字段：deep_prev/deep_curr、peak_prev/peak_curr、flat_prev/flat_curr、
 *     valley_prev/valley_curr（deep=尖、peak=峰、flat=平、valley=谷）；
 *   · 总起度 = 四段上期之和，总止度 = 四段本期之和
 *     （持睿工业分表1：22188 = 1859+5525+7411+7393，22635 = 1898+5634+7565+7538）；
 *   · 时段电量 = (止度 − 起度) × 倍率；总用电量 = 四段电量之和
 *     （(22635−22188) × 200 = 89,400）；
 *   · 金额口径：分时表单价为 0，金额只由补差（subsidy）构成 —— 与后端
 *     `computeMeterItem` 完全一致，因此**补差不进用电量**。
 */

export interface TouPeriod {
  /** 后端时段键（deep / peak / flat / valley） */
  key: string
  /** 界面标签（尖 / 峰 / 平 / 谷） */
  label: string
  /** 表单里的起度字段名 */
  prevKey: string
  /** 表单里的止度字段名 */
  currKey: string
}

export const TOU_PERIODS: readonly TouPeriod[] = [
  { key: 'deep', label: '尖', prevKey: 'deepPrev', currKey: 'deepCurr' },
  { key: 'peak', label: '峰', prevKey: 'peakPrev', currKey: 'peakCurr' },
  { key: 'flat', label: '平', prevKey: 'flatPrev', currKey: 'flatCurr' },
  { key: 'valley', label: '谷', prevKey: 'valleyPrev', currKey: 'valleyCurr' },
]

/** 两位小数四舍五入：与后端 round2 同口径，杜绝浮点尾差（0.30000000000000004）。 */
export function round2(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.round(n * 100) / 100
}

/** 倍率兜底：<=0 或非法一律按 1 处理（与后端 computeMeterItem 同口径）。 */
export function safeRate(rate: unknown): number {
  const n = Number(rate)
  return Number.isFinite(n) && n > 0 ? n : 1
}

/** 单时段电量：(止度 − 起度) × 倍率。 */
export function periodUsage(prev: unknown, curr: unknown, rate: unknown): number {
  return round2((Number(curr || 0) - Number(prev || 0)) * safeRate(rate))
}

export interface TouTotals {
  /** 总起度（四段上期之和） */
  prev: number
  /** 总止度（四段本期之和） */
  curr: number
  /** 总时段电量（四段电量之和） */
  usage: number
}

/** 合计行：总起度 / 总止度 / 总时段电量。 */
export function touTotals(form: Record<string, any>, rate: unknown): TouTotals {
  let prev = 0
  let curr = 0
  let usage = 0
  for (const p of TOU_PERIODS) {
    prev += Number(form?.[p.prevKey] || 0)
    curr += Number(form?.[p.currKey] || 0)
    usage += periodUsage(form?.[p.prevKey], form?.[p.currKey], rate)
  }
  return { prev: round2(prev), curr: round2(curr), usage: round2(usage) }
}

/** 止度小于起度的时段键（顺序固定：尖→峰→平→谷）。 */
export function invalidTouKeys(form: Record<string, any>): string[] {
  return TOU_PERIODS
    .filter((p) => Number(form?.[p.currKey] || 0) < Number(form?.[p.prevKey] || 0))
    .map((p) => p.key)
}

/**
 * 负电量提示文案：必须点名具体时段，用户才知道回去改哪一行。
 * 单个时段 → 「峰时段止度不能小于起度」；多个 → 「尖、谷时段止度不能小于起度」。
 */
export function touInvalidMessage(keys: string[]): string {
  const labels = TOU_PERIODS.filter((p) => keys.includes(p.key)).map((p) => p.label)
  if (!labels.length) return ''
  return `${labels.join('、')}时段止度不能小于起度`
}

/** 数字展示：整数不带小数点，其余保留两位（与列表子表同口径）。 */
export function fmtNum(v: unknown): string {
  const n = Number(v) || 0
  return Number.isInteger(n) ? String(n) : String(round2(n))
}

/** 千分位（合计行与大数展示用）。 */
export function fmtGrouped(v: unknown): string {
  const n = round2(Number(v) || 0)
  const s = Number.isInteger(n) ? String(n) : n.toFixed(2)
  const [int, frac] = s.split('.')
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return frac ? `${grouped}.${frac}` : grouped
}