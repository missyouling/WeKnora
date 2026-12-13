package router

import (
	"context"
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/Tencent/WeKnora/internal/handler"
	"github.com/Tencent/WeKnora/internal/middleware"
)

// businessExtractHandler 是 handler.BusinessExtractHandler 的包级别名。
// RegisterKnowledgeRoutes 的形参名恰好叫 handler，会遮蔽 handler 包；
// 可变参数放在形参表末尾时不能再写 *handler.BusinessExtractHandler，故用别名。
type businessExtractHandler = handler.BusinessExtractHandler

// knowledgeRouteArgs 解析 RegisterKnowledgeRoutes 的可选参数。
//
// 合并 origin/main 后出现两种调用形态，且都来自**上游测试 / 上游装配**，
// 二开不应为了适配签名去改上游文件：
//   - main:      (r, knowledgeHandler, guards)
//   - 二开 v4:   (r, knowledgeHandler, business, guards)
//   - 上游测试:  (r, knowledgeHandler, nil, guards)
//   - 生产装配:  (r, knowledgeHandler, guards, business)
//
// 按实际类型归位而不是固定位置，四种形态全部兼容，且保持零值 guards 可用。
func knowledgeRouteArgs(args []any) (*rbacGuards, *businessExtractHandler) {
	var g *rbacGuards
	var business *businessExtractHandler
	for _, a := range args {
		switch v := a.(type) {
		case *rbacGuards:
			if v != nil {
				g = v
			}
		case *businessExtractHandler:
			if v != nil {
				business = v
			}
		}
	}
	if g == nil {
		g = &rbacGuards{}
	}
	return g, business
}

// RegisterChunkerDebugRoutes wires the read-only chunker preview endpoint
// used by the KB editor's debug panel. Stateless — uses no service deps.
//
// Viewer+ floor: the endpoint surfaces inside the tenant UI, so any
// authenticated tenant member can call it; revoked accounts whose JWT
// has not yet expired are kept out by the role check, matching the
// rest of the RBAC matrix in this file.
func RegisterChunkerDebugRoutes(r *gin.RouterGroup, g *rbacGuards) {
	g.apiKeyRoute(r, http.MethodPost, "/chunker/preview", apiKeyRetrieve(apiKeyIngest(apiKeyFullAccess())), g.Viewer(), handler.PreviewChunking)
}

// RegisterChunkRoutes 注册分块相关的路由
//
// Mutating routes addressed via :knowledge_id inherit per-KB ownership
// from the owning knowledge entry's KB (PR 5, #1303); the chain hop is
// shared with RegisterKnowledgeRoutes via OwnedChunkKBOrAdmin so the
// same "creator-of-the-KB OR Admin+" rule applies to chunk edits.
func RegisterChunkRoutes(r *gin.RouterGroup, handler *handler.ChunkHandler, g *rbacGuards) {
	// 分块路由组。Scoped API key 需要 ingest 能力写内容，retrieve 能力读内容；
	// 两者仍受 KB 白名单约束。
	chunks := g.apiKeyGroup(r.Group("/chunks"), apiKeyIngest(apiKeyFullAccess()))
	chunkRead := chunks.With(apiKeyRetrieve(apiKeyFullAccess()))
	{
		// 获取分块列表 — Viewer+ 且对父 KB 有 read 权限（own / shared / via shared agent）
		chunkRead.GET("/:knowledge_id", g.Viewer(), g.KBAccessReadFromKnowledgeIDParam("knowledge_id"), handler.ListKnowledgeChunks)
		// 通过chunk_id获取单个chunk（不需要knowledge_id） — Viewer+ 且对父 KB 有 read 权限
		chunkRead.GET("/by-id/:id", g.Viewer(), g.KBAccessReadFromChunkIDParam("id"), handler.GetChunkByIDOnly)
		chunkRead.GET("/:knowledge_id/:id/revisions", g.Viewer(), g.KBAccessReadFromKnowledgeIDParam("knowledge_id"), handler.ListChunkRevisions)
		// 删除分块 — KB owner OR Admin+，且对父 KB 有 write 权限
		chunks.DELETE("/:knowledge_id/:id", g.OwnedChunkKBOrAdmin(), g.KBAccessWriteFromKnowledgeIDParam("knowledge_id"), handler.DeleteChunk)
		// 删除知识下的所有分块 — KB owner OR Admin+，且对父 KB 有 write 权限
		chunks.DELETE("/:knowledge_id", g.OwnedChunkKBOrAdmin(), g.KBAccessWriteFromKnowledgeIDParam("knowledge_id"), handler.DeleteChunksByKnowledgeID)
		// 更新分块信息 — KB owner OR Admin+，且对父 KB 有 write 权限
		chunks.PUT("/:knowledge_id/:id", g.OwnedChunkKBOrAdmin(), g.KBAccessWriteFromKnowledgeIDParam("knowledge_id"), handler.UpdateChunk)
		chunks.POST("/:knowledge_id/:id/revert", g.OwnedChunkKBOrAdmin(), g.KBAccessWriteFromKnowledgeIDParam("knowledge_id"), handler.RevertChunk)
		// 删除单个生成的问题（通过分块 id） — 与其它 chunk mutation 一致：
		// KB owner OR Admin+。早期这里因为链路 (chunk_id -> knowledge_id ->
		// kb -> creator_id) 还没接通，被临时降级成 Contributor，导致一个
		// 「能编辑所有 chunk 的同样规则在这条路由上反而更宽松」的不一致。
		// 现在通过 KBCreatorLookupFromChunkIDParam 把那一跳补上，统一矩阵。
		chunks.DELETE("/by-id/:id/questions", g.OwnedChunkKBOrAdminFromChunkID(), g.KBAccessWriteFromChunkIDParam("id"), handler.DeleteGeneratedQuestion)
		chunks.PUT("/by-id/:id/questions", g.OwnedChunkKBOrAdminFromChunkID(), g.KBAccessWriteFromChunkIDParam("id"), handler.UpsertGeneratedQuestion)
		chunks.POST("/by-id/:id/questions/regenerate", g.OwnedChunkKBOrAdminFromChunkID(), g.KBAccessWriteFromChunkIDParam("id"), handler.RegenerateGeneratedQuestions)
	}
}

