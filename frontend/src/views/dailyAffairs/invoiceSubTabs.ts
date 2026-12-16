/**
 * 发票管理（第 97 轮）卡片 / 子标签的唯一配置表。
 *
 * 为什么单独成文件并做成纯函数：
 *   1. 后端 `invoice_subtabs_migration.go` 的 `InvoiceEnergySubTabs` / `InvoiceMiscSubTabs`
 *      与这里必须**逐字一致**（Go 单测 + 前端 round97 单测交叉校验），
 *      分类名一旦漂移，迁移后的记录会从所有标签里消失（数据"看得见却找不到"）。
 *   2. 卡片计数、默认选中标签、默认当月区间都是纯计算，可 `tsx --test` 直接覆盖。
 *
 * 卡片结构（产品定版）：
 *   能耗发票（电/水/气/油） | 通行费发票（无子标签） | 其它票据（办公/快递/收据/其它发票） | 历史记录（系统卡）
 *
 * 第 97 轮同时废弃 `已收录发票` 汇总卡：它只提供"全部"这一个动作，
 * 而"全部"与「四张卡片的并集」等价，留着只会让人多点一次。
 */

export interface InvoiceCardDef {
  /** 卡片 key。无子标签的卡片，key 同时就是筛选用的分类名。 */
  key: string
  label: string
  /** TDesign 图标名（0.4.4 manifest 内已核验存在）。 */
  icon: string
  /** 子标签顺序；空数组表示该卡片没有子标签，直接筛选 key 本身。 */
  tabs: string[]
  /** 系统内置卡片：不可删除、无上传入口（历史记录）。 */
  system?: boolean
}

/** 能耗四子标签（与后端 InvoiceEnergySubTabs 一致）。 */
export const ENERGY_SUB_TABS = ['电费发票', '水费发票', '气费发票', '油费发票'] as const

/**
 * 其它票据五子标签（与后端 InvoiceMiscSubTabs 一致，第 117-B11 轮）。
 *
 * 修正两处：① `其它发票` → `其它`（字典已改名，硬编码旧名会让 80 张存量票
 * 掉进兜底桶、子标签点开「暂无数据」）；② 补 `电话费`（字典 sort_order=33
 * 真实存在，此前常量缺失导致该子标签不出现）。
 */
export const MISC_SUB_TABS = ['办公费', '快递费', '收据类', '电话费', '其它'] as const

/** 历史记录卡片的 key（页面据此切换成文件台账视图）。 */
export const HISTORY_CARD_KEY = 'history'

/** 四张固定卡片，顺序即页面顺序。 */
export const INVOICE_CARDS: readonly InvoiceCardDef[] = [
  { key: '能耗发票', label: '能耗发票', icon: 'thunder', tabs: [...ENERGY_SUB_TABS] },
  { key: '通行费发票', label: '通行费发票', icon: 'bill', tabs: [] },
  { key: '其它票据', label: '其它票据', icon: 'file-unknown', tabs: [...MISC_SUB_TABS] },
  // key 用英文 `history`（= HISTORY_CARD_KEY），label 才是中文「历史记录」。
  // 卡片高亮与面板渲染都读 activeCard，两者必须同一个值 —— 曾用中文名做 key，
  // 结果点击后卡片亮起、页面却还停在发票列表（第 97 轮真机自查发现）。
  { key: HISTORY_CARD_KEY, label: '历史记录', icon: 'history', tabs: [], system: true },
]

/** 默认激活的卡片：能耗发票（第一张有效业务卡片）。 */
export const DEFAULT_CARD_KEY = '能耗发票'

export function cardOf(key: string): InvoiceCardDef | undefined {
  return INVOICE_CARDS.find((c) => c.key === key)
}

export function subTabsOf(key: string): string[] {
  return cardOf(key)?.tabs || []
}

export function isSystemCard(key: string): boolean {
  return !!cardOf(key)?.system
}

