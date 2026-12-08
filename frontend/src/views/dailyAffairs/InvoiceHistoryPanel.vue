<!--
  InvoiceHistoryPanel —— 发票管理的「历史记录」页面内标准列表（第 97 轮）。

  为什么从抽屉改成页面内列表：
    · 抽屉只有 860px，装不下「文件 / 归属分类 / 解析状态 / 提取状态 / 上传时间」五列；
    · 历史记录的职责是批量运维（重新解析、重新提取、导出、删除），
      这些动作需要多选 + 浮动栏，抽屉里做不了；
    · Demo 第 95/96 轮已经验证过「卡片 + 页面内列表」的形态。

  逻辑不重写：解析/提取状态判定、重试、删除、共享轮询全部沿用
  `useUploadHistoryFiles`（原 FleetUploadHistoryDrawer 的数据源与状态口径）。
-->
<template>
  <div class="invoice-history-panel" data-invoice-history-panel>
    <!-- 第 99 轮：删除搜索框（历史记录只有几十份文件，搜索价值低于占位成本），
         并把日期 / 归属分类 / 状态三个控件全部加宽，确保文案 100% 完整显示。 -->
    <BusinessFilterBar v-model="filterState" :fields="filterFields" :hide-search="true"
      :columns="columnDefs" :visible-keys="visibleKeys" :selected-count="selectedKeys.length"
      :show-refresh="false" settings-text="设置" class="hist-filter-bar"
      @columns-change="onVisibleKeysChange" @reset-columns="resetColumns"
      @select-all-columns="selectAllColumns" @filter-change="applyFilter"
      @settings="settingsVisible = true" @clear-selection="clearSelection">
      <template #batch-actions>
        <!-- 第 99 轮：合并「重新解析 + 重新提取」为单一「重新提取」。
             用户视角只有一个动作（让这份文件重新出结果），内部分两段：
             解析 → 等解析完成 → 自动提取业务字段。 -->
        <CompactConfirm content="确定对所选记录重新提取？将先重新解析源文件，再提取业务字段，已有结果会被覆盖"
          @confirm="retryReparseThenExtract">
          <t-button theme="default" variant="outline" size="small" :loading="extractBusy"
            :disabled="!selectedKeys.length" data-hist-batch-reextract>重新提取</t-button>
        </CompactConfirm>
        <t-button theme="default" variant="outline" size="small" :loading="printBusy"
          :disabled="!selectedKeys.length" data-hist-batch-print @click="printList">打印列表</t-button>
        <t-button theme="default" variant="outline" size="small" :disabled="!selectedKeys.length"
          data-hist-batch-export @click="exportCsv">导出</t-button>
        <CompactConfirm :content="deleteConfirmText" @confirm="removeSelected">
          <t-button theme="danger" variant="outline" size="small" :disabled="!selectedKeys.length"
            data-hist-batch-delete>删除</t-button>
        </CompactConfirm>
      </template>
    </BusinessFilterBar>

    <div class="doc-list-scroll hist-list-scroll">
      <div class="doc-list-view">
        <!-- 不用 sticky-header / max-height：面板高度受限时 TDesign 会走 affixed-header
             分支并在宽度未测得前把 thead 整个丢弃（真机：表头消失、只剩数据行）。
             滚动交给外层 .doc-list-scroll（与其它列表同一口径）。 -->
        <t-table :data="pagedRows" :columns="tableColumns" row-key="id" size="small" :hover="true"
          :loading="loading" class="doc-table hist-table"
          :selected-row-keys="selectedKeys" :row-class-name="rowClassOf"
          @select-change="onSelectChange" @row-click="onRowClick">
          <template #fileName="{ row }: any">
            <div class="hist-file" :title="`${row.title || row.fileName} · ${fmtSize(row.fileSize)}`"
              data-hist-file>
              <span class="hist-file-icon">{{ fileExt(row.fileName) }}</span>
              <span class="hist-file-name">{{ row.title || row.fileName }}</span>
              <span class="hist-file-size">{{ fmtSize(row.fileSize) }}</span>
            </div>
          </template>
          <template #docType="{ row }: any">
            <span class="hist-text" :title="row.docType">{{ row.docType || '--' }}</span>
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
        </t-table>
      </div>
    </div>

    <!-- 第 100 轮：历史记录设置与其它卡片设置抽屉**100% 同款** ——
         同一组件（InvoiceCardSettingsDrawer）、同样的胶囊布局、
         同样带「提取规则 / 高级模式」开关与手风琴 Prompt。
         旧实现走 StandardSettingDrawer + direct，没有提取规则与高级模式，
         用户口径是「历史记录也是一个分类，凭什么少一半能力」。
         history-scope 模式下抽屉只渲染「历史记录」这一个分类。 -->
    <InvoiceCardSettingsDrawer v-model:visible="settingsVisible" :kb-id="kbId"
      :card="historyCard" :history-scope="true" :active-category="HISTORY_SCOPE_NAME"
      storage-key="weknora-invoice-history-settings-width"
      @width-preview="onHistWidthPreview"
      @saved="reloadFieldConfig" @cards-changed="reloadFieldConfig" />

    <!-- 第 99 轮：行点击 → 标准详情抽屉（与其它分类完全同款）。
         底部集成可展开的「源文件预览」，复用中台 FilePreviewDialog 做真实 PDF/图片渲染，
         取代第 97 轮「双击文件名才预览」的隐藏交互。 -->
    <StandardDetailDrawer :visible="detailVisible" :title="detailTitle" readonly
      :fields="detailFields" :form="detailForm" storage-key="weknora-invoice-history-detail-width"
      data-hist-detail-drawer @update:visible="(v: boolean) => { if (!v) closeDetail() }">
      <div class="hist-detail" data-hist-detail>
        <StandardDetailForm :fields="detailFields" :form="detailForm" readonly :two-column="true" />
        <div class="hist-preview-block">
          <button type="button" class="hist-preview-toggle" data-hist-preview-toggle
            :aria-expanded="previewOpen" @click="togglePreview">
            <t-icon :name="previewOpen ? 'chevron-down' : 'chevron-right'" size="14px" />
            <span>源文件预览</span>
            <span class="hist-preview-hint">{{ detailRow?.fileName }}</span>
          </button>
          <div v-if="previewOpen" class="hist-preview-body" data-hist-preview-body>
            <div v-if="previewLoading" class="hist-preview-loading">正在加载源文件…</div>
            <div v-else-if="previewError" class="hist-preview-error">{{ previewError }}</div>
            <FilePreviewDialog v-else :visible="previewDialogVisible" :src="previewSrc"
              :file-name="detailRow?.fileName || ''" title="源文件预览"
              @update:visible="(v: boolean) => { if (!v) previewDialogVisible = false }" />
            <div v-if="!previewLoading && !previewError" class="hist-preview-inline">
              <t-button theme="default" variant="outline" size="small" data-hist-preview-open
                @click="previewDialogVisible = true">全屏查看</t-button>
            </div>
          </div>
        </div>
      </div>
    </StandardDetailDrawer>

    <!-- 打印列表：复用项目统一 PDF 预览弹窗（与发票「列表打印」同一实现） -->
    <PrintPreviewDialog v-model:visible="printVisible" :title="printTitle" :url="printUrl" :data="printData"
      download-name="发票历史记录.pdf" />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { delKnowledgeDetails, reparseKnowledge, getKnowledgePreviewUrl } from '@/api/knowledge-base'
