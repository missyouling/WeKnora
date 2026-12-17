// 发票级聚合列表：把知识库下所有已提取发票平铺为"一行一张发票"的记录，
// 在服务端完成按发票号去重（保留最新 created_at）、全字段搜索、类型/状态/
// 日期筛选、排序、分页与金额聚合，供发票管理页直接渲染。
package service

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/Tencent/WeKnora/internal/types"
	"github.com/Tencent/WeKnora/internal/types/interfaces"
)

// invoiceMetadata 与 handler.invoiceCustomMetadata 对齐，用于从 custom_metadata
// 反序列化发票提取结果。
type invoiceMetadata struct {
	Kind             string                  `json:"kind"`
	Invoices         []InvoiceExtractionItem `json:"invoices"`
	ExtractStatus    string                  `json:"extract_status"`
	ExtractError     string                  `json:"extract_error"`
	AutoDeletedCount int                     `json:"auto_deleted_count"`
	// 文件级归档分类：上传弹窗选择的票据类型（如"通行费发票"），列表平铺时
	// 覆盖规则提取硬编码分类，作为「细分分类」筛选的权威来源。
	// InvoiceCategory 是新权威键（上传即持久化），FleetCertType 是历史键，
	// 取值走权威链（与 knowledge_invoice_category_lock.go 的 resolveInvoiceCertType
	// 同口径）：InvoiceCategory 优先、FleetCertType 兜底。缺任何一个都会让
	// 只写过其中一键的文件在列表里落到另一个名字下（2026-10-20 回归）。
	FleetCertType   string `json:"fleet_cert_type"`
	InvoiceCategory string `json:"invoice_category"`
}

// fileLevelInvoiceCategory 返回文件级权威分类（空串表示无）。
// 优先级与上传/提取链路完全一致：invoice_category > fleet_cert_type。
func (m invoiceMetadata) fileLevelInvoiceCategory() string {
	return strings.TrimSpace(resolveInvoiceCertType("", m.InvoiceCategory, m.FleetCertType))
}

// invoiceOtherBucketCategory 是排除式统计桶名：系统内置兜底分类，不是一个
// 可供命中的真实分类。分类归属判定时它**不作为命中目标**——否则一份上传时选了
// 「其它票据」、而票面明明是通行费的票，会永远困在排除桶里，表格列却显示
// 通行费发票，出现「列与桶分裂」。
const invoiceOtherBucketCategory = "其它票据"

// resolveInvoiceCategory 是发票分类归属的**唯一判定口径**（列表与概览共用）。
//
// 候选（按优先级）：meta.InvoiceCategory → meta.FleetCertType →
// inv.InvoiceType → inv.Category，取第一个命中「已启用分类名」的值。
//
// 为什么必须第一命中而不是只看文件级：文件级分类是历史字符串，会因分类改名、
// 停用、上传时选错而失效；票内类型是本次提取的结果。任一层失效都不能让记录
// 掉进排除桶后还在表格列里显示另一个分类名。命中启用分类后，Category 与
// InvoiceType 被赋成同一个值，从构造上消灭「列显示 A、桶在 B」的分裂。
//
// 没有任何候选命中时保持旧兜底：文件级权威链 → 票内 category（可能为空），
// 这类记录按设计归入「其它票据」排除桶。
func resolveInvoiceCategory(meta invoiceMetadata, inv InvoiceExtractionItem, enabled map[string]struct{}) (category, invoiceType string) {
	invoiceType = strings.TrimSpace(inv.InvoiceType)
	for _, cand := range []string{
		strings.TrimSpace(meta.InvoiceCategory),
		strings.TrimSpace(meta.FleetCertType),
		invoiceType,
		strings.TrimSpace(inv.Category),
	} {
		if cand == "" || cand == invoiceOtherBucketCategory {
			continue
		}
		if _, ok := enabled[cand]; ok {
			return cand, cand
		}
	}
	// 无命中：文件级权威链优先，其次票内 category
	if cat := meta.fileLevelInvoiceCategory(); cat != "" {
		return cat, invoiceType
	}
	return strings.TrimSpace(inv.Category), invoiceType
}

// enabledCategorySet 把分类名列表转成集合（去空白、去空值）。
func enabledCategorySet(names []string) map[string]struct{} {
	out := make(map[string]struct{}, len(names))
	for _, n := range names {
		if n = strings.TrimSpace(n); n != "" {
			out[n] = struct{}{}
		}
	}
	return out
}

// invoiceListKnowledgeFilter 把发票列表筛选翻译成知识列表筛选（第 109 轮）。
//
// 单独抽出来是为了可单测：日期下推是本轮性能修复的关键，一旦被误删或误置空，
// `/invoices` 会退回「整库拉回内存过滤」，几秒变几十秒且偶发 500 —— 这种退化
// 在接口层很难察觉（结果仍然正确，只是慢）。
func invoiceListKnowledgeFilter(filter types.InvoiceListFilter) types.KnowledgeListFilter {
	return types.KnowledgeListFilter{
		// 本函数在内存里重算 total，仓储 COUNT 的结果被直接丢弃 —— 跳过它可
		// 省一次数据库往返（Supabase 跨区 pooler 下约 350ms）。
		SkipTotalCount: true,
		// description 是整篇摘要 Markdown，列表页一个字都不展示。
		OmitDescription: true,
		// 日期区间下推到 SQL：默认视图是「近一月」，真实命中十几份文档，
		// 却要先把整个知识库（含 issues/drawer 大字段）搬回内存。
		// 下推只保留「存在该区间发票」的文档，语义与内存过滤逐行等价。
		InvoiceDateFrom: strings.TrimSpace(filter.DateFrom),
		InvoiceDateTo:   strings.TrimSpace(filter.DateTo),
	}
}