/**
 * 卡片默认选中的分类：有子标签取第一个子标签，否则取卡片 key 本身。
 * 历史记录没有分类维度，返回空串。
 */
export function defaultCategoryOf(key: string): string {
  const card = cardOf(key)
  if (!card || card.system) return ''
  return card.tabs.length ? card.tabs[0] : card.key
}

/**
 * 反查某分类属于哪张卡片。
 *
 * 迁移后的记录分类一定是子标签名或通行费发票；未命中时回落到第一张卡片，
 * 保证「从 URL/旧存档带进来的分类」不会让页面停在无卡片激活的空白态。
 */
export function cardKeyOfCategory(category: string): string {
  const name = String(category || '').trim()
  if (!name) return DEFAULT_CARD_KEY
  for (const c of INVOICE_CARDS) {
    if (c.key === name) return c.key
    if (c.tabs.includes(name)) return c.key
  }
  return DEFAULT_CARD_KEY
}

/** 全部子标签/卡片分类名（不含历史记录）。用于"这两列是否同源"类断言。 */
export function invoiceCategoryNames(): string[] {
  const out: string[] = []
  for (const c of INVOICE_CARDS) {
    if (c.system) continue
    if (c.tabs.length) out.push(...c.tabs)
    else out.push(c.key)
  }
  return out
}

/**
 * 当前自然月的首末日（YYYY-MM-DD）。
 *
 * 用 `new Date(y, m + 1, 0)` 取"下月第 0 天"，闰年 2 月自动 29 天；
 * 不用 30/31 硬编码，也不用 `toISOString()`（会把本地时间转 UTC，月初可能退回上个月）。
 */
export function defaultMonthRange(now: Date = new Date()): [string, string] {
  const y = now.getFullYear()
  const m = now.getMonth()
  const pad = (n: number) => String(n).padStart(2, '0')
  const first = `${y}-${pad(m + 1)}-01`
  const lastDay = new Date(y, m + 1, 0).getDate()
  const last = `${y}-${pad(m + 1)}-${pad(lastDay)}`
  return [first, last]
}

/**
 * 滚动最近一个月：今天往前推 1 个自然月 ~ 今天（YYYY-MM-DD）。
 *
 * 第 101 轮替代「当前自然月」：发票核对天然按滚动窗口进行（近一个月），
 * 而「月初至月末」会让月初打开页面只剩一两天数据，用户以为票丢了。
 *
 * 边界处理（实测口径）：
 *   - 跨年：1-15 → 上年 12-15 ~ 今年 1-15；
 *   - 大月推小月：3-31 → 2-28（闰年 2-29），按**目标月最大天数**收敛，
 *     绝不让 Date 自动进位到 3-03（那会把窗口起点推到未来）；
 *   - 不使用 `toISOString()`（会转 UTC，月初可能退回上个月）。
 */
export function defaultRollingMonthRange(now: Date = new Date()): [string, string] {
  const pad = (n: number) => String(n).padStart(2, '0')
  const y = now.getFullYear()
  const m = now.getMonth() // 0-based
  const d = now.getDate()

  const fromYear = m === 0 ? y - 1 : y
  const fromMonth = m === 0 ? 11 : m - 1
  const daysInFromMonth = new Date(fromYear, fromMonth + 1, 0).getDate()
  const fromDay = Math.min(d, daysInFromMonth)

  return [
    `${fromYear}-${pad(fromMonth + 1)}-${pad(fromDay)}`,
    `${y}-${pad(m + 1)}-${pad(d)}`,
  ]
}

/**
 * 卡片计数：有子标签的卡片是各子标签之和，无子标签的卡片取自身。
 * `countOf` 由调用方注入（概览接口的 by_category 聚合）。
 */
export function cardCountOf(key: string, countOf: (name: string) => number): number {
  const card = cardOf(key)
  if (!card) return 0
  if (!card.tabs.length) return Math.max(0, countOf(card.key))
  return card.tabs.reduce((sum, t) => sum + Math.max(0, countOf(t)), 0)
}