// RegisterKnowledgeRoutes 注册知识相关的路由
//
// Per-KB ownership applies on the per-:id mutating routes (PR 5,
// #1303): the URL :id is a knowledge id, OwnedKnowledgeKBOrAdmin
// walks it back to KB.CreatorID so a Contributor who owns the KB can
// edit/delete any of its documents while a non-owner Contributor gets
// 403. KB-scoped upload routes (`/knowledge-bases/:id/knowledge/...`)
// reuse OwnedKBOrAdmin because the URL :id is the KB id directly.
// Body-scoped batch operations have a Contributor route gate and resolve
// their KB ownership plus Editor operation grant inside the handler.
// business 用可变参数收口：上游 main 的路由表（含 operations_test.go）以
// (r, handler, guards) 三参调用；二开在生产装配时额外注入 BusinessExtractHandler。
// 三参调用时 business 为 nil，下方 if 守卫会让所有沙盒路由跳过注册，保持上游行为一致。
func RegisterKnowledgeRoutes(r *gin.RouterGroup, handler *handler.KnowledgeHandler, args ...any) {
	g, business := knowledgeRouteArgs(args)
	// 知识库下的知识路由组（URL :id is the KB id）。Scoped API key 需要
	// ingest 能力才能写内容，且仍受 KB 范围限制；清空 KB 只允许 full-access key。
	kb := g.apiKeyGroup(r.Group("/knowledge-bases/:id/knowledge"), apiKeyIngest(apiKeyFullAccess()))
	kbRead := kb.With(apiKeyRetrieve(apiKeyFullAccess()))
	{
		kb.POST("/file", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), handler.CreateKnowledgeFromFile)
		kb.POST("/url", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), handler.CreateKnowledgeFromURL)
		kb.POST("/manual", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), handler.CreateManualKnowledge)
		kbRead.GET("", g.Viewer(), g.KBAccessRead("id"), handler.ListKnowledge)
		// 原始文件下载沿用单文件下载的 Contributor + Editor 权限边界。
		kbRead.POST("/batch-download", g.Contributor(), g.KBAccessWrite("id"), handler.BatchDownloadKnowledge)
		kbRead.GET("/folders", g.Viewer(), g.KBAccessRead("id"), handler.ListKnowledgeFolders)
		kb.PUT("/folders", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), handler.RenameKnowledgeFolder)
		// Clearing all contents under a KB is a destructive op; gate
		// behind Admin instead of Contributor.
		kb.With(apiKeyFullAccess()).DELETE("", g.Admin(), g.KBAccessWrite("id"), handler.ClearKnowledgeBaseContents)

		// === 日常事务沙盒：业务提取路由（挂在 BusinessExtractHandler 上） ===
		if business != nil {
			// 启动幂等回填：发票分类提取规则底稿（存在且已配置则严格跳过，防覆盖）
			business.SeedInvoiceExtractRuleBackfill(context.Background())
			// 启动幂等回填：合同/制度/通知公告四模块字段目录（只补空值，不覆盖用户改动）
			business.SeedBusinessExtractConfigBackfill(context.Background())
			// 启动幂等清理：把列表系统列（fileName）从存量提取规则里移除——它不是提取字段，
			// 是旧 seed 遗留的幽灵字段（会出现在「提取规则」表里让用户困惑）。
			business.StripListSystemFieldsFromConfigs(context.Background())
			// 启动幂等修复：存量发票物理页码（P5、P5 那类跨块错标），只重算页码不重跑模型。
			// 放到后台跑：它要扫全表 metadata、再为可疑文件逐个加载 chunks，真机实测
			// 会让进程启动多等约 30 秒，健康检查在这段时间返回 000（滚动发布期间表现为
			// 「新实例还没起来」）。修复只改 invoices[].page_no，晚几秒生效没有副作用。
			go business.RepairInvoicePhysicalPages(context.Background())
			// 启动幂等修复：存量发票「明细串页 + 税率错标」（第 27 轮）。
			// 只对元数据层面可疑的文件加载 chunks，按页重建明细并做四元数学强校验；
			// 修好后 candidates 归零，后续启动不再写库。
			go business.RepairInvoiceItemsAndFinancials(context.Background())
			// 启动幂等修复（第 42 轮）：光伏账单概览字段缺失 / 提取状态僵尸在途。
			// 用归一化 + 确定性快筛从已解析 chunks 直接补回，不调模型、不覆盖完整数据。
			go business.RepairSolarBillOverviews(context.Background())
			// 启动幂等修复（第 43 轮）：市电账单居民（定比）计费电量与票面对齐。
			// 历史管线把 residential_readings[].bill_kwh 写成「本期电量 × 0.015」
			// （甚至乘两次，2026-07 = 147.32），而票面 fee_items 的 (5)目录电费
			// qty 全部正确。这里只改派生缓存，不动票面分项、不动已锁定的分摊金额。
			go business.RepairResidentBillingKwh(context.Background())
			// 启动幂等清理：分类已删除、配置仍残留的孤儿提取配置（软删归档）
			business.CleanupOrphanExtractConfigs(context.Background())
			// 启动幂等迁移：把存量已知长文本字段（备注/摘要/说明…）从 text 升级为
			// textarea（多行文本）。此前只有 text 一种类型，抽屉渲染成单行输入框，
			// 长内容被截断（真机截图「业务流水号:2026102215...」）。
			// 同步执行：只做 jsonb 局部更新，毫秒级，无需放后台。
			business.MigrateLongTextFieldsToTextarea(context.Background())
			kb.POST("/:knowledgeId/extract-business", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), business.ExtractBusinessDocument)
			kb.PUT("/:knowledgeId/invoice-metadata", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), business.UpdateInvoiceMetadata)
			// 第 102 轮：历史记录抽屉的「文件名」编辑。只写 title（展示名），
			// 从接口层面保证不碰 file_name / 解析产物 / 提取关联。
			kb.PUT("/:knowledgeId/display-title", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), business.RenameKnowledgeDisplayTitle)
			// 第 103 轮：数电发票 .xml 上传（确定性解析，绕开 docreader —— 它不支持 xml）。
			// 与通用 upload 的差别只在「谁来解析」：存文件仍走同一条创建链路。
			kb.POST("/e-invoice-xml", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), business.CreateInvoiceFromXML)
			kb.POST("/:knowledgeId/extract-invoice", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), func(c *gin.Context) { business.ExtractInvoice(c, "") })
			kb.POST("/:knowledgeId/extract-invoice-page", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), business.ExtractInvoicePage)
			kb.POST("/:knowledgeId/delete-invoice-page", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), business.DeleteInvoicePage)
			kb.POST("/:knowledgeId/extract-contract", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), func(c *gin.Context) { business.ExtractContract(c, "") })
			kb.POST("/:knowledgeId/extract-regulation", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), func(c *gin.Context) { business.ExtractRegulation(c, "") })
			kb.POST("/:knowledgeId/extract-award-punish", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), func(c *gin.Context) { business.ExtractAwardPunish(c, "") })
			kb.POST("/:knowledgeId/extract-utility-bill", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), business.ExtractUtilityBill)
			// 能耗台账提取（energy scope）：走中台 document 管线 + 读数反算后处理。
			// 与 extract-utility-bill 的区别：后者是国网电费账单明细级专用管线，
			// 前者是账期台账级口径（中台字段字典 + 六同步 + 用量守卫）。
			kb.POST("/:knowledgeId/extract-energy", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), func(c *gin.Context) { business.ExtractEnergy(c, "") })
			kb.POST("/:knowledgeId/extract-solar-bill", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), business.ExtractSolarBill)
			kb.POST("/:knowledgeId/extract-fleet-document", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), business.ExtractFleetDocument)
			kbRead.GET("/deleted-knowledge", g.Viewer(), g.KBAccessRead("id"), business.ListDeletedKnowledge)
			// 			kbRead.GET("/deleted-knowledge", g.Viewer(), g.KBAccessRead("id"), business.ListDeletedKnowledge)
			kb.POST("/deleted-knowledge/:knowledgeId/restore", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), business.RestoreDeletedKnowledge)
			kb.POST("/deleted-knowledge/:knowledgeId/purge", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), business.PurgeDeletedKnowledge)
			kbRead.GET("/deleted-knowledge/:knowledgeId/preview", g.Viewer(), g.KBAccessRead("id"), business.PreviewDeletedKnowledgeFile)
			kbRead.GET("/fleet-overview-stats", g.Viewer(), g.KBAccessRead("id"), business.FleetOverviewStats)
			// 源文件直连预览 URL（COS 预签名 / local /r/ 授权），供前端 iframe/img 无头直连
			kbRead.GET("/:knowledgeId/preview-url", g.Viewer(), g.KBAccessRead("id"), business.GetKnowledgePreviewURL)
		}

		// === 日常事务沙盒：系统级迁移接口（仅租户 Admin，禁止 API Key 调用） ===
		if business != nil {
			r.POST("/system/migrate-local-to-cos", middleware.DenyAPIKeyPrincipal(), g.Admin(), business.MigrateLocalToCOS)
		}

		// === 日常事务沙盒：业务列表/配置路由（挂在 /knowledge-bases/:id 直接子路径下） ===
		if business != nil {
			kbDirect := g.apiKeyGroup(r.Group("/knowledge-bases/:id"), apiKeyRetrieve(apiKeyFullAccess()))
			kbDirectRead := kbDirect.With(apiKeyRetrieve(apiKeyFullAccess()))
			{
				kbDirectRead.GET("/invoices", g.Viewer(), g.KBAccessRead("id"), business.ListInvoiceRecords)
				kbDirectRead.GET("/invoice-overview-stats", g.Viewer(), g.KBAccessRead("id"), business.InvoiceOverviewStats)
				// 第 116 轮：发票数据分析聚合（KPI/月度/分类/供应商/税率/车牌/分类月度/异常 8 类）。
				kbDirectRead.GET("/invoices/analytics", g.Viewer(), g.KBAccessRead("id"), business.InvoiceAnalytics)
				// 第 117-A 轮：智能动态分析引擎 v2（与上面旧接口并存，117-B 才切前端）。
				//   scopes      左侧视角导航树（全局 → 卡片 → 子分类，含自定义分类）
				//   blueprint   视角蓝图（缓存优先 / AI 规划 / 规则兜底）
				//   query       100% 库内动态聚合（< 5KB）
				//   drill-records 联动表行内展开明细
				//   report-summary 图文报告中文结论（LLM 优先，规则兜底）
				kbDirectRead.GET("/invoices/analytics/scopes", g.Viewer(), g.KBAccessRead("id"), business.InvoiceAnalyticsScopes)
				kbDirectRead.GET("/invoices/analytics/blueprint", g.Viewer(), g.KBAccessRead("id"), business.InvoiceAnalyticsBlueprint)
				kbDirectRead.GET("/invoices/analytics/drill-records", g.Viewer(), g.KBAccessRead("id"), business.InvoiceAnalyticsDrillRecords)
				kbDirect.POST("/invoices/analytics/blueprint/regenerate", g.Viewer(), g.KBAccessRead("id"), business.InvoiceAnalyticsBlueprintRegenerate)
				kbDirect.PUT("/invoices/analytics/blueprint", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), business.InvoiceAnalyticsBlueprintUpdate)
				kbDirect.POST("/invoices/analytics/query", g.Viewer(), g.KBAccessRead("id"), business.InvoiceAnalyticsQuery)
				kbDirect.POST("/invoices/analytics/report-summary", g.Viewer(), g.KBAccessRead("id"), business.InvoiceAnalyticsReportSummary)
				// 第 117-C 轮：AI 问数（自然语言 → 受约束积木 → 库内聚合）。
				// 只读：不落业务数据，也不改动蓝图。
				kbDirect.POST("/invoices/analytics/ask", g.Viewer(), g.KBAccessRead("id"), business.InvoiceAnalyticsAsk)
				// 源文件 ↔ 发票列表 100% 对齐巡检（只读，返回孤儿清单与原因）
				kbDirectRead.GET("/invoice-alignment-summary", g.Viewer(), g.KBAccessRead("id"), business.InvoiceAlignmentSummaryHandler)
				kbDirectRead.GET("/invoice-pending-delete-sweep", g.Viewer(), g.KBAccessRead("id"), business.InvoicePendingDeleteSweepHandler)

				kbDirectRead.GET("/invoice-tax-rates", g.Viewer(), g.KBAccessRead("id"), business.ListInvoiceTaxRates)
				// 第 115 轮：发票批量转移归属分类。
				// 计数接口与列表解耦（列表带日期/关键词筛选，用它算「同销售方共几张」
				// 会随筛选漂移）；转移接口在单事务内完成四键同源改写。
				kbDirectRead.GET("/invoice-seller-counts", g.Viewer(), g.KBAccessRead("id"), business.InvoiceSellerCounts)
				kbDirect.POST("/invoices/batch-transfer", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), business.InvoiceBatchTransfer)
				kbDirectRead.GET("/contracts", g.Viewer(), g.KBAccessRead("id"), business.ListContractRecords)
				kbDirectRead.GET("/contracts/overview-stats", g.Viewer(), g.KBAccessRead("id"), business.ContractOverviewStats)
				kbDirectRead.GET("/contract-types", g.Viewer(), g.KBAccessRead("id"), business.ListContractTypes)
				kbDirectRead.GET("/regulations", g.Viewer(), g.KBAccessRead("id"), business.ListRegulationRecords)
				kbDirectRead.GET("/regulations/overview-stats", g.Viewer(), g.KBAccessRead("id"), business.RegulationOverviewStats)
				kbDirectRead.GET("/regulation-types", g.Viewer(), g.KBAccessRead("id"), business.ListRegulationTypes)
				kbDirectRead.GET("/award-punish-records", g.Viewer(), g.KBAccessRead("id"), business.ListAwardPunishRecords)
				kbDirectRead.GET("/award-punish-records/overview-stats", g.Viewer(), g.KBAccessRead("id"), business.AwardPunishOverviewStats)
				kbDirectRead.GET("/award-punish-types", g.Viewer(), g.KBAccessRead("id"), business.ListAwardPunishTypes)
				kbDirectRead.GET("/utility-bill-records", g.Viewer(), g.KBAccessRead("id"), business.ListUtilityBillRecords)
				kbDirectRead.GET("/solar-bill-records", g.Viewer(), g.KBAccessRead("id"), business.ListSolarBillRecords)
				// 能耗台账（energy scope）：账期级记录，筛选主轴是月粒度账期
				kbDirectRead.GET("/energy-records", g.Viewer(), g.KBAccessRead("id"), business.ListEnergyRecords)
				kbDirectRead.GET("/energy-records/overview-stats", g.Viewer(), g.KBAccessRead("id"), business.EnergyOverviewStats)
				kbDirectRead.GET("/energy-types", g.Viewer(), g.KBAccessRead("id"), business.ListEnergyTypes)
				kbDirectRead.GET("/recognition-config", g.Viewer(), g.KBAccessRead("id"), business.GetRecognitionConfig)
				kbDirect.PUT("/recognition-config", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), business.SaveRecognitionConfig)
				kbDirect.POST("/recognition/reassess", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), business.ReassessRecognition)
				// 提取规则配置（可配置字段提取规则）：车队档案与日常事务共用
				kbDirectRead.GET("/extract-config", g.Viewer(), g.KBAccessRead("id"), business.GetExtractConfig)
				kbDirect.POST("/extract-config", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), business.SaveExtractConfig)
				kbDirect.POST("/extract-config/test", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), business.TestExtractConfig)
				// 智能配置（纯建议接口，不落库）：建议只在响应里返回，
				// 落库一律由用户在界面上点「保存」触发既有接口。
				// 第 76 轮：全局下线「用样票生成字段」——接口与前端入口一并移除。
				// 正常文件上传与规则测试不受影响（下面两条保留）。
				kbDirect.POST("/extract-config/ai-suggest-rules", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), business.AISuggestRules)
			}
		}
	}

	// Image gallery: list every image asset of a KB (read-only, Viewer+).
	// Lives directly under /knowledge-bases/:id so it parallels /knowledge,
	// /faq and /tags rather than nesting under /knowledge (documents).
	kbImages := g.apiKeyGroup(r.Group("/knowledge-bases/:id"), apiKeyRetrieve(apiKeyFullAccess()))
	kbImagesRead := kbImages.With(apiKeyRetrieve(apiKeyFullAccess()))
	{
		kbImagesRead.GET("/images", g.Viewer(), g.KBAccessRead("id"), handler.ListImages)
		// Same listing with the filter as a JSON body: knowledge_ids escapes
		// the URL-length cap, so the source picker's select-all can name
		// every document of a large KB.
		kbImagesRead.POST("/images", g.Viewer(), g.KBAccessRead("id"), handler.ListImagesPost)
		// Self-describing gallery contract: live attribute sources, the
		// resolved attribute list (definitions + merged usage) and the
		// caller's search activation state. Per-KB because KB-defined
		// attribute sources resolve against :id.
		kbImagesRead.GET("/gallery-config", g.Viewer(), g.KBAccessRead("id"), handler.GetGalleryConfig)
	}

	// Whole-KB index rebuild after an indexing-strategy change (called by the
	// KB settings modal via POST /api/v1/knowledge-bases/:id/rebuild-index).
	// Content write like /knowledge/batch-reparse: ingest-capable API keys
	// may call it; JWT callers need Contributor+ with KB write access, and
	// the handler re-validates ownership before enqueueing.
	kbRebuild := g.apiKeyGroup(r.Group("/knowledge-bases/:id"), apiKeyIngest(apiKeyFullAccess()))
	kbRebuild.POST("/rebuild-index", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), handler.RebuildKnowledgeBaseIndex)

	// 知识路由组（URL :id is a knowledge id; the guard walks it to the parent KB）
	kgrp := r.Group("/knowledge")
	k := g.apiKeyGroup(kgrp, apiKeyIngest(apiKeyFullAccess()))
	kRead := k.With(apiKeyRetrieve(apiKeyFullAccess()))
	{
		// Cross-knowledge endpoints (no :id) can't be gated on a single
		// KB via the URL — they accept a kb_id (or source/target KB) in the
		// body and the handler fans out the access check itself. /batch and
		// /search are read routes (retrieve). /move, /batch-delete,
		// /batch-reparse and /tags are content writes that each bound
		// themselves to a single (or source+target) KB and enforce the API
		// key's KB allow-list downstream — MoveKnowledge via
		// requireTenantAPIKeyKnowledgeBases(source,target); the batch ops via
		// validateKnowledgeBaseAccessWithKBID (requireTenantAPIKeyKnowledgeBase)
		// plus a per-item "belongs to the authorized KB" check in the handler
		// and service. They are therefore declared for API keys under the
		// ingest capability, matching their single-document siblings
		// (k.DELETE("/:id"), k.POST("/:id/reparse"), k.PUT("/:id")).
		kRead.GET("/batch", g.Viewer(), handler.GetKnowledgeBatch)
		kRead.GET("/:id", g.Viewer(), g.KBAccessReadFromKnowledgeIDParam("id"), handler.GetKnowledge)
		kRead.GET("/:id/stages", g.Viewer(), g.KBAccessReadFromKnowledgeIDParam("id"), handler.GetKnowledgeSpans)
		kRead.GET("/:id/spans", g.Viewer(), g.KBAccessReadFromKnowledgeIDParam("id"), handler.GetKnowledgeSpans)
		k.DELETE("/:id", g.OwnedKnowledgeKBOrAdmin(), g.KBAccessWriteFromKnowledgeIDParam("id"), handler.DeleteKnowledge)
		k.PUT("/:id", g.OwnedKnowledgeKBOrAdmin(), g.KBAccessWriteFromKnowledgeIDParam("id"), handler.UpdateKnowledge)
		k.POST("/:id/regenerate-summary", g.OwnedKnowledgeKBOrAdmin(), g.KBAccessWriteFromKnowledgeIDParam("id"), handler.RegenerateKnowledgeSummary)
		k.PUT("/manual/:id", g.OwnedKnowledgeKBOrAdmin(), g.KBAccessWriteFromKnowledgeIDParam("id"), handler.UpdateManualKnowledge)
		k.POST("/:id/reparse", g.OwnedKnowledgeKBOrAdmin(), g.KBAccessWriteFromKnowledgeIDParam("id"), handler.ReparseKnowledge)
		k.POST("/:id/cancel-parse", g.OwnedKnowledgeKBOrAdmin(), g.KBAccessWriteFromKnowledgeIDParam("id"), handler.CancelKnowledgeParse)
		// Downloading exposes the original source file, so it has a stricter
		// boundary than viewing parsed content or previewing it: tenant Viewers
		// cannot download from their own workspace, and org-shared Viewer access
		// cannot download from the source workspace. API keys still follow the
		// retrieve capability declared by kRead; role guards intentionally defer
		// machine-principal authorization to the API-key gate.
		kRead.GET("/:id/download", g.Contributor(), g.KBAccessWriteFromKnowledgeIDParam("id"), handler.DownloadKnowledgeFile)
		kRead.GET("/:id/preview", g.Viewer(), g.KBAccessReadFromKnowledgeIDParam("id"), handler.PreviewKnowledgeFile)
		// 源文件直连预览 URL（COS 预签名 / local /r/ 授权），浏览器无头直连用
		if business != nil {
			kRead.GET("/:id/preview-url", g.Viewer(), g.KBAccessReadFromKnowledgeIDParam("id"), business.GetKnowledgePreviewURL)
		}
		k.PUT("/image/:id/:chunk_id", g.OwnedKnowledgeKBOrAdmin(), g.KBAccessWriteFromKnowledgeIDParam("id"), handler.UpdateImageInfo)
		kRead.GET("/search", g.Viewer(), handler.SearchKnowledge)
		kRead.GET("/move/progress/:task_id", g.Viewer(), handler.GetKnowledgeMoveProgress)
		// Batch / cross-KB content writes: JWT Contributor+, or an API key
		// with the ingest capability (or full access). Each handler binds the
		// operation to a single (move: source+target) KB and rejects any KB
		// or knowledge id outside the key's allow-list, so a scoped ingest key
		// can only touch KBs it is already permitted to write.
		k.PUT("/tags", g.Contributor(), handler.UpdateKnowledgeTagBatch)
		k.POST("/batch-reparse", g.Contributor(), handler.BatchReparseKnowledge)
		k.POST("/batch-delete", g.Contributor(), handler.BatchDeleteKnowledge)
		k.POST("/folder", g.Contributor(), handler.MoveKnowledgeToFolder)
		k.POST("/move", g.Contributor(), handler.MoveKnowledge)
	}
}

