package handler

// 第 117-B12.2 轮：上传模式（仅插入 / 覆盖更新）与「重复命中定位信息」。
//
// 背景（真机）：水费 `2026年05月水费发票.pdf` 上传被提示重复，但在水费列表
// 里找不到 —— 该记录的权威分类被一次「重提带了当前标签页 cert_type」覆盖成了
// 「通行费发票」，用户按提示去水费列表当然看不到。两件事一起修：
//   1. 重提链路不再用当前标签页的分类覆盖已有权威分类（见 invoice_reextract_guard.go）；
//   2. 重复提示必须给出「归属分类 + 文件名 + 开票日期/所属期」，并支持「覆盖更新」。
//
// 契约：
//   - upload_mode 缺省 / "insert"：命中重复 → 409 duplicate_file（带 recovery 定位信息）；
//   - upload_mode = "upsert"：命中同文件（hash）时用新上传文件覆盖原记录
//     （同一条 knowledge：换文件 + 重解析），不产生第二份数据、不留孤儿源文件。

import (
	"context"
	"encoding/json"
	"fmt"
	"mime/multipart"
	"strings"

	"github.com/Tencent/WeKnora/internal/application/service"
	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
)

// 上传模式枚举（前后端共用字符串值）。
const (
	UploadModeInsert = "insert"
	UploadModeUpsert = "upsert"
)

// uploadModeMetaKey 记录本次上传所用模式（提取阶段据此决定是否清理同票号的旧记录）。
const uploadModeMetaKey = "upload_mode"

// normalizeUploadMode 归一上传模式；未知值一律按 insert（保守：不覆盖用户数据）。
func normalizeUploadMode(raw string) string {
	if strings.EqualFold(strings.TrimSpace(raw), UploadModeUpsert) {
		return UploadModeUpsert
	}
	return UploadModeInsert
}

// InvoiceDuplicateHit 是「命中已有记录」的定位信息（票号级 / 文件级共用）。
type InvoiceDuplicateHit struct {
	KnowledgeID string `json:"knowledge_id"`
	Title       string `json:"title"`
	FileName    string `json:"file_name"`
	Category    string `json:"category"`
	InvoiceDate string `json:"invoice_date"`
	Period      string `json:"accounting_period"`
	InvoiceNo   string `json:"invoice_no"`
}

// FindInvoiceDuplicateByNos 在知识库内按发票号码查重（只查存活记录）。
//
// 走 kgService.ListPagedKnowledgeByKnowledgeBaseID：它带 gorm soft delete 条件
// （deleted_at IS NULL），软删残留不会再把重传挡住。
func (h *KnowledgeHandler) FindInvoiceDuplicateByNos(ctx context.Context, tenantID uint64, kbID string, nos []string, excludeID string) (*InvoiceDuplicateHit, error) {
	if h == nil || h.kgService == nil || len(nos) == 0 {
		return nil, nil
	}
	want := make(map[string]struct{}, len(nos))
	for _, n := range nos {
		if n = strings.TrimSpace(n); n != "" {
			want[n] = struct{}{}
		}
	}
	if len(want) == 0 {
		return nil, nil
	}
	const pageSize = 500
	for page := 1; page <= 20; page++ {
		pr, err := h.kgService.ListPagedKnowledgeByKnowledgeBaseID(ctx, kbID,
			&types.Pagination{Page: page, PageSize: pageSize}, types.KnowledgeListFilter{SkipTotalCount: true})
		if err != nil {
			return nil, err
		}
		if pr == nil {
			break
		}
		items, _ := pr.Data.([]*types.Knowledge)
		if len(items) == 0 {
			break
		}
		for _, k := range items {
			if k == nil || len(k.CustomMetadata) == 0 || (excludeID != "" && k.ID == excludeID) {
				continue
			}
			var meta struct {
				InvoiceCategory string `json:"invoice_category"`
				FleetCertType   string `json:"fleet_cert_type"`
				Invoices        []struct {
					InvoiceNo   string `json:"invoice_no"`
					InvoiceDate string `json:"invoice_date"`
					Period      string `json:"accounting_period"`
					Category    string `json:"category"`
				} `json:"invoices"`
			}
			if err := json.Unmarshal(k.CustomMetadata, &meta); err != nil {
				continue
			}
			for _, inv := range meta.Invoices {
				no := strings.TrimSpace(inv.InvoiceNo)
				if no == "" {
					continue
				}
				if _, hit := want[no]; !hit {
					continue
				}
				cat := strings.TrimSpace(meta.InvoiceCategory)
				if cat == "" {
					cat = strings.TrimSpace(meta.FleetCertType)
				}
				if cat == "" {
					cat = strings.TrimSpace(inv.Category)
				}
				return &InvoiceDuplicateHit{
					KnowledgeID: k.ID,
					Title:       k.Title,
					FileName:    k.FileName,
					Category:    cat,
					InvoiceDate: inv.InvoiceDate,
					Period:      inv.Period,
					InvoiceNo:   no,
				}, nil
			}
		}
		if len(items) < pageSize {
			break
		}
	}
	return nil, nil
}

