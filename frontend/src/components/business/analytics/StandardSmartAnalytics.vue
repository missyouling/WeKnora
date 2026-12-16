<!--
  中台通用「单页智能分析工作台」（第 117-B2 轮：去掉嵌套左栏）。

  ============================ 这一层负责什么 ============================

  它只做四件事，业务细节一概不碰：
    ① 布局编排：顶部双行控制头（视角胶囊 + 筛选输出）+ 50px 指标条 + 可滚动画布；
    ② 把 `useAnalyticsWorkspace` 的状态分发给各组件（单向数据 + 事件回传）；
    ③ 承接三种输出：Excel 对比表、A4 打印、图文报告；
    ④ 把业务穿透（打开某张票的详情 / 跳到历史记录）**抛给页面层**。

  为什么本轮彻底删掉 192px 左侧竖栏：
    竖栏把「视角」和「内容」切成两个世界，画布被永久吃掉 192px；而「视角」
    本质是**范围筛选**，属于控制层。发票页自己的分类标签一直是水平的，
    分析页再竖一个，同一产品里出现两套导航语言。现在改为顶部一行水平胶囊，
    画布拿回全部宽度（1920 下主图从 1330 → 1522px）。

  为什么穿透要抛出去而不是在这里做：
    详情抽屉属于发票业务模块（字段配置、编辑态、PDF 预览都在那边）。
    中台组件一旦自己 `import` 业务抽屉，就会被别的业务模块复用不了 ——
    这正是「中台」与「业务页」的边界。
