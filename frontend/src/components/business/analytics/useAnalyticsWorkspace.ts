/**
 * 智能分析工作台的统一状态（第 117-B 轮）。
 *
 * ============================ 为什么必须抽成 hook ============================
 *
 * 工作台有 6 个维度会同时变化：视角（scope）/ 粒度 / 年份 / 口径 / 同比开关 /
 * 剔除分类。它们任意一个变化都要重新拉聚合，且**响应可能乱序返回** ——
 * 用户连点左树（全局 → 电费 → 通行费）时，如果「全局」的响应最后到，
 * 页面就会停在全局数据上而左侧高亮在通行费（真机必现的错位）。
 *
 * 解法：单调递增的请求序号 `seq`，回调里比对 `mySeq === seq` 才允许落状态；
 * 同时**不主动清空上一份结果**（`result` 只在成功后替换），切视角期间旧图
 * 继续显示、上面盖一层轻 Loading —— 这才能做到「不闪白屏、不卸载图表容器」。
 */
import { computed, reactive, ref } from 'vue'
import {
  getAnalyticsBlueprint,
  getAnalyticsDrillRecords,
  askAnalytics,
  getAnalyticsScopes,
  queryAnalytics,
  regenerateAnalyticsBlueprint,
  updateAnalyticsBlueprint,
  type AnalyticsAskResult,
  type AnalyticsBasis,
  type AnalyticsBlueprint,
  type AnalyticsDrillRecord,
  type AnalyticsExceptionCounts,
  type AnalyticsExceptionItem,
  type AnalyticsGranularity,
  type AnalyticsMetricStrip,
  type AnalyticsQueryResult,
  type AnalyticsScopeNode,
  type AnalyticsScopeTree,
  type AnalyticsTableRow,
  type AnalyticsWidgetData,
  granularityLabel,
} from '@/api/invoice-analytics'
import type { BlueprintWidget } from '@/api/invoice-analytics'

/** 积木视图：蓝图声明 + 对应聚合结果。 */
export interface AnalyticsWidgetView {
  widget: BlueprintWidget
  data: AnalyticsWidgetData | null
}

const EMPTY_STRIP: AnalyticsMetricStrip = {
  total_amount: 0,
  amount: 0,
  tax: 0,
  effective_tax_rate: null,
  taxable_ratio: null,
  invoice_count: 0,
  file_count: 0,
  avg_amount: null,
  yoy_pct: null,
  mom_pct: null,
  exception_count: 0,
}

const EMPTY_COUNTS: AnalyticsExceptionCounts = {
  extract_failed: 0,
  duplicate: 0,
  missing_fields: 0,
  monthly_spike: 0,
  total: 0,
}

/** 主图 / 表的槽位兜底顺序（蓝图不可用时不至于整页空白）。 */
const SLOT_FALLBACK: Record<string, 'primary_12' | 'table_12' | 'aux_left_6' | 'aux_right_6'> = {
  period_compare: 'primary_12',
  linked_compare_table: 'table_12',
  cumulative_compare: 'aux_right_6',
  multi_series_trend: 'aux_right_6',
  dimension_rank: 'aux_left_6',
  breakdown_donut: 'aux_right_6',
}

/**
 * 分析上下文快照（第 117-B11 轮）。
 *
 * 用途：从分析页穿透到业务列表后，点「← 返回数据分析」必须落回原视角，
 * 而不是重置成「全局总览」。业务页在 drill 时保存这份快照，
 * 返回时通过 `initialContext` 传回工作台。
 */
export interface AnalyticsContextSnapshot {
  scopeKey: string
  year: number
  granularity: AnalyticsGranularity
  comparePrevYear: boolean
  excludeTop: boolean
}

export interface AnalyticsWorkspaceOptions {
  /** 知识库 id 取值器（页面里是 ref，取函数避免解构丢响应性）。 */
  kbId: () => string
  /**
   * 初始上下文（可选，第 117-B11 轮）。
   *
   * 组件重新挂载时用它恢复上次的视角/年份/粒度/同比/剔除开关；
   * 缺省则走默认值（module:all + 当年 + 按月 + 开同比）。
   */
  initialContext?: AnalyticsContextSnapshot | null
}

