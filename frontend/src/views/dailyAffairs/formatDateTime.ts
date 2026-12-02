/**
 * 列表 / 详情抽屉的时间戳统一格式化出口（第 46 轮）。
 *
 * 问题：后端返回 ISO8601 原串 `2026-11-07T20:12:33.37663+08:00`，
 * 直接 `String(v)` 上屏会露出 T、微秒小数和时区偏移。
 *
 * 铁律：**优先按字面截取**，不 `new Date()` 解析带时区的串 —— 后者会按
 * 浏览器本地时区偏移，同一条数据在 UTC+8 / UTC-5 会显示成不同日期。
 * 只有字面无法匹配时才退到 Date 的 UTC 分量做兜底。
 */

const pad = (n: number): string => String(n).padStart(2, '0')

/** `2026-11-07T20:12:33.37663+08:00` / `2018-07-01 00:00:00` / `2026/7/9 9:5` 通用前缀。 */
const LITERAL = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/

function parts(v: unknown): { y: number; m: number; d: number; hh: number; mm: number; ss: number; hasTime: boolean } | null {
  if (v === null || v === undefined || v === '') return null
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null
    return { y: v.getUTCFullYear(), m: v.getUTCMonth() + 1, d: v.getUTCDate(), hh: v.getUTCHours(), mm: v.getUTCMinutes(), ss: v.getUTCSeconds(), hasTime: true }
  }
  const s = String(v).trim()
  if (!s) return null
  const m = LITERAL.exec(s)
  if (m) {
    const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3])
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null
    return {
      y, m: mo, d,
      hh: m[4] === undefined ? 0 : Number(m[4]),
      mm: m[5] === undefined ? 0 : Number(m[5]),
      ss: m[6] === undefined ? 0 : Number(m[6]),
      hasTime: m[4] !== undefined,
    }
  }
  // 兜底：JS 可解析的其它形态（如 `Mon Nov 07 2026 ...`），用 UTC 分量避免时区漂移。
  const dt = new Date(s)
  if (Number.isNaN(dt.getTime())) return null
  return {
    y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate(),
    hh: dt.getUTCHours(), mm: dt.getUTCMinutes(), ss: dt.getUTCSeconds(), hasTime: true,
  }
}

/** ISO / 日期时间 → `YYYY-MM-DD HH:mm:ss`；空值或无法解析一律返回空串（绝不回显原串）。 */
export function formatDateTime(v: unknown): string {
  const p = parts(v)
  if (!p) return ''
  return `${p.y}-${pad(p.m)}-${pad(p.d)} ${pad(p.hh)}:${pad(p.mm)}:${pad(p.ss)}`
}

/** ISO / 日期时间 / 日期 → `YYYY-MM-DD`；空值或无法解析一律返回空串。 */
export function formatDate(v: unknown): string {
  const p = parts(v)
  if (!p) return ''
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`
}

/**
 * 按列名分派的单元格格式化：含「时间」输出到秒，含「日期」只输出年月日，
 * 其余原样返回（调用方负责 `—` 占位）。
 */
/**
 * 「带时间字样但语义是纯日期」的列：五险参保时间 / 出生日期 / 工作日期等。
 *
 * 这些值来自社保回盘 Excel（`2022-10-17 00:00:00`），直接走 formatDateTime
 * 会在列表里拖一条 `00:00:00` 尾巴（第 58 轮图 5）。它们本质是日期，
 * 统一只输出 `YYYY-MM-DD`。
 */
const DATE_ONLY_COL = /参保时间|出生日期|工作日期|参保日期|缴费起止|缴费起始|缴费终止|账单周期|账期|期间/

/**
 * 「截止 / 到期」类列：语义是纯日期。
 *
 * 第 84 轮新增 —— 交费截止、合同到期、保险到期这些字段名里不带「日期」二字，
 * 原来会被当成普通字符串原样输出，拖一条 `00:00:00` 尾巴。
 */
const DATE_DEADLINE = /截止|到期|有效期止|失效日期|终止日期/

export function formatCellDateTime(colKey: string, v: unknown, dataType?: string): string {
  const key = String(colKey || '')
  const dt = String(dataType || '').toLowerCase()
  // 第 84 轮：**类型优先**，不再靠列名猜。
  // 真机：`交费截止` 既不含「时间」也不含「日期」，原来落到 String(v) 原样上屏
  // `2026-11-09 00:00:00`；同一份数据里 `交费截止日期` 却能正确截断 —— 纯靠
  // 列名字面判断必然漏。现在 date 一律截到日，datetime 才保留时分秒。
  if (dt === 'date') return formatDate(v)
  if (dt === 'datetime') return formatDateTime(v)
  if (DATE_ONLY_COL.test(key)) return formatDate(v)
  // 「截止 / 到期」类即便没标 date 类型，语义也是纯日期
  if (DATE_DEADLINE.test(key)) return formatDate(v)
  if (/时间/.test(key)) return formatDateTime(v)
  if (/日期/.test(key)) return formatDate(v)
  return v === null || v === undefined ? '' : String(v)
}