-->
<template>
  <div
    ref="rootRef" class="ssa-root" data-analytics-workspace
    :style="{ '--ssa-gutter': `${gutterW}px` }"
  >
    <!--
      一体化工具栏（第 117-B9 轮：从灰底容器内部上提到顶部 5 张大卡正下方）。

      顺序（严格按指令）：
        左：按月|按季|半年|按年 → 年份下拉 → 视角分组下拉 → 同比开关
        右：打印（描边）+ 生成报告（唯一实心绿）

      为什么上提：工具栏是「查询参数」控制层，与业务页的二级标签 / 工具栏
      同一层级；灰底容器是「分析结果」画布。把控制层塞进灰底容器里，
      会让顶部视觉重心偏高，也让灰底容器边缘难以与顶部大卡对齐。
      工具栏在折叠态**不收起** —— 用户滚动看图时仍要能切粒度 / 年份 / 视角。
    -->
    <div class="ssa__toolbar" data-analytics-toolbar>
      <AnalyticsFilterBar
        :scope-root="ws.scopeRoot.value"
        :active-scope-key="ws.activeScopeKey.value"
        :scopes-loading="ws.scopesLoading.value"
        :granularity="ws.granularity.value"
        :year="ws.year.value"
        :year-options="ws.yearOptions.value"
        :reporting="reporting"
        @select-scope="onSelectScope"
        @change-granularity="onGranularity"
        @change-year="onYear"
        @report="onReport"
      />
    </div>

    <!--
      灰底圆角容器（第 117-B9 轮：左缘与顶部「能耗发票」卡片严格对齐）。

      实测发现 `.dash-kpi-group` 有 8px 水平内边距：顶部第一张卡片的视觉左缘
      比页面内容区（.invoice-list-view 左缘）右移 8px，而原 `.ssa` 贴内容区左缘，
      于是灰底容器看起来比顶部卡片「偏出 8px」。这里给 `.ssa` 左侧 8px 外边距，
      右缘保持与页面内容区齐平；四角仍为完整 12px 圆角。
    -->
    <div class="ssa" data-analytics-surface>
      <!-- 折叠区只剩 4 张 KPI 小卡片（下滚平滑收起 / 上滚恢复） -->
      <div class="ssa__head" :class="{ 'is-tucked': headTucked }" data-analytics-head>
        <div class="ssa__cards-row">
          <AnalyticsMetricStrip
            :metric="ws.metricStrip.value" :exception-counts="ws.exceptionCounts.value"
            @open-exceptions="exceptionVisible = true"
          />
        </div>
      </div>

      <p v-if="ws.errorMessage.value" class="ssa__error" data-analytics-error>
        {{ ws.errorMessage.value }}
      </p>

      <!-- 可滚动画布（四角圆角：滚动内容被裁在圆角内，不顶到直角边缘） -->
      <div
        ref="canvasRef" class="ssa__scroll" data-analytics-canvas
        @scroll.passive="onCanvasScroll"
        @wheel.passive="onCanvasWheel"
      >
        <BlueprintRenderer
          :views="ws.widgetViews.value"
          :loading="ws.loading.value"
          :show-prev-year="ws.comparePrevYear.value"
          :hover-index="ws.hoverIndex.value"
          :exclude-option="ws.excludeOption.value"
          :exclude-active="ws.excludeActive.value"
          :granularity="ws.granularity.value"
          :year="ws.year.value"
          :category="ws.activeScope.value?.category || ''"
          :single-category="ws.singleCategoryScope.value"
          @hover="ws.hoverAt"
          @leave="ws.clearHover"
          @open-row="onOpenRow"
          @select-category="onSelectCategory"
          @drill-seller="onDrillSeller"
          @toggle-exclude="ws.toggleExclude"
          @toggle-compare="ws.setComparePrevYear"
          @open-detail="onOpenDetail"
        />
      </div>
    </div>

    <!-- 抽屉与弹窗 -->
    <AnalyticsExceptionDrawer
      v-model:visible="exceptionVisible"
      :exceptions="ws.exceptions.value" :counts="ws.exceptionCounts.value"
      :scope-label="ws.scopeTitle.value"
      @handle="onHandleException"
    />
    <AnalyticsDrillDrawer
      v-model:visible="drillVisible"
      :row="ws.expandedRow.value"
      :records="ws.expandedRecords.value"
      :loading="ws.expandedLoading.value"
      @open-detail="onOpenDetail"
    />
    <AnalyticsReportDialog
      v-model:visible="reportVisible"
      :company-name="companyName"
      :scope-label="ws.scopeTitle.value"
      :year="ws.year.value"
      :granularity="ws.granularity.value"
      :basis-label="ws.basis.value === 'amount' ? '不含税金额' : '价税合计'"
      :generated-at="reportGeneratedAt"
      :conclusions="reportConclusions"
      :source="reportSource"
      :snapshots="reportSnapshots"
      :table-rows="ws.tableRows.value"
      :table-total="ws.tableTotal.value"
      :loading="reporting"
    />
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import {
  getAnalyticsReportSummary,
  type AnalyticsDrillRecord,
  type AnalyticsExceptionItem,
  type AnalyticsGranularity,
  type AnalyticsTableRow,
} from '@/api/invoice-analytics'
// 第 117-B7 轮：顶部只剩两层 —— 4 张小卡 + 一体化工具栏（视角分组下拉已并入工具栏）。
// 视角胶囊条（AnalyticsScopeBar）与 AI 问数条（AnalyticsAiBar）已下线并从仓库移除。
import AnalyticsFilterBar from './AnalyticsFilterBar.vue'
import AnalyticsMetricStrip from './AnalyticsMetricStrip.vue'
import BlueprintRenderer from './BlueprintRenderer.vue'
import AnalyticsExceptionDrawer from './overlays/AnalyticsExceptionDrawer.vue'
import AnalyticsDrillDrawer from './overlays/AnalyticsDrillDrawer.vue'
import AnalyticsReportDialog from './overlays/AnalyticsReportDialog.vue'
import { useAnalyticsWorkspace, type AnalyticsContextSnapshot } from './useAnalyticsWorkspace'
import { collectChartSnapshots, type ChartSnapshot } from './useChartHost'

const props = withDefaults(defineProps<{
  kbId: string
  /** 报告抬头里的公司名（页面从租户/组织设置传进来，缺省用「本组织」）。 */
  companyName?: string
  /**
   * 初始上下文（第 117-B11 轮）。
   *
   * 从业务列表点「← 返回数据分析」时，页面把穿透前的视角/年份/粒度传回来，
   * 组件重新挂载即可落回原视角，而不是重置成「全局总览」。
   */
  initialContext?: AnalyticsContextSnapshot | null
}>(), {
  companyName: '本组织',
  initialContext: null,
})

