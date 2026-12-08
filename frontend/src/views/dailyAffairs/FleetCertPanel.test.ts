import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import {
  fromSubsPayload,
  toSubsPayload,
  normalizeSubFields,
  subsPayloadFromNames,
  subFieldKeyForLabel,
  findDuplicateSubField,
  copyFieldUniqueName,
  defaultFieldWidth,
  withDefaultFieldWidths,
  type EditableField,
  type EditableSubField,
} from './fleetCategorySubs'
import '../../registry'
import { getScope, isBuiltinFieldOf } from '../../registry'

// ---------------------------------------------------------------------------
// 回归锁定：FleetCertPanel 曾经在三处把 subs 的sub_fields 整体丢掉
//（toggleEdit 读、commitEdit 写、duplicateItem 复制），导致用户在「字段定义」
// Tab 点一次保存，明细子列就被抹成空（要等下次进程重启 seed 才补回）。
// 这组测试锁死「读—改—写」整条链路必须无损搬运 sub_fields。
// ---------------------------------------------------------------------------

test('fromSubsPayload 完整搬运 sub_fields（不被丢弃）', () => {
  const raw = [
    { name: 'items', enabled: true, is_default: true, data_type: 'items', width: 0,
      sub_fields: [
        { key: 'plate_no', label: '车牌号', data_type: 'text', width: 120 },
        { key: 'amount', label: '金额', data_type: 'number', width: 100 },
      ] },
  ]
  const out = fromSubsPayload(raw)
  assert.equal(out.length, 1)
  const items = out[0]!
  assert.equal(items.name, 'items')
  assert.equal(items.dataType, 'items')
  assert.equal(items.subFields?.length, 2)
  assert.deepEqual(items.subFields![0], { key: 'plate_no', label: '车牌号', dataType: 'text', width: 120 })
})

test('toSubsPayload 把 sub_fields 原样写回后端 snake_case 契约', () => {
  const fields: EditableField[] = [
    { name: 'items', enabled: true, isDefault: true, dataType: 'items', width: 0,
      subFields: [{ key: 'plate_no', label: '车牌号', dataType: 'text', width: 120 }] },
  ]
  const out = toSubsPayload(fields)
  assert.equal(out.length, 1)
  assert.equal(out[0].data_type, 'items')
  assert.ok(Array.isArray((out[0] as any).sub_fields))
  assert.deepEqual((out[0] as any).sub_fields, [
    { key: 'plate_no', label: '车牌号', data_type: 'text', width: 120 },
  ])
})

test('往返一致性：fromSubsPayload → toSubsPayload 不丢失任何字段与子列', () => {
  const raw = [
    { name: 'invoiceNo', enabled: true, is_default: true, data_type: 'text', width: 160 },
    { name: 'items', enabled: true, is_default: false, data_type: 'items', width: 0,
      sub_fields: [
        { key: 'name', label: '项目名称', data_type: 'text', width: 140 },
        { key: 'qty', label: '数量', data_type: 'number', width: 80 },
      ] },
  ]
  const round = toSubsPayload(fromSubsPayload(raw))
  assert.deepEqual(round, raw, '往返必须与原始 subs 完全一致（这是 P0 修复的核心断言）')
})

test('非 items 字段不携带 sub_fields（保持与后端 seed 形态一致）', () => {
  const out = toSubsPayload([
    { name: 'invoiceNo', enabled: true, isDefault: true, dataType: 'text', width: 0 },
  ])
  assert.equal('sub_fields' in (out[0] as any), false)
})

test('sub_fields 缺失/脏数据被清洗为合法子列，不抛异常', () => {
  const out = normalizeSubFields([
    { key: '', label: '空键' },
    { key: 'ok_key', label: '合法', data_type: 'text', width: 0 },
    { key: 'ok_key', label: '重复键' },
    null as any,
  ])
  assert.equal(out.length, 2)
  assert.deepEqual(out.map((s) => s.key), ['ok_key', 'ok_key'])
})

test('subsPayloadFromNames（内置底稿兜底）产出可被 fromSubsPayload 消费的结构', () => {
  const subs = subsPayloadFromNames(['发票号码', '开票日期'])
  const fields = fromSubsPayload(subs)
  assert.deepEqual(fields.map((f) => f.name), ['发票号码', '开票日期'])
  assert.deepEqual(fields.map((f) => f.dataType), ['text', 'text'])
})

