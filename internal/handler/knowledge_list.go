package handler

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/Tencent/WeKnora/internal/application/service"
	apperrors "github.com/Tencent/WeKnora/internal/errors"
	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
	secutils "github.com/Tencent/WeKnora/internal/utils"
)

// invoiceCategoryHitSet 返回分类归属判定用的「已启用分类名集合」：复用
// enabledInvoiceCategoryNames（单一权威源），并剔除「其它票据」。
//
// 「其它票据」是系统内置兜底分类（seed invoice-misc），但它的统计/筛选口径是
// **排除式桶**而非真实分类，因此不能作为命中目标 —— 否则一份上传时选了
// 「其它票据」、票面却是通行费的票会永远困在桶里，表格列还显示通行费发票，
// 出现「列与桶分裂」（2026-10-20 回归）。
func (h *BusinessExtractHandler) invoiceCategoryHitSet(ctx context.Context) []string {
	all := h.enabledInvoiceCategoryNames(ctx)
	out := make([]string, 0, len(all))
	for _, n := range all {
		if n != "其它票据" {
			out = append(out, n)
		}
	}
	return out
}

// ListInvoiceRecords 发票级聚合列表
func (h *BusinessExtractHandler) ListInvoiceRecords(c *gin.Context) {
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
	effCtx := context.WithValue(ctx, types.TenantIDContextKey, effectiveTenantID)

	page, pageSize := parseSandboxPagination(c)
	var taxRate *float64
	if tr := c.Query("tax_rate"); tr != "" {
		if v, err := strconv.ParseFloat(tr, 64); err == nil {
			taxRate = &v
		}
	}
	sortBy := c.Query("sort_by")
	if sortBy != "" && sortBy != "invoice_no" && sortBy != "invoice_date" {
		c.Error(apperrors.NewBadRequestError("invalid sort_by: must be invoice_no or invoice_date"))
		return
	}
	sortOrder := c.Query("sort_order")
	if sortOrder == "" {
		sortOrder = "desc"
	}
	if sortOrder != "asc" && sortOrder != "desc" {
		c.Error(apperrors.NewBadRequestError("invalid sort_order: must be asc or desc"))
		return
	}
	// known_categories：启用分类名集合（逗号分隔），供「其它票据」排除式筛选使用。
	// 服务端同时会用 invoiceCategoryHitSet 实时加载一份作为分类归属判定的
	// 权威源；前端传参仅作为兼容兜底，不再承担口径责任。
	var knownCategories []string
	if kc := c.Query("known_categories"); kc != "" {
		for _, name := range strings.Split(kc, ",") {
			if name = strings.TrimSpace(name); name != "" {
				knownCategories = append(knownCategories, name)
			}
		}
	}
	// 第 97 轮：全发票卡片默认「当月开票日期」。
	//
	// 语义：
	//   · 前后端都不传日期 = 未指定 → 后端默认取当前自然月首末日（YYYY-MM-01 ~ 月末）；
	//   · 前端「清空日期框」显式带 date_range_all=1 → 不注入默认区间，看全部历史；
	//   · 任一端传了日期 → 以传入为准。
	//
	// 放在后端而不是只放前端：任何调用方（含脚本、旧版本前端）漏传日期时，
	// 也不会退化成「全库全量拉取」，直接消除慢查询的主因。
	dateFrom := strings.TrimSpace(c.Query("date_from"))
	dateTo := strings.TrimSpace(c.Query("date_to"))
	if dateFrom == "" && dateTo == "" && c.Query("date_range_all") != "1" {
		dateFrom, dateTo = defaultInvoiceMonthRange(time.Now())
	}
	filter := types.InvoiceListFilter{
		Keyword:           c.Query("q"),
		InvoiceType:       c.Query("invoice_type"),
		KnownCategories:   knownCategories,
		EnabledCategories: h.invoiceCategoryHitSet(ctx),
		TaxRate:           taxRate,
		// 分类专属字段筛选（第 26 轮 O-3）：`车牌号:渝A75R1C;车辆类型:客车`
		FieldFilters: service.ParseInvoiceFieldFilters(c.Query("field_filters")),
		Status:       c.Query("status"),
		DateFrom:     dateFrom,
		DateTo:       dateTo,
		// 第 117-B12 轮：按所属期筛选（YYYY-MM，闭区间；单月时两端相等）
		AccountingPeriodFrom: strings.TrimSpace(c.Query("period_from")),
		AccountingPeriodTo:   strings.TrimSpace(c.Query("period_to")),
		SortBy:       sortBy,
		SortOrder:    sortOrder,
		Page:         page,
		PageSize:     pageSize,
	}

	result, err := h.businessSvc.ListInvoiceRecords(effCtx, kbID, filter)
	if err != nil {
		logger.Error(ctx, "Failed to list invoice records", err)
		c.Error(apperrors.NewInternalServerError("list invoice records failed: " + err.Error()))
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"success":    true,
		"data":       result.Data,
		"total":      result.Total,
		"sum_amount": result.SumAmount,
		"sum_tax":    result.SumTax,
		"sum_total":  result.SumTotal,
		"page":       result.Page,
		"page_size":  result.PageSize,
	})
}

