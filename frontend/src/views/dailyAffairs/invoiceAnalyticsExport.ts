/**
 * 发票数据分析汇总 Excel 导出（第 116-B 轮）。
 *
 * 为什么独立成文件：
 *   面板本体已 500+ 行，导出逻辑（6 个 Sheet 的表格构造 + 数值兜底 + 列宽）
 *   与渲染无关，混在一起会让「看 UI 结构」变得困难。这里只依赖数据，纯函数，
 *   可直接单测（`round116b.test.ts` 已锁 6 个 Sheet 与零 NaN）。
 *
 * 铁律：
 *   · **复用既有 `xlsx` 库**（package.json 已声明 0.20.2），不新增任何依赖；
 *   · 所有数值走 `num()` 兜底 → 绝不把 `NaN` / `undefined` 写进单元格
 *     （Excel 里出现 NaN 会让用户以为导出坏了）；
 *   · 金额统一保留 2 位小数、比率保留 2 位、涨跌幅 1 位（与页面展示一致）。
 */
import * as XLSX from 'xlsx'

/** 面板传入的最小数据契约（只取导出需要的字段，避免耦合完整响应类型）。 */
export interface AnalyticsExportInput {
  /** 文件名主体，如「发票数据分析汇总_2026本年」。 */
  fileBaseName: string
  meta: { start_date?: string; end_date?: string; basis?: string; year?: number }
  kpi: any
  monthly: any[]
  categories: any[]
  sellers: any[]
  cr5: number | null
  plates: { ranking: any[]; monthly: any[] }
  exceptions: any[]
  exceptionCounts: any
  /** 金额口径中文名（价税合计 / 不含税金额）。 */
  basisLabel: string
}

/** 数值兜底：非有限值一律 0，保证不写 NaN / undefined 进 Excel。 */
function num(v: any): number {
  const n = Number(v)
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0
}

/** 比率/百分比兜底：null → 空串（Excel 里留空比写 0 更诚实）。 */
function pct(v: any): string {
  const n = Number(v)
  if (v === null || v === undefined || !Number.isFinite(n)) return ''
  return `${n.toFixed(2)}%`
}

/** 涨跌幅：null → 空串。 */
function growth(v: any): string {
  const n = Number(v)
  if (v === null || v === undefined || !Number.isFinite(n)) return ''
  return `${n > 0 ? '+' : ''}${n.toFixed(1)}%`
}

/** 文本兜底：null/undefined → 空串。 */
function str(v: any): string {
  if (v === null || v === undefined) return ''
  return String(v)
}

/** 建一张表并设置列宽（按表头长度给可用下限，避免打开就是「##」）。 */
function makeSheet(rows: (string | number)[][]): XLSX.WorkSheet {
  const ws = XLSX.utils.aoa_to_sheet(rows)
  const header = rows[0] || []
  ws['!cols'] = header.map((h: any, i: number) => {
    const maxLen = Math.max(
      String(h ?? '').length * 2,
      ...rows.slice(1, 200).map((r) => String(r[i] ?? '').length + 2),
    )
    return { wch: Math.min(50, Math.max(10, maxLen)) }
  })
  return ws
}

/**
 * 构造并下载分析汇总 Excel。
 *
 * 6 个 Sheet：概览KPI / 月度支出趋势 / 分类费用汇总 / 供应商Top10 /
 * 车牌通行费汇总 / 异常待办清单。
 */
