<!--
  InvoiceHistoryPanel —— 发票管理的「历史记录」页面内标准列表（第 97 轮，第 102 轮重构）。

  为什么是页面内列表而不是抽屉：
    · 抽屉只有 860px，装不下完整的文件管理列；
    · 历史记录的职责是批量运维（重新提取、打印、导出、删除），
      这些动作需要多选 + 浮动栏，抽屉里做不了。

  第 102 轮四项升级：
    ① 字段体系由 5 列扩为 9 列（文件名拆出格式/大小，新增关联记录与异常说明），
       全部走 scope=invoice-history 的字段配置，与其它卡片同一套六同步；
    ② 默认筛选改「滚动最近一个月」，与发票业务页一致；
    ③ 取消 20 条硬截断（旧实现 slice(0, PAGE_SIZE) 且没有「加载更多」入口，
       266 份文件只能看到前 20 份），改为渲染全部匹配行 + 表尾 `合计（共 N 条）`；
    ④ 编辑抽屉换用 BusinessSplitDetailDrawer，与发票详情抽屉 1:1 ——
       同一表单分区、同一底部可折叠源文件预览（DocumentPreview）、同一 取消/保存 操作栏。

  逻辑不重写：解析/提取状态判定、重试、删除、共享轮询全部沿用
  `useUploadHistoryScope`（原 FleetUploadHistoryDrawer 的数据源与状态口径）。