// ListInvoiceRecords 实现发票级聚合列表。步骤：
//  1. 分页拉取知识库下全部 knowledge（含 tags）；
//  2. 平铺每份文档的 invoices，附上源文件上下文；
//  3. 按发票号去重（空号不去重；同号保留 created_at 最新）；
//  4. 按 filter 过滤、聚合、排序、分页。
func (s *BusinessExtractService) ListInvoiceRecords(ctx context.Context, kbID string, filter types.InvoiceListFilter) (*types.InvoiceListResult, error) {
	tenantID, _ := ctx.Value(types.TenantIDContextKey).(uint64)
	if tenantID == 0 {
		return nil, fmt.Errorf("tenant id missing in context")
	}
	// 分类归属判定的权威分类集合（服务端加载的启用分类名）。
	// 为空时退化为「无启用分类」：所有候选都不命中，记录保持旧兜底并落入
	// 「其它票据」排除桶 —— 与分类列表接口不可用时的前端表现一致。
	enabledCats := enabledCategorySet(filter.EnabledCategories)
	if filter.Page < 1 {
		filter.Page = 1
	}
	if filter.PageSize <= 0 {
		filter.PageSize = 20
	}
	if filter.PageSize > 10000 {
		filter.PageSize = 10000
	}

	// 1. 拉取候选文件（第 117-A 轮：优先走 PostgreSQL 快速路径）
	//
	// 两条路产出**同一种中间结构**，后续平铺/去重/过滤/分页逻辑完全共享，
	// 因此口径零漂移：
	//   · 快速路径（postgres）：分类/关键词/日期在 SQL 侧下推 + 瘦身投影
	//     + 原生扫描，只把候选文件带回 Go（实测切分类不再拉整库 2.2MB）；
	//   · 旧路径（sqlite / 快速路径不可用）：repo 分页拉整行。
	type listFile struct {
		id          string
		title       string
		fileName    string
		fileType    string
		fileSize    int64
		parseStatus string
		createdAt   time.Time
		kbID        string
		tags        []string
		meta        invoiceMetadata
		hasMeta     bool
		metaBroken  bool
	}
	var files []listFile

	fastQuery := invoiceListFastQuery{
		KBID:              kbID,
		TenantID:          tenantID,
		DateFrom:          strings.TrimSpace(filter.DateFrom),
		DateTo:            strings.TrimSpace(filter.DateTo),
		PeriodFrom:        strings.TrimSpace(filter.AccountingPeriodFrom),
		PeriodTo:          strings.TrimSpace(filter.AccountingPeriodTo),
		Category:          strings.TrimSpace(filter.InvoiceType),
		Keyword:           strings.TrimSpace(filter.Keyword),
		EnabledCategories: filter.EnabledCategories,
	}
	if slimFiles, ok := s.loadInvoiceListFast(ctx, fastQuery); ok {
		ids := make([]string, 0, len(slimFiles))
		for _, f := range slimFiles {
			ids = append(ids, f.ID)
		}
		tagMap := s.loadInvoiceTagsFast(ctx, kbID, ids)
		files = make([]listFile, 0, len(slimFiles))
		for _, f := range slimFiles {
			files = append(files, listFile{
				id:          f.ID,
				title:       f.Title,
				fileName:    f.FileName,
				fileType:    f.FileType,
				fileSize:    f.FileSize,
				parseStatus: f.ParseStatus,
				createdAt:   f.CreatedAt,
				kbID:        f.KBID,
				tags:        tagMap[f.ID],
				meta:        invoiceMetadataFromListSlim(f),
				hasMeta:     true,
			})
		}
	} else {
		page := 1
		const batch = 1000
		for {
			p := &types.Pagination{Page: page, PageSize: batch}
			knowledges, _, err := s.repo.ListPagedKnowledgeByKnowledgeBaseID(ctx, tenantID, kbID, p, invoiceListKnowledgeFilter(filter))
			if err != nil {
				return nil, fmt.Errorf("list knowledge for invoice records: %w", err)
			}
			if len(knowledges) == 0 {
				break
			}
			for _, k := range knowledges {
				if k == nil {
					continue
				}
				lf := listFile{
					id:          k.ID,
					title:       k.Title,
					fileName:    k.FileName,
					fileType:    k.FileType,
					fileSize:    k.FileSize,
					parseStatus: k.ParseStatus,
					createdAt:   k.CreatedAt,
					kbID:        k.KnowledgeBaseID,
				}
				for _, t := range k.Tags {
					if t != nil && t.Name != "" {
						lf.tags = append(lf.tags, t.Name)
					}
				}
				if len(k.CustomMetadata) > 0 {
					var meta invoiceMetadata
					if err := json.Unmarshal(k.CustomMetadata, &meta); err == nil {
						lf.meta = meta
						lf.hasMeta = true
					} else {
						lf.metaBroken = true
					}
				}
				files = append(files, lf)
			}
			if len(knowledges) < batch {
				break
			}
			page++
		}
	}

	// 2. 平铺 invoices（两条路共用）
	records := make([]types.InvoiceRecord, 0, 256)
	{
		for _, k := range files {
			// 解析/提取中的文件由列表顶部状态条展示，不以占位行占用列表
			// （既有交互契约，见 InvoiceManagement.vue 顶部 BusinessParseStatusBar）。
			if k.parseStatus == "pending" || k.parseStatus == "processing" || k.parseStatus == "finalizing" {
				continue
			}
			tags := k.tags
			if tags == nil {
				tags = []string{}
			}
			// 铁律一（知识库 ↔ 列表 100% 对齐）：文件还在知识库里，就绝不允许从
			// 列表里静默消失。凡是无法产出任何发票行的文件，一律渲染文件级占位行，
			// 让它能被看见、能重新提取或删除 —— 否则它会变成"既看不见、又被相同
			// 文件哈希挡住重传"的孤儿数据。
			placeholderFor := func(reason string, extractStatus, extractError string) {
				records = append(records, types.InvoiceRecord{
					KnowledgeID:       k.id,
					KnowledgeTitle:    k.title,
					FileName:          k.fileName,
					FileType:          k.fileType,
					Tags:              tags,
					ExtractStatus:     extractStatus,
					ExtractError:      extractError,
					KBID:              k.kbID,
					CreatedAt:         k.createdAt,
					FileSize:          k.fileSize,
					ParseStatus:       k.parseStatus,
					IsPlaceholder:     true,
					PlaceholderReason: reason,
				})
			}
			if !k.hasMeta {
				if k.metaBroken {
					placeholderFor("文件记录异常", "", "")
				} else {
					placeholderFor(invoicePlaceholderReason("", "", k.parseStatus), "", "")
				}
				continue
			}
			meta := k.meta

			// 提取尚未产生结论的文件不进主列表（第 23 轮 issue 1）。
			// 解析/提取中的文件只在顶部进度条与「历史记录」抽屉展示 —— 旧实现会给
			// 它们渲染占位行，于是主列表出现「发票号码: 提取中 / 待提取」的假记录。
			// 有存量子记录的（哪怕状态字段为空）继续展示，避免历史数据整体隐身。
			if extractionShouldHide(k.parseStatus, meta.ExtractStatus, len(meta.Invoices)) &&
				meta.AutoDeletedCount == 0 {
				continue
			}
			// 交互契约（2026-10-20）：**提取失败**的文件不进发票主列表（含「其它票据」）。
			// 背景：批量上传触发 429/1302 限流时，一批文件会同时提取失败并各自生成
			// 一条「提取失败：…」占位行，把「其它票据」列表整屏染成橙色占位行，
			// 真实的票据反而被淹没。这类文件的归宿是「历史记录」抽屉（那里以
			// 「提取失败」状态呈现并可一键重提），不在主列表占位。
			// 注意：仅当它确实没有任何有效发票时才跳过 —— 部分成功的文件仍要展示
			// 已提取出的票据（数据不能因为一次失败就整体隐身）。
			skipExtractFailed := invoiceExtractFailedWithoutInvoices(meta.ExtractStatus, meta.Invoices)
			if skipExtractFailed {
				continue
			}
			// 旧版恢复行兜底：meta 无 kind 但保留 auto_deleted_count（曾被自动删除后
			// 人工恢复）→ 视作待补录占位行，避免这类记录刷新后从列表消失。
			legacyManual := meta.Kind != "invoice" && meta.AutoDeletedCount > 0
			if meta.Kind != "invoice" && !legacyManual {
				// 发票库里被判定为非票据的文件（误传合同/收据等）同样必须可见，
				// 并明确标注原因，否则用户既找不到它、也无法通过重传纠正分类。
				reason := "未识别为发票"
				if meta.Kind == "not_invoice" && strings.TrimSpace(meta.ExtractError) != "" {
					reason = "未识别为发票：" + strings.TrimSpace(meta.ExtractError)
				}
				placeholderFor(reason, meta.ExtractStatus, meta.ExtractError)
				continue
			}
			// 人工入库占位行：恢复（重新入库）后 extract_status=manual，字段待用户
			// 编辑补录 —— 列表必须立即显示该记录（用户可点开编辑）。
			// 同时兜底：提取/保存后仍无任何有效字段（success + 全空）的记录同样
			// 显示为待补录占位，避免"打开弹窗未编辑→自动保存空字段"后记录从列表消失。
			if invoiceItemsAllBlank(meta.Invoices) &&
				(meta.ExtractStatus == "manual" || meta.ExtractStatus == "success" || legacyManual) {
				placeholderFor("待补录", "manual", meta.ExtractError)
				continue
			}
			if len(meta.Invoices) == 0 {
				// invoices 为空且不在上面的兜底分支里：提取失败 / 解析出 0 张 /
				// 最后一票被删后正待清理 —— 同样渲染文件级占位行。
				placeholderFor(
					invoicePlaceholderReason(meta.ExtractStatus, meta.ExtractError, k.parseStatus),
					meta.ExtractStatus, meta.ExtractError)
				continue
			}
			appendedForFile := 0
			for _, inv := range meta.Invoices {
				// 过滤"空提取"记录：LLM 提取失败返回的空对象（无发票号且无任何
				// 有效内容）不作为发票展示，避免列表出现无意义的空行。
				if invoiceExtractionItemBlank(inv) {
					continue
				}
				// 归档细分分类：分类归属唯一口径（与 InvoiceOverviewStats 共用），
				// 取第一个命中启用分类名的值，同时赋给 Category 与 InvoiceType ——
				// 杜绝「表格列显示通行费发票、记录却落在其它票据桶」的分裂。
				cat, invType := resolveInvoiceCategory(meta, inv, enabledCats)
				items := make([]types.InvoiceExtractionItemItems, 0, len(inv.Items))
				for _, it := range inv.Items {
					items = append(items, types.InvoiceExtractionItemItems{
						Name:      it.Name,
						Spec:      invoiceItemSpec(it),
						Unit:      it.Unit,
						Qty:       it.Qty,
						Price:     it.Price,
						Amount:    it.Amount,
						TaxRate:   it.TaxRate,
						TaxAmount: it.TaxAmt,
						Extra:     it.Extra,
					})
				}
				records = append(records, types.InvoiceRecord{
					InvoiceNo:      inv.InvoiceNo,
					InvoiceCode:    inv.InvoiceCode,
					InvoiceDate:    inv.InvoiceDate,
					InvoiceType:    invType,
					TotalAmount:    inv.TotalAmount,
					Amount:         inv.Amount,
					Tax:            inv.Tax,
					TaxRate:        inv.TaxRate,
					SellerName:     inv.SellerName,
					SellerTaxNo:    inv.SellerTaxNo,
					SellerAddress:  inv.SellerAddr,
					SellerPhone:    inv.SellerPhone,
					SellerBank:     inv.SellerBank,
					SellerAccount:  inv.SellerAcct,
					BuyerName:      inv.BuyerName,
					BuyerTaxNo:     inv.BuyerTaxNo,
					BuyerAddress:   inv.BuyerAddr,
					BuyerPhone:     inv.BuyerPhone,
					BuyerBank:      inv.BuyerBank,
					BuyerAccount:   inv.BuyerAcct,
					Issuer:         inv.Issuer,
					Remark:         inv.Remark,
					Category:       cat,
					Items:          items,
					VoidFlag:       inv.VoidFlag,
					Fields:         inv.Fields,
					Page:           inv.Page,
					PageNo:         inv.PageNo,
					// 第 117-B12 轮：所属期随行透传（列表列 / 筛选 / 抽屉共用）
					AccountingPeriod:       inv.AccountingPeriod,
					AccountingPeriodLocked: inv.AccountingPeriodLocked,
					KnowledgeID:    k.id,
					KnowledgeTitle: k.title,
					FileName:       k.fileName,
					FileType:       k.fileType,
					Tags:           mergeInvoiceTags(tags, inv.Tags),
					ExtractStatus:  invoiceRecordExtractStatus(meta.ExtractStatus, inv),
					ExtractError:   meta.ExtractError,
					KBID:           k.kbID,
					CreatedAt:      k.createdAt,
					FileSize:       k.fileSize,
					ParseStatus:    k.parseStatus,
					InvoiceCount:   len(meta.Invoices),
				})
				appendedForFile++
			}
			// 铁律一（续）：invoices 非空但每张都是空白提取（LLM 空对象）时，
			// 上面的循环一条都没追加 —— 这正是"知识库里有文件、列表 0 条"的
			// 隐身路径。同样渲染文件级占位行，而不是静默丢弃整份文件。
			if appendedForFile == 0 {
				records = append(records, types.InvoiceRecord{
					KnowledgeID:       k.id,
					KnowledgeTitle:    k.title,
					FileName:          k.fileName,
					FileType:          k.fileType,
					Tags:              tags,
					ExtractStatus:     meta.ExtractStatus,
					ExtractError:      meta.ExtractError,
					KBID:              k.kbID,
					CreatedAt:         k.createdAt,
					FileSize:          k.fileSize,
					ParseStatus:       k.parseStatus,
					InvoiceCount:      len(meta.Invoices),
					IsPlaceholder:     true,
					PlaceholderReason: invoicePlaceholderReason(meta.ExtractStatus, meta.ExtractError, k.parseStatus),
				})
			}
		}
	}

	// 3. 按发票号去重（保留 created_at 最新）
	records = dedupInvoiceRecords(records)

	// 4. 过滤：关键字、类型、税率、状态、日期为 AND 组合（复合查询交集）。
	// 关键词命中（全字段/标签搜索）只是其中一个过滤条件，不再豁免类型/税率/日期筛选。
	kw := strings.ToLower(strings.TrimSpace(filter.Keyword))
	// 标签预载（仅在有关键词时）：标签原本只在分页后回填「当前页」以省流量，
	// 但关键词过滤发生在分页之前 —— 不预载就会出现「按标签名搜索恒为 0 条」
	// （2026-10-20 回归：通行费 标签在库里 274 条关联，搜索却搜不到任何记录）。
	// 这里在过滤前一次性把涉及文件的标签全部挂上，且只发一次查询。
	if kw != "" {
		preloadInvoiceRecordTags(ctx, s.repo, records)
	}
	dateFrom, dateTo := strings.TrimSpace(filter.DateFrom), strings.TrimSpace(filter.DateTo)
	kept := records[:0]
	var sumAmount, sumTax, sumTotal float64
	for _, r := range records {
		if kw != "" && !invoiceRecordMatchKeyword(r, kw) {
			continue
		}
		// 分类专属字段筛选（第 26 轮 O-3）：与关键词/类型/税率/日期 AND 组合。
		// 命中票级 fields 或明细行 extra（车牌号两处都可能落）。
		if !invoiceRecordMatchFieldFilters(r, filter.FieldFilters) {
			continue
		}
		// 所属期筛选（第 117-B12 轮）：闭区间 YYYY-MM，单月时 from=to。
		// 未填所属期的记录在指定区间时被排除（与「按开票日期」筛选的空值口径一致）。
		if filter.AccountingPeriodFrom != "" || filter.AccountingPeriodTo != "" {
			p := strings.TrimSpace(r.AccountingPeriod)
			if p == "" {
				continue
			}
			if from := strings.TrimSpace(filter.AccountingPeriodFrom); from != "" && p < from {
				continue
			}
			if to := strings.TrimSpace(filter.AccountingPeriodTo); to != "" && p > to {
				continue
			}
		}
		if filter.InvoiceType != "" {
			if filter.InvoiceType == "其它票据" {
				// 「其它票据」为排除式桶，与 InvoiceOverviewStats 卡片口径一致：
				// category 不属于启用分类集合（含空/已删除分类旧值）的记录归入此筛选。
				// 前端卡片计数 = 总数 - 各启用分类卡之和（见 InvoiceManagement.vue overviewCards）。
				if len(filter.KnownCategories) > 0 {
					known := make(map[string]struct{}, len(filter.KnownCategories))
					for _, name := range filter.KnownCategories {
						// 「其它票据」已成为系统内置实体分类（seed invoice-misc）：
						// 它本身是排除式桶的归属目标，绝不能作为「已分类」从桶中剔除，
						// 否则 category=其它票据 的记录会被错误排除出该筛选。
						if name == "其它票据" {
							continue
						}
						known[name] = struct{}{}
					}
					if r.Category != "" {
						if _, ok := known[r.Category]; ok {
							continue
						}
					}
				} else {
					// 向后兼容：未传分类集合时回退 invoice_type 排除桶（非普通/专用）
					if r.InvoiceType == "普通发票" || r.InvoiceType == "专用发票" {
						continue
					}
				}
			} else if r.Category != filter.InvoiceType && !(r.Category != "" && strings.Contains(filter.InvoiceType, r.Category)) {
				// 分类筛选统一按归档分类 category 精确匹配（与概览卡口径一致）；
				// 规则产物可能用简称（如"通行费"），上传分类名（"通行费发票"）包含该简称时同样命中，兼容存量数据。
				continue
			}
		}
		if filter.TaxRate != nil {
			// 税率筛选：发票级税率精确命中 或 明细(items)任意档位命中。
			// 支持多明细多税率发票（如 13%,9%,6% 混开）按任一税率档筛选。
			matched := r.TaxRate != nil && approxEqualFloat(*r.TaxRate, *filter.TaxRate)
			if !matched {
				for _, it := range r.Items {
					if it.TaxRate != nil && approxEqualFloat(*it.TaxRate, *filter.TaxRate) {
						matched = true
						break
					}
				}
			}
			if !matched {
				continue
			}
		}
		if filter.Status != "" && r.ExtractStatus != filter.Status {
			continue
		}
		if !invoiceRecordDateInRange(r, dateFrom, dateTo) {
			continue
		}
		kept = append(kept, r)
		if r.Amount != nil {
			sumAmount += *r.Amount
		}
		if r.Tax != nil {
			sumTax += *r.Tax
		}
		if r.TotalAmount != nil {
			sumTotal += *r.TotalAmount
		}
	}
	records = kept

	// 5. 排序：默认按文件分组（文件最新记录时间降序，新文件在前），同文件按页码升序，
	// 保证同一文件的多页发票（P1/P2...）连续排列、不被其它文件记录隔开。
	// 表头排序（invoice_no / invoice_date）时以该字段为主排序键，空值排后；
	// 主键相同仍先保证同文件连续，再按页升序。
	desc := filter.SortOrder != "asc"
	// 预计算每个文件的最新记录时间（分组排序键）
	fileLatest := map[string]time.Time{}
	for _, r := range records {
		if t, ok := fileLatest[r.KnowledgeID]; !ok || r.CreatedAt.After(t) {
			fileLatest[r.KnowledgeID] = r.CreatedAt
		}
	}
	groupBefore := func(i, j int) bool {
		if records[i].KnowledgeID == records[j].KnowledgeID {
			return false
		}
		a, b := fileLatest[records[i].KnowledgeID], fileLatest[records[j].KnowledgeID]
		if !a.Equal(b) {
			return a.After(b)
		}
		return records[i].KnowledgeID < records[j].KnowledgeID
	}
	if filter.SortBy == "invoice_no" || filter.SortBy == "invoice_date" {
		by := filter.SortBy
		sort.SliceStable(records, func(i, j int) bool {
			var a, b string
			if by == "invoice_no" {
				a, b = strings.ToLower(strings.TrimSpace(records[i].InvoiceNo)), strings.ToLower(strings.TrimSpace(records[j].InvoiceNo))
			} else {
				a, b = records[i].InvoiceDate, records[j].InvoiceDate
			}
			// 空值恒排后（无论升序还是降序）
			aEmpty, bEmpty := a == "", b == ""
			if aEmpty != bEmpty {
				return !aEmpty
			}
			if a != b {
				if desc {
					return a > b
				}
				return a < b
			}
			// 主键相同：同文件连续，再按页升序
			if records[i].KnowledgeID != records[j].KnowledgeID {
				return groupBefore(i, j)
			}
			return records[i].Page < records[j].Page
		})
	} else {
		sort.SliceStable(records, func(i, j int) bool {
			if records[i].KnowledgeID != records[j].KnowledgeID {
				return groupBefore(i, j)
			}
			return records[i].Page < records[j].Page
		})
	}

	// 6. 分页
	total := len(records)
	start := (filter.Page - 1) * filter.PageSize
	if start > total {
		start = total
	}
	end := start + filter.PageSize
	if end > total {
		end = total
	}
	pageRows := records[start:end]
	// 标签只对**当前页**回填：列表只展示 20 行，而按全部文件取标签会多传上百行
	// 数据；标签也不参与筛选/排序，放在分页之后是安全的。
	if len(pageRows) > 0 {
		ids := make([]string, 0, len(pageRows))
		for i := range pageRows {
			ids = append(ids, pageRows[i].KnowledgeID)
		}
		if tagMap, terr := s.repo.GetKnowledgeTags(ctx, ids); terr == nil {
			for i := range pageRows {
				names := make([]string, 0, 2)
				for _, t := range tagMap[pageRows[i].KnowledgeID] {
					if t != nil && t.Name != "" {
						names = append(names, t.Name)
					}
				}
				pageRows[i].Tags = names
			}
		}
	}

	return &types.InvoiceListResult{
		Data:      pageRows,
		Total:     total,
		SumAmount: sumAmount,
		SumTax:    sumTax,
		SumTotal:  sumTotal,
		Page:      filter.Page,
		PageSize:  filter.PageSize,
	}, nil
}

