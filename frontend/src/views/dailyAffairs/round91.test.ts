/**
 * 第 91 轮单测：全站删底部新增行 / 开关防拉伸 / Demo 设置新架构 / 列宽实时预览 /
 * 默认升序 / 合计对齐 / 附件网格列数。
 *
 * 断言分两层：
 *   ① **纯函数**（可精确断言输入输出）：sortRowsForList、formColumnsOf、buildExtractPrompt、
 *      splitFieldSections、nextCopyFieldName；
 *   ② **静态契约**：共享组件不再有新增行与锁图标、菜单项图标 + 置灰、Demo 的胶囊来自
 *      子分类、列宽读草稿、合计给 foot 渲染 —— 这些是「样式正确但逻辑走错」的高发区，
 *      类型检查与 lint 都抓不到。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { sortRowsForList, DEFAULT_SORT_KEY } from './demo/demoList'
import { formColumnsOf, attachmentColumnsOf } from './demo/demoLayout'
import {
  buildExtractPrompt, splitFieldSections, nextCopyFieldName, DATA_TYPE_LABEL,
} from './demo/demoSettings'
import { budgetColumnWidths } from './demo/columnBudget'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const DEMO = read('./StandardMidplatformDemo.vue')
const SFCL = read('../../components/business/StandardFieldConfigList.vue')
const PANEL = read('./FleetCertPanel.vue')
const PICKER = read('./SourceFieldPicker.vue')

// ---------------------------------------------------------------------------
// ① 全站字段设置：删底部新增行 + 去锁图标 + 菜单图标化
// ---------------------------------------------------------------------------
test('共享字段列表：底部「新增字段名 + 添加」行彻底删除', () => {
  assert.doesNotMatch(SFCL, /sfcf-add/, '不得残留新增行容器样式')
  assert.doesNotMatch(SFCL, /新增字段名/, '不得残留占位文案')
  assert.doesNotMatch(SFCL, /commitAdd/, '不得残留提交函数')
  assert.doesNotMatch(SFCL, /showAdd|addPlaceholder|addLabel/, '相关 props 一并删除')
  assert.doesNotMatch(SFCL, /\(e: 'add', name: string\)/, 'add 事件一并删除')
  // 车队（人事/能耗/发票共用）也不得再传新增入口
  assert.doesNotMatch(PANEL, /:show-add=|add-placeholder="新增字段名"/)
})

test('共享字段列表：内置字段不再画锁图标，删除项改为置灰', () => {
  const opStart = SFCL.indexOf('<div class="sfcf-op">')
  assert.ok(opStart > 0, '操作列必须存在')
  const opBlock = SFCL.slice(opStart, SFCL.indexOf('</div>', SFCL.indexOf('</t-popconfirm>', opStart)))
  assert.doesNotMatch(opBlock, /lock-on|sfcf-used/, '操作列不得再渲染锁图标')
  // 默认菜单：图标 + 2 字文案，删除按 deletable 置灰
  assert.match(SFCL, /content: '复制', value: 'copy', prefixIcon:/)
  // 第 92 轮：禁用时不挂 error 主题（否则渲染成淡红），改为条件展开 + 全局禁用灰
  assert.match(SFCL, /content: '删除',[\s\S]{0,220}\.\.\.\(deletable \? \{ theme: 'error' \} : \{\}\)[\s\S]{0,80}disabled: !deletable/)
  // 第 98 轮：可删判定收口到 deletableOf（内置态也置灰），菜单仍按 deletable 置灰
  assert.match(SFCL, /function deletableOf\(row: StandardFieldRow\): boolean \{/)
  assert.match(SFCL, /return !identityLocked\(row\) && row\.deletable !== false/)
})

test('车队面板：菜单前两项固定（复制/删除），第 98 轮追加第三项内置', () => {
  assert.match(PANEL, /const opts: any\[\] = \[\s*\r?\n\s*\{ content: '复制', value: 'copy', prefixIcon:/)
  assert.match(PANEL, /disabled: !deletable/)
  // 内置项只在非硬锁字段上追加（不推翻「固定两项 + 置灰」的既有口径）
  assert.match(PANEL, /if \(!hardLocked\) \{\s*\r?\n\s*opts\.push\(\{/)
  assert.doesNotMatch(PANEL, /if \(deletable\) \{\s*\r?\n\s*opts\.push/)
  // 字段名输入框内的锁标也已退场
  assert.doesNotMatch(PANEL, /fc-name-lock/)
})

// ---------------------------------------------------------------------------
// ② 开关防拉伸：定宽壳 + 本体 width:auto
// ---------------------------------------------------------------------------
test('开关两列：定宽壳居中，开关本体不参与拉伸，规则列开合不影响宽度', () => {
  // 第 98 轮：必填列移除后只剩「默认表头 / 启用字段」两个开关
  assert.equal((SFCL.match(/class="sfcf-swcell"/g) || []).length, 2, '两个开关都必须有定宽壳')
  assert.match(SFCL, /\.sfcf-swcell \{[\s\S]{0,160}justify-content: center;/)
  assert.match(SFCL, /\.sfcf-sw \{[\s\S]{0,140}flex: 0 0 auto;[\s\S]{0,80}max-width: 44px;/)
  // 开启规则列只增加列，不改开关列宽定义
  // 第 101 轮：开规则列时隐藏 列宽/表头/字段 三列 → 5 列网格，
  // 正则列 minmax(160px, 2.4fr) 吃满省出的空间。
  const ruleGrid = SFCL.slice(SFCL.indexOf('&.has-rule {'))
  assert.match(ruleGrid, /grid-template-columns: 24px minmax\(92px, 1fr\) 96px minmax\(160px, 2\.4fr\) 56px;/,
    '开规则列时 5 列网格：24+96+56 固定 + 名称/正则两列弹性')
})

// ---------------------------------------------------------------------------
// ③ Demo 设置抽屉：胶囊来自子分类 + 纵向基础/扩展分区
// ---------------------------------------------------------------------------
test('设置抽屉：胶囊是卡片的子分类标签，不再是「基础字段 / 扩展字段」', () => {
  // 第 95 轮：子分类定义扩为 SUB_DEFS（表单/单据/票据各自一套，历史记录无胶囊）
  assert.match(DEMO, /const SUB_DEFS: Record<CardKey, Array<\{ key: SubKey; label: string \}>> = \{/, '子分类文案必须集中定义')
  assert.match(DEMO, /form: \[\{ key: 'active', label: '在用记录' \}, \{ key: 'archived', label: '归档记录' \}\]/)
  assert.match(DEMO, /doc: \[\{ key: 'active', label: '有效单据' \}, \{ key: 'archived', label: '历史单据' \}\]/)
  // 胶囊渲染自 settingsTabs（子分类 + 可选高级），不再有 base/ext 胶囊
  assert.match(DEMO, /v-for="g in settingsTabs"/)
  assert.doesNotMatch(DEMO, /label: '基础字段', count:/, '基础/扩展不得再作为顶层胶囊')
  // 每个子分类一套独立字段与草稿
  assert.match(DEMO, /const settingsDrafts = ref<Record<string, DemoField\[\]>>/)
  assert.match(DEMO, /for \(const k of ALL_KEYS\) \{/, '字段副本按「卡片:子分类」状态槽构建')
})

test('设置抽屉：基础字段与扩展字段改为纵向分区小标题', () => {
  const sections = splitFieldSections([
    { name: '名称', group: 'base' },
    { name: '负责人', group: 'ext' },
    { name: '编号', group: 'base' },
  ])
  assert.deepEqual(sections.map((s) => s.label), ['基础字段', '扩展字段'])
  assert.deepEqual(sections[0].fields.map((f) => f.name), ['名称', '编号'], '保持原顺序')
  assert.deepEqual(sections[1].fields.map((f) => f.name), ['负责人'])
  // Demo 用 header 行渲染小标题
  assert.match(DEMO, /kind: 'header'/)
  assert.match(DEMO, /origin: 'section'/)
  assert.match(DEMO, /\.sfcf-origin--section/)
})

test('设置抽屉：工具栏同行 —— 左胶囊、右两个开关，且每次打开归位关闭', () => {
  const barStart = DEMO.indexOf('class="demo-settings-toolbar"')
  const bar = DEMO.slice(barStart, DEMO.indexOf('<StandardFieldConfigList', barStart))
  assert.match(bar, /class="demo-groups"/, '胶囊在工具栏内')
  assert.match(bar, /class="demo-settings-switches"/, '两个开关在工具栏内')
  assert.match(bar, />提取规则</, '文案精简为「提取规则」')
  assert.doesNotMatch(bar, /提取规则列/, '不得再出现「提取规则列」')
  assert.match(DEMO, /extractMode\.value = false\s*\r?\n\s*advancedMode\.value = false/, '打开抽屉必须归位关闭')
})

test('高级模式：自动聚焦 + 动态 Prompt + 隐藏引用搜索', () => {
  // 打开高级 → 追加「高级」胶囊并把分组切过去
  assert.match(DEMO, /if \(advancedMode\.value\) tabs\.push\(\{ key: 'advanced', label: '高级', count: 1 \}\)/)
  assert.match(DEMO, /watch\(advancedMode, \(on\) => \{\s*\r?\n\s*if \(on\) \{/)
  assert.match(DEMO, /settingsGroup\.value = 'advanced'/, '开启后焦点切到高级')
  // 关闭时若停在高级，回到首个（进入时的）子分类
  assert.match(DEMO, /if \(settingsGroup\.value === 'advanced'\) settingsGroup\.value = advancedSub\.value/)
  // Prompt 依据当前子分类真实字段 + 规则生成
  assert.match(DEMO, /settingsPrompts\.value\[advancedSub\.value\] = buildPromptFor\(advancedSub\.value\)/)
  // 高级分组下隐藏引用搜索
  assert.match(DEMO, /v-if="settingsGroup !== 'advanced'" class="demo-ref-search"/)
  // 多余的 AI 提示文案已删除
  assert.doesNotMatch(DEMO, /与「提取规则列」互补/)
  // 引用搜索上方的静态标题已删除
  assert.doesNotMatch(DEMO, /搜索并引用模块内其它列表字段</)
})

// ---------------------------------------------------------------------------
// ④ 动态 Prompt 生成（纯函数）
// ---------------------------------------------------------------------------
test('Prompt：只写启用字段，带类型 / 必填 / 兜底正则', () => {
  const text = buildExtractPrompt({
    scopeLabel: '有效单据',
    fields: [
      { name: '名称', label: '名称', dataType: 'text', enabled: true, required: true },
      { name: '编号', label: '编号', dataType: 'text', enabled: true },
      { name: '金额', label: '金额', dataType: 'amount', enabled: true },
      { name: '备注', label: '备注', dataType: 'textarea', enabled: false },
    ],
    rules: { 编号: '\\b[A-Z]{2}-\\d{4}-\\d{3}\\b' },
  })
  assert.match(text, /「有效单据」/, '必须点明当前子分类')
  assert.match(text, /1\. 名称（单行文本，必填）/)
  assert.match(text, /2\. 编号（单行文本，兜底正则 \\b\[A-Z\]\{2\}-\\d\{4\}-\\d\{3\}\\b）/)
  assert.match(text, /3\. 金额（金额）/)
  assert.doesNotMatch(text, /备注/, '禁用字段不得进入 Prompt')
  assert.doesNotMatch(text, /text\)|amount\)/, '类型必须写中文而非内部标识')
})

test('Prompt：无启用字段时返回空串，不编造假内容', () => {
  assert.equal(buildExtractPrompt({ scopeLabel: '在用记录', fields: [] }), '')
  assert.equal(buildExtractPrompt({
    scopeLabel: '在用记录',
    fields: [{ name: '名称', label: '名称', dataType: 'text', enabled: false }],
  }), '')
  // 类型字典覆盖 Demo 支持的全部类型
  for (const t of ['text', 'textarea', 'number', 'amount', 'date', 'datetime', 'month', 'status', 'attachment']) {
    assert.ok(DATA_TYPE_LABEL[t], `缺少 ${t} 的中文名`)
  }
})

test('复制字段命名：-副本 / -副本2 递增，绝不重名', () => {
  assert.equal(nextCopyFieldName('名称', ['名称']), '名称-副本')
  assert.equal(nextCopyFieldName('名称', ['名称', '名称-副本']), '名称-副本2')
  assert.equal(nextCopyFieldName('名称', ['名称', '名称-副本', '名称-副本2']), '名称-副本3')
  // 复制默认 width = 0（自适应）
  assert.match(DEMO, /label: `\$\{src\.label\}副本`, width: 0, refSource: undefined/)
})

// ---------------------------------------------------------------------------
// ⑤ 列宽实时预览 / 取消回滚
// ---------------------------------------------------------------------------
test('列宽预览：设置抽屉打开时读草稿宽，关闭即回滚（无需快照）', () => {
  assert.match(DEMO, /function widthOfField\(f: DemoField\): number \{/)
  assert.match(DEMO, /if \(settingsVisible\.value\) \{[\s\S]{0,160}settingsDrafts\.value\[subView\.value\]/)
  // 预算输入取的是 widthOfField，因此改草稿即改列表
  assert.match(DEMO, /width: widthOfField\(f\),/)
  // 没有任何「保存前写回已保存配置」的旁路（否则取消无法回滚）
  assert.doesNotMatch(DEMO, /onWidthChange[\s\S]{0,200}fieldsByState\.value\[/)
})

test('列宽预算：手动 260 严格锁定；改回 0 恢复自适应', () => {
  const cols = [
    { key: '名称', label: '名称', width: 260, values: ['张伟'] },
    { key: '编号', label: '编号', width: 0, values: ['YG-2026-001'] },
  ]
  const plan = budgetColumnWidths(cols, 800)
  assert.equal(plan.find((p) => p.key === '名称')?.width, 260, '手动列宽不得被压缩或拉伸')
  const auto = plan.find((p) => p.key === '编号')
  assert.ok(auto && auto.width > 100 && !auto.fixed, 'width=0 走自适应')
  // 改回 0 后不再是固定列
  const back = budgetColumnWidths([{ key: '名称', label: '名称', width: 0, values: ['张伟'] }], 800)
  assert.equal(back[0].fixed, false)
})

// ---------------------------------------------------------------------------
// ⑥ 合计对齐 + 默认升序
// ---------------------------------------------------------------------------
test('合计行：数值列自带 foot 渲染，与数据列同向右对齐', () => {
  // TDesign 的 align 只作用 th/td，表尾 td 拿不到对齐类 → 必须显式给 foot
  assert.match(DEMO, /const foot = numeric\s*\r?\n?\s*\? \(h: any\) => h\('div', \{ class: 'demo-foot-num' \}, footTextOf\(f\)\)/)
  assert.match(DEMO, /align: numeric \? 'right' : 'left'/)
  assert.match(DEMO, /\.demo-foot-num\) \{ display: block; text-align: right; \}/)
  // 金额合计与 body 同源格式化
  // 第 96 轮：发票有三列金额（金额 / 税额 / 价税合计），合计出口改为 SUM_KEYS + sumOf
  assert.match(DEMO, /const SUM_KEYS = \['金额', '税额', '价税合计'\] as const/)
  assert.match(DEMO, /return \(SUM_KEYS as readonly string\[\]\)\.includes\(f\.name\)/)
})

test('默认升序：按编号升序，同值用日期做二级键', () => {
  const rows = [
    { 编号: 'YG-2026-012', 日期: '2026-11-22' },
    { 编号: 'YG-2026-001', 日期: '2026-11-02' },
    { 编号: 'YG-2026-003', 日期: '2026-11-05' },
  ]
  const sorted = sortRowsForList(rows, DEFAULT_SORT_KEY, 'asc')
  assert.deepEqual(sorted.map((r) => r.编号), ['YG-2026-001', 'YG-2026-003', 'YG-2026-012'])
  assert.equal(rows[0].编号, 'YG-2026-012', '不得原地修改入参')
  // 同值（同日期）时按编号升序
  const same = sortRowsForList([
    { 编号: 'B', 日期: '2026-11-02' },
    { 编号: 'A', 日期: '2026-11-02' },
  ])
  assert.deepEqual(same.map((r) => r.编号), ['A', 'B'])
  // 降序
  assert.deepEqual(sortRowsForList(rows, '日期', 'desc').map((r) => r.编号)[0], 'YG-2026-012')
  // 空值沉底（按主键编号判空）
  const withEmpty = sortRowsForList([{ 编号: '', 日期: '2026-01-01' }, { 编号: 'B', 日期: '2026-01-02' }])
  assert.equal(withEmpty[0].编号, 'B')
  // Demo 默认口径
  assert.match(DEMO, /const sortKey = ref\(DEFAULT_SORT_KEY\)/)
  assert.match(DEMO, /return sortRowsForList\(hit, sortKey\.value, sortOrder\.value\)/)
  assert.match(DEMO, /const sortKey = ref\(DEFAULT_SORT_KEY\)/, '默认键必须来自 demoList')
})

// ---------------------------------------------------------------------------
// ⑦ 编辑抽屉：2/3/1 列 + 附件网格联动
// ---------------------------------------------------------------------------
test('列数映射：常规 2 列、宽屏 3 列、预览展开强制 1 列', () => {
  assert.equal(formColumnsOf(760, false), 2)
  assert.equal(formColumnsOf(680, false), 2)
  assert.equal(formColumnsOf(1020, false), 3)
  assert.equal(formColumnsOf(1180, false), 3)
  assert.equal(formColumnsOf(1180, true), 1, '预览展开时右侧只剩半宽，必须单列')
  assert.equal(formColumnsOf(480, false), 1)
  assert.equal(formColumnsOf(0, false), 2, '未测量时按常规双列，避免首帧跳成单列')
  // 附件网格列数严格等于表单列数
  assert.equal(attachmentColumnsOf(1), 1)
  assert.equal(attachmentColumnsOf(2), 2)
  assert.equal(attachmentColumnsOf(3), 3)
})

test('Demo 编辑抽屉：两段绿竖条分区 + 附件网格 + 纯图标操作', () => {
  assert.match(DEMO, /section-title="基础信息"/)
  assert.match(DEMO, /section-title="扩展信息"/)
  assert.match(DEMO, /:two-column="formCols > 1"/)
  // 3 列只在 Demo 作用域覆盖，不动生产 StandardDetailForm
  assert.match(DEMO, /\.demo-form-wrap\[data-cols='3'\] :deep\(\.sdf-grid\)/)
  // 附件网格列数随表单列数
  assert.match(DEMO, /:class="`is-cols-\$\{attachCols\}`"/)
  assert.match(DEMO, /\.demo-attach\.is-cols-3 \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); column-gap: 108px; \}/)
  // 纯图标：预览/删除按钮不出现文字
  const attachStart = DEMO.indexOf('data-demo-attach-field')
  const attachBlock = DEMO.slice(attachStart, DEMO.indexOf('data-demo-form-ext', attachStart))
  assert.doesNotMatch(attachBlock, />预览</, '附件操作不得出现「预览」文字')
  assert.doesNotMatch(attachBlock, />删除</, '附件操作不得出现「删除」文字')
  assert.match(attachBlock, /content="预览"/, '图标按钮必须有 Tooltip 说明')
  assert.match(attachBlock, /name="browse"/)
  assert.match(attachBlock, /name="delete"/)
})

test('编辑抽屉：ResizeObserver 实测宽度并在分栏切换后重绑', () => {
  assert.match(DEMO, /new ResizeObserver\(\(\) => \{ formWidth\.value = formWrapEl\.value\?\.clientWidth \|\| 0 \}\)/)
  assert.match(DEMO, /watch\(previewOpen, async \(\) => \{[\s\S]{0,160}bindFormRo\(\)/)
  assert.match(DEMO, /watch\(recordVisible, async \(v\) => \{/)
})

// ---------------------------------------------------------------------------
// ⑧ 源文件预览 iframe + 气泡统一
// ---------------------------------------------------------------------------
test('源文件预览：iframe 加载真实 PDF，缩放交给浏览器原生工具栏', () => {
  // 第 92 轮：演示文档换成真实两页 PDF（public/demo-sample.pdf），不再用 srcdoc 拼 HTML
  // 第 93 轮：删掉自造的 100% / ± / 全屏按钮组，改用浏览器原生 PDF 工具栏 + #view=FitH
  // 第 95 轮：iframe 地址按卡片区分（单据整本 / 票据定位到当前页），统一由 sourceFileSrc 生成
  assert.match(DEMO, /<iframe :key="sourceFileSrc" class="demo-src-iframe" :src="sourceFileSrc"/)
  assert.match(DEMO, /const samplePdfUrl = `\$\{import\.meta\.env\.BASE_URL\}demo-sample\.pdf`/)
  assert.match(DEMO, /const samplePdfSrc = pdfSrcOf\(samplePdfUrl\)/)
  assert.doesNotMatch(DEMO, /data-demo-src-zoom|data-demo-src-full/, '自造缩放/全屏按钮必须删除')
  assert.doesNotMatch(DEMO, /https?:\/\//, '演示侧不得引用外链资源')
})

test('气泡：Demo 全部走 CompactConfirm（第 92 轮全站统一实现）', () => {
  assert.match(DEMO, /<CompactConfirm/, '删除类气泡必须用统一组件')
  assert.doesNotMatch(DEMO, /demo-popconfirm|CONFIRM_POPUP/, '自造气泡样式必须删除')
  // 第 95 轮：批量删除、附件删除、历史任务 ⋮ 删除共 3 处
  assert.ok((DEMO.match(/<CompactConfirm/g) || []).length >= 2, '批量删除 / 附件删除（历史行内 ⋮ 已于第 96 轮移除）')
})

test('引用搜索：生产侧浮层未被裁剪，Demo 侧同样 teleport', () => {
  assert.match(PICKER, /<teleport to="body">/)
  assert.match(PICKER, /if \(panelRef\.value\?\.contains\(target\)\) return/)
  assert.match(DEMO, /<DemoRefPicker/)
})
