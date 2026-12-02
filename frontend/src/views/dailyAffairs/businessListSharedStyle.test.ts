import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

/**
 * 四模块（发票 / 合同 / 制度 / 通知公告）像素级一致性契约。
 *
 * 背景（2026-10-22）：四个页面的列表骨架本是各自拷贝，长期漂移后同一处样式
 * 出现四份不同值（border-radius 9px vs var(--td-radius-large)、overflow hidden
 * vs auto、底栏 sticky vs static、padding 10px 16px vs 0 2px），工具栏也被
 * 各自包裹导致右组按钮贴不到容器右缘。制度/公告还额外在标题栏放了一个
 * 「上传」按钮，与工具栏的主按钮重复，页面上出现 2 个上传入口。
 *
 * 本文件锁定三条铁律：
 *   ① 列表骨架 / 工具栏 / 表格 / 底栏样式只有一份来源（business-list-shared.css），
 *      四个页面必须都引用它；
 *   ② 每个页面的工具栏只能有一个上传入口（标题栏不得再放上传/设置/字段）；
 *   ③ 工具栏单行不折行，右组按钮 margin-left:auto 贴齐容器右缘。
 */

const PAGE_FILES = [
  'InvoiceManagement.vue',
  'ContractManagement.vue',
  'RegulationManagement.vue',
  'AwardPunishManagement.vue',
]

const read = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), 'utf8')

test('四个页面共用同一份列表样式文件', () => {
  for (const f of PAGE_FILES) {
    const src = read(f)
    assert.match(
      src,
      /@import '\.\/styles\/business-list-shared\.css';/,
      `${f} 必须引用四模块共享列表样式`,
    )
    // 共享样式必须挂在 .biz-page 下，避免 .doc-list-scroll 等通用类泄漏到车队/能耗页面
    assert.match(src, /class="[^"]*\bbiz-page\b/, `${f} 根容器必须带 .biz-page`)
    assert.match(src, /class="[^"]*\bbiz-main\b/, `${f} 主区必须带 .biz-main`)
    assert.match(src, /class="[^"]*\bbiz-list-view\b/, `${f} 列表视图必须带 .biz-list-view`)
  }
})

test('共享样式文件覆盖列表骨架 / 工具栏 / 表格 / 底栏', () => {
  const css = read('styles/business-list-shared.css')
  for (const sel of [
    '.biz-page .doc-list-scroll',
    '.biz-page .doc-list-view',
    '.biz-page .doc-summary-bar',
    '.biz-page .doc-batch-bar',
    '.biz-page .doc-toolbar',
    '.biz-page .doc-list-view .t-table__cell',
    '.biz-page .row-status-tag',
    '.biz-page .row-tag-chips',
    '.biz-page .doc-list-check .t-checkbox__label',
  ]) {
    assert.ok(css.includes(sel), `共享样式缺少规则：${sel}`)
  }
  // 全局样式里不能出现 :deep()（非 scoped 块里它不会被编译，规则会整条失效）
  assert.equal(css.includes(':deep('), false, '共享样式不得使用 :deep()')
  // 列表容器必须禁止自身滚动，滚动交给 t-table 内部（否则表头会跟着滚走）
  const scroll = css.slice(css.indexOf('.biz-page .doc-list-scroll {'), css.indexOf('.biz-page .doc-list-view {'))
  assert.match(scroll, /overflow: hidden;/)
  assert.match(scroll, /border-radius: var\(--td-radius-large\);/)
  // 底栏必须是 sticky 贴列表底部，且四模块 + 能耗 6 视图统一为 40px 高
  const summary = css.slice(css.indexOf('.biz-page .doc-summary-bar {'), css.indexOf('.biz-page .doc-batch-bar {'))
  assert.match(summary, /position: sticky;/)
  assert.match(summary, /height: 40px;/)
  assert.match(summary, /padding: 0 16px;/)
  assert.match(summary, /border-top: 1px solid/)
})

test('工具栏：单行不折行 + 右组贴右 + 左组控件 32px 等高', () => {
  const css = read('styles/business-list-shared.css')
  const toolbar = css.slice(css.indexOf('.biz-page .doc-toolbar {'), css.indexOf('.biz-page .doc-toolbar__leading'))
  assert.match(toolbar, /flex-wrap: nowrap;/)
  assert.match(toolbar, /justify-content: space-between;/)
  const trailing = css.slice(css.indexOf('.biz-page .doc-toolbar__trailing'), css.indexOf('.biz-page .doc-toolbar__leading)'))
  assert.match(trailing, /margin-left: auto;/)
  assert.match(trailing, /flex-shrink: 0;/)
  assert.match(
    css,
    /\.biz-page \.doc-toolbar__leading > \* \{[^}]*height: 32px;/,
    '左组控件必须统一 32px 高，才能与右组按钮同一水平中心线',
  )
})

