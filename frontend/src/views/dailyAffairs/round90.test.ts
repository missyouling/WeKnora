/**
 * 第 90 轮单测：拖拽锚点回归原生几何 / 字段设置清横线 + 引用浮层 / Demo 复用生产组件。
 *
 * 这轮的三类回归都是「看起来只是样式」但会把上一轮成果推翻的问题：
 *   ① 锚点被放回白边正上方（dx = -1），与原生（dx = -7）不符；
 *   ② 字段卡片之间的描边形成「双横线」，行距被撑大；
 *   ③ Demo 自造组件导致开关被拉伸 / 出现第二个「提取规则列」/ 编辑抽屉状态带下拉框。
 * 因此断言全部落在具体几何与结构上，而不是「有没有这个类」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const HANDLE = read('../../components/business/DaDrawerResizeHandle.vue')
const SFCL = read('../../components/business/StandardFieldConfigList.vue')
const PICKER = read('./SourceFieldPicker.vue')
const DEMO = read('./StandardMidplatformDemo.vue')
const REF_PICKER = read('./demo/DemoRefPicker.vue')

// ---------------------------------------------------------------------------
// ① 拖拽锚点：整体位于抽屉外侧（原生实测 dx = -7 / 2×48 / radius 1）
// ---------------------------------------------------------------------------
test('锚点：热区整体外移 12px，细线落在外侧（原生 dx = -7）', () => {
  assert.match(HANDLE, /&--left \{ left: -12px; \}/, '左侧热区必须完全位于抽屉外侧')
  assert.match(HANDLE, /&--right \{ right: -12px; \}/, '右侧热区镜像外移')
  // 盒宽 12 + 外移 12 → 线（居中 2px）右缘距边框 5px，左缘 dx = -7
  assert.match(HANDLE, /width: 12px;/)
  assert.match(HANDLE, /width: 2px;/)
  assert.match(HANDLE, /height: 48px;/)
  assert.match(HANDLE, /border-radius: 1px;/)
  assert.match(HANDLE, /background: var\(--td-component-border\);/)
  assert.match(HANDLE, /opacity: 0\.55;/)
  assert.match(HANDLE, /background: var\(--td-brand-color\);/, '悬停/拖拽变品牌绿')
  // 旧实现（跨骑边框 / 灰色胶囊）必须彻底消失
  assert.doesNotMatch(HANDLE, /--grip-offset/)
  assert.doesNotMatch(HANDLE, /width: 6px;/)
  assert.doesNotMatch(HANDLE, /&--left \{ left: -6px; \}/)
})

// ---------------------------------------------------------------------------
// ② 字段设置：无卡片间横线 + 开关不被拉伸 + 必填列
// ---------------------------------------------------------------------------
test('字段卡片：不再描边（消除相邻卡片之间的双横线），仅靠 row-gap 分隔', () => {
  const rowRule = SFCL.slice(SFCL.indexOf('.sfcf-row {'), SFCL.indexOf('.sfcf-drag {'))
  assert.doesNotMatch(rowRule, /border:\s*1px solid/, '字段行不得再画四边框')
  assert.match(SFCL, /\.sfcf-list \{[\s\S]{0,120}gap: 6px;/, '行距收紧到 6px')
})

test('字段行开关：定宽壳居中 + width:auto，禁止被网格横向拉宽', () => {
  // 第 91 轮：开关外面包一层 .sfcf-swcell（网格项只负责居中），
  // 开关本体 width:auto / flex:0 0 auto —— 开不开「提取规则」都不可能被拉宽。
  assert.match(SFCL, /\.sfcf-swcell \{[\s\S]{0,160}justify-content: center;/, '开关必须放进居中的定宽壳里')
  assert.match(SFCL, /\.sfcf-sw \{[\s\S]{0,140}flex: 0 0 auto;[\s\S]{0,80}max-width: 44px;/, '开关本体禁止参与拉伸')
  // 第 98 轮：必填列移除后只剩「默认表头 / 启用字段」两个开关
  assert.equal((SFCL.match(/class="sfcf-swcell"/g) || []).length, 2, '两个开关都必须有定宽壳')
  assert.equal((SFCL.match(/class="sfcf-sw"/g) || []).length, 2, '两个开关本体都要带 sfcf-sw')
})

test('字段表头：开关壳保留「表头 / 字段」两列（第 101 轮改名）', () => {
  const head = SFCL.slice(SFCL.indexOf('sfcf-head'), SFCL.indexOf('sfcf-list'))
  assert.doesNotMatch(head, /必填/, '第 98 轮：必填列已整体移除（发票设置抽屉口径统一）')
  assert.doesNotMatch(SFCL, /showRequired|required-change|data-sfcf-required/, 'showRequired 相关 props/事件/标记一并删除')
  assert.doesNotMatch(SFCL, /has-required/, 'has-required 网格分支一并删除')
  // 两个开关列仍在，且表头顺序为「列宽 → 表头 → 字段 → 操作」
  // 第 101 轮文案精简：默认表头→表头、启用字段→字段
  // 用带 > 的精确标签匹配：避免「字段名」里的「字段」抢占索引
  const iHead = head.indexOf('>表头<')
  const iField = head.indexOf('>字段<')
  const iOp = head.indexOf('>操作<')
  assert.ok(iHead > 0 && iField > iHead, '表头必须在字段之前')
  assert.ok(iOp > iField, '操作列必须最后')
})

test('分组胶囊：样式全局化，与生产同值（避免 Demo 出现第二种绿）', () => {
  // 第 92 轮：全局块里又加了「下拉禁用灰」，胶囊样式前的内容变长，放宽窗口
  assert.match(SFCL, /<style lang="less">[\s\S]{0,1600}\.demo-groups \.sfcf-group-tab/,
    '胶囊样式必须对 Demo 容器同样生效')
  assert.match(SFCL, /border-radius: 14px;/)
  assert.match(SFCL, /var\(--sfcf-brand, #00a870\)/)
})

// ---------------------------------------------------------------------------
// ③ 引用搜索：teleport 浮层，脱离滚动容器裁剪
// ---------------------------------------------------------------------------
test('引用搜索：候选面板 teleport 到 body 并固定定位', () => {
  assert.match(PICKER, /<teleport to="body">/, '面板必须 teleport 出抽屉滚动容器')
  assert.match(PICKER, /data-sfp-panel/)
  assert.match(PICKER, /panelStyle/)
  assert.match(PICKER, /position: 'fixed'/, '浮层必须 fixed 定位（absolute 会被祖先裁剪）')
  assert.match(PICKER, /maxHeight/, '必须给出最大高度（5~7 条候选可见）')
  assert.match(PICKER, /PANEL_MAX_H = 280/)
  assert.match(PICKER, /const up = spaceBelow < 200 && spaceAbove > spaceBelow/, '底部需自动向上避让')
  assert.match(PICKER, /panelRef\.value\?\.contains/, '点候选不能被当作点外部')
  assert.match(PICKER, /removeEventListener\('scroll', onViewportChange, true\)/, '滚动监听必须清理')
})

// ---------------------------------------------------------------------------
// ④ Demo：复用生产组件
// ---------------------------------------------------------------------------
test('Demo 设置抽屉：直用生产字段列表，且只有一个「提取规则列」开关', () => {
  assert.match(DEMO, /<StandardFieldConfigList/, '必须复用生产字段列表')
  assert.doesNotMatch(DEMO, /DemoFieldConfigList/, '自造字段列表必须删除')
  // 第 98 轮：Demo 与发票设置抽屉口径统一，必填列一并移除
  assert.doesNotMatch(DEMO, /show-required|@required-change/, '第 98 轮：Demo 不再渲染必填开关列')
  // 第 91 轮：底部新增行在共享组件里整体删除，Demo 不再传 show-add
  assert.doesNotMatch(SFCL, /sfcf-add/, '共享字段列表不得再有底部新增行')
  assert.doesNotMatch(DEMO, /show-add/, 'Demo 也不再需要控制新增行')
  // 全页只有一个「提取规则列」开关（旧实现在灰底容器里又塞了一个 + 说明条）
  assert.equal((DEMO.match(/data-demo-extract-toggle/g) || []).length, 1, '抽屉内不得出现第二个「提取规则列」开关')
  assert.doesNotMatch(DEMO, /demo-rules-hint|dfc-rules/, '灰底容器内的重复开关与说明条必须删除')
})

test('Demo 引用：使用搜索下拉组件 + 浅绿来源标签行', () => {
  assert.match(DEMO, /<DemoRefPicker/, '引用入口必须是搜索下拉，不能是散乱标签堆')
  assert.match(DEMO, /data-demo-ref-row/, '引用字段行必须有来源标签位')
  assert.match(DEMO, /demo-ref-badge/)
  assert.match(REF_PICKER, /<teleport to="body">/, 'Demo 引用面板同样不得被裁剪')
})

test('Demo 编辑抽屉：复用 StandardDetailDrawer/StandardDetailForm，状态为纯彩字', () => {
  assert.match(DEMO, /<StandardDetailDrawer/, '必须复用人事同款抽屉基座')
  assert.match(DEMO, /<StandardDetailForm/, '必须复用标准表单渲染器')
  assert.doesNotMatch(DEMO, /DemoRecordDrawer/, '自造抽屉壳必须删除')
  // 状态用插槽渲染纯文本，不得出现 select
  assert.match(DEMO, /#field-状态/, '状态字段必须走插槽')
  assert.match(DEMO, /data-demo-status-text/)
  const slot = DEMO.slice(DEMO.indexOf('#field-状态'), DEMO.indexOf('#field-附件'))
  assert.doesNotMatch(slot, /t-select/, '状态插槽内不得有下拉框')
  assert.doesNotMatch(slot, /<input/, '状态插槽内不得有 input')
})

test('Demo 附件预览：宽屏分栏（1180px）+ 左侧画布 + 关闭恢复', () => {
  assert.match(DEMO, /:mode="previewOpen \? 'split' : 'form'"/, '预览打开时切分栏')
  assert.match(DEMO, /previewOpen \? '1180px' : ''/, '预览打开时抽屉扩宽到 1180')
  assert.match(DEMO, /data-demo-attach-preview/)
  assert.match(DEMO, /data-demo-attach-seq/)
  assert.match(DEMO, /data-demo-attach-prev/)
  assert.match(DEMO, /data-demo-attach-next/)
  assert.match(DEMO, /data-demo-attach-close/)
  // 第 91 轮：列数改由实测宽度决定（2/3 自适应，预览展开强制 1 列）
  assert.match(DEMO, /:two-column="formCols > 1"/, '两列表单由列数计算驱动')
  assert.match(DEMO, /formColumnsOf\(formWidth\.value, previewOpen\.value\)/, '列数必须由实测宽度 + 预览态决定')
  // 源文件预览仅在单栏模式出现，且默认折叠
  assert.match(DEMO, /v-if="!previewOpen && \(activeCard === 'doc' \|\| activeCard === 'receipt'\)"/)
  assert.match(DEMO, /const sourceOpen = ref\(false\)/)
  assert.match(DEMO, /展开源文件预览/)
})