const emit = defineEmits<{
  /** 业务穿透：跳列表 / 历史记录（带上分类、月份、销售方、关键词）。 */
  (e: 'drill', payload: {
    category?: string
    cardId?: string
    seller?: string
    keyword?: string
    history?: boolean
    /** 穿透前的分析上下文（第 117-B11 轮：返回时据此恢复原视角）。 */
    context?: AnalyticsContextSnapshot
  }): void
  /** 打开某张原始票据的详情抽屉。 */
  (e: 'open-detail', record: AnalyticsDrillRecord): void
}>()

const ws = useAnalyticsWorkspace({ kbId: () => props.kbId, initialContext: props.initialContext })

/**
 * 当前分析上下文快照（第 117-B11 轮）。
 *
 * 穿透跳转时随 drill 一起上抛，业务页保存后用于「← 返回数据分析」的恢复。
 * 必须在这里取（而不是页面层），因为视角/年份/粒度只存在于工作台内部。
 */
function currentContext(): AnalyticsContextSnapshot {
  return {
    scopeKey: ws.activeScopeKey.value,
    year: ws.year.value,
    granularity: ws.granularity.value,
    comparePrevYear: ws.comparePrevYear.value,
    excludeTop: ws.excludeActive.value,
  }
}

// ---- 布局 ----
let rootRo: ResizeObserver | null = null
const rootRef = ref<HTMLElement | null>(null)
const canvasRef = ref<HTMLElement | null>(null)
/** 画布实际滚动条宽度（0 表示浮动滚动条 / 未渲染）。 */
const gutterW = ref(0)

// ---- 下滚收起控制头（第 117-B4 轮）----
/** 控制头是否收起。 */
const headTucked = ref(false)
/** 上一次采样到的 scrollTop（判断方向用）。 */
let lastTop = 0
/** 冷却锁：一次收起/展开后 320ms 内不再翻转，避免惯性滚动来回抖。 */
let headLockUntil = 0

/**
 * 滚动方向驱动的折叠头部收起（第 117-B5 轮：范围扩大到三层）。
 *
 * 三条参数都是真机调出来的，不是拍的：
 *   · 展开阈值 80px：小于此值视为「在顶部」，永远展开 —— 否则轻微滚动就藏掉
 *     视角胶囊与小卡片，用户想换视角还得先滚回去。
 *     本轮从 64 提到 80：折叠区现在含 4 张小卡（62px），收起带来的高度变化更大，
 *     若阈值过低，用户刚滚一点就整片消失，会有「界面在跳」的错觉。
 *   · 滞回 12px：方向判定必须累计位移超过 12px 才翻转，抵消触控板/滚轮的
 *     逐帧抖动（否则一次滚动会连续翻转十几次，折叠区闪成呼吸灯）。
 *   · 320ms 冷却：CSS 过渡 200ms + 人眼反应时间；过渡期间不判方向，
 *     避免「收起动画还没走完就被下一帧判成上滚」导致卡在半收状态。
 */
function onCanvasScroll() {
  const el = canvasRef.value
  if (!el) return
  const top = el.scrollTop
  const delta = top - lastTop
  const now = Date.now()

  // 顶部区域永远展开（不管方向），保证用户能立刻看到视角胶囊与 4 张小卡。
  if (top <= 80) {
    if (headTucked.value && now >= headLockUntil) {
      headTucked.value = false
      headLockUntil = now + 320
    }
    lastTop = top
    return
  }

  if (Math.abs(delta) < 12) return
  if (now < headLockUntil) {
    lastTop = top
    return
  }

  const next = delta > 0
  // 只在「余量充足」时才允许收起（第 117-B6 轮，防死锁）。
  // 展开永远允许 —— 展开是安全方向，它只会让可滚距离变大。
  if (next && !canTuckHead()) {
    lastTop = top
    return
  }
  if (next !== headTucked.value) {
    headTucked.value = next
    headLockUntil = now + 320
  }
  lastTop = top
}

/**
 * 展开头部（幂等，带冷却锁）。
 *
 * 抽成函数是因为它现在有两个触发点：滚到顶部、以及任意向上滚轮 ——
 * 后者是「死锁」的兜底（见 onCanvasWheel 注释）。
 */
function expandHead() {
  if (!headTucked.value) return
  if (Date.now() < headLockUntil) return
  headTucked.value = false
  headLockUntil = Date.now() + 320
}