// RegisterFAQRoutes 注册 FAQ 相关路由
//
// FAQ entries are KB content: reads are Viewer+, all mutations
// (create / update / upsert / delete / batch field+tag updates,
// import display flag) are Contributor+. Search is read-only.
func RegisterFAQRoutes(r *gin.RouterGroup, handler *handler.FAQHandler, g *rbacGuards) {
	if handler == nil {
		return
	}
	// FAQ entries 是 KB 的子资源（FAQ-type KB 的内容主体）。修改 FAQ
	// 等价于修改 KB 内容，必须遵循 KB 的"creator OR Admin+"矩阵 ——
	// 跟 chunks / wiki pages 保持一致。Viewer+ 可以读，Contributor 不能
	// 改不属于自己的 KB 的 FAQ。
	faq := g.apiKeyGroup(r.Group("/knowledge-bases/:id/faq"), apiKeyIngest(apiKeyFullAccess()))
	faqRead := faq.With(apiKeyRetrieve(apiKeyFullAccess()))
	{
		// KBAccessRead/Write resolve own/shared/agent-visible access and
		// rewrite the request's tenant context — handler no longer
		// carries an effectiveCtxForKB helper.
		faqRead.GET("/entries", g.Viewer(), g.KBAccessRead("id"), handler.ListEntries)
		faqRead.GET("/entries/export", g.Viewer(), g.KBAccessRead("id"), handler.ExportEntries)
		faqRead.GET("/entries/:entry_id", g.Viewer(), g.KBAccessRead("id"), handler.GetEntry)
		faq.POST("/entries", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), handler.UpsertEntries)
		faq.PATCH("/entries", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), handler.PatchEntriesBatch)
		faq.POST("/entry", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), handler.CreateEntry)
		faq.PUT("/entries/:entry_id", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), handler.UpdateEntry)
		faq.POST("/entries/:entry_id/similar-questions", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), handler.AddSimilarQuestions)
		// Unified batch update API - supports is_enabled, is_recommended, tag_id
		faq.PUT("/entries/fields", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), handler.UpdateEntryFieldsBatch)
		faq.PUT("/entries/tags", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), handler.UpdateEntryTagBatch)
		faq.DELETE("/entries", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), handler.DeleteEntries)
		// Search is a read route: scoped API keys may call it with retrieve
		// even though POST is otherwise an unsafe method.
		faqRead.POST("/search", g.Viewer(), g.KBAccessRead("id"), handler.SearchFAQ)
		// FAQ import result display status
		faq.PUT("/import/last-result/display", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), handler.UpdateLastImportResultDisplayStatus)
	}
	// FAQ import progress route (outside of knowledge-base scope) — Viewer+.
	// Scoped API keys that can ingest (they start the import) or retrieve may
	// poll their own import/dry-run progress. The task is tenant-scoped by
	// requireTaskProgressTenant, so a key only ever sees its own tenant's
	// tasks. Declared through apiKeyRoute so the APIKeyGate doesn't fail-closed
	// and 403 the poller with "scope does not allow this operation".
	g.apiKeyRoute(r, http.MethodGet, "/faq/import/progress/:task_id",
		apiKeyRetrieve(apiKeyIngest(apiKeyFullAccess())), g.Viewer(), handler.GetImportProgress)
}

