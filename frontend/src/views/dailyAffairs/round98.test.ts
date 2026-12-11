/**
 * 第 98 轮单测：发票管理动态配置架构 + 可逆内置 + Demo 反向同步。
 *
 * 六组契约：
 *  ① 卡片数据层：后端行 → 前端卡片（历史记录 key 归一、兜底四卡、计数口径）；
 *  ② 一卡一设：抽屉标题随卡片名、无「必填」列、开关默认关闭、胶囊与方块标签 1:1；
 *  ③ 可逆内置：⋮ 菜单第三项在「内置 / 取消内置」之间流转，删除项随之置灰；
 *  ④ 动态卡片交互：悬停 3 秒新增、长按 3 秒改名/删除、删除走 CompactConfirm；
 *  ⑤ 胶囊分组：末尾 + 新增、双击重命名、非末组且空分组可删；
 *  ⑥ Demo 反向同步：必填列移除 + 内置菜单 + 明细表对齐「项目明细」风格。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const CARDS = read('./invoiceCards.ts')
const INV = read('./InvoiceManagement.vue')
const DRAWER = read('./InvoiceCardSettingsDrawer.vue')
const SFCL = read('../../components/business/StandardFieldConfigList.vue')
const KPI = read('../../components/business/DashboardKpiGroup.vue')
const PANEL = read('./FleetCertPanel.vue')
const DEMO = read('./StandardMidplatformDemo.vue')
const LINES = read('./demo/DemoDetailLines.vue')
const GO_CARDS = read('../../../../internal/handler/invoice_cards.go')
const GO_ROUTES = read('../../../../internal/router/routes_knowledge.go')

// ---------------------------------------------------------------------------
// ① 卡片数据层

test('R98-1 卡片数据层：历史记录 key 归一成 history，id 保留后端原值', () => {
  assert.match(CARDS, /export const HISTORY_CARD_KEY = 'history'/)
  assert.match(CARDS, /key: system \? HISTORY_CARD_KEY : id,/)
  assert.match(CARDS, /id,/)
  // 兜底四卡：接口不可用时页面不空白
  assert.match(CARDS, /export function fallbackCards\(\)/)
  assert.match(CARDS, /name: '能耗发票'/)
  assert.match(CARDS, /name: '历史记录', builtin: true, system: true/)
  // 顺序由后端 sort_order 决定，前端不排序
  assert.doesNotMatch(CARDS, /\.sort\(/)
})

test('R98-2 卡片计数与反查：有胶囊求和，无胶囊取自身', () => {
  assert.match(CARDS, /export function cardCountOfCards/)
  assert.match(CARDS, /if \(!card\.tabs\.length\) return Math\.max\(0, countOf\(card\.label\)\)/)
  assert.match(CARDS, /export function cardKeyOfCategoryIn/)
  assert.match(CARDS, /export function defaultCategoryOfCards/)
  assert.match(CARDS, /export function categoryNamesOfCards/)
  // 并发去重：一次拉取，多组件共享
  assert.match(CARDS, /let inflight: Promise<InvoiceCard\[\]> \| null = null/)
  assert.match(CARDS, /if \(inflight\) return inflight/)
})

test('R98-3 后端卡片 CRUD：四张内置卡 + 胶囊=分类 + 记录数聚合', () => {
  for (const id of ['invoice-card-energy', 'invoice-card-toll', 'invoice-card-misc', 'invoice-card-history']) {
    assert.ok(GO_CARDS.includes(id), `缺少内置卡片 ${id}`)
  }
  // 迁移幂等：只在 group_id 为空时写入归属
  assert.match(GO_CARDS, /\(group_id IS NULL OR group_id = ''\)/)
  assert.match(GO_CARDS, /func \(h \*FleetHandler\) DaMigrateInvoiceCards98/)
  // 删除守卫：任一分类有记录即 409
  assert.match(GO_CARDS, /total \+= n/)
  // 第 102 轮：拦截文案带上具体条数，用户知道「还差多少」
  assert.match(GO_CARDS, /该卡片下仍有 %d 条记录，请先清空记录后再删除/)
  // 第 102 轮：内置业务卡允许改名/删除（需求：除历史记录外均可），
  // 唯一永久锁定的是历史记录卡。
  assert.match(GO_CARDS, /"历史记录卡片不可改名"/)
  assert.match(GO_CARDS, /"历史记录卡片不可删除"/)
  assert.doesNotMatch(GO_CARDS, /"内置卡片不可改名"/)
  assert.doesNotMatch(GO_CARDS, /"内置卡片不可删除"/)
  // 新建卡必须同步建 1 个初始分组（否则有卡无标签）
  assert.match(GO_CARDS, /tx\.Create\(&grp\)/)
  assert.match(GO_CARDS, /return tx\.Create\(&cat\)/)
  // 路由已注册
  for (const p of ['/invoice-cards', '/invoice-cards/:id']) {
    assert.ok(GO_ROUTES.includes(p), `路由缺少 ${p}`)
  }
})

// ---------------------------------------------------------------------------
// ② 一卡一设抽屉

test('R98-4 抽屉标题 = `{卡片名}设置`，内容区由 #content 接管', () => {
  assert.match(DRAWER, /:title="`\$\{cardLabel\}设置`"/)
  assert.match(DRAWER, /<template #content>/)
  assert.match(DRAWER, /data-invoice-card-settings/)
  // 页面按当前激活卡片传入（不是共用「发票设置」）
  assert.match(INV, /<InvoiceCardSettingsDrawer[^>]*:card="settingsCard"/)
  assert.match(INV, /:active-category="settingsCategory"/)
  // 旧共用抽屉彻底退场
  assert.doesNotMatch(INV, /<StandardSettingDrawer[^>]*invoiceSettingsVisible/)
})

test('R98-5 抽屉不渲染「必填」列，表头顺序为 字段名/数据类型/列宽/表头/字段/操作', () => {
  const head = SFCL.slice(SFCL.indexOf('sfcf-head'), SFCL.indexOf('sfcf-list'))
  assert.doesNotMatch(head, /必填/)
  // 第 101 轮文案精简：默认表头→表头、启用字段→字段
  const order = ['字段名', '数据类型', '列宽(px)', '>表头<', '>字段<', '操作']
    .map((t) => head.indexOf(t))
  assert.ok(order.every((i) => i >= 0), '表头六列必须齐全')
  assert.deepEqual([...order].sort((a, b) => a - b), order, '表头顺序必须与需求一致')
  assert.doesNotMatch(SFCL, /showRequired/, 'showRequired 已删除')
})

test('R98-6 同排右侧「提取规则 / 高级模式」开关，每次打开默认关闭', () => {
  // 第 100 轮：两开关移入独立的模式控制栏（顶部第一层），不再与胶囊同排。
  assert.match(DRAWER, /class="ics-modebar"/, '必须有独立的模式控制栏')
  assert.match(DRAWER, /<span class="ics-switch-label">提取规则<\/span>/)
  assert.match(DRAWER, /<span class="ics-switch-label ics-switch-label--gap">高级模式<\/span>/)
  // 打开时归位关闭
  assert.match(DRAWER, /extractMode\.value = false/)
  assert.match(DRAWER, /advancedMode\.value = false/)
  // 高级模式含双变量模板
  assert.match(DRAWER, /PROMPT_SLOTS/)
  assert.match(DRAWER, /\{\{fields_schema\}\}/)
  assert.match(DRAWER, /\{\{document_text\}\}/)
})

test('R98-7 打开自动聚焦当前子标签对应胶囊', () => {
  assert.match(DRAWER, /const want = String\(props\.activeCategory \|\| ''\)\.trim\(\)/)
  assert.match(DRAWER, /groups\.value\.some\(\(g\) => g\.name === want\)/)
  assert.match(DRAWER, /:data-ics-group="g\.name"/)
  // 第 115 轮：class 绑定由单行对象改为多行对象（新增 is-dragging / is-drop-target
  // 两个拖拽态类），断言随之放宽为「active 键仍由 activeGroup 决定」。
  assert.match(DRAWER, /active: g\.name === activeGroup/)
})

// ---------------------------------------------------------------------------
// ③ 可逆内置

test('R98-8 ⋮ 菜单：复制 → 删除 → 内置/取消内置（完全可逆）', () => {
  const menu = SFCL.slice(SFCL.indexOf('function defaultMenu'), SFCL.indexOf('function ruleOf'))
  const copy = menu.indexOf("content: '复制'")
  const del = menu.indexOf("content: '删除'")
  // 第 100 轮：文案由「内置」改为「设为内置」（已内置仍显示「取消内置」）
  const builtin = menu.indexOf("row.builtinToggle ? '取消内置' : '设为内置'")
  assert.ok(copy > 0 && del > copy && builtin > del, '菜单顺序必须是 复制 → 删除 → 设为内置')
  assert.match(menu, /value: row\.builtinToggle \? 'unset-builtin' : 'set-builtin'/)
  assert.match(menu, /prefixIcon: \(\) => h\(LockOnIcon/)
})

test('R98-9 内置态：名称/类型灰显只读，删除置灰；取消内置后恢复', () => {
  assert.match(SFCL, /function identityLocked\(row: StandardFieldRow\): boolean \{/)
  assert.match(SFCL, /return !!row\.locked \|\| !!row\.builtinToggle/)
  assert.match(SFCL, /:disabled="identityLocked\(row\)"/)
  // 可删判定收口到 deletableOf：内置态（builtinToggle）与系统锁（locked）都置灰
  assert.match(SFCL, /function deletableOf\(row: StandardFieldRow\): boolean \{/)
  assert.match(SFCL, /return !identityLocked\(row\) && row\.deletable !== false/)
  // 面板承接：菜单项与删除守卫都读 builtin
  assert.match(PANEL, /fd\.builtin = value === 'set-builtin'/)
  assert.match(PANEL, /const builtinNow = !!fd\?\.builtin && !hardLocked/)
  assert.match(PANEL, /builtinToggle: userBuiltin,/)
  assert.match(PANEL, /deletable: !hardBuiltin && !locked && !userBuiltin && !used,/)
})

// ---------------------------------------------------------------------------
// ④ 动态卡片交互

test('R98-10 添加卡片可内联输入落库；失焦/回车保存（第 102 轮改为触发条展开）', () => {
  // 第 102 轮：触发条常驻（36px），输入态在展开后的 220×96 卡内。
  assert.match(INV, /class="card-add-slot"/, '触发条必须常驻渲染（窄形态）')
  assert.match(INV, /data-card-add-slot/)
  assert.match(INV, /data-card-add-input/)
  assert.match(INV, /@enter="commitAddCard" @blur="commitAddCard"/)
  assert.match(INV, /await createInvoiceCard\(\{ name \}\)/)
  // Esc 取消
  assert.match(INV, /@keydown\.esc="cancelAddCard"/, 'Esc 必须能取消新增')
})

test('R98-11 编辑态：行内改名 + 右上角删除（CompactConfirm）；长按为兼容入口', () => {
  assert.match(INV, /:long-press-ms="3000"/)
  assert.match(INV, /@card-long-press="onCardLongPress"/)
  // 第 102 轮：仅历史记录卡（system）不响应长按/改名/删除
  assert.match(INV, /if \(!target \|\| target\.system\) return/, '历史记录卡不响应长按')
  assert.match(INV, /data-card-rename-input/)
  assert.match(INV, /@enter="commitCardRename" @blur="commitCardRename"/)
  assert.match(INV, /data-card-delete/)
  // 第 109 轮：卡片删除改用**页面级 t-dialog**（不再在悬停角标上挂 Popper 气泡）
  assert.ok(INV.includes('data-card-delete-dialog'), '必须有页面级删除确认弹窗')
  assert.ok(INV.includes('data-card-delete-confirm'), '弹窗必须有确认删除按钮')
  assert.ok(INV.includes('@click="doDeleteCard"'), '确认按钮必须调用删除')
  assert.match(INV, /await deleteInvoiceCard\(target\.key\)/)
  // 第 99 轮：新增悬浮改名入口
  assert.match(INV, /data-card-rename-btn/)
  assert.match(INV, /function startRenameCard\(/)
  // KPI 组件：pointerdown 计时 + 达成后吞掉 click
  assert.match(KPI, /longPressMs\?: number/)
  assert.match(KPI, /emit\('card-long-press', card\)/)
  assert.match(KPI, /if \(longPressFired\) \{ longPressFired = false; return \}/)
  // 手抖容差
  assert.match(KPI, /if \(dx > 6 \|\| dy > 6\) clearLongPress\(\)/)
})

// ---------------------------------------------------------------------------
// ⑤ 胶囊分组

test('R98-12 胶囊：末尾 + 新增、双击重命名、非末组且空分组可删', () => {
  assert.match(DRAWER, /data-ics-add-group/)
  assert.match(DRAWER, /@dblclick\.stop="startRename\(g\)"/)
  assert.match(DRAWER, /function canDeleteGroup\(g: GroupDef\): boolean \{/)
  assert.match(DRAWER, /return groups\.value\.length > 1 && Number\(g\.recordCount \|\| 0\) === 0/)
  assert.match(DRAWER, /groups\.value\.length <= 1/)
  // 第 106 轮：删除分组的气泡改为**内联在每个胶囊的 × 上**（受控 visible
  // 按分组名精确匹配），不再用组件根部游离的 0×0 空锚点 —— 那个锚点让
  // Popper 飘到页面左下角，气泡一闪而逝。
  assert.match(DRAWER, /<CompactConfirm v-if="canDeleteGroup\(g\)" manual/,
    '删除确认必须内联在胶囊的 × 上')
  assert.match(DRAWER, /:visible="deleteGroupName === g\.name"/,
    '受控 visible 必须按分组名精确匹配（多个 × 不同开）')
  // 否定断言必须用去注释源码：注释里会写明「已删除 ics-confirm-anchor」这件事
  const drawerCode = DRAWER
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
  assert.doesNotMatch(drawerCode, /ics-confirm-anchor/,
    '不得再用游离空锚点（样式与模板都不得残留）')
  // 新增/改名/删除都通知页面刷新方块标签
  assert.equal((DRAWER.match(/emit\('cards-changed'\)/g) || []).length >= 3, true, '三处变更都必须通知页面')
})

test('R98-13 方块标签与胶囊 1:1：同一份卡片 tabs 驱动两处渲染', () => {
  // 页面方块标签读 subTabOptions（= 当前卡片 tabs）
  assert.match(INV, /const subTabOptions = computed<string\[\]>\(\(\) => \{/)
  assert.match(INV, /return c\?\.tabs \|\| \[\]/)
  assert.match(INV, /v-for="t in subTabOptions"/)
  // 抽屉胶囊读同一份 props.card.tabs（按顺序取分类行，天然去重）
  assert.match(DRAWER, /const tabNames = props\.card\?\.tabs \|\| \[\]/)
  assert.match(DRAWER, /for \(const n of tabNames\) \{/)
})

// ---------------------------------------------------------------------------
// ⑥ Demo 反向同步

test('R98-14 Demo：移除必填开关、支持内置/取消内置', () => {
  assert.doesNotMatch(DEMO, /show-required/)
  assert.doesNotMatch(DEMO, /@required-change/)
  assert.match(DEMO, /value === 'set-builtin' \|\| value === 'unset-builtin'/)
  assert.match(DEMO, /f\.builtin = value === 'set-builtin'/)
  assert.match(DEMO, /builtinToggle: !!f\.builtin/)
  assert.match(DEMO, /deletable: !f\.locked && !f\.builtin/)
})

test('R98-15 Demo 明细表：绿色竖条标题 + 细横线紧凑列 + 底部合计行', () => {
  assert.match(LINES, /\.demo-lines-title::before/)
  assert.match(LINES, /width: 4px;[\s\S]{0,80}height: 14px;[\s\S]{0,80}border-radius: 2px;/)
  assert.match(LINES, /border-collapse: collapse;/)
  assert.match(LINES, /border-bottom: 1px solid var\(--td-component-stroke\);/)
  assert.match(LINES, /<tfoot>[\s\S]{0,200}demo-lines-total-row/)
  // 计算契约不变（合计只在用户动作后回传）
  assert.match(LINES, /function commit\(next: DetailLine\[\]\) \{/)
  assert.match(LINES, /lineSubtotal\(line\.qty, line\.price\)/)
})
