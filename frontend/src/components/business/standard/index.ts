/**
 * 标准中台组件统一入口（第 116 轮建立）。
 *
 * 目的：**不再造新的命名债**。
 *   现状是同一抽象层级的组件被 `components/business/`（上游共享层）与
 *   `views/dailyAffairs/`（二开业务层）两个目录切开，且前缀五花八门
 *   （`Standard*` / `Business*` / `Fleet*` / `Invoice*` / `Dashboard*` / `Compact*`）。
 *
 * 策略（零风险，不动任何旧文件、不改任何既有引用）：
 *   ① 本文件以统一的 `Standard*` 标准名**重导出**已定型的中台组件；
 *   ② **自第 116 轮起，所有新开发页面/功能引用中台组件必须从这里导入**
 *      （`import { StandardFilterBar } from '@/components/business/standard'`）；
 *   ③ 旧页面按模块演进渐进迁移，迁移完成前旧路径继续可用，互不影响；
 *   ④ 上游 WeKnora 组件（`PanelResizeHandle`、`CompanySettingsModal` 等）
 *      **永不改名、永不移动、永不在此重导出**（AGENTS.md §0.1）。
 *
 * 命名对照见 `docs/MIDPLATFORM_STANDARD.md` §1.1「现名 / 建议标准名」。
 */

// ---------------------------------------------------------------------------
// 页头与概览
// ---------------------------------------------------------------------------

/** 顶层页头（主标题 + 副标题）。原 `components/business/StandardPageHeader.vue`。 */
export { default as StandardPageHeader } from '../StandardPageHeader.vue'

/** 顶部 KPI 卡片组（分类卡 / 历史卡）。原 `DashboardKpiGroup`。 */
export { default as StandardKpiGroup } from '../DashboardKpiGroup.vue'
export type { KpiCard } from '../DashboardKpiGroup.vue'

// ---------------------------------------------------------------------------
// 工具栏与浮动栏
// ---------------------------------------------------------------------------

/** 筛选工具栏（声明式 `FilterFieldSpec[]`，内部封装 `BusinessListToolbar`）。 */
export { default as StandardFilterBar } from '@/views/dailyAffairs/BusinessFilterBar.vue'

/** 排序下拉。原 `BusinessSortSelect`。 */
export { default as StandardSortSelect } from '../BusinessSortSelect.vue'

/** 解析/提取任务状态条。原 `BusinessParseStatusBar`。 */
export { default as StandardParseStatusBar } from '../BusinessParseStatusBar.vue'

// ---------------------------------------------------------------------------
// 字段配置与设置抽屉
// ---------------------------------------------------------------------------

/** 唯一字段行配置组件（含 `showExtractRule` 正则列）。 */
export { default as StandardFieldConfigList } from '../StandardFieldConfigList.vue'
export type { StandardFieldRow } from '../StandardFieldConfigList.vue'

/** 通用设置抽屉（一卡一设，底层 `SettingDrawer`）。 */
export { default as StandardSettingDrawer } from '../StandardSettingDrawer.vue'

/**
 * 带分类胶囊的设置抽屉（新一代，第 98 轮）。
 * 原 `InvoiceCardSettingsDrawer` —— 本质是「一卡一设 + 分类胶囊」，
 * 与 `StandardSettingDrawer` 同层演进，故纳入标准名。
 */
export { default as StandardCategorySettingDrawer } from '@/views/dailyAffairs/InvoiceCardSettingsDrawer.vue'

// ---------------------------------------------------------------------------
// 详情 / 编辑
// ---------------------------------------------------------------------------

/** 唯一新增 / 编辑 / 详情抽屉。 */
export { default as StandardDetailDrawer } from '../StandardDetailDrawer.vue'

/** 标准详情表单（2/3 列自适应）。 */
export { default as StandardDetailForm } from '../StandardDetailForm.vue'

