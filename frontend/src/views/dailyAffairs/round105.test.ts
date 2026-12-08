// 第 105 轮前端契约测试：上传任务入队快照不可变 / 添加卡展开自动左移 /
// 胶囊滚轮区域隔离 / 异常说明对齐 / 历史卡无副文案。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const DIALOG = read('./FleetUploadDialog.vue')
const MGMT = read('./InvoiceManagement.vue')
const KPI = read('../../components/business/DashboardKpiGroup.vue')
const DRAWER = read('./InvoiceCardSettingsDrawer.vue')
const SPLIT = read('./BusinessSplitDetailDrawer.vue')

/** 去注释后的源码（否定断言必须用它：注释里会解释被删掉的旧实现）。 */
const code = (src: string) => src
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

// ===========================================================================
// 一、任务 1：上传任务入队快照（P0 串分类根治）
// ===========================================================================

test('R105-1 上传任务必须携带不可变的目标分类快照', () => {
  // 任务结构必须显式声明两个快照字段
  const iface = DIALOG.slice(DIALOG.indexOf('interface UpTask'), DIALOG.indexOf('/** 工具栏实时进度项'))
  assert.match(iface, /targetScope:\s*string/, 'UpTask 必须有 targetScope 快照字段')
  assert.match(iface, /targetCategory:\s*string/, 'UpTask 必须有 targetCategory 快照字段')
  // 入队瞬间写入（addFiles 的 push 处）。
  // 用「大括号配平」截取函数体 —— 按 \nfunction 找边界会被函数内部的
  // 嵌套函数/回调提前截断，是这类源码断言的经典坑。
  const start = DIALOG.lastIndexOf('function addFiles(files: File[])')
  assert.ok(start > 0, '必须能定位到 addFiles 函数体')
  const bodyStart = DIALOG.indexOf('{', start)
  let depth = 0
  let end = bodyStart
  for (let i = bodyStart; i < DIALOG.length; i++) {
    if (DIALOG[i] === '{') depth++
    else if (DIALOG[i] === '}') {
      depth--
      if (depth === 0) { end = i; break }
    }
  }
  const addFiles = DIALOG.slice(start, end + 1)
  // 入队对象用 ES 简写属性（`targetScope,`），断言不能强制要求冒号写法
  assert.match(addFiles, /targetScope\b/, 'addFiles 入队时必须写 targetScope')
  assert.match(addFiles, /targetCategory\b/, 'addFiles 入队时必须写 targetCategory')
})

test('R105-2 异步执行路径禁止再读响应式分类（串桶根因）', () => {
  // runTask 必须改用任务快照，不得读 certTypeName / currentScope
  const runTask = DIALOG.slice(DIALOG.indexOf('async function runTask'), DIALOG.indexOf('async function handleDuplicateUpload'))
  assert.match(runTask, /t\.targetCategory/, 'runTask 必须用任务快照 targetCategory')
  assert.match(runTask, /t\.targetScope/, 'runTask 必须用任务快照 targetScope')
  assert.doesNotMatch(code(runTask), /const certType = certTypeName\.value/,
    'runTask 不得再读响应式 certTypeName（排队期间会被用户切标签改写）')
  assert.doesNotMatch(code(runTask), /const scope = currentScope\.value/,
    'runTask 不得再读响应式 currentScope')

  // 去重恢复同样必须用快照
  const dup = DIALOG.slice(DIALOG.indexOf('async function handleDuplicateUpload'), DIALOG.indexOf('function drainExtractQueue'))
  assert.match(dup, /t\.targetCategory/, 'handleDuplicateUpload 必须用任务快照')
  assert.doesNotMatch(code(dup), /const certType = certTypeName\.value/,
    'handleDuplicateUpload 不得再读响应式 certTypeName')
  assert.doesNotMatch(code(dup), /const scope = currentScope\.value/,
    'handleDuplicateUpload 不得再读响应式 currentScope')
})

test('R105-3 快照只在入队时赋值，执行期不得被改写', () => {
  // 全文件范围内 targetCategory 的赋值只允许出现在 addFiles 的入队对象字面量里
  const assigns = code(DIALOG).match(/\.targetCategory\s*=/g) || []
  assert.equal(assigns.length, 0, '执行期不得对 task.targetCategory 二次赋值（快照必须不可变）')
  const scopeAssigns = code(DIALOG).match(/\.targetScope\s*=/g) || []
  assert.equal(scopeAssigns.length, 0, '执行期不得对 task.targetScope 二次赋值')
})

// ===========================================================================
// 二、任务 5：添加卡展开自动左移
// ===========================================================================

