// 第 103 轮：数电发票 `.xml` 的上传入口（确定性解析，不经 docreader）。
//
// 为什么单独开一条路由，而不是让通用上传通道兼容 xml：
//
//	· 通用通道创建记录后会把文件投给 docreader 解析，而 docreader 对 xml 直接返回
//	  `Unsupported file type: xml`（真机实测），记录必然落到 parse_status=failed，
//	  前端状态列永远显示「解析失败」—— 文件传上去了却什么也看不到；
//	· 数电 XML 本来就是结构化数据，字段是确定的，根本不需要「解析/识别」，
//	  直接在 HTTP 请求里映射成发票元数据即可（毫秒级、零 OCR 误差）。
//
// 因此本入口负责三件事：存文件（复用通用创建，保证预览/下载/历史记录口径一致）、
// 确定性写元数据、把解析状态置为完成（并压住可能已经排队的 docreader 任务）。
package handler

import (
	"context"
	"encoding/json"
	goerrors "errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/Tencent/WeKnora/internal/application/service"
	"github.com/Tencent/WeKnora/internal/errors"
	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
	secutils "github.com/Tencent/WeKnora/internal/utils"
)

// eInvoiceXMLSettle 是「压住 docreader 解析任务」的有界收敛窗口。
//
// 通用创建会把文件投进解析队列，而 docreader 不支持 xml —— 这个任务注定失败，
// 且失败路径会把 custom_metadata 改写成 extract_status=failed。真机实测时序：
//
//	+0.3s worker 读走记录（此时我们还没写元数据）
//	+2.0s docreader 返回 "Unsupported file type: xml"
//	+2.9s 失败路径写 extract_status=failed，覆盖我们的确定性结果
//
// 因此只在「写之前」置 completed 是不够的（worker 已经读走旧状态了）。
// 这里改为**有界复核**：每 500ms 同时校验「解析状态」与「元数据来源标记」，
// 任一被改坏就用权威值覆盖回去；连续两次观测都正确才算收敛。
//
// 窗口 12 × 500ms = 6s：覆盖实测 3s 的失败路径，且请求总耗时仍在可接受范围
// （单文件上传，弹窗内有实时进度）。超过窗口仍不对就如实报错，不静默放过。
const (
	eInvoiceXMLSettleTries   = 20
	eInvoiceXMLSettleGap     = 300 * time.Millisecond
	eInvoiceXMLSettleStableN = 2
	// eInvoiceXMLSettleMinTries 是**最短观察次数**。
	//
	// 只要求「连续 2 次观测正确」是不够的：worker 可能在 +0.3s 就读走了 pending
	// 状态（此时我们刚写完 completed），随后在 +3s 才把失败结果写回来 ——
	// 如果我们在 +1.5s 就判定收敛退出，那条失败写入会**落在我们返回之后**，
	// 记录最终仍是「解析失败」。真机踩过这个坑（200 返回但库里是 failed）。
	// 8 × 300ms = 2.4s 覆盖实测 3.0s 的失败写回窗口（循环本身在 create 之后启动，
	// 那 3.0s 里大部分已经发生）。上限 20 × 300ms = 6s 应对 worker 排队延迟。
	eInvoiceXMLSettleMinTries = 8
)

