// 第 104 轮前端契约测试：卡片改删闭环 / 历史记录源文件打印 + scope 落库 /
// 引用来源只列子分类 / 空分类新增字段 / 平滑滚轮回弹 / 多票票号与 P1P2 语义 /
// 重新提取即时状态条 / 重开弹窗清已完成任务 / 库净零残留。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const MGMT = read('./InvoiceManagement.vue')
const HIST = read('./InvoiceHistoryPanel.vue')
const DRAWER = read('./InvoiceCardSettingsDrawer.vue')
const KPI = read('../../components/business/DashboardKpiGroup.vue')
const SFCL = read('../../components/business/StandardFieldConfigList.vue')
const DIALOG = read('./FleetUploadDialog.vue')

/** 去注释后的源码（否定断言必须用它：注释里会解释被删掉的旧实现）。 */
const code = (src: string) => src
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

// ===========================================================================
// 一、卡片改删交互闭环（任务 1）
// ===========================================================================

test('R104-1 卡片操作图标改为「持续悬停 3 秒」才显示，不再一移入就浮现', () => {
  // 组件必须提供悬停达成的 opt-in 阈值（其它模块不传 → 零行为变化）
  assert.match(KPI, /hoverRevealMs\?: number/, 'KPI 卡组必须有悬停显示阈值 prop')
  assert.match(KPI, /hoverRevealMs: 0/, '默认必须是 0（关闭），否则其它模块观感被改')
  // 达成的判定用定时器，不是 CSS :hover
  assert.match(KPI, /hoverTimer/, '必须有悬停计时器')
  assert.match(KPI, /emit\('card-hover-reveal'/, '悬停达成要向上派发事件')
  // 鼠标离开必须清计时器并收起
  assert.match(KPI, /onCardHoverLeave|clearHoverTimer/, '离开必须清理计时器')
  // 旧行为（CSS 一移入就 opacity:1）必须彻底移除
  assert.doesNotMatch(code(KPI), /\.dash-kpi-card:hover \.card-hover-ops\s*\{\s*opacity:\s*1/,
    '不得再用 CSS :hover 直接显示操作组')
})

test('R104-2 编辑态：失焦/回车保存并立即退出，Esc 取消，事件不冒泡', () => {
  // 输入框必须同时绑 blur 与 enter，并带 esc 取消（顺序不限）
  assert.match(MGMT, /@enter="commitCardRename"[\s\S]{0,200}@blur="commitCardRename"/,
    '回车与失焦都必须保存并退出')
  assert.match(MGMT, /@keydown\.esc\.stop="cancelCardRename"/, 'Esc 必须取消改名且阻止冒泡')
  // 名称未变直接退出、不发多余请求
  assert.match(MGMT, /name === card\.label\) return/, '名称未变必须直接退出，不发请求')
  // 编辑态遮罩与图标点击不得冒泡触发切卡
  assert.match(MGMT, /class="card-edit-mask"[^>]*@click\.stop/, '编辑遮罩必须 @click.stop')
  assert.match(MGMT, /class="card-hover-ops"[^>]*@click\.stop/, '操作组必须 @click.stop')
  // 进入编辑态后必须自动聚焦
  assert.match(MGMT, /focusCardRenameInput|nextTick[\s\S]{0,300}\.focus\(\)/, '进入编辑态必须自动聚焦')
})

test('R104-3 删除气泡打开时锁定操作图标区保持挂载（不因 hover 消失而闪退）', () => {
  // 操作组的显示条件必须与「该卡删除气泡是否打开」联动
  // 第 109 轮：删除确认升级为页面级 <t-dialog>，操作组只需在「该卡处于待确认态」
  // 时保持挂载即可（不再需要 deleteCardVisible 参与，弹窗不依附角标）。
  assert.match(MGMT, /deleteCardTarget\?\.key === card\.key/,
    '操作组显示必须与待删除卡片联动')
  // 悬停区容器不得用 v-if 卸载（否则气泡锚点消失）
  assert.doesNotMatch(code(MGMT), /<div v-if="hoverCardKey === card\.key" class="card-hover-ops"/,
    '操作组不得用 v-if 随 hover 卸载')
})

// ===========================================================================
// 二、历史记录：源文件打印 / 高级模式保存 200 / 去异常副文案（任务 2）
// ===========================================================================

test('R104-4 历史记录浮动栏新增「源文件打印」，复用 iframe 预览打印弹窗', () => {
  assert.match(HIST, /data-hist-batch-source-print/, '浮动栏必须有源文件打印按钮锚点')
  assert.match(HIST, /源文件打印/, '按钮文案必须是「源文件打印」')
  // 复用统一打印预览弹窗（PdfSourceViewer / PrintPreviewDialog），不新造壳
  assert.match(HIST, /PrintPreviewDialog/, '必须复用统一打印预览弹窗')
  // 打印内容 = 源文件本身（不是台账清单）
  assert.match(HIST, /printSourceFiles|sourcePrintList|printSource/, '必须有源文件打印实现')
})

test('R104-5 历史记录卡片不再输出「解析失败」副文案，只保留整体变色', () => {
  // historySub 必须恒为空串（异常只靠 cls 变色表达）
  assert.doesNotMatch(code(MGMT), /`\$\{parseFailed\} 份解析失败`/, '不得再拼「份解析失败」副文案')
  assert.doesNotMatch(code(MGMT), /`\$\{extractFailedFiles\} 份提取失败`/, '不得再拼「份提取失败」副文案')
  // 变色语义必须保留
  assert.match(MGMT, /is-warn-surface/, '必须保留卡片整体语义变色')
})

// ===========================================================================
// 三、跨分类引用只列子分类 + 空分类可新增字段（任务 3）
// ===========================================================================

test('R104-6 引用候选只聚合具体子分类，排除父卡片名与无归属残留分类', () => {
  // 必须有显式的「卡片级名字」集合（能耗发票 / 其它票据 / 历史记录）
  assert.match(DRAWER, /CARD_LEVEL_NAMES/, '必须显式排除卡片级名字')
  // 必须按 group_id 判定归属：无 group_id 的历史孤儿桶不得进候选
  assert.match(DRAWER, /group_id/, '引用候选必须按 group_id 归属过滤')
  // 候选必须去重（同名分类可能并存多条历史行）
  assert.match(DRAWER, /Array\.from\(new Set\(names\)\)/, '候选必须去重')
  // 不再直接把 allCats 全量映射成候选
  assert.doesNotMatch(code(DRAWER), /const names = allCats\.value\s*\n\s*\.filter\(\(c: any\) => c\.enabled !== false\)\s*\n\s*\.map\(\(c: any\) => String\(c\.name \|\| ''\)\)\s*\n\s*\.filter\(\(n\) => n && n !== activeGroup\.value\)/,
    '不得再把 allCats 全量直接当候选')
})

test('R104-7 字段列表为空时提供「+ 新增字段」入口，插入可编辑行并自动聚焦', () => {
  // 空态必须有可发现的入口（不再只留一句「暂无字段」）
  assert.match(SFCL, /sfcf-empty-hint/, '空态必须给出「从哪创建」的指引')
  assert.match(DRAWER, /data-ics-add-field/, '设置抽屉必须提供新增字段按钮')
  assert.match(DRAWER, /async function addField|function addField/, '必须有 addField 实现')
  // 新增行默认类型 单行文本、列宽 0
  assert.match(DRAWER, /async function addField[\s\S]{0,900}dataType: 'text'/, '新增字段默认类型必须是单行文本')
  assert.match(DRAWER, /async function addField[\s\S]{0,900}width: 0/, '新增字段默认列宽必须是 0')
  // 新增后必须自动聚焦字段名输入
  assert.match(DRAWER, /focusNewFieldRow/, '新增后必须自动聚焦新行输入框')
})

// ===========================================================================
// 四、平滑滚轮 + 碰壁回弹（任务 4）
// ===========================================================================

test('R104-8 卡片栏滚轮改为平滑滚动（rAF 缓动），不再是瞬时 scrollLeft += delta', () => {
  assert.match(KPI, /scrollTarget|animateTo/, '滚轮必须有平滑目标位')
  assert.match(KPI, /requestAnimationFrame/, '平滑滚动必须用 rAF 缓动')
  // 旧的瞬时累加必须移除
  assert.doesNotMatch(code(KPI), /el\.scrollLeft \+= delta/, '不得再瞬时累加 scrollLeft')
})

test('R104-9 卡片栏与胶囊栏触边回弹，且尊重 prefers-reduced-motion', () => {
  // 卡片栏回弹
  assert.match(KPI, /bounceOffset|BOUNCE_/, '卡片栏必须有回弹位移')
  assert.match(KPI, /prefers-reduced-motion/, '卡片栏必须尊重减少动效偏好')
  // 胶囊栏回弹已存在，但滚动必须平滑化
  assert.match(DRAWER, /bounceOffset/, '胶囊栏必须保留回弹')
  assert.match(DRAWER, /requestAnimationFrame/, '胶囊栏滚轮必须改为平滑滚动')
})

// ===========================================================================
// 五、多票票号与 P1/P2 语义（任务 5）
// ===========================================================================

test('R104-10 发票号码为空时绝不回退文件名（列表与详情同一口径）', () => {
  // 列表单元格：空号必须显示占位，不能拿 fileName 顶上
  assert.doesNotMatch(code(MGMT), /row\.invoiceNo \|\| row\.fileName/,
    '发票号码不得回退文件名（会被误当成真票号）')
  assert.match(MGMT, /row\.invoiceNo \|\| '--'/, '空号必须显示占位符')
})

test('R104-11 分页标改为「完整发票序号」，跨页单票仍只占 1 个序号', () => {
  // 序号来自完整发票在文件内的次序（page 字段），不是物理页码
  assert.match(MGMT, /invoiceOrdinalOf|completeInvoiceNo|ordinalOfRow/, '必须有完整发票序号函数')
  assert.match(MGMT, /pageBadgeOf[\s\S]{0,900}P\$\{ordinal\}/, '分页标必须用完整发票序号生成')
  // 单票文件不挂 P1
  assert.match(MGMT, /count <= 1\) return ''/, '整份文件仅 1 张完整发票时不得挂分页标')
})

