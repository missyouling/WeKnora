package service

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"
	"time"

	"github.com/Tencent/WeKnora/internal/types"
	"github.com/Tencent/WeKnora/internal/types/interfaces"
	"gorm.io/gorm"
)

// BusinessExtractService 承载 WeKnora 二次开发中「日常事务」模块的业务提取序号生成、
// 自定义元数据持久化等业务逻辑。与核心 KnowledgeService 物理隔离，不污染上游接口。
type BusinessExtractService struct {
	repo         interfaces.KnowledgeRepository
	kbService    interfaces.KnowledgeBaseService
	chunkService interfaces.ChunkService
	// db 是**可选**的直连句柄，仅供「精简投影」类只读查询使用（第 116.6 轮）。
	//
	// 为什么需要它：发票概览必须绕开 `ListPagedKnowledgeByKnowledgeBaseID`
	// 的整行拉取（321 份 custom_metadata = 2.2MB，跨洋链路 15s），
	// 改为在 SQL 侧只投影聚合所需字段（112KB）。repo 接口没有这种能力，
	// 而扩展上游接口会污染 `internal/types/interfaces`。
	//
	// nil 时自动回退到原有 repo 路径（SQLite 单测、以及未注入的构造路径），
	// 因此这是纯增量、零破坏的改造。
	db *gorm.DB
}

// SetDB 注入可选的直连句柄（第 116.6 轮）。
//
// 用 setter 而不是改构造函数签名：`NewBusinessExtractService` 由上游
// container 通过 DI 提供，改签名会波及 `internal/container/container.go`，
// 违反「上游文件 diff 最小化」的约定。
func (s *BusinessExtractService) SetDB(db *gorm.DB) {
	if s != nil {
		s.db = db
	}
}

// NewBusinessExtractService 构造业务提取 Service。
func NewBusinessExtractService(repo interfaces.KnowledgeRepository, kb interfaces.KnowledgeBaseService, cs interfaces.ChunkService) *BusinessExtractService {
	return &BusinessExtractService{repo: repo, kbService: kb, chunkService: cs}
}

// MaxAutoContractSeq returns the highest trailing sequence number among
// contracts with an auto-generated number HT-YYYYMMDD-NNN for the current date
// inside the knowledge base.
func (s *BusinessExtractService) MaxAutoContractSeq(ctx context.Context, kbID string) (int, error) {
	tenantID := ctx.Value(types.TenantIDContextKey).(uint64)
	prefix := "HT-" + time.Now().Format("20060102") + "-"
	max := 0
	page := 1
	const batch = 1000
	for {
		p := &types.Pagination{Page: page, PageSize: batch}
		knowledges, _, err := s.repo.ListPagedKnowledgeByKnowledgeBaseID(ctx, tenantID, kbID, p, types.KnowledgeListFilter{})
		if err != nil {
			return max, err
		}
		if len(knowledges) == 0 {
			break
		}
		for _, k := range knowledges {
			if k == nil || len(k.CustomMetadata) == 0 {
				continue
			}
			var meta contractMetadata
			if err := json.Unmarshal(k.CustomMetadata, &meta); err != nil || meta.Kind != "contract" {
				continue
			}
			for _, ct := range meta.Contracts {
				if !strings.HasPrefix(ct.ContractNo, prefix) {
					continue
				}
				n := strings.TrimPrefix(ct.ContractNo, prefix)
				if v, aerr := strconv.Atoi(n); aerr == nil && v > max {
					max = v
				}
			}
		}
		if len(knowledges) < batch {
			break
		}
		page++
	}
	return max, nil
}

func (s *BusinessExtractService) MaxAutoAwardPunishSeq(ctx context.Context, kbID string) (int, error) {
	tenantID := ctx.Value(types.TenantIDContextKey).(uint64)
	prefix := "TZ-" + time.Now().Format("20060102") + "-"
	max := 0
	page := 1
	const batch = 1000
	for {
		p := &types.Pagination{Page: page, PageSize: batch}
		knowledges, _, err := s.repo.ListPagedKnowledgeByKnowledgeBaseID(ctx, tenantID, kbID, p, types.KnowledgeListFilter{})
		if err != nil {
			return max, err
		}
		if len(knowledges) == 0 {
			break
		}
		for _, k := range knowledges {
			if k == nil || len(k.CustomMetadata) == 0 {
				continue
			}
			var meta awardPunishMetadata
			if err := json.Unmarshal(k.CustomMetadata, &meta); err != nil || meta.Kind != "award_punish" {
				continue
			}
			for _, r := range meta.Records {
				if !strings.HasPrefix(r.ApNo, prefix) {
					continue
				}
				n := strings.TrimPrefix(r.ApNo, prefix)
				if v, aerr := strconv.Atoi(n); aerr == nil && v > max {
					max = v
				}
			}
		}
		if len(knowledges) < batch {
			break
		}
		page++
	}
	return max, nil
}

