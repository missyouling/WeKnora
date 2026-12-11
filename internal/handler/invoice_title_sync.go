package handler

// 分类变更后的展示名（title）统一重算入口（第 115 轮，任务 4②）。
//
// 为什么必须有**唯一入口**（113/114 两轮的教训）：
// 自动命名在 113 轮接在「提取成功落库后」，114 轮又加了一个「存量一次性改名」
// 迁移。两次都是「在某个入口顺手写一遍重算逻辑」，于是只要出现第三个入口
// （改分类、批量转移、历史抽屉改归属）就会漏 —— 真机表现为「分类改了，
// 文件名还写着旧分类」。
//
// 本轮把重算收敛成下面这一个函数，三个调用点全部走它：
//   ① UpdateInvoiceMetadata（详情抽屉保存，改「发票类型」）；
//   ② InvoiceBatchTransfer（批量转移，整份文件全迁时）；
//   ③ 历史抽屉改「归属分类」（复用 ① 的接口，因此自动覆盖）。
//
// 安全边界：只写 title 一列。file_name / file_path / 对象存储 / 哈希指纹
// 一律不动，源文件预览、下载、以及「按哈希 + 原始文件名」的重复上传判断
// 因此完全不受影响。

import (
	"context"
	"strings"

	"github.com/Tencent/WeKnora/internal/application/service"
	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
	"gorm.io/gorm"
)

// syncInvoiceTitleForCategory 在分类变更后重算展示名，返回实际生效的 title。
//
// 参数：
//   - db / ctx：调用方的事务或连接（传入事务即可与 metadata 写入同生共死）；
//   - kbID / knowledgeID：目标文件；
//   - meta：**已经改好分类**的完整元数据（本函数不再改分类，只读它算名字）；
//   - category：本次生效的分类名（决定文件名里的分类片段）；
//   - originalName：原始文件名，用于保留扩展名。
//
// 返回空串表示「未改名」—— 调用方不需要处理，这属于正常情况：
//   - 算出来的名字与原名一致；
//   - 多票文件只有部分票属于该分类（service 层会返回含混名字，这里不接受）；
//   - 数据库更新失败（只记日志，绝不让改名失败回滚业务数据）。
//
// 为什么改名失败不能阻断业务：title 是展示层字段，分类已经落库才是事实。
// 让一次改名失败把整笔转移回滚，用户会看到「转移失败」但其实数据本可以成功。
func syncInvoiceTitleForCategory(
	ctx context.Context, db *gorm.DB, kbID, knowledgeID string,
	meta *service.InvoiceCustomMetadata, category, originalName string,
) string {
	if db == nil || meta == nil || len(meta.Invoices) == 0 {
		return ""
	}
	cat := strings.TrimSpace(category)
	if cat == "" {
		return ""
	}
	// 只有「整份文件内全部票都属于该分类」才改名。
	//
	// 这是任务 4② 的核心边界：多票文件只迁一部分时，文件级分类保持原值，
	// 文件名也必须保持原样 —— 否则文件名会宣称一个它并不完全属于的分类，
	// 用户按名字去找票必然对不上。
	if !allInvoicesInCategory(meta.Invoices, cat) {
		return ""
	}
	name := service.InvoiceAutoDisplayName(meta.Invoices, cat, originalName)
	name = strings.TrimSpace(name)
	if name == "" || name == strings.TrimSpace(originalName) {
		return ""
	}
	res := db.WithContext(ctx).Model(&types.Knowledge{}).
		Where("id = ? AND knowledge_base_id = ? AND deleted_at IS NULL", knowledgeID, kbID).
		Update("title", name)
	if res.Error != nil {
		logger.Warnf(ctx, "sync invoice title failed (knowledge=%s, name=%q): %v", knowledgeID, name, res.Error)
		return ""
	}
	if res.RowsAffected == 0 {
		return ""
	}
	logger.Infof(ctx, "invoice title resynced for category %q: knowledge=%s -> %q", cat, knowledgeID, name)
	return name
}

// allInvoicesInCategory 判断文件内所有非空票是否都属于指定分类。
//
// 空票（提取失败的占位）不参与判定：它们本就没有分类语义，
// 若把它们算作「不属于目标分类」，任何含空票的文件都永远改不了名。
func allInvoicesInCategory(invoices []service.InvoiceExtractionItem, category string) bool {
	if len(invoices) == 0 {
		return false
	}
	seen := 0
	for i := range invoices {
		inv := invoices[i]
		if service.InvoiceItemBlank(inv) {
			continue
		}
		seen++
		if !invoiceItemCategoryIs(inv, category) {
			return false
		}
	}
	return seen > 0
}

// invoiceItemCategoryIs 判断一张票的票级分类是否等于目标分类。
//
// 同时看 invoice_type 与 category：转移写入时两者同值，但历史数据里
// 可能只有其中一个被改过，任一命中即视为属于该分类。
func invoiceItemCategoryIs(inv service.InvoiceExtractionItem, category string) bool {
	if strings.TrimSpace(inv.Category) == category {
		return true
	}
	return strings.TrimSpace(inv.InvoiceType) == category
}