import { extractBusinessDocument } from '@/api/fleet'
import { listFleetCategories } from '@/api/fleet'
import BusinessFilterBar from './BusinessFilterBar.vue'
import CompactConfirm from '@/components/business/CompactConfirm.vue'
import InvoiceCardSettingsDrawer from './InvoiceCardSettingsDrawer.vue'
import StandardDetailDrawer from '@/components/business/StandardDetailDrawer.vue'
import StandardDetailForm from '@/components/business/StandardDetailForm.vue'
import FilePreviewDialog from '@/components/business/FilePreviewDialog.vue'
import PrintPreviewDialog from './PrintPreviewDialog.vue'
import { generateCatalogPdf } from './useCatalogPdf'
import { isExtractInProgress } from '@/composables/extractConflict'
import { formatExtractErrorMessage } from './extractErrorMessage'
import { isUploadFileRunning, useUploadHistoryScope } from '@/composables/useUploadHistoryFiles'
import type { FilterFieldSpec, FilterState } from './businessFilter'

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
const PAGE_SIZE = 20
const FALLBACK_DOC_TYPE = '其它票据'

const props = defineProps<{ kbId: string; visible?: boolean }>()
const emit = defineEmits<{ (e: 'changed', payload?: { deletedIds?: string[] }): void }>()

