# 中台标准组件矩阵（唯一合法清单）

> 本文件是日常事务二开的**唯一 UI 事实源**。任何新页面 / 重构只能组合下表组件，
> 除业务配置变量（字段、列、筛选、文案）外，**严禁改写公共布局、抽屉壳与交互动效**。
> 违反者由 `frontend/src/views/dailyAffairs/__tests__/architectureGuard.test.ts` 在 CI 拦截。
>
> 第 95 轮定版：活体样板 `/_standard-demo` 已扩充为 4 张卡（表单台账 / 单据档案 /
> 票据分页 / 历史记录），覆盖二开项目全部**三大数据处理模式**。本文件同步固化
> 全部组件与交互契约，并在末尾登记「全站迁移收口清单（待用户拍板启动）」。

## 0.0 研发路线（第 97 轮切换）

> 旧：先 Demo 闭门打磨 → 定版后全站迁移（冻结）。
> 新：**按模块逐个精修实战模块 → 成熟后反向抽取固化到 Demo → 后续新模块统一套用 Demo**。
> 首站 `发票管理`（97/98 两轮），一次只动一个模块 + 其必要后端接口/迁移。

### 发票管理（第 97 轮定版）

- 卡片固定 4 张：`能耗发票（电/水/气/油） | 通行费发票 | 其它票据（办公费/快递费/收据类/其它发票） | 历史记录`。
  `已收录发票` 汇总卡废弃；`历史记录` 为系统卡（无上传、无子标签、页面内列表）。
- 子分类是 `fleet_categories`（scope=invoice）的真实分类，字段配置/筛选/表头/抽屉/模板/顺序仍走六同步；
  卡片分组是前端常量（`invoiceSubTabs.ts`），与后端 `InvoiceEnergySubTabs` / `InvoiceMiscSubTabs` 逐字一致。
- 存量迁移 `DaMigrateInvoiceSubTabs97`（幂等）：四键（invoice_category / fleet_cert_type /
  invoices[].invoice_type / invoices[].category）一起改写；能耗按 油→电→水→气 优先级判定
  （油必须最先，否则「中国石油天然气」卖的柴油会被判成气费）；其余票据按 快递→收据→办公 判定，
  未命中兜底「其它发票」；普通/专用/其它票据三条旧分类定义软删。
- 全卡片默认「当月开票日期」：前端 `defaultMonthRange()`，后端 `date_range_all=1` 为全量逃生口。
- 上传弹窗锁定分类（`lock-type`）：隐藏分类下拉，只显示「上传至：能耗发票 / 电费发票」，判重逻辑不变。

## 0. 两条永久铁律（第 96 轮固化）

### 0.1 绝对不动 WeKnora 原项目

严禁修改任何 WeKnora 原生页面、侧边栏及原项目引用的上游共享组件（如
`components/PanelResizeHandle.vue`、`components/menu.vue`、`components/settings/SettingDrawer.vue`
的默认行为）。二开如需定制样式或行为，一律在 `components/business/` 或 `views/dailyAffairs/`
内独立封装，再以显式 prop / 挂载点接入。第 89/90 轮把二开「贴边细线」写进上游手柄，
导致原项目侧边栏常驻灰线；第 96 轮已还原上游，并由 `business/DaDrawerResizeHandle.vue` 隔离承接。

### 0.2 Demo 复用优先

构建标准 Demo 时，必须先完整复用/复制二开项目中已有成熟模块的功能、组件与 UI，
再在 Demo 沙盒内迭代完善，定版后统一回推各业务模块；严禁抛开现有成熟组件凭空重造简陋轮子。
切换数据层时只替换 transport（内存态），UI 结构与交互必须与成熟模块 1:1。

## 1. 标准组件表