// replaceDuplicateForUpsert 执行「覆盖更新」：用新上传文件替换已有记录（同一条
// knowledge：换文件 + 重解析），并打上 upload_mode=upsert 标记，供提取落库后
// 清理同票号的其它记录（保持单条唯一）。
//
// 失败返回 error，调用方回退为 409 duplicate_file（不吞错误、不静默降级成新增）。
func (h *KnowledgeHandler) replaceDuplicateForUpsert(
	ctx context.Context, existing *types.Knowledge, file *multipart.FileHeader, metadata map[string]string,
) (*types.Knowledge, error) {
	if h == nil || h.kgService == nil || existing == nil {
		return nil, fmt.Errorf("knowledge service unavailable")
	}
	if existing.ParseStatus == types.ParseStatusDeleting {
		return nil, fmt.Errorf("knowledge is being deleted")
	}
	replaced, err := h.kgService.ReplaceKnowledgeFile(ctx, existing.ID, file, file.Filename, metadata)
	if err != nil {
		// 同路径同内容：ReplaceKnowledgeFile 返回 DuplicateKnowledgeError 但不重解析。
		// upsert 语义下这不是失败 —— 记录已存在，继续走后续分类打标即可。
		if dupErr, ok := err.(*types.DuplicateKnowledgeError); ok && dupErr.Knowledge != nil {
			replaced = dupErr.Knowledge
		} else {
			return nil, err
		}
	}
	if replaced == nil {
		return nil, fmt.Errorf("replace returned nil knowledge")
	}
	mark, _ := json.Marshal(map[string]any{uploadModeMetaKey: UploadModeUpsert})
	if serr := h.kgService.SaveInvoiceCustomMetadata(ctx, replaced.ID, types.JSON(mark)); serr != nil {
		// 标记失败不阻断覆盖：只是后续无法自动清理同票号旧记录，用户可手动处理。
		return replaced, nil
	}
	return replaced, nil
}

// cleanupInvoiceDuplicatesAfterUpsert 在 upsert（覆盖更新）模式下清理「同发票号的
// 其它记录」，保证覆盖更新后单条唯一、不产生双份数据。
//
// 判定（保守）：
//   - 只在本次上传带 upload_mode=upsert 标记时执行（常规上传/重提一律不动其它记录）；
//   - 另一条记录的**全部**发票号都落在新记录集合内 → 视为同一份票据的旧副本，软删；
//   - 另一条记录只共享部分发票号（多页文件里恰好有一张同号）→ 不删，避免误伤。
func (h *BusinessExtractHandler) cleanupInvoiceDuplicatesAfterUpsert(
	ctx context.Context, tenantID uint64, kbID, selfID string, meta *service.InvoiceCustomMetadata, prevMeta types.JSON,
) {
	if h == nil || h.kgService == nil || meta == nil || len(meta.Invoices) == 0 || len(prevMeta) == 0 {
		return
	}
	var prev struct {
		UploadMode string `json:"upload_mode"`
	}
	if err := json.Unmarshal(prevMeta, &prev); err != nil || prev.UploadMode != UploadModeUpsert {
		return
	}
	mine := make(map[string]struct{}, len(meta.Invoices))
	for _, inv := range meta.Invoices {
		if no := strings.TrimSpace(inv.InvoiceNo); no != "" {
			mine[no] = struct{}{}
		}
	}
	if len(mine) == 0 {
		return
	}
	const pageSize = 500
	for page := 1; page <= 20; page++ {
		pr, err := h.kgService.ListPagedKnowledgeByKnowledgeBaseID(ctx, kbID,
			&types.Pagination{Page: page, PageSize: pageSize}, types.KnowledgeListFilter{SkipTotalCount: true})
		if err != nil {
			logger.Warnf(ctx, "upsert cleanup list failed: %v", err)
			return
		}
		if pr == nil {
			break
		}
		items, _ := pr.Data.([]*types.Knowledge)
		if len(items) == 0 {
			break
		}
		for _, k := range items {
			if k == nil || k.ID == selfID || len(k.CustomMetadata) == 0 {
				continue
			}
			nos := invoiceNosFromMetadata(k.CustomMetadata)
			if len(nos) == 0 {
				continue
			}
			allMine := true
			for _, no := range nos {
				if _, ok := mine[no]; !ok {
					allMine = false
					break
				}
			}
			if !allMine {
				continue
			}
			if derr := h.kgService.DeleteKnowledge(ctx, k.ID); derr != nil {
				logger.Warnf(ctx, "upsert cleanup delete %s failed: %v", k.ID, derr)
				continue
			}
			logger.Infof(ctx, "upsert cleanup removed duplicate record %s (invoices covered by %s)", k.ID, selfID)
		}
		if len(items) < pageSize {
			break
		}
	}
}

// invoiceNosFromMetadata 从一份 metadata JSON 里提取全部非空发票号码。
func invoiceNosFromMetadata(raw types.JSON) []string {
	if len(raw) == 0 {
		return nil
	}
	var meta struct {
		Invoices []struct {
			InvoiceNo string `json:"invoice_no"`
		} `json:"invoices"`
	}
	if err := json.Unmarshal(raw, &meta); err != nil {
		return nil
	}
	out := make([]string, 0, len(meta.Invoices))
	for _, inv := range meta.Invoices {
		if no := strings.TrimSpace(inv.InvoiceNo); no != "" {
			out = append(out, no)
		}
	}
	return out
}
