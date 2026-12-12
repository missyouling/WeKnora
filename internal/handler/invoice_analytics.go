// 发票数据分析接口（第 116 轮）。
//
// 路由：GET /api/v1/knowledge-bases/:id/invoices/analytics
//
// 与既有 `invoice-overview-stats` 的分工：
//   · overview-stats 只出「卡片角标用的轻量计数」，服务首屏；
//   · 本接口出完整 8 类分析聚合（KPI/月度/分类/供应商/税率/车牌/分类月度/异常），
//     只由「数据分析」面板按需调用，不进首屏。
package handler

import (
	"context"
	"net/http"
	"strings"

	"github.com/Tencent/WeKnora/internal/application/service"
	apperrors "github.com/Tencent/WeKnora/internal/errors"
	"github.com/Tencent/WeKnora/internal/logger"
	secutils "github.com/Tencent/WeKnora/internal/utils"
	"github.com/gin-gonic/gin"

	"github.com/Tencent/WeKnora/internal/types"
)

// InvoiceAnalytics 发票数据分析聚合。
func (h *BusinessExtractHandler) InvoiceAnalytics(c *gin.Context) {
	ctx := c.Request.Context()
	kbID := secutils.SanitizeForLog(c.Param("id"))
	if kbID == "" {
		c.Error(apperrors.NewBadRequestError("knowledge base id cannot be empty"))
		return
	}
	_, _, effectiveTenantID, _, err := h.validateKnowledgeBaseAccessWithKBID(c, kbID)
	if err != nil {
		c.Error(err)
		return
	}
	if h.analyticsSvc == nil {
		c.Error(apperrors.NewInternalServerError("analytics service unavailable"))
		return
	}

	q := service.InvoiceAnalyticsQuery{
		StartDate: strings.TrimSpace(c.Query("start_date")),
		EndDate:   strings.TrimSpace(c.Query("end_date")),
		CardID:    strings.TrimSpace(c.Query("card_id")),
		Category:  strings.TrimSpace(c.Query("category")),
		Basis:     strings.TrimSpace(c.Query("basis")),
	}

	effCtx := context.WithValue(ctx, types.TenantIDContextKey, effectiveTenantID)
	res, err := h.analyticsSvc.Analytics(effCtx, kbID, effectiveTenantID, q)
	if err != nil {
		logger.Error(ctx, "Failed to build invoice analytics", err)
		c.Error(apperrors.NewInternalServerError("invoice analytics failed: " + err.Error()))
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": res})
}