/** 工作台状态机。 */
export function useAnalyticsWorkspace(opts: AnalyticsWorkspaceOptions) {
  // ---- 视角树 ----
  const scopeTree = ref<AnalyticsScopeTree | null>(null)
  const scopesLoading = ref(false)
  // 第 117-B11 轮：有快照就用快照的视角，否则默认全局总览。
  // 变量名避开下方既有的 `init()` 函数（同名会 TS2300 冲突）。
  const bootCtx = opts.initialContext || null
  const activeScopeKey = ref(bootCtx?.scopeKey || 'module:all')

  // ---- 查询参数 ----
  const granularity = ref<AnalyticsGranularity>(bootCtx?.granularity || 'month')
  const year = ref(bootCtx?.year && bootCtx.year > 0 ? bootCtx.year : new Date().getFullYear())
  const basis = ref<AnalyticsBasis>('total')
  const comparePrevYear = ref(bootCtx ? bootCtx.comparePrevYear : true)
  const excludeCategories = ref<string[]>([])

  // ---- 结果 ----
  const blueprint = ref<AnalyticsBlueprint | null>(null)
  const blueprintLoading = ref(false)
  const result = ref<AnalyticsQueryResult | null>(null)
  const loading = ref(false)
  const errorMessage = ref('')

  // ---- 交互态 ----
  /** 图表 ↔ 表格双向联动的高亮行下标（-1 表示无）。 */
  const hoverIndex = ref(-1)
  /** 当前展开的行（懒加载明细）。 */
  const expandedRowKey = ref('')
  /** 行内明细缓存（row_key → 记录）。 */
  const drillCache = reactive(new Map<string, AnalyticsDrillRecord[]>())
  const drillLoading = reactive(new Set<string>())

  // ---- AI 问数（第 117-C 轮）----
  const askResult = ref<AnalyticsAskResult | null>(null)
  const asking = ref(false)
  const askError = ref('')
  /** 固定卡片写入中（防止连点重复 PUT）。 */
  const pinning = ref(false)

  let seq = 0
  let scopeSeq = 0
  /** 用户是否手动改过年份（改过就不再自动对齐到最新数据年）。 */
  let yearTouched = false

  /**
   * 蓝图会话缓存（`scope|year` → 蓝图）。
   *
   * 两件事一起解决：
   *   ① 同一视角二次进入不再请求蓝图（少一个跨洋往返）；
   *   ② 承载「补齐被降级的蓝图」的结果，见 `fetchBlueprint` 的说明。
   */
  const blueprintCache = reactive(new Map<string, AnalyticsBlueprint>())

  // -------------------------------------------------------------------------
  // 派生
  // -------------------------------------------------------------------------

  /** 当前视角节点（从树里找；找不到时用 module:all 兜底）。 */
  const activeScope = computed<AnalyticsScopeNode | null>(() => {
    const root = scopeTree.value?.scopes?.[0]
    if (!root) return null
    const target = activeScopeKey.value
    const walk = (node: AnalyticsScopeNode): AnalyticsScopeNode | null => {
      if (node.key === target) return node
      for (const c of node.children || []) {
        const hit = walk(c)
        if (hit) return hit
      }
      return null
    }
    return walk(root) || root
  })

  /** 视角标题。 */
  const scopeTitle = computed(() => activeScope.value?.label || '全局总览')

  /** 视角树根节点（顶部水平胶囊条用；根即「全部」，其 children 是一级卡片）。 */
  const scopeRoot = computed<AnalyticsScopeNode | null>(() => scopeTree.value?.scopes?.[0] || null)

  /** 扁平化的可点击节点（保留：报告/导出等需要扁平清单的地方仍在用）。 */
  const scopeNodes = computed(() => {
    const root = scopeTree.value?.scopes?.[0]
    if (!root) return [] as { node: AnalyticsScopeNode; depth: number }[]
    const out: { node: AnalyticsScopeNode; depth: number }[] = []
    const push = (n: AnalyticsScopeNode, depth: number) => {
      out.push({ node: n, depth })
      for (const c of n.children || []) push(c, depth + 1)
    }
    push(root, 0)
    return out
  })

  /** 指标条。 */
  const metricStrip = computed<AnalyticsMetricStrip>(
    () => result.value?.metric_strip || EMPTY_STRIP,
  )

  /** 异常清单与计数。 */
  const exceptions = computed<AnalyticsExceptionItem[]>(() => result.value?.exceptions || [])
  const exceptionCounts = computed<AnalyticsExceptionCounts>(
    () => result.value?.exception_counts || EMPTY_COUNTS,
  )

  /**
   * 积木视图：以蓝图为准，按 id 挂数据。
   *
   * 蓝图取不到时用聚合结果自带的 type 反推槽位 —— 保证「蓝图接口抖动」
   * 也不会让整页只剩指标条。
   */
  const widgetViews = computed<AnalyticsWidgetView[]>(() => {
    const byId = new Map<string, AnalyticsWidgetData>()
    for (const d of result.value?.widgets_data || []) byId.set(d.id, d)
    const widgets = blueprint.value?.widgets || []
    if (widgets.length) {
      return widgets.map((widget) => ({ widget, data: byId.get(widget.id) || null }))
    }
    return (result.value?.widgets_data || []).map((d) => ({
      widget: {
        id: d.id,
        type: d.type,
        slot: SLOT_FALLBACK[d.type] || 'aux_left_6',
        title: '',
      } as BlueprintWidget,
      data: d,
    }))
  })

  /** 主图（用于页头副标题与报告取数）。 */
  const primaryView = computed<AnalyticsWidgetView | null>(
    () => widgetViews.value.find((v) => v.widget.slot === 'primary_12') || null,
  )

  /** 联动表视图。 */
  const tableView = computed<AnalyticsWidgetView | null>(
    () => widgetViews.value.find((v) => v.widget.type === 'linked_compare_table') || null,
  )

  /**
   * 当前视角**实际包含**的分类名集合。
   *
   * 用来判断某个「剔除开关」是否与该视角相关。三种视角的包含关系：
   *   · module:all  → 全部一级卡片下的全部分类
   *   · card:{id}   → 该卡片下的全部分类
   *   · cat:{name}  → 只有它自己
   */
  const scopeCategories = computed<Set<string>>(() => {
    const out = new Set<string>()
    const node = activeScope.value
    if (!node) return out
    const walk = (n: AnalyticsScopeNode) => {
      if (n.category) out.add(n.category)
      for (const c of n.children || []) walk(c)
    }
    walk(node)
    return out
  })

  /**
   * 主图上的「剔除占比最高分类」开关配置。
   *
   * 必须加一道「该分类确实在本视角范围内」的过滤：后端对**所有**视角都下发
   * 同一个 `exclude_top_option`（固定为全库占比最高的分类，实测恒为电费）。
   * 结果在「油费发票」「快递费」这类单分类视角里也显示「不含电费」——
   * 而那个视角里根本没有电费，开关是纯粹的误导（点开数字也不会变）。
   */
  const excludeOption = computed(() => {
    const opt = primaryView.value?.widget.exclude_top_option || null
    if (!opt) return null
    if (!scopeCategories.value.has(opt.category)) return null
    return opt
  })

  /** 当前是否已处于剔除状态。 */
  const excludeActive = computed(
    () => !!excludeOption.value && excludeCategories.value.includes(excludeOption.value.category),
  )

  /** 联动表行（报告 / 导出 / 打印共用）。 */
  const tableRows = computed<AnalyticsTableRow[]>(() => tableView.value?.data?.table_rows || [])
  const tableTotal = computed<AnalyticsTableRow | null>(
    () => tableView.value?.data?.table_total || null,
  )

  /** 是否有任何聚合结果（决定空态）。 */
  const hasData = computed(() => (result.value?.metric_strip?.invoice_count || 0) > 0)

  /**
   * 年份候选（第 117-B4 轮改为读真实数据）。
   *
   * 旧实现写死「今年 + 前 5 年」，用户可以选到库里根本没有发票的年份，
   * 选完看到一屏空图 —— 而正确行为是：只有真有数据的那几年才出现在下拉里。
   * 后端 `/scopes` 现在返回 `available_years`（从发票日期去重得到，降序），
   * 这里直接透传；视角树还没回来时用今年兜底（避免下拉为空）。
   */
  const yearOptions = computed(() => {
    const real = scopeTree.value?.available_years || []
    const list = real.filter((y) => Number.isFinite(y) && y > 1900)
    if (list.length) {
      // 当前选中年份若不在真实年份里（例如刚切到别的库），补进去避免下拉显示空白。
      const withCurrent = list.includes(year.value) ? list : [year.value, ...list]
      return withCurrent.sort((a, b) => b - a)
    }
    return [year.value]
  })

  /** 副标题：年度 + 粒度 + 口径。 */
  const scopeSubtitle = computed(() => {
    const basisLabel = basis.value === 'amount' ? '不含税金额' : '价税合计'
    return `${year.value} 年 · ${granularityLabel(granularity.value)} · ${basisLabel}`
  })

  // -------------------------------------------------------------------------
  // 请求
  // -------------------------------------------------------------------------

  async function loadScopes() {
    const kbId = opts.kbId()
    if (!kbId) return
    const mySeq = ++scopeSeq
    scopesLoading.value = true
    try {
      const tree = await getAnalyticsScopes(kbId, { year: year.value, basis: basis.value })
      if (mySeq !== scopeSeq) return
      scopeTree.value = tree
      syncYearToAvailable(tree)
    } catch {
      // 视角树失败不影响主画布：保留上一棵树，查询仍按当前 key 发。
      if (mySeq === scopeSeq && !scopeTree.value) scopeTree.value = null
    } finally {
      if (mySeq === scopeSeq) scopesLoading.value = false
    }
  }

  /**
   * 首次进入时把年份对齐到「库内最新有数据的年份」（第 117-B4 轮）。
   *
   * 场景：现在是 2026 年 12 月，但测试库最新发票是 2025 年 12 月 ——
   * 默认选今年就会得到一屏空图，用户第一眼看到的是「没数据」，
   * 会直接判定这个功能坏了。这里只在**当前年份确实没有数据**时改一次，
   * 用户手动选过的年份不覆盖（`yearTouched` 标记）。
   */
  function syncYearToAvailable(tree: AnalyticsScopeTree) {
    const list = (tree.available_years || []).filter((y) => Number.isFinite(y) && y > 1900)
    if (!list.length) return
    if (list.includes(year.value)) return
    if (yearTouched) return
    const newest = Math.max(...list)
    if (newest !== year.value) year.value = newest
  }

  /** 当前视角的蓝图积木清单（供 query 的 `widgets_override`；跨视角时宁可不传）。 */
  function widgetsOverride(): BlueprintWidget[] | undefined {
    const bp = blueprint.value
    if (!bp || bp.scope_key !== activeScopeKey.value) return undefined
    // 固定卡片必须一起进 override：否则后端只聚合蓝图那 4 个积木，
    // 固定卡片会「画得出来但没有数据」（117-B 踩过的同款错位）。
    const list = [...(bp.widgets || []), ...(bp.pinned_widgets || [])]
    return list.length ? list : undefined
  }

  /**
   * 取蓝图（会话缓存 + 强制重算）。
   *
   * 缓存的意义：同一视角二次进入不再请求蓝图（省一个跨洋往返）。
   * 缓存 key 含年度 —— 年份变了蓝图可能随之变化（画像口径不同）。
   *
   * force=true 对应「AI 重新规划」：走后端 regenerate 强制重算并刷新缓存。
   */
  async function fetchBlueprint(force = false): Promise<AnalyticsBlueprint | null> {
    const kbId = opts.kbId()
    if (!kbId) return null
    const key = `${activeScopeKey.value}|${year.value}`
    if (!force) {
      const hit = blueprintCache.get(key)
      if (hit) return hit
    }
    const bp = force
      ? await regenerateAnalyticsBlueprint(kbId, {
          scope_key: activeScopeKey.value,
          year: year.value,
        })
      : await getAnalyticsBlueprint(kbId, {
          scopeKey: activeScopeKey.value,
          year: year.value,
        })
    if (bp) blueprintCache.set(key, bp)
    return bp
  }

  async function loadQuery() {
    const kbId = opts.kbId()
    if (!kbId) return
    const mySeq = ++seq
    loading.value = true
    errorMessage.value = ''
    try {
      const res = await queryAnalytics(kbId, {
        scope_key: activeScopeKey.value,
        granularity: granularity.value,
        year: year.value,
        compare_prev_year: comparePrevYear.value,
        basis: basis.value,
        exclude_categories: excludeCategories.value,
        // 用「页面正在渲染的那份蓝图」聚合：保证 layouts 与数据严格同源
        // （后端若无条件按自己的缓存取数，一旦两边版本不同就会出现空图）。
        widgets_override: widgetsOverride(),
      })
      if (mySeq !== seq) return
      result.value = res
    } catch (e: any) {
      if (mySeq !== seq) return
      // 失败时**不清空** result：保留上一份可见数据并给出明确错误，
      // 比「整页空白 + 一个 toast」更可诊断。
      errorMessage.value = e?.message || '分析数据加载失败'
    } finally {
      if (mySeq === seq) loading.value = false
    }
  }

  /** 视角 + 参数同时刷新（蓝图先定、聚合后取，保证两边积木清单一致）。 */
  async function reloadAll() {
    const mySeq = ++seq
    loading.value = true
    errorMessage.value = ''
    blueprintLoading.value = true
    const kbId = opts.kbId()
    if (!kbId) {
      loading.value = false
      blueprintLoading.value = false
      return
    }
    try {
      // 顺序刻意固定：蓝图决定「画哪些积木」，聚合必须按同一份清单取数。
      // 蓝图有会话缓存，二次进入该视角时这一步不发请求。
      const bp = await fetchBlueprint().catch(() => null)
      if (mySeq !== seq) return
      if (bp && Array.isArray(bp.widgets)) blueprint.value = bp

      const res = await queryAnalytics(kbId, {
        scope_key: activeScopeKey.value,
        granularity: granularity.value,
        year: year.value,
        compare_prev_year: comparePrevYear.value,
        basis: basis.value,
        exclude_categories: excludeCategories.value,
        // 用「页面正在渲染的那份蓝图」聚合：保证 layouts 与数据严格同源
        // （后端若无条件按自己的缓存取数，一旦两边版本不同就会出现空图）。
        widgets_override: widgetsOverride(),
      })
      if (mySeq !== seq) return
      result.value = res
    } catch (e: any) {
      if (mySeq !== seq) return
      errorMessage.value = e?.message || '分析数据加载失败'
    } finally {
      if (mySeq === seq) {
        loading.value = false
        blueprintLoading.value = false
      }
    }
  }

  // -------------------------------------------------------------------------
  // 动作
  // -------------------------------------------------------------------------

  /** 首次进入：先拿视角树，再拉当前视角数据。 */
  async function init() {
    await loadScopes()
    await reloadAll()
  }

  /** 切视角：重置剔除与展开态（它们属于上一视角的上下文）。 */
  async function selectScope(key: string) {
    if (!key) return
    // 单子分类直通（第 117-B4 轮）：点到只有 1 个子分类的一级卡片时，
    // 直接落到那个分类 —— 中间那一层「卡片 → 唯一子分类」是纯过路站，
    // 停在那里只会让用户多一次点击，且二级胶囊只有一个、看起来像坏掉了。
    const target = resolveSingleChildScope(key)
    if (!target || target === activeScopeKey.value) return
    activeScopeKey.value = target
    excludeCategories.value = []
    expandedRowKey.value = ''
    hoverIndex.value = -1
    // 临时分析卡属于上一视角的问答，切视角后必须清掉（否则结论与图表对不上）。
    clearAsk()
    await reloadAll()
  }

  /**
   * 把「只有一个子分类的一级卡片」解析成该子分类的 key（第 117-B4 轮）。
   *
   * 判定条件三条同时成立才直通：
   *   ① 该节点是 card 类型（module:all 不参与，它下面挂的是别的卡片）；
   *   ② 恰好 1 个带 category 的子节点（有 2 个以上就必须让用户选）；
   *   ③ 该子分类自身有金额（0 金额的空分类直通过去等于给用户一屏空图）。
   * 不满足任一条时原样返回入参 key，调用方行为与旧版完全一致。
   */
  function resolveSingleChildScope(key: string): string {
    const root = scopeTree.value?.scopes?.[0]
    if (!root) return key
    const walk = (node: AnalyticsScopeNode): AnalyticsScopeNode | null => {
      if (node.key === key) return node
      for (const c of node.children || []) {
        const hit = walk(c)
        if (hit) return hit
      }
      return null
    }
    const node = walk(root)
    if (!node || node.type !== 'card') return key
    const cats = (node.children || []).filter(
      (c) => c.type === 'category' && !!c.category && (Number(c.total_amount) || 0) > 0,
    )
    if (cats.length !== 1) return key
    return cats[0].key
  }

  /**
   * 当前视角是否处在「只有一个子分类的卡片」下（第 117-B4 轮）。
   *
   * 用于隐藏那张只有 1 行的「分类对比」表：单分类视角下它的每一行都等于
   * 合计行，既没有对比价值，又占掉半屏主图位置。
   */
  const singleCategoryScope = computed(() => {
    const node = activeScope.value
    if (!node || node.type !== 'category') return false
    const root = scopeTree.value?.scopes?.[0]
    if (!root) return false
    // 找到它所属的一级卡片，看是不是只有一个子分类。
    for (const card of root.children || []) {
      const kids = (card.children || []).filter((c) => c.type === 'category')
      if (kids.some((c) => c.key === node.key)) return kids.length <= 1
    }
    return false
  })

  async function setGranularity(g: AnalyticsGranularity) {
    if (g === granularity.value) return
    granularity.value = g
    expandedRowKey.value = ''
    clearAsk()
    await loadQuery()
  }

  async function setYear(y: number) {
    if (!y || y === year.value) return
    yearTouched = true
    year.value = y
    clearAsk()
    await Promise.all([loadScopes(), reloadAll()])
  }

  // 第 117-B8 轮：口径切换控件已删除，查询口径固定为 basis='total'（价税合计），
  // 不再暴露 setBasis —— 避免留下「能改但界面没有入口」的半死状态。

  /** 同比开关只影响展示（后端仍返回去年同期），因此无需重新请求。 */
  function setComparePrevYear(v: boolean) {
    comparePrevYear.value = v
  }

  /** 「剔除电费看日常」：把占比最高的分类加入/移出排除集合。 */
  async function toggleExclude() {
    const opt = excludeOption.value
    if (!opt) return
    excludeCategories.value = excludeActive.value ? [] : [opt.category]
    expandedRowKey.value = ''
    await loadQuery()
  }

  /**
   * AI 重新规划：强制重算蓝图，随后按新蓝图重拉聚合。
   *
   * `hint` 是可选的一句话偏好（第 117-C 轮）：不填则与既有「无参重规划」完全一致，
   * 填了则由后端写进 `insight_prompt_hint`，用户下次打开蓝图抽屉还能看到。
   */
  async function regenerateBlueprint(hint = '') {
    const kbId = opts.kbId()
    if (!kbId) return
    const mySeq = ++seq
    blueprintLoading.value = true
    try {
      const bp = await regenerateAnalyticsBlueprint(kbId, {
        scope_key: activeScopeKey.value,
        year: year.value,
        hint: hint.trim() || undefined,
      })
      if (mySeq !== seq) return
      if (bp && Array.isArray(bp.widgets)) {
        blueprint.value = bp
        blueprintCache.set(`${activeScopeKey.value}|${year.value}`, bp)
      }
    } finally {
      if (mySeq === seq) blueprintLoading.value = false
    }
    clearAsk()
    await loadQuery()
  }

  /** 手动刷新（视角树金额也会变，因此一并刷）。 */
  async function refresh() {
    await Promise.all([loadScopes(), reloadAll()])
  }

  // -------------------------------------------------------------------------
  // 联动与下钻
  // -------------------------------------------------------------------------

  function hoverAt(index: number) {
    hoverIndex.value = index
  }

  function clearHover() {
    hoverIndex.value = -1
  }

  /** 行内明细的缓存 key（同一行同一维度只取一次）。 */
  function drillKeyOf(row: AnalyticsTableRow): string {
    return row.row_key || `${row.period_key || ''}|${row.dimension_value || ''}`
  }

  /**
   * 懒加载某行的原始票据。
   *
   * `dimension` 取蓝图的 `drill_dimension`（period 模式为 category，
   * category 模式为 category），缺省时按行是否带 period_key 推断。
   */
  async function ensureDrill(row: AnalyticsTableRow, dimension?: string): Promise<void> {
    const key = drillKeyOf(row)
    if (!key) return
    if (drillCache.has(key) || drillLoading.has(key)) return
    const kbId = opts.kbId()
    if (!kbId) return
    drillLoading.add(key)
    try {
      const records = await getAnalyticsDrillRecords(kbId, {
        scopeKey: activeScopeKey.value,
        granularity: granularity.value,
        year: year.value,
        periodKey: row.period_key || '',
        dimension: row.dimension_value ? dimension || 'category' : '',
        dimensionValue: row.dimension_value || '',
        excludeCategories: excludeCategories.value,
        limit: 50,
      })
      drillCache.set(key, records)
    } catch {
      // 下钻失败：缓存空数组，避免用户反复点同一行不断重试。
      drillCache.set(key, [])
    } finally {
      drillLoading.delete(key)
    }
  }

  /** 当前正在看明细的行（明细抽屉用；无则 null）。 */
  const expandedRow = computed<AnalyticsTableRow | null>(
    () => tableRows.value.find((r) => drillKeyOf(r) === expandedRowKey.value) || null,
  )

  /** 展开行的明细（未加载时为空数组）。 */
  const expandedRecords = computed<AnalyticsDrillRecord[]>(() =>
    expandedRowKey.value ? drillCache.get(expandedRowKey.value) || [] : [],
  )

  const expandedLoading = computed(() =>
    expandedRowKey.value ? drillLoading.has(expandedRowKey.value) : false,
  )

  /** 切换某行展开（首次展开触发懒加载）。 */
  async function toggleRow(row: AnalyticsTableRow, dimension?: string) {
    const key = drillKeyOf(row)
    if (expandedRowKey.value === key) {
      expandedRowKey.value = ''
      return
    }
    expandedRowKey.value = key
    await ensureDrill(row, dimension)
  }

  /**
   * 打开「某供应商」的票据明细抽屉（第 117-B3 轮）。
   *
   * 用途：从全局总览 / 整卡点击供应商排行时，该供应商可能横跨多个子分类，
   * 无法确定「该切到哪个分类」。此时直接把它的票据摊开在抽屉里，
   * 用户既能看到真实发票，也能逐条点「查看详情」。
   *
   * 复用 `ensureDrill` 的缓存通道（key 带 seller 前缀），不新增取数路径。
   */
  async function openSellerDrill(name: string): Promise<boolean> {
    const seller = String(name || '').trim()
    if (!seller) return false
    const row: AnalyticsTableRow = {
      row_key: `seller:${seller}`,
      dimension_value: seller,
      label: seller,
      current: 0,
      previous: 0,
      diff: 0,
      yoy_pct: null,
      mom_pct: null,
      count: 0,
    }
    await toggleRow(row, 'seller_name')
    return Boolean(expandedRowKey.value)
  }

  /**
   * 解析某供应商在当前视角下的**唯一归属分类**（第 117-B3 轮）。
   *
   * 为什么需要：从全局总览点供应商跳列表时，若不知道它属于哪个子分类，
   * 就会落到「默认子标签 + 近一月日期」的空表 —— 用户看到「暂无数据」，
   * 以为数据丢了。这里取该供应商的前 50 条票据，若分类唯一则直接用它；
   * 跨多个分类（如同时有油费与电费）时返回 null，由调用方改走明细抽屉。
   */
  async function resolveSellerCategory(name: string): Promise<string | null> {
    const kbId = opts.kbId()
    const seller = String(name || '').trim()
    if (!kbId || !seller) return null
    try {
      const records = await getAnalyticsDrillRecords(kbId, {
        scopeKey: activeScopeKey.value,
        granularity: granularity.value,
        year: year.value,
        dimension: 'seller_name',
        dimensionValue: seller,
        excludeCategories: excludeCategories.value,
        limit: 50,
      })
      const cats = new Set<string>()
      for (const r of records) {
        const c = String(r.category || '').trim()
        if (c) cats.add(c)
      }
      return cats.size === 1 ? [...cats][0] : null
    } catch {
      return null
    }
  }

  /** 已缓存的全部明细（导出「明细清单」Sheet 用）。 */
  function cachedDrillRecords(): AnalyticsDrillRecord[] {
    const out: AnalyticsDrillRecord[] = []
    for (const list of drillCache.values()) out.push(...list)
    return out
  }

  // -------------------------------------------------------------------------
  // 固定卡片（第 117-C 轮）
  // -------------------------------------------------------------------------

  /** 当前视角已固定的卡片（服务端权威；PUT 后用响应覆盖）。 */
  const pinnedWidgets = computed<BlueprintWidget[]>(() => blueprint.value?.pinned_widgets || [])

  /** 固定卡片 + 对应数据（与蓝图积木共用同一份 widgets_data）。 */
  const pinnedViews = computed<AnalyticsWidgetView[]>(() => {
    const byId = new Map<string, AnalyticsWidgetData>()
    for (const d of result.value?.widgets_data || []) byId.set(d.id, d)
    return pinnedWidgets.value.map((widget) => ({ widget, data: byId.get(widget.id) || null }))
  })

  /** 固定卡片指纹：同类型 + 同维度视为同一张卡（防止重复钉同一张）。 */
  function pinKeyOf(spec: BlueprintWidget): string {
    return [spec.type, spec.dimension || '', spec.table_mode || ''].join('|')
  }

  /** 稳定 id：跨刷新不变，便于去重与顺序持久化。 */
  function pinIdOf(spec: BlueprintWidget): string {
    let h = 5381
    const key = pinKeyOf(spec)
    for (let i = 0; i < key.length; i++) h = ((h << 5) + h + key.charCodeAt(i)) >>> 0
    return `pin_${h.toString(16)}`
  }

  /** 某个积木是否已固定（按钮据此显示「已固定」）。 */
  function isPinned(spec: BlueprintWidget | null): boolean {
    if (!spec) return false
    const key = pinKeyOf(spec)
    return pinnedWidgets.value.some((w) => pinKeyOf(w) === key)
  }

  /**
   * 保存固定卡片列表（PUT 蓝图）。
   *
   * 用**服务端响应**覆盖本地蓝图：PUT 会重新过校验并可能刷新 schema_hash，
   * 若只用本地对象，下次 GET 会因 hash 不一致又重算一次蓝图（多一次画像 SQL）。
   */
  async function savePins(next: BlueprintWidget[]): Promise<boolean> {
    const kbId = opts.kbId()
    const bp = blueprint.value
    if (!kbId || !bp) return false
    pinning.value = true
    try {
      const saved = await updateAnalyticsBlueprint(kbId, {
        scope_key: activeScopeKey.value,
        year: year.value,
        // 布局原样回传：这次只想改「固定卡片」，不该顺带改动蓝图本体。
        blueprint: { ...bp, pinned_widgets: next },
        pinned_widgets: next,
      })
      blueprint.value = saved && Array.isArray(saved.widgets)
        ? saved
        : { ...bp, pinned_widgets: next }
      blueprintCache.set(`${activeScopeKey.value}|${year.value}`, blueprint.value)
      await loadQuery()
      return true
    } catch (e: any) {
      errorMessage.value = e?.message || '固定卡片保存失败'
      return false
    } finally {
      pinning.value = false
    }
  }

  /** 把当前问数结果固定到本视角。 */
  async function pinAskResult(): Promise<boolean> {
    const ask = askResult.value
    if (!ask) return false
    const spec = ask.widget_spec
    // 拦截态（supported=false）没有积木声明，无法固定。
    if (!spec) return false
    if (isPinned(spec)) return true
    const pinned: BlueprintWidget = {
      ...spec,
      id: pinIdOf(spec),
      title: ask.suggested_title || ask.question,
      // 固定卡片不绑粒度：它必须跟随顶部粒度切换一起变化（否则「按季」被钉死）。
      granularity: undefined,
    }
    return savePins([...pinnedWidgets.value, pinned])
  }

  /** 取消固定。 */
  async function unpinWidget(id: string): Promise<boolean> {
    return savePins(pinnedWidgets.value.filter((w) => w.id !== id))
  }

  /** 调整固定卡片顺序（dir=-1 上移 / 1 下移）。 */
  async function movePinned(id: string, dir: -1 | 1): Promise<boolean> {
    const list = [...pinnedWidgets.value]
    const idx = list.findIndex((w) => w.id === id)
    const to = idx + dir
    if (idx < 0 || to < 0 || to >= list.length) return false
    const [item] = list.splice(idx, 1)
    list.splice(to, 0, item)
    return savePins(list)
  }

  // ---- 问数 ----

  /** 提交问题：后端规划积木 + 库内聚合 + 中文结论。 */
  async function ask(question: string): Promise<void> {
    const kbId = opts.kbId()
    const q = question.trim()
    if (!kbId || !q) return
    asking.value = true
    askError.value = ''
    try {
      askResult.value = await askAnalytics(kbId, {
        scope_key: activeScopeKey.value,
        question: q,
        granularity: granularity.value,
        year: year.value,
        basis: basis.value,
        exclude_categories: excludeCategories.value,
      })
    } catch (e: any) {
      askError.value = e?.message || '问数失败，请稍后重试'
      askResult.value = null
    } finally {
      asking.value = false
    }
  }

  /** 关闭临时分析卡片。 */
  function clearAsk() {
    askResult.value = null
    askError.value = ''
  }

  return {
    // 状态
    scopeTree,
    scopesLoading,
    activeScopeKey,
    activeScope,
    scopeTitle,
    scopeRoot,
    scopeNodes,
    granularity,
    year,
    yearOptions,
    basis,
    comparePrevYear,
    excludeCategories,
    blueprint,
    blueprintLoading,
    result,
    loading,
    errorMessage,
    // 派生
    metricStrip,
    exceptions,
    exceptionCounts,
    widgetViews,
    primaryView,
    tableView,
    excludeOption,
    excludeActive,
    scopeCategories,
    tableRows,
    tableTotal,
    hasData,
    scopeSubtitle,
    singleCategoryScope,
    // 交互
    hoverIndex,
    hoverAt,
    clearHover,
    expandedRowKey,
    expandedRow,
    expandedRecords,
    expandedLoading,
    drillCache,
    drillLoading,
    // 问数与固定卡片（第 117-C 轮）
    askResult,
    asking,
    askError,
    ask,
    clearAsk,
    pinnedWidgets,
    pinnedViews,
    pinning,
    isPinned,
    pinIdOf,
    pinKeyOf,
    pinAskResult,
    unpinWidget,
    movePinned,
    // 动作
    init,
    refresh,
    loadScopes,
    selectScope,
    setGranularity,
    setYear,
    setComparePrevYear,
    toggleExclude,
    regenerateBlueprint,
    ensureDrill,
    toggleRow,
    openSellerDrill,
    resolveSellerCategory,
    cachedDrillRecords,
  }
}