// CreateInvoiceFromXML 上传并确定性解析一份数电发票 XML。
//
// 请求：multipart/form-data
//   - file             必填，.xml
//   - invoice_category 必填，用户当前所在分类（分类铁律：以它为准）
//   - fleet_scope      可选，默认 invoice
//
// 响应：{ success, data: { knowledge, invoice, metadata } }
func (h *BusinessExtractHandler) CreateInvoiceFromXML(c *gin.Context) {
	ctx := c.Request.Context()
	kbID := secutils.SanitizeForLog(c.Param("id"))
	if kbID == "" {
		c.Error(errors.NewBadRequestError("knowledge base id cannot be empty"))
		return
	}
	_, _, effectiveTenantID, permission, err := h.validateKnowledgeBaseAccessWithKBID(c, kbID)
	if err != nil {
		c.Error(err)
		return
	}
	if permission != types.OrgRoleAdmin && permission != types.OrgRoleEditor {
		c.Error(errors.NewForbiddenError("No permission to create invoice"))
		return
	}
	ctx = types.WithExecutionTenant(c.Request.Context(), effectiveTenantID)

	file, err := c.FormFile("file")
	if err != nil {
		c.Error(errors.NewBadRequestError("file is required"))
		return
	}
	maxSize := secutils.GetMaxFileSizeMB() * 1024 * 1024
	if file.Size > maxSize {
		c.Error(errors.NewBadRequestError(fmt.Sprintf("文件大小不能超过%dMB", secutils.GetMaxFileSizeMB())))
		return
	}
	if !strings.HasSuffix(strings.ToLower(file.Filename), ".xml") {
		c.Error(errors.NewBadRequestError("仅支持 .xml 数电发票文件"))
		return
	}

	opened, err := file.Open()
	if err != nil {
		c.Error(errors.NewBadRequestError("failed to read uploaded file"))
		return
	}
	data, err := io.ReadAll(io.LimitReader(opened, int64(maxSize)+1))
	_ = opened.Close()
	if err != nil {
		c.Error(errors.NewBadRequestError("failed to read uploaded file"))
		return
	}

	doc, perr := service.ParseChinaEInvoiceXML(data)
	if perr != nil {
		if goerrors.Is(perr, service.ErrNotEInvoiceXML) {
			// 明确告诉用户「这份 XML 不是数电发票」，而不是含糊的 500：
			// 用户手里的可能是自建系统的导出文件，需要看到可执行的提示。
			c.Error(errors.NewBadRequestError(
				"该 XML 不是可识别的中国数电发票（缺少 <InvoiceNumber> 或 <IssuItemInformation>），请上传国家税务总局标准数电票 XML"))
			return
		}
		logger.Errorf(ctx, "parse e-invoice xml failed: %v", perr)
		c.Error(errors.NewInternalServerError("parse e-invoice xml failed"))
		return
	}

	category := strings.TrimSpace(c.PostForm("invoice_category"))
	if category == "" {
		c.Error(errors.NewBadRequestError("invoice_category is required"))
		return
	}

	// 存文件走通用创建：存储路径、去重、预览/下载口径与其它文件完全一致，
	// 这样历史记录里就是一个普通文件（文件格式 = XML），预览也走同一条链路。
	knowledge, err := h.kgService.CreateKnowledgeFromFile(
		ctx, kbID, file, nil, nil, "", nil, "web", nil,
	)
	if err != nil {
		if dupErr, ok := err.(*types.DuplicateKnowledgeError); ok {
			if h.handleDuplicateKnowledgeError(c, dupErr, dupErr.Knowledge, "file") {
				return
			}
		}
		if h.handleDuplicateKnowledgeError(c, err, knowledge, "file") {
			return
		}
		if appErr, ok := errors.IsAppError(err); ok {
			c.Error(appErr)
			return
		}
		logger.Errorf(ctx, "create knowledge from xml failed: %v", err)
		c.Error(errors.NewInternalServerError(err.Error()))
		return
	}

	// 确定性元数据：分类锁定用户选择值，字段全部来自 XML，不经模型。
	meta := service.BuildInvoiceMetadataFromXML(doc, category)
	meta.ExtractIssues = service.RevalidateInvoiceIssues(&meta)
	// 第 117-B12.3 轮：XML 上传同样按分类当前「所属期取上月」开关填充所属期。
	service.ApplyInvoiceAccountingPeriods(&meta, nil, h.invoiceAccountingPeriodRule(ctx))
	raw, merr := json.Marshal(meta)
	if merr == nil {
		if serr := h.kgService.SaveInvoiceCustomMetadata(ctx, knowledge.ID, types.JSON(raw)); serr != nil {
			logger.Errorf(ctx, "save e-invoice xml metadata failed: %v", serr)
			c.Error(errors.NewInternalServerError("save invoice metadata failed"))
			return
		}
	} else {
		logger.Errorf(ctx, "marshal e-invoice xml metadata failed: %v", merr)
		c.Error(errors.NewInternalServerError("marshal invoice metadata failed"))
		return
	}

	// 先把解析状态**立即**压成 completed：ProcessDocument 开头有幂等检查
	// （completed 直接跳过），worker 通常在 create 后 ~300ms 才读记录，
	// 这一写能让它直接跳过，从根本上避免「docreader 判失败并把元数据改坏」。
	if err := h.db.WithContext(ctx).Model(&types.Knowledge{}).
		Where("id = ?", knowledge.ID).
		Updates(map[string]any{
			"parse_status":  types.ParseStatusCompleted,
			"error_message": "",
		}).Error; err != nil {
		logger.Warnf(ctx, "pre-set xml parse status failed for %s: %v", knowledge.ID, err)
	}
	// 再做有界收敛：万一 worker 已经读走了 pending，窗口内把状态与元数据拉回权威值。
	if err := h.settleXMLParseCompleted(ctx, knowledge.ID, types.JSON(raw)); err != nil {
		// 不静默：收敛失败说明记录处于「字段已解析但状态不对」的矛盾态，
		// 必须让调用方知道（前端会提示，用户可重提/重传）。
		logger.Errorf(ctx, "settle xml parse status failed for %s: %v", knowledge.ID, err)
		c.Error(errors.NewInternalServerError(
			"数电发票已解析但记录状态收敛失败，请稍后重试或重新上传：" + err.Error()))
		return
	}

	var fresh types.Knowledge
	if err := h.db.WithContext(ctx).Where("id = ?", knowledge.ID).First(&fresh).Error; err == nil {
		knowledge = &fresh
	}
	// 第 113 轮：数电 XML 也按同一规则改写展示名（只写 title，不动 file_name 与存储路径）。
	// 放在重读 fresh 之后，保证响应体里带回的就是改名后的标题。
	if applied := h.applyInvoiceAutoRename(ctx, kbID, knowledge.ID, knowledge.FileName, &meta); applied != "" {
		knowledge.Title = applied
	}
	logger.Infof(ctx, "e-invoice xml created: knowledge=%s invoice=%s items=%d category=%s",
		knowledge.ID, doc.InvoiceNo, len(doc.Items), category)
	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"data": gin.H{
			"knowledge": knowledge,
			"invoice":   doc,
			"metadata":  meta,
		},
	})
}