// ---- 源码级锁定：三处读写必须走统一纯函数，杜绝第三处漂移 ----
const panel = readFileSync(new URL('./FleetCertPanel.vue', import.meta.url), 'utf8')

test('FleetCertPanel 三处 subs 读写均已收敛到 toSubsPayload/fromSubsPayload', () => {
  // 旧实现的内联映射（会丢 sub_fields）必须消失
  assert.doesNotMatch(panel, /is_default:\s*!!f\.isDefault[^\n]*data_type:\s*f\.dataType/)
  assert.doesNotMatch(panel, /is_default:\s*s\.is_default\s*===\s*true[^\n]*data_type:\s*s\.data_type/)
  assert.match(panel, /import\s*\{[^}]*toSubsPayload[^}]*\}\s*from\s*'\.\/fleetCategorySubs'/)
  assert.match(panel, /fromSubsPayload/)
  // toggleEdit（读）、commitEdit（写）、duplicateItem（复制）三处都调用了纯函数
  const usages = (panel.match(/toSubsPayload\(/g) || []).length
  const reads = (panel.match(/fromSubsPayload\(/g) || []).length
  assert.ok(usages >= 2, `写/复制路径应至少 2 处调用 toSubsPayload，实际 ${usages}`)
  assert.ok(reads >= 2, `读路径应至少 2 处调用 fromSubsPayload，实际 ${reads}`)
})

test('明细子项内联展开在 items 字段行正下方，不再有底部独立区块', () => {
  // 旧结构：字段表底部的 .sub-fields-block（要滚到最下面才能配子项）
  assert.doesNotMatch(panel, /sub-fields-block/)
  assert.doesNotMatch(panel, /sub-fields-head/)
  // 新结构：点字段名在该行正下方展开，子行复用主行网格
  assert.match(panel, /class="fc-name fc-name-toggle"/)
  // 第 19 轮：字段行改为 row.fd（fieldRows 行序列，含区块标题）
  assert.match(panel, /@click="toggleSubFields\(row\.fd\)"/)
  assert.match(panel, /class="field-config-row sub-row"/)
  assert.match(panel, /@enter="addSubField\(row\.fd\)"/)
  assert.match(panel, /removeSubField\(row\.fd, sf\)/)
})

test('子项行隐藏 key 输入：只留名称/类型/启用/列宽', () => {
  const subRow = panel.slice(panel.indexOf('class="field-config-row sub-row"'),
    panel.indexOf('class="field-config-add sub-inline-add"'))
  assert.doesNotMatch(subRow, /v-model="sf\.key"/, '子项 key 不允许手改')
  assert.match(subRow, /v-model="sf\.label"/)
  assert.match(subRow, /v-model="sf\.dataType"/)
  assert.match(subRow, /v-model="sf\.width"/)
  assert.match(subRow, /subFieldEnabled\(sf\)/)
})

test('新建子项由系统生成合法 key（中文名映射 / 递增 sub_N）', () => {
  const fields: EditableField[] = [
    { name: 'items', enabled: true, isDefault: true, dataType: 'items', width: 0, subFields: [] },
  ]
  // 中文名命中文档化别名表
  assert.equal(subFieldKeyForLabel('规格型号', []), 'spec')
  assert.equal(subFieldKeyForLabel('车牌号', []), 'plate_no')
  // 未命中且非英文 → 递增
  assert.equal(subFieldKeyForLabel('批次号', []), 'sub_1')
  assert.equal(subFieldKeyForLabel('批次号', ['sub_1', 'sub_2']), 'sub_3')
  // 已是合法英文键直接用
  assert.equal(subFieldKeyForLabel('account_no', []), 'account_no')
  // 别名被占用时退化为递增，绝不重名
  assert.equal(subFieldKeyForLabel('规格型号', ['spec']), 'sub_1')
  void fields
})

