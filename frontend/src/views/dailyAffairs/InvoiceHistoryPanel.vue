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
    <BusinessFilterBar v-model="filterState" :fields="filterFields" search-placeholder="搜索文件名或归属分类"
      :columns="columnDefs" :visible-keys="visibleKeys" :selected-count="selectedKeys.length"
      :show-refresh="false" settings-text="设置" @columns-change="onVisibleKeysChange"
      @reset-columns="resetColumns" @select-all-columns="selectAllColumns" @filter-change="applyFilter"
      @settings="settingsVisible = true" @clear-selection="clearSelection">
      <template #batch-actions>
        <!-- 重新提取：失败/待提取的文件按最新规则重跑 -->
        <CompactConfirm content="确定对所选记录重新提取？已有提取结果将被覆盖" @confirm="retryExtract">
          <t-button theme="default" variant="outline" size="small" :loading="extractBusy"
            :disabled="!selectedKeys.length" data-hist-batch-reextract>重新提取</t-button>
        </CompactConfirm>
        <!-- 重新解析：物理文件重新拆页/解析（失败文件可重跑） -->
        <CompactConfirm content="确定对所选记录重新解析？" @confirm="retryParse">
          <t-button theme="default" variant="outline" size="small" :loading="reparseBusy"
            :disabled="!selectedKeys.length" data-hist-batch-reparse>重新解析</t-button>
        </CompactConfirm>
        <t-button theme="default" variant="outline" size="small" :loading="printBusy"
          :disabled="!selectedKeys.length" data-hist-batch-print @click="printList">打印列表</t-button>
        <t-button theme="default" variant="outline" size="small" :disabled="!selectedKeys.length"
          data-hist-batch-export @click="exportCsv">导出</t-button>
        <CompactConfirm :content="`确定删除所选 ${selectedKeys.length} 个文件？已解析记录一并清除`"
          @confirm="removeSelected">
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

    <!-- 字段设置：复用发票设置同款抽屉（scope=invoice-history，六同步 + 实时列宽预览） -->
    <!-- direct：历史记录只有「历史记录」一个分类，不需要 Tab 骨架与分类表格，
         直接出字段列表（否则抽屉打开是空的分类表，用户还要再点一次才看到字段）。 -->
    <StandardSettingDrawer v-model:visible="settingsVisible" scope="invoice-history" title="历史记录设置"
      :kb-id="kbId" :show-rules="false" :show-extract-rule="false" direct initial-category="历史记录"
      storage-key="weknora-invoice-history-settings-width" @saved="reloadFieldConfig" />

    <!-- 打印列表：复用项目统一 PDF 预览弹窗（与发票「列表打印」同一实现） -->
    <PrintPreviewDialog v-model:visible="printVisible" :title="printTitle" :url="printUrl" :data="printData"
      download-name="发票历史记录.pdf" />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { delKnowledgeDetails, reparseKnowledge } from '@/api/knowledge-base'
import { extractBusinessDocument } from '@/api/fleet'
import { listFleetCategories } from '@/api/fleet'
import BusinessFilterBar from './BusinessFilterBar.vue'
import CompactConfirm from '@/components/business/CompactConfirm.vue'
import StandardSettingDrawer from '@/components/business/StandardSettingDrawer.vue'
import PrintPreviewDialog from './PrintPreviewDialog.vue'
import { generateCatalogPdf } from './useCatalogPdf'
import { isExtractInProgress } from '@/composables/extractConflict'
import { formatExtractErrorMessage } from './extractErrorMessage'
import { isUploadFileRunning, useUploadHistoryScope } from '@/composables/useUploadHistoryFiles'
import type { FilterFieldSpec, FilterState } from './businessFilter'

/** 历史记录字段配置的 scope（后端 fleet_categories 单一分类，见 invoiceHistorySubs）。 */
const HISTORY_SCOPE = 'invoice-history'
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

// ---- 状态文案 / 语义色（与抽屉、主列表同一口径） ----
const parseLabel = (row: HistRow) => {
  const s = row.parseStatus
  if (s === 'completed') return '已完成'
  if (s === 'failed') return '解析失败'
  if (s === 'pending' || s === 'processing' || s === 'parsing' || s === 'finalizing') return '解析中'
  return '待解析'
}
const parseTheme = (row: HistRow) => {
  const s = row.parseStatus
  if (s === 'completed') return 'success'
  if (s === 'failed') return 'danger'
  if (s === 'pending' || s === 'processing' || s === 'parsing' || s === 'finalizing') return 'warning'
  return 'default'
}
const extractLabel = (row: HistRow) => {
  const s = row.extractStatus
  if (s === 'success' || s === 'completed') return '提取成功'
  if (s === 'failed') return '提取失败'
  if (s === 'pending' || s === 'processing' || s === 'extracting') return '提取中'
  return '待提取'
}
const extractTheme = (row: HistRow) => {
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
    const cat = (res?.data || [])[0]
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
  { key: 'keyword', type: 'keyword', placeholder: '搜索文件名或归属分类' },
  { key: 'dateRange', type: 'date-range', placeholders: ['上传开始', '上传结束'] },
  { key: 'docType', type: 'select', placeholder: '全部来源', options: docTypeOptions.value, clearable: true },
  {
    key: 'status', type: 'select', placeholder: '全部状态', clearable: false,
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
  // 行点击只切换选中：历史记录没有详情抽屉（源文件预览走整行多选 + 打印/导出）
  const next = new Set(selectedKeys.value)
  if (next.has(row.id)) next.delete(row.id)
  else next.add(row.id)
  selectedKeys.value = [...next]
}

// ---- 重新解析 / 重新提取（批量） ----
const reparseBusy = ref(false)
const extractBusy = ref(false)
/** 后端 reparse 是异步任务：接口 200 只代表入队，乐观置 pending 后由共享轮询接管。 */
const retryParse = async () => {
  const targets = selectedRows.value
  if (!targets.length) return
  reparseBusy.value = true
  try {
    await Promise.all(targets.map((r) => reparseKnowledge(r.id)))
    MessagePlugin.success(`已提交重新解析（${targets.length} 个文件）`)
    emit('changed')
    await refresh()
  } catch (e: any) {
    MessagePlugin.error(e?.message || '重新解析失败')
  } finally {
    reparseBusy.value = false
  }
}
const retryExtract = async () => {
  const targets = selectedRows.value
  if (!targets.length) return
  // 解析失败的文件没有正文可提取，必须先重新解析
  const blocked = targets.filter((r) => r.parseStatus === 'failed')
  if (blocked.length === targets.length) {
    MessagePlugin.warning('所选文件解析失败，请先「重新解析」后再提取')
    return
  }
  extractBusy.value = true
  try {
    for (const r of targets) {
      if (r.parseStatus === 'failed') continue
      try {
        await extractBusinessDocument(props.kbId, r.id, { scope: 'invoice', cert_type: r.docType || undefined })
      } catch (e: any) {
        // 409 = 已有提取任务在途，属重复提交而非失败
        if (!isExtractInProgress(e)) throw e
      }
    }
    MessagePlugin.success(`已提交重新提取（${targets.length} 个文件）`)
    emit('changed')
    await refresh()
  } catch (e: any) {
    MessagePlugin.error(e?.message || '重新提取失败')
  } finally {
    extractBusy.value = false
  }
}

// ---- 删除（真删：从知识库移除，联动清理已解析记录） ----
const removeSelected = async () => {
  const targets = selectedRows.value
  if (!targets.length) return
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
</style>