| # | 组件 | 唯一路径 | 用途 | 默认尺寸 / 关键基准 | 禁止私造 |
|---|---|---|---|---|---|
| 1 | `StandardPageHeader` | `frontend/src/components/business/StandardPageHeader.vue` | 顶层页头（主标题 + 副标题） | 主标题 20px/600、副标题 13px 次级色；`data-page-header` 锚点 | 页面自写 `.header/.title-row` 大标题块 |
| 2 | `DashboardKpiGroup` | `frontend/src/components/business/DashboardKpiGroup.vue` | 顶部 KPI 卡片组（分类卡 / 历史卡） | 卡片高度 76px、间距 12px、`--td-brand-color` 选中态；4 卡时自动出左右滚动箭头 | 自绘统计卡、自算卡片计数 |
| 3 | `BusinessFilterBar` | `frontend/src/views/dailyAffairs/BusinessFilterBar.vue` | 筛选工具栏（声明式 `FilterFieldSpec[]`） | 控件高 32px、右对齐主按钮；内部封装 `BusinessListToolbar` | 页面直接引用 `BusinessListToolbar`；自写筛选行 |
| 4 | `columnWidth.ts` | `frontend/src/views/dailyAffairs/columnWidth.ts` | 零膨胀紧凑列宽引擎 + 隐形尾列 | `computeColumnWidths` / `distributeSurplus`（恒 0 膨胀）/ `withSpacerColumn`（唯一富余吸收者）/ `columnWidthFor({ kind: 'tag' })`（胶囊测宽） | `colWidthOf(..., [])` 空采样；数据末列私写 `minWidth` 吸富余 |
| 5 | `StandardFieldConfigList` | `frontend/src/components/business/StandardFieldConfigList.vue` | 唯一字段行配置组件 | 浅灰容器 `#f7f8fa`/10px、白色卡片行 `#fff`/8px/`#ebeef5`、行高 40px；`showExtractRule` 增加正则列 | 自写 `.field-config-row` / `.field-colhead` / 字段配置行样式 |
| 6 | `StandardSettingDrawer` | `frontend/src/components/business/StandardSettingDrawer.vue` | 唯一设置抽屉（一卡一设） | 760px（含规则列 1000px）/ 最小 680px；固定底栏；保存即清列缓存免重置 | 页面自行拼装设置抽屉；自写「重置」按钮 |
| 7 | `StandardDetailDrawer` | `frontend/src/components/business/StandardDetailDrawer.vue` | 唯一新增 / 编辑 / 详情抽屉 | `mode=form` 760px/最小 680px；`mode=split` 1100px/最小 960px；切换动效 240ms；手柄 = `PanelResizeHandle` | 业务页面任何 `<t-drawer>`；自绘拖拽条；自写底部保存栏 |
| 8 | 通用功能弹窗 | `StandardImportDialog.vue` / `FilePreviewDialog.vue`（`components/business/`）；`PrintPreviewDialog.vue`（**实际路径 `views/dailyAffairs/PrintPreviewDialog.vue`**，第 115.6 轮修正） | 导入、文件预览、打印预览 | 继承 TDesign Dialog 默认；打印一律走 `visibleColDefs` | 自写导入/预览弹窗、截断列清单 |
| 9 | `CompactConfirm` | `frontend/src/components/business/CompactConfirm.vue` | 危险操作确认气泡（唯一实现） | 橙色 `!` + 取消（浅灰）/ 删除（实心红）；`⋮` 菜单包裹必须 `manual` | 自造 Popconfirm / 二次封装确认框 |
| 10 | `BusinessParseStatusBar` | `frontend/src/components/business/BusinessParseStatusBar.vue` | 解析/提取任务状态条（7 模块复用） | `progress` + `pending-files` 双入参；`v-if` 有内容才渲染 | 自写进度条/状态提示 |
| 11 | `BusinessSortSelect` | `frontend/src/components/business/BusinessSortSelect.vue` | 排序下拉（2 模块） | 继承 TDesign Select | 自写排序控件 |
| 12 | `StandardAttachmentField` | `frontend/src/components/business/StandardAttachmentField.vue` | 附件字段（`StandardDetailForm` 内部件） | 等宽横向滚动条 + 点击左扩预览 | 自写附件行 |
| 13 | `DetailScrollTable` | `frontend/src/components/business/DetailScrollTable.vue` | 详情内滚动表格（`HrManagement`） | 三段分离 DOM（head/body/foot 共 `<colgroup>`） | 自写详情内滚动表 |
| 14 | `BusinessSplitDetailDrawer` | `frontend/src/views/dailyAffairs/BusinessSplitDetailDrawer.vue` | 左右分栏详情抽屉（**9 模块复用**，816 行） | 左侧列表 + 右侧详情；内部包 `StandardDetailDrawer` | 自写分栏抽屉 |
| 15 | `BusinessFilterBar` | `frontend/src/views/dailyAffairs/BusinessFilterBar.vue` | 筛选工具栏（**12 模块复用**） | 声明式 `FilterFieldSpec[]`；内部封装 `BusinessListToolbar` | 页面直接引用 `BusinessListToolbar` |
| 16 | `FleetUploadDialog` | `frontend/src/views/dailyAffairs/FleetUploadDialog.vue` | 通用上传弹窗（**8 模块复用**，`Fleet*` 为历史名） | `lockType` 锁定类型；`typeOptions` 可配；支持「上传至」提示 | 自写上传弹窗 |
| 17 | `BusinessEmptyState` | `frontend/src/views/dailyAffairs/BusinessEmptyState.vue` | 统一空态（4 模块） | 图标 + 主文案 + 可选操作 | 自写「暂无数据」块 |
| 18 | `BusinessKbWizard` | `frontend/src/views/dailyAffairs/BusinessKbWizard.vue` | 知识库创建向导（4 模块） | 分步表单 | 自写建库流程 |
| 19 | `FleetUploadHistoryDrawer` | `frontend/src/views/dailyAffairs/FleetUploadHistoryDrawer.vue` | 上传历史抽屉（6 模块） | 内部包 `StandardDetailDrawer` | 自写上传历史 |
| 20 | `SourceFieldPicker` | `frontend/src/views/dailyAffairs/SourceFieldPicker.vue` | 源字段选择器（3 模块） | 字段树 + 搜索 | 自写字段选择 |
| 21 | `InvoiceCardSettingsDrawer` | `frontend/src/views/dailyAffairs/InvoiceCardSettingsDrawer.vue` | 一卡一设设置抽屉（新一代，2135 行） | 两层顶栏 + 胶囊拖拽 + 明细/枚举一体面板 + 手风琴 Prompt + 跨 scope 引用 | 与 `StandardSettingDrawer` 混用 |
| 22 | `InvoiceTransferDialog` | `frontend/src/views/dailyAffairs/InvoiceTransferDialog.vue` | 转移分类弹窗（当前仅发票） | 二级分组下拉 + 字段差异提示 + 异销售方警示 | 自写转移弹窗 |