const { uploadHistoryFiles, refresh } = useUploadHistoryScope('invoice', () => props.kbId)

interface HistRow {
  id: string
  title: string
  fileName: string
  fileSize: number
  parseStatus: string
  extractStatus: string
  extractError: string
  docType: string
  createdAt: string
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

const rows = computed<HistRow[]>(() => (uploadHistoryFiles.value || []).map((r: any) => {
  const m = (r.custom_metadata || {}) as Record<string, any>
  return {
    id: String(r.id),
    title: String(r.title || ''),
    fileName: String(r.file_name || r.name || ''),
    fileSize: Number(r.file_size || 0),
    parseStatus: String(r.parse_status || ''),
    extractStatus: String(m.extract_status || ''),
    extractError: formatExtractErrorMessage(String(m.extract_error || m.parse_error || '')),
    docType: docTypeOf(m),
    createdAt: fmtTime(r.created_at),
    raw: r,
  }
}).sort((a, b) => b.createdAt.localeCompare(a.createdAt)))

// ---- 状态文案 / 语义色（与抽屉、主列表同一口径；第 99 轮叠加串联任务的阶段态） ----
const parseLabel = (row: HistRow) => {
  // 串联任务进行中：阶段态优先于后端状态（后端要等下一次轮询才更新）
  const p = phase.value[row.id]
  if (p === 'parsing') return '解析中'
  if (p === 'extracting' || p === 'done') return '已完成'
  const s = row.parseStatus
  if (s === 'completed') return '已完成'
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

// ---- 字段配置（scope=invoice-history，六同步：字段配置=表头=导出=打印） ----
interface HistField { key: string; label: string; default: boolean; width: number }
/**
 * 内置中文标签兜底：后端分类 subs 的 label 可能为空（历史数据 / 用户新建分类），
 * 直接回落 name 会让表头显示 fileName / parseStatus。
 */
const HIST_LABELS: Record<string, string> = {
  fileName: '文件',
  docType: '归属分类',
  parseStatus: '解析状态',
  extractStatus: '提取状态',
  createdAt: '上传时间',
}
const labelOf = (s: any) => String(s?.label || '').trim() || HIST_LABELS[String(s?.name)] || String(s?.name || '')
const fieldDefs = ref<HistField[]>(
  ['fileName', 'docType', 'parseStatus', 'extractStatus', 'createdAt']
    .map((k) => ({ key: k, label: HIST_LABELS[k], default: true, width: 0 })),
)
const visibleKeys = ref<string[]>(fieldDefs.value.filter((f) => f.default).map((f) => f.key))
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
      }))
    visibleKeys.value = fieldDefs.value.filter((f) => f.default).map((f) => f.key)
  } catch { /* 字段配置拉取失败时保留内置 5 列 */ }
}

/**
 * 第 101 轮：历史记录列宽**实时预览**（与能耗/通行费/其它票据 100% 一致）。
 *
 * 数据流与 InvoiceManagement.onSettingsWidthPreview 同构：
 * 抽屉内改「列宽(px)」→ emit('width-preview') → 这里更新 fieldDefs 的草稿宽度
 * → tableColumns 重算 → 背景列表立即按新宽度渲染（不落库）。
 *
 * 真机根因：历史记录页此前只监听 @saved，列宽要等保存并重新拉配置后才生效，
 * 用户把「文件」改成 300px 时左侧列表毫无反应，误以为功能坏了。
 */
function onHistWidthPreview(payload: { category: string; widths: Record<string, number> }) {
  const map = payload?.widths || {}
  fieldDefs.value = fieldDefs.value.map((f) => {
    const w = map[f.key]
    return w === undefined ? f : { ...f, width: Number(w) || 0 }
  })
}

/**
 * 抽屉关闭（保存或取消都走这里）：重新拉库，让列表回到**权威值**。
 * 取消时库没变 → 自然回滚到修改前的宽度；保存时库已更新 → 立即生效。
 */