// RegisterKnowledgeBaseRoutes 注册知识库相关的路由
func RegisterKnowledgeBaseRoutes(r *gin.RouterGroup, handler *handler.KnowledgeBaseHandler, g *rbacGuards) {
	// 知识库路由组。API-key 可达性按能力分两档，全部通过 apiKeyGroup 声明，
	// 不要再用裸 kbgrp.Handle 注册（那会绕过网关、对所有 key 静默默认拒绝）：
	//
	//   1. 读取（list/detail/search/progress/move-targets）—— retrieve OR full-access（kb）
	//   2. KB 生命周期管理（create/copy/duplicate/update/delete）
	//      —— manage_kbs OR full-access（kbManagement）
	//
	// 第 2 档整条 KB 生命周期共用同一策略：manage_kbs 是「管理知识库」capability，
	// 建/拷/改/删都是它的分内事。KB 的 allow-list 仍在下游生效——copy/duplicate/
	// update/delete 的目标 KB 会被 allow-list 兜住；create 无源可约束，限定 allow-list
	// 的 key 建出的新 KB 落在其 allow-list 之外（同租户、无越权，只是建完自己管不到），
	// 空 allow-list 的 key 则是全租户 KB 管理、新建天然在范围内。KB 内容写入（文档/
	// 分块/FAQ/Tag/Wiki）由对应子路由的 ingest 能力控制，不在本组。
	kbgrp := r.Group("/knowledge-bases")
	kb := g.apiKeyGroup(kbgrp, apiKeyRetrieve(apiKeyFullAccess()))
	kbManagement := kb.With(apiKeyManageKnowledgeBases(apiKeyFullAccess()))
	{
		// 创建知识库 — JWT Contributor+；API key 需 manage_kbs 或 full-access。
		kbManagement.POST("", g.Contributor(), handler.CreateKnowledgeBase)
		// 获取知识库列表 — Viewer+ for JWT callers; retrieve-capable API keys pass via the gate.
		kb.GET("", g.Viewer(), handler.ListKnowledgeBases)
		// 获取知识库详情 — Viewer+ 且对 KB 有 read 权限
		kb.GET("/:id", g.Viewer(), g.KBAccessRead("id"), handler.GetKnowledgeBase)
		// 更新/删除知识库 — 两层正交鉴权，缺一不可：
		//   OwnedKBOrAdmin  管「租户内」归属：非创建者的 Contributor 改不了
		//                   同事的 KB（跨租户 KB 在此走 lookup=NotFound → 交给
		//                   下游处理，不在此拦）。
		//   KBAccessWrite   管「跨租户」访问级：自有 KB 或被组织共享(editor)。
		// handler 内再按 permission/所有者租户做最终判定 —— 尤其 DeleteKnowledgeBase
		// 以调用者「自身」租户(c.Keys，未被 KBAccess 改写)校验 kb.TenantID，
		// 把删除锁死为「所有者租户 + Admin」，共享 editor 无法删除源 KB。
		kbManagement.PUT("/:id", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), handler.UpdateKnowledgeBase)
		kbManagement.PATCH("/:id", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), handler.PatchKnowledgeBase)
		// 立即重新生成知识库 AI 描述 — 与更新知识库同档鉴权；同步执行一次小模型调用。
		kbManagement.POST("/:id/profile/generate", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"),
			handler.GenerateKnowledgeBaseProfile)
		kbManagement.DELETE("/:id", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), handler.DeleteKnowledgeBase)
		// 置顶/取消置顶知识库 — 创建者本人 OR Admin+ 且对 KB 有 write 权限
		// Pin state is now per-(user, kb) (migration 000050). Anyone with
		// at least Viewer-level read access to the KB — including users
		// who reached it via a shared agent — may pin it for themselves;
		// no edit permission is required. The OwnedKBOrAdmin guard was
		// removed accordingly. The route still requires KB read access
		// so callers can't poke at KBs they can't see.
		kb.PUT("/:id/pin", g.Viewer(), g.KBAccessRead("id"), handler.TogglePinKnowledgeBase)
		// 混合搜索 — Viewer+ 且对 KB 有 read 权限 (read-only)
		// POST is preferred; GET with JSON body is kept for backward compatibility (#1727).
		kb.POST("/:id/hybrid-search", g.Viewer(), g.KBAccessRead("id"), handler.HybridSearch)
		kb.GET("/:id/hybrid-search", g.Viewer(), g.KBAccessRead("id"), handler.HybridSearch)
		// 拷贝知识库 — 产出新 KB，与 create 同档：JWT Contributor+，API key 需 manage_kbs 或 full-access。
		// 源 KB 通过 body 里的 source_id 传入（非 :id 路径参数），无法套用基于路径参数
		// 的 KBAccessRead，故源/目标 KB 的租户归属与 allow-list 校验在 handler 内完成
		// （requireTenantAPIKeyKnowledgeBases 会把 source_id/target_id 兜进 allow-list）。
		// 副本归调用者所有，不需要原 KB 的所有权。
		kbManagement.POST("/copy", g.Contributor(), handler.CopyKnowledgeBase)
		// 创建知识库副本 — 产出新 KB，与 create 同档：JWT Contributor+，API key 需 manage_kbs 或 full-access；
		// 且对源 KB 有 read 权限（KBAccessRead 会对限定 key 兜住源 KB）。只创建新的 KB 设置记录，不复制内容/索引/分享。
		kbManagement.POST("/:id/duplicate", g.Contributor(), g.KBAccessRead("id"), handler.DuplicateKnowledgeBase)
		// 获取知识库复制进度 — Viewer+；只读。manage_kbs（发起 copy 的 key）或
		// retrieve 均可轮询；任务按租户隔离（requireTaskProgressTenant），key 只能
		// 查本租户任务。
		kb.With(apiKeyRetrieve(apiKeyManageKnowledgeBases(apiKeyFullAccess()))).
			GET("/copy/progress/:task_id", g.Viewer(), handler.GetKBCloneProgress)
		// 获取可移动目标知识库列表 — Viewer+ 且对 KB 有 read 权限
		kb.GET("/:id/move-targets", g.Viewer(), g.KBAccessRead("id"), handler.ListMoveTargets)
	}
}