// invoicePlaceholderReason 生成占位行原因文案，直接可展示给用户。
// 优先级：文件删除中 > 解析失败 > 提取失败 > 提取中 > 未提取。
func invoicePlaceholderReason(extractStatus, extractError, parseStatus string) string {
	switch {
	case parseStatus == "deleting":
		return "文件删除中"
	case parseStatus == "failed":
		return "解析失败"
	case extractStatus == "failed":
		if strings.TrimSpace(extractError) != "" {
			return "提取失败：" + strings.TrimSpace(extractError)
		}
		return "提取失败"
	case extractStatus == "pending" || extractStatus == "processing":
		return "提取中"
	case strings.TrimSpace(extractError) != "":
		return "未提取出票据：" + strings.TrimSpace(extractError)
	default:
		return "未提取"
	}
}

// invoiceExtractFailedWithoutInvoices 判定「提取失败且无任何有效发票」。
//
// 这类文件按 2026-10-20 交互契约从发票主列表（含「其它票据」）排除，只在
// 「历史记录」抽屉里以「提取失败」状态呈现：批量上传触发限流时，一批文件会同时
// 提取失败，若各自生成占位行会把列表整屏污染，真实票据反而被淹没。
//
// 保守判定：只有 extract_status=="failed" **且** 确实没有任何有效发票时才排除；
// 部分成功（失败状态但仍提取出若干张）的文件必须照常展示已提取的票据。
func invoiceExtractFailedWithoutInvoices(extractStatus string, invs []InvoiceExtractionItem) bool {
	if strings.TrimSpace(extractStatus) != "failed" {
		return false
	}
	return invoiceItemsAllBlank(invs)
}

