package handler

// 发票批量转移归属分类（第 115 轮）。
//
// 为什么单独成文件（§0.3）：`knowledge_business.go` 是上游文件且已 3500 行，
// 这里只在上游路由表加两行注册，业务实现全部落在本文件与
// service/invoice_category_transfer.go，后续同步上游的冲突面最小。
//
// 三个接口：
//   GET  /knowledge-bases/:id/invoice-seller-counts   按销售方统计当前分类下的票数
//   POST /knowledge-bases/:id/invoices/batch-transfer 批量转移归属分类
//   （字段结构校验复用同一个 buildInvoiceFieldSchemaMap，前后端同源）
//
// 核心不变式：**一次转移要么整份文件的四键全部改对，要么一行都不改**。
// 因此每个文件都在独立事务里做「读 → 改 → 写」，任一文件失败即回滚并返回 409。

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/Tencent/WeKnora/internal/application/service"
	"github.com/Tencent/WeKnora/internal/errors"
	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
	secutils "github.com/Tencent/WeKnora/internal/utils"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// invoiceTransferCategory 是转移目标分类的元信息（含字段结构指纹）。
type invoiceTransferCategory struct {
	Name   string
	Schema service.InvoiceFieldSchema
}

// loadInvoiceCategorySchemas 加载当前全部启用的发票分类及其字段结构。
//
// 口径与 ListFleetCategories(scope=invoice) 完全一致：tenant_id=0（业务全局配置）、
// enabled、未软删、按 sort_order 排序。前后端的字段一致性校验必须读同一份数据，
// 否则会出现「前端放行、后端 400」的割裂。
func (h *BusinessExtractHandler) loadInvoiceCategorySchemas(ctx context.Context) map[string]invoiceTransferCategory {
	var cats []types.FleetCategory
	if err := h.db.WithContext(ctx).
		Where("tenant_id = 0 AND scope = ? AND enabled = TRUE AND deleted_at IS NULL", types.FleetCategoryScopeInvoice).
		Order("sort_order ASC, created_at ASC").Find(&cats).Error; err != nil {
		logger.Warnf(ctx, "load invoice category schemas failed: %v", err)
		return map[string]invoiceTransferCategory{}
	}
	out := make(map[string]invoiceTransferCategory, len(cats))
	for _, c := range cats {
		name := strings.TrimSpace(c.Name)
		if name == "" {
			continue
		}
		out[name] = invoiceTransferCategory{Name: name, Schema: service.BuildInvoiceFieldSchema(c)}
	}
	return out
}

// InvoiceSellerCounts 按销售方统计某分类下的发票张数（第 115 轮）。
//
// 与列表接口的区别（关键）：列表接口带日期/关键词/分类筛选，用它算「同销售方
// 共几张」会随用户当前筛选漂移。本接口**只按分类扫库**，与筛选完全解耦，
// 因此「全迁 M 张」的数字与真正被迁移的票数恒等。
func (h *BusinessExtractHandler) InvoiceSellerCounts(c *gin.Context) {
	ctx := c.Request.Context()
	kbID := secutils.SanitizeForLog(c.Param("id"))
	if kbID == "" {
		c.Error(errors.NewBadRequestError("knowledge base id cannot be empty"))
		return
	}
	category := strings.TrimSpace(c.Query("category"))
	if category == "" {
		c.Error(errors.NewBadRequestError("category cannot be empty"))
		return
	}
	_, _, effectiveTenantID, _, err := h.validateKnowledgeBaseAccessWithKBID(c, kbID)
	if err != nil {
		c.Error(err)
		return
	}
	effCtx := context.WithValue(ctx, types.TenantIDContextKey, effectiveTenantID)

	metas, lerr := h.collectInvoiceMetasByCategory(effCtx, effectiveTenantID, kbID, category)
	if lerr != nil {
		logger.Errorf(ctx, "collect invoice metas for seller counts failed: %v", lerr)
		c.Error(errors.NewInternalServerError("统计销售方失败"))
		return
	}
	counts := service.CountInvoicesBySeller(category, metas)
	c.JSON(http.StatusOK, gin.H{"success": true, "data": counts})
}