// RegisterImageAttrRoutes wires the global, read-only image-attribute registry
// that drives the KB editor's attribute panel.
//
// The registry is a single source of truth, so adding an attribute is a
// backend-only change (one registry row) and the UI follows automatically. It
// carries no KB id and needs only the Viewer role, so — like the other
// read-only KB-editor helpers GET /chunker/preview and GET
// /system/parser-engines — it is mounted at the top level rather than under
// the /knowledge-bases collection.
func RegisterImageAttrRoutes(r *gin.RouterGroup, handler *handler.KnowledgeBaseHandler, g *rbacGuards) {
	g.apiKeyRoute(r, http.MethodGet, "/image-attrs/schema",
		apiKeyRetrieve(apiKeyFullAccess()), g.Viewer(), handler.GetImageAttrsSchema)
	// Same shape and the same audience as the schema above: a read-only list of
	// what the settings panel can offer, with no KB id, so the Viewer role is
	// enough. Mounted here rather than under /knowledge-bases because neither
	// the list nor a pipeline id is knowledge-base-specific.
	g.apiKeyRoute(r, http.MethodGet, "/image-pipelines",
		apiKeyRetrieve(apiKeyFullAccess()), g.Viewer(), handler.GetImagePipelines)
	// The settings panel asks this while the user edits, so that a combination
	// the pipeline cannot run is pointed out before the save rather than
	// rejected by it. Read-only, global, and answered from the pipeline's own
	// rules, so only the Viewer role is required.
	g.apiKeyRoute(r, http.MethodPost, "/image-pipelines/validate",
		apiKeyRetrieve(apiKeyFullAccess()), g.Viewer(), handler.ValidateImagePipelines)
}

