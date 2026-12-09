/**
 * Demo 设置抽屉的纯逻辑（第 91 轮，沙盒专属）。
 *
 * 为什么单独成文件：设置抽屉的「子分类 → 基础/扩展分区」「动态 Prompt 生成」
 * 「复制字段命名」都是有明确输入输出的规则，放在组件里只能靠真机截图判断对错。
 * 抽成纯函数后可被 `round91.test.ts` 直接覆盖，组件只负责渲染。
 *
 * §12 沙盒隔离：本文件只被 `StandardMidplatformDemo.vue` 引用，
 * 不进入任何生产模块的依赖链。
 */

/** 面板内部纵向分区顺序：基础字段在上，扩展字段在下。 */
export const SETTING_SECTIONS = [
  { key: 'base', label: '基础字段' },
  { key: 'ext', label: '扩展字段' },
] as const

export type SettingSectionKey = (typeof SETTING_SECTIONS)[number]['key']

/** 数据类型 → 中文名（Prompt 里必须写人话，不能出现 `text` / `amount` 之类的内部标识）。 */
export const DATA_TYPE_LABEL: Record<string, string> = {
  text: '单行文本',
  textarea: '多行文本',
  number: '数字',
  amount: '金额',
  date: '日期',
  datetime: '日期时间',
  month: '月份',
  status: '状态',
  attachment: '附件',
  /** 第 108 轮：枚举。真实类型行会再拼上可选值与单/多选口径。 */
  enum: '枚举',
}

export interface PromptField {
  name: string
  label: string
  dataType: string
  enabled?: boolean
  required?: boolean
  group?: string
  /**
   * 枚举可选值（仅 dataType=enum，第 108 轮）。
   *
   * 必须出现在提示词里：只写「枚举」而不给范围时，模型会自由发挥
   * （把「大学」写成「本科」），值落到下拉之外，编辑抽屉回显就是空白。
   */
  enumOptions?: readonly string[]
  /** 枚举是否多选；缺省 = 单选。 */
  enumMultiple?: boolean
}

/** 按基础 / 扩展把字段切成两段，保持各自原有顺序（顺序即用户拖拽后的顺序）。 */
export function splitFieldSections<T extends { group?: string }>(
  fields: readonly T[],
): Array<{ key: SettingSectionKey; label: string; fields: T[] }> {
  return SETTING_SECTIONS.map((sec) => ({
    key: sec.key,
    label: sec.label,
    fields: fields.filter((f) => (f.group || 'base') === sec.key),
  }))
}

/**
 * 根据当前子分类**实际启用**的字段、数据类型与字段级正则动态生成提取 Prompt。
 *
 * 规则：
 *  1. 只写启用字段（禁用字段不应出现在提示里，否则会诱导模型多提字段）；
 *  2. 每行形如 `1. 名称（单行文本，必填）`；
 *  3. 配了正则的字段追加「兜底正则」，让模型知道该字段允许被正则二次命中；
 *  4. 没有任何启用字段时返回空串（组件据此显示占位提示，而不是编一句假话）。
 */
/**
 * 提取 Prompt 的两个**必需**占位变量 —— 与后端 Go 提取器的替换契约一致：
 *  · `{{fields_schema}}`：`service.BuildFieldsSchema` 生成的 JSON Schema（字段名 + 类型），
 *    字段的「规则 / 兜底正则」由下面的字段清单行负责描述；
 *  · `{{document_text}}`：文档原文注入点（`BuildExtractSystemPrompt` 会把它包成
 *    `<document>…</document>`，再由提取链路填入正文）。
 *
 * 少任何一个都不行：缺 schema 时后端只会用 `EnsureFieldsSchemaSlot` 在末尾补一段
 * 光秃秃的 schema，用户写的口径全部失效；缺 document_text 时提示词里根本没有原文位置。
 */
export const PROMPT_SLOTS = ['{{fields_schema}}', '{{document_text}}'] as const

/**
 * 根据当前子分类**实际启用**的字段、数据类型与字段级正则动态生成提取 Prompt。
 *
 * 规则：
 *  1. 只写启用字段（禁用字段不应出现在提示里，否则会诱导模型多提字段）；
 *  2. 每行形如 `1. 名称（单行文本，必填）`；
 *  3. 配了正则的字段追加「兜底正则」，让模型知道该字段允许被正则二次命中；
 *  4. 没有任何启用字段时返回空串（组件据此显示占位提示，而不是编一句假话）；
 *  5. 生成结果**必须同时包含** `{{fields_schema}}` 与 `{{document_text}}`
 *     （第 93 轮修正：第 92 轮的默认模板只有自然语言，没有插槽，
 *      点「恢复默认模板」后高级参数实际不生效）。
 */
export function buildExtractPrompt(input: {
  scopeLabel: string
  fields: readonly PromptField[]
  rules?: Record<string, string>
}): string {
  const enabled = input.fields.filter((f) => f.enabled !== false)
  if (!enabled.length) return ''
  const scope = String(input.scopeLabel || '').trim()
  const subject = scope ? `「${scope}」` : '当前单据'

  const lines = enabled.map((f, i) => {
    // 枚举：类型描述直接换成「枚举(单选)，可选值：[…]」，
    // 不再拼「枚举，枚举(单选)…」这种同词重复。
    const opts = (f.enumOptions || []).map((o) => String(o ?? '').trim()).filter(Boolean)
    const type = f.dataType === 'enum' && opts.length
      ? `枚举(${f.enumMultiple ? '多选' : '单选'})，可选值：${opts.join(' / ')}`
      : DATA_TYPE_LABEL[f.dataType] || f.dataType || '单行文本'
    const tags = [type]
    if (f.required) tags.push('必填')
    const rule = String(input.rules?.[f.name] || '').trim()
    const tail = rule ? `，兜底正则 ${rule}` : ''
    return `${i + 1}. ${f.label || f.name}（${tags.join('，')}${tail}）`
  })

  return [
    `你是一个${subject}信息提取助手，负责从上传文档中提取结构化字段。`,
    '',
    '【提取原则】',
    '1. 只提取文档中真实出现的内容；文档没有的字段一律留空（数组留 []、数字留 0），严禁编造或推测。',
    '2. 日期统一为 YYYY-MM-DD；金额与数字只保留数值本体，去掉千分位逗号与货币符号。',
    '3. 同一字段在文档中多次出现时取信息最完整的一处；严格按字段的「规则 / 兜底正则」取值。',
    '',
    '【字段与规则】',
    '{{fields_schema}}',
    '',
    '【字段口径】',
    lines.join('\n'),
    '',
    '【待提取文档】',
    '{{document_text}}',
  ].join('\n')
}

/** 高级模板缺失的必需占位变量（空数组表示模板完整）。 */
export function missingPromptSlots(template: string): string[] {
  const tpl = String(template || '')
  return PROMPT_SLOTS.filter((slot) => !tpl.includes(slot))
}

/**
 * 复制字段的命名：`原名-副本`，被占用时递增 `-副本2`、`-副本3`…
 * 与生产 `fleetCategorySubs.ts` 的命名口径保持一致，避免两处出现 `_copy` 这种英文键。
 */
export function nextCopyFieldName(base: string, taken: readonly string[]): string {
  const root = String(base || '字段').trim() || '字段'
  const used = new Set(taken)
  const first = `${root}-副本`
  if (!used.has(first)) return first
  let i = 2
  while (used.has(`${root}-副本${i}`)) i += 1
  return `${root}-副本${i}`
}
