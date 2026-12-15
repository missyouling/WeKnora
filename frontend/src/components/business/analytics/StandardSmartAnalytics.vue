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
      折叠头部（第 117-B7 轮：三层压缩为两层）。

      层级顺序（严格自上而下）：
        ① 4 张独立小卡片（56px）
        ② 一体化工具栏（36px：视角分组下拉 + 粒度 + 年份 + 同比 + 口径 | 打印 + 生成报告）

      为什么把视角胶囊整行删掉：
        视角是「两级树」（业务卡 → 子分类），胶囊条把树摊平后子分类一多就横向溢出；
        改成分组下拉既能表达层级，也把顶部从三层压到两层（省 32px + 间距）。
        视角选择同时从「单独一行」并入工具栏最左侧 —— 它和粒度/年份一样都是
        「看什么」的查询参数，本来就该在同一行。

      为什么 AI 问数条整体下线：
        问数条的临时卡片与主画布蓝图重复（同一批图），且问句结论与图表口径
        需要在两套系统里保持同步，维护成本高于收益。本轮一并移除问数条、
        临时卡片、AI 规划抽屉与「AI 规划 / 导出」两个按钮。

      实现刻意用 max-height + opacity 过渡而**不是 v-if**：
      折叠区里挂着视角下拉与年份下拉，卸载会丢展开态、并触发一次视角重算。
    -->
    <div class="ssa__head" :class="{ 'is-tucked': headTucked }" data-analytics-head>
      <!-- ① 4 张独立小卡片 -->
      <div class="ssa__cards-row">
        <AnalyticsMetricStrip
          :metric="ws.metricStrip.value" :exception-counts="ws.exceptionCounts.value"
          @open-exceptions="exceptionVisible = true"
        />
      </div>

      <!-- ② 一体化工具栏 -->
      <div class="ssa__filter-row">
        <AnalyticsFilterBar
          :scope-root="ws.scopeRoot.value"
          :active-scope-key="ws.activeScopeKey.value"
          :scopes-loading="ws.scopesLoading.value"
          :granularity="ws.granularity.value"
          :year="ws.year.value"
          :year-options="ws.yearOptions.value"
          :compare-prev-year="ws.comparePrevYear.value"
          :reporting="reporting"
          @select-scope="onSelectScope"
          @change-granularity="onGranularity"
          @change-year="onYear"
          @change-compare="ws.setComparePrevYear"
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
import { useAnalyticsWorkspace } from './useAnalyticsWorkspace'
import { collectChartSnapshots, type ChartSnapshot } from './useChartHost'
import { buildAnalyticsPrintHtml, printHtml } from './analyticsExport'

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
  /*
    外层灰底容器四角统一圆角（第 117-B7 轮）。

    此前 `.ssa` 四角是直角 —— 卡片自己有 10px 圆角，但承载它们的灰底
    容器是尖的，页面顶角看起来被「一刀切平」。统一成 12px 后，
    外层容器与内层卡片是同心的（12 = 10 + 2px 缝隙），四角都圆。
  */
  border-radius: var(--app-radius-xl);
  box-sizing: border-box;
  /*
    顶部 12px 缓冲（第 117-B8 轮：修「折叠态圆角被滚动条顶破」）。

    头部展开时这 12px 是标题区的上边距；头部收起（max-height:0）后它仍然
    保留在 .ssa 上，让灰底圆角容器顶部始终留出一条与左右 16px 同级的
    安全区 —— 画布（含右侧滚动条）不会顶到外容器顶边的圆角上。
  */
  padding-top: 12px;
}

/*
  折叠头部包裹层（第 117-B5 轮：容纳三层）。

  max-height 过渡而不是 height：内容高度 = 胶囊 32 + 小卡 62 + 筛选 32 + 间距 12×2
  = 150px。写死 max-height 会在窄屏换行时裁掉最后一行；这里给 200px 上界，
  收起时归 0 —— 过渡期间 overflow:hidden 保证不露出半行控件。
*/
.ssa__head {
  flex-shrink: 0;
  max-height: 160px;
  opacity: 1;
  overflow: hidden;
  /*
    左右内边距是**对齐的唯一口径**（第 117-B7 轮）。

    · 左 16px：与画布（.ssa__scroll 的 margin-left 16px）同起点；
    · 右 16px + gutter：画布右侧有滚动条槽位，顶部不补同样宽度的话，
      4 张小卡与工具栏的右边界会比下方卡片多出 15px（真机可量出「上宽下窄」）。
    卡片区（.ms）与工具栏（.fb）自己不再留左右内边距，全部由本层统一给。
  */
  /* 上边距已上移到 .ssa（折叠态仍保留 12px 顶部缓冲）；这里只管左右与底部 */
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

/* 两层的行容器：左右内边距已由 .ssa__head 统一给，这里只管垂直节奏 */
.ssa__cards-row { height: 56px; }
.ssa__filter-row { margin-top: 8px; height: 36px; }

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
  /* 左右 padding 为 0：16px 的留白已由 margin 提供，否则会比顶部卡片多缩进 16px */
  padding: 12px 0 24px;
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
  .ssa__head { padding-left: 12px; padding-right: calc(12px + var(--ssa-gutter, 0px)); }
  .ssa__scroll { margin: 0 12px 12px; padding: 12px 0 20px; }
}
</style>
