/**
 * 发票卡片 / 胶囊分组的运行时数据层（第 98 轮）。
 *
 * 为什么要把「静态常量」升级成「响应式数据层」：
 *   第 97 轮的 `INVOICE_CARDS` 是写死的 4 张卡，只能通过改代码加卡片；
 *   第 98 轮要求用户在页面上悬停 3 秒即可新增分类卡、长按 3 秒改名/删除，
 *   卡片与胶囊必须来自后端（`fleet_cert_groups` + `fleet_categories.group_id`）。
 *
 * 三层职责：
 *   ① 纯函数（`normalizeCards` / `cardOfCards` / `defaultCategoryOfCards` …）
 *      —— 无副作用、可被 `round98.test.ts` 直接覆盖；
 *   ② store（`useInvoiceCards`）—— 单例，负责一次拉取、跨组件共享、失败降级；
 *   ③ 常量（`INVOICE_CARDS`）—— 仅在接口失败/首屏未就绪时兜底，保证页面不空白。
 *
 * 铁律：卡片与胶囊的**顺序**由后端 sort_order 决定，前端不再排序；
 * 前端只在「后端返回空数组」时退回静态常量（全新部署尚未跑迁移的场景）。
 */
import { computed, ref } from 'vue'
import { listInvoiceCards, type InvoiceCardRow, type InvoiceCardCategory } from '@/api/fleet'

export interface InvoiceCard {
  /** 卡片 id（内置卡固定 id，自定义卡为 `invoice-card-<rand>`）。 */
  key: string
  /** 后端卡片行 id（自定义卡与 key 相同；历史记录卡 key 归一成 history 而 id 保留原值）。 */
  id: string
  label: string
  icon: string
  /** 该卡片下的胶囊分组名（顺序即方块标签顺序）。 */
  tabs: string[]
  /** 系统卡（历史记录）：不可改名/删除、无上传入口。 */
  system: boolean
  /** 内置卡（含系统卡）：不可改名/删除。 */
  builtin: boolean
  /** 每个胶囊的记录数（删除守卫与计数展示同源）。 */
  recordCounts: Record<string, number>
}

/** 历史记录卡片的固定 key（页面据此切换成文件台账视图）。 */
export const HISTORY_CARD_KEY = 'history'

/** 默认激活的卡片：第一张业务卡片（由卡片集合决定，这里是兜底值）。 */
export const DEFAULT_CARD_KEY = 'invoice-card-energy'

/** 当前自然月首末日（YYYY-MM-DD）。 */
export { defaultMonthRange, defaultRollingMonthRange } from './invoiceSubTabs'

/** 卡片图标：按名称推断，自定义卡回落到通用文件图标。 */
const CARD_ICONS: Record<string, string> = {
  能耗发票: 'thunder',
  通行费发票: 'bill',
  其它票据: 'file-unknown',
  历史记录: 'history',
}

export function iconOfCard(name: string): string {
  return CARD_ICONS[String(name || '').trim()] || 'file'
}

/**
 * 后端卡片行 → 前端卡片模型。
 *
 * 关键映射：历史记录卡在后端 id 是 `invoice-card-history`，但页面所有逻辑
 * （列表切换、面板渲染、上传锁定）都按 `HISTORY_CARD_KEY` 判断，因此这里
 * 必须把 system 卡的 key 归一成 `history`，否则点击历史卡时列表不会切换。
 */
export function normalizeCards(rows: readonly InvoiceCardRow[] | undefined | null): InvoiceCard[] {
  const list = Array.isArray(rows) ? rows : []
  const out = list.map((r) => {
    const system = !!r.system
    const id = String(r.id || r.name || '')
    return {
      key: system ? HISTORY_CARD_KEY : id,
      id,
      label: String(r.name || ''),
      icon: iconOfCard(String(r.name || '')),
      tabs: (r.categories || []).map((c: InvoiceCardCategory) => String(c.name || '')).filter(Boolean),
      system,
      builtin: !!r.builtin || system,
      recordCounts: Object.fromEntries(
        (r.categories || []).map((c: InvoiceCardCategory) => [String(c.name || ''), Number(c.record_count) || 0]),
      ),
    }
  })
  // 历史记录恒置末（见 orderCardsHistoryLast 的注释）
  return orderCardsHistoryLast(out)
}

