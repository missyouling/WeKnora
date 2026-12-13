<!--
  图文分析报告预览（第 117-B 轮）。

  形态定版：**报告抬头 → 可编辑结论 → 2x 图表快照 → 分期数据表 → 打印/导出**。

  三条设计决定：
    ① 结论**可编辑**：AI / 规则给的是初稿，管理层往往会改成自己的口径。
       如果只读，用户只能截图再去 Word 里改，等于没交付。
    ② 图表用 2x PNG 快照内嵌（`data:image/png`）：导出成 HTML/PDF 之后
       图片仍在，不依赖登录态与前端脚本。
    ③ 「打印/另存为 PDF」与「导出 HTML」走同一份 HTML 文档，
       区别只是交给打印对话框还是下载 —— 两者排版必须完全一致，
       否则用户会拿到两个版本、数字对不上。
-->
<template>
  <t-dialog
    :visible="visible" :width="960" header="图文分析报告"
    :close-on-overlay-click="false" data-analytics-report-dialog
    @close="emit('update:visible', false)"
  >
    <div class="rp">
      <header class="rp__head" data-report-head>
        <h3 class="rp__title">{{ companyName }} · {{ scopeLabel }}发票支出分析</h3>
        <p class="rp__meta">
          <span>{{ year }} 年</span>
          <span>{{ granularityText }}</span>
          <span>金额口径 {{ basisLabel }}</span>
          <span>{{ generatedAt }}</span>
          <span class="rp__source">{{ sourceText }}</span>
        </p>
      </header>

      <section class="rp__sec">
        <div class="rp__sec-head">
          <h4 class="rp__sec-title">分析摘要与建议</h4>
          <span class="rp__sec-hint">{{ loading ? '正在生成结论…' : '可直接修改文字后导出' }}</span>
        </div>
        <div v-if="loading && !editable" class="rp__loading" data-report-loading>
          <t-loading size="14px" />
          <span>正在按当前视角的确定性数字生成中文结论</span>
        </div>
        <t-textarea
          v-else
          v-model="editable" :autosize="{ minRows: 4, maxRows: 10 }"
          data-report-conclusions
          placeholder="报告结论由后端按确定性数字生成"
        />
      </section>

      <section v-if="snapshots.length" class="rp__sec">
        <h4 class="rp__sec-title">图表快照</h4>
        <div class="rp__figures" data-report-figures>
          <figure v-for="s in snapshots" :key="s.id" class="rp__figure">
            <img :src="s.dataUrl" :alt="s.id" />
          </figure>
        </div>
      </section>

      <section class="rp__sec">
        <h4 class="rp__sec-title">分期对比数据</h4>
        <t-table
          :data="displayRows" :columns="columns" row-key="rowKey" size="small"
          :bordered="false" :max-height="320" data-report-table
        >
          <template #yoy="{ row }">
            <span class="rp__num" :class="growthClass(row.raw?.yoy_pct)">{{ row.yoy }}</span>
          </template>
        </t-table>
      </section>
    </div>

    <template #footer>
      <div class="rp__footer">
        <t-button variant="outline" data-report-print @click="onPrint">
          <template #icon><t-icon name="print" size="14px" /></template>
          打印 / 另存为 PDF
        </t-button>
        <t-button variant="outline" data-report-download @click="onDownload">
          <template #icon><t-icon name="download" size="14px" /></template>
          导出 HTML 报告
        </t-button>
      </div>
    </template>
  </t-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type {
  AnalyticsGranularity,
  AnalyticsTableRow,
} from '@/api/invoice-analytics'
import { granularityLabel } from '@/api/invoice-analytics'
import type { ChartSnapshot } from '../useChartHost'
import {
  buildAnalyticsPrintHtml,
  downloadHtml,
  printHtml,
} from '../analyticsExport'

const props = withDefaults(defineProps<{
  visible: boolean
  companyName: string
  scopeLabel: string
  year: number
  granularity: AnalyticsGranularity
  basisLabel: string
  generatedAt: string
  conclusions: string[]
  source: 'llm' | 'rule' | string
  snapshots: ChartSnapshot[]
  tableRows: AnalyticsTableRow[]
  tableTotal: AnalyticsTableRow | null
  loading?: boolean
}>(), {
  loading: false,
})

const emit = defineEmits<{ (e: 'update:visible', value: boolean): void }>()

/** 可编辑结论（换行分隔，导出时还原成数组）。 */
const editable = ref('')

watch(
  () => [props.visible, props.conclusions] as const,
  ([visible, conclusions]) => {
    if (visible) editable.value = (conclusions || []).join('\n')
  },
  { immediate: true },
)

const granularityText = computed(() => granularityLabel(props.granularity))
const sourceText = computed(() => (props.source === 'llm' ? 'AI 生成结论' : '规则生成结论'))