### 1.1 现名 / 建议标准名映射（第 115.6 轮登记，仅文档层，不动旧组件路径）

> 迁移策略：先建 `components/business/standard/index.ts` 统一出口并重导出（旧文件原地不动），
> 新代码只从该入口 import；旧引用按模块逐个迁移，全部迁完后旧文件保留 `@deprecated`。
> **上游 WeKnora 组件永不改名/移动/重导出（§0.1）。**

| 现名 | 建议标准名 | 理由 |
|---|---|---|
| `FleetUploadDialog` | `StandardUploadDialog` | 8 模块通用，`Fleet*` 前缀误导 |
| `InvoiceCardSettingsDrawer` | `StandardCategorySettingDrawer` | 本质是「带分类胶囊的设置抽屉」 |
| `BusinessSplitDetailDrawer` | `StandardSplitDetailDrawer` | 9 模块复用的分栏抽屉 |
| `BusinessFilterBar` | `StandardFilterBar` | 12 模块复用，事实标准 |
| `BusinessParseStatusBar` | `StandardParseStatusBar` | 7 模块复用 |
| `BusinessEmptyState` | `StandardEmptyState` | 4 模块复用 |
| `BusinessKbWizard` | `StandardKbWizard` | 4 模块复用 |
| `FleetUploadHistoryDrawer` | `StandardUploadHistoryDrawer` | 6 模块复用 |
| `PrintPreviewDialog` | 保持名，移入 `components/business/` | 与本文档路径对齐 |
| `InvoiceTransferDialog` | `StandardTransferDialog` | 第 116 轮已纳入标准入口 |
| `CompactConfirm` | `StandardConfirm` | 19 处引用，最成熟 |
| `DetailScrollTable` | `StandardDetailScrollTable` | 详情内滚动表 |
| `FilePreviewDialog` | `StandardFilePreviewDialog` | 文件预览 |
| `StandardImportDialog` / `StandardSettingDrawer` / `StandardDetailDrawer` / `StandardPageHeader` / `StandardFieldConfigList` / `StandardDetailForm` / `StandardAttachmentField` | 同名（已是标准名） | — |
| `StandardAnalyticsKpiCard` / `StandardChartCard` | 第 116 轮新增 | 数据分析积木 |