// invoiceItemsAllBlank 判断提取列表是否完全没有有效数据（空数组或每项都为空提取）。
func invoiceItemsAllBlank(invs []InvoiceExtractionItem) bool {
	if len(invs) == 0 {
		return true
	}
	for _, inv := range invs {
		if !invoiceExtractionItemBlank(inv) {
			return false
		}
	}
	return true
}

// invoiceExtractionItemBlank 判断发票提取项是否为"空提取"（LLM 提取失败返回
// 的空对象）：发票号、日期、类型、购销方、开票人、金额、税额、价税合计全部为空。
func invoiceExtractionItemBlank(inv InvoiceExtractionItem) bool {
	if strings.TrimSpace(inv.InvoiceNo) != "" || strings.TrimSpace(inv.InvoiceDate) != "" ||
		strings.TrimSpace(inv.InvoiceType) != "" || strings.TrimSpace(inv.BuyerName) != "" ||
		strings.TrimSpace(inv.SellerName) != "" || strings.TrimSpace(inv.Issuer) != "" {
		return false
	}
	if inv.Amount != nil && *inv.Amount != 0 || inv.Tax != nil && *inv.Tax != 0 ||
		inv.TotalAmount != nil && *inv.TotalAmount != 0 {
		return false
	}
	return true
}

