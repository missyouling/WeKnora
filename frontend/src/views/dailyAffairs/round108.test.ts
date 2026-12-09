// 第 108 轮前端契约测试：新增「枚举」数据类型全链路
//   1 数据契约：enum_options / enum_multiple 双向往返不丢
//   2 配置抽屉：类型下拉含「枚举」、可展开、面板 1:1 对齐明细子字段
//   3 编辑抽屉：多选走 multiple select
//   4 列表 / 导出：数组枚举用「、」紧凑展示
//   5 提取 Schema：{{fields_schema}} 带可选值与单/多选标注
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import {
  fromSubsPayload,
  toSubsPayload,
  normalizeEnumOptions,
} from './fleetCategorySubs'
import { buildDetailFieldDefs } from './businessDetailForm'
import { buildExtractPrompt } from './demo/demoSettings'
import { buildFleetColumns } from './fleetColumns'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const DRAWER = read('./InvoiceCardSettingsDrawer.vue')
const DETAIL = read('./BusinessSplitDetailDrawer.vue')
const COLUMNS = read('./fleetColumns.ts')

/** 去注释后的源码（否定断言必须用它：注释会解释被删掉的旧实现）。 */
const code = (src: string) => src
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '')

// ---------------------------------------------------------------------------
// 1 数据契约
// ---------------------------------------------------------------------------

test('R108-1 枚举选项与多选开关双向往返不丢（含显式关闭的选项）', () => {
  const raw = [
    {
      name: 'education',
      label: '学历',
      enabled: true,
      is_default: false,
      data_type: 'enum',
      width: 0,
      enum_multiple: true,
      enum_options: [{ label: '小学' }, { label: '初中', enabled: false }, { label: '大学' }],
    },
  ]
  const fields = fromSubsPayload(raw)
  assert.equal(fields[0].enumMultiple, true, '多选开关必须进编辑态')
  assert.equal(fields[0].enumOptions?.length, 3, '三个选项必须完整搬入')
  assert.equal(fields[0].enumOptions?.[1].enabled, false, '显式关闭的选项必须保留 false')
  assert.deepEqual(
    toSubsPayload(fields),
    raw,
    '往返必须字节级互逆（多余键会让用户保存一次就污染库）',
  )
})

test('R108-2 空选项与缺省多选不下发（旧数据结构不被污染）', () => {
  const payload = toSubsPayload([
    {
      name: 'level',
      enabled: true,
      isDefault: false,
      dataType: 'enum',
      width: 0,
      enumMultiple: false,
      enumOptions: [],
    } as any,
  ])
  assert.equal(payload[0].enum_options, undefined, '空选项不得下发')
  assert.equal(payload[0].enum_multiple, undefined, 'false 不得下发')
})

test('R108-3 选项清洗：去空、去重、上限 50、单项 ≤40 字', () => {
  const out = normalizeEnumOptions([
    { label: '  小学  ' },
    { label: '小学' }, // 重复
    { label: '   ' }, // 空
    { label: 'a'.repeat(60) },
    '初中', // 脏数据：字符串形态
  ])
  assert.equal(out.length, 3, '重复与空值必须被剔除')
  assert.equal(out[0].label, '小学', '必须 trim')
  assert.equal(out[1].label.length, 40, '单项超过 40 字必须截断')
  assert.equal(out[2].label, '初中', '字符串形态必须兼容')
})

// ---------------------------------------------------------------------------
// 2 配置抽屉
// ---------------------------------------------------------------------------

test('R108-4 数据类型下拉必须含「枚举」（底层值 enum）', () => {
  const cfg = code(DRAWER)
  const at = cfg.indexOf('const dataTypeOptions')
  assert.ok(at > 0, '必须能定位 dataTypeOptions')
  const block = cfg.slice(at, at + 500)
  assert.match(block, /label:\s*'枚举',\s*value:\s*'enum'/, '必须提供「枚举 / enum」选项')
})

test('R108-5 枚举行可展开，且切成枚举时自动展开', () => {
  const cfg = code(DRAWER)
  assert.match(cfg, /f\.dataType === 'items' \|\| f\.dataType === 'enum'/,
    'expandableKeys 必须同时覆盖 items 与 enum')
  assert.match(cfg, /if \(type === 'enum'\)[\s\S]{0,160}expandedItems\.value = /,
    '新切成枚举必须自动展开，便于立即配置')
})

