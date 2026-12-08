// 第 105 轮门禁：发票分类引用计数必须**语义等价**且**批量**。
//
// 事故背景：旧实现对每个分类各做一次全表 LIKE 扫描 + 全量反序列化，
// 9 个分类实测 53 秒（GET /fleet/invoice-cards），页面长期停在骨架屏。
// 批量版必须与旧实现逐字等价，否则卡片计数会错、进而影响删除卡片的 409 判定。
package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// openRound105DB 每个测试开一个**独立**的内存库。
//
// 不能用 `file::memory:?cache=shared`：同名共享库会让三个测试看到彼此的种子数据，
// 断言互相污染（本轮实测：BrokenMetadata 用例读到了 Batch 用例的 3 条记录）。
func openRound105DB(t *testing.T) *gorm.DB {
	t.Helper()
	dsn := fmt.Sprintf("file:r105_%s?mode=memory&cache=shared", strings.ReplaceAll(t.Name(), "/", "_"))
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

func seedKnowledge(t *testing.T, db *gorm.DB, meta map[string]interface{}) {
	t.Helper()
	raw, _ := json.Marshal(meta)
	k := &types.Knowledge{
		Title:          "seed",
		FileName:       "seed.pdf",
		Type:           "file",
		CustomMetadata: types.JSON(raw),
	}
	if err := db.Create(k).Error; err != nil {
		t.Fatalf("seed: %v", err)
	}
}

// TestRound105RefCountsBatchMatchesLegacy 批量计数与「逐分类单查」结果一致。
func TestRound105RefCountsBatchMatchesLegacy(t *testing.T) {
	db := openRound105DB(t)
	h := &FleetHandler{db: db}
	ctx := context.Background()

	// 三类记录：单票、多票、仅有 fleet_cert_type
	seedKnowledge(t, db, map[string]interface{}{
		"invoice_category": "其它发票",
		"fleet_cert_type":  "其它发票",
		"invoices": []interface{}{
			map[string]interface{}{"invoice_type": "其它发票", "category": "其它发票"},
		},
	})
	seedKnowledge(t, db, map[string]interface{}{
		"invoice_category": "通行费发票",
		"invoices": []interface{}{
			map[string]interface{}{"invoice_type": "通行费发票", "category": "通行费发票"},
			map[string]interface{}{"invoice_type": "通行费发票", "category": "通行费发票"},
			map[string]interface{}{"invoice_type": "通行费发票", "category": "通行费发票"},
		},
	})
	seedKnowledge(t, db, map[string]interface{}{
		"fleet_cert_type": "办公费",
	})

	names := []string{"其它发票", "通行费发票", "办公费", "不存在的分类"}
	batch := h.invoiceCategoryRefCountsInMemory(ctx)

	for _, name := range names {
		legacy, err := h.countFleetCategoryRefs(ctx, "invoice", name)
		if err != nil {
			t.Fatalf("legacy count(%s): %v", name, err)
		}
		if batch[name] != legacy {
			t.Fatalf("分类 %q 批量=%d 与逐查=%d 不一致（必须语义等价）", name, batch[name], legacy)
		}
	}
	// 具体数值校验：多票记录按票数累加（3 张）
	if batch["通行费发票"] != 3 {
		t.Fatalf("多票记录必须按票数累加，通行费发票应为 3，实际 %d", batch["通行费发票"])
	}
	if batch["其它发票"] != 1 {
		t.Fatalf("单票记录应为 1，实际 %d", batch["其它发票"])
	}
	if batch["办公费"] != 1 {
		t.Fatalf("仅 fleet_cert_type 的记录也应计入，办公费应为 1，实际 %d", batch["办公费"])
	}
	if batch["不存在的分类"] != 0 {
		t.Fatalf("不存在的分类必须为 0（缺键即 0），实际 %d", batch["不存在的分类"])
	}
}

// TestRound105RefCountsIgnoresDeleted 已软删的记录不得计入。
func TestRound105RefCountsIgnoresDeleted(t *testing.T) {
	db := openRound105DB(t)
	h := &FleetHandler{db: db}
	ctx := context.Background()

	seedKnowledge(t, db, map[string]interface{}{"invoice_category": "水费发票"})
	// 再插一条并软删
	raw, _ := json.Marshal(map[string]interface{}{"invoice_category": "水费发票"})
	del := &types.Knowledge{Title: "del", FileName: "del.pdf", Type: "file", CustomMetadata: types.JSON(raw)}
	if err := db.Create(del).Error; err != nil {
		t.Fatalf("create: %v", err)
	}
	if err := db.Delete(del).Error; err != nil {
		t.Fatalf("delete: %v", err)
	}

	if got := h.invoiceCategoryRefCountsInMemory(ctx)["水费发票"]; got != 1 {
		t.Fatalf("软删记录不得计入，应为 1，实际 %d", got)
	}
}

// TestRound105RefCountsBrokenMetadata 损坏 metadata 不得 panic，也不得污染其它分类。
func TestRound105RefCountsBrokenMetadata(t *testing.T) {
	db := openRound105DB(t)
	h := &FleetHandler{db: db}
	ctx := context.Background()

	bad := &types.Knowledge{Title: "bad", FileName: "bad.pdf", Type: "file", CustomMetadata: types.JSON(`{not json`)}
	if err := db.Create(bad).Error; err != nil {
		t.Fatalf("create: %v", err)
	}
	seedKnowledge(t, db, map[string]interface{}{"invoice_category": "气费发票"})

	counts := h.invoiceCategoryRefCountsInMemory(ctx)
	if counts["气费发票"] != 1 {
		t.Fatalf("损坏记录不得影响其它分类计数，气费发票应为 1，实际 %d", counts["气费发票"])
	}
}