// 抽屉关闭（保存 / 取消 / Esc / 点遮罩）一律回源数据库权威值：
// 保存时库已更新 → 立即生效；取消时库没变 → 草稿宽度自然回滚。
// 用 watch 而不是监听 @update:visible：v-model 已占用该事件，
// 再挂一个同名 handler 会与 v-model 的赋值产生竞争，导致「取消后仍保持草稿宽度」。
watch(settingsVisible, (v, prev) => {
  if (prev && !v) void reloadFieldConfig()
})

const tableColumns = computed(() => {
  const cols: any[] = [{ colKey: 'row-select', type: 'multiple', width: 46 }]
  for (const f of visibleFields.value) {
    cols.push({
      colKey: f.key,
      title: f.label,
      // 文件列给最小宽度（文件名最长），其余按内容自适应，避免整表挤成等分
      width: f.width > 0 ? f.width : (f.key === 'fileName' ? 260 : undefined),
      ellipsis: true,
    })
  }
  return cols
})
const onVisibleKeysChange = (keys: string[]) => { visibleKeys.value = keys }
const resetColumns = () => { visibleKeys.value = fieldDefs.value.filter((f) => f.default).map((f) => f.key) }
const selectAllColumns = () => { visibleKeys.value = fieldDefs.value.map((f) => f.key) }

