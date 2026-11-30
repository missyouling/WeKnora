// 车队分类的**前端同步种子**（与后端 seed 同源，见 fleet_record_category_seed.go
// 与 knowledge_fleet_document.go 的内置证照定义）。
//
// 为什么需要这份数据（第 34 轮）：
//   分类原先只能通过 `/fleet/categories` 异步拉取。首屏第 1 帧 `menuCategories`
//   是空数组 → `activeSubs` 为空 → 表头只剩复选框与两个系统保留列、KPI 卡片只剩
//   「历史记录」一张，接口回来后才「蹦」出其余卡片与业务列
//   （真机：先 2 张卡停顿一下再出全部、表头先只有 2 列）。
//
// 有了同步种子，第 1 帧就能算出完整卡片组与完整表头；接口返回后用服务端数据
// **整体替换**（服务端是权威：用户可能在设置里改了字段/顺序/启停），
// 所以这里只是「首屏占位」，不会覆盖用户配置。
//
// 维护约定：字段清单必须与后端种子保持一致；`fleetCategorySeed.test.ts` 会校验
// 每个 scope 都有分类、分类字段非空、且每个菜单都能派生 >= 6 个业务列。
import type { FleetCategorySub } from './fleetCategorySubs'
import { COST_CARDS } from './fleetCostCards'

/**
 * 成本管理 4 卡片的分类种子（第 82 轮）。
 *
 * 用 fleetCostCards.ts 作为唯一字段源，避免「卡片字段」与「导入映射」
 * 维护两份清单后逐渐漂移。data_type 直接透传，is_default / filterable
 * 由 CostField 的 default / filterable 决定。
 */
function costCardSeeds(): FleetCategorySeed[] {
  return COST_CARDS.map((card) => ({
    name: card.name,
    subs: card.fields.map((fd) => ({
      name: fd.name,
      label: fd.name,
      data_type: fd.type,
      is_default: fd.default === true,
      filterable: fd.filterable === true,
      enabled: true,
      width: 0,
    })) as FleetCategorySub[],
  }))
}

export interface FleetCategorySeed {
  name: string
  subs: FleetCategorySub[]
}

interface FieldOpts {
  dataType?: FleetCategorySub['data_type']
  /** 列表默认展示（后端 def(...)）。 */
  def?: boolean
  /** 筛选栏可见（后端 filt(...)）。 */
  filt?: boolean
}

/** 字段构造：与后端 `def(txt(...))` / `filt(def(...))` 一一对应。 */
function f(name: string, opts: FieldOpts = {}): FleetCategorySub {
  return {
    name,
    enabled: true,
    data_type: opts.dataType || 'text',
    is_default: opts.def === true,
    filterable: opts.filt === true,
    // 列宽默认 0 = 按内容自适应（第 44 轮统一口径，与发票/能耗一致）。
    // 显式写出来，避免又有人在中间层「补一个看起来更好看的默认宽度」。
    width: 0,
  }
}