/**
 * 上滚轮兜底恢复（第 117-B6 轮修「隐藏后无法恢复」）。
 *
 * ============================ 死锁是怎么发生的 ============================
 *
 * 收起头部后，画布可视高度变大 → `scrollHeight - clientHeight` 变小。
 * 如果剩余可滚距离**小于**头部高度，浏览器会把 `scrollTop` 夹到新的最大值，
 * 随后内容已到底、`scrollTop` 可能直接归 0 —— 而 `scroll` 事件只在
 * `scrollTop` **变化**时触发，若它已经卡在 0（或卡在某个值不动），
 * 用户再怎么向上滚都不会产生新的 `scroll` 事件，头部就永远收着。
 *
 * ============================ 怎么修 ============================
 *
 * 两件事：
 *  ① 下滚收起前先检查「剩余可滚距离是否足够」，不足则**不收起**
 *     （见 tryTuckHead 里的余量判据）—— 从源头避免死锁；
 *  ② 即便发生了（例如窗口 resize 后余量变化），在根容器上监听 `wheel`：
 *     只要方向向上（`deltaY < -4`）或已到顶（`scrollTop <= 8`），
 *     就立即展开头部。`wheel` 不依赖 `scrollTop` 变化，因此一定能触发。
 */
function onCanvasWheel(e: WheelEvent) {
  const el = canvasRef.value
  if (!el) return
  if (e.deltaY < -4 || el.scrollTop <= 8) {
    expandHead()
  }
}

/**
 * 是否允许收起头部（余量充足才收）。
 *
 * 判据：`scrollHeight - clientHeight > headerHeight + 80`。
 * 含义：收起后仍要留下「头部高度 + 80px」的可滚距离，
 * 否则收起动作本身会把滚动空间吃光，导致上滚无事件可触发。
 */
function canTuckHead(): boolean {
  const el = canvasRef.value
  const head = rootRef.value?.querySelector('[data-analytics-head]') as HTMLElement | null
  if (!el) return false
  const headH = head ? head.getBoundingClientRect().height : 0
  const room = el.scrollHeight - el.clientHeight
  return room > headH + 80
}

// ---- 抽屉 / 弹窗 ----
const exceptionVisible = ref(false)
const reportVisible = ref(false)
/** 明细抽屉（点联动表行 / 主图柱体打开）。 */
const drillVisible = ref(false)

// ---- 输出状态 ----
const reporting = ref(false)
const reportConclusions = ref<string[]>([])
const reportSource = ref<'llm' | 'rule' | string>('rule')
const reportSnapshots = ref<ChartSnapshot[]>([])
const reportGeneratedAt = ref('')

// ---------------------------------------------------------------------------
// 生命周期
// ---------------------------------------------------------------------------

onMounted(async () => {
  await ws.init()
  // 容器宽度变化时通知图表重算（画布是 flex 子项，窗口 resize 不一定触发）
  const el = rootRef.value
  if (el && typeof ResizeObserver !== 'undefined') {
    rootRo = new ResizeObserver(() => {
      window.dispatchEvent(new Event('resize'))
    })
    rootRo.observe(el)
  }
  measureGutter()
})

/**
 * 量出画布滚动条占位宽度（第 117-B4 轮）。
 *
 * 为什么需要：画布用了 `scrollbar-gutter: stable` 恒留槽位，指标条也留了同样
 * 的槽位来对齐右边界 —— 但在 macOS 浮动滚动条 / `overlay` 样式下槽位宽为 0，
 * 指标条那 15px 的预留就变成**一块没有内容的白色台阶**（真机截图可见）。
 *
 * 这里实测 `offsetWidth - clientWidth`：为 0 时把指标条的内边距收回去，
 * 两边就都齐平了；非 0 时保持预留。两种情况都不写死浏览器差异。
 */
function measureGutter() {
  const el = canvasRef.value
  if (!el) return
  const w = Math.max(0, el.offsetWidth - el.clientWidth)
  gutterW.value = w
}

onBeforeUnmount(() => {
  rootRo?.disconnect()
  rootRo = null
})

watch(() => props.kbId, async (id) => {
  if (!id) return
  await ws.refresh()
})

// ---------------------------------------------------------------------------
// 交互
// ---------------------------------------------------------------------------

function onSelectScope(key: string) {
  void ws.selectScope(key)
}

function onGranularity(g: AnalyticsGranularity) {
  void ws.setGranularity(g)
}