export function cardOfCards(cards: readonly InvoiceCard[], key: string): InvoiceCard | undefined {
  return cards.find((c) => c.key === key)
}

/** 卡片默认选中的胶囊：有胶囊取第一个，无胶囊取卡片名自身；系统卡返回空串。 */
export function defaultCategoryOfCards(cards: readonly InvoiceCard[], key: string): string {
  const card = cardOfCards(cards, key)
  if (!card || card.system) return ''
  return card.tabs.length ? card.tabs[0] : card.label
}

/** 反查某分类属于哪张卡片（未命中时回落到第一张非系统卡）。 */
export function cardKeyOfCategoryIn(cards: readonly InvoiceCard[], category: string): string {
  const name = String(category || '').trim()
  const business = cards.filter((c) => !c.system)
  const fallback = business[0]?.key || cards[0]?.key || ''
  if (!name) return fallback
  for (const c of cards) {
    if (c.label === name) return c.key
    if (c.tabs.includes(name)) return c.key
  }
  return fallback
}

/** 卡片计数：有胶囊时是各胶囊之和，否则取自身（按分类名命中）。 */
export function cardCountOfCards(
  cards: readonly InvoiceCard[], key: string, countOf: (name: string) => number,
): number {
  const card = cardOfCards(cards, key)
  if (!card) return 0
  if (!card.tabs.length) return Math.max(0, countOf(card.label))
  return card.tabs.reduce((sum, t) => sum + Math.max(0, countOf(t)), 0)
}

/** 全部业务分类名（不含系统卡），用于筛选器与上传选项。 */
export function categoryNamesOfCards(cards: readonly InvoiceCard[]): string[] {
  const out: string[] = []
  for (const c of cards) {
    if (c.system) continue
    if (c.tabs.length) out.push(...c.tabs)
    else out.push(c.label)
  }
  return out
}

/**
 * 卡片顺序兜底：历史记录恒为最后一位（第 99 轮）。
 *
 * 后端 `buildInvoiceCardDTOs` 已做同样的事（moveHistoryCardLast），这里是**前端兜底**：
 *  · 接口缓存 / 旧版本后端返回的顺序可能是「历史记录在中间」；
 *  · 本地乐观更新（新增卡片后 setInvoiceCards）拿到的数组顺序不一定可靠。
 * 两处都做是因为卡片栏语义是产品定版的硬约束（`[...业务卡片, 历史记录]`），
 * 不能因为一次接口异常就错位。
 */
export function orderCardsHistoryLast(cards: readonly InvoiceCard[]): InvoiceCard[] {
  const business = cards.filter((c) => !c.system)
  const system = cards.filter((c) => c.system)
  return [...business, ...system]
}

// ---------------------------------------------------------------------------
// store：单例 + 一次拉取
// ---------------------------------------------------------------------------
/**
 * 卡片结构本地缓存键（第 107 轮）。
 *
 * 为什么需要它：`cards` 初值是空数组时，首屏 `overviewCards` 也是空数组，
 * `DashboardKpiGroup` 只能渲染 5 个**没有任何文字的灰色骨架块** ——
 * 真机反馈「顶部卡片一片空白，看不出是哪几张卡」。卡片结构（名称/图标/顺序）
 * 变化极低频，完全可以先用上次的快照渲染出完整标题与排版，
 * 只有**计数**等接口返回。
 */
const CACHE_KEY = 'weknora:invoice-cards:v1'

/** 读缓存：任何异常（隐私模式/脏数据）都返回空数组，绝不抛错。 */
export function readCachedCards(): InvoiceCard[] {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return []
    const rows = JSON.parse(raw)
    if (!Array.isArray(rows) || !rows.length) return []
    return normalizeCards(rows as InvoiceCardRow[])
  } catch {
    return []
  }
}