test('内置字段：发票 3 个；车队档案「证照状态/提取状态」也锁定，其余一律可删', () => {
  // 内置键声明在 BusinessScopeRegistry（registry/*.ts 的 builtinFieldKeys），
  // 面板按 scope 查询不再有 scope 硬编码分支。
  assert.deepEqual(getScope('invoice')?.builtinFieldKeys, ['invoiceType', 'extractStatus', 'tags'])
  // 第 37 轮（需求 4.2）：三个上传提取类档案的「证照状态 / 提取状态」同为内置，
  // 二者是列表渲染与六同步的硬依赖，删掉后列表列会静默消失。
  assert.deepEqual(getScope('vehicle')?.builtinFieldKeys, ['证照状态', '提取状态'])
  assert.equal(isBuiltinFieldOf('vehicle', '证照状态'), true)
  assert.equal(isBuiltinFieldOf('vehicle', '提取状态'), true)
  assert.equal(isBuiltinFieldOf('vehicle', '车牌号'), false)
  // 手工录入台账（轮胎/年检/成本）没有提取链路与证照有效期，不锁：
  // 锁了会让用户删不掉一列永远为空的派生列。
  assert.equal(getScope('tire')?.builtinFieldKeys, undefined)
  assert.equal(getScope('fleet-cost')?.builtinFieldKeys, undefined)
  assert.equal(isBuiltinFieldOf('invoice', 'invoiceType'), true)
  assert.equal(isBuiltinFieldOf('invoice', 'invoiceNo'), false)
  assert.equal(isBuiltinFieldOf('vehicle', 'invoiceType'), false)
  // 第 44 轮：锁定判定扩到 isLockedStatus（状态字段即使没有 builtin 标记也锁身份）
  // 第 85 轮：字段行统一由 StandardFieldConfigList 渲染 —— 父组件把 locked / deletable 传下去。
  // 第 91 轮：锁图标整体退场。内置字段只留「输入框/类型灰显 + 菜单删除项置灰」，
  // 菜单固定两项（复制可用 / 删除按需禁用），不再出现 🔒 这种需要解释的符号。
  const sfcl = readFileSync(new URL('../../components/business/StandardFieldConfigList.vue', import.meta.url), 'utf8')
  // 第 98 轮：deletable 口径扩到「可逆内置」（userBuiltin），菜单追加第三项内置/取消内置
  assert.match(panel, /deletable: !hardBuiltin && !locked && !userBuiltin && !used,/)
  assert.match(panel, /const deletable = !hardLocked && !builtinNow && !usedFields\.value\.has\(fd\?\.name\)/)
  assert.doesNotMatch(sfcl, /lock-on/, '操作列不得再渲染锁图标')
  assert.match(sfcl, /disabled: !deletable/, '不可删字段的删除项必须置灰而不是隐藏')
  // 底部不再有「新增字段名 + 添加」行（第 91 轮全站删除，新增统一走 操作 → 复制）
  const refBlock = panel.slice(panel.indexOf('<StandardFieldConfigList'),
    panel.indexOf('</StandardFieldConfigList>'))
  assert.ok(refBlock.length > 0)
  assert.doesNotMatch(refBlock, /新增字段名/)
  assert.doesNotMatch(refBlock, /:show-add=/)
  // 2026-10-18 终轮：明细子项全部放开（含标准子项）——锁定逻辑已整体移除
  assert.doesNotMatch(panel, /系统内置子项，不可删除/)
  assert.match(panel, /class="field-config-row sub-row"/)
  // 不再用「标准键字典」兜底把 invoiceNo/amount 也锁死
  assert.doesNotMatch(panel, /INVOICE_FIELD_LABELS, fd\.name/)
})

test('明细子项删除走冒泡二次确认；items 行无箭头、表头开关在第 101 轮补回', () => {
  // 冒泡确认
  const subBlock = panel.slice(panel.indexOf('class="field-config-row sub-row"'))
  // 第 92 轮：气泡统一到 CompactConfirm（紧凑单行 + 红底删除 + 文字取消）
  assert.match(subBlock.slice(0, 2400), /<CompactConfirm[\s\S]{0,300}removeSubField\(row\.fd, sf\)/)
  assert.match(subBlock.slice(0, 2400), /确定删除子项/)
  // 无展开箭头（点击字段名本体展开/收起）
  assert.doesNotMatch(panel, /fc-caret/, 'items 行不再渲染箭头图标')
  assert.match(panel, /class="fc-name fc-name-toggle"/)
  // 第 101 轮：items 行的「表头」开关**必须真实渲染**（不再空白占位），
  // 允许用户按需关闭「项目明细」在列表表头的显示。
  assert.match(panel, /itemsToggle: fd\?\.dataType === 'items'/)
  const sfclRows = readFileSync(new URL('../../components/business/StandardFieldConfigList.vue', import.meta.url), 'utf8')
  assert.doesNotMatch(sfclRows, /<span v-if="row\.itemsToggle" class="sfcf-blank"><\/span>/,
    '不得再用空白占位掩盖 items 行的表头开关')
  assert.match(sfclRows, /data-sfcf-default-switch/, '必须渲染真实表头开关')
})

