/**
 * 第 85 轮单测：唯一标准字段配置行组件 + 车队一卡一设 + 提取规则合并入列。
 *
 * 覆盖：
 *  ① StandardFieldConfigList 的视觉契约（浅灰容器 / 白色圆角卡片行 / 无「字段配置」标题）
 *  ② 全站字段配置收口（人事 / 车队 / 能耗 / 发票同源）
 *  ③ 提取规则合并入字段行（showExtractRule，无独立标签页，整体回传不丢 rule）
 *  ④ 车队「一卡片一设置」：标题 / 分类绑定 / 成本 4 卡片字段体系
 *  ⑤ 能耗跨标签草稿：切分类不丢，保存时全部落库
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const SFCL = read('../../components/business/StandardFieldConfigList.vue')
const PANEL = read('./FleetCertPanel.vue')
const DRAWER = read('../../components/business/StandardSettingDrawer.vue')
const LIST = read('./FleetRecordList.vue')

// ---------- ① 视觉契约 ----------
test('标准字段配置列表：浅灰容器 + 白色圆角卡片行 + 去标题', () => {
  assert.match(SFCL, /data-standard-field-config/, '必须有 e2e 锚点')
  assert.match(SFCL, /--sfcf-bg: #f7f8fa/, '外层容器必须是浅灰 #f7f8fa')
  assert.match(SFCL, /border-radius: 10px/, '容器圆角 10px')
  assert.match(SFCL, /--sfcf-card: #fff/, '卡片行白底')
  assert.match(SFCL, /--sfcf-line: #ebeef5/, '卡片行描边 #ebeef5')
  assert.match(SFCL, /border-radius: 8px/, '卡片行圆角 8px')
  assert.match(SFCL, /--sfcf-brand: #00a870/, '选中胶囊用实心绿 #00a870')
  // 容器顶部不得再有「字段配置」小标题
  assert.doesNotMatch(SFCL, /字段配置<\/span>/, '不得有「字段配置」小标题')
  assert.doesNotMatch(PANEL, /field-config-title/, '旧标题节点与样式必须清除')
})

test('标准字段配置列表：完整数据类型与列宽/默认表头/启用/操作', () => {
  for (const label of ['字段名', '数据类型', '列宽(px)', '默认表头', '启用字段', '操作']) {
    assert.ok(SFCL.includes(label), `缺少列头「${label}」`)
  }
  assert.match(SFCL, /:options="dataTypeOptions"/, '数据类型必须由调用方注入（含 datetime/month/attachment）')
  assert.match(PANEL, /\{ label: '日期时间', value: 'datetime' \}/)
  assert.match(PANEL, /\{ label: '月份', value: 'month' \}/)
  assert.match(PANEL, /\{ label: '附件', value: 'attachment' \}/)
})

test('标准字段配置列表：单分组不渲染胶囊，多分组才渲染', () => {
  assert.match(SFCL, /v-if="groups\.length > 1"/, '单分组直接进入表头')
  assert.match(SFCL, /:class="\{ active: g\.key === activeGroup \}"/, '选中态由 activeGroup 决定')
  assert.match(PANEL, /const sfclGroups = computed\(\(\) => \{[\s\S]{0,220}subGroupTabs\.value\.length > 1 \? subGroupTabs\.value : \[\]/)
})

// ---------- ② 全站收口 ----------
test('全站收口：人事 / 车队 / 能耗 / 发票的设置面板共用同一字段列表', () => {
  assert.match(PANEL, /<StandardFieldConfigList/, 'FleetCertPanel 必须使用中台组件')
  // 主字段行模板已迁出：只剩子行（sub-row / child-row）复用旧网格
  const mainRows = PANEL.match(/<div\s+class="field-config-row"/g) || []
  assert.equal(mainRows.length, 0, '主字段行模板必须全部迁出（只剩子行）')
  assert.match(PANEL, /class="field-config-row sub-row"/)
  assert.match(PANEL, /class="field-config-row child-row"/)
  // 四个模块的设置入口都走 StandardSettingDrawer → FleetCertPanel
  assert.match(read('./HrManagement.vue'), /StandardSettingDrawer/)
  assert.match(read('./UtilitiesManagement.vue'), /StandardSettingDrawer|EnergySettingDrawer/)
  // 第 98 轮：发票改为「一卡一设」——入口组件换成 InvoiceCardSettingsDrawer，
  // 但它内部仍以 StandardSettingDrawer 为壳、StandardFieldConfigList 为字段行。
  assert.match(read('./InvoiceManagement.vue'), /InvoiceCardSettingsDrawer/)
  assert.match(read('./InvoiceCardSettingsDrawer.vue'), /import StandardSettingDrawer from '@\/components\/business\/StandardSettingDrawer\.vue'/)
  assert.match(read('./InvoiceCardSettingsDrawer.vue'), /import StandardFieldConfigList/)
  assert.match(DRAWER, /import FleetCertPanel from '@\/views\/dailyAffairs\/FleetCertPanel\.vue'/)
})

// ---------- ③ 提取规则合并入列 ----------
test('提取规则：同一卡片行内正则列，不再有独立标签页', () => {
  // 第 101 轮：列头文案改为「正则表达式」
  assert.match(SFCL, /v-if="showExtractRule" class="sfcf-h-rule">正则表达式</)
  assert.match(SFCL, /data-sfcf-rule/, '正则输入必须有 e2e 锚点')
  assert.match(SFCL, /has-rule/, '有规则列时网格必须多一列')
})

test('提取规则：开关开启时内容顶部保留高级模式与测试', () => {
  assert.match(PANEL, /v-if="props\.showExtractRule" #toolbar/)
  assert.match(PANEL, /data-extract-advanced/, '高级模式开关锚点')
  assert.match(PANEL, /data-extract-test[\s\S]{0,220}测试/, '测试按钮')
  assert.match(PANEL, /v-if="extractAdvanced" v-model="extractPrompt"/, '高级模式展开 Prompt 编辑')
})

test('提取规则：保存时整体回传 fields，绝不丢 rule/desc', () => {
  assert.match(PANEL, /const extractFields = ref<ExtractFieldConfig\[\]>\(\[\]\)/)
  assert.match(PANEL, /const res: any = await getExtractConfig\(kb, String\(props\.scope\), cert\)/)
  assert.match(PANEL, /fields: extractFields\.value,/, '保存必须回传完整字段数组')
  assert.doesNotMatch(PANEL, /fields: extractFields\.value\.map\(\(f\) => \(\{ name: f\.name, regex: f\.regex \}\)\)/,
    '不得只回传 name+regex（会清空已保存的 rule）')
  // 字段配置与规则同一次「保存」落库
  const commit = PANEL.slice(PANEL.indexOf('async function commitEdit'), PANEL.indexOf('async function syncFieldsToTenantItems'))
  assert.match(commit, /if \(props\.showExtractRule\) \{[\s\S]{0,200}saveExtractRules\(\)/, '保存必须一并提交规则')
})

test('提取规则：抽屉不再渲染 rules 标签页（有提取规则列时）', () => {
  assert.match(DRAWER, /<t-tab-panel v-if="!showExtractRule" value="__rules__" label="提取规则">/)
  assert.match(DRAWER, /v-if="showRulesTab && !showExtractRule" value="rules"/)
  assert.match(DRAWER, /:show-extract-rule="showExtractRule"/)
})

// ---------- ④ 车队一卡一设 ----------
test('车队设置：标题跟随当前卡片，且只展示当前卡片字段', () => {
  assert.match(LIST, /const settingsTitle = computed\(\(\) => \{[\s\S]{0,220}设置`/)
  assert.match(LIST, /:initial-category="activeCategoryName"/)
  assert.match(LIST, /:direct="true"/)
  assert.match(LIST, /:show-extract-rule="isArchive"/)
  assert.match(LIST, /:show-rules="false"/)
  assert.doesNotMatch(LIST, /:flat-cert-tabs=/, '不得再铺开全部证照标签')
})

test('车队设置：成本 4 卡片严格绑定各自分类，且字段数与卡片定义一致', async () => {
  const { COST_CARDS, FUEL_CARD, CHARGE_CARD, CAR_REQUEST_CARD, CLAIM_CARD } = await import('./fleetCostCards')
  assert.deepEqual(COST_CARDS.map((c) => c.name), ['加油记录', '充电记录', '请车记录', '理赔记录'])
  assert.equal(FUEL_CARD.fields.length, 26, '加油记录 26 字段')
  assert.equal(CHARGE_CARD.fields.length, 44, '充电记录 44 字段')
  assert.equal(CAR_REQUEST_CARD.fields.length, 15, '请车记录 15 字段')
  assert.equal(CLAIM_CARD.fields.length, 15, '理赔记录 15 字段')
  // 旧「加油充电」的 3 个错误字段不得出现在任何成本卡片
  for (const bad of ['交易类型', '消费类型', '油品/电价类型']) {
    assert.ok(!COST_CARDS.some((c) => c.fields.some((f) => f.name === bad)), `成本卡片不得含旧字段「${bad}」`)
  }
  // 断言 3 的识别字段必须存在
  const names = (c: typeof FUEL_CARD) => c.fields.map((f) => f.name)
  assert.ok(['订单时间', '油品品号', '油量'].every((n) => names(FUEL_CARD).includes(n)))
  assert.ok(['开始充电时间', '站点名称', '充电量'].every((n) => names(CHARGE_CARD).includes(n)))
  assert.ok(['用车时间', '平台', '运费'].every((n) => names(CAR_REQUEST_CARD).includes(n)))
  assert.ok(['出险日期', '报案号', '理赔金额'].every((n) => names(CLAIM_CARD).includes(n)))
})

test('车队设置：成本分类缺失时用种子兜底，默认聚焦跳过停用旧分类', () => {
  assert.match(PANEL, /if \(props\.scope !== 'fleet-cost'\) return list/, '兜底只作用于成本 scope')
  assert.match(PANEL, /for \(const seed of fleetCategorySeedsOf\('fleet-cost'\)\)/, '必须补齐 4 张卡片')
  assert.match(PANEL, /id: `seed-\$\{seed\.name\}`/, '虚拟项必须有可识别的 id')
  assert.match(PANEL, /if \(item\.id\.startsWith\('seed-'\)\)/, '保存时必须创建立库')
  assert.match(PANEL, /function firstEnabledItem\(\) \{[\s\S]{0,160}enabled !== false/, '默认聚焦优先启用分类')
  assert.match(PANEL, /openCategory\(firstEnabledItem\(\)\)/, '直出模式不得落到停用的历史分类')
})

// ---------- ⑤ 能耗跨标签草稿 ----------
test('能耗跨标签：切分类暂存草稿，保存时全部落库', () => {
  assert.match(PANEL, /const draftCache = new Map<string, \{ name: string; fields: EditableField\[\] \}>\(\)/)
  assert.match(PANEL, /function stashDraft\(\)/, '切走前必须暂存')
  assert.match(PANEL, /function startEdit\(item: any\) \{\s*\n\s*stashDraft\(\)/, '进入新分类前先暂存旧草稿')
  assert.match(PANEL, /fieldsEditable\.value = cached \? cached\.fields : fromSubsPayload\(raw\)/, '切回时恢复草稿')
  assert.match(PANEL, /const entries = \[\.\.\.draftCache\.entries\(\)\]/, '保存遍历全部草稿')
  assert.match(PANEL, /await persistCategory\(item, String\(draft\.name \|\| item\.name\)\.trim\(\), draft\.fields\)/)
  assert.match(PANEL, /draftCache\.clear\(\)/, '保存 / 取消后清空草稿')
})

test('能耗设置抽屉：底部唯一保存会提交各标签面板草稿', () => {
  const src = read('./EnergySettingDrawer.vue')
  assert.match(src, /await panels\.value\.bill\?\.commitPendingEdit\?\.\(\)/, '能耗账单标签必须提交')
  assert.match(src, /confirm-text="保存"/)
  assert.equal((src.match(/confirm-text="保存"/g) || []).length, 1, '只允许一套底部保存')
  // 第 85 轮：TDesign 切标签会卸载面板内容 → 切走前必须静默提交，
  // 否则市电账单的默认表头/启用字段变更在切标签瞬间丢失。
  assert.match(src, /:lazy-load="false"/, '面板必须常驻，不按标签懒渲染')
  assert.match(src, /watch\(activeTab, async \(next, prev\)/, '切标签要监听前后标签')
  assert.match(src, /panel\.commitPendingEdit\(true\)/, '切走前静默提交旧面板')
})