func (s *BusinessExtractService) MaxAutoRegulationSeq(ctx context.Context, kbID string) (int, error) {
	tenantID := ctx.Value(types.TenantIDContextKey).(uint64)
	prefix := "ZD-" + time.Now().Format("20060102") + "-"
	max := 0
	page := 1
	const batch = 1000
	for {
		p := &types.Pagination{Page: page, PageSize: batch}
		knowledges, _, err := s.repo.ListPagedKnowledgeByKnowledgeBaseID(ctx, tenantID, kbID, p, types.KnowledgeListFilter{})
		if err != nil {
			return max, err
		}
		if len(knowledges) == 0 {
			break
		}
		for _, k := range knowledges {
			if k == nil || len(k.CustomMetadata) == 0 {
				continue
			}
			var meta regulationMetadata
			if err := json.Unmarshal(k.CustomMetadata, &meta); err != nil || meta.Kind != "regulation" {
				continue
			}
			for _, r := range meta.Regulations {
				if !strings.HasPrefix(r.RegNo, prefix) {
					continue
				}
				n := strings.TrimPrefix(r.RegNo, prefix)
				if v, aerr := strconv.Atoi(n); aerr == nil && v > max {
					max = v
				}
			}
		}
		if len(knowledges) < batch {
			break
		}
		page++
	}
	return max, nil
}

// MarkInvoiceDuplicates scans sibling invoice records in the same KB and marks
// invoices whose invoice_no duplicates an existing record as Duplicate=true.
func (s *BusinessExtractService) MarkInvoiceDuplicates(ctx context.Context, kbID, currentKnowledgeID string, meta *InvoiceCustomMetadata) {
	if len(meta.Invoices) == 0 {
		return
	}
	tenantID := ctx.Value(types.TenantIDContextKey).(uint64)
	items, _, err := s.repo.ListPagedKnowledgeByKnowledgeBaseID(ctx, tenantID, kbID, &types.Pagination{Page: 1, PageSize: 1000}, types.KnowledgeListFilter{})
	if err != nil {
		return
	}
	existing := make(map[string]struct{})
	for _, k := range items {
		if k == nil || k.ID == currentKnowledgeID || len(k.CustomMetadata) == 0 {
			continue
		}
		var sibling struct {
			Invoices []InvoiceExtractionItem `json:"invoices"`
		}
		if err := json.Unmarshal(k.CustomMetadata, &sibling); err != nil {
			continue
		}
		for _, inv := range sibling.Invoices {
			if no := strings.TrimSpace(inv.InvoiceNo); no != "" {
				existing[no] = struct{}{}
			}
		}
	}
	for i := range meta.Invoices {
		if no := strings.TrimSpace(meta.Invoices[i].InvoiceNo); no != "" {
			if _, dup := existing[no]; dup {
				meta.Invoices[i].Duplicate = true
			}
		}
	}
}

// InvoiceCustomMetadata is the persisted shape written into a knowledge entry's
// custom_metadata by ExtractInvoice.
type InvoiceCustomMetadata struct {
	Kind          string                  `json:"kind"`
	Invoices      []InvoiceExtractionItem `json:"invoices"`
	ExtractStatus string                  `json:"extract_status"`
	ExtractError  string                  `json:"extract_error"`
	// ExtractSource 提取来源。空 = 模型/规则提取；"e-invoice-xml" = 数电 XML 确定性解析。
	// 确定性结果不允许被后续 LLM 重提覆盖（见 IsDeterministicInvoiceMeta）。
	ExtractSource string `json:"extract_source,omitempty"`
	FleetCertType string                  `json:"fleet_cert_type,omitempty"` // 归档分类打标，供重提取选规则兜底
	// InvoiceCategory 上传创建记录时即持久化的权威分类（铁律来源）。
	// 历史数据只有 fleet_cert_type，故两者并存、读取时 invoice_category 优先。
	InvoiceCategory string `json:"invoice_category,omitempty"`
	// ExtractIssues 字段级校验问题（error/warn）。落库后详情页与提取测试对话框可读，
	// 让"提取成功但某字段为空"这类隐性质量问题变得可见。
	ExtractIssues []ExtractFieldIssue `json:"extract_issues,omitempty"`
	// Issuer / Drawer 文档级开票人（取首个非空票的值，两个键同源）。
	//
	// 用途：详情抽屉在**没有选中具体发票行**时也要能显示开票人；以及多页文件
	// 顶部摘要。与 invoices[i].issuer / .drawer 保持同值，避免三处口径分叉。
	Issuer string `json:"issuer,omitempty"`
	Drawer string `json:"drawer,omitempty"`
	// PatchedByRegex 由后置正则补齐的字段名（去重）。
	PatchedByRegex []string `json:"patched_by_regex,omitempty"`
	// RegexPatches 补洞明细（取值 + 来源），用于回答"这个值从哪来"。
	RegexPatches []RegexFieldPatch `json:"regex_patches,omitempty"`
}

// ListDeletedKnowledge lists soft-deleted rows in a KB.
func (s *BusinessExtractService) ListDeletedKnowledge(ctx context.Context, tenantID uint64, kbID string, page, pageSize int, keyword string) (interface{}, int64, error) {
	items, total, err := s.repo.ListDeletedKnowledge(ctx, tenantID, kbID, page, pageSize, keyword)
	if err != nil {
		return nil, 0, err
	}
	return map[string]interface{}{"items": items, "total": total}, total, nil
}

// RestoreDeletedKnowledge clears the soft-delete tombstone.
func (s *BusinessExtractService) RestoreDeletedKnowledge(ctx context.Context, tenantID uint64, id string) error {
	return s.repo.RestoreDeletedKnowledgeRow(ctx, tenantID, id)
}

// PurgeDeletedKnowledge hard-deletes a soft-deleted row.
func (s *BusinessExtractService) PurgeDeletedKnowledge(ctx context.Context, tenantID uint64, id string) error {
	return s.repo.HardDeleteKnowledge(ctx, tenantID, id)
}