// RegisterKnowledgeBaseActivityRoutes exposes the read-only per-KB activity
// feed. It intentionally stays JWT-only: audit history is a sensitive owner
// surface and no existing workspace API-key capability grants audit access.
func RegisterKnowledgeBaseActivityRoutes(r *gin.RouterGroup, auditHandler *handler.AuditLogHandler, g *rbacGuards) {
	if auditHandler == nil {
		return
	}
	r.GET("/knowledge-bases/:id/activity",
		g.OwnedKBOrAdmin(), g.KBAccessRead("id"), auditHandler.ListKnowledgeBaseActivity)
}

// RegisterKnowledgeTagRoutes 注册知识库标签相关路由。
//
// Tags are KB metadata: Viewer reads, Contributor writes. Per-KB
// ownership granularity for tags is out of scope for PR 2; this is
// purely role-based.
func RegisterKnowledgeTagRoutes(r *gin.RouterGroup, tagHandler *handler.TagHandler, g *rbacGuards) {
	if tagHandler == nil {
		return
	}
	// Tags 是 KB 的子资源 — 创建/编辑/删除标签会改变 KB 内容的检索分类
	// 行为，应该与 KB 主体的"creator OR Admin+"矩阵一致，避免一个无
	// 关 Contributor 在他人 KB 里乱建/删标签影响 KB owner 的内容组织。
	kbTags := g.apiKeyGroup(r.Group("/knowledge-bases/:id/tags"), apiKeyIngest(apiKeyFullAccess()))
	kbTagsRead := kbTags.With(apiKeyRetrieve(apiKeyFullAccess()))
	{
		// KBAccessRead/Write resolve own/shared/agent-visible access and
		// rewrite the request's tenant context to the effective tenant
		// for the duration of the handler — so the handler no longer
		// needs its own effectiveCtxForKB helper.
		kbTagsRead.GET("", g.Viewer(), g.KBAccessRead("id"), tagHandler.ListTags)
		kbTags.POST("", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), tagHandler.CreateTag)
		kbTags.PUT("/:tag_id", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), tagHandler.UpdateTag)
		kbTags.DELETE("/:tag_id", g.OwnedKBOrAdmin(), g.KBAccessWrite("id"), tagHandler.DeleteTag)
	}
}

// RegisterWikiPageRoutes registers wiki page related routes.
//
// Wiki pages are KB content (wiki mode): reads are Viewer+ and gated by
// KBAccessRead (own / org-shared / via shared agent), matching FAQ /
// chunk / tag read routes. Content mutations (create/update/delete) and
// maintenance actions (rebuild-links, auto-fix, change issue status)
// honour per-KB ownership via OwnedWikiKBOrAdmin (PR 5, #1303): the URL
// :kb_id resolves directly to the owning KB so a Contributor who owns
// the KB can manage its wiki, while a non-owner Contributor gets 403.
func RegisterWikiPageRoutes(r *gin.RouterGroup, wikiHandler *handler.WikiPageHandler, g *rbacGuards) {
	wiki := g.apiKeyGroup(r.Group("/knowledgebase/:kb_id/wiki"), apiKeyIngest(apiKeyFullAccess()))
	wikiRead := wiki.With(apiKeyRetrieve(apiKeyFullAccess()))
	{
		// Page CRUD
		wikiRead.GET("/pages", g.Viewer(), g.KBAccessRead("kb_id"), wikiHandler.ListPages)
		wiki.POST("/pages", g.OwnedWikiKBOrAdmin(), g.KBAccessWrite("kb_id"), wikiHandler.CreatePage)
		wiki.PUT("/move-page", g.OwnedWikiKBOrAdmin(), g.KBAccessWrite("kb_id"), wikiHandler.MovePage)
		wikiRead.GET("/pages/*slug", g.Viewer(), g.KBAccessRead("kb_id"), wikiHandler.GetPage)
		wiki.PUT("/pages/*slug", g.OwnedWikiKBOrAdmin(), g.KBAccessWrite("kb_id"), wikiHandler.UpdatePage)
		wiki.DELETE("/pages/*slug", g.OwnedWikiKBOrAdmin(), g.KBAccessWrite("kb_id"), wikiHandler.DeletePage)

		// Revision history (slug is a catch-all like /pages; revert carries
		// the slug in the body for the same reason move-page does)
		wikiRead.GET("/revisions/*slug", g.Viewer(), g.KBAccessRead("kb_id"), wikiHandler.ListRevisions)
		wiki.POST("/revert", g.OwnedWikiKBOrAdmin(), g.KBAccessWrite("kb_id"), wikiHandler.RevertPage)

		// Folder tree (directory nodes)
		wikiRead.GET("/folders", g.Viewer(), g.KBAccessRead("kb_id"), wikiHandler.ListFolders)
		wiki.POST("/folders", g.OwnedWikiKBOrAdmin(), g.KBAccessWrite("kb_id"), wikiHandler.CreateFolder)
		wiki.PUT("/folders/:folder_id", g.OwnedWikiKBOrAdmin(), g.KBAccessWrite("kb_id"), wikiHandler.UpdateFolder)
		wiki.DELETE("/folders/:folder_id", g.OwnedWikiKBOrAdmin(), g.KBAccessWrite("kb_id"), wikiHandler.DeleteFolder)

		// Special pages
		wikiRead.GET("/index", g.Viewer(), g.KBAccessRead("kb_id"), wikiHandler.GetIndex)

		// Graph and stats
		wikiRead.GET("/graph", g.Viewer(), g.KBAccessRead("kb_id"), wikiHandler.GetGraph)
		wikiRead.GET("/stats", g.Viewer(), g.KBAccessRead("kb_id"), wikiHandler.GetStats)

		// Search and maintenance
		wikiRead.GET("/search", g.Viewer(), g.KBAccessRead("kb_id"), wikiHandler.SearchPages)
		wiki.POST("/rebuild-links", g.OwnedWikiKBOrAdmin(), g.KBAccessWrite("kb_id"), wikiHandler.RebuildLinks)
		wikiRead.GET("/lint", g.Viewer(), g.KBAccessRead("kb_id"), wikiHandler.Lint)
		wiki.POST("/auto-fix", g.OwnedWikiKBOrAdmin(), g.KBAccessWrite("kb_id"), wikiHandler.AutoFix)

		// Issues
		wikiRead.GET("/issues", g.Viewer(), g.KBAccessRead("kb_id"), wikiHandler.ListIssues)
		wiki.PUT("/issues/:issue_id/status", g.OwnedWikiKBOrAdmin(), g.KBAccessWrite("kb_id"), wikiHandler.UpdateIssueStatus)
	}

	wikiSearch := g.apiKeyGroup(r.Group("/wiki-search", g.Viewer()), apiKeyRetrieve(apiKeyFullAccess()))
	{
		wikiSearch.POST("", wikiHandler.SearchPagesAcross)
	}
}