function onYear(y: number) {
  void ws.setYear(y)
}

/**
 * 点联动表行 / 主图柱体：分类模式切视角，其余模式打开明细抽屉。
 *
 * 旧版是在窄表里展开子表（5 列再嵌 5 列），票号被截成「INV-2…」；
 * 现在改为 480px 抽屉，宽度足够、可关闭、不与主表争空间。
 */
async function onOpenRow(row: AnalyticsTableRow, mode: string) {
  if (mode === 'category') {
    onSelectCategory(row.label)
    return
  }
  await ws.toggleRow(row, 'category')
  drillVisible.value = Boolean(ws.expandedRowKey.value)
}

/** 排行/分类行点击：直接切到该分类专属视角（1 次点击，无需回退）。 */
function onSelectCategory(name: string) {
  const key = `cat:${name}`
  void ws.selectScope(key)
}

/**
 * 点供应商排行（第 117-B3 轮根治）。
 *
 * 旧实现无条件 `emit('drill', { seller })`，页面层只填搜索词 + 默认子标签 +
 * 近一月日期 —— 该供应商若属于别的子分类（或近一月没有票），用户看到的是
 * 「暂无数据」空表，以为数据丢了。
 *
 * 现在的判定顺序：
 *   ① 当前已在**具体子分类**视角（`cat:*`）：分类是确定的，直接带分类跳列表；
 *   ② 全局 / 整卡视角：先解析该供应商的唯一归属分类 ——
 *      · 唯一 → 带该分类跳列表（子标签会被正确激活）；
 *      · 跨多个分类 / 解析失败 → 不跳列表，直接滑出该供应商的明细抽屉，
 *        保证用户 100% 能看到真实发票。
 */
async function onDrillSeller(name: string) {
  const seller = String(name || '').trim()
  if (!seller) return

  // ① 已在具体子分类：分类已知，直接跳（页面层会激活对应子标签）
  const activeCat = ws.activeScope.value?.category || ''
  if (activeCat) {
    emit('drill', { seller, category: activeCat, context: currentContext() })
    return
  }

  // ② 全局 / 整卡：解析唯一归属分类
  const cat = await ws.resolveSellerCategory(seller)
  if (cat) {
    emit('drill', { seller, category: cat, context: currentContext() })
    return
  }

  // 跨分类或解析不到：改用明细抽屉，绝不跳到空表
  const ok = await ws.openSellerDrill(seller)
  if (ok) MessagePlugin.success(`已展开「${seller}」的全部票据`)
  else MessagePlugin.warning(`「${seller}」在当前视角没有票据`)
}

function onOpenDetail(record: AnalyticsDrillRecord) {
  emit('open-detail', record)
}

/**
 * 异常项「查看处理」。
 *
 * 三类异常的去处完全不同，必须分开走：
 *   · extract_failed —— 台账里没有金额，跳历史记录按文件名定位；
 *   · monthly_spike  —— **期间级**异常，没有单张票的 knowledge_id。
 *     旧版落进下面的单文件详情分支，于是报「该记录缺少源文件标识，无法打开详情」。
 *     现在改为滑出该月的明细抽屉（`AnalyticsDrillDrawer`），让用户直接看当月每一张票；
 *   · duplicate / missing_fields —— 单票异常，走详情抽屉。
 */
async function onHandleException(item: AnalyticsExceptionItem) {
  exceptionVisible.value = false
  if (item.kind === 'extract_failed') {
    emit('drill', { history: true, keyword: item.title, context: currentContext() })
    return
  }
  if (item.kind === 'monthly_spike') {
    await openSpikeMonth(item)
    return
  }
  emit('open-detail', {
    knowledge_id: item.knowledge_id,
    title: item.title,
    invoice_no: item.invoice_no || '',
    invoice_date: item.date || '',
    category: item.category || '',
    seller_name: '',
    seller_short: '',
    tax: 0,
    total_amount: 0,
  })
}

/**
 * 打开「月度突增」对应月份的票据明细抽屉。
 *
 * `item.date` 是后端给的异常月份（`YYYY-MM`）。这里构造一条与联动表同构的
 * 期间行，复用 `ws.toggleRow` 的懒加载通道 —— 不新增取数路径，
 * 保证抽屉里的明细与「点表格某月」完全一致。
 */