/** 各 scope 的默认分类（顺序即卡片顺序 / 左侧菜单顺序）。 */
export const FLEET_CATEGORY_SEEDS: Record<string, FleetCategorySeed[]> = {
  // ---- driver ----
  "driver": [
    {
      name: "驾驶证",
      subs: [
        f("驾驶证号", { def: true }), f("司机姓名", { def: true, filt: true }),
        f("性别", { def: true }), f("国籍"),
        f("住址", { def: true }), f("出生日期"),
        f("初次领证日期", { def: true }), f("准驾车型", { def: true }),
        f("有效期起", { def: true }), f("有效期止", { def: true }),
        f("档案编号", { filt: true }), f("发证机关", { def: true }),
        f("驾驶证状态", { def: true }), f("记录"),
      ],
    },
    {
      name: "从业资格证",
      subs: [
        f("司机姓名", { def: true, filt: true }), f("从业资格证号", { def: true }),
        f("住址", { def: true }), f("从业资格类别", { def: true }),
        f("发证机关", { def: true }), f("有效期止", { def: true }),
        f("考核时间", { def: true }), f("证件状态", { def: true, filt: true }),
        f("备注"),
      ],
    },
  ],
  // ---- fleet-cost（第 82 轮：4 张卡片，字段由 fleetCostCards.ts 单一来源派生）----
  "fleet-cost": costCardSeeds(),
  // ---- maintain ----
  // 第 78 轮：维保记录收敛为 2 个核心业务分类。
  // 原「合格证」并入「二级维护」（二级维护竣工出厂合格证 + 质量保证卡本就是同一份单据），
  // 存量「合格证」记录由后端 hrReconfigMaintenance78 平滑映射，零丢失。
  "maintain": [
    {
      name: "一般维修",
      subs: [
        // 基本信息（10）
        f("结算单号", { def: true, filt: true }), f("车牌号", { def: true, filt: true }),
        f("进厂日期", { dataType: "date" }), f("结算日期", { dataType: "date", def: true }),
        f("挂账单位", { def: true }), f("里程", { dataType: "number" }),
        f("车型"), f("车架号"), f("发动机号"),
        f("维修项目摘要", { def: true }),
        // 费用汇总（7）
        f("工时费", { dataType: "amount", def: true }), f("材料费", { dataType: "amount", def: true }),
        f("管理费", { dataType: "amount" }), f("其它费", { dataType: "amount", def: true }),
        f("实际应收", { dataType: "amount", def: true }),
        f("结算方式"), f("接车人"),
        // 承修单位（6）
        f("承修单位", { def: true }), f("承修电话"), f("承修地址"),
        f("开户行"), f("银行账号"), f("操作员"),
      ],
    },
    {
      name: "二级维护",
      subs: [
        // 合格证信息（10）
        f("合格证编号", { def: true, filt: true }), f("托修方"),
        f("维修类别", { def: true, filt: true }), f("合格证类型"),
        f("维修合同编号"), f("维修档案编号"),
        f("进厂日期", { dataType: "date" }), f("出厂日期", { dataType: "date", def: true }),
        f("接车日期", { dataType: "date" }), f("托修方接车人"),
        // 车辆与质保（8）
        f("车牌号", { def: true, filt: true }), f("厂牌型号"),
        f("发动机号"), f("车架号"),
        f("出厂里程", { dataType: "number", def: true }),
        f("质保里程", { dataType: "number", def: true }),
        f("质保天数", { dataType: "number", def: true }),
        f("维修发票号"),
        // 承修与质检（5）—— 附件是派生只读计数，由 statusFields 注入，不在 subs 里
        f("承修方", { def: true }), f("承修方许可证号"),
        f("质量检验员", { def: true }), f("承修方电话"),
      ],
    },
    {
      // 第 82 轮：原「轮胎管理」并入维保，字段沿用（一枚轮胎一条记录）。
      name: "轮胎更换",
      subs: [
        f("轮胎编号", { def: true, filt: true }), f("品牌", { def: true }),
        f("规格型号", { def: true }), f("轮胎类型"),
        f("适用轮位"), f("安装轮位"),
        f("安装日期", { dataType: "date", def: true }), f("安装里程", { dataType: "number" }),
        f("当前状态", { def: true }), f("购置日期", { dataType: "date" }),
        f("购置单价", { dataType: "number" }), f("当前里程", { dataType: "number" }),
        f("供应商"), f("付款状态"),
        f("备注", { dataType: "textarea" }), f("车牌号", { def: true, filt: true }),
        f("金额", { dataType: "number", def: true }),
      ],
    },
  ],
  // ---- vehicle ----
  "vehicle": [
    {
      name: "道路运输经营许可证",
      subs: [
        f("许可证号", { def: true, filt: true }), f("业户名称", { def: true, filt: true }),
        f("经营地址", { def: true }), f("经营范围", { def: true }),
        f("发证机关", { def: true }), f("发证日期", { dataType: "date", def: true }),
        f("有效期起", { dataType: "date", def: true }), f("有效期止", { dataType: "date", def: true }),
        f("证件状态", { def: true, filt: true }), f("备注", { dataType: "textarea", def: true }),
      ],
    },
    {
      name: "道路运输证",
      subs: [
        f("道路运输证号", { def: true }), f("业户名称", { def: true, filt: true }),
        f("经营地址", { def: true }), f("车牌号", { def: true, filt: true }),
        f("经营许可证号", { def: true }), f("车辆类型", { def: true }),
        f("吨（座）位", { def: true }), f("经营范围", { def: true }),
        f("车辆尺寸", { def: true }), f("发证日期", { def: true }),
        f("有效期止", { def: true }), f("发证机关", { def: true }),
        f("审验有效期至"), f("技术评定等级", { def: true }),
        f("评定日期"), f("证照状态"),
        f("备注", { def: true }),
      ],
    },
    {
      name: "车辆登记证书",
      subs: [
        f("登记证书编号", { def: true }), f("机动车所有人", { def: true }),
        f("车牌号码", { def: true, filt: true }), f("车辆识别代号", { def: true }),
        f("车辆品牌", { def: true }), f("车辆型号", { def: true }),
        f("车辆类型", { def: true }), f("使用性质", { def: true }),
        f("登记日期", { def: true }), f("发证日期", { def: true }),
        f("身份证明名称"), f("身份证明号码"),
        f("登记机关"), f("车身颜色"),
        f("国产/进口"), f("发动机号"),
        f("发动机型号"), f("燃料种类"),
        f("排量/功率"), f("制造厂名称"),
        f("转向形式"), f("轮胎数"),
        f("轮胎规格"), f("钢板弹簧片数"),
        f("轴距"), f("轴数"),
        f("外廓尺寸"), f("货厢内部尺寸"),
        f("总质量"), f("核定载质量"),
        f("核定载客"), f("驾驶室载客"),
        f("准牵引总质量"), f("车辆获得方式"),
        f("车辆出厂日期"),
      ],
    },
    {
      name: "保险单",
      subs: [
        f("车牌号码", { filt: true }), f("车架号"),
        f("保险起期"), f("保险止期"),
        f("交强险保单号"), f("商业险保单号"),
        f("交强险保费"), f("商业险保费"),
        f("出单机构"), f("投保人"),
        f("保险类型", { def: true }), f("被保险人"),
        f("统一社会信用代码"), f("行驶证车主"),
        f("被保险人名称", { def: true, filt: true }), f("发动机号码"),
        f("厂牌型号"), f("使用性质"),
        f("核定载客"), f("初登日期"),
        f("车船税合计"), f("保单状态", { def: true, filt: true }),
        f("备注", { def: true }),
      ],
    },
    {
      name: "行驶证",
      subs: [
        f("车牌号", { def: true, filt: true }), f("VIN码/车架号", { def: true }),
        f("发动机号", { def: true }), f("品牌型号", { def: true }),
        f("车辆类型", { def: true }), f("使用性质", { def: true }),
        f("注册日期", { def: true }), f("发证日期", { def: true }),
        f("发证机关", { def: true }), f("强制报废日期", { def: true }),
        // 第 78 轮：年检日期是行驶证合法性的真实边界（证照状态按它判定）
        f("年检日期", { dataType: "date", def: true }),
        f("证件状态", { def: true, filt: true }), f("备注"),
      ],
    },
  ],
}

/**
 * 取某 scope 的同步种子分类（浅拷贝，避免调用方改动常量）。
 *
 * 返回结构与 `/fleet/categories` 的 `data[]` 同形（name + subs），
 * 因此可以直接喂给现有的卡片构造与列派生逻辑，无需额外适配层。
 */
export function fleetCategorySeedsOf(scope: string): FleetCategorySeed[] {
  const arr = FLEET_CATEGORY_SEEDS[scope] || []
  return arr.map((c) => ({ name: c.name, subs: c.subs.map((s) => ({ ...s })) }))
}

