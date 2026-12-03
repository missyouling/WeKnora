# 中台标准组件矩阵（唯一合法清单）

> 本文件是日常事务二开的**唯一 UI 事实源**。任何新页面 / 重构只能组合下表组件，
> 除业务配置变量（字段、列、筛选、文案）外，**严禁改写公共布局、抽屉壳与交互动效**。
> 违反者由 `frontend/src/views/dailyAffairs/__tests__/architectureGuard.test.ts` 在 CI 拦截。

## 1. 标准组件表

| # | 组件 | 唯一路径 | 用途 | 默认尺寸 / 关键基准 | 禁止私造 |
|---|---|---|---|---|---|
| 1 | `StandardPageHeader` | `frontend/src/components/business/StandardPageHeader.vue` | 顶层页头（主标题 + 副标题） | 主标题 20px/600、副标题 13px 次级色；`data-page-header` 锚点 | 页面自写 `.header/.title-row` 大标题块 |
| 2 | `DashboardKpiGroup` | `frontend/src/components/business/DashboardKpiGroup.vue` | 顶部 KPI 卡片组（分类卡 / 历史卡） | 卡片高度 76px、间距 12px、`--td-brand-color` 选中态 | 自绘统计卡、自算卡片计数 |
| 3 | `BusinessFilterBar` | `frontend/src/views/dailyAffairs/BusinessFilterBar.vue` | 筛选工具栏（声明式 `FilterFieldSpec[]`） | 控件高 32px、右对齐主按钮；内部封装 `BusinessListToolbar` | 页面直接引用 `BusinessListToolbar`；自写筛选行 |
| 4 | `columnWidth.ts` | `frontend/src/views/dailyAffairs/columnWidth.ts` | 零膨胀紧凑列宽引擎 + 隐形尾列 | `computeColumnWidths` / `distributeSurplus`（恒 0 膨胀）/ `withSpacerColumn`（唯一富余吸收者） | `colWidthOf(..., [])` 空采样；数据末列私写 `minWidth` 吸富余 |
| 5 | `StandardFieldConfigList` | `frontend/src/components/business/StandardFieldConfigList.vue` | 唯一字段行配置组件 | 浅灰容器 `#f7f8fa`/10px、白色卡片行 `#fff`/8px/`#ebeef5`、行高 40px；`showExtractRule` 增加正则列 | 自写 `.field-config-row` / `.field-colhead` / 字段配置行样式 |
| 6 | `StandardSettingDrawer` | `frontend/src/components/business/StandardSettingDrawer.vue` | 唯一设置抽屉（一卡一设） | 760px（含规则列 1000px）/ 最小 680px；固定底栏；保存即清列缓存免重置 | 页面自行拼装设置抽屉；自写「重置」按钮 |
| 7 | `StandardDetailDrawer` | `frontend/src/components/business/StandardDetailDrawer.vue` | 唯一新增 / 编辑 / 详情抽屉 | `mode=form` 760px/最小 680px；`mode=split` 1100px/最小 960px；切换动效 240ms；手柄 = `PanelResizeHandle` | 业务页面任何 `<t-drawer>`；自绘拖拽条；自写底部保存栏 |
| 8 | 通用功能弹窗 | `StandardImportDialog.vue` / `FilePreviewDialog.vue` / `PrintPreviewDialog.vue`（`components/business/`） | 导入、文件预览、打印预览 | 继承 TDesign Dialog 默认；打印一律走 `visibleColDefs` | 自写导入/预览弹窗、截断列清单 |

## 2. 抽屉（Detail / Setting）公共契约

