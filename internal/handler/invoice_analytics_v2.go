// 智能动态数据分析引擎 v2 接口（第 117-A 轮）。
//
// 五个接口，全部只读聚合（不落业务数据），唯一写操作是蓝图持久化：
//
//	GET  /invoices/analytics/scopes                 左侧视角导航树
//	GET  /invoices/analytics/blueprint              取蓝图（缓存优先）
//	POST /invoices/analytics/blueprint/regenerate   强制重算蓝图
//	PUT  /invoices/analytics/blueprint              用户微调蓝图
//	POST /invoices/analytics/query                  动态聚合（100% 库内）
//	GET  /invoices/analytics/drill-records          明细下钻
//	POST /invoices/analytics/report-summary         图文报告摘要
//
// 与既有 `GET /invoices/analytics` **并存**：117-B 切换前端之前，
// 旧接口继续服务当前页面，保证零破坏。
package handler

import (
	"context"
	"net/http"
	"strconv"
	"strings"

	"github.com/Tencent/WeKnora/internal/application/service"
	apperrors "github.com/Tencent/WeKnora/internal/errors"
	"github.com/Tencent/WeKnora/internal/logger"
	secutils "github.com/Tencent/WeKnora/internal/utils"
	"github.com/gin-gonic/gin"

	"github.com/Tencent/WeKnora/internal/types"
)

// analyticsV2Context 统一做「KB 校验 + 注入 tenant」并返回分析服务。
//
// 五个接口的公共前奏（约 20 行）抽出来，避免每处重复且漏掉某项校验。
func (h *BusinessExtractHandler) analyticsV2Context(c *gin.Context) (context.Context, string, uint64, *service.InvoiceAnalyticsService, bool) {
	ctx := c.Request.Context()
	kbID := secutils.SanitizeForLog(c.Param("id"))
	if kbID == "" {
		c.Error(apperrors.NewBadRequestError("knowledge base id cannot be empty"))
		return nil, "", 0, nil, false
	}
	_, _, effectiveTenantID, _, err := h.validateKnowledgeBaseAccessWithKBID(c, kbID)
	if err != nil {
		c.Error(err)
		return nil, "", 0, nil, false
	}
	if h.analyticsSvc == nil {
		c.Error(apperrors.NewInternalServerError("analytics service unavailable"))
		return nil, "", 0, nil, false
	}
	effCtx := context.WithValue(ctx, types.TenantIDContextKey, effectiveTenantID)
	return effCtx, kbID, effectiveTenantID, h.analyticsSvc, true
}

// analyticsYearBasis 解析 ?year=&basis= 两个公共查询参数。
func analyticsYearBasis(c *gin.Context) (int, string) {
	year := 0
	if y := strings.TrimSpace(c.Query("year")); y != "" {
		if v, err := strconv.Atoi(y); err == nil && v >= 2000 && v <= 2100 {
			year = v
		}
	}
	basis := strings.TrimSpace(c.Query("basis"))
	if basis != "amount" {
		basis = "total"
	}
	return year, basis
}