// InvoiceOverviewStats 发票台账概览统计
func (h *BusinessExtractHandler) InvoiceOverviewStats(c *gin.Context) {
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
	effCtx := context.WithValue(ctx, types.TenantIDContextKey, effectiveTenantID)
	// 第 116.6 轮：僵尸 processing 自愈改为**异步后台触发**。
	//
	// 116.5 轮把自愈写在 service 的分页循环里（同步、逐条 JSON 解析），
	// 实测把 overview 从 1.5s 拖到 26~36s，首屏卡片计数卡死在 `--`。
	// 现在请求线程只做一次 map 查找 + 起 goroutine（微秒级），
	// 真正的探测在后台用一条 extract_status='processing' 条件 SQL 完成，
	// 完全不占首屏预算。
	if h.analyticsSvc != nil {
		h.analyticsSvc.TriggerStaleProcessingHealAsync(kbID, effectiveTenantID)
	}
	// 第 116.6 轮：优先走「库内聚合」。
	//
	// 环境基线（实测）：VM→Supabase 跨洋链路有效带宽约 60~90KB/s，
	// 因此任何 >60KB 的 payload 都无法稳定在 1.5s 内。库内聚合只回传
	// 几十行（< 5KB），把 overview 从 26~36s 压到 1s 量级。
	// 失败时回退到 Go 侧聚合（结果相同，只是慢），保证可用性。
	if h.analyticsSvc != nil {
		if agg, err := h.analyticsSvc.InvoiceOverviewStatsAggregated(
			effCtx, kbID, effectiveTenantID, h.invoiceCategoryHitSet(ctx)); err == nil && agg != nil {
			c.JSON(http.StatusOK, gin.H{"success": true, "data": agg})
			return
		} else if err != nil {
			logger.Warnf(ctx, "aggregated invoice overview failed, falling back to in-memory: %v", err)
		}
	}
	stats, err := h.businessSvc.InvoiceOverviewStats(effCtx, kbID, h.invoiceCategoryHitSet(ctx))
	if err != nil {
		logger.Error(ctx, "Failed to load invoice overview stats", err)
		c.Error(apperrors.NewInternalServerError("load invoice overview stats failed"))
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": stats})
}

// ListInvoiceTaxRates 发票税率去重列表
func (h *BusinessExtractHandler) ListInvoiceTaxRates(c *gin.Context) {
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
	effCtx := context.WithValue(ctx, types.TenantIDContextKey, effectiveTenantID)
	rates, err := h.businessSvc.ListInvoiceTaxRates(effCtx, kbID)
	if err != nil {
		logger.Error(ctx, "Failed to list invoice tax rates", err)
		c.Error(apperrors.NewInternalServerError("list invoice tax rates failed: " + err.Error()))
		return
	}
	if rates == nil {
		rates = []types.InvoiceTaxRateCount{}
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": rates})
}

// ListContractRecords 合同级聚合列表
func (h *BusinessExtractHandler) ListContractRecords(c *gin.Context) {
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
	effCtx := context.WithValue(ctx, types.TenantIDContextKey, effectiveTenantID)

	page, pageSize := parseSandboxPagination(c)
	filter := types.ContractListFilter{
		Keyword:       c.Query("q"),
		ContractType:  c.Query("contract_type"),
		FulfillStatus: c.Query("fulfill_status"),
		Status:        c.Query("status"),
		DateFrom:      c.Query("date_from"),
		DateTo:        c.Query("date_to"),
		Page:          page,
		PageSize:      pageSize,
		// 分类归属权威源：服务端实时加载启用分类，不再依赖前端传参猜分类
		// （此前 known_categories 由前端传，漏传时「其它合同」排除桶与分类卡全错）。
		EnabledCategories: h.enabledContractCategoryNames(ctx),
	}

	result, err := h.businessSvc.ListContractRecords(effCtx, kbID, filter)
	if err != nil {
		logger.Error(ctx, "Failed to list contract records", err)
		c.Error(apperrors.NewInternalServerError("list contract records failed: " + err.Error()))
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"success":    true,
		"data":       result.Data,
		"total":      result.Total,
		"sum_amount": result.SumAmount,
		"sum_tax":    result.SumTax,
		"sum_total":  result.SumTotal,
		"page":       result.Page,
		"page_size":  result.PageSize,
	})
}

// ContractOverviewStats 合同台账概览统计（全量只读聚合，不受列表筛选影响）
func (h *BusinessExtractHandler) ContractOverviewStats(c *gin.Context) {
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
	effCtx := context.WithValue(ctx, types.TenantIDContextKey, effectiveTenantID)
	stats, err := h.businessSvc.ContractOverviewStats(effCtx, kbID, h.enabledContractCategoryNames(ctx)...)
	if err != nil {
		logger.Error(ctx, "Failed to load contract overview stats", err)
		c.Error(apperrors.NewInternalServerError("load contract overview stats failed"))
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": stats})
}

// ListContractTypes 合同类型去重列表
func (h *BusinessExtractHandler) ListContractTypes(c *gin.Context) {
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
	effCtx := context.WithValue(ctx, types.TenantIDContextKey, effectiveTenantID)
	types_, err := h.businessSvc.ListContractTypes(effCtx, kbID)
	if err != nil {
		logger.Error(ctx, "Failed to list contract types", err)
		c.Error(apperrors.NewInternalServerError("list contract types failed: " + err.Error()))
		return
	}
	if types_ == nil {
		types_ = []types.ContractTypeCount{}
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": types_})
}

// ListRegulationRecords 制度级聚合列表
func (h *BusinessExtractHandler) ListRegulationRecords(c *gin.Context) {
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
	effCtx := context.WithValue(ctx, types.TenantIDContextKey, effectiveTenantID)

	page, pageSize := parseSandboxPagination(c)
	// 分类归属权威源：服务端实时加载启用分类（前端传的 known_categories 仅作兜底）。
	// 此前完全依赖前端传参，漏传时「其它制度」排除桶与分类卡计数全错。
	knownCategories := h.enabledRegulationCategoryNames(ctx)
	if len(knownCategories) == 0 {
		if kc := c.Query("known_categories"); kc != "" {
			for _, name := range strings.Split(kc, ",") {
				if name = strings.TrimSpace(name); name != "" {
					knownCategories = append(knownCategories, name)
				}
			}
		}
	}
	filter := types.RegulationListFilter{
		Keyword:           c.Query("q"),
		RegType:           c.Query("reg_type"),
		KnownCategories:   knownCategories,
		EnabledCategories: knownCategories,
		Status:            c.Query("status"),
		DateFrom:          c.Query("date_from"),
		DateTo:            c.Query("date_to"),
		Page:              page,
		PageSize:          pageSize,
	}

	result, err := h.businessSvc.ListRegulationRecords(effCtx, kbID, filter)
	if err != nil {
		logger.Error(ctx, "Failed to list regulation records", err)
		c.Error(apperrors.NewInternalServerError("list regulation records failed: " + err.Error()))
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"success":   true,
		"data":      result.Data,
		"total":     result.Total,
		"page":      result.Page,
		"page_size": result.PageSize,
	})
}

// ListRegulationTypes 制度类型去重列表
func (h *BusinessExtractHandler) ListRegulationTypes(c *gin.Context) {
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
	effCtx := context.WithValue(ctx, types.TenantIDContextKey, effectiveTenantID)
	rates, err := h.businessSvc.ListRegulationTypes(effCtx, kbID)
	if err != nil {
		logger.Error(ctx, "Failed to list regulation types", err)
		c.Error(apperrors.NewInternalServerError("list regulation types failed: " + err.Error()))
		return
	}
	if rates == nil {
		rates = []types.RegulationTypeCount{}
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": rates})
}

// ListAwardPunishRecords 奖惩记录聚合列表
func (h *BusinessExtractHandler) ListAwardPunishRecords(c *gin.Context) {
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
	effCtx := context.WithValue(ctx, types.TenantIDContextKey, effectiveTenantID)

	page, pageSize := parseSandboxPagination(c)
	// 分类归属权威源：服务端实时加载启用分类（前端传的 known_categories 仅作兜底）。
	knownCategories := h.enabledNoticeCategoryNames(ctx)
	if len(knownCategories) == 0 {
		if kc := c.Query("known_categories"); kc != "" {
			for _, name := range strings.Split(kc, ",") {
				if name = strings.TrimSpace(name); name != "" {
					knownCategories = append(knownCategories, name)
				}
			}
		}
	}
	filter := types.AwardPunishListFilter{
		Keyword:           c.Query("q"),
		ApType:            c.Query("ap_type"),
		KnownCategories:   knownCategories,
		EnabledCategories: knownCategories,
		Status:            c.Query("status"),
		DateFrom:          c.Query("date_from"),
		DateTo:            c.Query("date_to"),
		Page:              page,
		PageSize:          pageSize,
	}

	result, err := h.businessSvc.ListAwardPunishRecords(effCtx, kbID, filter)
	if err != nil {
		logger.Error(ctx, "Failed to list award/punish records", err)
		c.Error(apperrors.NewInternalServerError("list award/punish records failed: " + err.Error()))
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"success":   true,
		"data":      result.Data,
		"total":     result.Total,
		"page":      result.Page,
		"page_size": result.PageSize,
	})
}

// ListAwardPunishTypes 奖惩类型去重列表
func (h *BusinessExtractHandler) ListAwardPunishTypes(c *gin.Context) {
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
	effCtx := context.WithValue(ctx, types.TenantIDContextKey, effectiveTenantID)
	rates, err := h.businessSvc.ListAwardPunishTypes(effCtx, kbID)
	if err != nil {
		logger.Error(ctx, "Failed to list award/punish types", err)
		c.Error(apperrors.NewInternalServerError("list award/punish types failed: " + err.Error()))
		return
	}
	if rates == nil {
		rates = []types.AwardPunishTypeCount{}
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": rates})
}

// ListUtilityBillRecords 电费账单记录列表
func (h *BusinessExtractHandler) ListUtilityBillRecords(c *gin.Context) {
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
	effCtx := context.WithValue(ctx, types.TenantIDContextKey, effectiveTenantID)

	page, pageSize := parseSandboxPagination(c)
	filter := types.UtilityBillListFilter{
		Keyword:  c.Query("q"),
		Status:   c.Query("status"),
		DateFrom: c.Query("date_from"),
		DateTo:   c.Query("date_to"),
		Kind:     c.Query("kind"),
		Page:     page,
		PageSize: pageSize,
	}

	result, err := h.businessSvc.ListUtilityBillRecords(effCtx, kbID, filter)
	if err != nil {
		logger.Error(ctx, "Failed to list utility bill records", err)
		c.Error(apperrors.NewInternalServerError("list utility bill records failed: " + err.Error()))
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"success":   true,
		"data":      result.Data,
		"total":     result.Total,
		"page":      result.Page,
		"page_size": result.PageSize,
	})
}

// ListSolarBillRecords 光伏账单记录列表
func (h *BusinessExtractHandler) ListSolarBillRecords(c *gin.Context) {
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
	effCtx := context.WithValue(ctx, types.TenantIDContextKey, effectiveTenantID)

	page, pageSize := parseSandboxPagination(c)
	filter := types.UtilityBillListFilter{
		Keyword:  c.Query("q"),
		Status:   c.Query("status"),
		DateFrom: c.Query("date_from"),
		DateTo:   c.Query("date_to"),
		Page:     page,
		PageSize: pageSize,
	}

	result, err := h.businessSvc.ListSolarBillRecords(effCtx, kbID, filter)
	if err != nil {
		logger.Error(ctx, "Failed to list solar bill records", err)
		c.Error(apperrors.NewInternalServerError("list solar bill records failed: " + err.Error()))
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"success":   true,
		"data":      result.Data,
		"total":     result.Total,
		"page":      result.Page,
		"page_size": result.PageSize,
	})
}

// GetRecognitionConfig 获取识别规则配置
func (h *BusinessExtractHandler) GetRecognitionConfig(c *gin.Context) {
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
	effCtx := context.WithValue(ctx, types.TenantIDContextKey, effectiveTenantID)
	cfg, err := h.kgService.GetRecognitionConfig(effCtx, kbID)
	if err != nil {
		logger.Error(ctx, "Failed to get recognition config", err)
		c.Error(apperrors.NewInternalServerError("get recognition config failed: " + err.Error()))
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": cfg})
}

// SaveRecognitionConfig 保存识别规则配置
func (h *BusinessExtractHandler) SaveRecognitionConfig(c *gin.Context) {
	ctx := c.Request.Context()
	kbID := secutils.SanitizeForLog(c.Param("id"))
	if kbID == "" {
		c.Error(apperrors.NewBadRequestError("knowledge base id cannot be empty"))
		return
	}
	_, _, effectiveTenantID, permission, err := h.validateKnowledgeBaseAccessWithKBID(c, kbID)
	if err != nil {
		c.Error(err)
		return
	}
	if permission != types.OrgRoleAdmin && permission != types.OrgRoleEditor {
		c.Error(apperrors.NewForbiddenError("No permission to edit recognition config"))
		return
	}
	var cfg types.RecognitionConfig
	if err := c.ShouldBindJSON(&cfg); err != nil {
		c.Error(apperrors.NewBadRequestError("invalid recognition config body: " + err.Error()))
		return
	}
	effCtx := context.WithValue(ctx, types.TenantIDContextKey, effectiveTenantID)
	if err := h.kgService.SaveRecognitionConfig(effCtx, kbID, &cfg); err != nil {
		logger.Error(ctx, "Failed to save recognition config", err)
		c.Error(apperrors.NewInternalServerError("save recognition config failed: " + err.Error()))
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "message": "识别规则已保存"})
}

// ReassessRecognition 按规则重新评估删除历史
func (h *BusinessExtractHandler) ReassessRecognition(c *gin.Context) {
	ctx := c.Request.Context()
	kbID := secutils.SanitizeForLog(c.Param("id"))
	if kbID == "" {
		c.Error(apperrors.NewBadRequestError("knowledge base id cannot be empty"))
		return
	}
	_, _, effectiveTenantID, permission, err := h.validateKnowledgeBaseAccessWithKBID(c, kbID)
	if err != nil {
		c.Error(err)
		return
	}
	if permission != types.OrgRoleAdmin && permission != types.OrgRoleEditor {
		c.Error(apperrors.NewForbiddenError("No permission to reassess recognition"))
		return
	}
	effCtx := context.WithValue(ctx, types.TenantIDContextKey, effectiveTenantID)
	reassessable, ok := h.kgService.(interface {
		ReassessRecognition(ctx context.Context, kbID string) (int, error)
	})
	if !ok {
		c.Error(apperrors.NewInternalServerError("reassess not supported"))
		return
	}
	restored, err := reassessable.ReassessRecognition(effCtx, kbID)
	if err != nil {
		logger.Error(ctx, "Failed to reassess recognition", err)
		c.Error(apperrors.NewInternalServerError("reassess recognition failed: " + err.Error()))
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"message": "重新评估完成",
		"data":    map[string]interface{}{"restored": restored},
	})
}