/** 左右分栏详情抽屉（列表 + 详情）。原 `BusinessSplitDetailDrawer`。 */
export { default as StandardSplitDetailDrawer } from '@/views/dailyAffairs/BusinessSplitDetailDrawer.vue'

/** 附件字段（`StandardDetailForm` 内部件）。 */
export { default as StandardAttachmentField } from '../StandardAttachmentField.vue'

/** 详情内滚动表格。原 `DetailScrollTable`。 */
export { default as StandardDetailScrollTable } from '../DetailScrollTable.vue'

/** 二开专属抽屉拖拽手柄（与上游 `PanelResizeHandle` 物理隔离，显式特例保留原名）。 */
export { default as DaDrawerResizeHandle } from '../DaDrawerResizeHandle.vue'

// ---------------------------------------------------------------------------
// 弹窗与确认
// ---------------------------------------------------------------------------

/** 危险操作确认气泡（唯一实现）。 */
export { default as StandardConfirm } from '../CompactConfirm.vue'

/** 标准导入弹窗。 */
export { default as StandardImportDialog } from '../StandardImportDialog.vue'

/** 文件预览弹窗。 */
export { default as StandardFilePreviewDialog } from '../FilePreviewDialog.vue'

/** 打印预览弹窗。原 `views/dailyAffairs/PrintPreviewDialog.vue`（非 components 目录）。 */
export { default as StandardPrintPreviewDialog } from '@/views/dailyAffairs/PrintPreviewDialog.vue'

/** 通用上传弹窗（8 模块复用，`Fleet*` 为历史名）。 */
export { default as StandardUploadDialog } from '@/views/dailyAffairs/FleetUploadDialog.vue'

/** 上传历史抽屉。原 `FleetUploadHistoryDrawer`。 */
export { default as StandardUploadHistoryDrawer } from '@/views/dailyAffairs/FleetUploadHistoryDrawer.vue'

/** 转移分类弹窗。原 `InvoiceTransferDialog`。 */
export { default as StandardTransferDialog } from '@/views/dailyAffairs/InvoiceTransferDialog.vue'

// ---------------------------------------------------------------------------
// 空态与向导
// ---------------------------------------------------------------------------

/** 统一空态。原 `BusinessEmptyState`。 */
export { default as StandardEmptyState } from '@/views/dailyAffairs/BusinessEmptyState.vue'

/** 知识库创建向导。原 `BusinessKbWizard`。 */
export { default as StandardKbWizard } from '@/views/dailyAffairs/BusinessKbWizard.vue'

/** 源字段选择器。原 `SourceFieldPicker`。 */
export { default as StandardSourceFieldPicker } from '@/views/dailyAffairs/SourceFieldPicker.vue'

// ---------------------------------------------------------------------------
// 数据分析积木（第 116 轮新增）
// ---------------------------------------------------------------------------

/** 概览 KPI 卡（标题 + 主指标 + 同比/环比徽标 + 副指标）。 */
export { default as StandardAnalyticsKpiCard } from '../StandardAnalyticsKpiCard.vue'

/** 标准图表卡片容器（标题 + 操作插槽 + ECharts 自适应 + 加载/空态）。 */
export { default as StandardChartCard } from '../StandardChartCard.vue'

// ---------------------------------------------------------------------------
// 智能分析工作台（第 117-B 轮新增）
// ---------------------------------------------------------------------------

/**
 * 单页智能分析工作台（顶部双行控制头 + 50px 指标条 + 7:5 蓝图画布）。
 *
 * 第 117-B2 轮起**不再有左侧竖栏**：视角改为顶部水平胶囊条，画布拿回全部宽度。
 *
 * 这一层是**完整工作台**，不是卡片：它自带状态机（`useAnalyticsWorkspace`）、
 * 蓝图渲染、异常与蓝图抽屉、图文报告。业务页只需要传 `kbId`，并把
 * `drill` / `open-detail` 两个业务穿透事件接上。
 */