// InvoiceBatchTransfer 批量把所选发票转移到目标分类（第 115 轮）。
//
// 请求体：
//
//	{ "knowledge_ids": ["..."], "target_category": "通行费发票", "seller_key": "" }
//
// seller_key 非空时表示「只迁该销售方的票」，此时 knowledge_ids 可以包含
// 该销售方所在的全部文件，未命中的票原地保留。
func (h *BusinessExtractHandler) InvoiceBatchTransfer(c *gin.Context) {
	ctx := c.Request.Context()
	kbID := secutils.SanitizeForLog(c.Param("id"))
	if kbID == "" {
		c.Error(errors.NewBadRequestError("knowledge base id cannot be empty"))
		return
	}
	var body service.InvoiceTransferRequest
	if err := c.ShouldBindJSON(&body); err != nil {
		c.Error(errors.NewBadRequestError("invalid request body: " + err.Error()))
		return
	}
	target := strings.TrimSpace(body.TargetCategory)
	if target == "" {
		c.Error(errors.NewBadRequestError("目标分类不能为空"))
		return
	}
	if len(body.KnowledgeIDs) == 0 {
		c.Error(errors.NewBadRequestError("请先选择要转移的发票"))
		return
	}
	_, _, effectiveTenantID, _, err := h.validateKnowledgeBaseAccessWithKBID(c, kbID)
	if err != nil {
		c.Error(err)
		return
	}
	effCtx := context.WithValue(ctx, types.TenantIDContextKey, effectiveTenantID)

	schemas := h.loadInvoiceCategorySchemas(effCtx)
	targetCat, ok := schemas[target]
	if !ok {
		c.Error(errors.NewBadRequestError("目标分类不存在或已停用：" + target))
		return
	}

	// 1. 先规划：逐文件算出要迁哪些票、是否需要重算 title。
	//
	// 第 117-B12.9 轮：same_seller 模式不再只遍历前端勾选的 knowledge_ids，
	// 而是按 tenant + kb + source_category 扫出源分类全量文件，再按 seller_key
	// 过滤，保证「同销售方全迁」真正迁移该销售方在源分类下的全部有效记录。
	type filePlan struct {
		meta    service.InvoiceCustomMetadata
		plan    service.InvoiceTransferPlan
		srcName string
	}
	sourceCategory := strings.TrimSpace(body.SourceCategory)
	planIDs := body.KnowledgeIDs
	if strings.TrimSpace(body.TransferMode) == "same_seller" {
		sellerKey := strings.TrimSpace(body.SellerKey)
		if sourceCategory == "" || sellerKey == "" {
			c.Error(errors.NewBadRequestError("同销售方全迁必须提供来源分类与销售方"))
			return
		}
		metas, lerr := h.collectInvoiceMetasByCategory(effCtx, effectiveTenantID, kbID, sourceCategory)
		if lerr != nil {
			logger.Errorf(ctx, "collect source category metas for same_seller transfer failed: %v", lerr)
			c.Error(errors.NewInternalServerError("统计源分类发票失败"))
			return
		}
		planIDs = service.ResolveInvoiceTransferFileIDs(body.TransferMode, sourceCategory, sellerKey, body.KnowledgeIDs, metas)
	}
	plans := make([]filePlan, 0, len(planIDs))
	for _, kid := range planIDs {
		kid = strings.TrimSpace(kid)
		if kid == "" {
			continue
		}
		k, gerr := h.loadKnowledgeForTransfer(effCtx, effectiveTenantID, kbID, kid)
		if gerr != nil {
			c.Error(errors.NewNotFoundError("发票源文件不存在：" + kid))
			return
		}
		meta, perr := service.ParseInvoiceCustomMetadata(k.CustomMetadata)
		if perr != nil {
			// metadata 损坏的文件直接跳过：它本身就不是可迁移对象，
			// 不应让整批转移因为一份坏数据全盘失败。
			logger.Warnf(ctx, "skip knowledge %s in batch transfer: %v", kid, perr)
			continue
		}
		plan, hit := service.PlanInvoiceTransfer(kid, meta, service.InvoiceTransferTarget{
			Category:  target,
			SellerKey: body.SellerKey,
		})
		if !hit {
			continue
		}
		plans = append(plans, filePlan{meta: meta, plan: plan, srcName: k.FileName})
	}
	if len(plans) == 0 {
		c.Error(errors.NewBadRequestError("所选发票中没有可迁移的记录"))
		return
	}

	// 2. 字段结构一致性校验：来源分类与目标分类必须「字段数量相同 + 类型逐个相同」。
	//
	// 判定来源分类：以文件级权威分类为准（invoice_category > fleet_cert_type）。
	// 一次请求可能横跨多个来源分类（多选不同分类的票），逐个校验。
	checked := make(map[string]bool, 4)
	for _, fp := range plans {
		srcName := strings.TrimSpace(fp.meta.InvoiceCategory)
		if srcName == "" {
			srcName = strings.TrimSpace(fp.meta.FleetCertType)
		}
		if srcName == "" || srcName == target || checked[srcName] {
			continue
		}
		checked[srcName] = true
		srcCat, ok := schemas[srcName]
		if !ok {
			// 来源分类已停用/改名：拿不到字段结构就无法保证迁移安全，拦下并说明。
			c.JSON(http.StatusConflict, gin.H{
				"success": false,
				"error": gin.H{
					"code":    "INVOICE_TRANSFER_SOURCE_UNKNOWN",
					"message": "来源分类「" + srcName + "」已停用或不存在，无法校验字段结构，请先在设置中确认分类",
				},
			})
			return
		}
		if mismatch := service.CompareInvoiceFieldSchemas(srcCat.Schema, targetCat.Schema); mismatch != nil {
			c.JSON(http.StatusConflict, gin.H{
				"success": false,
				"error": gin.H{
					"code":    "INVOICE_TRANSFER_SCHEMA_MISMATCH",
					"message": mismatch.Reason,
					"detail":  mismatch,
				},
			})
			return
		}
	}

	// 3. 落库：逐文件独立事务，任一失败整体回滚已改文件（用外层事务包裹）。
	transferred := 0
	retitled := 0
	txErr := h.db.WithContext(effCtx).Transaction(func(tx *gorm.DB) error {
		for _, fp := range plans {
			service.ApplyInvoiceTransfer(&fp.meta, fp.plan, target)
			raw, merr := json.Marshal(fp.meta)
			if merr != nil {
				return merr
			}
			if uerr := tx.Model(&types.Knowledge{}).
				Where("id = ? AND knowledge_base_id = ? AND deleted_at IS NULL", fp.plan.KnowledgeID, kbID).
				Update("custom_metadata", types.JSON(raw)).Error; uerr != nil {
				return uerr
			}
			// title 重算：仅整份文件全迁时成立（service 层已判定 Retitle）。
			// 走 syncInvoiceTitleForCategory 唯一入口（任务 4②），
			// 与详情抽屉保存共用同一套判定，杜绝「两个入口各写一份」。
			if fp.plan.Retitle {
				if syncInvoiceTitleForCategory(ctx, tx, kbID, fp.plan.KnowledgeID, &fp.meta, target, fp.srcName) != "" {
					retitled++
				}
			}
			transferred += len(fp.plan.InvoiceIndexes)
		}
		return nil
	})
	if txErr != nil {
		logger.Errorf(ctx, "batch transfer invoices failed: %v", txErr)
		c.Error(errors.NewInternalServerError("转移失败：" + txErr.Error()))
		return
	}

	// 失效受影响的蓝图缓存（源分类与目标分类对应卡片/分类视角），确保大卡计数与分析即时同步。
	h.invalidateInvoiceTransferBlueprints(effCtx, sourceCategory, target)

	logger.Infof(ctx, "invoice batch transfer done: mode=%s, source=%s, target=%s, files=%d, invoices=%d",
		body.TransferMode, sourceCategory, target, len(plans), transferred)
	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"data": gin.H{
			"target_category": target,
			"invoices":        transferred,
			"files":           len(plans),
			"retitled_files":  retitled,
		},
	})
}

