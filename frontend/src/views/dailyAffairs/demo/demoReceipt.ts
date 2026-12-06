/**
 * 票据分页沙盒工具（第 95 轮，Demo 专属）。
 *
 * 三个纯函数，全部可单测：
 *   · `splitReceiptPages` —— 一份多页 PDF 拆成 N 条独立票据记录；
 *   · `receiptPageLabel`  —— 只有**多页来源**才挂 `P1 / P2`，单页票据必须为空串；
 *   · `pdfSrcOf`          —— 生成 `#page=N&view=FitH&navpanes=0` 页码锚点。
 *
 * 为什么把分页标与锚点放进独立文件：验收口径就是「单页严禁 P1」「P2 必须定位到
 * 第 2 页」，放在组件里只能靠真机逐像素看，抽成纯函数后 `round95` 单测可直接锁死。
 */

export interface ReceiptPage {
  /** 页序号（1 起） */
  pageNo: number
  /** 来源文件总页数 */
  pageCount: number
}

/** 一份多页 PDF → 每条独立票据记录的分页信息。 */
export function splitReceiptPages(pageCount: number): ReceiptPage[] {
  const n = Math.max(1, Math.floor(Number(pageCount) || 1))
  return Array.from({ length: n }, (_, i) => ({ pageNo: i + 1, pageCount: n }))
}

/**
 * 分页标：多页来源返回 `P1` / `P2`，单页来源返回空串。
 *
 * 需求原文：「同源多页挂载分页标 P1 / P2，单页票据严禁挂 P1」。
 * 因此判据只能是 `pageCount > 1`，不能看 `pageNo`（单页的 pageNo 也是 1）。
 */
export function receiptPageLabel(pageNo: number, pageCount: number): string {
  const total = Math.floor(Number(pageCount) || 1)
  if (total <= 1) return ''
  const no = Math.min(Math.max(Math.floor(Number(pageNo) || 1), 1), total)
  return `P${no}`
}

/**
 * 真实 PDF 的阅读器地址。
 *
 * 不传 page（或 page <= 0）→ 整本按宽度自适应；传了页码 → 直接定位到该页。
 * `view=FitH` 保证最窄抽屉下也没有横向滚动条，`navpanes=0` 关掉左侧缩略图栏。
 */
export function pdfSrcOf(base: string, page?: number): string {
  const b = String(base || '').replace(/#.*$/, '')
  const no = Math.floor(Number(page) || 0)
  return no > 0 ? `${b}#page=${no}&view=FitH&navpanes=0` : `${b}#view=FitH&navpanes=0`
}

/** 明细行钩稽：数量 × 单价 → 小计（分转元前的浮点安全写法）。 */
export function lineSubtotal(qty: unknown, price: unknown): number {
  const q = Number(qty) || 0
  const p = Number(price) || 0
  if (!Number.isFinite(q) || !Number.isFinite(p)) return 0
  // 保留两位小数，避免 0.1 * 3 之类的浮点尾巴干扰「合计回填主表」的等值断言
  return Math.round(q * p * 100) / 100
}