// dedupInvoiceRecords 按发票号去重：空号记录全部保留；同号保留 created_at
// 最新的一条。
func dedupInvoiceRecords(records []types.InvoiceRecord) []types.InvoiceRecord {
	best := make(map[string]int, len(records)) // invoice_no -> index
	out := make([]types.InvoiceRecord, 0, len(records))
	for _, r := range records {
		no := strings.TrimSpace(r.InvoiceNo)
		if no == "" {
			out = append(out, r)
			continue
		}
		if idx, ok := best[no]; ok {
			if r.CreatedAt.After(out[idx].CreatedAt) {
				out[idx] = r // 同号且更新，替换
			}
			continue
		}
		best[no] = len(out)
		out = append(out, r)
	}
	return out
}

// invoiceDateInRange 判断开票日期（YYYY-MM-DD）是否落在 [from, to]（含，空端不限）。
func invoiceDateInRange(date, from, to string) bool {
	date = strings.TrimSpace(date)
	if from == "" && to == "" {
		return true
	}
	if date == "" {
		return false // 无日期时若设置了日期筛选则不命中
	}
	// 日期格式兼容 YYYY-MM-DD 与 YYYYMMDD
	normalize := func(s string) string {
		s = strings.ReplaceAll(strings.TrimSpace(s), "-", "")
		return s
	}
	d := normalize(date)
	if from != "" && d < normalize(from) {
		return false
	}
	if to != "" && d > normalize(to) {
		return false
	}
	return true
}

// mergeInvoiceTags 合并文件级标签与票内标签（去重、忽略空值）。
//
// 必须复制：同一文件的每条记录都挂在同一个 fileTags 切片上，直接 append 会让
// 后一张票的标签污染前一张（甚至写坏共享底层数组）。
func mergeInvoiceTags(fileTags, invTags []string) []string {
	if len(invTags) == 0 {
		return fileTags
	}
	all := make([]string, 0, len(fileTags)+len(invTags))
	all = append(all, fileTags...)
	all = append(all, invTags...)
	out := make([]string, 0, len(all))
	seen := make(map[string]struct{}, len(all))
	for _, t := range all {
		t = strings.TrimSpace(t)
		if t == "" {
			continue
		}
		if _, ok := seen[t]; ok {
			continue
		}
		seen[t] = struct{}{}
		out = append(out, t)
	}
	return out
}

// preloadInvoiceRecordTags 在关键词过滤之前，把记录所属文件的**完整标签列表**
// （knowledge_tags 关联表 + 票内 tags）挂到每条记录上。
//
// 为什么必须在过滤前：标签回填原本安排在分页之后（只给当前页的 20 行取标签，
// 省掉上百行数据），而关键词过滤跑在分页之前；两者顺序一颠倒，过滤时
// r.Tags 恒为空，用户按标签名搜索就永远搜不到（跨页文件更是彻底不可见）。
//
// 代价可控：仅当关键词非空时触发，且对全部涉及文件只发**一次**查询。
func preloadInvoiceRecordTags(ctx context.Context, repo interfaces.KnowledgeRepository, records []types.InvoiceRecord) {
	if len(records) == 0 || repo == nil {
		return
	}
	idSet := make(map[string]struct{}, len(records))
	ids := make([]string, 0, len(records))
	for i := range records {
		id := records[i].KnowledgeID
		if id == "" {
			continue
		}
		if _, ok := idSet[id]; ok {
			continue
		}
		idSet[id] = struct{}{}
		ids = append(ids, id)
	}
	if len(ids) == 0 {
		return
	}
	tagMap, err := repo.GetKnowledgeTags(ctx, ids)
	if err != nil {
		return // 标签不可用不应阻断搜索：退化为原字段匹配
	}
	for i := range records {
		var names []string
		for _, t := range tagMap[records[i].KnowledgeID] {
			if t != nil && t.Name != "" {
				names = append(names, t.Name)
			}
		}
		records[i].Tags = mergeInvoiceTags(records[i].Tags, names)
	}
}