function money(v: unknown): string {
  const n = Number(v)
  if (!Number.isFinite(n)) return '--'
  return n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

function signed(v: unknown): string {
  const n = Number(v)
  if (!Number.isFinite(n)) return '--'
  const s = Math.abs(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return n > 0 ? `+${s}` : n < 0 ? `-${s}` : '0.00'
}

function growthText(v: unknown): string {
  if (v === null || v === undefined) return '--'
  const n = Number(v)
  return Number.isFinite(n) ? `${n > 0 ? '+' : ''}${n.toFixed(1)}%` : '--'
}

function growthClass(v: unknown): string {
  if (v === null || v === undefined) return 'is-flat'
  const n = Number(v)
  if (!Number.isFinite(n)) return 'is-flat'
  return n > 0 ? 'is-up' : n < 0 ? 'is-down' : 'is-flat'
}

const columns = [
  { colKey: 'label', title: '期间', width: 110 },
  { colKey: 'current', title: '本期（元）', align: 'right' as const, width: 130 },
  { colKey: 'previous', title: '同期（元）', align: 'right' as const, width: 130 },
  { colKey: 'diff', title: '增减（元）', align: 'right' as const, width: 120 },
  { colKey: 'yoy', title: '同比', align: 'right' as const, width: 96 },
  { colKey: 'mom', title: '环比', align: 'right' as const, width: 96 },
  { colKey: 'count', title: '票据数', align: 'right' as const, width: 80 },
]

const displayRows = computed(() => {
  const rows = (props.tableRows || []).map((r) => ({
    rowKey: r.row_key || r.label,
    label: r.label,
    current: money(r.current),
    previous: money(r.previous),
    diff: signed(r.diff),
    yoy: growthText(r.yoy_pct),
    mom: growthText(r.mom_pct),
    count: String(r.count ?? 0),
    raw: r,
  }))
  const t = props.tableTotal
  if (t) {
    rows.push({
      rowKey: '__total__',
      label: '合计',
      current: money(t.current),
      previous: money(t.previous),
      diff: signed(t.diff),
      yoy: growthText(t.yoy_pct),
      mom: '—',
      count: String(t.count ?? 0),
      raw: t,
    })
  }
  return rows
})

/** 当前编辑后的结论（空行丢弃）。 */
function currentConclusions(): string[] {
  return editable.value
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
}

function buildHtml(): string {
  return buildAnalyticsPrintHtml({
    companyName: props.companyName,
    title: `${props.scopeLabel}发票支出分析报告`,
    scopeLabel: props.scopeLabel,
    year: props.year,
    granularity: props.granularity,
    basisLabel: props.basisLabel,
    generatedAt: props.generatedAt,
    conclusions: currentConclusions(),
    snapshots: props.snapshots || [],
    tableRows: props.tableRows || [],
    tableTotal: props.tableTotal,
    sourceLabel: sourceText.value,
  })
}

function onPrint() {
  printHtml(buildHtml())
}

function onDownload() {
  downloadHtml(buildHtml(), `${props.scopeLabel}发票支出分析报告_${props.year}`)
}
</script>

<style scoped>
.rp { display: flex; flex-direction: column; gap: 20px; max-height: 66vh; overflow-y: auto; padding-right: 4px; }
.rp__head { border-bottom: 1px solid var(--td-component-stroke); padding-bottom: 10px; }
.rp__title { margin: 0 0 6px; font-size: 16px; font-weight: 600; color: var(--td-text-color-primary); }
.rp__meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin: 0;
  font-size: 11px;
  color: var(--td-text-color-placeholder);
}
.rp__source { color: var(--td-text-color-secondary); }
.rp__sec { display: flex; flex-direction: column; gap: 8px; }
.rp__sec-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.rp__sec-title { margin: 0; font-size: 13px; font-weight: 500; color: var(--td-text-color-primary); }
.rp__sec-hint { font-size: 11px; color: var(--td-text-color-placeholder); }
.rp__loading {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 16px 12px;
  font-size: 12px;
  color: var(--td-text-color-placeholder);
  border: 1px dashed var(--td-component-stroke);
  border-radius: 6px;
}
.rp__figures { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.rp__figure { margin: 0; border: 1px solid var(--td-component-stroke); border-radius: 6px; overflow: hidden; }
.rp__figure img { display: block; width: 100%; }
.rp__num { font-variant-numeric: tabular-nums; }
.rp__num.is-up { color: var(--td-brand-color); }
.rp__num.is-down { color: var(--td-text-color-secondary); }
.rp__num.is-flat { color: var(--td-text-color-placeholder); }
.rp__footer { display: flex; justify-content: flex-end; gap: 8px; }
</style>