### 1.2 标准入口已落地（第 116 轮）

**唯一入口**：`frontend/src/components/business/standard/index.ts`

```ts
import { StandardFilterBar, StandardChartCard } from '@/components/business/standard'
```

- 入口只做**重导出**，旧文件与旧引用零改动（零风险迁移）。
- **自第 116 轮起，新开发页面/功能必须从该入口导入中台组件**；旧页面按模块渐进迁移。
- `DaDrawerResizeHandle` 作为与上游 `PanelResizeHandle` 隔离的**显式特例**保留原名。
- 上游 WeKnora 组件（`PanelResizeHandle`、`CompanySettingsModal`）永不改名/移动/重导出（§0.1）。

### 1.3 规划中的标准组件（尚未下沉，登记备查）

| 规划名 | 计划收口内容 | 触发条件 |
|---|---|---|
| `StandardSubTabs` | 二级方块标签（`invoiceSubTabs.ts` 数据 + 各页内联模板） | 发票 / 能耗 / 人事 **三模块**都出现方块标签后下沉 |
| `StandardDataTable` | `columnWidth.ts` + `listSummary.ts` + `useTableHeaderFix.ts` + `listFootHoist.ts` + `useTableFlatState.ts` + 4 个 CSS（`business-list-shared` / `list-summary-footer` / `row-expand-toggle` / `business-delete-btn`） | 先在发票单页试点，零视觉差异后推广 |

## 2. 页面骨架契约（定版）

| 项 | 基准 | 说明 |
|---|---|---|
| 页面留白 | 上 24px / 左右 32px（`.biz-page`） | 与人事、发票一致；禁止页面级 `padding` 覆写 |
| 卡片圆角 | `.doc-list-scroll` 圆角 + 1px 边框 + 内部滚动 | 表格外框是**唯一**滚动容器，页面不滚 |
| KPI 卡片 | 76px 高，`DashboardKpiGroup` 自动均分 | 2 / 4 张卡均可，禁止页面算宽度 |
| 子标签 | `.demo-subview-bar`（`data-*-subview-bar`）高度与人事一致 | 无子分类的卡片整条隐藏，不留空胶囊 |
| 合计栏 | 单行、与数据列同向右对齐、距视口底 ≥ 12px | 金额合计必须走 `footTextOf` 唯一出口 |
| 排序 | 默认按编号升序（`demoList.ts`） | 数字感知（`YG-2026-2` < `YG-2026-10`），日期做二级键 |
| 刷新按钮 | 列表页**不提供**左栏刷新按钮 | 数据变更后由保存/上传回流触发重算 |
| 方块标签 | 一律 TDesign 默认 `outline` 单选组 | 选中态品牌绿铺满，禁用 `default-filled`（灰底滑块） |

## 3. 原生遮罩区贴边拖拽锚点

抽屉宽度调节由手柄组件统一挂载，手柄**贴在遮罩区边缘**（不是抽屉内容边缘）：