// invoiceRecordMatchKeyword 判断记录是否命中全字段搜索词（大小写不敏感）。
//
// 穿透范围（缺一不可，历史踩坑）：
//   - 顶层发票字段 + 标签 + 金额 + 税率；
//   - invoices[].fields 自定义动态字段桶（通行费「车牌号」就落在这里，
//     顶层 InvoiceNo/SellerName 全都不含它 → 只搜顶层等于搜不到）；
//   - items[] 的 Name/Spec/Unit/Extra 明细子列值（同一份文件的车牌号也可能
//     只在明细行里）。
//
// 曾因只搜顶层字段，用户按车牌 `87567` 查询 13 张已在库的通行费发票得到
// 「共 0 条」，误判数据丢失后重新上传又被「知识库中已有相同文件」挡住。
func invoiceRecordMatchKeyword(r types.InvoiceRecord, kw string) bool {
	fields := []string{
		r.InvoiceNo, r.InvoiceCode, r.InvoiceDate, r.InvoiceType,
		r.SellerName, r.SellerTaxNo, r.BuyerName, r.BuyerTaxNo,
		r.Issuer, r.Remark, r.Category, r.FileName, r.KnowledgeTitle,
		r.ExtractStatus, r.ExtractError,
	}
	for _, f := range fields {
		if strings.Contains(strings.ToLower(f), kw) {
			return true
		}
	}
	for _, t := range r.Tags {
		if strings.Contains(strings.ToLower(t), kw) {
			return true
		}
	}
	// 金额字段转字符串匹配
	for _, v := range []*float64{r.Amount, r.Tax, r.TotalAmount} {
		if v != nil && strings.Contains(fmt.Sprintf("%.2f", *v), kw) {
			return true
		}
	}
	// 发票级自定义动态字段（fields 桶）key + value：车牌号/自定义编码等
	if mapContainsKeyword(r.Fields, kw) {
		return true
	}
	// 明细子列（items）Name/Spec/Unit + Extra 桶：车牌号、通行日期、车辆类型等
	for _, it := range r.Items {
		for _, f := range []string{it.Name, it.Spec, it.Unit} {
			if strings.Contains(strings.ToLower(f), kw) {
				return true
			}
		}
		if mapContainsKeyword(it.Extra, kw) {
			return true
		}
	}
	// 税率匹配：输入"3%" → 0.03；输入 "0.03" 直接匹配小数
	if r.TaxRate != nil {
		pct := kw
		if strings.HasSuffix(pct, "%") {
			pct = strings.TrimSuffix(pct, "%")
			if num, err := strconv.ParseFloat(pct, 64); err == nil {
				if math.Abs(*r.TaxRate-num/100.0) < 1e-9 {
					return true
				}
			}
		} else if num, err := strconv.ParseFloat(pct, 64); err == nil && !strings.ContainsAny(pct, "%") {
			if math.Abs(*r.TaxRate-num) < 1e-9 {
				return true
			}
		}
	}
	return false
}

// mapContainsKeyword 判断 JSONB 明细 map 的 key 或 string/number/bool value
// 是否命中关键词。数字值按 %g/%f 双格式匹配，防止模型把车牌号写成 12345678
// （数字）后再次从搜索中隐身。
func mapContainsKeyword(m map[string]any, kw string) bool {
	for k, v := range m {
		if kw != "" && strings.Contains(strings.ToLower(k), kw) {
			return true
		}
		switch val := v.(type) {
		case string:
			if strings.Contains(strings.ToLower(val), kw) {
				return true
			}
		case float64:
			if strings.Contains(strconv.FormatFloat(val, 'f', -1, 64), kw) {
				return true
			}
			if strings.Contains(fmt.Sprintf("%.2f", val), kw) {
				return true
			}
		case bool:
			if strings.Contains(strconv.FormatBool(val), kw) {
				return true
			}
		case json.Number:
			if strings.Contains(strings.ToLower(val.String()), kw) {
				return true
			}
		case []any:
			for _, e := range val {
				if s, ok := e.(string); ok && strings.Contains(strings.ToLower(s), kw) {
					return true
				}
			}
		}
	}
	return false
}

// invoiceItemCoreComplete 判断单张发票的核心字段是否已完整提取。
//
// 口径与用户看到的「提取成功」一致：票号 + 开票日期 + 金额 + 价税合计 + 购销方。
// 明细子项（车牌/通行日期等）不参与判定 —— 它们缺失属于「字段不全」，
// 由质量面板提示，不影响这张票已被成功提取的事实。
func invoiceItemCoreComplete(inv InvoiceExtractionItem) bool {
	if strings.TrimSpace(inv.InvoiceNo) == "" || strings.TrimSpace(inv.InvoiceDate) == "" {
		return false
	}
	if inv.Amount == nil || inv.TotalAmount == nil || *inv.TotalAmount <= 0 {
		return false
	}
	if strings.TrimSpace(inv.BuyerName) == "" || strings.TrimSpace(inv.SellerName) == "" {
		return false
	}
	return true
}

// invoiceRecordExtractStatus 归一「行级」提取状态。
//
// 背景（真机第 7~10 行一会儿「提取失败」一会儿「待提取」）：文件级状态会在重提
// 期间在 pending/processing/failed 之间波动，而单张票的字段早已落库且完整。
// 行级状态必须以**这张票本身**为准：核心字段齐备就是「提取成功」；不完整才
// 回落文件级状态（failed 表示这张票确实没提到，pending 表示还在重提）。
func invoiceRecordExtractStatus(fileStatus string, inv InvoiceExtractionItem) string {
	if invoiceItemCoreComplete(inv) {
		return "success"
	}
	return fileStatus
}

// invoiceRecordDateInRange 判断记录是否落在日期区间 [from, to]（含，空端不限）。
//
// 两路命中（OR）：
//  1. 顶层开票日期 invoice_date 落在区间内；
//  2. 明细子列的通行日期起止（travel_from / travel_to，含中文同义键
//     「通行日期起/止」「入口/出口日期」）与区间**有交集**。
//
// 为什么需要第 2 路：通行费电子票据汇总单常按次月汇总开票（票面开票日期
// 2025-11-xx），而用户脑子里筛的是「通行日期在 2025-10」。只比顶层日期会
// 把已入库的票整批筛掉，造成「明明上传过却查不到」。
func invoiceRecordDateInRange(r types.InvoiceRecord, from, to string) bool {
	from, to = strings.TrimSpace(from), strings.TrimSpace(to)
	if from == "" && to == "" {
		return true
	}
	// 严格按「开票日期」筛选：明细里的通行日期（travel_from/travel_to）不参与。
	// 旧口径把通行日期当兜底，导致筛 2026-09-01~2026-09-30 时混进开票日期
	// 为 2026-10-08 的发票（通行日期落在 9 月），用户看到的列表与筛选条件矛盾。
	return invoiceDateInRange(r.InvoiceDate, from, to)
}