test('子项 contract 扩展字段（enabled/builtin/desc/rule/regex）严格往返', () => {
  const raw = [
    { name: 'items', enabled: true, is_default: true, data_type: 'items', width: 0,
      sub_fields: [
        { key: 'spec', label: '规格型号', data_type: 'text', width: 120, builtin: true,
          rule: '取型号列', regex: '规格型号\\s*[:：]\\s*([A-Za-z0-9]+)' },
        { key: 'batch_no', label: '批次号', data_type: 'text', width: 0, enabled: false, desc: '生产批次' },
      ] },
  ]
  const fields = fromSubsPayload(raw)
  assert.equal(fields[0]!.subFields![0]!.builtin, true)
  assert.equal(fields[0]!.subFields![0]!.rule, '取型号列')
  assert.equal(fields[0]!.subFields![1]!.enabled, false)
  assert.equal(fields[0]!.subFields![1]!.desc, '生产批次')
  assert.deepEqual(toSubsPayload(fields), raw, '扩展字段必须零丢失往返')
})

test('默认值不下发：enabled=true / builtin=false 不污染存量结构', () => {
  const out = toSubsPayload([
    { name: 'items', enabled: true, isDefault: false, dataType: 'items', width: 0,
      subFields: [{ key: 'name', label: '项目名称', dataType: 'text', width: 0, enabled: true }] },
  ])
  assert.deepEqual((out[0] as any).sub_fields, [
    { key: 'name', label: '项目名称', data_type: 'text', width: 0 },
  ])
})
test('label（自定义中文表头）严格往返：name 身份不变，空 label 不下发', () => {
  const raw = [
    { name: 'invoice_date', label: '开票日', enabled: true, is_default: true, data_type: 'date', width: 0 },
    { name: 'invoice_no', enabled: true, is_default: false, data_type: 'text', width: 0 },
  ]
  const fields = fromSubsPayload(raw)
  assert.equal(fields[0]!.name, 'invoice_date')
  assert.equal(fields[0]!.label, '开票日')
  assert.equal(fields[1]!.label, undefined, '没有自定义表头时不产生 label')

  const back = toSubsPayload(fields)
  assert.equal(back[0]!.label, '开票日')
  assert.equal('label' in back[1]!, false, '空 label 必须省略，保持旧数据结构')
  assert.deepEqual(toSubsPayload(fromSubsPayload(back)), back, '往返必须严格互逆')
})

test('label 与 name 相同时不重复下发（语义等价去重）', () => {
  const out = toSubsPayload([
    { name: 'items', label: 'items', enabled: true, isDefault: false, dataType: 'items', width: 0 },
  ])
  assert.equal('label' in out[0]!, false)
})

// ---- 2026-10-18 终轮：明细子项去重 + 删除修复 ----

test('子项去重：同义键（税额 tax/tax_amount、单价 price/unit_price）视为同一项', () => {
  const subs: EditableSubField[] = [
    { key: 'tax_amount', label: '税额', dataType: 'number', width: 0 },
    { key: 'price', label: '单价', dataType: 'number', width: 0 },
  ]
  assert.ok(findDuplicateSubField(subs, { key: 'tax', label: '税额' }), 'tax 应判为 tax_amount 的同义项')
  assert.ok(findDuplicateSubField(subs, { key: 'unit_price', label: '单价(元)' }), 'unit_price 应判为 price 的同义项')
  assert.equal(findDuplicateSubField(subs, { key: 'plate_no', label: '车牌号' }), null, '不同语义不应误判')
})

test('子项去重：同列头也算重复（浮层里两列同名无法区分）', () => {
  const subs: EditableSubField[] = [{ key: 'batch_no', label: '备注', dataType: 'text', width: 0 }]
  const dup = findDuplicateSubField(subs, { key: 'memo', label: ' 备注 ' })
  assert.ok(dup)
  assert.equal(dup!.key, 'batch_no')
})

test('子项删除不再调用已删除的 isBuiltinSubField，并按 key 兜底移除', () => {
  const fn = panel.slice(panel.indexOf('function removeSubField'), panel.indexOf('function removeSubField') + 700)
  assert.doesNotMatch(fn, /isBuiltinSubField/, '上一轮删掉的函数不能再被调用（否则运行时报错→删不掉）')
  assert.match(fn, /s !== sf/, '按引用移除')
  assert.match(fn, /String\(s\?\.key \|\| ''\) !== key/, '按 key 兜底移除')
})

