package handler

// 第 117-B12.4 轮（P0）：启动迁移封杀闸门。
//
// 背景：2026-12-26 16:56–16:57，另一实例（共享同一 Supabase 库的旧版本）启动时
// 运行旧版 `DaMigrateInvoiceSubTabs97`，把 115 条已分类记录改写成旧分类名
// （其它发票 86 / 办公费 27 / 快递费 1 / 通行费发票 1），导致「其它票据」卡片
// 161 → 43、「办公用品」清零。
//
// 永久铁律：**任何启动迁移都不得自动改写已有有效分类的存量发票**。
// 一次性历史迁移只允许写一个不可逆标记，重复启动时直接跳过。

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/Tencent/WeKnora/internal/logger"
	"gorm.io/gorm"
)

// 两个历史破坏性启动迁移的不可逆封杀标记键。
const (
	// invoiceSubTabsSealedMark97 封杀 DaMigrateInvoiceSubTabs97。
	invoiceSubTabsSealedMark97 = "invoice_subtabs_migration_97_sealed"
	// invoiceTollFixSealedMark101 封杀 DaFixTollCategory101。
	invoiceTollFixSealedMark101 = "invoice_toll_fix_101_sealed"
)

// loadOrCreateMigrationSeal 读取/写入一次性封杀标记。
//
// 返回值 applied=true 表示此前已封杀（本次应直接跳过迁移）。
// 首次调用会写入标记并返回 applied=false，调用方写完即可直接返回 ——
// 这样新版本第一次启动也不会再扫描/改写任何存量记录。
func loadOrCreateMigrationSeal(ctx context.Context, db *gorm.DB, key, note string) (applied bool, err error) {
	if err := db.AutoMigrate(&daMigrationMark{}); err != nil {
		return false, fmt.Errorf("create da_migration_marks: %w", err)
	}
	var mark daMigrationMark
	ferr := db.Where(`"key" = ?`, key).First(&mark).Error
	if ferr == nil {
		return true, nil
	}
	if !errors.Is(ferr, gorm.ErrRecordNotFound) {
		return false, fmt.Errorf("read migration seal %s: %w", key, ferr)
	}
	if cerr := db.Create(&daMigrationMark{
		Key:       key,
		AppliedAt: time.Now(),
		Note:      note,
	}).Error; cerr != nil {
		// 并发启动时另一实例可能已写入：再读一次，存在即视为已封杀。
		if rerr := db.Where(`"key" = ?`, key).First(&mark).Error; rerr == nil {
			return true, nil
		}
		return false, fmt.Errorf("write migration seal %s: %w", key, cerr)
	}
	logger.Infof(ctx, "startup migration sealed (117-B12.4): %s", key)
	return false, nil
}