// approxEqualFloat 浮点税率比较（小数，1e-9 精度）。
func approxEqualFloat(a, b float64) bool {
	return math.Abs(a-b) < 1e-9
}

// InvoiceOverviewStats 计算发票台账概览统计。口径与 ListInvoiceRecords 完全一致：
// 遍历知识库下全部 knowledge → 平铺 invoices → 按发票号去重（保留最新）→ 聚合。
// 所有金额字段为空值时按 0 处理，不报类型转换错误（在内存中聚合，避免 JSONB
// 数组展开的 SQL 类型转换陷阱，同时兼容 Postgres 与 SQLite 双库）。
//
// enabledCategories 是服务端加载的启用分类名集合，分类归属判定必须与
// ListInvoiceRecords 用同一个口径（resolveInvoiceCategory），否则概览卡与列表
// 会给出两个不同的分类张数。
func (s *BusinessExtractService) InvoiceOverviewStats(ctx context.Context, kbID string, enabledCategories []string) (*types.InvoiceOverviewStats, error) {
	tenantID, _ := ctx.Value(types.TenantIDContextKey).(uint64)
	enabledCats := enabledCategorySet(enabledCategories)

	records := make([]types.InvoiceRecord, 0, 256)
	parseFailedFiles := 0
	extractFailedFiles := 0
	fileCount := 0

	// 第 116.6 轮：数据获取分两条路，但**聚合逻辑只有一份**。
	//
	//   · 有 db 句柄（生产 PostgreSQL）→ 精简投影：每张票只传 5 个字段，
	//     实测传输体积 2.2MB → 112KB，overview 从 26~36s 降到 1s 量级；
	//   · 无 db（SQLite 单测 / 未注入）→ 沿用 repo 整行拉取。
	//
	// 两条路最终都产出「同一形态的 (知识行, 元数据) 序列」，
	// 因此分类归属（resolveInvoiceCategory）、去重（dedupInvoiceRecords）
	// 等口径完全共享，不存在两套标准。
	type overviewSource struct {
		id          string
		parseStatus string
		createdAt   time.Time
		meta        invoiceMetadata
		hasMeta     bool
	}
	var sources []overviewSource

	if s.db != nil && s.db.Dialector != nil && s.db.Dialector.Name() == "postgres" {
		rows, err := loadInvoiceOverviewSlimPostgres(ctx, s.db, kbID, tenantID)
		if err != nil {
			return nil, fmt.Errorf("invoice overview slim: %w", err)
		}
		sources = make([]overviewSource, 0, len(rows))
		for _, r := range rows {
			sources = append(sources, overviewSource{
				id:          r.ID,
				parseStatus: r.ParseStatus,
				createdAt:   r.CreatedAt,
				meta:        invoiceMetadataFromSlim(r),
				hasMeta:     true,
			})
		}
	} else {
		page := 1
		const batch = 1000
		for {
			p := &types.Pagination{Page: page, PageSize: batch}
			knowledges, _, err := s.repo.ListPagedKnowledgeByKnowledgeBaseID(ctx, tenantID, kbID, p, types.KnowledgeListFilter{
				SkipTotalCount:  true,
				OmitDescription: true,
			})
			if err != nil {
				return nil, fmt.Errorf("list knowledge for invoice overview: %w", err)
			}
			if len(knowledges) == 0 {
				break
			}
			for _, k := range knowledges {
				if k == nil {
					continue
				}
				src := overviewSource{id: k.ID, parseStatus: k.ParseStatus, createdAt: k.CreatedAt}
				if len(k.CustomMetadata) > 0 {
					var meta invoiceMetadata
					if err := json.Unmarshal(k.CustomMetadata, &meta); err == nil {
						src.meta = meta
						src.hasMeta = true
					}
				}
				sources = append(sources, src)
			}
			if len(knowledges) < batch {
				break
			}
			page++
		}
	}

	for _, src := range sources {
		// 文件级解析失败计数：与 FleetOverviewStats 口径一致（parse_status=failed）。
		// 解析失败文件无论是否打标 kind=invoice，都算「已上传文件」，计入 file_count。
		if src.parseStatus == "failed" {
			parseFailedFiles++
			fileCount++
		}
		if !src.hasMeta {
			continue
		}
		meta := src.meta
		// 文件级提取失败数：供「历史记录」KPI 卡片副标题显示「N 份提取失败」。
		// 必须按**文件**计数（不是按发票记录），否则 0 张票的失败文件永远统计不到 ——
		// 恰恰是限流批量失败时最需要被看见的那一类。
		if strings.TrimSpace(meta.ExtractStatus) == "failed" {
			extractFailedFiles++
		}
		if meta.Kind != "invoice" {
			continue
		}
		// 已打标 invoice 的文件计入已上传文件数（解析失败文件在上面已计，避免重复）
		if src.parseStatus != "failed" {
			fileCount++
		}
		// 概览 KPI 与列表同口径（第 23 轮 issue 1）：提取尚未产生结论的文件
		// 不计入分类卡片张数。否则会出现「卡片显示 3 张能耗发票、点进去只有 1 行」
		// —— 多出来的两张正是解析中/待提取的占位记录。
		if extractionShouldHide(src.parseStatus, meta.ExtractStatus, len(meta.Invoices)) &&
			meta.AutoDeletedCount == 0 {
				continue
			}
			for _, inv := range meta.Invoices {
				if invoiceExtractionItemBlank(inv) {
					continue
				}
				items := make([]types.InvoiceExtractionItemItems, 0, len(inv.Items))
				for _, it := range inv.Items {
					items = append(items, types.InvoiceExtractionItemItems{
						Name:      it.Name,
						Spec:      invoiceItemSpec(it),
						Unit:      it.Unit,
						Qty:       it.Qty,
						Price:     it.Price,
						Amount:    it.Amount,
						TaxRate:   it.TaxRate,
						TaxAmount: it.TaxAmt,
						Extra:     it.Extra,
					})
				}
				// 与 ListInvoiceRecords 同一条权威链（invoice_category > fleet_cert_type
				// > 票内 category，取第一个命中启用分类名的值），否则改名后概览卡按旧名
				// 聚合、与列表口径分叉。
				cat, _ := resolveInvoiceCategory(meta, inv, enabledCats)
				records = append(records, types.InvoiceRecord{
					InvoiceNo:     inv.InvoiceNo,
					InvoiceDate:   inv.InvoiceDate,
					InvoiceType:   inv.InvoiceType,
					TotalAmount:   inv.TotalAmount,
					Amount:        inv.Amount,
					Tax:           inv.Tax,
					TaxRate:       inv.TaxRate,
					SellerName:    inv.SellerName,
					BuyerName:     inv.BuyerName,
					Issuer:        inv.Issuer,
					Remark:        inv.Remark,
					Category:      cat,
					Items:         items,
					VoidFlag:      inv.VoidFlag,
					Page:          inv.Page,
					// 第 117-B12 轮：所属期随行透传
					AccountingPeriod:       inv.AccountingPeriod,
					AccountingPeriodLocked: inv.AccountingPeriodLocked,
					KnowledgeID:   src.id,
					ExtractStatus: meta.ExtractStatus,
					ExtractError:  meta.ExtractError,
					CreatedAt:     src.createdAt,
				})
			}
	}

	// 按发票号去重（保留 created_at 最新），与列表口径一致
	records = dedupInvoiceRecords(records)

	stats := &types.InvoiceOverviewStats{
		ByInvoiceType: []types.InvoiceTypeStat{},
		ByCategory:    []types.InvoiceCategoryStat{},
	}
	stats.Total = len(records)
	stats.FileCount = fileCount
	stats.ParseFailed = parseFailedFiles
	stats.ExtractFailedFiles = extractFailedFiles

	// 当前月（基于开票日期 YYYY-MM-DD 或 YYYYMMDD）
	now := time.Now()
	monthPrefix := now.Format("2006-01") // YYYY-MM
	monthPrefixCompact := now.Format("200601")

	typeByMap := map[string]*types.InvoiceTypeStat{}
	for _, r := range records {
		if r.ExtractStatus == "failed" {
			stats.ExtractFailed++
		}
		if r.TotalAmount != nil {
			stats.SumTotal += *r.TotalAmount
		}
		// 本月看板：开票日期命中当前年月（兼容带横线与不带横线格式）
		date := strings.TrimSpace(r.InvoiceDate)
		if date != "" && (strings.HasPrefix(date, monthPrefix) || strings.HasPrefix(strings.ReplaceAll(date, "-", ""), monthPrefixCompact)) {
			stats.CurrentMonth.Count++
			if r.TotalAmount != nil {
				stats.CurrentMonth.SumTotal += *r.TotalAmount
			}
		}
		// 按发票类型分组
		typ := strings.TrimSpace(r.InvoiceType)
		if typ == "" {
			typ = "未分类"
		}
		// 其它票据桶：除专用发票/普通发票外的全部（含未分类/未知值）统一归入"其它票据"
		if typ != "专用发票" && typ != "普通发票" {
			typ = "其它票据"
		}
		t := typeByMap[typ]
		if t == nil {
			t = &types.InvoiceTypeStat{InvoiceType: typ}
			typeByMap[typ] = t
		}
		t.Count++
		if r.TotalAmount != nil {
			t.SumTotal += *r.TotalAmount
		}
	}
	for _, t := range typeByMap {
		stats.ByInvoiceType = append(stats.ByInvoiceType, *t)
	}
	// 按用户定义分类（category）分组：category 为空/空白归「未分类」；
	// 分类卡由前端按 categories(scope=invoice) enabled 列表动态渲染，计数精确匹配分类名。
	catByMap := map[string]*types.InvoiceCategoryStat{}
	for _, r := range records {
		cat := strings.TrimSpace(r.Category)
		if cat == "" {
			cat = "未分类"
		}
		t := catByMap[cat]
		if t == nil {
			t = &types.InvoiceCategoryStat{Category: cat}
			catByMap[cat] = t
		}
		t.Count++
		if r.TotalAmount != nil {
			t.SumTotal += *r.TotalAmount
		}
	}
	for _, t := range catByMap {
		stats.ByCategory = append(stats.ByCategory, *t)
	}
	// 分类桶按张数降序，稳定排序
	sort.Slice(stats.ByCategory, func(i, j int) bool {
		if stats.ByCategory[i].Count != stats.ByCategory[j].Count {
			return stats.ByCategory[i].Count > stats.ByCategory[j].Count
		}
		return stats.ByCategory[i].Category < stats.ByCategory[j].Category
	})
	// 保证专票/普票/其它票据三桶固定出现（空桶补 0），前端类型卡稳定展示
	seenType := map[string]bool{}
	for _, t := range stats.ByInvoiceType {
		seenType[t.InvoiceType] = true
	}
	for _, name := range []string{"专用发票", "普通发票", "其它票据"} {
		if !seenType[name] {
			stats.ByInvoiceType = append(stats.ByInvoiceType, types.InvoiceTypeStat{InvoiceType: name})
		}
	}
	// 按张数降序，稳定排序
	sort.Slice(stats.ByInvoiceType, func(i, j int) bool {
		return stats.ByInvoiceType[i].Count > stats.ByInvoiceType[j].Count
	})
	return stats, nil
}