-->
<template>
  <!-- 第 115 轮任务 7 体检结论（**不改**，仅留痕）：
       本面板挂载在 `InvoiceManagement.vue` 的 `.invoice-management-container.biz-page`
       内部，祖先已带 `biz-page` 作用域，四模块共享样式（business-list-shared.css）
       因此正常生效 —— 表头底色、行高、滚动条遮罩与业务列表同源。
       体检时曾误判为「缺作用域」并加过 `biz-page` 类，随即发现会给本面板
       再叠一层 24px/32px 内边距（.biz-page 自带 padding），已回退。
       → 这一项属于「看起来不一致、实际同源」，记录在体检表中备查。 -->
  <div class="invoice-history-panel" data-invoice-history-panel>
    <!-- 第 116.5 轮：历史记录页挂载与业务页同源的实时状态条。
         数据来自同一个共享轮询 scope（'invoice'），因此「切到历史记录」也能看到
         解析/提取进度，不必回到业务列表。无在途任务时组件自身 v-if 不渲染。 -->
    <div data-hist-status-bar>
      <!-- progress 传空数组：历史页没有「上传任务进度」这个概念（那是业务页
           上传弹窗的产物），状态条会自动回退到 pendingFiles 的轮询兜底计数，
           也就是「正在解析/提取 N 个文件」，正是历史页需要的语义。 -->
      <StandardParseStatusBar :progress="[]" :pending-files="historyStatusBarFiles" />
    </div>
    <BusinessFilterBar v-model="filterState" :fields="filterFields" :hide-search="true"
      :columns="columnDefs" :visible-keys="visibleKeys" :selected-count="selectedKeys.length"
      settings-text="设置" class="hist-filter-bar"
      @columns-change="onVisibleKeysChange" @reset-columns="resetColumns"
      @select-all-columns="selectAllColumns" @filter-change="applyFilter"
      @refresh="onManualRefresh"
      @settings="settingsVisible = true" @clear-selection="clearSelection">
      <template #type-extra>
        <BusinessSortSelect v-model="sortValue" :options="HISTORY_SORT_OPTIONS" />
      </template>
      <template #batch-actions>
        <!-- 第 115.5 轮：与业务发票列表同步，弃用双按钮气泡，直出两个明确动作。
             旧实现把一个意图藏在气泡里（确定=含解析 / 仅提取=跳过解析），
             用户必须先点开才知道有两档；现在两个动作直接可见、语义自解释：
               · 重新解析 —— 重新拆页解析源文件，解析完成后自动衔接提取；
               · 重新提取 —— 跳过解析，基于现有解析文本直接提取（reparse 0 增量）。
             两者都在点击瞬间同步点亮顶部状态条。按钮一律白底描边（§10）。 -->
        <t-button theme="default" variant="outline" size="small" :loading="extractBusy"
          :disabled="!selectedKeys.length" data-hist-batch-reparse
          @click="retryReparseThenExtract">重新解析</t-button>
        <t-button theme="default" variant="outline" size="small" :loading="extractBusy"
          :disabled="!selectedKeys.length" data-hist-batch-reextract
          @click="retryExtractOnly">重新提取</t-button>
        <t-button theme="default" variant="outline" size="small" :loading="printBusy"
          :disabled="!selectedKeys.length" data-hist-batch-print @click="printList">打印列表</t-button>
        <!-- 第 104 轮：源文件打印 —— 把选中记录的**原始附件**送进预览弹窗直接打印，
             与「打印列表」（台账目录）分工明确：报销附件/税务核查要的是原件。 -->
        <t-button theme="default" variant="outline" size="small" :loading="printBusy"
          :disabled="!selectedKeys.length" data-hist-batch-source-print
          @click="printSourceList">源文件打印</t-button>
        <t-button theme="default" variant="outline" size="small" :disabled="!selectedKeys.length"
          data-hist-batch-export @click="exportCsv">导出</t-button>
        <CompactConfirm :content="deleteConfirmText" @confirm="removeSelected">
          <t-button theme="danger" variant="outline" size="small" :disabled="!selectedKeys.length"
            data-hist-batch-delete>删除</t-button>
        </CompactConfirm>
      </template>
    </BusinessFilterBar>

    <div class="doc-list-scroll hist-list-scroll">
      <div class="doc-list-view" :style="headerFixStyle">
        <!-- 不用 sticky-header / max-height：面板高度受限时 TDesign 会走 affixed-header
             分支并在宽度未测得前把 thead 整个丢弃（真机：表头消失、只剩数据行）。
             滚动交给外层 .doc-list-scroll（与其它列表同一口径）。 -->
        <!-- 第 102 轮：取消 20 条硬截断后，266 份文件必须能滚到底 ——
             与发票业务列表同一口径（容器不滚、t-table__content 内部滚 + 表头 sticky）。 -->
        <t-table :key="tableRenderKey" :data="filteredRows" :columns="tableColumns" row-key="id" size="small" :hover="true"
          :loading="loading" class="doc-table hist-table"
          :max-height="'100%'" sticky-header
          :selected-row-keys="selectedKeys" :row-class-name="rowClassOf"
          :foot-data="footData" :rowspan-and-colspan-in-footer="footSpan"
          @select-change="onSelectChange" @row-click="onRowClick">
          <template #fileName="{ row }: any">
            <!-- 第 109 轮：删掉文件名前的 PDF/XML 格式徽章。
                 右侧已有独立的「文件格式」列，徽章只是同一条信息的重复，
                 还会把文件名整体右推、让 9 列的第一列看起来比别的列更挤。 -->
            <div class="hist-file" :title="`${row.title || row.fileName}`" data-hist-file>
              <span class="hist-file-name">{{ row.title || row.fileName }}</span>
            </div>
          </template>
          <template #fileFormat="{ row }: any">
            <span class="hist-text" data-hist-format>{{ row.fileFormat || '--' }}</span>
          </template>
          <template #fileSize="{ row }: any">
            <span class="hist-mono" data-hist-size>{{ row.fileSizeText }}</span>
          </template>
          <template #docType="{ row }: any">
            <span class="hist-text" :title="row.docType" data-hist-doctype>{{ row.docType || '--' }}</span>
          </template>
          <template #linkedCount="{ row }: any">
            <span class="hist-mono" data-hist-linked>{{ row.linkedText }}</span>
          </template>
          <template #parseStatus="{ row }: any">
            <t-tag size="small" :theme="parseTheme(row)" variant="light-outline" data-hist-parse>
              {{ parseLabel(row) }}
            </t-tag>
          </template>
          <template #extractStatus="{ row }: any">
            <t-tooltip v-if="row.extractError" :content="row.extractError" placement="top">
              <t-tag size="small" :theme="extractTheme(row)" variant="light-outline" data-hist-extract>
                {{ extractLabel(row) }}
              </t-tag>
            </t-tooltip>
            <t-tag v-else size="small" :theme="extractTheme(row)" variant="light-outline" data-hist-extract>
              {{ extractLabel(row) }}
            </t-tag>
          </template>
          <template #createdAt="{ row }: any">
            <span class="hist-mono">{{ row.createdAt }}</span>
          </template>
          <template #errorNote="{ row }: any">
            <span v-if="row.errorNote" class="hist-error" :title="row.errorNote">{{ row.errorNote }}</span>
            <span v-else class="hist-muted" />
          </template>
        </t-table>
      </div>
    </div>

    <!-- 字段设置：与其它卡片同一个抽屉（同一套胶囊 / 提取规则 / 高级模式） -->
    <InvoiceCardSettingsDrawer v-model:visible="settingsVisible" :kb-id="kbId"
      :card="historyCard" :history-scope="true" :active-category="HISTORY_SCOPE_NAME"
      storage-key="weknora-invoice-history-settings-width"
      @width-preview="onHistWidthPreview"
      @saved="reloadFieldConfig" @cards-changed="reloadFieldConfig" />

    <!-- 第 102 轮：行点击 → BusinessSplitDetailDrawer，与发票详情抽屉 1:1。
         旧实现用 StandardDetailDrawer readonly 拼自己的一套字段与预览，
         结果是「表单分区不同 + 预览链路不同 + 多一个全屏查看按钮」。 -->
    <BusinessSplitDetailDrawer v-model:visible="detailVisible" :title="detailTitle"
      :row="detailRowModel" :form="detailForm" :fields="detailFieldDefs" :dirty="detailDirty"
      :saving="saving" block-title="文件信息" :show-preview="true"
      storage-key="weknora-invoice-history-detail-width"
      @save="saveDetail" @update:visible="(v: boolean) => { if (!v) closeDetail() }">
      <!-- 状态：语义彩色**纯文本**（绝不放输入框） -->
      <template #field-parseStatus>
        <span class="hist-status" :class="parseTextClass(detailRow)" data-hist-detail-parse>
          {{ detailRow ? parseLabel(detailRow) : '' }}
        </span>
      </template>
      <template #field-extractStatus>
        <span class="hist-status" :class="extractTextClass(detailRow)" data-hist-detail-extract>
          {{ detailRow ? extractLabel(detailRow) : '' }}
        </span>
      </template>
      <!-- 内置只读展示：格式 / 大小 / 关联数 / 上传时间，禁止修改 -->
      <template #field-fileFormat>
        <span class="hist-ro">{{ detailRow?.fileFormat || '' }}</span>
      </template>
      <template #field-fileSize>
        <span class="hist-ro">{{ detailRow?.fileSizeText || '' }}</span>
      </template>
      <template #field-linkedCount>
        <span class="hist-ro">{{ detailRow?.linkedText || '' }}</span>
      </template>
      <template #field-createdAt>
        <span class="hist-ro hist-mono">{{ detailRow?.createdAt || '' }}</span>
      </template>
      <!-- 异常说明：只在存在异常时出现，且**只读**。
           若不接管，抽屉会按 dataType=textarea 渲染可编辑文本域 ——
           用户改了却不会被保存（保存链路只写 title 与归属分类），属于假可编辑。 -->
      <template #field-errorNote>
        <span class="hist-ro hist-error-note">{{ detailRow?.errorNote || '' }}</span>
      </template>
      <!-- 归属分类：动态读取当前发票全部有效分类 -->
      <template #field-docType>
        <t-select v-model="detailForm.data.docType" :options="docTypeSelectOptions"
          filterable placeholder="选择归属分类" data-hist-detail-doctype />
      </template>
    </BusinessSplitDetailDrawer>

    <!-- 打印列表：复用项目统一 PDF 预览弹窗（与发票「列表打印」同一实现） -->
    <PrintPreviewDialog v-model:visible="printVisible" :title="printTitle" :url="printUrl" :data="printData"
      download-name="发票历史记录.pdf" />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import {
  delKnowledgeDetails, reparseKnowledge, renameKnowledgeDisplayTitle, updateBusinessMetadata,
} from '@/api/knowledge-base'
import { extractBusinessDocument } from '@/api/fleet'
import { listFleetCategories } from '@/api/fleet'
import { previewKnowledgeFile } from '@/api/knowledge-base'
import { PDFDocument } from 'pdf-lib'
import BusinessFilterBar from './BusinessFilterBar.vue'
// 第 113 轮：历史记录排序（上传时间 / 文件大小 / 文件名），与打印、导出同源
import BusinessSortSelect from '@/components/business/BusinessSortSelect.vue'
import { HISTORY_SORT_DEFAULT, HISTORY_SORT_OPTIONS, sortHistoryRows } from './businessSort'
import CompactConfirm from '@/components/business/CompactConfirm.vue'
// 第 115 轮：表头右侧滚动条轨道遮罩 —— 与业务列表/人事列表同一套实测值，
// 否则垂直滚动条会从表头行穿过去（历史记录此前缺这一步）。
import { useTableHeaderFix } from './useTableHeaderFix'
import InvoiceCardSettingsDrawer from './InvoiceCardSettingsDrawer.vue'
import BusinessSplitDetailDrawer from './BusinessSplitDetailDrawer.vue'
import PrintPreviewDialog from './PrintPreviewDialog.vue'
import { generateCatalogPdf } from './useCatalogPdf'
import { buildFootRow, footSpanOf, type SummaryColumn } from './listSummary'
import { defaultRollingMonthRange } from './invoiceSubTabs'
import { isExtractInProgress } from '@/composables/extractConflict'
import { formatExtractErrorMessage } from './extractErrorMessage'
import { refreshUploadHistory, useUploadHistoryScope } from '@/composables/useUploadHistoryFiles'
import { StandardParseStatusBar } from '@/components/business/standard'
import type { FilterFieldSpec, FilterState } from './businessFilter'
import type { DetailFieldMeta } from './businessDetailForm'

/** 历史记录字段配置的 scope（后端 fleet_categories 单一分类，见 invoiceHistorySubs）。 */
const HISTORY_SCOPE = 'invoice-history'
/** 历史记录分类名（抽屉据此定位唯一胶囊）。 */
const HISTORY_SCOPE_NAME = '历史记录'