test('R105-4 卡片组暴露滚到末尾能力（复用同一条 rAF 缓动）', () => {
  assert.match(KPI, /scrollToEnd/, 'DashboardKpiGroup 必须暴露 scrollToEnd')
  // 必须走与箭头/滚轮同一条 animateTo，不能另写一套
  const fn = KPI.slice(KPI.indexOf('const scrollToEnd'), KPI.indexOf('const scrollToEnd') + 700)
  assert.match(fn, /animateTo\(/, 'scrollToEnd 必须复用 animateTo')
  assert.match(fn, /scrollWidth\s*-\s*el\.clientWidth|scrollWidth\s*-\s*.*clientWidth/,
    '目标位必须是 scrollWidth - clientWidth（真正贴到最右）')
})

test('R105-5 添加卡展开时触发滚动到末尾（200ms 悬停与点击两条路径）', () => {
  // 父页面必须在 addCardExpanded 变 true 时调用
  assert.match(MGMT, /addCardExpanded[\s\S]{0,400}scrollToEnd|scrollToEnd[\s\S]{0,400}addCardExpanded/,
    'InvoiceManagement 必须在添加卡展开时调用 scrollToEnd')
  // 通过 ref 调子组件方法
  assert.match(MGMT, /kpiGroupRef|kpiGroup\.value\?\.scrollToEnd/,
    '必须通过组件 ref 调用 scrollToEnd')
  // 触发条展开（200ms 悬停 / 点击）都要覆盖
  assert.match(MGMT, /expandAddCard|onAddCardHoverEnter/, '必须有展开入口函数')
})

// ===========================================================================
// 三、任务 6：胶囊滚轮区域隔离
// ===========================================================================

test('R105-6 胶囊滚轮只在自身行容器内绑定，且非溢出时不拦截', () => {
  // wheel 只挂在胶囊容器上
  assert.match(DRAWER, /ref="groupsEl" class="ics-groups"[^>]*@wheel="onGroupsWheel"|class="ics-groups"[^>]*@wheel="onGroupsWheel"/,
    'wheel 必须只绑定在胶囊容器 .ics-groups 上')
  // 抽屉根/字段列表/搜索区不得绑 wheel
  assert.doesNotMatch(code(DRAWER), /@wheel="onGroupsWheel"[\s\S]{0,50}ics-prompt/,
    '高级 Prompt 区不得绑定胶囊 wheel')
  // 非溢出必须在 preventDefault 之前 return
  const fn = DRAWER.slice(DRAWER.indexOf('function onGroupsWheel'), DRAWER.indexOf('function onGroupsWheel') + 1400)
  const overflowIdx = fn.indexOf('scrollWidth <= el.clientWidth + 1')
  const preventIdx = fn.indexOf('e.preventDefault()')
  assert.ok(overflowIdx > 0, '必须有溢出判断')
  assert.ok(preventIdx > 0, '必须有 preventDefault')
  assert.ok(overflowIdx < preventIdx,
    '溢出判断必须在 preventDefault 之前 —— 否则非溢出时也会吞掉抽屉上下滚动')
})

test('R105-7 胶囊栏声明横向 overscroll 隔离，避免连带滚动抽屉', () => {
  const style = DRAWER.slice(DRAWER.indexOf('.ics-groups'))
  assert.match(style, /overscroll-behavior(-x)?:\s*contain/,
    '胶囊栏必须声明 overscroll-behavior: contain（触边不把滚动传给抽屉）')
})

// ===========================================================================
// 四、任务 7：UI 收口
// ===========================================================================

test('R105-8 异常说明行 label 与多行 value 顶部对齐', () => {
  // 必须有「多行值」判定与对应类（不是给单个 span 打补丁）
  assert.match(SPLIT, /bsd-field--multiline/, '必须有 bsd-field--multiline 类')
  assert.match(SPLIT, /isMultilineValue/, '必须有多行值判定函数')
  // 对齐规则必须落在行容器的 align-items 上
  const block = SPLIT.slice(SPLIT.indexOf('.bsd-field--multiline'))
  assert.match(block, /align-items:\s*flex-start/,
    '多行行容器必须 align-items: flex-start（否则 label 被垂直居中到报错中线）')
  // 异常说明必须被判定为多行字段
  assert.match(SPLIT, /异常说明/, '必须显式覆盖「异常说明」标签')
})

test('R105-9 历史记录卡片副文案恒为空（仅靠整体变色提醒）', () => {
  // overviewCards 里 system 卡的 sub 必须是空串常量，不得拼接任何计数
  const block = MGMT.slice(MGMT.indexOf('const overviewCards'), MGMT.indexOf('function switchCard'))
  assert.match(block, /const historySub = ''/, 'historySub 必须恒为空串')
  assert.doesNotMatch(code(block), /份解析失败/, '不得再拼「份解析失败」')
  assert.doesNotMatch(code(block), /份提取失败/, '不得再拼「份提取失败」')
  assert.doesNotMatch(code(block), /无异常文件/, '不得再拼「无异常文件」')
  // 语义变色必须保留
  assert.match(block, /is-warn-surface/, '异常必须仍由卡片整体变色表达')
})