// invalidateInvoiceTransferBlueprints 失效转移涉及的卡片与分类视角蓝图缓存。
func (h *BusinessExtractHandler) invalidateInvoiceTransferBlueprints(
	ctx context.Context, sourceCategory, targetCategory string,
) {
	keys := []string{"card:invoice-card-toll", "card:invoice-card-misc"}
	seen := map[string]bool{keys[0]: true, keys[1]: true}
	for _, cat := range []string{sourceCategory, targetCategory} {
		cat = strings.TrimSpace(cat)
		key := "cat:" + cat
		if cat != "" && !seen[key] {
			keys = append(keys, key)
			seen[key] = true
		}
	}
	if err := h.db.WithContext(ctx).Exec(
		"UPDATE da_analytics_blueprints SET schema_hash = '', updated_at = now() WHERE scope_key IN ?", keys,
	).Error; err != nil {
		logger.Warnf(ctx, "invalidate analytics blueprints after transfer failed: %v", err)
	}
}

// loadKnowledgeForTransfer 读取一份源文件（只要 id / file_name / custom_metadata）。
func (h *BusinessExtractHandler) loadKnowledgeForTransfer(
	ctx context.Context, tenantID uint64, kbID, knowledgeID string,
) (*types.Knowledge, error) {
	var k types.Knowledge
	err := h.db.WithContext(ctx).
		Select("id", "knowledge_base_id", "file_name", "title", "custom_metadata").
		Where("id = ? AND knowledge_base_id = ? AND tenant_id = ? AND deleted_at IS NULL",
			knowledgeID, kbID, tenantID).
		First(&k).Error
	if err != nil {
		return nil, err
	}
	return &k, nil
}

