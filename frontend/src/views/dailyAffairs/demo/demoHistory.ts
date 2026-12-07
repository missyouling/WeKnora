/**
 * 历史记录 Demo 数据与状态流转（第 96 轮，沙盒专属）。
 *
 * 对齐对象：`views/dailyAffairs/FleetUploadHistoryDrawer.vue`
 * （全部 / 执行中 / 异常状态流转、解析重试、重新提取、源文件下载/预览、删除源文件）。
 * 这里保留同一套状态词：解析侧 `已完成 / 解析中 / 解析失败`，
 * 提取侧 `提取成功 / 提取中 / 待提取 / 提取失败`。
 *
 * 纯内存态：重试只是把状态推进到成功，不发任何业务请求。
 */

export interface HistoryDemoRow {
  id: string
  文件名: string
  归属分类: string
  页数: number
  解析状态: string
  提取状态: string
  上传时间: string
  来源卡: 'doc' | 'receipt'
  /** 源文件大小（展示用） */
  大小: string
}

export const HISTORY_ROWS: HistoryDemoRow[] = [
  {
    id: 'h1', 文件名: '增值税专用发票-26507000000358964599.pdf', 归属分类: '票据分页', 页数: 3,
    解析状态: '已完成', 提取状态: '提取成功', 上传时间: '2026-11-28 09:12', 来源卡: 'receipt', 大小: '1.8 MB',
  },
  {
    id: 'h2', 文件名: '二级维护竣工记录.pdf', 归属分类: '单据档案', 页数: 3,
    解析状态: '已完成', 提取状态: '提取成功', 上传时间: '2026-11-27 16:40', 来源卡: 'doc', 大小: '864 KB',
  },
  {
    id: 'h3', 文件名: '滴滴行程单-20261118.pdf', 归属分类: '票据分页', 页数: 1,
    解析状态: '已完成', 提取状态: '提取成功', 上传时间: '2026-11-26 11:05', 来源卡: 'receipt', 大小: '96 KB',
  },
  {
    id: 'h4', 文件名: '服务合同-2026.pdf', 归属分类: '单据档案', 页数: 2,
    解析状态: '已完成', 提取状态: '提取失败', 上传时间: '2026-11-25 15:22', 来源卡: 'doc', 大小: '412 KB',
  },
  {
    id: 'h5', 文件名: '发票扫描件-模糊.pdf', 归属分类: '票据分页', 页数: 1,
    解析状态: '解析失败', 提取状态: '待提取', 上传时间: '2026-11-25 10:03', 来源卡: 'receipt', 大小: '238 KB',
  },
]

/** 执行中（不可再次重试）。 */
export function isHistoryRunning(row: Pick<HistoryDemoRow, '解析状态' | '提取状态'>): boolean {
  return row.解析状态 === '解析中' || row.提取状态 === '提取中'
}

/** 全部成功（无需重试）。 */
export function isHistoryDone(row: Pick<HistoryDemoRow, '解析状态' | '提取状态'>): boolean {
  return row.解析状态 === '已完成' && row.提取状态 === '提取成功'
}

/** 是否可从解析失败中重试解析。 */
export function canRetryParse(row: Pick<HistoryDemoRow, '解析状态' | '提取状态'>): boolean {
  return row.解析状态 === '解析失败'
}

/** 解析/提取失败或待提取时，允许重新提取（内部会先补解析）。 */
export function canRetryExtract(row: Pick<HistoryDemoRow, '解析状态' | '提取状态'>): boolean {
  if (isHistoryRunning(row) || isHistoryDone(row)) return false
  return true
}