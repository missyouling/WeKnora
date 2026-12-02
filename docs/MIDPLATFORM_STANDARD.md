# 中台标准组件矩阵（唯一合法清单）

> 本文件是日常事务二开的**唯一 UI 事实源**。任何新页面 / 重构只能组合下表组件，
> 除业务配置变量（字段、列、筛选、文案）外，**不得改写公共布局、抽屉壳与交互动效**。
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
