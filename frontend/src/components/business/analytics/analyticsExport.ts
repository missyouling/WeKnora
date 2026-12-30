/**
 * 智能分析工作台的输出能力：Excel / 打印 / 图文报告排版（第 117-B 轮）。
 *
 * ============================ 三条铁律 ============================
 *
 * ① **零 NaN / undefined**：Excel 里出现 `NaN` 会让用户直接判定「导出坏了」。
 *    所有数值统一走 `num()` 兜底（非有限值 → 0），比率与涨跌幅走 `pct()` /
 *    `growth()`（缺失 → 空串，留空比写 0 更诚实）。
 * ② **与页面同源**：Sheet 的列与页面联动表**完全一致**（本期/同期/增减/同比/
 *    环比/张数），数据直接取页面已经渲染的那一份，不在导出时另算一遍 ——
 *    否则用户会看到「页面 12 行、Excel 11 行」这种无法解释的差异。
 * ③ **排版用内联样式**：打印/报告的 HTML 要塞进 iframe 与剪贴板，外部
 *    scoped CSS 进不去，所以这里只能内联；但色值仍取中性灰阶，不引入
 *    第二个色板。
 */
import * as XLSX from 'xlsx'
import type {
  AnalyticsDrillRecord,
  AnalyticsGranularity,
  AnalyticsMetricStrip,
  AnalyticsTableRow,
} from '@/api/invoice-analytics'
import type { ChartSnapshot } from './useChartHost'

/**
 * 粒度中文名（本地实现，不从 api 模块导入运行值）。
 *
 * 原因：本文件必须能被 `tsx --test` 直接加载（单测断言「零 NaN」）。
 * 运行值导入会顺着 `@/api/invoice-analytics` 把 axios 请求链路一起拉进来，
 * 在 node 测试环境里既无 `document` 也可能无 baseURL，属于不必要的耦合。
 * 类型导入用 `import type` 会在编译期被擦除，因此不受影响。
 */
function granLabel(g: AnalyticsGranularity): string {
  switch (g) {
    case 'quarter':
      return '按季'
    case 'half_year':
      return '半年'
    case 'year':
      return '按年'
    default:
      return '按月'
  }
}

// ---------------------------------------------------------------------------
// 数值兜底
// ---------------------------------------------------------------------------

/** 数值兜底：非有限值一律 0，保留 2 位。 */
export function num(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0
}

/** 百分比文本：缺失 → 空串（不用 0 冒充「无变化」）。 */
export function pct(v: unknown): string {
  if (v === null || v === undefined || v === '') return ''
  const n = Number(v)
  if (!Number.isFinite(n)) return ''
  return `${n.toFixed(2)}%`
}

/** 涨跌幅文本：缺失 → 空串，正数带 `+`。 */
export function growth(v: unknown): string {
  if (v === null || v === undefined || v === '') return ''
  const n = Number(v)
  if (!Number.isFinite(n)) return ''
  return `${n > 0 ? '+' : ''}${n.toFixed(1)}%`
}

/** 文本兜底。 */
export function str(v: unknown): string {
  return v === null || v === undefined ? '' : String(v)
}