test('上传按钮唯一：标题栏不得再放上传/设置/字段入口', () => {
  for (const f of PAGE_FILES) {
    const src = read(f)
    // 标题栏：第 84 轮起统一为 <StandardPageHeader />（中台组件），
    // 旧的 <div class="header"> 内联写法已下线，两种形态都算合法。
    const start = src.indexOf('<StandardPageHeader')
    assert.ok(start > 0 || src.indexOf('<div class="header">') > 0, `${f} 缺少 header 区块`)
    // 第 86 轮：三个模块页头改为单行自闭合标签；旧内联块取到首个收尾 div，新标签取到自闭合结尾。
    const header = start > 0
      ? src.slice(start, src.indexOf('/>', start) + 2)
      : src.slice(src.indexOf('<div class="header">'), src.indexOf('</div>\n    </div>') + 10)
    assert.doesNotMatch(header, /上传/, `${f} 标题栏不得出现上传按钮（会与工具栏主按钮重复）`)
    assert.doesNotMatch(header, /t-button/, `${f} 标题栏不应有任何操作按钮`)
  }
  // 页面模板里的 primary-action 只有一处（工具栏）
  for (const f of PAGE_FILES) {
    const src = read(f)
    const hits = src.match(/primary-action=/g) || []
    assert.equal(hits.length, 1, `${f} 只能有一处 primary-action（上传入口）`)
  }
})

test('四个页面列表表格参数一致（sticky-header + 虚拟滚动 48px）', () => {
  for (const f of PAGE_FILES) {
    const src = read(f)
    assert.match(src, /class="doc-table"/, `${f} 表格必须使用 .doc-table`)
    assert.match(src, /sticky-header/, `${f} 表头必须 sticky`)
    // 2026-10-22：scroll 配置收口到 tableScrollOf()（多行文本列出现时必须关掉固定行高，
    // 否则 TDesign 仍按 48px 推算滚动位置，折行后的行会错位）。断言配置走同一工具、
    // 且行高基准仍是 48px。
    assert.match(
      src,
      /:scroll="tableScroll"/,
      `${f} 虚拟滚动配置必须走 tableScrollOf()（统一 48px 行高 + 多行文本自适应）`,
    )
    assert.match(src, /const tableScroll = computed\(\(\) => tableScrollOf\(tableColumns\.value\)\)/, `${f} tableScroll 必须由列定义派生`)
  }
  // 工具函数默认值锁定
  const util = read('columnWidth.ts')
  assert.match(util, /rowHeight: opts\?\.rowHeight \?\? 48/, '虚拟滚动默认行高必须与基准页一致（48px）')
  assert.match(
    util,
    /isFixedRowHeight: !cols\.some\(\(c\) => isTextareaColumn\(c\)\)/,
    '出现多行文本列时必须关掉固定行高，让 TDesign 逐行测量真实高度',
  )
})

test('底栏（若存在）位于列表边框容器内部，且早于批量浮条', () => {
  for (const f of PAGE_FILES) {
    const src = read(f)
    const docScroll = src.indexOf('class="doc-list-scroll"')
    const summary = src.indexOf('class="doc-summary-bar"')
    const batchBar = src.indexOf('class="doc-batch-bar"')
    assert.ok(docScroll > 0, `${f} 必须有 .doc-list-scroll 容器`)
    // 制度 / 奖惩尚未接入表尾合计行，仍需靠摘要栏显示条数：
    // 只校验「有底栏时必须在容器内、且早于批量浮条」。
    if (summary > 0) {
      assert.ok(summary > docScroll, `${f} 底栏必须写在 .doc-list-scroll 之内`)
      assert.ok(batchBar === -1 || batchBar > summary, `${f} 底栏必须早于批量浮条`)
    }
  }
})

/**
 * 已接入「表尾合计行」的页面不得再挂摘要栏（第 21 轮）。
 *
 * 合计行首列已经是「合计（共 N 条）/（已选 K 条）」，下方再放一条「共 N 条」
 * 既重复又占纵向空间（用户截图红框）。制度 / 奖惩没有合计行，不在此列。
 */
test('已接入合计行的页面不再挂摘要栏', () => {
  for (const f of ['InvoiceManagement.vue', 'ContractManagement.vue']) {
    const src = read(f)
    assert.equal(
      src.includes('class="doc-summary-bar"'),
      false,
      `${f} 不得再有底部摘要栏（条数由表尾合计行承载）`,
    )
  }
})

test('三模块不再各自定义列表骨架样式（避免再次漂移）', () => {
  for (const f of PAGE_FILES) {
    const src = read(f)
    // 页面 scoped 样式里不应再出现这些选择器（统一由共享样式提供）
    for (const sel of ['.doc-list-scroll {', '.doc-summary-bar {', '.doc-batch-bar {']) {
      assert.equal(
        src.includes(sel),
        false,
        `${f} 仍自定义 ${sel}，会与共享样式漂移`,
      )
    }
  }
})
