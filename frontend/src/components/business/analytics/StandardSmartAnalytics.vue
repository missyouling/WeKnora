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
  <div ref="rootRef" class="ssa" data-analytics-workspace>
    <!-- 顶部双行控制头（吸顶）：第 1 行视角胶囊，第 2 行筛选与输出 -->
    <AnalyticsControlBar
      :scope-root="ws.scopeRoot.value"
      :active-key="ws.activeScopeKey.value"
      :granularity="ws.granularity.value"
      :year="ws.year.value"
      :year-options="ws.yearOptions.value"
      :basis="ws.basis.value"
      :compare-prev-year="ws.comparePrevYear.value"
      :scopes-loading="ws.scopesLoading.value"
      :blueprint-loading="ws.blueprintLoading.value"
      :exporting="exporting"
      :reporting="reporting"
      @select-scope="onSelectScope"
      @change-granularity="onGranularity"
      @change-year="onYear"
      @change-basis="onBasis"
      @change-compare="ws.setComparePrevYear"
      @open-blueprint="blueprintVisible = true"
      @export="onExport"
      @print="onPrint"
      @report="onReport"
    />

    <!-- 50px 扁平指标条 -->
    <AnalyticsMetricStrip
      :metric="ws.metricStrip.value" :exception-counts="ws.exceptionCounts.value"
      @open-exceptions="exceptionVisible = true"
    />
    <p v-if="ws.errorMessage.value" class="ssa__error" data-analytics-error>
      {{ ws.errorMessage.value }}
    </p>

    <!-- 可滚动画布 -->
    <div class="ssa__scroll" data-analytics-canvas>
      <!-- AI 问数：44px 单行，临时分析卡就地展开在它下方 -->
      <AnalyticsAiBar
        :questions="askQuestions" :result="ws.askResult.value" :asking="ws.asking.value"
        :error="ws.askError.value" :pinned="ws.isPinned(ws.askResult.value?.widget_spec || null)"
        :pinning="ws.pinning.value" :show-prev-year="ws.comparePrevYear.value"
        :hover-index="ws.hoverIndex.value"
        @ask="onAsk" @close="ws.clearAsk" @pin="onPinAsk" @export="onExportAsk"
        @hover="ws.hoverAt" @leave="ws.clearHover"
      />

      <BlueprintRenderer
        :views="ws.widgetViews.value"
        :loading="ws.loading.value"
        :show-prev-year="ws.comparePrevYear.value"
        :hover-index="ws.hoverIndex.value"
        :drill-loading="ws.expandedLoading.value"
        :exclude-option="ws.excludeOption.value"
        :exclude-active="ws.excludeActive.value"
        :pinned-views="ws.pinnedViews.value"
        :granularity="ws.granularity.value"
        :category="ws.activeScope.value?.category || ''"
        @hover="ws.hoverAt"
        @leave="ws.clearHover"
        @open-row="onOpenRow"
        @select-category="onSelectCategory"
        @drill-seller="onDrillSeller"
        @toggle-exclude="ws.toggleExclude"
        @open-detail="onOpenDetail"
        @move-pin="onMovePin"
        @remove-pin="onRemovePin"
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
import AnalyticsControlBar from './AnalyticsControlBar.vue'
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
  buildAskSheet,
  exportAnalyticsWorkbook,
  exportSheets,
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
})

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

/** 固定到当前视角：写 pinned_widgets 并重查（服务端返回的蓝图覆盖本地）。 */
async function onPinAsk() {
  const ok = await ws.pinAskResult()
  if (ok) MessagePlugin.success('已固定到当前视角')
  else MessagePlugin.error('固定失败，请稍后重试')
}

async function onMovePin(id: string, dir: -1 | 1) {
  await ws.movePinned(id, dir)
}

async function onRemovePin(id: string) {
  const ok = await ws.unpinWidget(id)
  if (ok) MessagePlugin.success('已取消固定')
}

/** 导出问数临时卡片：只导出这一张图的数据，不掺页面其它内容。 */
function onExportAsk() {
  const ask = ws.askResult.value
  if (!ask) return
  try {
    const sheet = buildAskSheet(
      { type: ask.widget_spec.type, title: ask.suggested_title, dimension: ask.widget_spec.dimension },
      ask.widget_data,
    )
    exportSheets(
      `${fileBaseNameOf(ws.scopeTitle.value, ws.year.value, ws.granularity.value)}_问数`,
      [sheet],
    )
    MessagePlugin.success('已导出该分析结果')
  } catch (e: any) {
    MessagePlugin.error(e?.message || '导出失败')
  }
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
/* 单列纵向：控制头 → 指标条 → 可滚动画布（不再有左侧竖栏） */
.ssa {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--td-bg-color-page);
}
.ssa__error {
  margin: 0;
  padding: 4px 16px;
  font-size: 12px;
  color: var(--td-error-color);
  background: var(--td-bg-color-container);
  border-bottom: 1px solid var(--td-component-stroke);
}
.ssa__scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 16px 24px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  /* 始终预留滚动条槽位（第 117-B3 轮）：
     否则内容不足一屏时没有滚动条、超出时突然多出 8~15px，
     画布内卡片的右边界会与上方指标条右边界错开一条缝。
     stable 让槽位恒在，指标条与卡片右边缘因此像素级齐平。 */
  scrollbar-gutter: stable;
}
@media (max-width: 1320px) {
  .ssa__scroll { padding: 12px 12px 20px; }
}
</style>
