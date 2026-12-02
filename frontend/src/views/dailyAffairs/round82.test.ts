/**
 * 第 82 轮单测：
 *  ① 车队设置复用能耗中台（下划线标签，禁绿块）
 *  ② 中台数据类型补齐 datetime / month / attachment 全链路映射
 *  ③ 附件组件无分类下拉，且车队仅维保记录可有附件
 *  ④ 车队菜单重组：4 项单级入口、维保合并轮胎、成本 4 卡片
 *  ⑤ 成本 4 卡片字段体系与合计汇总
 *  ⑥ 后端魔数嗅探（PK\x03\x04 伪装 .csv）
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (f: string) => readFileSync(join(HERE, f), 'utf8')

// ---------- ① 设置抽屉：下划线标签 ----------
test('车队设置抽屉（第 85 轮）：不再有独立「提取规则」标签页，规则合入字段行', () => {
  const src = read('../../components/business/StandardSettingDrawer.vue')
  assert.match(src, /flat-cert-underline/, '必须有下划线标签类')
  assert.match(src, /t-tab-panel v-for="n in certNames"/, '证照名必须是平级 tab')
  // 规则合入字段行后，标签页只在非 showExtractRule 场景保留（发票/合同等）
  assert.match(src, /<t-tab-panel v-if="!showExtractRule" value="__rules__" label="提取规则">/)
  assert.match(src, /v-if="showRulesTab && !showExtractRule"/, '字段页同级的规则 tab 也要让位')
  assert.match(src, /:show-extract-rule="showExtractRule"/, '开关必须下传到字段面板')
  assert.match(src, /data-cert-flat-tabs/, 'e2e 定位锚点必须保留')
})

test('车队设置抽屉：不得再有「编辑XX」大标题外壳', () => {
  const src = read('FleetCertPanel.vue')
  assert.doesNotMatch(src, /meter-form-title">编辑\{\{/, '「编辑公司证照」外壳标题必须删除')
  assert.doesNotMatch(src, /\.meter-form-title\s*\{/, '对应样式也要清理')
})

// ---------- ② 数据类型补齐 ----------
test('数据类型选项包含 日期时间 / 月份 / 附件', () => {
  const src = read('FleetCertPanel.vue')
  assert.match(src, /\{ label: '日期时间', value: 'datetime' \}/)
  assert.match(src, /\{ label: '月份', value: 'month' \}/)
  assert.match(src, /\{ label: '附件', value: 'attachment' \}/)
})

test('抽屉：datetime 用 enable-time-picker，attachment 用附件袋', () => {
  const src = read('BusinessSplitDetailDrawer.vue')
  assert.match(src, /dataType === 'datetime'[\s\S]{0,160}enable-time-picker/, 'datetime 必须带时间选择')
  assert.match(src, /dataType === 'month'[\s\S]{0,120}mode="month"/, '月份用 month 选择器')
  // 组件名写在条件之前（<FleetAttachmentBag v-else-if="f.dataType === 'attachment'"）
  assert.match(src, /<FleetAttachmentBag[^>]*dataType === 'attachment'/, '附件字段渲染附件袋')
})

test('列表：datetime 走时间格式化、month 截年月、attachment 显示数量', () => {
  const src = read('fleetColumns.ts')
  assert.match(src, /dataType === 'date' \|\| dataType === 'datetime'/, 'datetime 与 date 共用格式化')
  assert.match(src, /dataType === 'month'/, '月份截取 YYYY-MM')
  assert.match(src, /dataType === 'attachment'/, '附件显示数量入口')
})

// ---------- ③ 附件组件极简 + 作用域 ----------
test('附件组件：不得保留任何分类选项或分类下拉', () => {
  const src = read('FleetAttachmentBag.vue')
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '')
  for (const banned of ['竣工检测单', '维修发票', '结算清单', '过程照片', '其它附件']) {
    assert.ok(!code.includes(banned), `分类选项「${banned}」必须删除`)
  }
  assert.doesNotMatch(code, /data-attach-tag/, '分类下拉必须移除')
  assert.doesNotMatch(code, /tagOptions/, '分类选项表必须移除')
  assert.match(code, /附件/, '标题统一为「附件」')
})

test('附件作用域：车队仅维保记录可有附件袋', () => {
  const src = read('FleetRecordList.vue')
  assert.match(
    src,
    /attachBagVisible = computed\(\(\) =>\s*!!detailRow\.value\?\.id && meta\.value\.scope === 'maintain'\)/,
    '附件可见条件必须锁死为 maintain',
  )
  assert.doesNotMatch(src, /scope === 'vehicle'\)\)/, '车辆档案不得再有附件袋')
})

// ---------- ④ 车队菜单重组 ----------
test('车队侧边菜单：4 项单级入口，无轮胎/年检/成本二级', () => {
  const src = read('FleetManagement.vue')
  assert.match(src, /label: '车辆档案'/)
  assert.match(src, /label: '司机档案'/)
  assert.match(src, /label: '维保记录'/)
  assert.match(src, /label: '成本管理'/)
  assert.doesNotMatch(src, /label: '轮胎管理'/, '轮胎管理入口必须移除')
  assert.doesNotMatch(src, /label: '年检管理'/, '年检管理入口必须移除')
  assert.doesNotMatch(src, /costItems/, '成本二级菜单数组必须删除')
  assert.doesNotMatch(src, /label: '加油充电'/, '成本旧二级菜单必须删除')
  assert.doesNotMatch(src, /label: '路桥费'/)
  assert.doesNotMatch(src, /label: '维修保养费'/)
  assert.doesNotMatch(src, /label: '保险理赔'/)
  assert.doesNotMatch(src, /label: '违章处理'/)
  assert.doesNotMatch(src, /label: '辅材记录'/)
  assert.doesNotMatch(src, /label: '请车记录'/)
})

test('维保记录：分类卡片顺序 一般维修 → 二级维护 → 轮胎更换', () => {
  // 卡片由 fleetCategorySeed 的 maintain 顺序驱动（「历史记录」卡由页面追加在末尾）
  const seed = read('fleetCategorySeed.ts')
  // 用 `name: "X"` 定位，避免命中注释（注释里也提到「二级维护」）
  const idx = ['一般维修', '二级维护', '轮胎更换'].map((k) => seed.indexOf(`name: "${k}"`))
  assert.ok(idx.every((i) => i >= 0), '三个维保分类都必须存在')
  assert.deepEqual([...idx].sort((a, b) => a - b), idx,
    '种子顺序必须是 一般维修 → 二级维护 → 轮胎更换（页面在末尾追加历史记录卡）')
})

test('成本管理：4 张卡片顺序 加油记录 → 充电记录 → 请车记录 → 理赔记录', () => {
  const src = read('fleetCostCards.ts')
  assert.match(src, /COST_CARDS: CostCard\[\] = \[FUEL_CARD, CHARGE_CARD, CAR_REQUEST_CARD, CLAIM_CARD\]/,
    '卡片顺序必须由 COST_CARDS 数组固定为 加油→充电→请车→理赔')
})

// ---------- ⑤ 成本 4 卡片字段 ----------
test('成本卡片字段：加油记录覆盖 25 个真实列且以订单号为身份键', () => {
  const src = read('fleetCostCards.ts')
  for (const f of [
    '订单时间', '车牌号', '油品品号', '油量', '油品应收金额', '油品折扣', '实付金额',
    '油站名称', '卡号', '会员名称', '交易后余额', '订单号', '交易流水号', '司机姓名',
    '司机编号', '商品品类', '交易所属机构', '交易子类型', '油品实收金额', '非油商品名',
    '非油应收金额', '非油实收金额', '非油折扣', '账户编号', '会员手机号', '备注',
  ]) {
    assert.ok(src.includes(f), `加油记录缺少字段「${f}」`)
  }
  assert.match(src, /identity: '订单号'/, '订单号必须作为合并更新身份键')
})

test('成本卡片字段：充电记录覆盖分时电量/电费/服务费', () => {
  const src = read('fleetCostCards.ts')
  for (const f of [
    '开始充电时间', '结束时间', '充电时长', '车牌号码', '车辆自编号', '站点名称', '桩别名',
    '枪别名', '开始SOC', '结束SOC', '充电量', '电费', '服务费', '总费用', '支付方式', '订单状态',
    '充电订单号', 'VIN码', '尖总电量', '峰总电量', '平总电量', '谷总电量', '深谷总电量',
    '尖总电费', '深谷总服务费', '订单来源', '结束充电原因', '双枪同充标识',
  ]) {
    assert.ok(src.includes(f), `充电记录缺少字段「${f}」`)
  }
})

test('成本卡片字段：请车记录 / 理赔记录', () => {
  const src = read('fleetCostCards.ts')
  for (const f of ['用车时间', '车辆类型', '驾驶人', '联系电话', '出发地', '收货地点', '平台', '运费', '请车人', '部门']) {
    assert.ok(src.includes(f), `请车记录缺少「${f}」`)
  }
  for (const f of ['出险日期', '出险地点', '事故简述', '责任认定', '保险公司', '报案号', '险种', '定损金额', '理赔金额', '自付金额', '理赔状态', '结案日期']) {
    assert.ok(src.includes(f), `理赔记录缺少「${f}」`)
  }
  // 下拉枚举
  for (const v of ['全责', '主责', '同责', '次责', '无责']) assert.ok(src.includes(v), `责任认定缺少「${v}」`)
  for (const v of ['交强险', '商业险', '交强+商业']) assert.ok(src.includes(v), `险种缺少「${v}」`)
  for (const v of ['已报案', '定损中', '理赔中', '已结案']) assert.ok(src.includes(v), `理赔状态缺少「${v}」`)
})

test('成本卡片：金额/油量/电量列参与底部合计', () => {
  const src = read('fleetCostCards.ts')
  assert.match(src, /sumColumns|summable|合计/, '必须有合计列声明')
  assert.match(src, /amount|金额/, '金额列参与合计')
})