export function exportAnalyticsExcel(input: AnalyticsExportInput): { ok: boolean; sheets: number } {
  const {
    fileBaseName, meta, kpi, monthly, categories, sellers, cr5, plates,
    exceptions, exceptionCounts, basisLabel,
  } = input

  const book = XLSX.utils.book_new()

  // ---- Sheet 1：概览 KPI ----
  const yoy = kpi?.yoy || {}
  const mom = kpi?.mom || {}
  const kpiRows: (string | number)[][] = [
    ['指标', '数值', '同比', '环比 / 说明'],
    ['统计区间', `${str(meta?.start_date)} ~ ${str(meta?.end_date)}`, '', ''],
    ['金额口径', basisLabel, '', ''],
    ['本期累计支出（元）', num(kpi?.total_amount), growth(yoy?.total_pct), mom?.pct !== undefined && mom?.pct !== null ? growth(mom?.pct) : ''],
    ['不含税金额（元）', num(kpi?.amount), growth(yoy?.amount_pct), ''],
    ['进项税额（元）', num(kpi?.tax), growth(yoy?.tax_pct), ''],
    ['综合税率', kpi?.effective_tax_rate != null ? `${(num(kpi.effective_tax_rate) * 100).toFixed(2)}%` : '', '', ''],
    ['有税额票据占比', pct(kpi?.taxable_ratio), '', ''],
    ['有效发票数（张）', num(kpi?.invoice_count), growth(yoy?.count_pct), ''],
    ['源文件数（份）', num(kpi?.file_count), '', ''],
    ['单票均额（元）', num(kpi?.avg_amount), '', ''],
    ['待处理异常（项）', num(exceptionCounts?.total), '', `提取异常 ${num(exceptionCounts?.extract_failed)} / 疑似重复 ${num(exceptionCounts?.duplicate)} / 字段缺失 ${num(exceptionCounts?.missing_fields)} / 月度突增 ${num(exceptionCounts?.monthly_spike)}`],
    ['去年同期支出（元）', num(yoy?.prev_total), '', ''],
  ]
  XLSX.utils.book_append_sheet(book, makeSheet(kpiRows), '概览KPI')

  // ---- Sheet 2：月度支出趋势 ----
  const monthRows: (string | number)[][] = [
    ['月份', '价税合计（元）', '不含税金额（元）', '税额（元）', '发票数（张）', '去年同期（元）', '同比', '环比'],
  ]
  for (const m of monthly || []) {
    monthRows.push([
      `${num(m?.month)}月`,
      num(m?.total_amount),
      num(m?.amount),
      num(m?.tax),
      num(m?.invoice_count),
      num(m?.prev_year_value),
      growth(m?.yoy_pct),
      growth(m?.mom_pct),
    ])
  }
  XLSX.utils.book_append_sheet(book, makeSheet(monthRows), '月度支出趋势')

  // ---- Sheet 3：分类费用汇总 ----
  const catRows: (string | number)[][] = [
    ['分类', '价税合计（元）', '税额（元）', '发票数（张）', '占比', '去年同期（元）', '同比'],
  ]
  for (const c of categories || []) {
    catRows.push([
      str(c?.category),
      num(c?.total_amount),
      num(c?.tax),
      num(c?.invoice_count),
      pct(c?.ratio),
      num(c?.prev_year_value),
      growth(c?.yoy_pct),
    ])
  }
  XLSX.utils.book_append_sheet(book, makeSheet(catRows), '分类费用汇总')

  // ---- Sheet 4：供应商 Top10 ----
  const sellerRows: (string | number)[][] = [
    ['排名', '销售方', '简称', '纳税人识别号', '金额（元）', '占比', '票数（张）'],
  ]
  ;(sellers || []).forEach((s, i) => {
    sellerRows.push([
      i + 1,
      str(s?.seller_name),
      str(s?.short_name),
      str(s?.seller_tax_no),
      num(s?.total_amount),
      pct(s?.ratio),
      num(s?.invoice_count),
    ])
  })
  sellerRows.push([])
  sellerRows.push(['Top5 集中度（CR5）', pct(cr5), '', '', '', '', ''])
  XLSX.utils.book_append_sheet(book, makeSheet(sellerRows), '供应商Top10')

  // ---- Sheet 5：车牌通行费汇总 ----
  const plateRows: (string | number)[][] = [
    ['车牌', '通行费总额（元）', '通行次数', '去年同期（元）', '同比'],
  ]
  for (const p of plates?.ranking || []) {
    plateRows.push([
      str(p?.plate),
      num(p?.total_amount),
      num(p?.trip_count),
      num(p?.prev_year_value),
      growth(p?.yoy_pct),
    ])
  }
  // 月度矩阵附在下方（12 列）
  if ((plates?.monthly || []).length) {
    plateRows.push([])
    plateRows.push(['车牌月度通行费矩阵（元）'])
    plateRows.push(['车牌', ...Array.from({ length: 12 }, (_, i) => `${i + 1}月`)])
    for (const pm of plates.monthly) {
      const vals = Array.isArray(pm?.values) ? pm.values : []
      plateRows.push([
        str(pm?.plate),
        ...Array.from({ length: 12 }, (_, i) => num(vals[i])),
      ])
    }
  }
  XLSX.utils.book_append_sheet(book, makeSheet(plateRows), '车牌通行费汇总')

  // ---- Sheet 6：异常待办清单 ----
  const exRows: (string | number)[][] = [
    ['异常类型', '文件名', '发票号码', '归属分类', '异常说明', '日期'],
  ]
  const kindLabel: Record<string, string> = {
    extract_failed: '提取异常',
    duplicate: '疑似重复',
    missing_fields: '字段缺失',
    monthly_spike: '月度突增',
  }
  for (const e of exceptions || []) {
    exRows.push([
      kindLabel[str(e?.kind)] || str(e?.kind),
      str(e?.title),
      str(e?.invoice_no),
      str(e?.category),
      str(e?.reason),
      str(e?.date),
    ])
  }
  if ((exceptions || []).length === 0) {
    exRows.push(['当前筛选范围内数据完整，无待处理异常', '', '', '', '', ''])
  }
  XLSX.utils.book_append_sheet(book, makeSheet(exRows), '异常待办清单')

  const name = `${fileBaseName}.xlsx`
  XLSX.writeFile(book, name)
  return { ok: true, sheets: 6 }
}
