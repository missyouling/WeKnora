/**
 * 积木空态判据（第 117-C 轮抽出）。
 *
 * 三处都要判断「这张图有没有真数据」：蓝图主/辅槽位、固定卡片、问数临时卡片。
 * 分散写会漂移（比如主图用 `current.some(>0)`、排行用 `length`），
 * 于是同一份数据在不同区块一个显示空态、一个显示空白画布。
 *
 * 判据原则：**看该积木真正消费的字段**，且要求「有非零值」而不是「数组非空」——
 * 后端经常返回 12 个 0（该年无数据），数组非空但画出来是一片空白。
 */
import type { AnalyticsWidgetData, BlueprintWidget } from '@/api/invoice-analytics'

/** 数组里是否存在 > 0 的数值。 */
function hasPositive(arr?: unknown[]): boolean {
  if (!Array.isArray(arr)) return false
  return arr.some((v) => Number(v) > 0)
}

/** 该积木在当前数据下是否应显示空态。 */
export function isWidgetEmpty(widget: BlueprintWidget, data: AnalyticsWidgetData | null): boolean {
  if (!data) return true
  switch (widget.type) {
    case 'period_compare':
      return !hasPositive(data.current)
    case 'cumulative_compare':
      return !hasPositive(data.cum_current)
    case 'multi_series_trend':
      return !(data.series || []).some((s) => hasPositive(s.values))
    case 'dimension_rank':
      return !(data.rank_items || []).length
    case 'breakdown_donut':
      return !(data.breakdown || []).length
    case 'linked_compare_table':
      return !(data.table_rows || []).length
    default:
      return true
  }
}

/**
 * 「单色死环」判据：构成图只有 1 个扇区时没有信息量。
 *
 * 后端规则层已有一条硬约束（基数 = 1 不画环形图），但画像统计的是**全库**分类基数，
 * 于是「通行费」这种单分类卡片仍会拿到只有一个扇区的环形图。
 * 这里按实际数据兜底：不进入布局，省出的槽位让另一张辅助图铺满。
 */
export function isDeadRing(widget: BlueprintWidget, data: AnalyticsWidgetData | null): boolean {
  if (widget.type !== 'breakdown_donut') return false
  return (data?.breakdown || []).length < 2
}