// ---- 筛选：搜索 + 上传起止日期 + 归属分类 + 状态（全部本地，即输即生效） ----
const filterState = ref<FilterState>({ keyword: '', dateRange: [], docType: '', status: '__all__' })
const docTypeOptions = computed(() => {
  const counts = new Map<string, number>()
  for (const r of rows.value) {
    if (!r.docType) continue
    counts.set(r.docType, (counts.get(r.docType) || 0) + 1)
  }
  const rest = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([value, n]) => ({ label: `${value}（${n}）`, value }))
  return [{ label: '全部来源', value: '' }, ...rest]
})
const filterFields = computed<FilterFieldSpec[]>(() => [
  // 第 99 轮：删除搜索框。历史记录只有几十份文件，搜索价值低于占位成本；
  // 需要精确定位时用归属分类 / 状态筛选更快。
  { key: 'dateRange', type: 'date-range', placeholders: ['上传开始', '上传结束'] },
  {
    // wide：选项是「通行费发票（1616）」这类长文案，140px 会截成「通行费发...」
    key: 'docType', type: 'select', placeholder: '全部来源', options: docTypeOptions.value,
    clearable: true, wide: true,
  },
  {
    key: 'status', type: 'select', placeholder: '全部状态', clearable: false, wide: true,
    options: [
      { label: '全部状态', value: '__all__' },
      { label: '解析失败', value: 'parse_failed' },
      { label: '提取失败', value: 'extract_failed' },
      { label: '正在执行', value: 'running' },
    ],
  },
])
const filteredRows = computed(() => {
  const st = filterState.value
  const kw = String(st.keyword || '').trim().toLowerCase()
  const range = Array.isArray(st.dateRange) ? st.dateRange : []
  const docType = String(st.docType || '')
  const status = String(st.status || '__all__')
  return rows.value.filter((r) => {
    if (docType && r.docType !== docType) return false
    if (status === 'parse_failed' && r.parseStatus !== 'failed') return false
    if (status === 'extract_failed' && r.extractStatus !== 'failed') return false
    if (status === 'running' && !isUploadFileRunning(r.raw)) return false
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
})
const visibleCount = ref(PAGE_SIZE)
const pagedRows = computed(() => filteredRows.value.slice(0, visibleCount.value))
const applyFilter = () => { visibleCount.value = PAGE_SIZE }
watch(filteredRows, () => { if (visibleCount.value > filteredRows.value.length) visibleCount.value = PAGE_SIZE })

// ---- 多选 ----
const selectedKeys = ref<string[]>([])
const selectedRows = computed(() => filteredRows.value.filter((r) => selectedKeys.value.includes(r.id)))
const onSelectChange = (keys: string[]) => {
  const valid = new Set(filteredRows.value.map((r) => r.id))
  selectedKeys.value = keys.filter((k) => valid.has(k))
}
const clearSelection = () => { selectedKeys.value = [] }
const rowClassOf = ({ row }: any) => (selectedKeys.value.includes(row.id) ? 'is-selected' : '')
const onRowClick = ({ row, e }: any) => {
  const t = e?.target as HTMLElement | null
  if (t?.closest('.t-table__cell-check') || t?.closest('.t-checkbox')) return
  // 第 99 轮：行点击打开标准详情抽屉（与其它分类同款），
  // 取代第 97 轮「只切换选中、双击文件名才预览」的隐藏交互。
  openDetail(row)
}

// ---- 第 99 轮：详情抽屉 + 源文件预览 ----
const detailVisible = ref(false)
const detailRow = ref<HistRow | null>(null)
const previewOpen = ref(false)
const previewLoading = ref(false)
const previewError = ref('')
const previewSrc = ref('')
const previewDialogVisible = ref(false)

const detailTitle = computed(() => detailRow.value?.title || detailRow.value?.fileName || '文件详情')

/** 详情字段：与列表列同源（六同步），只读展示。 */
const detailFields = computed(() => visibleFields.value.map((f) => ({
  name: f.key,
  label: f.label,
  dataType: 'text' as const,
})))

const detailForm = computed<Record<string, any>>(() => {
  const r = detailRow.value
  if (!r) return {}
  const out: Record<string, any> = {}
  for (const f of visibleFields.value) out[f.key] = valueOf(r, f.key)
  return out
})

function openDetail(row: HistRow) {
  detailRow.value = row
  detailVisible.value = true
  previewOpen.value = false
  previewError.value = ''
  previewLoading.value = false
  previewSrc.value = ''
}

function closeDetail() {
  detailVisible.value = false
  detailRow.value = null
  previewOpen.value = false
  previewDialogVisible.value = false
  revokePreview()
}

function revokePreview() {
  // blob URL 必须显式回收：详情抽屉是 destroy-on-close，不回收会常驻到页面卸载
  if (previewSrc.value.startsWith('blob:')) URL.revokeObjectURL(previewSrc.value)
  previewSrc.value = ''
}

/** 展开「源文件预览」：懒加载预签名 URL（COS 直连 / 本地 /r/ 授权）。 */
async function togglePreview() {
  if (previewOpen.value) { previewOpen.value = false; return }
  previewOpen.value = true
  const row = detailRow.value
  if (!row) return
  if (previewSrc.value) return
  previewLoading.value = true
  previewError.value = ''
  try {
    const res: any = await getKnowledgePreviewUrl(row.id)
    const url = String(res?.data?.url || res?.url || '')
    if (!url) throw new Error('源文件地址为空')
    previewSrc.value = url
  } catch (e: any) {
    previewError.value = e?.message || '源文件预览加载失败'
  } finally {
    previewLoading.value = false
  }
}

// ---- 第 99 轮：单一「重新提取」= 先重新解析 → 再提取业务字段 ----
//
// 为什么合并：用户视角只有一个意图「让这份文件重新出结果」。
// 拆成两个按钮的后果是真机上大量「点了重新提取但解析状态还是旧的」——
// 因为提取读的是已解析的 chunk，源文件换了内容也不会重解析。
//
// 阶段状态（用于状态列实时渲染）：
//   parsing    → 解析中…（解析状态列显示「解析中」）
//   parsed     → 已完成（解析列显示「已完成」，提取列显示「待提取」）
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
  } finally {
    extractBusy.value = false
    // 3 秒后清空阶段态，让状态列回到后端真实状态
    setTimeout(() => { phase.value = {} }, 3000)
  }
}

// ---- 删除（真删：从知识库移除，联动清理已解析记录） ----
//
// 第 99 轮安全守卫：**仍有关联发票记录的源文件严禁删除**。
//
// 为什么必须挡：源文件是发票记录的唯一溯源凭据（详情页「源文件预览」、
// 打印清单的原文核对都指向它）。先删文件再删记录会让记录变成孤儿 ——
// 详情页预览空白、无法核对原文，且用户无法自行恢复。
const linkedRecordCount = (r: HistRow): number => {
  const m = (r.raw?.custom_metadata || {}) as Record<string, any>
  const invs = Array.isArray(m.invoices) ? m.invoices : []
  // 发票记录数：优先按 invoices 数组长度；老数据可能只有单张票字段
  if (invs.length) return invs.length
  return m.invoice_no || m.invoice_number || m.kind === 'invoice' ? 1 : 0
}