/** 金额中文文本（报告正文用，带千分位）。 */
export function money(v: unknown): string {
  return num(v)
    .toFixed(2)
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

// ---------------------------------------------------------------------------
// Excel
// ---------------------------------------------------------------------------

/** 一张 Sheet 的中间表示（纯数据，便于单测）。 */
export interface AnalyticsSheet {
  name: string
  rows: (string | number)[][]
}

/** 可选的维度矩阵（通行费车牌 / 电费量价等，来自多序列积木）。 */
export interface AnalyticsMatrix {
  title: string
  headers: string[]
  rows: (string | number)[][]
}

/** 导出输入（全部来自页面已渲染的数据）。 */
export interface AnalyticsExportInput {
  fileBaseName: string
  scopeLabel: string
  year: number
  granularity: AnalyticsGranularity
  basisLabel: string
  metric: AnalyticsMetricStrip
  tableRows: AnalyticsTableRow[]
  tableTotal: AnalyticsTableRow | null
  drillRecords: AnalyticsDrillRecord[]
  /** 可选的维度矩阵（有则作为汇总表的附注区块）。 */
  matrix?: AnalyticsMatrix | null
}

/**
 * Sheet 1：当前视角对比汇总表。
 *
 * 列顺序与页面联动表一致：期间 → 本期 → 同期 → 增减 → 同比 → 环比 → 张数；
 * 有维度矩阵时在其下方追加矩阵区块（通行费车牌）。
 * （第 117-B12.7 轮：原电费用量/均价附加列随双轴图一并下线。）
 */
export function buildComparisonSheet(input: AnalyticsExportInput): (string | number)[][] {
  const header: string[] = ['期间', '本期（元）', '同期（元）', '增减（元）', '同比', '环比', '票据数（张）']

  const rows: (string | number)[][] = [
    [`${input.scopeLabel} · ${input.year} 年 · ${granLabel(input.granularity)} · ${input.basisLabel}`],
    header,
  ]
  for (const r of input.tableRows) {
    const line: (string | number)[] = [
      str(r.label),
      num(r.current),
      num(r.previous),
      num(r.diff),
      growth(r.yoy_pct),
      growth(r.mom_pct),
      num(r.count),
    ]
    rows.push(line)
  }
  if (input.tableTotal) {
    const t = input.tableTotal
    const line: (string | number)[] = [
      '合计',
      num(t.current),
      num(t.previous),
      num(t.diff),
      growth(t.yoy_pct),
      '',
      num(t.count),
    ]
    rows.push(line)
  }

  if (input.matrix && input.matrix.rows.length) {
    rows.push([])
    rows.push([input.matrix.title])
    rows.push(input.matrix.headers)
    for (const mr of input.matrix.rows) rows.push(mr)
  }
  return rows
}

/** Sheet 2：明细清单（下钻记录）。 */
export function buildDrillSheet(records: AnalyticsDrillRecord[]): (string | number)[][] {
  const rows: (string | number)[][] = [
    ['发票号码', '开票日期', '归属分类', '销售方简称', '销售方全称', '车牌号', '税额（元）', '价税合计（元）'],
  ]
  if (!records.length) {
    rows.push(['当前视角暂无已展开的明细记录', '', '', '', '', '', '', ''])
    return rows
  }
  for (const r of records) {
    rows.push([
      str(r.invoice_no),
      str(r.invoice_date),
      str(r.category),
      str(r.seller_short || r.seller_name),
      str(r.seller_name),
      str(r.plate_no),
      num(r.tax),
      num(r.total_amount),
    ])
  }
  return rows
}

/** 组装两张 Sheet（纯函数，单测直接断言）。 */
export function buildWorkbookSheets(input: AnalyticsExportInput): AnalyticsSheet[] {
  return [
    { name: '当前视角对比汇总表', rows: buildComparisonSheet(input) },
    { name: '明细清单', rows: buildDrillSheet(input.drillRecords) },
  ]
}

/** 按表头长度给列宽（打开即见内容，避免「##」）。 */
function withCols(rows: (string | number)[][]): XLSX.WorkSheet {
  const ws = XLSX.utils.aoa_to_sheet(rows)
  const widths = (rows[0] || []).map((_, i) => {
    const maxLen = Math.max(
      10,
      ...rows.slice(0, 200).map((r) => str(r[i]).length + 3),
    )
    return { wch: Math.min(48, maxLen) }
  })
  ws['!cols'] = widths
  return ws
}

/** 构造并下载工作簿，返回 Sheet 数（供调用方提示）。 */
export function exportAnalyticsWorkbook(input: AnalyticsExportInput): number {
  const book = XLSX.utils.book_new()
  const sheets = buildWorkbookSheets(input)
  for (const s of sheets) XLSX.utils.book_append_sheet(book, withCols(s.rows), s.name)
  XLSX.writeFile(book, `${input.fileBaseName}.xlsx`)
  return sheets.length
}


// ---------------------------------------------------------------------------
// 单积木导出（AI 问数 / 临时分析卡片）
// ---------------------------------------------------------------------------

/** 通用 Sheet（名称 + 二维数组）。 */
export interface SimpleSheet {
  name: string
  rows: (string | number)[][]
}

/**
 * 把一个积木的数据摊平成一张表。
 *
 * 为什么按类型分派而不是「有 labels 就按期间」：六种积木的语义完全不同，
 * 强行套一张通用表会把「排名」写成「期间 1/2/3」。这里每种类型给最贴切的列。
 */
export function buildAskSheet(
  spec: { type: string; title?: string; dimension?: string },
  data: {
    labels?: string[]
    current?: number[]
    previous?: number[]
    yoy_pct?: (number | null)[]
    mom_pct?: (number | null)[]
    cum_current?: (number | null)[]
    cum_previous?: (number | null)[]
    cum_delta?: (number | null)[]
    cum_yoy_pct?: (number | null)[]
    series?: { name: string; values: number[] }[]
    rank_items?: { name: string; label?: string; amount: number; ratio: number; count: number }[]
    breakdown?: { name: string; amount: number; ratio: number; count: number }[]
    table_rows?: { label: string; current: number; previous: number; diff: number; yoy_pct: number | null; count: number }[]
    table_total?: { label: string; current: number; previous: number; diff: number; yoy_pct: number | null; count: number } | null
  } | null,
): SimpleSheet {
  const name = (spec.title || '分析结果').slice(0, 28)
  const d = data || {}
  switch (spec.type) {
    case 'dimension_rank':
    case 'breakdown_donut': {
      // 两种积木的条目结构同构（rank 多一个可选 label），统一成一种本地类型再渲染。
      type AskItem = { name: string; label?: string; amount: number; ratio: number; count: number }
      const items: AskItem[] = spec.type === 'dimension_rank'
        ? (d.rank_items || [])
        : (d.breakdown || [])
      const rows: (string | number)[][] = [['排名', '名称', '金额（元）', '占比', '票据数（张）']]
      items.forEach((it, i) => {
        rows.push([i + 1, str(it.label || it.name), num(it.amount), pct(it.ratio), num(it.count)])
      })
      if (!items.length) rows.push(['当前视角没有可导出的构成数据', '', '', '', ''])
      return { name, rows }
    }
    case 'multi_series_trend': {
      const labels = d.labels || []
      const rows: (string | number)[][] = [['对象', ...labels]]
      for (const s of d.series || []) {
        rows.push([str(s.name), ...labels.map((_, i) => num(s.values?.[i]))])
      }
      if (!(d.series || []).length) rows.push(['当前视角没有可导出的对象数据'])
      return { name, rows }
    }
    case 'cumulative_compare': {
      const labels = d.labels || []
      const nullableNum = (v: number | null | undefined) =>
        v === null || v === undefined || !Number.isFinite(Number(v)) ? '' : num(v)
      const rows: (string | number)[][] = [['期间', '本年累计（元）', '去年同期累计（元）', '累计差额（元）', '累计同比']]
      labels.forEach((lb, i) => {
        rows.push([
          str(lb),
          nullableNum(d.cum_current?.[i]),
          nullableNum(d.cum_previous?.[i]),
          nullableNum(d.cum_delta?.[i]),
          growth(d.cum_yoy_pct?.[i]),
        ])
      })
      if (!labels.length) rows.push(['当前视角没有可导出的累计数据', '', '', '', ''])
      return { name, rows }
    }
    case 'linked_compare_table': {
      const rows: (string | number)[][] = [['期间', '本期（元）', '同期（元）', '增减（元）', '同比', '票据数（张）']]
      for (const r of d.table_rows || []) {
        rows.push([str(r.label), num(r.current), num(r.previous), num(r.diff), growth(r.yoy_pct), num(r.count)])
      }
      if (d.table_total) {
        const t = d.table_total
        rows.push(['合计', num(t.current), num(t.previous), num(t.diff), growth(t.yoy_pct), num(t.count)])
      }
      return { name, rows }
    }
    default: {
      const labels = d.labels || []
      const rows: (string | number)[][] = [['期间', '本期（元）', '同期（元）', '同比', '环比']]
      labels.forEach((lb, i) => {
        rows.push([
          str(lb), num(d.current?.[i]), num(d.previous?.[i]),
          growth(d.yoy_pct?.[i]), growth(d.mom_pct?.[i]),
        ])
      })
      if (!labels.length) rows.push(['当前视角没有可导出的分期数据', '', '', '', ''])
      return { name, rows }
    }
  }
}

/** 导出任意 Sheet 集合（问数临时卡片的「导出」）。 */
export function exportSheets(fileBaseName: string, sheets: SimpleSheet[]): number {
  const book = XLSX.utils.book_new()
  for (const s of sheets) XLSX.utils.book_append_sheet(book, withCols(s.rows), sheetNameSafe(s.name))
  XLSX.writeFile(book, `${fileBaseName}.xlsx`)
  return sheets.length
}

/** Sheet 名合法性：Excel 限制 31 字符且不允许 []:*?/\\。 */
function sheetNameSafe(name: string): string {
  const clean = String(name || 'Sheet').replace(/[[\]:*?/\\]+/g, ' ').trim()
  return (clean || 'Sheet').slice(0, 31)
}

// ---------------------------------------------------------------------------
// 打印 / 报告排版
// ---------------------------------------------------------------------------

/** 打印文档输入。 */
export interface AnalyticsPrintInput {
  companyName: string
  title: string
  scopeLabel: string
  year: number
  granularity: AnalyticsGranularity
  basisLabel: string
  generatedAt: string
  /** 报告结论（可编辑后传入；打印画布时可传空数组）。 */
  conclusions: string[]
  snapshots: ChartSnapshot[]
  tableRows: AnalyticsTableRow[]
  tableTotal: AnalyticsTableRow | null
  /** 结论来源：AI 生成 / 规则生成。 */
  sourceLabel: string
}

/** HTML 转义（结论是用户可编辑文本，必须转义后再拼）。 */
export function escapeHtml(v: unknown): string {
  return str(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * 打印文档用墨色（**唯一允许出现具体色值的地方**）。
 *
 * 为什么这里必须有字面色值：
 *   打印/报告 HTML 要写进独立 iframe 或下载成 `.html` 文件，
 *   外部 scoped CSS 与 `--td-*` 变量**都进不去**（iframe 是另一份 document，
 *   下载件在别人电脑上打开时没有本项目的主题）。所以纸张色必须固化为字面值。
 *
 * 为什么仍然安全：
 *   这里只用**中性灰阶**（R=G=B），不引入任何色相 —— 单测会断言每条都是
 *   灰度值且全目录其余文件零 `#rrggbb`，因此不可能长成「彩虹打印稿」。
 */
const PRINT_INK = {
  /** 正文墨色 */
  ink: '#1a1a1a',
  /** 次要文字 */
  inkSoft: '#666666',
  /** 表头/脚注 */
  inkMuted: '#999999',
  /** 分隔线 */
  rule: '#d8d8d8',
  /** 表格细线 */
  hair: '#e6e6e6',
  /** 表头底色 */
  head: '#fafafa',
  /** 合计行底色 */
  total: '#f7f7f7',
  /** 纸张白 */
  paper: '#ffffff',
} as const

/** 打印墨色（导出给单测断言「只有灰度」）。 */
export const PRINT_INK_VALUES: readonly string[] = Object.values(PRINT_INK)

/**
 * 生成 A4 打印文档（完整 HTML 字符串）。
 *
 * 用固定 210mm 宽 + 12mm 内边距，图宽 100% —— 不依赖浏览器默认页边距，
 * 保证「另存为 PDF」后左右不裁切。
 */
export function buildAnalyticsPrintHtml(input: AnalyticsPrintInput): string {
  const rows = input.tableRows
    .map(
      (r) => `<tr>
        <td>${escapeHtml(r.label)}</td>
        <td class="n">${money(r.current)}</td>
        <td class="n">${money(r.previous)}</td>
        <td class="n">${money(r.diff)}</td>
        <td class="n">${escapeHtml(growth(r.yoy_pct))}</td>
        <td class="n">${escapeHtml(growth(r.mom_pct))}</td>
        <td class="n">${num(r.count)}</td>
      </tr>`,
    )
    .join('')
  const totalRow = input.tableTotal
    ? `<tr class="total">
        <td>合计</td>
        <td class="n">${money(input.tableTotal.current)}</td>
        <td class="n">${money(input.tableTotal.previous)}</td>
        <td class="n">${money(input.tableTotal.diff)}</td>
        <td class="n">${escapeHtml(growth(input.tableTotal.yoy_pct))}</td>
        <td class="n"></td>
        <td class="n">${num(input.tableTotal.count)}</td>
      </tr>`
    : ''
  /*
    图表（第 117-B11 轮）：打印/导出是单列纵向，宽图天然铺满；
    这里只补 `height: auto` 与宽高比属性，避免图片框被写死高度后在
    A4 上留白（与弹窗内 `is-wide` 整行规则语义一致）。
  */
  const figures = input.snapshots
    .map((s) => {
      const ratio = s.width && s.height ? ` aspect-ratio:${s.width}/${s.height};` : ''
      return `<figure class="fig">
        <img src="${s.dataUrl}" alt="" style="width:100%;height:auto;${ratio}" />
      </figure>`
    })
    .join('')
  const conclusions = input.conclusions.length
    ? `<section class="sec">
        <h2>分析结论</h2>
        ${input.conclusions.map((c) => `<p>${escapeHtml(c)}</p>`).join('')}
        <p class="note">结论来源：${escapeHtml(input.sourceLabel)}</p>
      </section>`
    : ''

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(input.title)}</title>
<style>
  @page { size: A4 portrait; margin: 12mm; }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 0 4mm; width: 210mm;
    font-family: "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
    font-size: 11px; line-height: 1.6; color: ${PRINT_INK.ink}; background: ${PRINT_INK.paper};
  }
  h1 { font-size: 17px; font-weight: 600; margin: 0 0 4px; }
  h2 { font-size: 12px; font-weight: 600; margin: 14px 0 6px; }
  .head { border-bottom: 1px solid ${PRINT_INK.rule}; padding-bottom: 8px; margin-bottom: 12px; }
  .meta { color: ${PRINT_INK.inkSoft}; font-size: 10px; }
  .meta span + span::before { content: " · "; }
  .sec { margin-top: 8px; }
  .sec p { margin: 0 0 6px; text-indent: 0; }
  .note { color: ${PRINT_INK.inkMuted}; font-size: 9px; }
  .fig { margin: 8px 0 0; break-inside: avoid; }
  .fig img { width: 100%; height: auto; display: block; border: 1px solid ${PRINT_INK.hair}; }
  table { width: 100%; border-collapse: collapse; margin-top: 6px; }
  th, td { border-bottom: 1px solid ${PRINT_INK.hair}; padding: 4px 6px; text-align: left; }
  th { font-weight: 500; color: ${PRINT_INK.inkSoft}; background: ${PRINT_INK.head}; }
  td.n, th.n { text-align: right; font-variant-numeric: tabular-nums; }
  tr.total td { font-weight: 600; background: ${PRINT_INK.total}; }
  .footer { margin-top: 14px; color: ${PRINT_INK.inkMuted}; font-size: 9px; border-top: 1px solid ${PRINT_INK.hair}; padding-top: 6px; }
</style>
</head>
<body>
  <header class="head">
    <h1>${escapeHtml(input.title)}</h1>
    <div class="meta">
      <span>${escapeHtml(input.companyName)}</span>
      <span>${escapeHtml(input.scopeLabel)}</span>
      <span>${input.year} 年 · ${granLabel(input.granularity)}</span>
      <span>金额口径 ${escapeHtml(input.basisLabel)}</span>
      <span>生成时间 ${escapeHtml(input.generatedAt)}</span>
    </div>
  </header>
  ${conclusions}
  ${figures ? `<section class="sec"><h2>图表</h2>${figures}</section>` : ''}
  <section class="sec">
    <h2>分期对比数据</h2>
    <table>
      <thead><tr>
        <th>期间</th><th class="n">本期（元）</th><th class="n">同期（元）</th>
        <th class="n">增减（元）</th><th class="n">同比</th><th class="n">环比</th><th class="n">票据数</th>
      </tr></thead>
      <tbody>${rows}${totalRow}</tbody>
    </table>
  </section>
  <div class="footer">数据来源：发票台账库内聚合；金额单位：人民币元。</div>
</body>
</html>`
}

/**
 * 在隐藏 iframe 中打印（不打开新窗口，避免被拦截）。
 *
 * 用 iframe 而不是 `window.open`：弹窗拦截器会拦掉新窗口，且新窗口需要
 * 用户手动关闭；iframe 打印结束后自动移除，对主页面零影响。
 */
export function printHtml(html: string): void {
  if (typeof document === 'undefined') return
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.style.position = 'fixed'
  frame.style.right = '0'
  frame.style.bottom = '0'
  frame.style.width = '0'
  frame.style.height = '0'
  frame.style.border = '0'
  frame.style.visibility = 'hidden'
  document.body.appendChild(frame)
  const doc = frame.contentDocument
  if (!doc) {
    document.body.removeChild(frame)
    return
  }
  doc.open()
  doc.write(html)
  doc.close()
  const run = () => {
    try {
      frame.contentWindow?.focus()
      frame.contentWindow?.print()
    } finally {
      // 打印对话框是同步阻塞的（多数浏览器），关闭后再移除 iframe。
      window.setTimeout(() => frame.parentNode?.removeChild(frame), 1000)
    }
  }
  if (doc.readyState === 'complete') window.setTimeout(run, 60)
  else frame.onload = () => window.setTimeout(run, 60)
}

/** 下载 HTML 报告（「导出 Word / HTML」走 HTML：Word 可直接打开并保留排版）。 */
export function downloadHtml(html: string, fileName: string): void {
  if (typeof document === 'undefined') return
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName.endsWith('.html') ? fileName : `${fileName}.html`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  window.setTimeout(() => URL.revokeObjectURL(url), 2000)
}

/** 生成文件名主体：视角 + 年度 + 粒度。 */
export function fileBaseNameOf(
  scopeLabel: string,
  year: number,
  granularity: AnalyticsGranularity,
): string {
  const safe = scopeLabel.replace(/[\\/:*?"<>|\s]+/g, '')
  return `发票分析_${safe || '全局'}_${year}${granLabel(granularity)}`
}