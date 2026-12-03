/**
 * Demo 表单校验（第 89 轮，沙盒专属）。
 *
 * 设计原则（与 AGENTS.md §4 一致）：**只变色、不出红字**。
 * 因此校验函数只返回「哪些字段非法」的布尔映射，渲染层据此给控件加错误态，
 * 不生成任何提示文案块，避免把双列栅格挤变形。
 */
import { validateIdCard } from './idCard'

export interface ValidatableField {
  /** 字段名（即行数据的键） */
  name: string
  dataType: string
  required?: boolean
}

export type FormErrors = Record<string, boolean>

const BLANK = (v: unknown): boolean => {
  if (v === null || v === undefined) return true
  if (typeof v === 'string') return v.trim() === ''
  if (Array.isArray(v)) return v.length === 0
  return false
}

/** 纯数值（允许负号与小数，拒绝中英文、千分位逗号、空白混排）。 */
export const isNumericText = (v: unknown): boolean => {
  const s = String(v ?? '').trim()
  if (!s) return true // 空值交给必填规则判断
  return /^-?\d+(\.\d+)?$/.test(s)
}

/** 合法日期 YYYY-MM-DD；返回 Date 或 null。 */
export function parseDateText(v: unknown): Date | null {
  const s = String(v ?? '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null
  const [y, m, d] = s.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null
  return dt
}

const dayDiff = (a: Date, b: Date): number => Math.round(
  (Date.UTC(a.getUTCFullYear(), a.getUTCMonth(), a.getUTCDate())
    - Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate())) / 86400000,
)

/**
 * 逐字段校验。
 *
 * @param fields 当前卡片启用字段
 * @param form   表单值（键 = 字段名）
 * @param today  可注入当天，便于单测
 */
export function validateForm(
  fields: ReadonlyArray<ValidatableField>,
  form: Record<string, any>,
  today: Date = new Date(),
): FormErrors {
  const errors: FormErrors = {}
  const idValue = form['身份证号']
  const idResult = BLANK(idValue) ? null : validateIdCard(idValue, today)

  for (const f of fields) {
    const v = form[f.name]
    let bad = false

    // ① 必填
    if (f.required && BLANK(v)) bad = true

    // ② 数值 / 金额：非空时必须纯数值
    if (!bad && !BLANK(v) && (f.dataType === 'number' || f.dataType === 'amount')) {
      bad = !isNumericText(v)
    }

    // ③ 身份证：格式 + 校验码 + 不得未来
    if (!bad && f.name === '身份证号' && !BLANK(v)) {
      bad = !(idResult && idResult.ok)
    }

    // ④ 生日：合法日期 + 不得晚于当天 + 与身份证号出生日期一致
    if (!bad && f.name === '出生日期' && !BLANK(v)) {
      const d = parseDateText(v)
      if (!d) bad = true
      else if (dayDiff(d, today) > 0) bad = true
      else if (idResult && idResult.ok && idResult.info.birthday !== String(v).trim()) bad = true
    }

    if (bad) errors[f.name] = true
  }
  return errors
}

/** 校验是否整体通过。 */
export const isValid = (errors: FormErrors): boolean => Object.keys(errors).length === 0

/** 身份证号 → 出生日期联动（合法时回填，非法时清空，避免脏值互相污染）。 */
export function syncBirthdayFromIdCard(form: Record<string, any>): void {
  const r = validateIdCard(form['身份证号'])
  if (r.ok) form['出生日期'] = r.info.birthday
}
