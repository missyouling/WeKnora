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
    ref="rootRef" class="ssa" data-analytics-workspace
    :style="{ '--ssa-gutter': `${gutterW}px` }"
  >
    <!--
      折叠头部（第 117-B5 轮：三层一起收起）。

      层级顺序（严格自上而下）：
        ① 视角胶囊行（32px）
        ② 4 张独立小卡片（62px）
        ③ 筛选与输出控制栏（32px）

      为什么把 4 张卡片也纳入折叠：滚动时用户要看的是「两行图表」，
      而小卡片与筛选栏都是「读图前先确定口径」的工具 —— 口径定了就不用再看。
      收起的收益是 62+32+8 = 102px 画布高度，足以让主图与次级洞察
      在一屏内完整呈现（这正是本轮指令的诉求）。

      实现刻意用 max-height + opacity 过渡而**不是 v-if**：
      折叠区里挂着视角树与年份下拉，卸载会丢展开态、并触发一次视角重算。
    -->
    <div class="ssa__head" :class="{ 'is-tucked': headTucked }" data-analytics-head>
      <!-- ① 视角胶囊行 -->
      <div class="ssa__scope-row">
        <AnalyticsScopeBar
          :root="ws.scopeRoot.value" :active-key="ws.activeScopeKey.value"
          :loading="ws.scopesLoading.value" :show-amount="true"
          @select="onSelectScope"
        />
      </div>

      <!-- ② 4 张独立小卡片 -->
      <div class="ssa__cards-row">
        <AnalyticsMetricStrip
          :metric="ws.metricStrip.value" :exception-counts="ws.exceptionCounts.value"
          @open-exceptions="exceptionVisible = true"
        />
      </div>

      <!-- ③ 筛选与输出控制栏 -->
      <div class="ssa__filter-row">
        <AnalyticsFilterBar
          :granularity="ws.granularity.value"
          :year="ws.year.value"
          :year-options="ws.yearOptions.value"
          :basis="ws.basis.value"
          :compare-prev-year="ws.comparePrevYear.value"
          :blueprint-loading="ws.blueprintLoading.value"
          :exporting="exporting"
          :reporting="reporting"
          @change-granularity="onGranularity"
          @change-year="onYear"
          @change-basis="onBasis"
          @change-compare="ws.setComparePrevYear"
          @open-blueprint="blueprintVisible = true"
          @export="onExport"
          @print="onPrint"
          @report="onReport"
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
      <!-- AI 问数：44px 单行，临时分析卡就地展开在它下方 -->
      <AnalyticsAiBar
        :questions="askQuestions" :result="ws.askResult.value" :asking="ws.asking.value"
        :error="ws.askError.value"
        :show-prev-year="ws.comparePrevYear.value"
        :hover-index="ws.hoverIndex.value"
        @ask="onAsk" @close="ws.clearAsk"
        @hover="ws.hoverAt" @leave="ws.clearHover"
      />

      <BlueprintRenderer
        :views="ws.widgetViews.value"
        :loading="ws.loading.value"
        :show-prev-year="ws.comparePrevYear.value"
        :hover-index="ws.hoverIndex.value"
        :exclude-option="ws.excludeOption.value"
        :exclude-active="ws.excludeActive.value"
        :granularity="ws.granularity.value"
        :category="ws.activeScope.value?.category || ''"
        :single-category="ws.singleCategoryScope.value"
        @hover="ws.hoverAt"
        @leave="ws.clearHover"
        @open-row="onOpenRow"
        @select-category="onSelectCategory"
        @drill-seller="onDrillSeller"
        @toggle-exclude="ws.toggleExclude"
        @open-detail="onOpenDetail"
      />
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
    <AnalyticsBlueprintDrawer
      v-model:visible="blueprintVisible"
      :blueprint="ws.blueprint.value"
      :scope-label="ws.scopeTitle.value"
      :scope-total="ws.activeScope.value?.total_amount || 0"
      :scope-count="ws.activeScope.value?.invoice_count || 0"
      :scope-ratio="ws.activeScope.value?.ratio || 0"
      :loading="ws.blueprintLoading.value"
      :regenerating="regenerating"
      :pinned="ws.pinnedWidgets.value"
      :pinning="ws.pinning.value"
      @regenerate="onRegenerate"
      @remove-pin="onRemovePin"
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
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import {
  getAnalyticsDrillRecords,
  getAnalyticsReportSummary,
  type AnalyticsBasis,
  type AnalyticsDrillRecord,
  type AnalyticsExceptionItem,
  type AnalyticsGranularity,
  type AnalyticsTableRow,
} from '@/api/invoice-analytics'
// 第 117-B5 轮：控制头拆成「视角胶囊 / 4 张小卡 / 筛选栏」三层独立组件。
// 原来的 AnalyticsControlBar 仍保留在仓库里（蓝图抽屉等处可能引用），
// 但主页面不再使用它 —— 三层的语义不同，合在一个组件里只会让 props 膨胀。
import AnalyticsScopeBar from './AnalyticsScopeBar.vue'
import AnalyticsFilterBar from './AnalyticsFilterBar.vue'
import AnalyticsAiBar from './AnalyticsAiBar.vue'
import AnalyticsMetricStrip from './AnalyticsMetricStrip.vue'
import BlueprintRenderer from './BlueprintRenderer.vue'
import AnalyticsExceptionDrawer from './overlays/AnalyticsExceptionDrawer.vue'
import AnalyticsDrillDrawer from './overlays/AnalyticsDrillDrawer.vue'
import AnalyticsBlueprintDrawer from './overlays/AnalyticsBlueprintDrawer.vue'
import AnalyticsReportDialog from './overlays/AnalyticsReportDialog.vue'
import { useAnalyticsWorkspace } from './useAnalyticsWorkspace'
import { collectChartSnapshots, type ChartSnapshot } from './useChartHost'
import {
  buildAnalyticsPrintHtml,
  exportAnalyticsWorkbook,
  fileBaseNameOf,
  printHtml,
  type AnalyticsMatrix,
} from './analyticsExport'

