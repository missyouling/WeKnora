package handler

// 发票源文件自动重命名（第 113 轮）。
//
// 提取成功落库后，把**展示名**（knowledges.title）改写为
// `{销售方简称}{分类名}{开票日期YYYYMMDD}.{ext}`。
//
// 单独成文件的原因（§0.3）：`knowledge_business.go` 是上游文件且已 3500 行，
// 这里只在上游留两处**单行调用**，命名规则与边界全部落在本文件与
// service/invoice_filename.go，后续同步上游的冲突面最小。
//
// 安全边界：只写 title 一列。file_name / file_path / 对象存储全部不动，
// 因此源文件预览、下载、以及「按文件哈希 + 原始文件名」的重复上传判断不受影响。

import (
	"context"
	"strings"

	"github.com/Tencent/WeKnora/internal/application/service"
	"github.com/Tencent/WeKnora/internal/logger"
)

// applyInvoiceAutoRename 计算并写入规范化展示名，返回实际生效的标题（空 = 未改）。
//
// originalName 必须是**原始文件名**（用于保留扩展名），不能是已经改过的 title ——
// 否则第二次提取会把扩展名当成名字的一部分反复叠加。
func (h *BusinessExtractHandler) applyInvoiceAutoRename(
	ctx context.Context, kbID, knowledgeID, originalName string, meta *service.InvoiceCustomMetadata,
) string {
	if meta == nil || len(meta.Invoices) == 0 {
		return ""
	}
	category := strings.TrimSpace(meta.InvoiceCategory)
	if category == "" {
		category = strings.TrimSpace(meta.FleetCertType)
	}
	name := service.InvoiceAutoDisplayName(meta.Invoices, category, originalName)
	if name == "" {
		return ""
	}
	if strings.TrimSpace(name) == strings.TrimSpace(originalName) {
		return ""
	}
	applied, err := h.renameKnowledgeDisplayTitle(ctx, kbID, knowledgeID, name)
	if err != nil {
		// 改名失败绝不影响提取结果：标题只是展示层，数据已经落库。
		logger.Warnf(ctx, "auto rename invoice file failed (knowledge=%s, name=%q): %v", knowledgeID, name, err)
		return ""
	}
	logger.Infof(ctx, "invoice file auto renamed: knowledge=%s, %q -> %q", knowledgeID, originalName, applied)
	return applied
}
