// 第 114 轮门禁：存量一次性重命名（幂等 / 不覆盖手工改名 / 不动存储键）。
package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/Tencent/WeKnora/internal/application/service"
	"github.com/Tencent/WeKnora/internal/types"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func newRound114DB(t *testing.T) *gorm.DB {
	t.Helper()
	dsn := fmt.Sprintf("file:%s?mode=memory&cache=shared", t.Name())
	db, err := gorm.Open(sqlite.Open(dsn), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if err := db.AutoMigrate(&types.Knowledge{}); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	return db
}

func seedInvoiceKnowledge(t *testing.T, db *gorm.DB, id, fileName, title, seller, date string) {
	t.Helper()
	meta := service.InvoiceCustomMetadata{
		Kind:            "invoice",
		ExtractStatus:   "success",
		InvoiceCategory: "快递费",
		Invoices: []service.InvoiceExtractionItem{
			{InvoiceNo: "26507000" + id, SellerName: seller, InvoiceDate: date, InvoiceType: "快递费"},
		},
	}
	raw, err := json.Marshal(meta)
	if err != nil {
		t.Fatalf("marshal meta: %v", err)
	}
	row := types.Knowledge{
		ID:              id,
		TenantID:        1,
		KnowledgeBaseID: "kb-114",
		Type:            "file",
		Title:           title,
		FileName:        fileName,
		FilePath:        "kb-114/" + id + ".pdf",
		FileType:        "pdf",
		ParseStatus:     "completed",
		CustomMetadata:  types.JSON(raw),
		CreatedAt:       time.Now(),
	}
	if err := db.Create(&row).Error; err != nil {
		t.Fatalf("seed %s: %v", id, err)
	}
}

// TestRound114RenameMigration 覆盖「改名 / 跳过 / 只跑一次 / 不覆写手改」四条契约。
func TestRound114RenameMigration(t *testing.T) {
	db := newRound114DB(t)
	// ① 可被规范化的：原始名 + 提取信息齐全 → 应改
	seedInvoiceKnowledge(t, db, "k1", "2026.11月发票.pdf", "2026.11月发票.pdf",
		"顺丰速运重庆有限公司", "2026-12-04")
	// ② 信息不全（无销售方、无日期）→ 保持原名
	seedInvoiceKnowledge(t, db, "k2", "扫描件.pdf", "扫描件.pdf", "", "")
	// ③ 已被手工改名（title ≠ file_name）→ 一律不动
	seedInvoiceKnowledge(t, db, "k3", "2026.10月发票.pdf", "我自己起的名字.pdf",
		"顺丰速运重庆有限公司", "2026-11-04")

	h := &FleetHandler{db: db}
	st, err := h.DaMigrateInvoiceRenameExisting114(context.Background())
	if err != nil {
		t.Fatalf("first run: %v", err)
	}
	if st.Scanned != 3 || st.Renamed != 1 || st.Skipped != 2 {
		t.Fatalf("first run stats = %+v, want scanned=3 renamed=1 skipped=2", st)
	}

	var k1, k2, k3 types.Knowledge
	db.Where("id = ?", "k1").First(&k1)
	db.Where("id = ?", "k2").First(&k2)
	db.Where("id = ?", "k3").First(&k3)
	if k1.Title != "顺丰速运快递费20261204.pdf" {
		t.Errorf("k1 title = %q", k1.Title)
	}
	if k2.Title != "扫描件.pdf" {
		t.Errorf("k2 信息不全应保持原名，got %q", k2.Title)
	}
	if k3.Title != "我自己起的名字.pdf" {
		t.Errorf("k3 手工改名被覆盖，got %q", k3.Title)
	}
	// 铁律：只改 title
	if k1.FileName != "2026.11月发票.pdf" || k1.FilePath != "kb-114/k1.pdf" {
		t.Errorf("存储键被改动：file_name=%q file_path=%q", k1.FileName, k1.FilePath)
	}

	// ② 二次运行：标记命中 → 不再扫描，也不再改任何行
	st2, err := h.DaMigrateInvoiceRenameExisting114(context.Background())
	if err != nil {
		t.Fatalf("second run: %v", err)
	}
	if !st2.AlreadyRun || st2.Renamed != 0 {
		t.Fatalf("second run stats = %+v, want AlreadyRun with 0 renamed", st2)
	}

	// ③ 手工改名后再跑（模拟运维删掉标记的极端情况）：仍不得覆盖
	if err := db.Model(&types.Knowledge{}).Where("id = ?", "k1").
		Update("title", "手工改的名字.pdf").Error; err != nil {
		t.Fatalf("manual rename: %v", err)
	}
	if err := db.Where(`"key" = ?`, invoiceRenameMark114).Delete(&daMigrationMark{}).Error; err != nil {
		t.Fatalf("drop mark: %v", err)
	}
	if _, err := h.DaMigrateInvoiceRenameExisting114(context.Background()); err != nil {
		t.Fatalf("third run: %v", err)
	}
	var k1b types.Knowledge
	db.Where("id = ?", "k1").First(&k1b)
	if k1b.Title != "手工改的名字.pdf" {
		t.Errorf("标记丢失后覆盖了手工改名：%q", k1b.Title)
	}
}

// TestRound114ScopeSourcePersisted 引用来源的 scope 必须能落库并回读，
// 否则「历史记录」与业务分类的同名字段无法区分。
func TestRound114ScopeSourcePersisted(t *testing.T) {
	sub := types.FleetCategorySub{
		Name:  "文件名",
		Label: "文件名",
		Source: &types.FleetCategorySubSource{
			Category: "历史记录",
			Field:    "fileName",
			Mode:     "field",
			Scope:    "invoice-history",
		},
	}
	raw, err := json.Marshal(sub)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var back types.FleetCategorySub
	if err := json.Unmarshal(raw, &back); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if back.Source == nil || back.Source.Scope != "invoice-history" || back.Source.Field != "fileName" {
		t.Fatalf("source 往返丢失：%+v", back.Source)
	}
}