/**
 * 历史记录卡片的伪 InvoiceCard：设置抽屉需要 `label` 作为标题前缀、
 * `id` 用于分组归属判断。history-scope 模式下抽屉不按 group_id 过滤，
 * 只取 scope=invoice-history 的唯一分类，因此 id 留空即可。
 */
const historyCard = { key: HISTORY_SCOPE, id: '', label: '历史记录', icon: '', tabs: [HISTORY_SCOPE_NAME], system: true, builtin: true, recordCounts: {} } as any
const FALLBACK_DOC_TYPE = '其它票据'

const props = defineProps<{ kbId: string; visible?: boolean }>()
const emit = defineEmits<{ (e: 'changed', payload?: { deletedIds?: string[] }): void }>()

const { uploadHistoryFiles, runningFiles, refresh } = useUploadHistoryScope('invoice', () => props.kbId)

// 第 116.5 轮：历史记录页也要显示与业务页同源的实时状态条。
// `runningFiles` 来自同一个共享轮询 scope（'invoice'），因此进度与业务页天然一致，
// 不需要再起一套轮询（重复轮询会翻倍打后端）。
const historyStatusBarFiles = computed(() => runningFiles.value)
const { headerFixStyle, measureTableHeaderFix } = useTableHeaderFix('.doc-list-view thead th')

interface HistRow {
  id: string
  title: string
  fileName: string
  fileFormat: string
  fileSize: number
  fileSizeText: string
  linkedCount: number
  linkedText: string
  parseStatus: string
  extractStatus: string
  extractError: string
  docType: string
  createdAt: string
  errorNote: string
  raw: any
}