// ListInvoiceTaxRates 返回该知识库下所有发票出现过的去重税率（含多档明细），
// 用于前端税率筛选下拉自动加载。税率为金额最大项税率 + 全部明细档位的并集。
func (s *BusinessExtractService) ListInvoiceTaxRates(ctx context.Context, kbID string) ([]types.InvoiceTaxRateCount, error) {
	tenantID, _ := ctx.Value(types.TenantIDContextKey).(uint64)
	page := 1
	batch := 100
	seen := map[float64]int{} // 税率 -> 出现次数
	norm := func(v *float64) {
		if v == nil {
			return
		}
		key := math.Round(*v*1e9) / 1e9
		seen[key]++
	}
	for {
		p := &types.Pagination{Page: page, PageSize: batch}
		knowledges, _, err := s.repo.ListPagedKnowledgeByKnowledgeBaseID(ctx, tenantID, kbID, p, types.KnowledgeListFilter{})
		if err != nil {
			return nil, fmt.Errorf("list knowledge for tax rates: %w", err)
		}
		for _, k := range knowledges {
			if k == nil {
				continue
			}
			var meta invoiceMetadata
			if err := json.Unmarshal(k.CustomMetadata, &meta); err != nil || meta.Kind != "invoice" {
				continue
			}
			for _, inv := range meta.Invoices {
				norm(inv.TaxRate)
				for _, it := range inv.Items {
					norm(it.TaxRate)
				}
			}
		}
		if len(knowledges) < batch {
			break
		}
		page++
	}
	rates := make([]types.InvoiceTaxRateCount, 0, len(seen))
	for rate, cnt := range seen {
		rates = append(rates, types.InvoiceTaxRateCount{TaxRate: rate, Count: cnt})
	}
	sort.Slice(rates, func(i, j int) bool { return rates[i].TaxRate < rates[j].TaxRate })
	return rates, nil
}

// invoiceItemSpec 取明细行规格型号：显式字段优先，历史数据兜底 Extra 桶
// （模型在 Spec 显式字段落地前输出过 spec 键，被收集进 Extra）。
func invoiceItemSpec(it InvoiceExtractionLine) string {
	if it.Spec != "" {
		return it.Spec
	}
	if it.Extra != nil {
		if v, ok := it.Extra["spec"].(string); ok {
			return v
		}
	}
	return ""
}
