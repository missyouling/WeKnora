/**
 * Demo 列表排序（第 91 轮，沙盒专属）。
 *
 * 需求：各卡片列表初始加载与重置筛选后，默认按主排序键**升序**排列
 * （`YG-2026-001` → `YG-2026-015`），而不是按内存数组的插入顺序。
 *
 * 排序键用「编号」：验收口径就是编号序列本身，且编号是台账的天然次序
 * （同日多条记录、归档与在用混排时，日期相同无法定序）。
 * 日期做二级键，保证同编号前缀下的时间先后稳定可复现。
 */

/** 主排序键：编号升序（验收口径 `YG-2026-001 → YG-2026-015`）。 */
export const DEFAULT_SORT_KEY = '编号'
/** 同值时的二级键：日期。 */
export const SECONDARY_SORT_KEY = '日期'

export type SortOrder = 'asc' | 'desc'

function cmpText(a: unknown, b: unknown): number {
  const sa = String(a ?? '')
  const sb = String(b ?? '')
  if (!sa && !sb) return 0
  if (!sa) return 1
  if (!sb) return -1
  // 数字感知：`YG-2026-2` 排在 `YG-2026-10` 之前
  return sa.localeCompare(sb, 'zh-CN', { numeric: true })
}

/**
 * 稳定排序（不修改入参）。
 *
 * @param rows  原始行
 * @param key   主排序键（空串表示不排序，原样返回）
 * @param order 升序 / 降序
 */
export function sortRowsForList<T extends Record<string, any>>(
  rows: readonly T[],
  key: string = DEFAULT_SORT_KEY,
  order: SortOrder = 'asc',
): T[] {
  const list = rows.slice()
  if (!key) return list
  const dir = order === 'desc' ? -1 : 1
  return list.sort((a, b) => {
    const primary = cmpText(a?.[key], b?.[key])
    if (primary !== 0) return primary * dir
    const secondary = cmpText(a?.[SECONDARY_SORT_KEY], b?.[SECONDARY_SORT_KEY])
    return secondary * dir
  })
}