// === 日常事务沙盒：独立业务路由组（Utility/Fleet/Billing） ===

func RegisterUtilityRoutes(r *gin.RouterGroup, handler *handler.UtilityHandler, g *rbacGuards) {
	if handler == nil {
		return
	}
	ut := g.apiKeyGroup(r.Group("/utilities"), apiKeyRetrieve(apiKeyFullAccess()))
	{
		ut.GET("/field-configs", g.Viewer(), handler.ListUtilityFieldConfigs)
		ut.POST("/field-configs", g.Contributor(), handler.SaveUtilityFieldConfigs)
		// 能耗设置中台化迁移（P2）：把 utility_field_configs 合并默认分组后
		// 迁入 fleet_categories(scope=energy)。幂等，?force=1 可显式重建。
		ut.POST("/migrate-energy-scope", g.Contributor(), handler.MigrateEnergyScope)
		ut.GET("/kinds", g.Viewer(), handler.ListUtilityKinds)
		ut.POST("/kinds", g.Contributor(), handler.CreateUtilityKind)
		ut.PUT("/kinds/:id", g.Contributor(), handler.UpdateUtilityKind)
		ut.DELETE("/kinds/:id", g.Contributor(), handler.DeleteUtilityKind)
		ut.GET("/basic-accounts", g.Viewer(), handler.ListUtilityBasicAccounts)
		ut.POST("/basic-accounts", g.Contributor(), handler.CreateUtilityBasicAccount)
		ut.PUT("/basic-accounts/:id", g.Contributor(), handler.UpdateUtilityBasicAccount)
		ut.DELETE("/basic-accounts/:id", g.Contributor(), handler.DeleteUtilityBasicAccount)
		ut.GET("/basic-info", g.Viewer(), handler.GetUtilityBasicInfo)
		ut.PUT("/basic-info", g.Contributor(), handler.SaveUtilityBasicInfo)
		ut.GET("/meter-records", g.Viewer(), handler.ListUtilityMeterRecords)
		ut.POST("/meter-records", g.Contributor(), handler.CreateUtilityMeterRecord)
		ut.PUT("/meter-records/:id", g.Contributor(), handler.UpdateUtilityMeterRecord)
		ut.DELETE("/meter-records/:id", g.Contributor(), handler.DeleteUtilityMeterRecord)
		ut.GET("/meters", g.Viewer(), handler.ListUtilityMeters)
		ut.POST("/meters", g.Contributor(), handler.CreateUtilityMeter)
		ut.PUT("/meters/sort", g.Contributor(), handler.SortUtilityMeters)
		ut.PUT("/meters/:id", g.Contributor(), handler.UpdateUtilityMeter)
		ut.DELETE("/meters/:id", g.Contributor(), handler.DeleteUtilityMeter)
		ut.GET("/tariff-rules", g.Viewer(), handler.ListUtilityTariffRules)
		ut.POST("/tariff-rules", g.Contributor(), handler.CreateUtilityTariffRule)
		ut.PUT("/tariff-rules/:id", g.Contributor(), handler.UpdateUtilityTariffRule)
		ut.DELETE("/tariff-rules/:id", g.Contributor(), handler.DeleteUtilityTariffRule)
	}
}