const deleteConfirmText = computed(() => {
  const blocked = selectedRows.value.filter((r) => linkedRecordCount(r) > 0)
  if (blocked.length) {
    const n = blocked.reduce((s, r) => s + linkedRecordCount(r), 0)
    return `所选文件中有 ${blocked.length} 个仍关联 ${n} 条发票记录，无法删除。请先清空对应发票记录后再删除源文件`
  }
  return `确定删除所选 ${selectedKeys.value.length} 个文件？已解析记录一并清除`
})

const removeSelected = async () => {
  const targets = selectedRows.value
  if (!targets.length) return
  // 守卫：仍有关联发票记录的源文件一律拦截，一个都不删
  const blocked = targets.filter((r) => linkedRecordCount(r) > 0)
  if (blocked.length) {
    const n = blocked.reduce((s, r) => s + linkedRecordCount(r), 0)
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
    case 'docType': return r.docType
    case 'parseStatus': return parseLabel(r)
    case 'extractStatus': return extractLabel(r)
    case 'createdAt': return r.createdAt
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
  } catch (e: any) {
    MessagePlugin.error(e?.message || '打印预览生成失败')
  } finally {
    printBusy.value = false
  }
}
const exportCsv = () => {
  const targets = selectedRows.value.length ? selectedRows.value : filteredRows.value
  if (!targets.length) { MessagePlugin.warning('当前无可导出的记录'); return }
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
}

// ---- 打开时拉一次字段配置；共享轮询负责状态实时刷新 ----
const loading = ref(false)
watch(() => props.visible, async (v) => {
  if (!v) return
  loading.value = true
  try {
    await reloadFieldConfig()
    await refresh()
  } catch { /* 静默：共享源会在下一轮轮询补齐 */ }
  finally { loading.value = false }
}, { immediate: true })
</script>

<style scoped>
.invoice-history-panel { display: flex; flex-direction: column; gap: 10px; min-height: 0; }
.hist-list-scroll { min-height: 320px; }
.hist-table :deep(.t-table__body tr) { cursor: pointer; }
.hist-file { display: flex; align-items: center; gap: 8px; min-width: 0; }
.hist-file-icon {
  flex: 0 0 auto;
  width: 30px;
  height: 30px;
  border-radius: 6px;
  background: var(--td-brand-color-light);
  color: var(--td-brand-color);
  font-size: 10px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.hist-file-name {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: var(--td-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hist-file-size { flex: 0 0 auto; font-size: 12px; color: var(--td-text-color-secondary); }
.hist-text { font-size: 13px; color: var(--td-text-color-primary); }
.hist-mono { font-variant-numeric: tabular-nums; font-size: 12px; color: var(--td-text-color-secondary); }

/* ---- 第 99 轮：筛选控件加宽 ----
   归属分类 / 状态下拉的选项是「通行费发票（1616）」这类长文案，
   全局 `.bfs-select` 固定 140px 会截成 `通行费发...`。
   加宽走 BusinessFilterBar 已有的 `.bfs-select.is-wide`（190px，由 spec.wide 驱动），
   不在这里用 :deep 覆盖固定宽度 —— 那要靠样式特异性竞争，既脆弱又容易在构建后失效。 */

/* ---- 第 99 轮：详情抽屉内的源文件预览 ---- */
.hist-detail { display: flex; flex-direction: column; gap: 14px; }
.hist-preview-block {
  border-top: 1px solid var(--td-component-stroke);
  padding-top: 12px;
}
.hist-preview-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--td-text-color-primary);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  text-align: left;
}
.hist-preview-toggle:hover { color: var(--td-brand-color); }
.hist-preview-hint {
  flex: 1;
  min-width: 0;
  font-weight: 400;
  color: var(--td-text-color-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hist-preview-body { margin-top: 10px; }
.hist-preview-loading,
.hist-preview-error {
  padding: 10px 12px;
  border-radius: 6px;
  font-size: 12px;
  background: var(--td-bg-color-secondarycontainer);
  color: var(--td-text-color-secondary);
}
.hist-preview-error { color: var(--td-error-color); }
.hist-preview-inline { display: flex; justify-content: flex-end; margin-top: 8px; }
</style>