test('新增子项先查同义/同列头再落库', () => {
  const fn = panel.slice(panel.indexOf('function addSubField'), panel.indexOf('function addSubField') + 800)
  assert.match(fn, /findDuplicateSubField\(subs, \{ key, label \}\)/)
  assert.match(fn, /已存在/)
})

// ---- 2026-10-21：复制字段中文命名 + 可编辑 + 自动聚焦 ----

test('复制字段命名是「{中文名}_副本」递增，不再产出 tags_copy 英文键', () => {
  assert.equal(copyFieldUniqueName('标签', []), '标签_副本')
  assert.equal(copyFieldUniqueName('标签', ['标签_副本']), '标签_副本2')
  assert.equal(copyFieldUniqueName('标签', ['标签_副本', '标签_副本2']), '标签_副本3')
  // 空基名兜底为「字段」，绝不产出「_副本」这种裸前缀
  assert.equal(copyFieldUniqueName('', []), '字段_副本')
  // taken 同时收 name 与 label：表头撞名也算占用
  assert.equal(copyFieldUniqueName('备注', ['备注_副本']), '备注_副本2')
  // 复制「副本本身」时先剥尾部 _副本N，序号递增而不是层层嵌套
  //（否则真机上出现 甲方税号_副本_副本）
  assert.equal(copyFieldUniqueName('标签_副本', ['标签_副本']), '标签_副本2')
  assert.equal(copyFieldUniqueName('标签_副本2', ['标签_副本', '标签_副本2']), '标签_副本3')
})

test('duplicateField 用 copyFieldUniqueName 且不再拼 _copy 英文后缀', () => {
  const fn = panel.slice(panel.indexOf('function duplicateField'), panel.indexOf('function addField'))
  assert.match(fn, /copyFieldUniqueName\(/, '复制字段命名必须走中文副本命名')
  assert.doesNotMatch(fn, /_copy/, '禁止再生成 tags_copy 这类英文身份键')
  assert.match(fn, /已复制字段/)
})

test('字段名可编辑（t-input 绑定显示名），不再有只读 static 展示', () => {
  // 所有非 items 字段名都是输入框；显示值走 fieldEditOf（label 优先，契约键回退字典中文名）
  // 第 19 轮：字段行改为 row.fd（fieldRows 行序列），表达式随之外移一层
  assert.match(panel, /:model-value="fieldEditOf\(row\.fd\)"/, '输入框显示值必须走 fieldEditOf')
  assert.match(panel, /@update:model-value="[^"]*setFieldEdit/, '改名走 setFieldEdit（契约键只改表头）')
  assert.doesNotMatch(panel, /fc-name-static/, '字段名只读 static 展示已废除')
})