> 第 96 轮起手柄分两套，物理隔离：
> · WeKnora 原生页面 → 上游 `components/PanelResizeHandle.vue`（hover 才出现的浮动抓手，
>   已从第 89/90 轮的污染中 100% 还原，侧边栏不再常驻灰线）；
> · 日常事务二开抽屉 → `components/business/DaDrawerResizeHandle.vue`（遮罩区贴边 2×48
>   细线、静止 55% 透明、hover/拖拽品牌绿），经 `SettingDrawer handle-variant="da"` 显式接入。


- `mode=form`：右手柄锚定视口右侧，最宽 1400px、最小 680px；
- `mode=split`：分栏后左右各一只手柄，左侧预览最小 360px，右侧表单最小 560px；
- 拖拽宽度按 `storage-key` 持久化（Demo：`weknora-demo-record-width` / `...-split-width`）；
- 拖动过程中表单列数、附件网格列数、明细子表列宽**同步重算**（`ResizeObserver` 实测内宽）。

## 4. 预算自适应列宽（第 84 / 94 轮口径）

1. **零膨胀**：普通文本列按「表头宽 / 内容宽」取大者，富余宽度只由末列 `__spacer__` 吸收；
2. **胶囊测宽**：`kind: 'tag'` 的列必须把 `<t-tag>` 自身 chrome 算进去 ——
   `TAG_CHROME = 左右内距 16 + 边框 2 + 状态图标 16 = 34px`；图标按**恒定预留**
   （状态会在「提取中 ↔ 提取成功」间切换，逐行判断会让列宽随轮询抖动）；
3. **用户显式配了 width 就严格听用户的**（不擅自加宽，避免口径漂移）；
4. **实时预览 / 取消回滚**：设置抽屉打开时列宽按**草稿**计算，背景列表立即跟随；
   关闭抽屉（取消或直接关）后草稿失效，列表自动回到已保存值 —— 不需要额外快照。

## 5. 字段设置抽屉契约

- 结构：顶部「子分类胶囊 + 提取规则开关 + 高级模式开关」**同一行**；字段列表按
  「基础字段 / 扩展字段」纵向分区（`kind: 'header'` 行），**没有底部新增行**；
- 行操作：内置字段**不显示锁图标**，`操作` 列为图标化 `⋮` click 菜单；内置项的
  「删除」为禁用态，hover / focus / active 三态锁定为禁用灰（全局 `dropdown-menu.less`）；
- 开关归位：`提取规则 / 高级模式` **每次打开抽屉都归位关闭**，不记忆上次状态；
- 高级 Prompt：变量插槽固定 `{{fields_schema}}` + `{{document_text}}` 双占位；缺任一
  立即出现提醒；「恢复默认模板」按当前子分类启用字段 / 类型 / 正则重新生成；
- 跨卡引用：Popover 搜索其它卡片字段，插入后 `name` 取来源字段、`label` 可改别名，
  单元格只读渲染（浅绿来源标签 + 别名输入框）。

## 6. 编辑抽屉契约

| 项 | 基准 | 说明 |
|---|---|---|
| 表单列数 | 2 列常规 / 3 列宽屏（≥1020px）/ 1 列（预览展开或 <560px） | `demoLayout.ts` 实测宽度，与附件网格严格联动 |
| 必填 | 标签前红 `*`，控件变色校验 | 不改共享表单：Demo 用样式注入，迁移时改为组件原生 `required` |
| 状态字段 | 纯语义彩色文字，无 input / 无下拉 | 列表与抽屉同一 `statusToneOf` 出口 |
| 附件 | 等宽滚动网格 + 纯图标操作 + 左扩宽屏连续预览 | 附件数只显示「N 个附件」，不展开文件名 |
| 源文件预览 | 底部默认折叠、真实中文 PDF `iframe` `#view=FitH&navpanes=0` | 票据分页追加 `#page=N` 定位；不写 sandbox |
| 明细子表 | 主表 + 明细行（数量 × 单价 → 小计 → **自动回填主表金额**） | 删除明细行统一 `CompactConfirm`；无明细时不得把主表金额清零 |