// RegulationOverviewStats 制度台账概览统计（全量只读聚合，不受列表筛选影响）
func (h *BusinessExtractHandler) RegulationOverviewStats(c *gin.Context) {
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
	effCtx := context.WithValue(ctx, types.TenantIDContextKey, effectiveTenantID)
	stats, err := h.businessSvc.RegulationOverviewStats(effCtx, kbID)
	if err != nil {
		logger.Error(ctx, "Failed to load regulation overview stats", err)
		c.Error(apperrors.NewInternalServerError("load regulation overview stats failed"))
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": stats})
}

// AwardPunishOverviewStats 奖惩台账概览统计（全量只读聚合，不受列表筛选影响）
func (h *BusinessExtractHandler) AwardPunishOverviewStats(c *gin.Context) {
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
	effCtx := context.WithValue(ctx, types.TenantIDContextKey, effectiveTenantID)
	stats, err := h.businessSvc.AwardPunishOverviewStats(effCtx, kbID)
	if err != nil {
		logger.Error(ctx, "Failed to load award_punish overview stats", err)
		c.Error(apperrors.NewInternalServerError("load award_punish overview stats failed"))
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": stats})
}

// defaultInvoiceMonthRange 返回 now 所在自然月的首末日（YYYY-MM-DD）。
//
// 纯函数，便于单测（月初/月末/闰年 2 月/12 月跨年）。用 AddDate(0,1,-1) 而不是
// 硬编码 28/30/31：跨月天数交给 time 包，闰年 2 月自动 29 天。
// defaultInvoiceMonthRange 返回发票列表的默认日期区间。
//
// 第 101 轮：从「当前自然月（月初~月末）」改为**滚动最近一个月**（今天往前推
// 一个自然月 ~ 今天）。理由：发票核对天然按滚动窗口进行，而自然月口径会让
// 月初打开页面只剩一两天数据，用户以为票丢了。
//
// 跨月边界按「目标月的最大天数」收敛：3-31 → 2-28（闰年 2-29），
// 1-15 → 上年 12-15。Go 的 AddDate 对 3-31 减一个月会得到 3-03（2 月没有 31 日，
// 归一化进位），因此不能直接用 AddDate(0,-1,0)。
func defaultInvoiceMonthRange(now time.Time) (string, string) {
	loc := now.Location()
	y, m, d := now.Date()
	// m 是 time.Month（1-12）；上月
	fromYear := y
	fromMonth := m - 1
	if fromMonth == 0 {
		fromMonth = 12
		fromYear = y - 1
	}
	// 目标月最大天数：下月第 0 天
	daysInFromMonth := time.Date(fromYear, fromMonth+1, 0, 0, 0, 0, 0, loc).Day()
	fromDay := d
	if fromDay > daysInFromMonth {
		fromDay = daysInFromMonth
	}
	from := time.Date(fromYear, fromMonth, fromDay, 0, 0, 0, 0, loc)
	to := time.Date(y, m, d, 0, 0, 0, 0, loc)
	return from.Format("2006-01-02"), to.Format("2006-01-02")
}