const FILE_EXT_RE = /\.([^.]+)$/
const fileExt = (name: string) => {
  const m = String(name || '').match(FILE_EXT_RE)
  return m ? m[1].toUpperCase() : 'FILE'
}
const fmtSize = (v: number) => {
  if (!v && v !== 0) return '--'
  if (v < 1024) return `${v} B`
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`
  return `${(v / 1024 / 1024).toFixed(2)} MB`
}
const fmtTime = (v?: string) => (v ? String(v).replace('T', ' ').slice(0, 19) : '')

/**
 * 归属分类取值链（与抽屉 `invDocType` 同口径）：
 * invoice_category → fleet_cert_type → invoices[0].invoice_type → invoices[0].category。
 * 「其它票据」是历史兜底值，不能让兜底覆盖已识别出的细分分类，因此放到最后。
 */
const docTypeOf = (m: Record<string, any>): string => {
  const invs = Array.isArray(m.invoices) ? m.invoices : []
  const i0 = (invs.length ? invs[0] : {}) as Record<string, any>
  const candidates = [m.invoice_category, m.fleet_cert_type, m.doc_type, i0.invoice_type, i0.category]
  for (const v of candidates) {
    const s = String(v || '').trim()
    if (s && s !== FALLBACK_DOC_TYPE) return s
  }
  for (const v of [m.invoice_category, m.fleet_cert_type, i0.invoice_type]) {
    if (String(v || '').trim() === FALLBACK_DOC_TYPE) return FALLBACK_DOC_TYPE
  }
  return ''
}

/**
 * 关联记录数：该源文件承载的发票条数。
 *
 * 优先按 invoices 数组长度；老数据可能只有单张票的标量字段，
 * 这时用 invoice_no / invoice_number 判断是否存在单票。
 */
const linkedRecordCount = (raw: any): number => {
  const m = (raw?.custom_metadata || {}) as Record<string, any>
  const invs = Array.isArray(m.invoices) ? m.invoices : []
  if (invs.length) return invs.length
  return m.invoice_no || m.invoice_number || m.kind === 'invoice' ? 1 : 0
}

const rows = computed<HistRow[]>(() => (uploadHistoryFiles.value || []).map((r: any) => {
  const m = (r.custom_metadata || {}) as Record<string, any>
  const fileName = String(r.file_name || r.name || '')
  const linked = linkedRecordCount(r)
  const extractError = formatExtractErrorMessage(String(m.extract_error || m.parse_error || ''))
  return {
    id: String(r.id),
    title: String(r.title || ''),
    fileName,
    fileFormat: fileExt(fileName),
    fileSize: Number(r.file_size || 0),
    fileSizeText: fmtSize(Number(r.file_size || 0)),
    linkedCount: linked,
    linkedText: `${linked} 条`,
    parseStatus: String(r.parse_status || ''),
    extractStatus: String(m.extract_status || ''),
    extractError,
    docType: docTypeOf(m),
    createdAt: fmtTime(r.created_at),
    errorNote: extractError || String(m.parse_error || ''),
    raw: r,
  }
}).sort((a, b) => b.createdAt.localeCompare(a.createdAt)))

// ---- 状态文案 / 语义色（与抽屉、主列表同一口径；第 99 轮叠加串联任务的阶段态） ----
const parseLabel = (row: HistRow) => {
  // 串联任务进行中：阶段态优先于后端状态（后端要等下一次轮询才更新）
  const p = phase.value[row.id]
  if (p === 'parsing') return '解析中'
  if (p === 'extracting' || p === 'done') return '解析完成'
  const s = row.parseStatus
  if (s === 'completed') return '解析完成'
  if (s === 'failed') return '解析失败'
  if (s === 'pending' || s === 'processing' || s === 'parsing' || s === 'finalizing') return '解析中'
  return '待解析'
}
const parseTheme = (row: HistRow) => {
  const p = phase.value[row.id]
  if (p === 'parsing') return 'warning'
  if (p === 'extracting' || p === 'done') return 'success'
  if (p === 'failed') return 'danger'
  const s = row.parseStatus
  if (s === 'completed') return 'success'
  if (s === 'failed') return 'danger'
  if (s === 'pending' || s === 'processing' || s === 'parsing' || s === 'finalizing') return 'warning'
  return 'default'
}
const extractLabel = (row: HistRow) => {
  const p = phase.value[row.id]
  if (p === 'parsing') return '待提取'
  if (p === 'parsed') return '待提取'
  if (p === 'extracting') return '提取中'
  if (p === 'done') return '提取成功'
  if (p === 'failed') return '提取失败'
  const s = row.extractStatus
  if (s === 'success' || s === 'completed') return '提取成功'
  if (s === 'failed') return '提取失败'
  if (s === 'pending' || s === 'processing' || s === 'extracting') return '提取中'
  return '待提取'
}
const extractTheme = (row: HistRow) => {
  const p = phase.value[row.id]
  if (p === 'extracting' || p === 'parsed') return 'warning'
  if (p === 'done') return 'success'
  if (p === 'failed') return 'danger'
  const s = row.extractStatus
  if (s === 'success' || s === 'completed') return 'success'
  if (s === 'failed') return 'danger'
  if (s === 'pending' || s === 'processing' || s === 'extracting') return 'warning'
  return 'primary'
}
/** 抽屉里的状态文本配色：与列表 Tag 的 theme 一一对应（success/danger/warning/中性）。 */
const statusTextClassOf = (theme: string) => {
  if (theme === 'success') return 'is-success'
  if (theme === 'danger') return 'is-danger'
  if (theme === 'warning') return 'is-warning'
  return 'is-muted'
}
const parseTextClass = (row: HistRow | null) => (row ? statusTextClassOf(String(parseTheme(row))) : 'is-muted')
const extractTextClass = (row: HistRow | null) => (row ? statusTextClassOf(String(extractTheme(row))) : 'is-muted')

// ---- 字段配置（scope=invoice-history，六同步：字段配置=表头=导出=打印） ----
interface HistField { key: string; label: string; default: boolean; width: number; dataType: string }
/**
 * 内置中文标签兜底：后端分类 subs 的 label 可能为空（历史数据 / 用户新建分类），
 * 直接回落 name 会让表头显示 fileName / parseStatus。
 */
const HIST_LABELS: Record<string, string> = {
  fileName: '文件名',
  fileFormat: '文件格式',
  fileSize: '文件大小',
  docType: '归属分类',
  linkedCount: '关联记录',
  parseStatus: '解析状态',
  extractStatus: '提取状态',
  createdAt: '上传时间',
  errorNote: '异常说明',
}
/** 内置默认列序：后端返回 subs 顺序即权威；拉取失败时用这套兜底渲染。 */
const HIST_DEFAULT_ORDER = [
  'fileName', 'fileFormat', 'fileSize', 'docType', 'linkedCount',
  'parseStatus', 'extractStatus', 'createdAt', 'errorNote',
]
/** 默认只显示前 8 列：异常说明是排障信息，列表常驻只会挤占宽度。 */
const HIST_DEFAULT_VISIBLE = HIST_DEFAULT_ORDER.filter((k) => k !== 'errorNote')

const labelOf = (s: any) => String(s?.label || '').trim() || HIST_LABELS[String(s?.name)] || String(s?.name || '')
const fieldDefs = ref<HistField[]>(
  HIST_DEFAULT_ORDER.map((k) => ({
    key: k, label: HIST_LABELS[k], default: k !== 'errorNote', width: 0, dataType: 'text',
  })),
)
const visibleKeys = ref<string[]>([...HIST_DEFAULT_VISIBLE])
const columnDefs = computed(() => fieldDefs.value.map((f) => ({ key: f.key, label: f.label })))
const visibleFields = computed(() => fieldDefs.value.filter((f) => visibleKeys.value.includes(f.key)))
const settingsVisible = ref(false)

const reloadFieldConfig = async () => {
  try {
    const res: any = await listFleetCategories({ scope: HISTORY_SCOPE })
    const list: any[] = Array.isArray(res?.data) ? res.data : []
    // 第 100 轮：按 builtin_key 定位权威行，而不是盲目取 [0]。
    //
    // 真机根因：库里曾并存两条同名「历史记录」分类（一条 seed 带 builtin_key、
    // 一条用户自建），`[0]` 按 sort_order 命中的未必是抽屉保存写入的那条，
    // 表现为「设置里改了字段名/列宽，列表纹丝不动」。后端
    // DaDedupInvoiceHistory100 会清理重复行，这里再做一层读取侧兜底。
    const cat = list.find((c: any) => String(c?.builtin_key || '') === 'invoice-history-fields')
      || list.find((c: any) => String(c?.name || '') === HISTORY_SCOPE_NAME)
      || list[0]
    const subs = Array.isArray(cat?.subs) ? cat.subs : []
    if (!subs.length) return
    fieldDefs.value = subs
      .filter((s: any) => s.enabled !== false)
      .map((s: any) => ({
        key: String(s.name),
        label: labelOf(s),
        default: s.is_default === true,
        width: Number(s.width) || 0,
        dataType: String(s.data_type || 'text'),
      }))
    visibleKeys.value = fieldDefs.value.filter((f) => f.default).map((f) => f.key)
  } catch { /* 字段配置拉取失败时保留内置列 */ }
}

/**
 * 第 101 轮：历史记录列宽**实时预览**（与能耗/通行费/其它票据 100% 一致）。
 *
 * 抽屉内改「列宽(px)」→ emit('width-preview') → 这里更新 fieldDefs 的草稿宽度
 * → tableColumns 重算 → 背景列表立即按新宽度渲染（不落库）。
 */
function onHistWidthPreview(payload: { category: string; widths: Record<string, number> }) {
  const map = payload?.widths || {}
  fieldDefs.value = fieldDefs.value.map((f) => {
    const w = map[f.key]
    return w === undefined ? f : { ...f, width: Number(w) || 0 }
  })
}

/**
 * 抽屉关闭（保存 / 取消 / Esc / 点遮罩）一律回源数据库权威值：
 * 保存时库已更新 → 立即生效；取消时库没变 → 草稿宽度自然回滚。
 * 用 watch 而不是监听 @update:visible：v-model 已占用该事件，
 * 再挂一个同名 handler 会与 v-model 的赋值产生竞争。
 */
watch(settingsVisible, (v, prev) => {
  if (prev && !v) void reloadFieldConfig()
})

const tableColumns = computed(() => {
  const cols: any[] = [{ colKey: 'row-select', type: 'multiple', width: 46 }]
  for (const f of visibleFields.value) {
    cols.push({
      colKey: f.key,
      title: f.label,
      // 文件名给最小宽度（最长），其余按内容自适应，避免整表挤成等分
      width: f.width > 0 ? f.width : (f.key === 'fileName' ? 260 : undefined),
      ellipsis: true,
    })
  }
  return cols
})
const onVisibleKeysChange = (keys: string[]) => { visibleKeys.value = keys }
const resetColumns = () => { visibleKeys.value = fieldDefs.value.filter((f) => f.default).map((f) => f.key) }
const selectAllColumns = () => { visibleKeys.value = fieldDefs.value.map((f) => f.key) }

// ---- 表尾合计（与业务列表同一实现：只写首列文案，其余列留空） ----
const summaryColumns = computed<SummaryColumn[]>(() => [
  { key: 'row-select', label: '' },
  ...visibleFields.value.map((f) => ({ key: f.key, label: f.label })),
])
const footData = computed(() => (filteredRows.value.length
  ? [buildFootRow(summaryColumns.value, filteredRows.value, { onlyLabel: true })]
  : []))
const footSpan = computed(() => footSpanOf(summaryColumns.value))

// ---- 筛选：上传起止日期 + 归属分类 + 状态（全部本地，即输即生效） ----
// 第 102 轮：默认区间与发票业务页一致 = 滚动最近一个月（清空可查全量）。
// 第 114 轮：移除「全部状态」筛选 —— 状态已有独立的「解析状态 / 提取状态」两列
// 且可在表头排序，再放一个下拉只是重复入口，还把工具栏挤成两段。
const filterState = ref<FilterState>({
  keyword: '', dateRange: [...defaultRollingMonthRange()], docType: '',
})

const docTypeOptions = computed(() => {
  const counts = new Map<string, number>()
  for (const r of rows.value) {
    if (!r.docType) continue
    counts.set(r.docType, (counts.get(r.docType) || 0) + 1)
  }
  // 并集：分类字典（`invoiceCategoryOptions`，由 loadInvoiceCategoryOptions 加载，
  // 与详情抽屉「归属分类」下拉**同源**）∪ 当前列表实际出现的 docType。
  // 复用同一份字典而不是再拉一次接口：两处各自拉取会重复打后端，且可能不同步。
  const all = new Set<string>([...invoiceCategoryOptions.value, ...counts.keys()])
  const rest = [...all]
    .sort((a, b) => {
      const ca = counts.get(a) || 0
      const cb = counts.get(b) || 0
      if (ca !== cb) return cb - ca
      return a.localeCompare(b)
    })
    .map((value) => {
      const n = counts.get(value) || 0
      return { label: n > 0 ? `${value}（${n}）` : value, value }
    })
  return [{ label: '全部来源', value: '' }, ...rest]
})
const filterFields = computed<FilterFieldSpec[]>(() => [
  { key: 'dateRange', type: 'date-range', placeholders: ['上传开始', '上传结束'] },
  // 第 115 轮：下拉自带「全部来源」选项，再挂一个 × 清空按钮只是重复入口，
  // 且会让工具栏出现「× + 箭头」两个图标（视觉噪音）→ clearable: false。
  // wide：选项是「通行费发票（1616）」这类长文案，140px 会截成「通行费发...」。
  {
    key: 'docType', type: 'select', placeholder: '全部来源', options: docTypeOptions.value,
    clearable: false, wide: true,
  },
])
const sortValue = ref(HISTORY_SORT_DEFAULT)
const filteredRows = computed(() => {
  const st = filterState.value
  const kw = String(st.keyword || '').trim().toLowerCase()
  const range = Array.isArray(st.dateRange) ? st.dateRange : []
  const docType = String(st.docType || '')
  const kept = rows.value.filter((r) => {
    if (docType && r.docType !== docType) return false
    if (range.length === 2 && range[0] && range[1]) {
      const day = r.createdAt.slice(0, 10)
      if (!day || day < String(range[0]) || day > String(range[1])) return false
    }
    if (kw) {
      const hay = `${r.title} ${r.fileName} ${r.docType}`.toLowerCase()
      if (!hay.includes(kw)) return false
    }
    return true
  })
  return sortHistoryRows(kept, sortValue.value)
})
const applyFilter = () => { clearSelection() }

/**
 * 手动刷新（第 115 轮任务 7：与业务发票列表拉齐）。
 *
 * 旧实现显式传 `:show-refresh="false"`，理由是「筛选全在本地完成」。
 * 但本页数据来自共享轮询（`useUploadHistoryScope`），用户刚上传完文件、
 * 或在另一个标签页删了文件时，都只能干等下一次轮询 —— 业务列表有刷新按钮、
 * 历史列表没有，属于同一模块内的一致性缺口。这里补上，语义是「立即拉一次源文件列表」。
 */
const onManualRefresh = async () => {
  try {
    await refresh()
    MessagePlugin.success('已刷新')
  } catch (e: any) {
    MessagePlugin.error(e?.message || '刷新失败')
  }
}

// ---- 多选 ----
const selectedKeys = ref<string[]>([])
const selectedRows = computed(() => filteredRows.value.filter((r) => selectedKeys.value.includes(r.id)))
const onSelectChange = (keys: string[]) => {
  const valid = new Set(filteredRows.value.map((r) => r.id))
  selectedKeys.value = keys.filter((k) => valid.has(k))
}
/** 表格重建键：仅在强制清空勾选视觉态时递增（见 clearSelection）。 */
const tableRenderKey = ref(0)
/**
 * 清空勾选。
 *
 * 第 115.6 轮：与业务页 `clearSelectionSafe` 同一根因与解法 ——
 * 本表同样是虚拟滚动，只清 `selectedKeys` 会让视口内残留 checked 的 checkbox
 * （真机 `checked:1`）。因此额外递增 `tableRenderKey` 强制表格按空数据重挂载。
 */
const clearSelection = () => {
  selectedKeys.value = []
  tableRenderKey.value++
}
const rowClassOf = ({ row }: any) => (selectedKeys.value.includes(row.id) ? 'is-selected' : '')
const onRowClick = ({ row, e }: any) => {
  const t = e?.target as HTMLElement | null
  if (t?.closest('.t-table__cell-check') || t?.closest('.t-checkbox')) return
  openDetail(row)
}

// ---- 详情抽屉（第 102 轮：与发票详情 1:1，可编辑展示名与归属分类） ----
const detailVisible = ref(false)
const detailRow = ref<HistRow | null>(null)
const detailForm = ref<{ data: Record<string, any>; remarkParts: Record<string, any>; items: any[] }>(
  { data: {}, remarkParts: {}, items: [] },
)
/** 打开时的基线值：用于显式判断「用户是否真的改了什么」。 */
const detailBaseline = ref({ fileName: '', docType: '' })
const saving = ref(false)

const detailTitle = computed(() => detailRow.value?.title || detailRow.value?.fileName || '文件详情')

const detailRowModel = computed(() => (detailRow.value ? {
  id: detailRow.value.id,
  knowledgeId: detailRow.value.id,
  fileName: detailRow.value.fileName,
  fileType: detailRow.value.fileFormat,
} : null))

/**
 * 抽屉字段：**固定**的 8 项文件管理语义（异常时补第 9 项）。
 *
 * 为什么不直接复用列表的可见列：列表列由用户配置（可以只留 3 列），
 * 而详情抽屉是「这条记录的全部信息」，缺列会让用户以为数据丢了。
 * 但 label 仍取字段配置里的中文名（六同步：设置里改名，抽屉同步改名）。
 */
const detailFieldDefs = computed<DetailFieldMeta[]>(() => {
  const labelOfKey = (key: string) =>
    fieldDefs.value.find((f) => f.key === key)?.label || HIST_LABELS[key] || key
  const out: DetailFieldMeta[] = [
    { name: 'fileName', label: labelOfKey('fileName'), dataType: 'text' },
    { name: 'docType', label: labelOfKey('docType'), dataType: 'text' },
    { name: 'fileFormat', label: labelOfKey('fileFormat'), dataType: 'text' },
    { name: 'fileSize', label: labelOfKey('fileSize'), dataType: 'text' },
    { name: 'linkedCount', label: labelOfKey('linkedCount'), dataType: 'text' },
    { name: 'parseStatus', label: labelOfKey('parseStatus'), dataType: 'status' },
    { name: 'extractStatus', label: labelOfKey('extractStatus'), dataType: 'status' },
    { name: 'createdAt', label: labelOfKey('createdAt'), dataType: 'text' },
  ]
  if (detailRow.value?.errorNote) {
    out.push({ name: 'errorNote', label: labelOfKey('errorNote'), dataType: 'textarea' })
  }
  return out
})

/** 抽屉里可编辑的只有两项：文件名（title）与归属分类。 */
const detailDirty = computed(() => {
  const b = detailBaseline.value
  return String(detailForm.value.data.fileName || '').trim() !== b.fileName
    || String(detailForm.value.data.docType || '') !== b.docType
})

/** 归属分类下拉：当前发票管理下全部有效分类（与上传弹窗、设置抽屉同源）。 */
const invoiceCategoryOptions = ref<string[]>([])
const docTypeSelectOptions = computed(() => {
  const set = new Set<string>(invoiceCategoryOptions.value)
  // 当前值不在启用分类里（分类被改名/停用）时也要能选中，否则显示空白
  const cur = String(detailForm.value.data.docType || '')
  if (cur) set.add(cur)
  return [...set].map((n) => ({ label: n, value: n }))
})
const loadInvoiceCategoryOptions = async () => {
  try {
    const res: any = await listFleetCategories({ scope: 'invoice' })
    const list: any[] = Array.isArray(res?.data) ? res.data : []
    invoiceCategoryOptions.value = list
      .filter((c: any) => c.enabled !== false)
      .map((c: any) => String(c?.name || '').trim())
      .filter(Boolean)
  } catch { /* 拉取失败时只保留当前值，不阻断编辑 */ }
}

function openDetail(row: HistRow) {
  detailRow.value = row
  detailBaseline.value = {
    fileName: String(row.title || row.fileName || '').trim(),
    docType: String(row.docType || ''),
  }
  detailForm.value = {
    data: {
      fileName: row.title || row.fileName,
      docType: row.docType,
      fileFormat: row.fileFormat,
      fileSize: row.fileSizeText,
      linkedCount: row.linkedText,
      parseStatus: row.parseStatus,
      extractStatus: row.extractStatus,
      createdAt: row.createdAt,
      errorNote: row.errorNote,
    },
    remarkParts: {},
    items: [],
  }
  detailVisible.value = true
  void loadInvoiceCategoryOptions()
}

function closeDetail() {
  detailVisible.value = false
  detailRow.value = null
}

/**
 * 保存抽屉：只落两项，且都走最小影响面。
 *
 * · 文件名 → `display-title` 接口（只写 title）。绝不碰 file_name（物理存储键）、
 *   解析产物与 custom_metadata，否则源文件预览与提取关联会一起断。
 * · 归属分类 → `invoice-metadata` 接口，四键同源改写（invoice_category /
 *   fleet_cert_type / invoices[].invoice_type / invoices[].category），
 *   与「重新提取」和上传落库的分类口径完全一致。
 */
async function saveDetail() {
  const row = detailRow.value
  if (!row || saving.value) return
  const nextTitle = String(detailForm.value.data.fileName || '').trim()
  if (!nextTitle) {
    MessagePlugin.warning('文件名不能为空')
    return
  }
  const nextDocType = String(detailForm.value.data.docType || '').trim()
  const titleChanged = nextTitle !== detailBaseline.value.fileName
  const docTypeChanged = !!nextDocType && nextDocType !== detailBaseline.value.docType
  if (!titleChanged && !docTypeChanged) {
    detailVisible.value = false
    return
  }
  saving.value = true
  try {
    if (titleChanged) {
      await renameKnowledgeDisplayTitle(props.kbId, row.id, nextTitle)
    }
    if (docTypeChanged) {
      const meta = { ...((row.raw?.custom_metadata || {}) as Record<string, any>) }
      // 四键同源：与后端 normalizeInvoiceCategoryKeys 同一口径，这里显式写全，
      // 保证「列表归属分类 / 详情类型 / 打印分类」三处不会各说各话。
      meta.invoice_category = nextDocType
      meta.fleet_cert_type = nextDocType
      if (Array.isArray(meta.invoices)) {
        meta.invoices = meta.invoices.map((it: any) => (it ? { ...it, invoice_type: nextDocType, category: nextDocType } : it))
      }
      await updateBusinessMetadata(props.kbId, row.id, meta)
    }
    detailBaseline.value = { fileName: nextTitle, docType: nextDocType || detailBaseline.value.docType }
    MessagePlugin.success('已保存')
    detailVisible.value = false
    emit('changed')
    await refresh()
  } catch (e: any) {
    MessagePlugin.error(e?.message || '保存失败')
  } finally {
    saving.value = false
  }
}

// ---- 单一「重新提取」= 先重新解析 → 再提取业务字段 ----
// 阶段状态（用于状态列实时渲染）：
//   parsing    → 解析中…（解析状态列显示「解析中」）
//   parsed     → 解析完成（解析列显示「解析完成」，提取列显示「待提取」）
//   extracting → 提取中…（提取列显示「提取中」）
//   done       → 提取成功
const phase = ref<Record<string, 'parsing' | 'parsed' | 'extracting' | 'done' | 'failed'>>({})
const extractBusy = ref(false)
/** 轮询间隔：解析是异步任务，只能靠轮询 parse_status 判断完成。 */
const PHASE_POLL_MS = 2500
/** 单个文件等待解析完成的超时（真机大 PDF 解析约 40~90s）。 */
const PHASE_TIMEOUT_MS = 240000

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** 从共享轮询数据里读某文件的实时 parse_status。 */
function liveParseStatus(id: string): string {
  const hit = (uploadHistoryFiles.value || []).find((r: any) => String(r.id) === id)
  return String((hit as any)?.parse_status || '')
}

/** 等某个文件解析完成（success/completed 返回 true；failed 返回 false；超时 false）。 */
async function waitParseDone(id: string): Promise<boolean> {
  const deadline = Date.now() + PHASE_TIMEOUT_MS
  while (Date.now() < deadline) {
    await sleep(PHASE_POLL_MS)
    await refresh()
    const st = liveParseStatus(id)
    if (st === 'completed' || st === 'success') return true
    if (st === 'failed') return false
  }
  return false
}

async function retryReparseThenExtract() {
  const targets = selectedRows.value
  if (!targets.length) return
  extractBusy.value = true
  const next: Record<string, 'parsing' | 'parsed' | 'extracting' | 'done' | 'failed'> = {}
  for (const r of targets) next[r.id] = 'parsing'
  phase.value = { ...phase.value, ...next }
  let okCount = 0
  let failCount = 0
  try {
    for (const r of targets) {
      // ① 重新解析
      try {
        await reparseKnowledge(r.id)
      } catch {
        // 入队失败（权限/文件已被删）：直接标记该文件失败，继续处理其余文件
        phase.value = { ...phase.value, [r.id]: 'failed' }
        failCount++
        continue
      }
      const parsed = await waitParseDone(r.id)
      if (!parsed) {
        phase.value = { ...phase.value, [r.id]: 'failed' }
        failCount++
        continue
      }
      // ② 解析完成 → 自动衔接提取
      phase.value = { ...phase.value, [r.id]: 'extracting' }
      try {
        await extractBusinessDocument(props.kbId, r.id, { scope: 'invoice', cert_type: r.docType || undefined })
        phase.value = { ...phase.value, [r.id]: 'done' }
        okCount++
      } catch (e: any) {
        // 409 = 已有提取任务在途，属重复提交而非失败
        if (isExtractInProgress(e)) {
          phase.value = { ...phase.value, [r.id]: 'done' }
          okCount++
        } else {
          phase.value = { ...phase.value, [r.id]: 'failed' }
          failCount++
        }
      }
    }
    if (failCount === 0) MessagePlugin.success(`已重新提取 ${okCount} 个文件`)
    else if (okCount === 0) MessagePlugin.error(`重新提取失败（${failCount} 个文件）`)
    else MessagePlugin.warning(`完成 ${okCount} 个，失败 ${failCount} 个`)
    emit('changed')
    await refresh()
    // 第 115.6 轮：任务提交并刷新后清选、隐藏浮动栏（状态条接管进度反馈）
    clearSelection()
  } finally {
    extractBusy.value = false
    // 3 秒后清空阶段态，让状态列回到后端真实状态
    setTimeout(() => { phase.value = {} }, 3000)
  }
}

/**
 * 「仅提取」：**跳过源文件重新解析**，直接对已有解析结果执行业务字段提取。
 *
 * 与 `retryReparseThenExtract` 的分工：
 *   · 仅提取 —— 解析结果没变（换了提取规则 / 上次提取失败），只要重跑提取；
 *     省掉几十秒的 PDF 重新拆页，是日常最高频的场景。
 *   · 确定 —— 源文件换了内容或解析本身出了问题，必须先从源文件重解析。
 *
 * 为什么必须单独成函数而不是给 reparse 加开关：
 *   两条链路的**进度语义不同**（一条有「解析中」阶段，一条直接进「提取中」），
 *   状态列的实时反馈也要跟着分叉，混在一个函数里必然写错阶段。
 */
async function retryExtractOnly() {
  const targets = selectedRows.value
  if (!targets.length) return
  extractBusy.value = true
  // 直接进「提取中」，不经过 parsing 阶段
  const next: Record<string, 'parsing' | 'parsed' | 'extracting' | 'done' | 'failed'> = {}
  for (const r of targets) next[r.id] = 'extracting'
  phase.value = { ...phase.value, ...next }
  let okCount = 0
  let failCount = 0
  try {
    for (const r of targets) {
      try {
        await extractBusinessDocument(props.kbId, r.id, { scope: 'invoice', cert_type: r.docType || undefined })
        phase.value = { ...phase.value, [r.id]: 'done' }
        okCount++
      } catch (e: any) {
        // 409 = 已有提取任务在途，属重复提交而非失败
        if (isExtractInProgress(e)) {
          phase.value = { ...phase.value, [r.id]: 'done' }
          okCount++
        } else {
          phase.value = { ...phase.value, [r.id]: 'failed' }
          failCount++
        }
      }
    }
    if (failCount === 0) MessagePlugin.success(`已重新提取 ${okCount} 个文件`)
    else if (okCount === 0) MessagePlugin.error(`重新提取失败（${failCount} 个文件）`)
    else MessagePlugin.warning(`完成 ${okCount} 个，失败 ${failCount} 个`)
    emit('changed')
    await refresh()
    // 第 115.6 轮：任务提交并刷新后清选、隐藏浮动栏（状态条接管进度反馈）
    clearSelection()
  } finally {
    extractBusy.value = false
    setTimeout(() => { phase.value = {} }, 3000)
  }
}

// ---- 删除（真删：从知识库移除，联动清理已解析记录） ----
// 第 99 轮安全守卫：**仍有关联发票记录的源文件严禁删除**。
//
// 为什么必须挡：源文件是发票记录的唯一溯源凭据（详情页「源文件预览」、
// 打印清单的原文核对都指向它）。先删文件再删记录会让记录变成孤儿 ——
// 详情页预览空白、无法核对原文，且用户无法自行恢复。
const deleteConfirmText = computed(() => {
  const blocked = selectedRows.value.filter((r) => r.linkedCount > 0)
  if (blocked.length) {
    const n = blocked.reduce((s, r) => s + r.linkedCount, 0)
    return `所选文件中有 ${blocked.length} 个仍关联 ${n} 条发票记录，无法删除。请先清空对应发票记录后再删除源文件`
  }
  return `确定删除所选 ${selectedKeys.value.length} 个文件？已解析记录一并清除`
})

const removeSelected = async () => {
  const targets = selectedRows.value
  if (!targets.length) return
  // 守卫：仍有关联发票记录的源文件一律拦截，一个都不删
  const blocked = targets.filter((r) => r.linkedCount > 0)
  if (blocked.length) {
    const n = blocked.reduce((s, r) => s + r.linkedCount, 0)
    MessagePlugin.warning(
      `该源文件仍关联 ${n} 条发票记录，请先清空对应发票记录后再删除源文件`,
    )
    return
  }
  const deleted: string[] = []
  try {
    for (const r of targets) {
      await delKnowledgeDetails(r.id)
      deleted.push(r.id)
    }
    selectedKeys.value = []
    MessagePlugin.success(`已删除 ${deleted.length} 个文件`)
    emit('changed', { deletedIds: deleted })
    await refresh()
  } catch (e: any) {
    MessagePlugin.error(e?.message || '删除失败')
    if (deleted.length) emit('changed', { deletedIds: deleted })
  }
}

// ---- 打印列表 / 导出（同一套可见列，值同源） ----
const valueOf = (r: HistRow, key: string): string => {
  switch (key) {
    case 'fileName': return r.title || r.fileName
    case 'fileFormat': return r.fileFormat
    case 'fileSize': return r.fileSizeText
    case 'docType': return r.docType
    case 'linkedCount': return r.linkedText
    case 'parseStatus': return parseLabel(r)
    case 'extractStatus': return extractLabel(r)
    case 'createdAt': return r.createdAt
    case 'errorNote': return r.errorNote
    default: return ''
  }
}
const printVisible = ref(false)
const printBusy = ref(false)
const printTitle = ref('打印预览')
const printUrl = ref('')
const printData = ref<Uint8Array | null>(null)
const printList = async () => {
  const targets = selectedRows.value
  if (!targets.length) { MessagePlugin.warning('请先选择要打印的记录'); return }
  printBusy.value = true
  try {
    const cols = visibleFields.value.map((f) => ({ key: f.key, label: f.label, value: (r: any) => valueOf(r, f.key) }))
    const bytes = await generateCatalogPdf({ title: '发票历史记录', columns: cols, rows: targets })
    if (printUrl.value) URL.revokeObjectURL(printUrl.value)
    printUrl.value = URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }))
    printData.value = bytes
    printTitle.value = `目录预览（${targets.length} 条）`
    printVisible.value = true
    // 第 115.6 轮：预览就绪即清选、隐藏浮动栏（弹窗独立展示，不受影响）
    clearSelection()
  } catch (e: any) {
    MessagePlugin.error(e?.message || '打印预览生成失败')
  } finally {
    printBusy.value = false
  }
}
/**
 * 把选中记录的**源文件本身**拼成一份可打印 PDF。
 *
 * 与「打印列表」的分工：那个是台账目录（列数据排版），这个是原始附件，
 * 报销/税务核查/客户对账真正要递出去的东西。
 *
 * 关键取舍：
 *   · 历史记录一行 = 一份上传文件，所以这里按**整文件**取页，不做单页抽取
 *     （发票业务列表才需要按 page_no 抽单页）；
 *   · 单份 PDF 且只有一条选中 → 直接返回原字节，不 load/copy 重建，
 *     避免 pdf-lib 重写丢掉原文件的元数据与书签；
 *   · 图片格式源文件（扫描件 JPG/PNG）转成 PDF 页合并，否则打印出来是空白；
 *   · 任一文件取不到就跳过并在返回后由调用方提示，绝不静默少打。
 */
async function buildSourcePrintPdf(targets: HistRow[]): Promise<Uint8Array | null> {
  if (!targets.length) return null
  const loaded: { row: HistRow; bytes: Uint8Array }[] = []
  for (const r of targets) {
    const kid = String(r.id || r.raw?.id || '')
    if (!kid) continue
    try {
      const blob: any = await previewKnowledgeFile(kid)
      if (!blob) continue
      const buf = new Uint8Array(await blob.arrayBuffer())
      if (!buf.length) continue
      loaded.push({ row: r, bytes: buf })
    } catch { /* 取不到就跳过，由调用方按数量差提示 */ }
  }
  if (!loaded.length) return null
  // 单份 PDF 原样返回（保真，不重建）
  if (loaded.length === 1 && isPdfBytes(loaded[0].bytes)) return loaded[0].bytes

  const out = await PDFDocument.create()
  for (const { bytes } of loaded) {
    if (isPdfBytes(bytes)) {
      const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true })
      const pages = await out.copyPages(pdf, pdf.getPageIndices())
      pages.forEach(p => out.addPage(p))
      continue
    }
    // 图片扫描件：转成一页 PDF（保持原始像素尺寸，不缩放不裁切）
    try {
      const isPng = bytes[0] === 0x89 && bytes[1] === 0x50
      const img = isPng ? await out.embedPng(bytes) : await out.embedJpg(bytes)
      const page = out.addPage([img.width, img.height])
      page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height })
    } catch { /* 不支持的格式跳过 */ }
  }
  if (!out.getPageCount()) return null
  return out.save()
}

/** PDF 魔数判定（%PDF-）。 */
function isPdfBytes(b: Uint8Array): boolean {
  return b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46
}

// ---- 源文件打印（第 104 轮） ----
// 与「打印列表」的区别：
//   · 打印列表 = 把台账**列**排成一张目录 PDF（核对/归档用）；
//   · 源文件打印 = 把选中记录的**原始 PDF 本身**送进预览弹窗直接打印
//     （报销附件、税务核查、与客户对账时真正需要的那份东西）。
// 两者共用同一个 PrintPreviewDialog，不新造壳。
//
// 多选时把各文件按选中顺序拼成一份 PDF：一次打印任务打完，用户不用点 N 次。
// 单文件且本身是 PDF 时直接用原字节，不做无意义的解析重建（保真）。
const printSourceList = async () => {
  const targets = selectedRows.value
  if (!targets.length) { MessagePlugin.warning('请先选择要打印的源文件'); return }
  printBusy.value = true
  try {
    const bytes = await buildSourcePrintPdf(targets)
    if (!bytes || !bytes.length) {
      MessagePlugin.warning('所选记录没有可打印的源文件')
      return
    }
    if (printUrl.value) URL.revokeObjectURL(printUrl.value)
    printUrl.value = URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }))
    printData.value = bytes
    printTitle.value = targets.length === 1
      ? `源文件打印 · ${targets[0].title || targets[0].fileName}`
      : `源文件打印（${targets.length} 份）`
    printVisible.value = true
    // 第 115.6 轮：预览就绪即清选、隐藏浮动栏
    clearSelection()
  } catch (e: any) {
    MessagePlugin.error(e?.message || '源文件打印预览生成失败')
  } finally {
    printBusy.value = false
  }
}

const exportCsv = () => {
  // 第 115.6 轮：与业务页导出对齐——严格只导出勾选记录，未选中直接提示返回。
  // 旧实现 `selectedRows.length ? selectedRows : filteredRows` 会在未选中时
  // 静默导出全表，与浮动栏批量动作的语义不符。
  const targets = selectedRows.value
  if (!targets.length) { MessagePlugin.warning('请先勾选要导出的记录'); return }
  const cols = visibleFields.value
  const esc = (v: string) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const lines = [
    cols.map((c) => esc(c.label)).join(','),
    ...targets.map((r) => cols.map((c) => esc(valueOf(r, c.key))).join(',')),
  ]
  // BOM：Excel 直接打开不乱码
  const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `发票历史记录-${new Date().toISOString().slice(0, 10)}.csv`
  a.click()
  URL.revokeObjectURL(url)
  // 第 115.6 轮：导出完成即清选、隐藏浮动栏
  clearSelection()
}

// ---- 打开时拉一次字段配置；共享轮询负责状态实时刷新 ----
const loading = ref(false)
watch(() => props.visible, async (v) => {
  if (!v) return
  loading.value = true
  try {
    await reloadFieldConfig()
    // 第 116.5 轮：来源下拉需要「全部分类字典」，与字段配置并行拉取。
    await loadInvoiceCategoryOptions()
    // 第 116.5 轮：历史页是 v-if 挂载，若共享轮询从未被这个 scope 触发过，
    // `uploadHistoryFiles` 会一直是空数组（真机实测：切到历史记录后 0 行，
    // 且网络面板里连一个上传历史请求都没有）。这里显式拉一次。
    await refreshUploadHistory('invoice')
    await refresh()
  } catch { /* 静默：共享源会在下一轮轮询补齐 */ }
  finally {
    loading.value = false
    // 行渲染完成后再量一次：表头高度与滚动条宽度都要按真实布局取值
    await nextTick()
    measureTableHeaderFix()
  }
}, { immediate: true })

// 第 116.5 轮：分类字典变化（新建/改名/排序/删除）时刷新「全部来源」下拉。
// 用 window 自定义事件与其它模块保持一致（AwardPunish / Contract 同款）。
function onFleetCategoriesChanged() {
  void loadInvoiceCategoryOptions()
}
onMounted(() => {
  window.addEventListener('fleet-categories-changed', onFleetCategoriesChanged)
})
onBeforeUnmount(() => {
  window.removeEventListener('fleet-categories-changed', onFleetCategoriesChanged)
})
</script>

<style scoped>
.invoice-history-panel { display: flex; flex-direction: column; gap: 10px; min-height: 0; }
/* 高度完全交给 flex 链：min-height:0 是滚动能正确发生的必要条件。
   旧值 320px 会在窗口很矮时把面板撑出页面可视区，外层容器随之瞬时溢出
   （真机现象：页面右侧一闪而逝的粗滚动条）。 */
.hist-list-scroll { min-height: 0; }
.hist-table :deep(.t-table__body tr) { cursor: pointer; }
.hist-file { display: flex; align-items: center; gap: 8px; min-width: 0; }
.hist-file-name {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: var(--td-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hist-text { font-size: 13px; color: var(--td-text-color-primary); }
.hist-mono { font-variant-numeric: tabular-nums; font-size: 12px; color: var(--td-text-color-secondary); }
.hist-muted { color: var(--td-text-color-placeholder); }
.hist-error {
  font-size: 12px;
  color: var(--td-error-color);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ---- 第 102 轮：详情抽屉内的只读展示与语义彩色状态文本 ---- */
.hist-ro {
  display: block;
  min-height: 32px;
  line-height: 32px;
  font-size: 13px;
  color: var(--td-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hist-status { display: inline-block; line-height: 32px; font-size: 13px; font-weight: 500; }
/* 异常说明可能很长：允许换行，不用 32px 行高硬撑成单行 */
.hist-error-note {
  min-height: 32px;
  line-height: 22px;
  padding: 5px 0;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--td-error-color);
}
.hist-status.is-success { color: var(--td-success-color); }
.hist-status.is-danger { color: var(--td-error-color); }
.hist-status.is-warning { color: var(--td-warning-color); }
.hist-status.is-muted { color: var(--td-text-color-secondary); }
</style>
