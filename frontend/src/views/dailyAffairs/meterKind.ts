/**
 * 表计类型（meter_kind）归一（第 80 轮）。
 *
 * 为什么必须有这层：第 77 轮把「用途」改名为「表计类型」，并把库里的历史值
 * `production` 统一归一成中文 `工商业`。但前端 `MeterSettingsPanel` 的分组键
 * 仍取自 `meterKinds` 内置项 `{ value: 'production', label: '工商业' }`，
 * 于是 `groups.find(g => g.key === m.meter_kind)` 永远匹配不到 `工商业` ——
 * 设置页「工业表计」电表 6 张、水表 4 张、气表 1 张全部显示「暂无」。
 *
 * 这不是数据丢失：`utility_meters` 里 11 张表完好无损。本模块把
 * 「旧值 production / 新值 工商业 / 空值」统一收敛到同一个分组键，
 * 让 UI、筛选、核算三处都用同一口径。
 */

/** 工业表计（非宿舍/非公租房）的**规范分组键**。 */
export const INDUSTRIAL_METER_KIND = '工商业'

/** 第 77 轮之前的历史值，必须与 `工商业` 视为同一类。 */
const LEGACY_INDUSTRIAL_KINDS = new Set(['production', '工业', 'industrial'])

/** 「全部类型」筛选哨兵值。
 *
 * TDesign `<t-select>` 在 `value === ''` 时判定为未选中并显示 placeholder，
 * 于是「全部类型」选中后框内反而空白。必须用非空哨兵，请求时再翻译成「不限」。
 */
export const METER_KIND_ALL_SENTINEL = '__all__'

/**
 * 归一表计类型到**分组键**。
 *
 * - 历史/别名的工业值 → `工商业`
 * - 其余（dorm / custom1 / 用户自定义）原样保留
 * - 空值 → 空串（调用方按「未分类」处理，绝不默认成工商业）
 */
export function meterKindOf(raw: unknown): string {
  const s = String(raw ?? '').trim()
  if (!s) return ''
  if (LEGACY_INDUSTRIAL_KINDS.has(s)) return INDUSTRIAL_METER_KIND
  return s
}

/** 两个表计类型是否属于同一分组（归一后比较）。 */
export function sameMeterKind(a: unknown, b: unknown): boolean {
  const ka = meterKindOf(a)
  const kb = meterKindOf(b)
  return ka !== '' && ka === kb
}

/**
 * 筛选下拉选项：首项固定为「全部类型 / __all__」，其余为去重后的真实类型。
 *
 * 传入的类型会先归一，`production` 与 `工商业` 只保留一条。
 */
export function meterKindFilterOptions(
  kinds: readonly unknown[],
): Array<{ label: string; value: string }> {
  const out: Array<{ label: string; value: string }> = [
    { label: '全部类型', value: METER_KIND_ALL_SENTINEL },
  ]
  const seen = new Set<string>()
  for (const raw of kinds) {
    const key = meterKindOf(raw)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push({ label: key, value: key })
  }
  return out
}

/** 筛选值是否代表「不限条件」。 */
export function isMeterKindAll(value: unknown): boolean {
  return String(value ?? '') === METER_KIND_ALL_SENTINEL || String(value ?? '').trim() === ''
}

/** 把筛选值翻译成后端过滤参数（不限时返回空串，由调用方省略该参数）。 */
export function meterKindQueryOf(value: unknown): string {
  return isMeterKindAll(value) ? '' : meterKindOf(value)
}