| 项 | 基准值 | 说明 |
|---|---|---|
| 拖拽手柄 | `PanelResizeHandle`（`components/PanelResizeHandle.vue`） | 由 `SettingDrawer` 统一挂载；禁止二开自绘 `.xx-resize-handle` |
| 底栏 | 通栏固定 Footer：顶 1px 分隔线 + `padding: 10px 18px` + 右对齐 | 左：删除/重提等次要动作；右：白底描边「取消」+ 唯一 `#00a870` 实心「保存」 |
| 标题 | 16px / 600 / 单行省略 | 业务传 4 字级短标题（「合同详情」「新增记录」） |
| 分组标题 | `.sdd-section-title`：3×14px 绿竖条 + 14px/600 | 禁止自写标题条与图标 |
| 表单栅格 | 双列 `minmax(0,1fr)`，间距 12×16px | `textarea` / `attachment` 跨整行 |
| 校验 | 仅控件变色（`status="error"`） | 禁止红字提示条、禁止 toast 报错替代字段态 |
| 动效 | 240ms `cubic-bezier(.38,0,.24,1)` | 由基座 CSS 变量统一，业务不得覆写 |

## 3. 列表页硬性口径

- 表格：无冻结列、无序号列、空值 `""`（禁止 `—`）、末列必须是 `withSpacerColumn` 的隐形尾列。
- 文案：按钮 ≤ 4 字、优先 2 字；禁止「您可以 / 为您 / 请点击下方按钮」等 AI 口吻。
- 保存：设置抽屉保存后必须 `clearColumnCache` 并重建列（免点重置）。

## 4. 活体样板

`frontend/src/views/dailyAffairs/StandardMidplatformDemo.vue`，路由 `/platform/daily-affairs/_standard-demo`
（不进侧边导航，纯前端静态数据、零后端请求）。新增页面请先对照它，再动手。

## 5. 标准 Demo 沙盒隔离铁律（第 88 轮起，永久生效）

> 与本地 `AGENTS.md §12` 同源；本节为入库版本，供 CI 与协作方共同遵守。

### 5.1 红线

在用户明确验收「`/_standard-demo` 已定版」之前，**打磨 Demo 不得改动任何现有业务模块**
（人事 / 能耗 / 车队 / 发票 / 合同 / 制度 / 公告 / 账单 / 表计）及其引用的共享资源：

- 共享样式：`views/dailyAffairs/styles/business-list-shared.css`、`assets/theme/tdesign-overrides.less`
- 共享工具：`columnWidth.ts`、`listFootHoist.ts`、`useTableHeaderFix.ts`、`useTableFlatState.ts`
- 共享组件：`components/business/Standard*.vue`

**判定口径**：改动文件被任一现有业务模块引用（`@import` / `import` / 全局选择器）即越线。

### 5.2 允许的隔离做法

- Demo 自有规则写在 `StandardMidplatformDemo.vue` 的 `<style scoped>`（根选择器 `.demo-page` / `.demo-*`）；
- 需要新形态时新建独立文件（Demo 目录下 `demo/`），不挂共享组件与共享 CSS。

### 5.3 门禁（每轮 Demo 改动必跑）

1. `1920×1080` 实测 `/hr` 与 `/_standard-demo`：页头 / KPI / 子标签 / 工具栏 / 表格外框的
   `top`、`left`、`right`、`height`、`borderRadius` 误差 ≤ 2px；表头整行底色（含 `__spacer__`）
   完全一致；合计行完整在视口内、距底边 ≥ 12px；
2. `type-check` / `lint` / `test` / `build` 全绿，`hr-ui.mjs` 32/32，`0 console.error` / `0 pageerror` / `0 5xx`；
3. Demo 路由下业务接口（`fleet` / `dorm` / `utilit` / `energy` / `invoice` / `regulation` / `contract` /
   `award` / `daily`）请求数为 0。

### 5.4 已知反例

- 第 86–87 轮：为让 Demo 更接近人事页而改共享样式与页面骨架 → 人事页四周留白、圆角卡片、
  表头底色集体退化（违反 5.1）。
- 第 88 轮根因：`HrManagement.vue` 非 scoped 样式块把 `@import './styles/business-list-shared.css'`
  放在 24 行规则之后 —— CSS 规范要求 `@import` 先于一切规则，Vite 遂**整条丢弃**该导入，
  共享样式整体失效（`.biz-page` padding 实测 `0px`、`.doc-list-scroll` 圆角实测 `0px`）。
  **结论：任何样式块的 `@import` 必须是块内第一条语句（注释允许，规则不允许）。**