// ===========================================================================
// 六、重新提取即时状态条 + 重开弹窗清已完成（任务 6）
// ===========================================================================

test('R104-12 重新提取点击瞬间即写入共享进度源，状态条 <=200ms 亮起', () => {
  // handleReExtract 必须在第一个 await 之前就写入进度
  assert.match(MGMT, /handleReExtract[\s\S]{0,900}uploadProgress\.value = /,
    '重新提取必须立刻写 uploadProgress，不能先清空等轮询')
  // 不再有「先清空进度」的反向操作
  assert.doesNotMatch(code(MGMT), /extractBusy\.value = true\s*\n\s*uploadProgress\.value = \[\]/,
    '不得先清空进度再等轮询（状态条会空窗数秒）')
})

test('R104-13 重开上传弹窗清除全部终态任务（含 success/failed/duplicate/recovered）', () => {
  // 终态判定必须是「非在途」，而不是只匹配某几个枚举
  assert.match(DIALOG, /const inFlight = \(t: UpTask\)/, '必须有在途判定函数')
  assert.match(DIALOG, /tasks\.value\.filter\(inFlight\)/, '重开时必须只保留在途任务')
  // watch visible 为 true 时必须清理
  assert.match(DIALOG, /watch\(\(\) => props\.visible,[\s\S]{0,700}clearFinishedTasks\(\)/,
    'watch visible 打开时必须清理终态任务')
  // 关闭侧也要清一次（双保险，任何关闭路径都不漏）
  assert.match(DIALOG, /function onClose\(\)[\s\S]{0,400}clearFinishedTasks\(\)/,
    '关闭时也必须清理终态任务')
})

// ===========================================================================
// 七、E2E 防污染（任务 7）
// ===========================================================================

test('R104-14 高危写操作脚本必须 try/finally 清理测试数据', () => {
  // 测试文件在 frontend/src/views/dailyAffairs/，脚本在仓库根 scripts/pw/ → 上溯 4 层。
  const script = read('../../../../scripts/pw/d104.mjs')
  assert.match(script, /try\s*\{/, 'd104 必须有 try 块')
  assert.match(script, /finally\s*\{/, 'd104 必须有 finally 清理块')
  assert.match(script, /cleanup/i, 'finally 里必须有清理函数调用')
})