async function openSpikeMonth(item: AnalyticsExceptionItem) {
  const month = String(item.date || '').trim()
  const row: AnalyticsTableRow = {
    row_key: `spike:${month}`,
    period_key: month,
    label: month || '异常月份',
    current: 0,
    previous: 0,
    diff: 0,
    yoy_pct: null,
    mom_pct: null,
    count: 0,
  }
  await ws.toggleRow(row, 'category')
  drillVisible.value = Boolean(ws.expandedRowKey.value)
}

/*
  第 117-B7 轮：AI 问数、蓝图规划抽屉、对比表导出整组下线。

  连带删除的四个符号：
    · `onRegenerate`      —— 蓝图抽屉的「重新规划」入口，抽屉已卸载；
    · `askQuestions`/`onAsk` —— 问数条的推荐问句与提交，问数条已卸载；
    · `onRemovePin`       —— 抽屉里的取消固定，同上；
    · `matrixOf`/`drillForExport`/`onExport` —— 「导出」按钮的取数链路，
      按钮已从工具栏移除（打印与生成报告共用同一份对比表数据，够用）。

  没有「保留但不用」的中间态：这些函数只被上述 UI 触发，留着就是死代码。
*/

/*
  第 117-B10 轮：`onPrint` 随工具栏「打印」按钮一起删除。

  打印不再有「直接打当前画布」这个入口 —— 唯一入口在报告弹窗里
  （先看到成品报告，再决定打印或导出）。这样「打印」不会打出一份
  没有结论的裸图表，也不会出现「工具栏打印」与「报告弹窗打印」
  两份排版不一致的产物。
*/

/** 图文报告：先开窗（快照立即可见），再等结论回来填进去。 */
async function onReport() {
  if (reporting.value) return
  reporting.value = true
  // 快照是本地同步操作（2x PNG），先抓下来 —— 用户点开就能看到图，
  // 结论区显示加载态，不必等后端那一次跨洋聚合（实测 3~10s）。
  reportSnapshots.value = collectChartSnapshots(2)
  reportConclusions.value = []
  reportSource.value = 'rule'
  reportGeneratedAt.value = nowText()
  reportVisible.value = true
  try {
    const res = await getAnalyticsReportSummary(props.kbId, {
      scope_key: ws.activeScopeKey.value,
      granularity: ws.granularity.value,
      year: ws.year.value,
      basis: ws.basis.value,
    })
    reportConclusions.value = res?.conclusions?.length
      ? res.conclusions
      : ['当前视角暂无可分析的有效票据，建议先补充数据后再生成报告。']
    reportSource.value = res?.source || 'rule'
  } catch (e: any) {
    // 结论失败不关窗：图表与对比表已经可见，用户仍可打印/导出。
    reportConclusions.value = [
      '本次结论生成未成功，请稍后点击「生成图文报告」重试；下方图表与对比数据不受影响。',
    ]
    MessagePlugin.error(e?.message || '生成报告结论失败')
  } finally {
    reporting.value = false
  }
}