export { default as StandardSmartAnalytics } from '../analytics/StandardSmartAnalytics.vue'

/** 水平视角胶囊条（第 117-B2 轮取代 192px 竖栏；一级卡片 + 子分类，横向滚动）。 */
export { default as AnalyticsScopeBar } from '../analytics/AnalyticsScopeBar.vue'

/** 兼容别名：旧代码若仍引用 `AnalyticsScopeNav`，指向新的水平胶囊条。 */
export { default as AnalyticsScopeNav } from '../analytics/AnalyticsScopeBar.vue'

/** 双行吸顶控制头（第 1 行视角胶囊 32px + 第 2 行筛选输出 32px，总高 ≤76px）。 */
export { default as AnalyticsControlBar } from '../analytics/AnalyticsControlBar.vue'

/** 50px 扁平指标条（4 格 + 异常抽屉入口）。 */
export { default as AnalyticsMetricStrip } from '../analytics/AnalyticsMetricStrip.vue'

/** 分析密度专用卡片容器（28px 单行头 / 12px 16px 内边距 / 零阴影）。 */
export { default as AnalyticsCard } from '../analytics/AnalyticsCard.vue'

/** 蓝图渲染器（主图 7 + 联动表 5 并排 + 次级 6/6 + 6 种标准积木）。 */
export { default as BlueprintRenderer } from '../analytics/BlueprintRenderer.vue'

/** 六个标准分析积木（单一职责，只吃数据、只抛事件）。 */
export { default as PeriodCompareWidget } from '../analytics/widgets/PeriodCompareWidget.vue'
export { default as MultiSeriesTrendWidget } from '../analytics/widgets/MultiSeriesTrendWidget.vue'
export { default as DualAxisMetricWidget } from '../analytics/widgets/DualAxisMetricWidget.vue'
export { default as DimensionRankWidget } from '../analytics/widgets/DimensionRankWidget.vue'
export { default as BreakdownDonutWidget } from '../analytics/widgets/BreakdownDonutWidget.vue'
export { default as LinkedCompareTableWidget } from '../analytics/widgets/LinkedCompareTableWidget.vue'

/** 异常核查抽屉 / 明细抽屉 / AI 蓝图抽屉 / 图文报告弹窗。 */
export { default as AnalyticsExceptionDrawer } from '../analytics/overlays/AnalyticsExceptionDrawer.vue'
export { default as AnalyticsDrillDrawer } from '../analytics/overlays/AnalyticsDrillDrawer.vue'
export { default as AnalyticsBlueprintDrawer } from '../analytics/overlays/AnalyticsBlueprintDrawer.vue'
export { default as AnalyticsReportDialog } from '../analytics/overlays/AnalyticsReportDialog.vue'

// ---------------------------------------------------------------------------
// AI 问数与固定看板（第 117-C 轮新增）
// ---------------------------------------------------------------------------

/**
 * AI 问数探索条（44px 单行）+ 就地展开的临时分析卡。
 *
 * 铁律：本组件只负责「问」与「展示」，不画图、不算钱 ——
 * 图表交给 `AnalyticsWidgetHost`，数字与结论全部来自后端库内聚合。
 */
export { default as AnalyticsAiBar } from '../analytics/AnalyticsAiBar.vue'

/** `AnalyticsAiBar` 的标准别名（新页面按 Standard* 命名接入，避免命名债）。 */
export { default as StandardAiAskBar } from '../analytics/AnalyticsAiBar.vue'

/** 积木分发器：`widget.type` → 6 个标准积木之一（三处区块共用同一份映射）。 */
export { default as AnalyticsWidgetHost } from '../analytics/AnalyticsWidgetHost.vue'

/** 已固定分析卡区块（2 列对称网格 + 悬浮上移/下移/取消固定）。 */
export { default as AnalyticsPinnedSection } from '../analytics/AnalyticsPinnedSection.vue'
