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

test('R99-5 新增卡：第 102 轮定为「36px 触发条 → 200ms 原地展开」', () => {
  // 两轮反转后定稿的形态：常驻窄触发条（可发现）+ 轻移/点击原地展开为业务卡尺寸。
  // 既不是「常驻虚线大框」（第 99 轮），也不是「悬停 3 秒才冒出」（第 101 轮）。
  assert.match(INV, /ADD_CARD_EXPAND_MS = 200/, '轻移阈值 200ms')
  assert.match(INV, /data-card-add-slot/, '必须保留新增槽锚点')
  assert.match(INV, /class="card-add-slot"/, '新增槽样式类必须保留')
  assert.match(INV, /data-card-add-expanded/, '必须有展开态标记（供 e2e 断言）')
  assert.doesNotMatch(INV, /addCardVisible/, '旧的悬停显隐变量必须删除')
})

test('R99-6 卡片右上角悬浮提供「改名 / 删除」两个操作', () => {
  assert.match(INV, /data-card-rename-btn/, '必须有改名图标按钮')
  assert.match(INV, /data-card-delete/, '必须有删除图标按钮')
  assert.match(INV, /class="card-hover-ops"/, '两个操作必须收在同一个悬浮操作组里')
  // 内置卡不显示悬浮操作（第 104 轮起显隐条件还叠了「悬停满 3s / 删除气泡打开中」，
  // 因此这里只锁「内置卡被排除」这一条不变量，不锁条件的具体写法）
  assert.match(INV, /v-if="!card\.builtin[^"]*"[\s\S]{0,120}class="card-hover-ops"/,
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
  // 第 114 轮：状态筛选已删除（状态已由两列 + 排序承担），不再要求它 wide
  assert.doesNotMatch(HIST, /key: 'status', type: 'select'/, '状态筛选应已移除')
  // 中台组件承接：wide → is-wide → 190px
  assert.match(BAR, /:class="\{ 'is-wide': f\.wide \}"/, 'BusinessFilterBar 必须把 wide 映射成 is-wide')
  assert.match(BAR, /\.bfs-select\.is-wide \{ width: 190px; \}/, 'is-wide 必须是 190px')
  assert.match(read('./businessFilter.ts'), /wide\?: boolean/, 'FilterFieldSpec 必须有 wide 字段')
})

test('R99-9 行点击打开详情抽屉（第 102 轮换为与发票详情 1:1 的 BusinessSplitDetailDrawer）', () => {
  assert.match(HIST, /<BusinessSplitDetailDrawer/, '必须与发票详情同一抽屉基座')
  assert.match(HIST, /function openDetail\(/, '必须有 openDetail')
  assert.match(HIST, /@row-click="onRowClick"/)
  assert.match(HIST, /openDetail\(row\)/, '行点击必须打开详情')
  // 旧链路（预签名 URL + FilePreviewDialog + 全屏查看）已废弃
  assert.doesNotMatch(HIST, /getKnowledgePreviewUrl/, '不得再用预签名 URL 预览')
  assert.doesNotMatch(HIST, /FilePreviewDialog/)
})

test('R99-9b 历史详情源文件预览由抽屉内置 DocumentPreview 承担', () => {
  // 与发票详情完全同一条渲染链路（blob + iframe），不再自拼一套
  const BSD = read('./BusinessSplitDetailDrawer.vue')
  assert.match(BSD, /import DocumentPreview from '@\/components\/document-preview\.vue'/)
  assert.match(BSD, /<DocumentPreview v-if="row" :knowledge-id="row\.knowledgeId"/)
})

// ---------------------------------------------------------------------------
// ⑤ 删除守卫 + 单按钮串联
// ---------------------------------------------------------------------------

test('R99-10 删除源文件时校验关联发票记录数（第 117-B12.1 轮：改为级联删除 + 二次确认）', () => {
  // 第 99 轮：> 0 拒绝；第 117-B12.1 轮：源文件与发票记录同存一行，删源文件即同时删掉
  // 其全部解析关联记录（不存在孤儿），改为级联删除并在确认气泡里写明连带删除条数。
  assert.match(HIST, /linkedRecordCount/, '必须计算关联记录数')
  assert.match(HIST, /将同时删除其解析关联的全部 \$\{n\} 条发票记录/, '必须给出明确级联删除文案')
  assert.doesNotMatch(HIST, /请先清空对应发票记录/, '不得再保留旧的「先清空」阻断文案')
})

test('R99-11 第 115.5 轮：「重新解析」按钮回归，与「重新提取」并列直出', () => {
  // 第 99 轮曾把两者合并；第 115.5 轮弃用气泡后拆成两个明确动作。
  assert.match(HIST, /data-hist-batch-reparse/, '「重新解析」按钮必须回归')
  assert.match(HIST, /data-hist-batch-reextract/, '「重新提取」必须保留')
  assert.match(HIST, /async function retryReparseThenExtract/, '「重新解析」仍是「先解析后提取」的串联函数')
})

test('R99-12 串联任务流：解析中 → 已完成 → 提取中 → 提取成功', () => {
  assert.match(HIST, /阶段状态/, '必须声明阶段状态')
  assert.match(HIST, /'parsing'/, '必须有解析中阶段')
  assert.match(HIST, /'extracting'/, '必须有提取中阶段')
  assert.match(HIST, /parseLabel\(row\)/, '解析列必须读阶段状态')
  assert.match(HIST, /extractLabel\(row\)/, '提取列必须读阶段状态')
})