## 7. 三大数据处理模式对照表（定版）

| 模式 | 场景 | Demo 卡片 | 上传形态 | 入列规则 | 预览 | 扩展动作 |
|---|---|---|---|---|---|---|
| **模式一 A** | 发票类：单文件多页 / 多文件自动拆单 | `票据分页`（增值税发票 / 行程单据） | 一次上传多张或单份多页 PDF | 逐页拆为独立票据记录；**多页挂 `P1/P2`，单页严禁 P1** | 抽屉底部 `#page=N` 定位对应页 | 打印清单 / 打印文件 / 重新解析 / 重新提取 / 导出 / 删除 |
| **模式一 B** | 合同 / 证照 / 维保类：单文件整本不分页 | `单据档案`（有效单据 / 历史单据） | 单文件上传，分类必填 | **整本归并为 1 条记录，绝不出现 `P1`**；主表 + 明细子表钩稽 | 抽屉底部整本 `#view=FitH` | 打印列表 / 打印文件 / 重新提取 / 导出 / 删除 |
| **模式二** | 纯手动录入台账 | `表单台账`（在用记录 / 归档记录） | 无上传，`新增` 打开编辑抽屉 | 一条一记录；字段配置 / 校验 / 引用别名全量生效 | 无源文件 | 打印列表 / 导出 / 删除 |
| **模式三** | 表格批量导入 | `表单台账` | `导入` 弹窗（CSV / Excel + 动态 `.xlsx` 模板） | 按模板列映射入列，导入后立即参与筛选与合计 | 无源文件 | 同上 |
| **统一台账** | 文件解析 / 提取任务 | `历史记录`（无子分类） | 由模式一 A / B 的上传自动写入 | 文件名 / 归属分类 / 页数 / 解析状态 / 提取状态 / 上传时间 | — | 重试（失败转绿）/ 删除 |

> 所有卡片均为**纯前端模拟，零业务后端请求**；上传状态按
> `上传中 → 解析中 → 提取中 → 提取成功` 逐段推进，历史台账同步落一条任务。

## 8. `CompactConfirm` 与浮动栏动作清单

### 8.1 CompactConfirm 三种形态（第 94 轮受控契约）

| 形态 | 判定 | 行为 | 典型调用点 |
|---|---|---|---|
| 非受控 / 直接点击 | **不传** `visible` | 点一下弹一次；取消 / 删除 / 点外部 / Esc 都可靠关闭 | 附件垃圾桶、浮动栏批量删除、明细行删除 |
| 受控 + `manual` | 传 `visible` + `manual` | 左键点 `⋮` **绝不弹气泡**；外部置 `visible=true`（点了菜单「删除」）才弹 | 字段设置、分类删除、历史抽屉、历史台账 |
| 受控（无 `manual`） | 传 `visible` | 保留 click 触发，点击先 `emit update:visible(true)` 交父级校验 | 分组标题 `×` 等直接点击型 |

**形态判定必须看 `'visible' in vnode.props`**，不能用 `props.visible` 的真值：
Vue 3 会把声明过的 boolean prop 缺省规范成 `false`，两种形态无法区分。

### 8.2 浮动工具栏统一规范（第 115.6 轮重写，替代旧「默认/扩展动作」表）

> **旧条款作废**：本节此前写「重新解析 / 重新提取 一律复用 `CompactConfirm`」。
> 第 115.5 轮已定版为**浮动栏直出双按钮**（禁止多层确认气泡），第 115.6 轮复核确认。
> 与 `AGENTS.md` §9.2.1 同源，两处必须保持一致。

**① 全模块必配按钮**

| 按钮 | 规则 | 禁止 |
|---|---|---|
| `转移分类` | 具备分组/分类体系的列表标配；多条需字段结构一致性校验 + 异销售方警示 | 单条与多条走不同入口 |
| `导出 Excel` | **严格只导出勾选记录**，六同步字段 | 「未选中则导出全表」的回退 |
| `打印列表` | 弹窗直接渲染选中记录；表头六同步；**优先 A4 纵向** | 跳转新页 / 截断列 |
| `删除` | `CompactConfirm` 二次确认 + 关联安全守卫 | `window.confirm` |

