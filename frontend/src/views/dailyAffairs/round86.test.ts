/**
 * 第 86 轮单测：中台唯一抽屉基座 + 标准矩阵表 + 活体 Demo + 架构守卫落位。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const SDD = read('../../components/business/StandardDetailDrawer.vue')
const SDG = read('../../components/settings/SettingDrawer.vue')
const BSD = read('./BusinessSplitDetailDrawer.vue')
const HISTORY = read('./FleetUploadHistoryDrawer.vue')
const DEMO = read('./StandardMidplatformDemo.vue')
const GUARD = read('./__tests__/architectureGuard.test.ts')
const DOC = read('../../../../docs/MIDPLATFORM_STANDARD.md')
// AGENTS.md 是**本地**规范文件（.gitignore 排除，不入库）：CI 检出里不存在。
// 存在时校验硬引用，缺失时由 docs/MIDPLATFORM_STANDARD.md 兜底（它一定入库）。
const AGENTS_PATH = fileURLToPath(new URL('../../../../AGENTS.md', import.meta.url))
const AGENTS = existsSync(AGENTS_PATH) ? readFileSync(AGENTS_PATH, 'utf8') : ''

// ---------- ① 抽屉基座 ----------
test('标准详情抽屉：两种模式的宽度基准唯一', () => {
  assert.match(SDD, /data-standard-detail-drawer/, '必须有 e2e 锚点')
  assert.match(SDD, /form: \{ width: '760px', min: 680 \}/, '普通表单 760 / 最小 680')
  assert.match(SDD, /split: \{ width: '1100px', min: 960 \}/, '分栏 1100 / 最小 960')
  assert.match(SDD, /transition-duration: 240ms/, '切换动效 240ms')
  assert.match(SDD, /cubic-bezier\(0\.38, 0, 0\.24, 1\)/, '统一缓动曲线')
})

test('标准详情抽屉：底栏唯一 取消 + 绿底保存 / 只读只留关闭', () => {
  assert.match(SDD, /data-sdd-cancel/)
  assert.match(SDD, /data-sdd-save/)
  assert.match(SDD, /readonly \? '关闭' : '取消'/)
  assert.match(SDD, /v-if="!readonly"[\s\S]{0,200}保存/, '只读不得出现保存')
  assert.match(SDD, /theme="primary"/, '保存必须是唯一主按钮')
})

test('标准详情抽屉：8 种数据类型集中在 StandardDetailForm（87 轮起）', () => {
  // 第 87 轮：表单排版与类型渲染抽到 StandardDetailForm，抽屉只做壳与底栏。
  assert.match(SDD, /<StandardDetailForm/)
  const form = read('../../components/business/StandardDetailForm.vue')
  for (const t of ["'textarea'", "'month'", "'datetime'", "'date'", "'number'", "'amount'", "'attachment'"]) {
    assert.ok(form.includes(t), `缺少类型分支 ${t}`)
  }
  assert.match(form, /f\.dataType === 'textarea' \|\| f\.dataType === 'attachment'/, 'textarea / attachment 必须跨整行')
  assert.match(form, /statusOf\(f\)/, '纯变色校验（status）')
  assert.doesNotMatch(form, /error-tip|错误提示条/, '不得出现红字提示条')
})

test('抽屉手柄：SettingDrawer 复用上游 PanelResizeHandle，自绘手柄已删', () => {
  assert.match(SDG, /<PanelResizeHandle v-else class="setting-drawer-panel-handle" edge="left"/)
  assert.match(SDG, /<DaDrawerResizeHandle v-if="handleVariant === 'da'"/)
  assert.match(SDG, /@start="onResizeStart" @resize="onResizeDelta" @end="onResizeEnd"/)
  assert.doesNotMatch(SDG, /setting-drawer-resize-handle/, '自绘手柄必须删除')
  assert.doesNotMatch(SDG, /setting-drawer-resize-grip/, '自绘抓手必须删除')
})

test('业务抽屉收口：BSD 与历史抽屉都走标准基座', () => {
  assert.match(BSD, /<StandardDetailDrawer/, 'BusinessSplitDetailDrawer 必须使用基座')
  assert.doesNotMatch(BSD, /<SettingDrawer/, '不得再直接使用 SettingDrawer 壳')
  assert.match(BSD, /width: '760px'/, '详情抽屉默认 760')
  assert.match(HISTORY, /<StandardDetailDrawer/, '历史文件抽屉必须使用基座')
  assert.doesNotMatch(HISTORY, /<t-drawer/, '不得再私写 t-drawer')
  assert.doesNotMatch(HISTORY, /dh-resize-handle/, '不得再自绘拖拽条')
})

// ---------- ② 标准矩阵表 ----------
test('标准矩阵表：8 个组件 + 禁止私造清单 + AGENTS 硬引用', () => {
  for (const name of [
    'StandardPageHeader', 'DashboardKpiGroup', 'BusinessFilterBar', 'columnWidth.ts',
    'StandardFieldConfigList', 'StandardSettingDrawer', 'StandardDetailDrawer', 'StandardImportDialog',
  ]) {
    assert.ok(DOC.includes(name), `标准表缺少 ${name}`)
  }
  assert.match(DOC, /禁止私造/, '必须写明禁止私造清单')
  // docs 是入库的唯一事实源；AGENTS 只在本地存在时校验（CI 无此文件）。
  assert.match(DOC, /严禁改写公共布局、抽屉壳与交互动效/)
  if (AGENTS) {
    assert.match(AGENTS, /docs\/MIDPLATFORM_STANDARD\.md/, 'AGENTS 必须指向标准表路径')
    assert.match(AGENTS, /## §11 中台标准矩阵表（强制硬引用）/, 'AGENTS 必须硬引用标准表')
  }
})

// ---------- ③ 活体 Demo ----------
test('活体 Demo：隐藏路由 + 零后端请求 + 全组件串联', () => {
  assert.match(read('../../router/index.ts'), /daily-affairs\/_standard-demo/, '必须挂隐藏路由')
  assert.match(read('../../router/index.ts'), /standardMidplatformDemo/)
  for (const c of ['StandardPageHeader', 'DashboardKpiGroup', 'BusinessFilterBar',
    'StandardSettingDrawer', 'StandardFieldConfigList', 'StandardDetailDrawer']) {
    assert.ok(DEMO.includes(`<${c}`), `Demo 未演示 ${c}`)
  }
  assert.doesNotMatch(DEMO, /from '@\/api\//, 'Demo 必须零后端请求')
  // 第 89 轮：分栏模式在 Demo 内被废弃（源文件预览改为表单下方折叠），
  // 断言方向随之反转 —— 防止后续把双栏又搬回沙盒。
  assert.doesNotMatch(DEMO, /mode="split"/, 'Demo 内不得再出现分栏抽屉')
  assert.match(DEMO, /extractMode/, '必须演示提取规则列形态')
  assert.match(DEMO, /withSpacerColumn\(cols\)/, '表格必须使用隐形尾列')
})

// ---------- ④ 架构守卫 ----------
test('架构守卫：5 类规则齐备且纳入 npm test', () => {
  for (const key of ['守卫1 页头', '守卫2 列宽', '守卫3 字段行', '守卫4 抽屉', '守卫5 文案']) {
    assert.ok(GUARD.includes(key), `守卫缺少 ${key}`)
  }
  assert.match(GUARD, /DRAWER_WHITELIST/, '抽屉守卫必须有白名单')
  assert.match(GUARD, /FIELD_ROW_WHITELIST/, '字段行守卫必须有白名单')
  const pkg = read('../../../package.json')
  assert.match(pkg, /"test": "tsx --test"/, 'npm test 必须跑 tsx --test（自动发现 __tests__）')
})

// ---------- ⑤ 空值与页头补位 ----------
test('空值：金额/数量/比率一律空串，不再破折号', async () => {
  const { money2, num2, rateText, pct } = await import('./formatNumber')
  assert.equal(money2('abc'), '')
  assert.equal(num2('abc'), '')
  assert.equal(rateText(0), '')
  assert.equal(pct(null), '')
})

test('页头补位：合同 / 制度 / 通知公告接入 StandardPageHeader', () => {
  for (const f of ['ContractManagement.vue', 'RegulationManagement.vue', 'AwardPunishManagement.vue']) {
    const src = read(`./${f}`)
    assert.match(src, /<StandardPageHeader/, `${f} 未接入页头`)
    assert.doesNotMatch(src, /<div class="header">/, `${f} 旧内联页头必须删除`)
  }
})