test('R108-6 枚举面板与明细子字段同一套网格坐标（列对齐）', () => {
  const cfg = code(DRAWER)
  const at = cfg.indexOf('.ics-enum-row')
  assert.ok(at > 0, '必须有 .ics-enum-row 行样式')
  const block = cfg.slice(at, at + 520)
  assert.match(block, /grid-template-columns:\s*24px minmax\(120px, 1fr\) 108px 58px 56px 60px 68px/,
    '列模板必须与主字段行完全相同')
  assert.match(block, /margin:\s*0 -11px 0 -35px/, '必须抵消 .ics-enum 的缩进，否则整列右移')
  // 面板主体：标题 + 计数 + 单选/多选 + 新增选项 + 空态
  assert.match(cfg, /class="ics-enum-title">枚举选项</, '顶栏标题必须是「枚举选项」')
  assert.match(cfg, /data-ics-enum-multiple/, '必须有单选 / 多选切换控件')
  assert.match(cfg, /data-ics-enum-add/, '必须有新增选项入口')
  assert.match(cfg, /data-ics-enum-empty/, '未配置时必须有空态')
  assert.match(cfg, /data-ics-enum-row/, '选项行必须有稳定标记')
})

// ---------------------------------------------------------------------------
// 3 编辑抽屉
// ---------------------------------------------------------------------------

test('R108-7 详情字段定义带上枚举选项（仅启用项）与多选标记', () => {
  const defs = buildDetailFieldDefs(
    [
      {
        name: 'education',
        label: '学历',
        enabled: true,
        is_default: false,
        data_type: 'enum',
        width: 0,
        enum_multiple: true,
        enum_options: [{ label: '小学' }, { label: '初中', enabled: false }, { label: '大学' }],
      },
    ],
    { fieldKeyOf: (n) => n, labelOf: (n) => n, isRemarkPart: () => false },
  )
  const f = defs.find((x) => x.name === 'education')
  assert.ok(f, '枚举字段必须出现在详情字段定义里')
  assert.deepEqual(f!.options, ['小学', '大学'], '只列启用项，禁用项不进下拉')
  assert.equal(f!.multiple, true, '多选标记必须透传')
})

test('R108-8 详情抽屉多选枚举必须渲染 multiple select', () => {
  const detail = code(DETAIL)
  assert.match(detail, /f\.multiple[\s\S]{0,80}:multiple="true"/, '必须按 multiple 渲染多选')
  assert.match(detail, /arrayValueOf\(f\.name\)/, '多选初值必须走数组归一')
  assert.match(detail, /normalizeArrayValue\(/, '多选写回必须归一到字符串数组')
})

// ---------------------------------------------------------------------------
// 4 列表 / 导出
// ---------------------------------------------------------------------------

test('R108-9 列表与目录导出：多选枚举用「、」紧凑展示', () => {
  const cols = buildFleetColumns(
    [{ name: 'education', label: '学历', enabled: true, is_default: true, data_type: 'enum', width: 0, enum_multiple: true, enum_options: [{ label: '高中' }, { label: '大学' }] }] as any,
    new Map<string, string>(),
  )
  const col = cols.find((c: any) => c.key === 'education')
  assert.ok(col, '枚举字段必须生成列表列')
  // 列取值按 FleetColumn.value(row) 读 row.data[name]
  assert.equal(col!.value({ data: { education: ['高中', '大学'] } } as any), '高中、大学', '数组必须用顿号连接')
  assert.equal(col!.value({ data: { education: '大学' } } as any), '大学', '单选值原样展示')
  assert.match(code(COLUMNS), /Array\.isArray\(v\)[\s\S]{0,120}join\('、'\)/,
    '列取值必须显式处理数组，不能落到 String(v) 输出 ["高中","大学"]')
})

// ---------------------------------------------------------------------------
// 5 提取 Schema
// ---------------------------------------------------------------------------

test('R108-10 提取 Prompt 必须写明枚举可选值与单/多选约束', () => {
  const tpl = buildExtractPrompt({
    scopeLabel: '员工',
    fields: [
      { name: 'education', label: '学历', dataType: 'enum', enabled: true,
        enumOptions: ['小学', '初中', '高中', '大学'], enumMultiple: false },
    ],
  })
  assert.match(tpl, /枚举\(单选\)，可选值：小学 \/ 初中 \/ 高中 \/ 大学/,
    '必须给出单选口径与完整可选值列表')
  const tplMulti = buildExtractPrompt({
    scopeLabel: '员工',
    fields: [
      { name: 'education', label: '学历', dataType: 'enum', enabled: true,
        enumOptions: ['高中', '大学'], enumMultiple: true },
    ],
  })
  assert.match(tplMulti, /枚举\(多选\)，可选值：高中 \/ 大学/, '多选必须换成多选口径')
})
