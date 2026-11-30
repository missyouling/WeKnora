/**
 * 成本管理 4 卡片的字段体系（第 82 轮）。
 *
 * 设计口径：
 *   · 字段名即 data key（中文直存，与车队其它分类一致，少一层映射）；
 *   · `default: true` = 默认上表头（对应 FleetCategorySub.is_default）；
 *   · `filterable` = 默认出现在筛选栏（每卡 2~3 个高频字段）；
 *   · `sum` = 参与底部合计行（金额/油量/电量）；
 *   · `identity` = 合并更新的去重身份键（重复导入幂等不翻倍）。
 *
 * 数据来源：
 *   · 加油记录 —— 中石油导出样表「消费明细_2026-11-02 (1).csv」（25 列）
 *   · 充电记录 —— 京能新能源导出样表「订单流水-2026-11-30 09_51_51.xlsx」
 *   · 请车记录 / 理赔记录 —— 手工台账
 */

export type CostFieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'amount'
  | 'date'
  | 'datetime'
  | 'month'
  | 'attachment'

export interface CostField {
  /** 字段名（同时是 data key 与表头默认文案） */
  name: string
  type: CostFieldType
  /** 默认显示在列表表头 */
  default?: boolean
  /** 默认出现在筛选栏 */
  filterable?: boolean
  /** 参与底部合计 */
  sum?: boolean
  /** 下拉枚举值（责任认定 / 险种 / 理赔状态） */
  options?: string[]
  /** 表头别名（导入时兼容中英文括号与单位后缀） */
  aliases?: string[]
  /** 默认值（如 平台 = 货拉拉） */
  fallback?: string
}

export interface CostCard {
  /** 卡片 key（record_type 之外的子分类名） */
  name: string
  /** 合并更新的身份键 */
  identity: string
  /** 导入时使用的 Sheet 名（xlsx 多 Sheet 场景） */
  sheet?: string
  fields: CostField[]
}

// ---------------------------------------------------------------------------
// ① 加油记录 —— 中石油消费明细（25 列，剔除原表「序号」）
// ---------------------------------------------------------------------------
export const FUEL_CARD: CostCard = {
  name: '加油记录',
  identity: '订单号',
  sheet: '消费记录',
  fields: [
    // 默认表头核心列
    { name: '订单时间', type: 'datetime', default: true, filterable: true,
      aliases: ['交易时间', '加油时间', '订单日期'] },
    { name: '车牌号', type: 'text', default: true, filterable: true },
    { name: '油品品号', type: 'text', default: true, aliases: ['油品', '油品名称'] },
    { name: '油量', type: 'number', default: true, sum: true, aliases: ['油量（升）', '油量(升)', '数量'] },
    { name: '油品应收金额', type: 'amount', default: true, filterable: true,
      aliases: ['油品应收金额（元）', '油品应收金额(元)', '应收金额'] },
    { name: '油品折扣', type: 'amount', default: true, sum: true, aliases: ['油品折扣（元）', '折扣'] },
    { name: '实付金额', type: 'amount', default: true, sum: true,
      aliases: ['实付金额（元）', '实付金额(元)', '实收金额', '实付'] },
    { name: '油站名称', type: 'text', default: true, filterable: true, aliases: ['油站', '加油站'] },
    { name: '卡号', type: 'text', default: true },
    { name: '会员名称', type: 'text', default: true },
    { name: '交易后余额', type: 'amount', default: true, aliases: ['交易后余额（元）', '余额'] },
    // 其余启用列（默认隐藏表头，导入时全量提取入库）
    { name: '订单号', type: 'text' },
    { name: '交易流水号', type: 'text' },
    { name: '司机姓名', type: 'text' },
    { name: '司机编号', type: 'text' },
    { name: '商品品类', type: 'text' },
    { name: '交易所属机构', type: 'text' },
    { name: '交易子类型', type: 'text' },
    { name: '油品实收金额', type: 'amount', aliases: ['油品实收金额（元）'] },
    { name: '非油商品名', type: 'text' },
    { name: '非油应收金额', type: 'amount', aliases: ['非油应收金额（元）'] },
    { name: '非油实收金额', type: 'amount', aliases: ['非油实收金额（元）'] },
    { name: '非油折扣', type: 'amount', aliases: ['非油折扣（元）'] },
    { name: '账户编号', type: 'text' },
    { name: '会员手机号', type: 'text', aliases: ['手机号'] },
    { name: '备注', type: 'textarea' },
  ],
}