**② 业务类型条件按钮**

| 业务类型 | 必配 | 严禁 |
|---|---|---|
| 解析/提取类（发票、账单、证照） | `重新解析` + `重新提取` **直出并列** | 套 `t-popconfirm` / 双按钮气泡 |
| 纯手工新增 / Excel 导入类（花名册、手工抄表） | — | `重新解析` / `重新提取` |
| 含票据/单据源文件 | `单页打印`（选中记录组合渲染，多票按页精准对应） | 逐条单独弹窗 |

**③ 交互收尾铁律**：执行任意业务动作后**自动清选并隐藏浮动栏**（点「取消」除外）。

| 动作 | 清选时机 |
|---|---|
| `重新解析` / `重新提取` | 提交成功后 |
| `导出 Excel` | 文件写出成功后 |
| `打印列表` / `单页打印` / `源文件打印` | 预览弹窗打开成功后 |
| `转移分类` / `删除` | 确认执行成功后（取消保留勾选） |

**④ 按钮顺序**

- 发票业务页：`重新解析` | `重新提取` | `转移分类` | `单页打印` | `打印列表` | `导出 Excel` | `删除`
- 历史记录页：`重新解析` | `重新提取` | `打印列表` | `源文件打印` | `导出 Excel` | `删除`

**⑤ 浮动栏外壳**：一律走 `BusinessFilterBar` 的 `#batch-actions` 插槽；**禁止页面自写 `.doc-batch-bar` / `.batch-bar-inner`**（现存 4 处历史遗留：`RegulationManagement`、`SolarManagement`、`TenantBilling`、`UtilityMeterTab`，待收口）。
按钮统一 `theme="default" variant="outline"`；`1280px` / `1920px` 下必须单行、`barOverflow === false`。

## 9. 活体样板

`frontend/src/views/dailyAffairs/StandardMidplatformDemo.vue`，路由
`/platform/daily-affairs/_standard-demo`（不进侧边导航，纯前端静态数据、零后端请求）。
新增页面请先对照它，再动手。

## 10. 标准 Demo 沙盒隔离铁律（第 88 轮起，永久生效）

> 与本地 `AGENTS.md §12` 同源；本节为入库版本，供 CI 与协作方共同遵守。

### 10.1 红线

在用户明确验收「`/_standard-demo` 已定版」之前，**打磨 Demo 不得改动任何现有业务模块**
（人事 / 能耗 / 车队 / 发票 / 合同 / 制度 / 公告 / 账单 / 表计）及其引用的共享资源：

- 共享样式：`views/dailyAffairs/styles/business-list-shared.css`、`assets/theme/tdesign-overrides.less`
- 共享工具：`columnWidth.ts`、`listFootHoist.ts`、`useTableHeaderFix.ts`、`useTableFlatState.ts`
- 共享组件：`components/business/Standard*.vue`

**判定口径**：改动文件被任一现有业务模块引用（`@import` / `import` / 全局选择器）即越线。

### 10.2 允许的隔离做法

- Demo 自有规则写在 `StandardMidplatformDemo.vue` 的 `<style scoped>`（根选择器 `.demo-page` / `.demo-*`）；
- 需要新形态时新建独立文件（Demo 目录下 `demo/`），不挂共享组件与共享 CSS。

### 10.3 门禁（每轮 Demo 改动必跑）

1. `1920×1080` 实测 `/hr` 与 `/_standard-demo`：页头 / KPI / 子标签 / 工具栏 / 表格外框的
   `top`、`left`、`right`、`height`、`borderRadius` 误差 ≤ 2px；表头整行底色（含 `__spacer__`）
   完全一致；合计行完整在视口内、距底边 ≥ 12px；
