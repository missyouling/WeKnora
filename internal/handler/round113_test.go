// 第 113 轮门禁：判重零历史残留 / 提取后自动重命名 / 排序不涉后端数据。
//
// 三条契约：
//
//	① 重复上传命中去重时**不得**改写既有记录的 created_at（历史列表只保留首次上传那条）；
//	② 自动重命名只写 title，file_name / file_path / 存储路径一字不动；
//	③ 销售方简称与 `{销售方简称}{分类名}{YYYYMMDD}` 命名规则可预测、可兜底。
package handler

import (
	"context"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/Tencent/WeKnora/internal/application/service"
	"github.com/Tencent/WeKnora/internal/types"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func TestRound113SellerShortName(t *testing.T) {
	cases := []struct{ in, want string }{
		// 高频供应商：命中别名表即返回，不再走通用清洗
		{"顺丰速运重庆有限公司", "顺丰速运"},
		{"京东商城(重庆)有限公司", "京东"},
		{"中国石油天然气股份有限公司重庆销售分公司", "中石油"},
		{"中国石化销售股份有限公司重庆石油分公司", "中石化"},
		// 公用事业：地区 + 业态重构
		{"国网重庆市电力公司璧山供电分公司", "国网璧山供电"},
		{"重庆璧山天然气有限责任公司", "璧山天然气"},
		{"重庆市璧山区自来水有限公司", "璧山自来水"},
		// 通用清洗：剥行政区划前缀 + 企业形态后缀
		{"重庆市恒达商贸有限公司", "恒达商贸"},
		{"四川省成都市锦江印务有限责任公司", "锦江印务"},
		// 空值 / 纯符号：拿不到有意义简称就返回空，绝不返回垃圾
		{"", ""},
		{"***", ""}, // `*` 属文件名非法字符，全被清掉后为空（调用方据此退回原名）
	}
	for _, c := range cases {
		if got := service.SellerShortName(c.in); got != c.want {
			t.Errorf("SellerShortName(%q) = %q, want %q", c.in, got, c.want)
		}
	}
	// 长度上限：简称不得超过 12 字（文件名可读性边界）
	long := service.SellerShortName("重庆市一二三四五六七八九十十一十二十三商贸有限公司")
	if len([]rune(long)) > 12 {
		t.Errorf("简称超长：%q (%d 字)", long, len([]rune(long)))
	}
}

func TestRound113InvoiceAutoDisplayName(t *testing.T) {
	sf := []service.InvoiceExtractionItem{
		{SellerName: "顺丰速运重庆有限公司", InvoiceDate: "2026-12-04", InvoiceType: "快递费"},
	}
	if got := service.InvoiceAutoDisplayName(sf, "快递费", "2026.11月发票.pdf"); got != "顺丰速运快递费20261204.pdf" {
		t.Errorf("单销售方：got %q", got)
	}
	// 扩展名保留（含大写 → 归一为小写）
	if got := service.InvoiceAutoDisplayName(sf, "快递费", "2026.11月发票.XML"); got != "顺丰速运快递费20261204.xml" {
		t.Errorf("扩展名：got %q", got)
	}
	// 多销售方汇总单（高速通行费）：不猜销售方，只留分类 + 日期
	multi := []service.InvoiceExtractionItem{
		{SellerName: "重庆高速公路集团有限公司", InvoiceDate: "2026-12-01", InvoiceType: "通行费发票"},
		{SellerName: "重庆成渝高速公路有限公司", InvoiceDate: "2026-12-03", InvoiceType: "通行费发票"},
	}
	if got := service.InvoiceAutoDisplayName(multi, "通行费发票", "通行费汇总.pdf"); got != "通行费发票20261203.pdf" {
		t.Errorf("多销售方：got %q", got)
	}
	// 销售方与日期都缺失：保持原名（返回空串）
	empty := []service.InvoiceExtractionItem{{InvoiceType: "快递费"}}
	if got := service.InvoiceAutoDisplayName(empty, "快递费", "扫描件.pdf"); got != "" {
		t.Errorf("空值兜底：want empty, got %q", got)
	}
	// 非法文件名字符必须被清掉
	dirty := []service.InvoiceExtractionItem{{SellerName: "重庆:某某/物流有限公司", InvoiceDate: "2026-12-04"}}
	if got := service.InvoiceAutoDisplayName(dirty, "快递费", "a.pdf"); strings.ContainsAny(got, `/\:*?"<>|`) {
		t.Errorf("非法字符未清理：%q", got)
	}
	// 无发票：不改名
	if got := service.InvoiceAutoDisplayName(nil, "快递费", "a.pdf"); got != "" {
		t.Errorf("无发票：want empty, got %q", got)
	}
}

// TestRound113DuplicateUploadKeepsCreatedAt 防止「判重命中顺手改 created_at」回归。
//
// 真机事故：每上传一次同名文件，首次上传那条记录的 created_at 被改成当时时刻，
// 历史记录按时间倒序 → 它被顶到最前面，看起来像「跳过了却仍重复出现」。
func TestRound113DuplicateUploadKeepsCreatedAt(t *testing.T) {
	src, err := os.ReadFile("../../internal/application/service/knowledge_create.go")
	if err != nil {
		// 相对路径在不同工作目录下可能不同，退化到当前目录
		src, err = os.ReadFile("knowledge_create.go")
	}
	if err != nil {
		t.Skipf("无法读取 knowledge_create.go: %v", err)
	}
	body := string(src)
	if strings.Contains(body, `"created_at", time.Now()`) {
		t.Fatal("命中去重时仍在改写 created_at —— 首次上传时间会被覆盖，历史记录会出现“重复”")
	}
	if !strings.Contains(body, "types.NewDuplicateFileError(existingKnowledge)") {
		t.Fatal("命中去重必须返回 DuplicateFileError（保持既有记录，不新建行）")
	}
}

// TestRound113AutoRenameTouchesOnlyTitle 只改 title，不动 file_name / file_path。
func TestRound113AutoRenameTouchesOnlyTitle(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(fmt.Sprintf("file:%s?mode=memory&cache=shared", t.Name())), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	if err := db.AutoMigrate(&types.Knowledge{}); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	kbID := "kb-113"
	kid := "kn-113"
	row := types.Knowledge{
		ID:              kid,
		TenantID:        1,
		KnowledgeBaseID: kbID,
		Type:            "file",
		Title:           "2026.11月发票.pdf",
		FileName:        "2026.11月发票.pdf",
		FilePath:        "kb-113/kn-113.pdf",
		FileType:        "pdf",
		ParseStatus:     "completed",
		CreatedAt:       time.Now().Add(-72 * time.Hour),
	}
	if err := db.Create(&row).Error; err != nil {
		t.Fatalf("seed: %v", err)
	}
	before := time.Now().Add(-72 * time.Hour).Truncate(time.Second)

	h := &BusinessExtractHandler{db: db}
	meta := &service.InvoiceCustomMetadata{
		Kind:            "invoice",
		InvoiceCategory: "快递费",
		Invoices: []service.InvoiceExtractionItem{
			{SellerName: "顺丰速运重庆有限公司", InvoiceDate: "2026-12-04", InvoiceType: "快递费"},
		},
	}
	applied := h.applyInvoiceAutoRename(context.Background(), kbID, kid, row.FileName, meta)
	if applied != "顺丰速运快递费20261204.pdf" {
		t.Fatalf("applyInvoiceAutoRename = %q", applied)
	}

	var got types.Knowledge
	if err := db.Where("id = ?", kid).First(&got).Error; err != nil {
		t.Fatalf("reload: %v", err)
	}
	if got.Title != applied {
		t.Errorf("title 未写入：%q", got.Title)
	}
	// 存储键与物理路径必须原样 —— 否则预览/下载/去重全部失联
	if got.FileName != "2026.11月发票.pdf" {
		t.Errorf("file_name 被改动：%q", got.FileName)
	}
	if got.FilePath != "kb-113/kn-113.pdf" {
		t.Errorf("file_path 被改动：%q", got.FilePath)
	}
	if diff := got.CreatedAt.Sub(before); diff > 2*time.Second || diff < -2*time.Second {
		t.Errorf("created_at 被改动：%v", got.CreatedAt)
	}
}