// RegisterFleetRoutes 车队管理：车辆/驾驶员/油卡配置、档案分类/供应商/ETC、各类型记录 CRUD 与费用汇总。
func RegisterFleetRoutes(r *gin.RouterGroup, handler *handler.FleetHandler, g *rbacGuards) {
	if handler == nil {
		return
	}
	// 车队后台初始化（幂等）：车辆主数据回填 + 发票派生台账。
	// 挂在这里而不是构造函数里：构造函数会被测试反复调用，后台全表扫描会与
	// 测试写事务抢 sqlite 表锁。启动时跑一次即可，用户也可点「同步发票」重跑。
	handler.StartFleetBackfillTasks(context.Background())
	fl := g.apiKeyGroup(r.Group("/fleet"), apiKeyRetrieve(apiKeyFullAccess()))
	// [upstream-touch] 第 45 轮：人事三模块（花名册/社保/公积金）最小挂载点。
	// 全部业务逻辑在 internal/handler/hr_*.go，此处只做一次路由绑定，沿用 fl 组的
	// API-key 与 RBAC 门控，不新增 RouterParams 字段、不改 container 装配。
	handler.BindHRRoutes(fl)
	// 第 78 轮：随单附件袋建表（幂等）。必须在路由注册期就跑一次，
	// 否则「先打开抽屉看附件」这条只读路径会撞上「表不存在」→ 500。
	handler.EnsureFleetAttachmentSchema()
	{
		fl.GET("/vehicles", g.Viewer(), handler.ListFleetVehicles)
		fl.POST("/vehicles", g.Contributor(), handler.CreateFleetVehicle)
		fl.PUT("/vehicles/sort", g.Contributor(), handler.SortFleetVehicles)
		fl.PUT("/vehicles/:id", g.Contributor(), handler.UpdateFleetVehicle)
		fl.DELETE("/vehicles/:id", g.Contributor(), handler.DeleteFleetVehicle)
		fl.GET("/drivers", g.Viewer(), handler.ListFleetDrivers)
		fl.POST("/drivers", g.Contributor(), handler.CreateFleetDriver)
		fl.PUT("/drivers/sort", g.Contributor(), handler.SortFleetDrivers)
		fl.PUT("/drivers/:id", g.Contributor(), handler.UpdateFleetDriver)
		fl.DELETE("/drivers/:id", g.Contributor(), handler.DeleteFleetDriver)
		fl.GET("/fuel-cards", g.Viewer(), handler.ListFleetFuelCards)
		fl.POST("/fuel-cards", g.Contributor(), handler.CreateFleetFuelCard)
		fl.PUT("/fuel-cards/:id", g.Contributor(), handler.UpdateFleetFuelCard)
		fl.DELETE("/fuel-cards/:id", g.Contributor(), handler.DeleteFleetFuelCard)
		// 记录统计（KPI 卡片：按 record_type 计数 + 金额合计）
		fl.GET("/records/stats", g.Viewer(), handler.FleetRecordStatsHandler)
		fl.GET("/records", g.Viewer(), handler.ListFleetRecords)
		fl.POST("/records", g.Contributor(), handler.CreateFleetRecord)
		// [upstream-touch] 第 82 轮：成本台账模板导入（按文件魔数嗅探 xlsx / CSV）
		fl.POST("/records/import", g.Contributor(), handler.ImportFleetRecords82)
		fl.GET("/records/import-template", g.Viewer(), handler.FleetImportTemplate83)
		fl.PUT("/records/:id", g.Contributor(), handler.UpdateFleetRecord)
		fl.DELETE("/records/:id", g.Contributor(), handler.DeleteFleetRecord)
		// 第 78 轮：随单「非解析附件袋」（只存不解，BYTEA 直存，零解析触发）。
		// 预览走**无后缀**路由 /fleet/attachments/view?id=... ——
		// 带 .png/.pdf 后缀的路径会被生产 VPS 边缘 Nginx 的静态正则拦掉（第 61 轮同坑）。
		fl.GET("/records/:id/attachments", g.Viewer(), handler.ListFleetRecordAttachments)
		fl.POST("/records/:id/attachments", g.Contributor(), handler.UploadFleetRecordAttachments)
		fl.GET("/attachments/view", g.Viewer(), handler.ViewFleetAttachment)
		fl.DELETE("/attachments/:attID", g.Contributor(), handler.DeleteFleetAttachment)
		fl.GET("/summary", g.Viewer(), handler.GetFleetSummary)
		fl.GET("/categories", g.Viewer(), handler.ListFleetCategories)
		fl.POST("/categories", g.Contributor(), handler.CreateFleetCategory)
		fl.PUT("/categories/sort", g.Contributor(), handler.SortFleetCategories)
		fl.PUT("/categories/:id", g.Contributor(), handler.UpdateFleetCategory)
		fl.DELETE("/categories/:id", g.Contributor(), handler.DeleteFleetCategory)
		fl.GET("/cert-groups", g.Viewer(), handler.ListFleetCertGroups)
		fl.POST("/cert-groups", g.Contributor(), handler.CreateFleetCertGroup)
		fl.PUT("/cert-groups/:id", g.Contributor(), handler.UpdateFleetCertGroup)
		fl.DELETE("/cert-groups/:id", g.Contributor(), handler.DeleteFleetCertGroup)
		// 第 98 轮：发票卡片（动态自定义分类卡 + 胶囊分组）。
		// 卡片复用 fleet_cert_groups(parent_scope=invoice)，胶囊=分类行，故单独一组路由
		// 提供「卡片 + 胶囊 + 记录数」的聚合视图，避免前端为每张卡各发 3 个请求。
		fl.GET("/invoice-cards", g.Viewer(), handler.ListInvoiceCards)
		fl.POST("/invoice-cards", g.Contributor(), handler.CreateInvoiceCard)
		fl.PUT("/invoice-cards/:id", g.Contributor(), handler.UpdateInvoiceCard)
		fl.DELETE("/invoice-cards/:id", g.Contributor(), handler.DeleteInvoiceCard)
		fl.GET("/group-alias", g.Viewer(), handler.ListFleetGroupAliases)
		fl.PUT("/group-alias", g.Contributor(), handler.UpsertFleetGroupAlias)
		fl.GET("/suppliers", g.Viewer(), handler.ListFleetSuppliers)
		fl.POST("/suppliers", g.Contributor(), handler.CreateFleetSupplier)
		fl.PUT("/suppliers/:id", g.Contributor(), handler.UpdateFleetSupplier)
		fl.DELETE("/suppliers/:id", g.Contributor(), handler.DeleteFleetSupplier)
		fl.GET("/etc-cards", g.Viewer(), handler.ListFleetETCCards)
		fl.POST("/etc-cards", g.Contributor(), handler.CreateFleetETCCard)
		fl.PUT("/etc-cards/:id", g.Contributor(), handler.UpdateFleetETCCard)
		fl.DELETE("/etc-cards/:id", g.Contributor(), handler.DeleteFleetETCCard)
	}
}

// RegisterBillingRoutes 租户费用核算：租户/分时电表/月度账单（电费比例分摊+宿舍定额+水费）。
func RegisterBillingRoutes(r *gin.RouterGroup, handler *handler.BillingHandler, g *rbacGuards) {
	if handler == nil {
		return
	}
	// 幂等补列（分摊子项来源字段）：历史表没有 AutoMigrate 路径，
	// 不加这一步线上会直接 500（列不存在），而不是功能不可用。
	handler.EnsureBillingSchema()
	bl := g.apiKeyGroup(r.Group("/billing"), apiKeyRetrieve(apiKeyFullAccess()))
	{
		bl.GET("/tenants", g.Viewer(), handler.ListBillingTenants)
		bl.POST("/tenants", g.Contributor(), handler.CreateBillingTenant)
		bl.GET("/tenants/:id", g.Viewer(), handler.GetBillingTenant)
		bl.PUT("/tenants/:id", g.Contributor(), handler.UpdateBillingTenant)
		bl.DELETE("/tenants/:id", g.Contributor(), handler.DeleteBillingTenant)
		bl.GET("/tenants/:id/meters", g.Viewer(), handler.ListBillingTimeMeters)
		bl.POST("/tenants/:id/meters", g.Contributor(), handler.CreateBillingTimeMeter)
		bl.PUT("/meters/:id", g.Contributor(), handler.UpdateBillingTimeMeter)
		bl.DELETE("/meters/:id", g.Contributor(), handler.DeleteBillingTimeMeter)
		bl.GET("/meters/:id/readings", g.Viewer(), handler.GetBillingTimeReading)
		bl.PUT("/meters/:id/readings", g.Contributor(), handler.SaveBillingTimeReading)
		bl.GET("/tenants/:id/water-meters", g.Viewer(), handler.ListBillingWaterMeters)
		bl.POST("/tenants/:id/water-meters", g.Contributor(), handler.CreateBillingWaterMeter)
		bl.PUT("/water-meters/:id", g.Contributor(), handler.UpdateBillingWaterMeter)
		bl.DELETE("/water-meters/:id", g.Contributor(), handler.DeleteBillingWaterMeter)
		bl.GET("/water-meters/:id/readings", g.Viewer(), handler.GetBillingWaterReading)
		bl.PUT("/water-meters/:id/readings", g.Contributor(), handler.SaveBillingWaterReading)
		bl.GET("/water-readings", g.Viewer(), handler.ListBillingWaterReadings)
		bl.PUT("/tenants/:id/items", g.Contributor(), handler.SaveBillingTenantItems)
		bl.PUT("/tenants/:id/refs", g.Contributor(), handler.SaveBillingTenantRefs)
		bl.GET("/tenants/:id/records", g.Viewer(), handler.ListBillingRecords)
		bl.POST("/tenants/:id/records", g.Contributor(), handler.GenerateBillingRecord)
		// 第 43 轮：按月份批量重算（支持勾选单条/多条/全量），从上游源头重取
		bl.POST("/tenants/:id/records/regenerate", g.Contributor(), handler.RegenerateBillingBatch)
		// 业主视角没有自己的 billing_records 行：按周期跨全部使用单位重算
		bl.POST("/records/regenerate-by-period", g.Contributor(), handler.RegenerateBillingByPeriodHandler)
		bl.GET("/records/:id", g.Viewer(), handler.GetBillingRecord)
		bl.PUT("/records/:id", g.Contributor(), handler.UpdateBillingRecord)
		bl.DELETE("/records/:id", g.Contributor(), handler.DeleteBillingRecord)
	}
}