2. `type-check` / `lint` / `test` / `build` 全绿，`hr-ui.mjs` 32/32，`0 console.error` / `0 pageerror` / `0 5xx`；
3. Demo 路由下业务接口（`fleet` / `dorm` / `utilit` / `energy` / `invoice` / `regulation` / `contract` /
   `award` / `daily`）请求数为 0。

### 10.4 已知反例

- 第 86–87 轮：为让 Demo 更接近人事页而改共享样式与页面骨架 → 人事页四周留白、圆角卡片、
  表头底色集体退化（违反 10.1）。
- 第 88 轮根因：`HrManagement.vue` 非 scoped 样式块把 `@import './styles/business-list-shared.css'`
  放在 24 行规则之后 —— CSS 规范要求 `@import` 先于一切规则，Vite 遂**整条丢弃**该导入，
  共享样式整体失效（`.biz-page` padding 实测 `0px`、`.doc-list-scroll` 圆角实测 `0px`）。
  **结论：任何样式块的 `@import` 必须是块内第一条语句（注释允许，规则不允许）。**

---

## 11. 定版后全站迁移收口清单（待用户拍板启动）

> 以下三项**尚未执行**，需用户明确批准后按模块逐个迁移；每项都必须先补单测再动代码。

1. **清理冻结的 34 处 `td-token-fallback`**：第 88 轮为兼容旧主题冻结的降级色值，
   清理后同步下调 `styleGuard` 基线（逐条对照，禁止一次性全删）。
2. **共享 `StandardDetailForm` 原生补齐 `required` 红 `*` 能力**：替换 Demo 当前的
   临时样式注入（`demo-required-asterisk`），迁移完成后删除该注入与相关单测断言。
3. **逐模块按封版标准统一迁移对齐**：人事、能耗、车队、发票、合同、制度、公告 ——
   统一到第 95 轮定版的页面骨架 / 列宽 / 设置抽屉 / 编辑抽屉 / 三大模式与动作清单；
   每个模块迁移后必须复跑该模块既有 E2E 与全站 `d88/d93/d94/d95` 回归。
---

## 12. UI 复刻铁律摘要（第 101 轮，同步 AGENTS.md §5）

1. **强制自动调用**：凡 UI 风格复刻、跨模块样式对齐、页面/抽屉/工具栏结构重构、反向沉淀 Demo、新模块套用 Demo —— 每次操作自动调用 `unslop`（`.workbuddy/skills/unslop/`），无需用户提醒；≤15 行微调走「轻量自检」（只核 Design Token、4px 栅格、无截断溢出、未破坏控件尺寸）。
2. **项目基准最高权威**：TDesign 令牌 + WeKnora 原生克制风格 + 人事/发票已验收基准优先于 `unslop` 的任何通用审美建议；`unslop` 的「Direction / 重新设计」环节默认不启用。
3. **仅允许四件事**：零漂移（复刻结果与基准像素一致）、去冗余（删多余渐变/阴影/装饰）、保一致（同类元素同尺寸同间距）、防失真（不破坏控件尺寸与盒模型）。
4. **作用域红线**：仅限 `frontend/src/views/dailyAffairs/` 与 `frontend/src/components/business/`（仅二开新增）；绝对禁止触碰原生页面、上游共享组件、`internal/` 上游 Go 代码与 `theme.css` 上游令牌。
5. **调用留痕**：涉及 UI 复刻的交付报告必须写明「是否调用 / 拦截修正了哪些漂移项 / 双重门禁结果」三行，缺一不得签收。

6. **UI 变更检测（第 117-B12.2 轮起强制，同步 AGENTS.md §5.6）**：改动前端 UI 文件（`frontend/src/views/dailyAffairs/**`、`frontend/src/components/business/**`）的轮次，交付前必须运行 `.workbuddy/skills/impeccable/scripts/impeccable detect --json --changed`，结果须为空数组 `[]`（有命中先修掉再交付），并把命令与结果写入交付报告。`impeccable` 随仓库共享（Apache 2.0）；`interface-design` 仅本地参考、不入库（`.gitignore` 排除）。
