/**
 * Demo 抽屉的列数映射（第 91 轮，沙盒专属）。
 *
 * 需求：编辑抽屉的表单与附件网格**共用同一列数**，随容器宽度自适应：
 *   · 常规宽度 → 2 列；
 *   · 抽屉被拖宽到宽屏 → 3 列；
 *   · 左侧展开附件预览（右侧只剩半宽）→ 1 列。
 *
 * 阈值取 1020 / 560，与生产 `BusinessSplitDetailDrawer` 的 `@container` 断点一致
 * （那一份是 CSS Container Query，这边是 JS 实测宽度 —— 因为附件网格需要
 * 与表单列数严格同步，纯 CSS 无法把列数传给子元素）。
 */

/** 3 列阈值（与 BusinessSplitDetailDrawer 的 @container min-width 对齐）。 */
export const FORM_WIDE_MIN = 1020
/** 2 列阈值：再窄就退化为单列，避免标签 + 控件挤在一起。 */
export const FORM_NARROW_MIN = 560

export type FormColumns = 1 | 2 | 3

/**
 * @param width       表单容器实测内宽（px）
 * @param previewOpen 左侧附件预览是否展开（展开时强制单列）
 */
export function formColumnsOf(width: number, previewOpen = false): FormColumns {
  if (previewOpen) return 1
  // 宽度未知（首帧尚未测量）按常规双列处理，避免列表一打开就塌成单列再弹回两列
  if (!Number.isFinite(width) || width <= 0) return 2
  if (width >= FORM_WIDE_MIN) return 3
  if (width >= FORM_NARROW_MIN) return 2
  return 1
}

/** 附件网格列数 = 表单列数（每行附件卡片数与表单列数严格联动）。 */
export function attachmentColumnsOf(formColumns: FormColumns): FormColumns {
  return formColumns
}