// ---------------------------------------------------------------------------
// ② 充电记录 —— 京能新能源订单流水（含尖峰平谷深谷分时）
// ---------------------------------------------------------------------------
export const CHARGE_CARD: CostCard = {
  name: '充电记录',
  identity: '充电订单号',
  fields: [
    { name: '开始充电时间', type: 'datetime', default: true, filterable: true, aliases: ['开始时间'] },
    { name: '结束时间', type: 'datetime', default: true, aliases: ['结束充电时间'] },
    { name: '充电时长', type: 'text', default: true },
    { name: '车牌号码', type: 'text', default: true, filterable: true, aliases: ['车牌号'] },
    { name: '车辆自编号', type: 'text', default: true },
    { name: '站点名称', type: 'text', default: true, filterable: true },
    { name: '桩别名', type: 'text', default: true },
    { name: '枪别名', type: 'text', default: true },
    { name: '开始SOC', type: 'number', default: true, aliases: ['开始soc'] },
    { name: '结束SOC', type: 'number', default: true, aliases: ['结束soc'] },
    { name: '充电量', type: 'number', default: true, sum: true,
      aliases: ['充电量(KWH)', '充电量（KWH）', '充电量(kwh)', '充电量（kwh）'] },
    { name: '电费', type: 'amount', default: true, sum: true, aliases: ['电费(元)', '电费（元）'] },
    { name: '服务费', type: 'amount', default: true, sum: true, aliases: ['服务费(元)', '服务费（元）'] },
    { name: '总费用', type: 'amount', default: true, sum: true, aliases: ['总费用(元)', '总费用（元）'] },
    { name: '支付方式', type: 'text', default: true },
    { name: '订单状态', type: 'text', default: true },
    // 其余启用列
    { name: '充电订单号', type: 'text' },
    { name: '运营商', type: 'text' },
    { name: '桩编号', type: 'text' },
    { name: '枪编号', type: 'text' },
    { name: '手机号', type: 'text' },
    { name: '充电卡号', type: 'text' },
    { name: '物理充电卡号', type: 'text' },
    { name: 'VIN码', type: 'text', aliases: ['VIN'] },
    { name: '尖总电量', type: 'number' },
    { name: '峰总电量', type: 'number' },
    { name: '平总电量', type: 'number' },
    { name: '谷总电量', type: 'number' },
    { name: '深谷总电量', type: 'number' },
    { name: '尖总电费', type: 'amount' },
    { name: '峰总电费', type: 'amount' },
    { name: '平总电费', type: 'amount' },
    { name: '谷总电费', type: 'amount' },
    { name: '深谷总电费', type: 'amount' },
    { name: '尖总服务费', type: 'amount' },
    { name: '峰总服务费', type: 'amount' },
    { name: '平总服务费', type: 'amount' },
    { name: '谷总服务费', type: 'amount' },
    { name: '深谷总服务费', type: 'amount' },
    { name: '订单来源', type: 'text' },
    { name: '结束充电原因', type: 'text' },
    { name: '双枪同充标识', type: 'text' },
    { name: '车辆扩展信息', type: 'text' },
    { name: '备注', type: 'textarea' },
  ],
}

// ---------------------------------------------------------------------------
// ③ 请车记录 —— 货拉拉等外部平台送货请车台账
// ---------------------------------------------------------------------------
export const CAR_REQUEST_CARD: CostCard = {
  name: '请车记录',
  identity: '用车时间',
  fields: [
    { name: '用车时间', type: 'datetime', default: true, filterable: true },
    { name: '车牌号', type: 'text', default: true, filterable: true },
    { name: '车辆类型', type: 'text', default: true },
    { name: '驾驶人', type: 'text', default: true },
    { name: '联系电话', type: 'text', default: true },
    { name: '出发地', type: 'text', default: true },
    { name: '收货地点', type: 'text', default: true },
    { name: '平台', type: 'text', default: true, filterable: true, fallback: '货拉拉' },
    { name: '运费', type: 'amount', default: true, sum: true },
    { name: '请车人', type: 'text', default: true },
    { name: '部门', type: 'text', default: true },
    { name: '备注', type: 'textarea', default: true },
    // 其余启用列
    { name: '货物说明', type: 'text' },
    { name: '结算方式', type: 'text' },
    { name: '报销状态', type: 'text' },
  ],
}