/** 写缓存：只存后端原始行（不含运行时派生的 recordCounts 语义假设）。 */
export function writeCachedCards(rows: readonly InvoiceCardRow[]): void {
  try {
    if (!Array.isArray(rows) || !rows.length) return
    localStorage.setItem(CACHE_KEY, JSON.stringify(rows))
  } catch {
    // 超配额/隐私模式：缓存只是加速，失败不影响功能
  }
}

/** 首屏同步初值：缓存优先，其次静态兜底四卡。**永不为空数组**。
 *  必须放在 `fallbackCards()` 之后调用，否则 `FALLBACK_ROWS` 处于 TDZ。 */
function initialCards(): InvoiceCard[] {
  const cached = readCachedCards()
  return cached.length ? cached : fallbackCards()
}


/** 兜底卡片（接口失败时保证页面不空白；与第 97 轮静态常量同构）。 */
const FALLBACK_ROWS: InvoiceCardRow[] = [
  {
    id: 'invoice-card-energy', name: '能耗发票', builtin: true, system: false, sort_order: 10,
    categories: ['电费发票', '水费发票', '气费发票', '油费发票'].map((n, i) => ({
      id: `fallback-energy-${i}`, name: n, sort_order: i, field_count: 0, record_count: 0,
    })),
  },
  {
    id: 'invoice-card-toll', name: '通行费发票', builtin: true, system: false, sort_order: 20,
    categories: [{ id: 'fallback-toll', name: '通行费发票', sort_order: 0, field_count: 0, record_count: 0 }],
  },
  {
    id: 'invoice-card-misc', name: '其它票据', builtin: true, system: false, sort_order: 30,
    categories: ['办公费', '快递费', '收据类', '电话费', '其它'].map((n, i) => ({
      id: `fallback-misc-${i}`, name: n, sort_order: i, field_count: 0, record_count: 0,
    })),
  },
  {
    id: 'invoice-card-history', name: '历史记录', builtin: true, system: true, sort_order: 40,
    categories: [],
  },
]

export function fallbackCards(): InvoiceCard[] {
  return normalizeCards(FALLBACK_ROWS)
}

// store 状态必须在此处初始化 —— `initialCards()` 会调用 `fallbackCards()`，
// 而后者依赖上方的 `FALLBACK_ROWS`；把 ref 放在 const 之前会触发 TDZ。
const cards = ref<InvoiceCard[]>(initialCards())
const loaded = ref(false)
let inflight: Promise<InvoiceCard[]> | null = null

/**
 * 拉取卡片（并发去重）。
 *
 * @param force true = 忽略缓存重新请求（增删改卡片后必须传 true）
 */
export async function loadInvoiceCards(force = false): Promise<InvoiceCard[]> {
  if (!force && loaded.value && cards.value.length) return cards.value
  if (inflight) return inflight
  inflight = (async () => {
    try {
      const res: any = await listInvoiceCards()
      const rows: InvoiceCardRow[] = Array.isArray(res?.data) ? res.data : []
      cards.value = rows.length ? normalizeCards(rows) : fallbackCards()
      // 只缓存「后端真实返回」的结构：兜底四卡是硬编码，缓存它没有收益
      // （下次仍然会走同样的兜底），还会在用户真正建卡后短暂显示旧结构。
      if (rows.length) writeCachedCards(rows)
    } catch {
      // 接口不可用（离线 / 未部署）时退回静态四卡，页面仍可操作
      if (!cards.value.length) cards.value = fallbackCards()
    } finally {
      loaded.value = true
      inflight = null
    }
    return cards.value
  })()
  return inflight
}

/** 本地乐观更新（增删改成功后由调用方塞入后端返回的最新卡片）。 */
export function setInvoiceCards(rows: readonly InvoiceCardRow[]): InvoiceCard[] {
  cards.value = rows.length ? normalizeCards(rows) : fallbackCards()
  loaded.value = true
  if (rows.length) writeCachedCards(rows)
  return cards.value
}

export function useInvoiceCards() {
  return {
    cards,
    loaded,
    /** 当前是否已有可用数据（含兜底）。 */
    ready: computed(() => cards.value.length > 0),
    load: loadInvoiceCards,
    set: setInvoiceCards,
  }
}
