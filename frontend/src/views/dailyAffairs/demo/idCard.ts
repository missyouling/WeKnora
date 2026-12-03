/**
 * 18 位居民身份证校验（第 89 轮，Demo 沙盒专属）。
 *
 * 采用 **ISO 7064:1983 MOD 11-2**（即 GB 11643-1999 规定的校验码算法；
 * 需求文档中写作「GB 11640」，该编号对应的是另一份标准，此处以算法本身为准）。
 *
 * 校验三件事：
 *   ① 结构：17 位数字 + 1 位校验字符（数字或 X/x）；
 *   ② 校验码：加权求和后对 11 取模，映射 '10X98765432'；
 *   ③ 出生日期：第 7~14 位必须是真实存在的日期，且不晚于今天。
 */

const WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2] as const
const CHECK_CHARS = '10X98765432'

export interface IdCardInfo {
  /** 出生日期 YYYY-MM-DD */
  birthday: string
  /** 性别（第 17 位奇数为男） */
  gender: '男' | '女'
  /** 校验码 */
  checkChar: string
}

export type IdCardResult =
  | { ok: true; info: IdCardInfo }
  | { ok: false; reason: 'empty' | 'length' | 'charset' | 'birthday' | 'future' | 'checksum' }

const isRealDate = (y: number, m: number, d: number): boolean => {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

/** 计算 18 位号码应得的校验字符（入参为前 17 位）。 */
export function idCardCheckChar(first17: string): string {
  let sum = 0
  for (let i = 0; i < 17; i++) sum += Number(first17[i]) * WEIGHTS[i]
  return CHECK_CHARS[sum % 11]
}

/** 完整校验；today 可注入，便于单测固定「当天」。 */
export function validateIdCard(raw: unknown, today: Date = new Date()): IdCardResult {
  const s = String(raw ?? '').trim()
  if (!s) return { ok: false, reason: 'empty' }
  if (s.length !== 18) return { ok: false, reason: 'length' }
  if (!/^\d{17}[\dXx]$/.test(s)) return { ok: false, reason: 'charset' }

  const y = Number(s.slice(6, 10))
  const m = Number(s.slice(10, 12))
  const d = Number(s.slice(12, 14))
  if (!isRealDate(y, m, d)) return { ok: false, reason: 'birthday' }

  const birthday = `${s.slice(6, 10)}-${s.slice(10, 12)}-${s.slice(12, 14)}`
  const bd = new Date(Date.UTC(y, m - 1, d))
  const now = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())
  if (bd.getTime() > now) return { ok: false, reason: 'future' }

  const expect = idCardCheckChar(s.slice(0, 17))
  if (s.slice(17).toUpperCase() !== expect) return { ok: false, reason: 'checksum' }

  return {
    ok: true,
    info: { birthday, gender: Number(s[16]) % 2 === 1 ? '男' : '女', checkChar: expect },
  }
}

/** 从合法身份证号取出生日期；不合法返回空串。 */
export function birthdayOfIdCard(raw: unknown): string {
  const r = validateIdCard(raw)
  return r.ok ? r.info.birthday : ''
}

/** 生成校验位正确的示例号码（仅用于 Demo 造数，不涉及真实公民信息）。 */
export function makeDemoIdCard(first17: string): string {
  return `${first17}${idCardCheckChar(first17)}`
}