// ---------------------------------------------------------------------------
// ④ 理赔记录 —— 车辆出险报保险台账
// ---------------------------------------------------------------------------
export const CLAIM_CARD: CostCard = {
  name: '理赔记录',
  identity: '报案号',
  fields: [
    { name: '出险日期', type: 'date', default: true, filterable: true },
    { name: '车牌号', type: 'text', default: true, filterable: true },
    { name: '驾驶人', type: 'text', default: true },
    { name: '出险地点', type: 'text', default: true },
    { name: '事故简述', type: 'text', default: true },
    { name: '责任认定', type: 'text', default: true,
      options: ['全责', '主责', '同责', '次责', '无责'] },
    { name: '保险公司', type: 'text', default: true },
    { name: '报案号', type: 'text', default: true },
    { name: '险种', type: 'text', default: true, options: ['交强险', '商业险', '交强+商业'] },
    { name: '定损金额', type: 'amount', default: true, sum: true },
    { name: '理赔金额', type: 'amount', default: true, sum: true },
    { name: '自付金额', type: 'amount', default: true, sum: true },
    { name: '理赔状态', type: 'text', default: true, filterable: true,
      options: ['已报案', '定损中', '理赔中', '已结案'] },
    { name: '结案日期', type: 'date', default: true },
    { name: '备注', type: 'textarea', default: true, sum: false },
  ],
}

/** 成本管理 4 张卡片（顺序即卡片顺序）。 */
export const COST_CARDS: CostCard[] = [FUEL_CARD, CHARGE_CARD, CAR_REQUEST_CARD, CLAIM_CARD]

/** 按卡片名取定义。 */
export function costCardOf(name: string): CostCard | undefined {
  return COST_CARDS.find((c) => c.name === name)
}

/** 该卡片的合计列名（参与底部合计行）。 */
export function sumColumnsOf(name: string): string[] {
  return (costCardOf(name)?.fields || []).filter((f) => f.sum).map((f) => f.name)
}

/** 该卡片的默认表头列名。 */
export function defaultColumnsOf(name: string): string[] {
  return (costCardOf(name)?.fields || []).filter((f) => f.default).map((f) => f.name)
}

/**
 * 表头别名归一：去掉单位括号、统一全半角、去空白。
 *
 * `实付金额（元）` → `实付金额`；`充电量(KWH)` → `充电量`；`开始soc` → `开始SOC`。
 * 导入时对每一列表头跑一次，再与 `name + aliases` 做大小写不敏感匹配。
 */
export function normalizeHeader(raw: string): string {
  let s = String(raw ?? '').trim()
  // 去掉末尾的单位括号：全角（）与半角()都处理
  s = s.replace(/[（(][^）)]*[）)]\s*$/, '')
  // 全角括号转半角，去掉所有空白
  s = s.replace(/（/g, '(').replace(/）/g, ')').replace(/\s+/g, '')
  return s
}

/** 某字段的所有可接受表头（原名 + 别名），已归一。 */
export function acceptedHeadersOf(f: CostField): string[] {
  return [f.name, ...(f.aliases || [])].map(normalizeHeader)
}

/**
 * 把导入表头映射到字段名：返回 `{ 列索引: 字段名 }`。
 *
 * 匹配顺序：先精确（归一后），再大小写不敏感；同一字段只取第一列。
 */
export function mapHeaders(fields: CostField[], headers: string[]): Record<number, string> {
  const out: Record<number, string> = {}
  const used = new Set<string>()
  const normalized = headers.map(normalizeHeader)
  // 第一轮：精确匹配
  for (const f of fields) {
    const accept = acceptedHeadersOf(f)
    const idx = normalized.findIndex((h, i) => !(i in out) && accept.includes(h))
    if (idx >= 0 && !used.has(f.name)) { out[idx] = f.name; used.add(f.name) }
  }
  // 第二轮：大小写不敏感（开始soc ↔ 开始SOC）
  for (const f of fields) {
    if (used.has(f.name)) continue
    const accept = acceptedHeadersOf(f).map((x) => x.toLowerCase())
    const idx = normalized.findIndex((h, i) => !(i in out) && accept.includes(h.toLowerCase()))
    if (idx >= 0) { out[idx] = f.name; used.add(f.name) }
  }
  return out
}
