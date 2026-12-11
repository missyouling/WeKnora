package handler

// 第 114 轮：存量发票源文件一次性规范重命名。
//
// 背景：第 113 轮把「提取成功后自动重命名」接在了提取链路上，但只对**新提取**
// 生效 —— 库里 300+ 份存量文件的展示名仍是上传时的原始文件名
// （`2026.11月发票.pdf` 这种），与新建后的命名规则不一致。
//
// 三条铁律：
//  1. **全库只跑一次**：用 `da_migration_marks` 表记一次性标记。否则后端每次重启
//     都会把用户手工改过的名字再覆盖回自动名（真机上这属于不可恢复的数据破坏）。
//  2. **只写 title**：`file_name` / `file_path` / 对象存储 / 哈希指纹一律不动，
//     源文件预览与「按哈希 + 原始文件名」的重复上传判断因此完全不受影响。
//  3. **不覆盖手工改名**：即便标记丢失，也只改「title 仍等于原始 file_name」的行 ——
//     已经被改过的名字（不论是上一轮自动改的还是用户手改的）都跳过。

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/Tencent/WeKnora/internal/application/service"
	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
	"gorm.io/gorm"
)

// invoiceRenameMark114 一次性迁移标记键。
const invoiceRenameMark114 = "invoice_rename_existing_114"

// daMigrationMark 一次性迁移标记（全站可复用的最小实现）。
//
// 为什么不塞进 system_setting：那是用户可编辑的业务配置，运维在后台改一条
// 就等于「重跑迁移」，风险不对等；这里用独立的只写表，语义单一。
type daMigrationMark struct {
	Key       string    `gorm:"primaryKey;size:128"`
	AppliedAt time.Time `gorm:"not null"`
	Note      string    `gorm:"size:255"`
}

// TableName 固定表名，避免 gorm 复数化差异（sqlite / postgres 行为不一致）。
func (daMigrationMark) TableName() string { return "da_migration_marks" }

// InvoiceRenameStats 迁移统计（启动日志与单测共用）。
type InvoiceRenameStats struct {
	Scanned  int
	Renamed  int
	Skipped  int
	AlreadyRun bool
}

// DaMigrateInvoiceRenameExisting114 对存量发票文件执行一次规范重命名。
//
// 幂等性：标记存在即直接返回；并发下两次启动的最坏结果是第二次 Renamed=0
// （条件更新 + title 已变），不会产生错误数据。
func (h *FleetHandler) DaMigrateInvoiceRenameExisting114(ctx context.Context) (InvoiceRenameStats, error) {
	var st InvoiceRenameStats
	db := h.db.WithContext(ctx)
	if err := db.AutoMigrate(&daMigrationMark{}); err != nil {
		return st, fmt.Errorf("create da_migration_marks: %w", err)
	}
	var mark daMigrationMark
	if err := db.Where(`"key" = ?`, invoiceRenameMark114).First(&mark).Error; err == nil {
		st.AlreadyRun = true
		logger.Infof(ctx, "invoice rename migrate114 skipped: already applied at %s", mark.AppliedAt.Format(time.RFC3339))
		return st, nil
	} else if err != gorm.ErrRecordNotFound {
		return st, fmt.Errorf("read migrate114 mark: %w", err)
	}

	var rows []types.Knowledge
	if err := db.
		Select("id", "tenant_id", "knowledge_base_id", "title", "file_name", "custom_metadata").
		Where("deleted_at IS NULL AND custom_metadata IS NOT NULL").
		Find(&rows).Error; err != nil {
		return st, fmt.Errorf("list knowledges: %w", err)
	}

	for _, k := range rows {
		var meta struct {
			Kind            string                            `json:"kind"`
			Invoices        []service.InvoiceExtractionItem   `json:"invoices"`
			InvoiceCategory string                            `json:"invoice_category"`
			FleetCertType   string                            `json:"fleet_cert_type"`
		}
		if len(k.CustomMetadata) == 0 {
			continue
		}
		if err := json.Unmarshal(k.CustomMetadata, &meta); err != nil {
			continue
		}
		// 只处理发票记录：合同 / 制度 / 奖惩有自己的命名语义，不在本轮范围。
		if strings.TrimSpace(meta.Kind) != "invoice" || len(meta.Invoices) == 0 {
			continue
		}
		st.Scanned++

		// 防覆盖：title 已被改过（自动名或用户手改）就一律不动。
		if strings.TrimSpace(k.Title) != strings.TrimSpace(k.FileName) {
			st.Skipped++
			continue
		}
		category := strings.TrimSpace(meta.InvoiceCategory)
		if category == "" {
			category = strings.TrimSpace(meta.FleetCertType)
		}
		name := service.InvoiceAutoDisplayName(meta.Invoices, category, k.FileName)
		if name == "" || name == strings.TrimSpace(k.FileName) {
			st.Skipped++
			continue
		}
		res := db.Model(&types.Knowledge{}).
			Where("id = ? AND deleted_at IS NULL", k.ID).
			Update("title", name)
		if res.Error != nil || res.RowsAffected == 0 {
			st.Skipped++
			continue
		}
		st.Renamed++
	}

	if err := db.Create(&daMigrationMark{
		Key:       invoiceRenameMark114,
		AppliedAt: time.Now(),
		Note:      fmt.Sprintf("scanned=%d renamed=%d skipped=%d", st.Scanned, st.Renamed, st.Skipped),
	}).Error; err != nil {
		return st, fmt.Errorf("write migrate114 mark: %w", err)
	}
	logger.Infof(ctx, "invoice rename migrate114: scanned=%d renamed=%d skipped=%d", st.Scanned, st.Renamed, st.Skipped)
	return st, nil
}