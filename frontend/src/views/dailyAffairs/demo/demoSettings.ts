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
}

export interface PromptField {
  name: string
  label: string
  dataType: string
  enabled?: boolean
  required?: boolean
  group?: string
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
export function buildExtractPrompt(input: {
  scopeLabel: string
  fields: readonly PromptField[]
  rules?: Record<string, string>
}): string {
  const enabled = input.fields.filter((f) => f.enabled !== false)
  if (!enabled.length) return ''
  const scope = String(input.scopeLabel || '').trim()
  const head = scope
    ? `请从「${scope}」原文中提取以下字段，按字段名原样回填；原文未出现的字段留空，不要推测。`
    : '请从原文中提取以下字段，按字段名原样回填；原文未出现的字段留空，不要推测。'

  const lines = enabled.map((f, i) => {
    const type = DATA_TYPE_LABEL[f.dataType] || f.dataType || '单行文本'
    const tags = [type]
    if (f.required) tags.push('必填')
    const rule = String(input.rules?.[f.name] || '').trim()
    const tail = rule ? `，兜底正则 ${rule}` : ''
    return `${i + 1}. ${f.label || f.name}（${tags.join('，')}${tail}）`
  })

  return `${head}\n\n${lines.join('\n')}`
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