// settleXMLParseCompleted 把「解析状态 + 确定性元数据」一起收敛到权威值。
//
// 判据看两样东西，缺一不可：
//   - parse_status 必须是 completed（否则前端状态列显示「解析失败」）；
//   - custom_metadata.extract_source 必须是 e-invoice-xml（否则说明元数据
//     已被失败路径覆盖成「无可提取文本」）。
//
// 连续 eInvoiceXMLSettleStableN 次观测都正确才返回，避免「刚好在两次写入之间」
// 的假收敛。
func (h *BusinessExtractHandler) settleXMLParseCompleted(
	ctx context.Context, knowledgeID string, authoritative types.JSON,
) error {
	var lastErr error
	stable := 0
	for i := 0; i < eInvoiceXMLSettleTries; i++ {
		time.Sleep(eInvoiceXMLSettleGap)

		var row struct {
			ParseStatus    string
			CustomMetadata types.JSON
		}
		if err := h.db.WithContext(ctx).Model(&types.Knowledge{}).
			Select("parse_status, custom_metadata").
			Where("id = ?", knowledgeID).
			Scan(&row).Error; err != nil {
			lastErr = err
			break
		}
		statusOK := row.ParseStatus == types.ParseStatusCompleted
		metaOK := service.IsDeterministicInvoiceMeta(row.CustomMetadata)

		if statusOK && metaOK {
			stable++
			// 必须同时满足「连续正确」与「已过最短观察窗」才允许提前返回
			if stable >= eInvoiceXMLSettleStableN && i >= eInvoiceXMLSettleMinTries-1 {
				return nil
			}
			continue
		}
		stable = 0
		updates := map[string]any{
			"parse_status":  types.ParseStatusCompleted,
			"error_message": "",
		}
		if !metaOK {
			updates["custom_metadata"] = string(authoritative)
		}
		if err := h.db.WithContext(ctx).Model(&types.Knowledge{}).
			Where("id = ?", knowledgeID).
			Updates(updates).Error; err != nil {
			lastErr = err
			break
		}
	}
	if lastErr != nil {
		return lastErr
	}
	// 收尾再确认一次：窗口内没收敛就返回错误，让调用方如实上报（不静默放过）。
	var final struct {
		ParseStatus    string
		CustomMetadata types.JSON
	}
	if err := h.db.WithContext(ctx).Model(&types.Knowledge{}).
		Select("parse_status, custom_metadata").
		Where("id = ?", knowledgeID).
		Scan(&final).Error; err != nil {
		return err
	}
	if final.ParseStatus != types.ParseStatusCompleted {
		return fmt.Errorf("parse_status not settled to completed (got %q)", final.ParseStatus)
	}
	if !service.IsDeterministicInvoiceMeta(final.CustomMetadata) {
		return fmt.Errorf("deterministic metadata was overwritten by a later extraction")
	}
	return nil
}
