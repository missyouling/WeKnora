/**
 * 第 97 轮单测：发票管理重构第一阶段。
 *
 * 五组契约：
 *  ① 卡片结构：4 张固定卡（能耗 / 通行费 / 其它 / 历史），`已收录发票` 彻底消失；
 *  ② 子标签：能耗 4 个、其它 4 个，与后端 Go 常量逐字一致（漂移 = 记录丢失）；
 *  ③ 默认当月：前端 defaultMonthRange + 后端 date_range_all 逃生口成对存在；
 *  ④ 历史记录列表化：页面内列表、无操作列/行内 ⋮、批量浮动栏、项目统一打印弹窗；
 *  ⑤ 上传免选分类：弹窗按上下文锁定，发票侧不再渲染分类下拉。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const INV = read('./InvoiceManagement.vue')
const HIST = read('./InvoiceHistoryPanel.vue')
const TABS = read('./invoiceSubTabs.ts')
const UPLOAD = read('./FleetUploadDialog.vue')
const GO_MIG = read('../../../../internal/handler/invoice_subtabs_migration.go')
const GO_LIST = read('../../../../internal/handler/knowledge_list.go')

// ---------------------------------------------------------------------------
// ① 卡片结构

test('R97-1 卡片常量：4 张固定卡，顺序与产品定版一致，无「已收录发票」', () => {
  // 第 98 轮：卡片升级为后端数据层（invoiceCards.ts），invoiceSubTabs.ts 保留
  // 静态常量作为「接口不可用/首屏未就绪」的兜底定义，两者顺序必须一致。
  assert.match(TABS, /export const INVOICE_CARDS: readonly InvoiceCardDef\[\] = \[/)
  const body = TABS.slice(TABS.indexOf('export const INVOICE_CARDS'), TABS.indexOf('/** 默认激活的卡片'))
  // 前 3 张是真实分类名（同时是筛选值），历史记录用英文 key（= HISTORY_CARD_KEY），
  // label 才是中文 —— 卡片高亮与面板渲染必须读同一个值。
  const order = [...body.matchAll(/key: (?:HISTORY_CARD_KEY|'([^']+)')/g)].map((m) => m[1] || 'history')
  assert.deepEqual(order, ['能耗发票', '通行费发票', '其它票据', 'history'])
  assert.doesNotMatch(body, /已收录发票/, '汇总卡必须彻底移除')
  assert.match(TABS, /export const DEFAULT_CARD_KEY = '能耗发票'/, '默认激活第一张有效业务卡片')
  assert.match(TABS, /system: true/, '历史记录是系统内置卡')
  assert.match(TABS, /label: '历史记录'/, '历史记录卡片展示中文名')
  assert.equal(TABS.indexOf("export const HISTORY_CARD_KEY"), Math.min(
    TABS.indexOf("export const HISTORY_CARD_KEY"),
    TABS.indexOf('export const INVOICE_CARDS'),
  ), 'HISTORY_CARD_KEY 必须先于 INVOICE_CARDS 定义（后者引用它）')
})

test('R97-2 页面不再出现「已收录发票」，历史卡不再打开抽屉', () => {
  assert.doesNotMatch(INV, /已收录发票/)
  assert.doesNotMatch(INV, /FleetUploadHistoryDrawer/, '历史记录改为页面内列表，抽屉引用必须删除')
  assert.match(INV, /<InvoiceHistoryPanel v-if="activeCard === HISTORY_CARD_KEY"/)
  assert.match(INV, /const activeCard = ref<string>\(DEFAULT_CARD_KEY\)/)
  // 第 98 轮：卡片集合来自后端数据层，计数改走 cardCountOfCards（口径不变：胶囊之和）
  assert.match(INV, /cardCountOfCards\(invoiceCards\.value, c\.key, \(n\) => catCount\[n\] \|\| 0\)/,
    '卡片计数 = 子标签之和')
})

// ---------------------------------------------------------------------------
// ② 子标签与后端常量一致

test('R97-3 能耗 4 项 / 其它 5 项，与 Go 迁移常量逐字一致', () => {
  // 第 117-B11 轮：其它票据由 4 项改为 5 项 —— 补 `电话费`（字典 sort_order=33），
  // 且末位由旧名 `其它发票` 改为字典当前名 `其它`。前端常量必须与后端逐字一致，
  // 否则子标签与分类集合失配，存量票掉进兜底桶（真机事故根因）。
  assert.match(TABS, /export const ENERGY_SUB_TABS = \['电费发票', '水费发票', '气费发票', '油费发票'\] as const/)
  assert.match(TABS, /export const MISC_SUB_TABS = \['办公费', '快递费', '收据类', '电话费', '其它'\] as const/)
  for (const n of ['电费发票', '水费发票', '气费发票', '油费发票', '办公费', '快递费', '收据类', '电话费', '其它']) {
    assert.ok(GO_MIG.includes(`"${n}"`), `后端迁移缺少子分类 ${n}（前后端漂移会导致记录丢失）`)
  }
  assert.match(GO_MIG, /InvoiceSubElectricity = "电费发票"/)
  assert.match(GO_MIG, /InvoiceSubPhone = "电话费"/)
  assert.match(GO_MIG, /InvoiceSubOtherInvoice = "其它"/)
})

test('R97-4 默认选中与反查：能耗默认电费、其它默认办公费、通行费是自身', () => {
  assert.match(TABS, /export function defaultCategoryOf/)
  assert.match(TABS, /return card\.tabs\.length \? card\.tabs\[0\] : card\.key/)
  assert.match(TABS, /export function cardKeyOfCategory/)
  // 第 98 轮：默认分类由卡片数据层在加载完成后校正（卡片集合是异步的）
  assert.match(INV, /const activeSubTab = ref<string>\(''\)/)
  assert.match(INV, /activeSubTab\.value = defaultCategoryOfCards\(invoiceCards\.value, activeCard\.value\)/)
  assert.match(INV, /const uploadTargetLabel = computed/)
})

// ---------------------------------------------------------------------------
// ③ 默认当月

test('R97-5 默认区间：前后端均为滚动最近一个月，清空可看全量', () => {
  // 第 101 轮：默认改为滚动最近一个月；defaultMonthRange 保留供其它模块
  assert.match(TABS, /export function defaultMonthRange/)
  assert.match(TABS, /export function defaultRollingMonthRange/)
  // 用「下月第 0 天」取月末，闰年 2 月自动 29 天；禁止 toISOString（UTC 偏移会退回上月）
  assert.match(TABS, /new Date\(y, m \+ 1, 0\)\.getDate\(\)/)
  // 只取 defaultRollingMonthRange 函数体（其后的注释里提到 toISOString 是反例说明，
  // 不能把注释算进断言范围）。用 cardCountOf 之前、新函数起点之后切片。
  const monthFn = TABS.slice(
    TABS.indexOf('export function defaultRollingMonthRange'),
    TABS.indexOf('export function cardCountOf'),
  )
  assert.doesNotMatch(monthFn, /\.toISOString\(/, '区间必须按本地日历算，不能被 UTC 偏移推回上月')
  // 第 101 轮：默认区间改为「滚动最近一个月」
  assert.match(INV, /const dateRange = ref<Array<string>>\(defaultRollingMonthRange\(\)\)/)
  assert.match(INV, /dateRange\.value = defaultRollingMonthRange\(\)/, '切卡片回到滚动最近一个月')
  // 切子标签**不**重置日期：同一卡片内四个标签是同一批数据的分区，用户常清空后逐个对账
  const subTabFn = INV.slice(INV.indexOf('function onSubTabChange'), INV.indexOf('const onOverviewCardClick'))
  assert.doesNotMatch(subTabFn, /dateRange\.value =/, '切子标签不得重置日期区间')
  assert.match(INV, /date_range_all: !dateRange\.value\?\.length \? 1 : undefined/, '清空日期 = 看全部历史')
  assert.match(GO_LIST, /func defaultInvoiceMonthRange\(now time\.Time\)/)
  assert.match(GO_LIST, /c\.Query\("date_range_all"\) != "1"/)
})

// ---------------------------------------------------------------------------
// ④ 历史记录列表化

test('R97-6 历史列表：无操作列、无行内 ⋮，状态用 t-tag 语义色', () => {
  assert.doesNotMatch(HIST, /colKey: 'op'|title: '操作'/, '历史记录不得有操作列')
  assert.doesNotMatch(HIST, /row-more-btn|data-demo-history-more/, '不得有行内 ⋮ 按钮')
  // 状态列必须走主题色：success/danger/warning，不能是纯文本
  assert.match(HIST, /:theme="parseTheme\(row\)"/)
  assert.match(HIST, /:theme="extractTheme\(row\)"/)
  assert.match(HIST, /return 'success'/)
  assert.match(HIST, /return 'danger'/)
  assert.match(HIST, /return 'warning'/)
  assert.match(HIST, /data-hist-parse/)
  assert.match(HIST, /data-hist-extract/)
})

test('R97-7 历史列表：上传起止日期 + 来源 + 状态，右侧字段 + 设置', () => {
  // 第 99 轮：删除搜索框（历史记录只有几十份文件，搜索价值低于占位成本）
  assert.doesNotMatch(HIST, /key: 'keyword'/, '搜索 spec 已按第 99 轮删除')
  assert.match(HIST, /:hide-search="true"/, '必须显式隐藏搜索框')
  // 日期占位符必须是数组（单字符串会被 TDesign 渲染成「上传开始 - 上传开始」）
  assert.match(HIST, /key: 'dateRange', type: 'date-range', placeholders: \['上传开始', '上传结束'\]/)
  assert.match(HIST, /key: 'docType', type: 'select'/)
  assert.match(HIST, /:show-refresh="false"/, '历史记录无刷新按钮')
  assert.match(HIST, /settings-text="设置"/)
  assert.match(HIST, /:columns="columnDefs"/, '字段按钮由列定义驱动')
  // 第 100 轮：历史记录设置改用卡片设置抽屉（与其它卡片 100% 同款，
  // 含提取规则 / 高级模式），不再走 StandardSettingDrawer + direct。
  assert.match(HIST, /<InvoiceCardSettingsDrawer[^>]*history-scope="true"/,
    '历史记录设置必须复用卡片设置抽屉（history-scope 模式）')
})

test('R97-8 历史列表：浮动栏动作齐备且删除走 CompactConfirm、打印复用统一组件', () => {
  // 第 115.5 轮：弃用气泡后「重新解析」「重新提取」直出两个独立按钮（不再需要二次确认）。
  for (const t of ['重新解析', '重新提取', '打印列表', '导出', '删除']) {
    assert.ok(HIST.includes(t), `浮动栏缺少「${t}」`)
  }
  // 删除仍走 CompactConfirm 二次确认（重新解析/重新提取已不需要）
  assert.ok((HIST.match(/<CompactConfirm/g) || []).length >= 1, '删除必须二次确认')
  assert.match(HIST, /import PrintPreviewDialog from '\.\/PrintPreviewDialog\.vue'/)
  assert.match(HIST, /generateCatalogPdf\(/, '打印列表复用项目目录 PDF 生成器')
  assert.match(HIST, /useUploadHistoryScope\('invoice'/, '状态沿用共享轮询数据源（原抽屉逻辑）')
  // 串联流程内部仍调用这两个接口
  assert.match(HIST, /reparseKnowledge/)
  assert.match(HIST, /extractBusinessDocument/)
  // 第 117-B12.1 轮：历史记录删除改走批量接口级联删除源文件 + 关联发票记录
  assert.match(HIST, /batchDeleteKnowledge/)
})

// ---------------------------------------------------------------------------
// ⑤ 上传免选分类

test('R97-9 上传弹窗：锁定模式隐藏分类下拉，仅显示归属', () => {
  assert.match(UPLOAD, /<div v-if="!lockType" class="fu-type-row">/)
  assert.match(UPLOAD, /<div v-else class="fu-target-row"/)
  assert.match(UPLOAD, /上传至/)
  assert.match(UPLOAD, /lockType\?: boolean/)
  assert.match(UPLOAD, /if \(!selectedType\.value && !props\.lockType\)/)
  // 发票页把当前分类作为锁定值传入
  assert.match(INV, /:default-type="uploadTypeValue" lock-type/)
  assert.match(INV, /const uploadTypeValue = computed\(\(\) => `invoice__\$\{filterInvoiceType\.value \|\| activeCard\.value\}`\)/)
})

test('R97-10 判重逻辑仍在（重复文件/重复票号不可丢）', () => {
  assert.match(UPLOAD, /const dup = tasks\.value\.some\(\(t\) => t\.name === f\.name && t\.size === f\.size\)/)
  assert.match(INV, /dupConfirmVisible/)
})

// ---------------------------------------------------------------------------
// ⑥ 清理与回归

test('R97-11 删除全量清理扫描（1.2MB / 30s 超时的根因）', () => {
  assert.doesNotMatch(INV, /await cleanNonInvoiceFiles\(\)/, '必须删除全量非发票清理（调用点）')
  assert.doesNotMatch(INV, /const cleanNonInvoiceFiles = async/, '实现也要删掉')
  assert.doesNotMatch(INV, /listKnowledgeFiles\(kbId\.value, \{ page: 1, page_size: 100 \}\)/, '不得再拉全量文件列表')
})

test('R97-12 车牌号筛选下拉已删除（改由全字段搜索覆盖）', () => {
  const FILTER = read('./invoiceFilterFields.ts')
  assert.doesNotMatch(FILTER, /plate_no: '车牌号'/)
  assert.match(FILTER, /vehicle_type: '车辆类型'/)
  assert.match(INV, /buildInvoiceFieldFilterSpecs\(customColumns\.value\)/, '仍保留其余动态筛选能力')
})

test('R97-13 旧分类退役：seed 不再创建普通/专用/其它票据', () => {
  const GO_FLEET = read('../../../../internal/handler/fleet.go')
  const seedBlock = GO_FLEET.slice(
    GO_FLEET.indexOf('func (h *FleetHandler) seedBusinessCategories() {'),
    GO_FLEET.indexOf('// seedInvoiceMiscSubsBackfill'),
  )
  assert.doesNotMatch(seedBlock, /\{"invoice", "普通发票"/, '普通发票 seed 必须删除')
  assert.doesNotMatch(seedBlock, /\{"invoice", "专用发票"/, '专用发票 seed 必须删除')
  assert.doesNotMatch(seedBlock, /\{"invoice", "其它票据"/, '其它票据不再是独立分类（已成为卡片 + 4 子标签）')
  assert.match(seedBlock, /InvoiceSubElectricity, "invoice-energy-electric", 10/)
  assert.match(seedBlock, /\{"invoice-history", "历史记录", "invoice-history-fields", 1/)
})

test('R97-14 历史表头形态：第 102 轮改为内部滚动 + sticky-header（与业务列表同口径）', () => {
  // 第 97 轮禁用 sticky-header 的真实原因是「面板高度受限」——当时 .hist-list-scroll
  // 用 min-height:320px 撑高，父级没有确定高度，TDesign 走 affixed-header 分支把 thead 丢了。
  //
  // 第 102 轮取消 20 条截断后 266 行必须能滚到底，只能回到「容器不滚 + content 内部滚」，
  // 前提是补上完整 flex 链（.hist-list-scroll 改 min-height:0）。E2E Z1-3 会实测
  // 8 个表头全部存在，若 thead 再次被丢弃该断言立刻失败。
  assert.match(HIST, /:max-height="'100%'" sticky-header/, '必须内部滚动 + sticky-header')
  assert.match(HIST, /\.hist-list-scroll \{ min-height: 0; \}/, '必须补上 min-height:0 的 flex 链')
  assert.doesNotMatch(HIST, /min-height: 320px/, '不得再用固定 min-height 撑破页面')
  // 中文标签兜底：label 为空时必须回落内置字典，不能露出英文键
  assert.match(HIST, /const HIST_LABELS: Record<string, string> = \{/)
  assert.match(HIST, /labelOf/)
  const GO_MIG2 = read('../../../../internal/handler/invoice_subtabs_migration.go')
  // 第 102 轮：该列只放文件名（格式/大小拆成独立列），文案随之改为「文件名」
  assert.match(GO_MIG2, /\{Name: "fileName", Label: "文件名"/, '后端 seed 必须带中文 Label')
  assert.match(GO_MIG2, /backfillInvoiceHistoryLabels/, '老库需要幂等回填中文标签')
})

test('R97-15 开票日期占位符为起/止两段（不再重复同一文案）', () => {
  assert.match(INV, /placeholders: \['开票开始', '开票结束'\]/)
  assert.match(read('./BusinessFilterBar.vue'), /f\.placeholders\?\.length === 2 \? f\.placeholders/)
})