const props = withDefaults(defineProps<{
  kbId: string
  /** 报告抬头里的公司名（页面从租户/组织设置传进来，缺省用「本组织」）。 */
  companyName?: string
}>(), {
  companyName: '本组织',
})

const emit = defineEmits<{
  /** 业务穿透：跳列表 / 历史记录（带上分类、月份、销售方、关键词）。 */
  (e: 'drill', payload: {
    category?: string
    cardId?: string
    seller?: string
    keyword?: string
    history?: boolean
  }): void
  /** 打开某张原始票据的详情抽屉。 */
  (e: 'open-detail', record: AnalyticsDrillRecord): void
}>()

const ws = useAnalyticsWorkspace({ kbId: () => props.kbId })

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
const blueprintVisible = ref(false)
const reportVisible = ref(false)
/** 明细抽屉（点联动表行 / 主图柱体打开）。 */
const drillVisible = ref(false)

// ---- 输出状态 ----
const exporting = ref(false)
const reporting = ref(false)
const regenerating = ref(false)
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

function onBasis(b: AnalyticsBasis) {
  void ws.setBasis(b)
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
    emit('drill', { seller, category: activeCat })
    return
  }

  // ② 全局 / 整卡：解析唯一归属分类
  const cat = await ws.resolveSellerCategory(seller)
  if (cat) {
    emit('drill', { seller, category: cat })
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
    emit('drill', { history: true, keyword: item.title })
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

async function onRegenerate(hint = '') {
  regenerating.value = true
  try {
    await ws.regenerateBlueprint(hint)
    MessagePlugin.success('已重新规划当前视角蓝图')
  } catch {
    MessagePlugin.error('重新规划失败，已保留原蓝图')
  } finally {
    regenerating.value = false
  }
}

// ---------------------------------------------------------------------------
// AI 问数（第 117-C 轮）
// ---------------------------------------------------------------------------

/** 推荐问句：直接取当前视角蓝图的 recommended_questions（随视角切换）。 */
const askQuestions = computed<string[]>(() => ws.blueprint.value?.recommended_questions || [])

function onAsk(question: string) {
  void ws.ask(question)
}

// 第 117-B5 轮：删除 `onPinAsk` / `onExportAsk`。
//
// 问数卡片只保留「关闭」——固定到视角与单独导出这两个出口已移除：
//   · 固定：主画布已有完整蓝图 + 联动表，钉一张临时卡只会让底部多出
//     一块来源不明的图，且固定卡无法跟随问句语义（「4月和5月」钉成常驻无意义）；
//   · 导出：问数结论只有一两句话，导出价值远低于主画布的「导出对比表」。

/** 取消固定（蓝图抽屉里仍在使用；顺序调整已随主画布固定区一起下线）。 */
async function onRemovePin(id: string) {
  const ok = await ws.unpinWidget(id)
  if (ok) MessagePlugin.success('已取消固定')
}

// ---------------------------------------------------------------------------
// 输出
// ---------------------------------------------------------------------------

/** 从多序列积木构造维度矩阵（通行费车牌 / 电费子类）。 */
function matrixOf(): AnalyticsMatrix | null {
  const view = ws.widgetViews.value.find((v) => v.widget.type === 'multi_series_trend')
  const labels = view?.data?.labels || []
  const series = view?.data?.series || []
  if (!labels.length || !series.length) return null
  return {
    title: `${view?.widget.title || '维度'}矩阵（元）`,
    headers: ['对象', ...labels],
    rows: series.map((s) => [s.name, ...labels.map((_, i) => Number(s.values?.[i] || 0))]),
  }
}

/** 导出用的明细：优先用已展开缓存；为空时按当前视角取一份（≤200 条）。 */
async function drillForExport(): Promise<AnalyticsDrillRecord[]> {
  const cached = ws.cachedDrillRecords()
  if (cached.length) return cached
  try {
    return await getAnalyticsDrillRecords(props.kbId, {
      scopeKey: ws.activeScopeKey.value,
      granularity: ws.granularity.value,
      year: ws.year.value,
      excludeCategories: ws.excludeCategories.value,
      limit: 200,
    })
  } catch {
    return []
  }
}

async function onExport() {
  if (exporting.value) return
  exporting.value = true
  try {
    const drill = await drillForExport()
    const sheets = exportAnalyticsWorkbook({
      fileBaseName: fileBaseNameOf(ws.scopeTitle.value, ws.year.value, ws.granularity.value),
      scopeLabel: ws.scopeTitle.value,
      year: ws.year.value,
      granularity: ws.granularity.value,
      basisLabel: ws.basis.value === 'amount' ? '不含税金额' : '价税合计',
      metric: ws.metricStrip.value,
      tableRows: ws.tableRows.value,
      tableTotal: ws.tableTotal.value,
      drillRecords: drill,
      matrix: matrixOf(),
    })
    MessagePlugin.success(`已导出对比表（${sheets} 个工作表）`)
  } catch (e: any) {
    MessagePlugin.error(e?.message || '导出失败')
  } finally {
    exporting.value = false
  }
}

/** 打印：抓当前画布 2x 快照 + 对比表，生成 A4 排版。 */
function onPrint() {
  const snapshots = collectChartSnapshots(2)
  printHtml(buildAnalyticsPrintHtml({
    companyName: props.companyName,
    title: `${ws.scopeTitle.value}发票支出分析`,
    scopeLabel: ws.scopeTitle.value,
    year: ws.year.value,
    granularity: ws.granularity.value,
    basisLabel: ws.basis.value === 'amount' ? '不含税金额' : '价税合计',
    generatedAt: nowText(),
    conclusions: [],
    snapshots,
    tableRows: ws.tableRows.value,
    tableTotal: ws.tableTotal.value,
    sourceLabel: '规则生成结论',
  }))
}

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
  单列纵向（第 117-B5 轮）：
    折叠头部（胶囊 / 4 张小卡 / 筛选栏） → 灰底圆角画布
*/
/*
  单列纵向（第 117-B6 轮：消除双滚动条）。
    折叠头部（胶囊 / 4 张小卡 / 筛选栏） → 灰底圆角画布

  ============================ 双滚动条的根因 ============================

  上一版 `.ssa { height: 100% }`。但本组件挂在业务页的普通文档流里，
  父级没有确定高度 —— `height:100%` 会退化成 `auto`（内容高度），
  于是：① 内容把**页面**撑高，页面自己出现一条滚动条；
  ② 画布内部 `.ssa__scroll` 又是 `overflow-y:auto`，出现第二条。
  两条并排，右侧看起来像「双滚动条」。

  ============================ 现在怎么保证只有一条 ============================

  1. 本组件改为 `flex:1 + min-height:0`（在 flex 父级里填满剩余空间，
     而不是依赖百分比高度）；同时 `overflow:hidden` 表示
     **本组件自己永不滚动** —— 它只是一个「裁切窗口」。
  2. 唯一的滚动交给 `.ssa__scroll`（`overflow-y:auto`）。
  3. 父级（业务页）需要给本组件一个确定高度：`InvoiceAnalyticsPanel`
     已包一层 `flex:1;min-height:0` 的容器（见该文件）。
*/
.ssa {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  /* 关键：本组件自身不滚动，避免与画布形成两条并排滚动条 */
  overflow: hidden;
  background: var(--td-bg-color-page);
}

/*
  折叠头部包裹层（第 117-B5 轮：容纳三层）。

  max-height 过渡而不是 height：内容高度 = 胶囊 32 + 小卡 62 + 筛选 32 + 间距 12×2
  = 150px。写死 max-height 会在窄屏换行时裁掉最后一行；这里给 200px 上界，
  收起时归 0 —— 过渡期间 overflow:hidden 保证不露出半行控件。
*/
.ssa__head {
  flex-shrink: 0;
  max-height: 200px;
  opacity: 1;
  overflow: hidden;
  padding: 8px 0 10px;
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

/* 三层的行容器：统一左右内边距，与画布内容区对齐 */
.ssa__scope-row,
.ssa__cards-row,
.ssa__filter-row {
  padding: 0 16px;
}
.ssa__scope-row { height: 32px; }
.ssa__cards-row { margin-top: 8px; }
.ssa__filter-row { margin-top: 10px; height: 32px; }

.ssa__error {
  margin: 0;
  padding: 4px 16px;
  font-size: var(--app-text-sm);
  color: var(--td-error-color);
  background: var(--td-bg-color-container);
  border-bottom: 1px solid var(--td-component-stroke);
}

/*
  灰底圆角画布（第 117-B5 轮修正四角）。

  上一版只给了 `border-radius` 而没有把左右外边距留出来 ——
  画布是 flex 子项、宽度铺满，圆角半径 12px 只作用在**自己**的盒子上，
  但容器左右紧贴父级边缘，视觉上左右两个角被父级背景「顶平」了，
  只剩上下圆角可见（真机截图里左上/右上仍是直角）。

  现在给画布留 16px 左右外边距 + 浅灰底色：
  四个角都完整露出，且与上方三层控制区之间有清晰的分隔间距。
*/
.ssa__scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  margin: 0 16px 16px;
  padding: 12px 16px 24px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  background: var(--td-bg-color-page);
  /* 四角圆角：滚动内容裁在圆角内。
     半径取 xl(12px) 略大于卡片自身的 lg(10px)，卡片贴边滚动时圆角不会被切成直角。 */
  border-radius: var(--app-radius-xl);
  /* 始终预留滚动条槽位：
     否则内容不足一屏时没有滚动条、超出时突然多出 8~15px，
     画布内卡片的右边界会与上方小卡片右边界错开一条缝。
     stable 让槽位恒在，小卡片与卡片右边缘因此像素级齐平。 */
  scrollbar-gutter: stable;
}
@media (max-width: 1320px) {
  .ssa__scope-row,
  .ssa__cards-row,
  .ssa__filter-row { padding: 0 12px; }
  .ssa__scroll { margin: 0 12px 12px; padding: 12px 12px 20px; }
}
</style>
