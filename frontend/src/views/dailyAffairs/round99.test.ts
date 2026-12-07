/**
 * 第 99 轮单测：发票工具栏精简 / 卡片排序与美化 / 历史记录交互闭环。
 *
 * 五组契约：
 *  ① 税率筛选仅通行费发票保留，其余卡片一律不渲染；
 *  ② 日期区间 268px 完整显示、单分类卡片隐藏方块标签；
 *  ③ 卡片新增入口常驻轻量槽（废除悬停 3 秒）、右上角悬浮改名/删除；
 *  ④ 历史记录：无搜索框、控件加宽零截断、行点击开详情抽屉 + 源文件预览；
 *  ⑤ 历史记录：删除前校验关联记录、单按钮「重新提取」串联解析→提取。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const INV = read('./InvoiceManagement.vue')
const HIST = read('./InvoiceHistoryPanel.vue')
const BAR = read('./BusinessFilterBar.vue')
const CARDS = read('./invoiceCards.ts')
const DRAWER = read('./InvoiceCardSettingsDrawer.vue')

// ---------------------------------------------------------------------------
// ① 税率筛选：仅通行费发票
// ---------------------------------------------------------------------------

test('R99-1 税率筛选仅在「通行费发票」卡片下渲染', () => {
  // 必须有显式的「是否通行费」判定，而不是无条件把 taxRate spec 塞进 filterFields
  assert.match(INV, /const isTollCard = computed\(/, '必须声明 isTollCard 判定')
  assert.match(INV, /\.\.\.\(isTollCard\.value\s*\n?\s*\? \[\{ key: 'taxRate'/, '税率 spec 必须按 isTollCard 条件展开')
  // 能耗 / 其它票据 / 自定义卡：filterFields 里不得出现无条件 taxRate
  assert.doesNotMatch(INV, /^\s*\{ key: 'taxRate', type: 'select', placeholder: '税率筛选', icon: 'percent', options: taxRateOptions\.value \},$/m,
    '不得保留无条件的税率 spec')
})

test('R99-2 非通行费卡片切换时清空税率筛选值（避免隐形过滤）', () => {
  // 若切到非通行费卡片仍保留 taxRate 值，列表会被一个看不见的筛选器过滤
  assert.match(INV, /if \(!isTollCard\.value\) taxRateFilter\.value = ''/,
    '切到非通行费卡片必须清空税率筛选')
})

// ---------------------------------------------------------------------------
// ② 日期区间完整显示 + 单分类隐藏方块标签
// ---------------------------------------------------------------------------

test('R99-3 日期区间宽度 268px，起止日期完整不截断', () => {
  assert.match(BAR, /\.bfs-date-range \{ width: 268px; min-width: 268px; flex-shrink: 0; \}/,
    'date-range 必须加宽到 268px 且 min-width 同步锁死')
})

test('R99-4 单分类卡片隐藏方块标签栏（>= 2 才显示）', () => {
  assert.match(INV, /v-if="subTabOptions\.length >= 2"[\s\S]{0,120}data-invoice-subview-bar/,
    '方块标签栏必须按分类数 >= 2 显示')
  assert.doesNotMatch(INV, /v-if="subTabOptions\.length"[^=]/, '不得保留 length 非空的旧判定')
})

// ---------------------------------------------------------------------------
// ③ 卡片新增入口 + 悬浮改名/删除
// ---------------------------------------------------------------------------

test('R99-5 废除悬停 3 秒，改为常驻轻量新增槽', () => {
  assert.doesNotMatch(INV, /hoverTimer = setTimeout\([\s\S]{0,120}\}, 3000\)/,
    '悬停 3 秒才出现新增卡的交互必须删除')
  assert.match(INV, /data-card-add-slot/, '必须保留新增槽锚点')
  assert.match(INV, /class="card-add-slot"/, '新增槽必须是常驻元素（不再由 hover 计时控制）')
  // 常驻 = 不挂在 v-if="addCardVisible" 上
  assert.doesNotMatch(INV, /<div v-if="addCardVisible" class="card-add-slot"/,
    '新增槽不得再由 addCardVisible 控制显隐')
})

test('R99-6 卡片右上角悬浮提供「改名 / 删除」两个操作', () => {
  assert.match(INV, /data-card-rename-btn/, '必须有改名图标按钮')
  assert.match(INV, /data-card-delete/, '必须有删除图标按钮')
  assert.match(INV, /class="card-hover-ops"/, '两个操作必须收在同一个悬浮操作组里')
  // 内置卡不显示悬浮操作
  assert.match(INV, /v-if="!card\.builtin"[\s\S]{0,80}class="card-hover-ops"/,
    '内置卡不得渲染悬浮操作组')
})

test('R99-7 卡片顺序：历史记录恒为最后一位（前端兜底排序）', () => {
  assert.match(CARDS, /export function orderCardsHistoryLast/, '必须有前端兜底排序函数')
  assert.match(CARDS, /const business = cards\.filter\(\(c\) => !c\.system\)/, '业务卡取非系统卡')
  assert.match(CARDS, /const system = cards\.filter\(\(c\) => c\.system\)/, '系统卡单独取出')
  assert.match(CARDS, /return \[\.\.\.business, \.\.\.system\]/, '系统卡必须拼在末尾')
  // normalizeCards 必须实际调用它（否则函数存在但没生效）
  assert.match(CARDS, /return orderCardsHistoryLast\(out\)/, 'normalizeCards 必须走兜底排序')
})

// ---------------------------------------------------------------------------
// ④ 历史记录：无搜索框 + 控件加宽 + 行点击详情抽屉
// ---------------------------------------------------------------------------

test('R99-8 历史记录删除搜索框，筛选控件全部加宽', () => {
  assert.match(HIST, /:hide-search="true"/, '必须隐藏搜索框')
  assert.doesNotMatch(HIST, /placeholder: '搜索文件名或归属分类'/, '搜索 spec 必须删除')
  // 加宽走 BusinessFilterBar 的 .bfs-select.is-wide（190px），由 spec.wide 驱动
  assert.match(HIST, /key: 'docType', type: 'select'[\s\S]{0,120}wide: true/, '归属分类必须 wide')
  assert.match(HIST, /key: 'status', type: 'select'[\s\S]{0,120}wide: true/, '状态必须 wide')
  // 中台组件承接：wide → is-wide → 190px
  assert.match(BAR, /:class="\{ 'is-wide': f\.wide \}"/, 'BusinessFilterBar 必须把 wide 映射成 is-wide')
  assert.match(BAR, /\.bfs-select\.is-wide \{ width: 190px; \}/, 'is-wide 必须是 190px')
  assert.match(read('./businessFilter.ts'), /wide\?: boolean/, 'FilterFieldSpec 必须有 wide 字段')
})

test('R99-9 行点击打开标准详情抽屉，底部可展开源文件预览', () => {
  assert.match(HIST, /<StandardDetailDrawer/, '必须复用全站唯一详情抽屉基座')
  assert.match(HIST, /data-hist-detail-drawer/, '必须有抽屉锚点')
  assert.match(HIST, /data-hist-preview-toggle/, '必须有「源文件预览」展开入口')
  assert.match(HIST, /getKnowledgePreviewUrl/, '预览必须走预签名 URL 接口')
  assert.match(HIST, /FilePreviewDialog/, '必须复用中台预览组件')
  // 行点击不再只是切换选中
  assert.match(HIST, /function openDetail\(/, '必须有 openDetail')
  assert.match(HIST, /@row-click="onRowClick"/)
  assert.match(HIST, /openDetail\(row\)/, '行点击必须打开详情')
})

// ---------------------------------------------------------------------------
// ⑤ 删除守卫 + 单按钮串联
// ---------------------------------------------------------------------------

test('R99-10 删除源文件前校验关联发票记录数，> 0 拒绝', () => {
  assert.match(HIST, /linkedRecordCount/, '必须计算关联记录数')
  assert.match(HIST, /仍关联 .* 条发票记录/, '必须给出明确拦截文案')
  assert.match(HIST, /先清空对应发票记录/, '文案必须指引用户先清空记录')
})

test('R99-11 浮动栏只保留「重新提取」，删除「重新解析」', () => {
  assert.doesNotMatch(HIST, /data-hist-batch-reparse/, '「重新解析」按钮必须删除')
  assert.match(HIST, /data-hist-batch-reextract/, '「重新提取」必须保留')
  assert.match(HIST, /async function retryReparseThenExtract/, '必须是「先解析后提取」的串联函数')
})

test('R99-12 串联任务流：解析中 → 已完成 → 提取中 → 提取成功', () => {
  assert.match(HIST, /阶段状态/, '必须声明阶段状态')
  assert.match(HIST, /'parsing'/, '必须有解析中阶段')
  assert.match(HIST, /'extracting'/, '必须有提取中阶段')
  assert.match(HIST, /parseLabel\(row\)/, '解析列必须读阶段状态')
  assert.match(HIST, /extractLabel\(row\)/, '提取列必须读阶段状态')
})