// InvoiceAnalyticsScopes GET /invoices/analytics/scopes
//
// 左侧 192px 视角导航树：全局 → 一级卡片 → 启用子分类（含自定义分类）。
// 目标耗时 < 300ms（单条聚合 SQL + 字典合并）。
func (h *BusinessExtractHandler) InvoiceAnalyticsScopes(c *gin.Context) {
	effCtx, kbID, tenantID, svc, ok := h.analyticsV2Context(c)
	if !ok {
		return
	}
	year, basis := analyticsYearBasis(c)
	if year == 0 {
		year = service.CurrentAnalyticsYear()
	}
	tree, err := svc.BuildScopeTree(effCtx, kbID, tenantID, year, basis)
	if err != nil {
		logger.Error(c.Request.Context(), "Failed to build analytics scopes", err)
		c.Error(apperrors.NewInternalServerError("analytics scopes failed: " + err.Error()))
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": tree})
}

// InvoiceAnalyticsBlueprint GET /invoices/analytics/blueprint?scope_key=...
//
// 缓存优先（schema_hash 一致时零 LLM 调用）；未命中则 AI 规划 + 规则兜底。
func (h *BusinessExtractHandler) InvoiceAnalyticsBlueprint(c *gin.Context) {
	effCtx, kbID, tenantID, svc, ok := h.analyticsV2Context(c)
	if !ok {
		return
	}
	year, _ := analyticsYearBasis(c)
	if year == 0 {
		year = service.CurrentAnalyticsYear()
	}
	scopeKey := strings.TrimSpace(c.Query("scope_key"))
	if scopeKey == "" {
		scopeKey = "module:all"
	}
	bp, err := svc.GetBlueprint(effCtx, kbID, tenantID, scopeKey, year, false)
	if err != nil {
		logger.Error(c.Request.Context(), "Failed to get analytics blueprint", err)
		c.Error(apperrors.NewInternalServerError("analytics blueprint failed: " + err.Error()))
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": bp})
}

// InvoiceAnalyticsBlueprintRegenerate POST /invoices/analytics/blueprint/regenerate
//
// 强制重算（忽略缓存）。body 可带 scope_key / year。
func (h *BusinessExtractHandler) InvoiceAnalyticsBlueprintRegenerate(c *gin.Context) {
	effCtx, kbID, tenantID, svc, ok := h.analyticsV2Context(c)
	if !ok {
		return
	}
	var body struct {
		ScopeKey string `json:"scope_key"`
		Year     int    `json:"year"`
		// Hint 可选的一句话偏好（第 117-C 轮）：不填则与既有「无参重规划」完全一致。
		Hint string `json:"hint"`
	}
	_ = c.ShouldBindJSON(&body)
	year := body.Year
	if year <= 0 {
		year, _ = analyticsYearBasis(c)
	}
	if year <= 0 {
		year = service.CurrentAnalyticsYear()
	}
	scopeKey := strings.TrimSpace(body.ScopeKey)
	if scopeKey == "" {
		scopeKey = "module:all"
	}
	bp, err := svc.GetBlueprint(effCtx, kbID, tenantID, scopeKey, year, true)
	if err == nil && strings.TrimSpace(body.Hint) != "" {
		// 偏好写库失败不影响本次重规划结果（用户仍能拿到新蓝图）。
		if hinted, herr := svc.SetBlueprintHint(effCtx, kbID, tenantID, scopeKey, body.Hint, year); herr == nil {
			bp = hinted
		}
	}
	if err != nil {
		logger.Error(c.Request.Context(), "Failed to regenerate analytics blueprint", err)
		c.Error(apperrors.NewInternalServerError("analytics blueprint regenerate failed: " + err.Error()))
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": bp})
}

// InvoiceAnalyticsBlueprintUpdate PUT /invoices/analytics/blueprint
//
// 用户微调：可改标题/换图/固定卡片。入参同样过白名单校验器。
func (h *BusinessExtractHandler) InvoiceAnalyticsBlueprintUpdate(c *gin.Context) {
	effCtx, kbID, tenantID, svc, ok := h.analyticsV2Context(c)
	if !ok {
		return
	}
	var body struct {
		ScopeKey   string                    `json:"scope_key"`
		Year       int                       `json:"year"`
		Blueprint  types.AnalyticsBlueprint  `json:"blueprint"`
		// PinnedWidgets 固定到当前视角的分析卡（第 117-C 轮：由 id 列表升级为 spec 列表，
		// 因为前端渲染固定卡片需要类型/维度/粒度，只有 id 无法重建图表）。
		PinnedWidgets []types.BlueprintWidget `json:"pinned_widgets"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.Error(apperrors.NewBadRequestError("invalid blueprint payload: " + err.Error()))
		return
	}
	year := body.Year
	if year <= 0 {
		year = service.CurrentAnalyticsYear()
	}
	scopeKey := strings.TrimSpace(body.ScopeKey)
	if scopeKey == "" {
		scopeKey = strings.TrimSpace(body.Blueprint.ScopeKey)
	}
	if scopeKey == "" {
		scopeKey = "module:all"
	}
	bp, err := svc.UpdateBlueprint(effCtx, kbID, tenantID, scopeKey, body.Blueprint, body.PinnedWidgets, year)
	if err != nil {
		logger.Error(c.Request.Context(), "Failed to update analytics blueprint", err)
		c.Error(apperrors.NewInternalServerError("analytics blueprint update failed: " + err.Error()))
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": bp})
}

// InvoiceAnalyticsQuery POST /invoices/analytics/query
//
// 100% 库内动态聚合。响应 < 5KB。
func (h *BusinessExtractHandler) InvoiceAnalyticsQuery(c *gin.Context) {
	effCtx, kbID, tenantID, svc, ok := h.analyticsV2Context(c)
	if !ok {
		return
	}
	var req service.AnalyticsQueryRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.Error(apperrors.NewBadRequestError("invalid analytics query: " + err.Error()))
		return
	}
	if strings.TrimSpace(req.ScopeKey) == "" {
		req.ScopeKey = "module:all"
	}
	if req.Year <= 0 {
		if y, _ := analyticsYearBasis(c); y > 0 {
			req.Year = y
		}
	}
	res, err := svc.QueryAnalytics(effCtx, kbID, tenantID, req)
	if err != nil {
		logger.Error(c.Request.Context(), "Failed to run analytics query", err)
		c.Error(apperrors.NewInternalServerError("analytics query failed: " + err.Error()))
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": res})
}

// InvoiceAnalyticsAsk POST /invoices/analytics/ask
//
// AI 问数：自然语言 → 一个受约束积木 → 100% 库内聚合 → 中文结论。
// 铁律是「AI 定方案、SQL 算真账」：本接口不会把明细喂给模型，也不让模型算钱。
func (h *BusinessExtractHandler) InvoiceAnalyticsAsk(c *gin.Context) {
	effCtx, kbID, tenantID, svc, ok := h.analyticsV2Context(c)
	if !ok {
		return
	}
	var req service.AnalyticsAskRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.Error(apperrors.NewBadRequestError("invalid analytics ask payload: " + err.Error()))
		return
	}
	if strings.TrimSpace(req.ScopeKey) == "" {
		req.ScopeKey = "module:all"
	}
	if req.Year <= 0 {
		if y, _ := analyticsYearBasis(c); y > 0 {
			req.Year = y
		}
	}
	res := svc.AskAnalytics(effCtx, kbID, tenantID, req)
	c.JSON(http.StatusOK, gin.H{"success": true, "data": res})
}

// InvoiceAnalyticsDrillRecords GET /invoices/analytics/drill-records
//
// 联动表行内展开：按 period_key / dimension_value 精准取回原始票据。
func (h *BusinessExtractHandler) InvoiceAnalyticsDrillRecords(c *gin.Context) {
	effCtx, kbID, tenantID, svc, ok := h.analyticsV2Context(c)
	if !ok {
		return
	}
	req := service.AnalyticsDrillRequest{
		ScopeKey:          strings.TrimSpace(c.Query("scope_key")),
		Granularity:       strings.TrimSpace(c.Query("granularity")),
		PeriodKey:         strings.TrimSpace(c.Query("period_key")),
		Dimension:         strings.TrimSpace(c.Query("dimension")),
		DimensionValue:    strings.TrimSpace(c.Query("dimension_value")),
		ExcludeCategories: splitCSV(c.Query("exclude_categories")),
	}
	if req.ScopeKey == "" {
		req.ScopeKey = "module:all"
	}
	req.Year, _ = analyticsYearBasis(c)
	if limit := strings.TrimSpace(c.Query("limit")); limit != "" {
		if v, err := strconv.Atoi(limit); err == nil {
			req.Limit = v
		}
	}
	records, err := svc.DrillRecords(effCtx, kbID, tenantID, req)
	if err != nil {
		logger.Error(c.Request.Context(), "Failed to drill analytics records", err)
		c.Error(apperrors.NewInternalServerError("analytics drill failed: " + err.Error()))
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": records})
}

// InvoiceAnalyticsReportSummary POST /invoices/analytics/report-summary
//
// 图文报告：确定性数字 + 中文结论（LLM 优先，规则兜底）。
func (h *BusinessExtractHandler) InvoiceAnalyticsReportSummary(c *gin.Context) {
	effCtx, kbID, tenantID, svc, ok := h.analyticsV2Context(c)
	if !ok {
		return
	}
	var req service.AnalyticsReportRequest
	_ = c.ShouldBindJSON(&req)
	if strings.TrimSpace(req.ScopeKey) == "" {
		req.ScopeKey = "module:all"
	}
	if req.Year <= 0 {
		if y, _ := analyticsYearBasis(c); y > 0 {
			req.Year = y
		}
	}
	res := svc.GenerateReport(effCtx, kbID, tenantID, req)
	c.JSON(http.StatusOK, gin.H{"success": true, "data": res})
}

// splitCSV 拆分逗号分隔参数（去空白、去空项）。
func splitCSV(raw string) []string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}
