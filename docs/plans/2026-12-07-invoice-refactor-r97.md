# 第 97 轮 · 发票管理重构第一阶段（实施计划）

基线：`2c9466e6f`（daily-affairs-v4）。范围：**仅 `发票管理` 及其必要后端迁移/接口**，
不触碰 WeKnora 上游与人事/能耗/车队等模块。

## 0. 研发路线切换（本轮固化）

`AGENTS.md §12` 与 `docs/MIDPLATFORM_STANDARD.md` 同步改写：
旧「先 Demo 闭门打磨 → 全站迁移（冻结）」→ 新「**按模块逐个精修实战模块 → 成熟后反向抽取到
Demo → 后续新模块套用 Demo**」。首站 `发票管理`（97/98 两轮）。

## 1. 数据模型决策（关键）

- 子分类**就是 `fleet_categories` 里的真实分类**（scope=`invoice`），不新增表 / 不新增列。
  理由：字段配置、筛选、表头、抽屉、模板、顺序的「六同步」已全部以分类为权威源，
  新建一套「子分类」概念会立刻产生第二真相源。
- 卡片是**前端常量分组**（`invoiceSubTabs.ts`）：能耗=电/水/气/油，通行费=自身，
  其它=办公费/快递费/收据类/其它发票，历史记录=系统卡。
  卡片计数 = 组内子分类计数之和（overview `by_category` 已有该口径）。
- 记录侧：`invoice_category` / `fleet_cert_type` / `invoices[].invoice_type` /
  `invoices[].category` 四键**同时**改写为子分类名 —— `LockInvoiceCategory` 已保证
  新上传时 `InvoiceType == Category == certType`，迁移把存量对齐到同一形状。

## 2. 后端

1. `handler/fleet.go`
   - `seedBusinessCategories`：移除 普通发票 / 专用发票 / 其它票据 三条 seed；
     新增 电费/水费/气费/油费（sort 10–13）、通行费（20）、办公费/快递费/收据类/其它发票（30–33）。
     字段集沿用标准发票字段，`其它发票` 优先复制存量「其它票据」已自定义的 subs。
   - `fleetCategoryScopes` 增加 `invoice-history`（历史记录字段配置用，单一分类）。
   - `fleetSeed` 末尾调用 `DaMigrateInvoiceSubTabs97`。
2. 新文件 `handler/invoice_subtabs_migration.go`
   - 纯函数 `ClassifyEnergyInvoice` / `ClassifyMiscInvoice`（可单测，表驱动）。
   - `DaMigrateInvoiceSubTabs97(ctx)`：幂等
     - 扫描发票库全部 knowledge（有 `invoices[]`）→ 计算当前分类 →
       已在目标 4+4 子分类内则跳过（幂等）→ 否则按分类器改写四键；
     - `普通发票`/`专用发票`/`其它票据` 及未分类 → 归并到 4 个其它子分类；
     - 软删 普通发票 / 专用发票 / 其它票据 三条分类定义（记录已改归）；
     - 返回统计（迁移数 / 兜底数 / 跳过数 / 总记录数），日志打印，兜底 0 丢失。
3. `handler/knowledge_list.go`
   - `date_from/date_to` 都缺省且未显式 `date_range_all=1` 时，**默认当月首末日**，
     让后端只按该区间出数（前端清空日期时带 `date_range_all=1` 表示要全量）。
4. `service/knowledge_invoice_list.go`：无逻辑改动（精确分类匹配已满足子分类筛选）。

## 3. 前端

1. 新 `invoiceSubTabs.ts`：`INVOICE_CARDS`、`subTabsOf`、`cardOfCategory`、
   `defaultMonthRange`、`isSystemCard`（纯函数，供单测）。
2. `InvoiceManagement.vue`
   - `activeCard` + `activeSubTab`；4 张固定卡（删 `已收录发票`）；
   - 子标签栏复用 `.hr-subview-bar` 同款 `t-radio-group`；
   - 进入/切卡/切标签默认当月，清空后允许查历史（带 `date_range_all`）；
   - `filterInvoiceType` 恒等于「当前子分类」（无子标签的卡=卡名）；
   - `历史记录` 卡切换为页面内列表（渲染 `InvoiceHistoryPanel`），隐藏上传按钮；
   - 删除 `cleanNonInvoiceFiles`（1.2MB page_size=100 全量扫描，30s 超时元凶）；
   - 删除动态筛选白名单里的 `车牌号`。
3. 新 `InvoiceHistoryPanel.vue`（页面内列表，非抽屉）
   - 复用 `useUploadHistoryScope('invoice')` 共享轮询快照（状态实时）；
   - 工具栏 `BusinessFilterBar`：搜索 + 上传起止日期 + 归类 + 状态；右侧 `字段` + `设置`；
   - 列：文件 / 解析状态 / 提取状态 / 归属分类 / 上传时间（状态语义彩色）；
   - 无操作列、无行内 ⋮；勾选浮动栏：重新提取 / 重新解析 / 打印列表 / 导出 / 删除（CompactConfirm）；
   - 列定义由 `invoice-history` 分类 subs 派生（六同步）；设置抽屉复用 `StandardSettingDrawer`；
   - 打印列表复用 `generateCatalogPdf` + `PrintPreviewDialog`（项目统一 PDF 预览）。
4. `FleetUploadDialog.vue`：新增 `lockType` / `lockedTypeName`，锁定时隐藏分类下拉、
   顶部显示「上传至：能耗发票 / 电费发票」，仍保留判重逻辑。
5. `invoiceFilterFields.ts`：删除 `车牌号` 白名单项。

## 4. 测试

- 前端 `round97.test.ts`：卡片常量、子标签、默认当月、历史列表无操作列、
  上传锁定分类、车牌号筛选移除、旧卡片/清理函数移除。
- Go `TestRound97ClassifyEnergy/ClassifyMisc`（表驱动）、`TestRound97MigrateStats`（0 丢失
  口径用内存构造）、`TestRound97DefaultMonthRange`。

## 5. 门禁

type-check / lint / 全量单测 / build / `go vet` / Go 白名单测试 → d97.mjs（1920×1080）
+ hr-ui 回归 + d88 抽检 → graphify → 单次 push。