/** 生成时间文本（本地时区，精确到分钟）。 */
function nowText(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
</script>

<style scoped>
/*
  第 117-B9 轮：控制层（工具栏）与展示层（灰底容器）分离。
    .ssa-root    —— 纵向 flex，占满父级剩余高度，自身不滚动
    .ssa__toolbar—— 顶部 5 张大卡正下方，36px 高，与页面内容区左右齐平
    .ssa         —— 灰底圆角容器（左缘右移 8px 对齐顶部首张卡片），含 KPI 行 + 可滚动画布
*/
.ssa-root {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  gap: 10px;
  box-sizing: border-box;
}
.ssa__toolbar {
  flex-shrink: 0;
  height: 36px;
  min-height: 36px;
  /*
    左缘必须与灰底容器 / 顶部首卡 0px 对齐（第 117-B11 轮）。

    真机偏移根因：`.ssa` 有 `margin-left: 8px`（对齐 `.dash-kpi-group` 的
    8px 内边距），而工具栏在 `.ssa-root` 里没有这 8px —— 于是工具栏左缘比
    灰底容器与顶部大卡各偏左 8px，截图上看就是「工具栏略微突出」。
    给同样的 8px 后三者左边缘严格同一条垂线。
  */
  margin-left: 8px;
}

.ssa {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  /* 关键：本组件自身不滚动，避免与画布形成两条并排滚动条 */
  overflow: hidden;
  background: var(--td-bg-color-page);
  /* 外层灰底容器四角统一圆角（第 117-B7 轮）：12 = 内层卡片 10 + 2px 缝隙 */
  border-radius: var(--app-radius-xl);
  box-sizing: border-box;
  /*
    顶部 12px 缓冲（第 117-B8 轮）：KPI 行收起（max-height:0）后它仍然保留，
    让画布（含右侧滚动条）不会顶到外容器顶边的圆角上。
  */
  padding-top: 12px;
  /* 左缘对齐顶部「能耗发票」卡片（实测卡片比内容区右移 8px）；右缘保持齐平 */
  margin-left: 8px;
}

/*
  折叠头部：只剩 4 张 KPI 小卡片。
  max-height 过渡（不是 height）：窄屏换行时不会被写死的高度裁掉；
  收起时归 0 —— 过渡期间 overflow:hidden 保证不露出半行。
*/
.ssa__head {
  flex-shrink: 0;
  max-height: 110px;
  opacity: 1;
  overflow: hidden;
  /* 左右内边距是左右对齐的唯一口径：16px / 16px + gutter */
  padding: 0 calc(16px + var(--ssa-gutter, 0px)) 10px 16px;
  background: var(--td-bg-color-page);
  transition: max-height var(--app-motion-base) ease, opacity var(--app-motion-fast) ease;
  will-change: max-height, opacity;
}
.ssa__head.is-tucked {
  max-height: 0;
  opacity: 0;
  padding-top: 0;
  padding-bottom: 0;
  /* 收起后不再接收点击/焦点，避免键盘 Tab 落进看不见的控件里 */
  pointer-events: none;
}

/* KPI 行高度 = 4px 上缓冲 + 60px 卡片 + 4px 下缓冲（含 hover 上浮余量） */
.ssa__cards-row { height: 68px; }

.ssa__error {
  margin: 0;
  padding: 4px 16px;
  font-size: var(--app-text-sm);
  color: var(--td-error-color);
  background: var(--td-bg-color-container);
  border-bottom: 1px solid var(--td-component-stroke);
}

/*
  灰底圆角画布：左右 16px（窄屏 12px）、底部 16px 留白 + 12px 圆角，
  滚动条止于外容器圆角安全区内。
*/
.ssa__scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  margin: 0 16px 16px;
  padding: 12px 0 24px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  background: var(--td-bg-color-page);
  border-radius: var(--app-radius-xl);
  scrollbar-gutter: stable;
  /*
    精致细滚动条（第 117-B11 轮）。

    真机问题：Windows 默认滚动条 17px 宽、带上下箭头按钮，在 12px 圆角的
    灰底容器里既粗又「顶穿」圆角，右下角看起来像破损。
    现在：6px 宽、透明轨道、半透明圆角滑块、隐藏箭头按钮 ——
    滑块整条收在圆角安全区内，视觉上与卡片体系一致。
    `scrollbar-width: thin` 供 Firefox；`::-webkit-scrollbar` 供 Chrome/Edge。
  */
  scrollbar-width: thin;
  scrollbar-color: var(--td-component-border) transparent;
}
.ssa__scroll::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}
.ssa__scroll::-webkit-scrollbar-track {
  background: transparent;
}
.ssa__scroll::-webkit-scrollbar-thumb {
  background: var(--td-component-border);
  border-radius: 999px;
}
.ssa__scroll::-webkit-scrollbar-thumb:hover {
  background: var(--td-text-color-placeholder);
}
/* 隐藏上下/左右箭头按钮（默认会画出两个小方块，破坏细条的整体感） */
.ssa__scroll::-webkit-scrollbar-button {
  display: none;
  width: 0;
  height: 0;
}
.ssa__scroll::-webkit-scrollbar-corner {
  background: transparent;
}
@media (max-width: 1320px) {
  .ssa-root { gap: 8px; }
  .ssa__toolbar { margin-left: 8px; }
  .ssa__head { padding-left: 12px; padding-right: calc(12px + var(--ssa-gutter, 0px)); }
  .ssa__scroll { margin: 0 12px 12px; padding: 12px 0 20px; }
}
</style>
