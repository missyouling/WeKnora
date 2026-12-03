/**
 * Demo 沙盒的 Excel 模板导出（第 89 轮）。
 *
 * 走项目已有的 `xlsx` 依赖（动态 import，避免进首屏包），生成的是**真实 .xlsx**
 * （zip + OpenXML），不是逗号分隔的假 Excel；表头严格来自调用方传入的启用字段，
 * 序号列与只读引用列由调用方剔除。
 */
export async function downloadXlsxTemplate(
  fileName: string,
  headers: ReadonlyArray<string>,
  sheetName = '模板',
): Promise<void> {
  if (!headers.length) throw new Error('没有可导出的字段')
  const XLSX = await import('xlsx')
  const sheet = XLSX.utils.aoa_to_sheet([headers.slice()])
  sheet['!cols'] = headers.map((h) => ({ wch: Math.max(12, String(h).length * 2 + 4) }))
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, sheet, sheetName)
  XLSX.writeFile(wb, fileName)
}