// collectInvoiceMetasByCategory 扫库收集某分类下所有文件的 metadata。
//
// 与 ListInvoiceRecords 的区别：那个接口要分页、要平铺成行、要应用全部筛选；
// 这里只需要「文件 → metadata」的映射，用于按销售方聚合计数。
// 因此直接查库，不做任何筛选 —— 这正是「计数与筛选解耦」的实现。
func (h *BusinessExtractHandler) collectInvoiceMetasByCategory(
	ctx context.Context, tenantID uint64, kbID, category string,
) (map[string]service.InvoiceCustomMetadata, error) {
	var rows []types.Knowledge
	err := h.db.WithContext(ctx).
		Select("id", "custom_metadata").
		Where("knowledge_base_id = ? AND tenant_id = ? AND deleted_at IS NULL AND custom_metadata IS NOT NULL",
			kbID, tenantID).
		Find(&rows).Error
	if err != nil {
		return nil, err
	}
	out := make(map[string]service.InvoiceCustomMetadata, len(rows))
	for _, r := range rows {
		meta, perr := service.ParseInvoiceCustomMetadata(r.CustomMetadata)
		if perr != nil {
			continue
		}
		// 只保留「文件级分类等于目标分类」的文件：与列表的分类归属口径一致，
		// 避免把别的分类下的文件也扫进来（多票文件内部再逐票核对）。
		fileCat := strings.TrimSpace(meta.InvoiceCategory)
		if fileCat == "" {
			fileCat = strings.TrimSpace(meta.FleetCertType)
		}
		if fileCat != category {
			continue
		}
		out[r.ID] = meta
	}
	return out, nil
}