test('复制后自动聚焦新字段名输入框', () => {
  const fn = panel.slice(panel.indexOf('function duplicateField'), panel.indexOf('function addField'))
  assert.match(fn, /copyFieldUniqueName\(/)
  assert.match(fn, /nextTick/, '复制后需等待渲染再聚焦')
  assert.match(fn, /focus\(\)/, '复制后必须 focus 新字段名输入框')
  // 输入框注册 ref，供 duplicateField 聚焦
  assert.match(panel, /setFieldInputRef\(/)
})

// 大类汇总字段（mode=fee_group）的 members 必须无损往返：
// 它是「哪些细项属于这一列」的唯一依据，丢了就退化成「按大类名自动归并」，
// 用户在字段配置里关掉的细项会被重新算进汇总列（金额变大）。
test('费用清单大类汇总字段（fee_group + members）严格往返', () => {
  const raw = [
    {
      name: 'grp_system', label: '系统运行费用', enabled: true, is_default: true,
      data_type: 'number', width: 0, group: 'tenant:t1', group_label: '持睿汽车',
      source: {
        category: '市电账单', field: 'grp_system', mode: 'fee_group',
        group: '(4)系统运行费', group_label: '(4)系统运行费', label: '系统运行费用',
        members: ['item_(4)系统运行费|煤电容量电费', 'item_(4)系统运行费|燃气机组容量电费'],
      },
    },
  ]
  const round = toSubsPayload(fromSubsPayload(raw))
  assert.deepEqual(round, raw, 'fee_group 字段往返必须逐字段一致（含 members）')
  // 反向：members 不能在解析时被丢掉
  const parsed = fromSubsPayload(raw)[0]
  assert.equal(parsed.source?.mode, 'fee_group')
  assert.deepEqual(parsed.source?.members, raw[0].source.members)
})

test('toSubsPayload：列宽 60~600 持久化，0=自适应，越界夹紧（第 31 轮）', () => {
  const mk = (name: string, width: any): EditableField => ({
    name, enabled: true, isDefault: true, dataType: 'text', width,
  })
  const out = toSubsPayload([
    mk('许可证号', 180),   // 正常固定宽
    mk('业户名称', 0),     // 自适应
    mk('经营地址', 9999),  // 超上限 → 夹到 600
    mk('备注', 30),        // 低于下限 → 保持原值（由输入框 min 兜底，不静默放大）
  ])
  assert.equal(out[0].width, 180)
  assert.equal(out[1].width, 0)
  assert.equal(out[2].width, 600)
  assert.equal(out[3].width, 30)
})

// ---------------------------------------------------------------------------
// 默认列宽（第 44 轮：默认值统一为 0 = 自适应）
//
// 第 32 轮曾按数据类型给 160/120/260 的初始值，并在每次打开设置面板时把 0
// 覆盖成默认值 —— 用户把列宽改成 0 保存后，重开/刷新又跳回 160
// （真机图 3）。0 是合法配置（按内容自适应），必须是唯一默认值。
// ---------------------------------------------------------------------------

test('defaultFieldWidth：任何数据类型默认都是 0（按内容自适应）', () => {
  assert.equal(defaultFieldWidth('text'), 0)
  assert.equal(defaultFieldWidth('textarea'), 0)
  assert.equal(defaultFieldWidth('number'), 0)
  assert.equal(defaultFieldWidth('date'), 0)
  assert.equal(defaultFieldWidth('items'), 0)
  assert.equal(defaultFieldWidth(''), 0)
  assert.equal(defaultFieldWidth(undefined), 0)
  assert.equal(defaultFieldWidth('weird'), 0)
})

test('withDefaultFieldWidths：0 视为已配置，只给缺失键补 0', () => {
  const fields = [
    { name: '车牌号', enabled: true, isDefault: true, dataType: 'text', width: 0 },
    { name: '业户名称', enabled: true, isDefault: true, dataType: 'text', width: 220 },
    { name: '有效期止', enabled: true, isDefault: true, dataType: 'date', width: 0 },
    { name: '备注', enabled: true, isDefault: true, dataType: 'textarea' } as unknown as EditableField,
  ] as EditableField[]
  const out = withDefaultFieldWidths(fields)
  // 0 绝不能被改写（第 44 轮的核心 Bug）
  assert.equal(out[0].width, 0)
  assert.equal(out[1].width, 220) // 用户配置不被覆盖
  assert.equal(out[2].width, 0)
  assert.equal(out[3].width, 0) // 完全缺键 → 补 0
  // 原地修改：调用方拿到的是同一份数组，保存链路无需额外搬运
  assert.equal(out, fields)
})

test('第50轮：group/group_label 必须随 subs 落库（否则胶囊分组塌陷）', () => {
  const raw = [
    { name: '工号', enabled: true, is_default: true, data_type: 'text', width: 0,
      group: '在职信息', group_label: '在职信息' },
    { name: '证件号码', enabled: true, is_default: true, data_type: 'text', width: 0,
      group: '基本信息', group_label: '基本信息' },
  ]
  const round = toSubsPayload(fromSubsPayload(raw)) as any[]
  assert.deepEqual(round, raw, 'group / group_label 必须在往返中保留')
  // 无 group 的旧分类序列化结果不许多出字段
  const legacy = toSubsPayload(fromSubsPayload([{ name: 'x', enabled: true }])) as any[]
  assert.equal('group' in legacy[0], false)
})

// ---------------------------------------------------------------------------
// 第 58 轮：单分类模式保存后绝不折叠成空白（真机图 4）
// ---------------------------------------------------------------------------
test('singleCategory 保存后必须补开字段列表，且 editingId 失效时回退第一个分类', () => {
  const src = readFileSync(new URL('./FleetCertPanel.vue', import.meta.url), 'utf8')
    .replace(/\r\n/g, '\n')
  // 保存分支：direct 与 singleCategory 走同一条补开链路
  assert.match(src, /if \(directMode\.value \|\| props\.singleCategory\) \{\n\s+await nextTick\(\)/)
  // 常驻守卫：分类列表更新后 editingId 为空/失配就重新 startEdit
  assert.match(src, /watch\(groupItems, \(list\) => \{[\s\S]*?startEdit\(first\)/)
})
