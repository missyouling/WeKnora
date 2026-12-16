package handler

import (
	"context"
	stderrors "errors"
	"fmt"
	"net/http"
	"sort"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/Tencent/WeKnora/internal/errors"
	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
)

// 第 98 轮：发票管理「动态自定义卡片 + 胶囊分组」的持久化与 CRUD。
//
// 为什么复用 `fleet_cert_groups` 而不是新建表：
//   · 卡片 = 一组分类的显示容器，语义与「证照分组」完全一致（名称 + 排序 + 内置标记）；
//   · `fleet_categories.group_id` 已经存在并被 FleetCertPanel 的分组胶囊消费，
//     给发票分类填上 group_id 后，设置抽屉的「一卡一设 + 胶囊分组」零新增渲染逻辑；
//   · 卡片删除的引用校验可直接复用 `countFleetCategoryRefs`（与分类删除同口径），
//     避免两套「有没有数据」的判断得出不同结论。
//
// 映射关系（页面 ↔ 数据）：
//   页面卡片          → fleet_cert_groups(parent_scope='invoice') 一行
//   卡片下的方块标签  → fleet_categories(scope='invoice', group_id=卡片 id) 一行
//
// 历史记录是唯一例外：它是「已上传文件台账」，字段配置挂在 scope=invoice-history 上，
// 因此只作为一个**内置展示卡**存在（builtin=true，禁止改名/删除），没有分类行。

// InvoiceCardParentScope 发票卡片的 group parent_scope。
const InvoiceCardParentScope = "invoice"

// 四张内置卡片的稳定 id。用固定 id 而不是随机 uuid：
// 迁移与 seed 幂等、前端 fallback 也能按 id 对齐（不依赖中文名）。
const (
	InvoiceCardEnergyID  = "invoice-card-energy"
	InvoiceCardTollID    = "invoice-card-toll"
	InvoiceCardMiscID    = "invoice-card-misc"
	InvoiceCardHistoryID = "invoice-card-history"
)

// InvoiceCardHistoryName 历史记录卡片名（内置、不可改名/删除）。
const InvoiceCardHistoryName = "历史记录"

// invoiceBuiltinCardSpec 一张内置卡片的静态定义（迁移与兜底共用）。
type invoiceBuiltinCardSpec struct {
	ID        string
	Name      string
	SortOrder int
	// CategoryNames 归属该卡片的分类名（顺序即方块标签顺序）。
	// 历史记录为空 —— 它没有分类行。
	CategoryNames []string
}

// invoiceBuiltinCards 三张业务卡 + 一张系统卡，顺序即页面顺序。
//
// 分类名与 `invoiceSubTabs.ts` 的 ENERGY_SUB_TABS / MISC_SUB_TABS 逐字一致：
// 分类名是记录归属的唯一键，漂移会让迁移后的票据从所有标签里消失。
func invoiceBuiltinCards() []invoiceBuiltinCardSpec {
	return []invoiceBuiltinCardSpec{
		{
			ID: InvoiceCardEnergyID, Name: InvoiceCatEnergy, SortOrder: 10,
			CategoryNames: []string{InvoiceSubElectricity, InvoiceSubWater, InvoiceSubGas, InvoiceSubOil},
		},
		{
			ID: InvoiceCardTollID, Name: InvoiceCatToll, SortOrder: 20,
			CategoryNames: []string{InvoiceCatToll},
		},
		{
			ID: InvoiceCardMiscID, Name: InvoiceCatMisc, SortOrder: 30,
			// 第 117-B11 轮：补 电话费（字典 5 个子分类）
			CategoryNames: []string{InvoiceSubOffice, InvoiceSubExpress, InvoiceSubReceipt, InvoiceSubPhone, InvoiceSubOtherInvoice},
		},
		{
			ID: InvoiceCardHistoryID, Name: InvoiceCardHistoryName, SortOrder: 40,
			CategoryNames: nil,
		},
	}
}

// invoiceCardCategoryDTO 卡片下的一个胶囊分组（= 一个真实分类）。
type invoiceCardCategoryDTO struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	SortOrder  int    `json:"sort_order"`
	FieldCount int    `json:"field_count"`
	// RecordCount 该分类名下的记录数（删除守卫与页面提示同源）。
	RecordCount int `json:"record_count"`
}

// invoiceCardDTO 页面卡片模型。
type invoiceCardDTO struct {
	ID         string                   `json:"id"`
	Name       string                   `json:"name"`
	Builtin    bool                     `json:"builtin"`
	SortOrder  int                      `json:"sort_order"`
	System     bool                     `json:"system"`
	Categories []invoiceCardCategoryDTO `json:"categories"`
}

// invoiceCardMetaKey 卡片排序/内置标记的锚点表。
//
// 复用 fleet_cert_groups 的既有列，不新增表：
//   · builtin 列区分内置卡（不可改名/删除）与自定义卡；
//   · parent_scope 固定 invoice，与车队车辆/司机分组物理隔离。
const invoiceCardGroupIDPrefix = "invoice-card-"

// DaMigrateInvoiceCards98 幂等迁移：建立四张内置卡片并把存量分类挂到对应卡片。
//
// 为什么必须幂等：每次进程启动都会跑一次；分类可能被用户改名（builtin_key 仍在），
// 因此**只按 builtin_key 或分类名匹配**，绝不按 group_id 覆盖用户已经手工调整过的归属。
func (h *FleetHandler) DaMigrateInvoiceCards98(ctx context.Context) error {
	specs := invoiceBuiltinCards()
	now := timeNowUTC()
	for _, s := range specs {
		var cnt int64
		// 第 102 轮：内置业务卡已允许用户删除（需求：除历史记录外均可删）。
		// 这里必须用 Unscoped 统计**含软删**的行 —— 否则每次启动都会尝试重建
		// 已被删除的内置卡（主键冲突 → 每次启动刷一条 warn 日志），
		// 语义上也等于「用户删了、平台又偷偷建回来」。
		if err := h.db.WithContext(ctx).Unscoped().Model(&types.FleetCertGroup{}).
			Where("id = ?", s.ID).Count(&cnt).Error; err != nil {
			return err
		}
		if cnt == 0 {
			grp := types.FleetCertGroup{
				ID: s.ID, TenantID: 0, ParentScope: InvoiceCardParentScope,
				Name: s.Name, SortOrder: s.SortOrder, Builtin: true,
				CreatedAt: now, UpdatedAt: now,
			}
			if err := h.db.WithContext(ctx).Create(&grp).Error; err != nil {
				// 并发启动时可能撞主键：忽略，后续按已存在处理
				logger.Warnf(ctx, "seed invoice card %s failed: %v", s.ID, err)
			}
		}
		// 分类归属：只在 group_id 为空时写入 —— 用户手工挪过组的分类保持原样。
		for _, name := range s.CategoryNames {
			h.db.WithContext(ctx).Model(&types.FleetCategory{}).
				Where("tenant_id = 0 AND scope = ? AND name = ? AND (group_id IS NULL OR group_id = '') AND deleted_at IS NULL",
					"invoice", name).
				Update("group_id", s.ID)
		}
	}
	// 反向清理：分类名与某张卡片同名、但不在该卡片的胶囊清单里（如遗留的「能耗发票」
	// 分类被挂进「其它票据」卡）。这类行会让页面多出一个与卡片同名的方块标签，
	// 语义无法解释；把 group_id 清空即可让它从所有卡片中消失（记录本身不动）。
	cardNameToSpec := map[string]invoiceBuiltinCardSpec{}
	for _, s := range specs {
		cardNameToSpec[s.Name] = s
	}
	var sameName []types.FleetCategory
	if err := h.db.WithContext(ctx).
		Where("tenant_id = 0 AND scope = ? AND deleted_at IS NULL", "invoice").
		Find(&sameName).Error; err == nil {
		for i := range sameName {
			name := strings.TrimSpace(sameName[i].Name)
			spec, ok := cardNameToSpec[name]
			if !ok || sameName[i].GroupID == "" {
				continue
			}
			own := false
			for _, n := range spec.CategoryNames {
				if n == name {
					own = true
					break
				}
			}
			if own {
				continue
			}
			h.db.WithContext(ctx).Model(&types.FleetCategory{}).
				Where("id = ?", sameName[i].ID).Update("group_id", "")
			logger.Infof(ctx, "invoice cards migrate98: detach legacy category %q (id=%s) from card %q",
				name, sameName[i].ID, spec.Name)
		}
	}
	// 兜底：不属于任何内置卡、也不是用户自建卡分类的存量分类（如早期自定义分类），
	// 挂到「其它票据」卡，避免它们在页面上彻底消失（页面按卡片分组渲染方块标签）。
	//
	// 例外：名字等于某张卡片名的分类（如遗留的「能耗发票」分类）不挂 ——
	// 它会在「其它票据」下多出一个与卡片同名的方块标签，语义上完全无法解释。
	var orphans []types.FleetCategory
	if err := h.db.WithContext(ctx).
		Where("tenant_id = 0 AND scope = ? AND (group_id IS NULL OR group_id = '') AND deleted_at IS NULL", "invoice").
		Find(&orphans).Error; err == nil {
		cardNames := map[string]bool{}
		for _, s := range specs {
			cardNames[s.Name] = true
		}
		for i := range orphans {
			if cardNames[strings.TrimSpace(orphans[i].Name)] {
				continue
			}
			h.db.WithContext(ctx).Model(&types.FleetCategory{}).
				Where("id = ?", orphans[i].ID).Update("group_id", InvoiceCardMiscID)
		}
	}
	return nil
}

// invoiceCardRows 读取全部卡片（内置在前、按 sort_order 升序）。
func (h *FleetHandler) invoiceCardRows(ctx context.Context) ([]types.FleetCertGroup, error) {
	var rows []types.FleetCertGroup
	err := h.db.WithContext(ctx).
		Where("tenant_id = 0 AND parent_scope = ? AND deleted_at IS NULL", InvoiceCardParentScope).
		Order("sort_order ASC, created_at ASC").
		Find(&rows).Error
	return rows, err
}

// buildInvoiceCardDTOs 把分组行 + 分类行组装成页面模型。
//
// 只列出「至少有一个启用分类」的自定义卡：用户把卡片下唯一分类删掉后，
// 卡片本身也应从页面消失（否则点进去是一张空表）。
// 内置卡永远保留 —— 它们对应固定业务语义（能耗/通行费/其它/历史）。
func (h *FleetHandler) buildInvoiceCardDTOs(ctx context.Context, groups []types.FleetCertGroup) []invoiceCardDTO {
	var cats []types.FleetCategory
	if err := h.db.WithContext(ctx).
		Where("tenant_id = 0 AND scope = ? AND deleted_at IS NULL", "invoice").
		Order("sort_order ASC, created_at ASC").
		Find(&cats).Error; err != nil {
		logger.Warnf(ctx, "list invoice categories for cards failed: %v", err)
		cats = nil
	}
	byGroup := map[string][]types.FleetCategory{}
	for _, c := range cats {
		byGroup[c.GroupID] = append(byGroup[c.GroupID], c)
	}
	// 同名分类去重：同一张卡片下只保留**第一条**同名分类（sort_order 最小）。
	//
	// 为什么必须去重：历史版本每次保存都新建一条分类行（而非更新），
	// 真机上出现过同一张能耗卡下 4 条「电费发票」。页面按分类名渲染方块标签，
	// 重复项会变成 4 个一模一样的标签，点击任意一个都只能看到同一批记录。
	// 保留第一条 = 保留用户在设置里最先配置、且记录数统计所用的那一份。
	for gid, list := range byGroup {
		seen := map[string]bool{}
		uniq := make([]types.FleetCategory, 0, len(list))
		for _, c := range list {
			n := strings.TrimSpace(c.Name)
			if n == "" || seen[n] {
				continue
			}
			seen[n] = true
			uniq = append(uniq, c)
		}
		byGroup[gid] = uniq
	}
	out := make([]invoiceCardDTO, 0, len(groups))
	for _, g := range groups {
		system := g.ID == InvoiceCardHistoryID
		list := byGroup[g.ID]
		dto := invoiceCardDTO{
			ID: g.ID, Name: g.Name, Builtin: g.Builtin || system,
			SortOrder: g.SortOrder, System: system,
			Categories: make([]invoiceCardCategoryDTO, 0, len(list)),
		}
		for _, c := range list {
			if !c.Enabled {
				continue
			}
			dto.Categories = append(dto.Categories, invoiceCardCategoryDTO{
				ID: c.ID, Name: c.Name, SortOrder: c.SortOrder,
				FieldCount: len(c.Subs),
			})
		}
		// 自定义卡没有分类时视为已废弃，不返回（内置卡例外）
		if !dto.Builtin && len(dto.Categories) == 0 {
			continue
		}
		out = append(out, dto)
	}
	// 记录数单独统计：只在列表接口需要，且 countFleetCategoryRefs 是逐条 JSON 解析，
	// 分类多时较慢 —— 这里一次性算完，避免前端为每张卡各发一次请求。
	//
	// 第 105 轮：改为**一次扫描 + 内存归并**（invoiceCategoryRefCounts）。
	// 旧实现对每个分类各做一次 `CAST(custom_metadata AS TEXT) LIKE '%名%'` 全表扫描
	// + 全量反序列化，9 个分类实测 53 秒，页面一直停在骨架屏（真机事故）。
	refCounts := h.invoiceCategoryRefCounts(ctx)
	for i := range out {
		for j := range out[i].Categories {
			out[i].Categories[j].RecordCount = refCounts[strings.TrimSpace(out[i].Categories[j].Name)]
		}
	}
	sort.SliceStable(out, func(a, b int) bool { return out[a].SortOrder < out[b].SortOrder })
	// 第 99 轮：历史记录卡强制置末。
	//
	// 它是「已上传文件台账」，语义上不属于业务分类，永远排在卡片栏最后一位
	// （产品定版：`[...业务卡片, 新增业务卡片, 历史记录]`）。
	// 只靠 sort_order 不足以保证：新建卡的 sort_order 由历史版本写成 max+1、
	// 或用户手工调整过顺序时，历史记录都会被挤到中间（真机：体检发票在最右，
	// 历史记录跑到第 4 位之前）。因此排序后再显式移到末尾一次。
	out = moveHistoryCardLast(out)
	return out
}

// moveHistoryCardLast 把历史记录卡移到切片末尾（不存在时原样返回）。
func moveHistoryCardLast(cards []invoiceCardDTO) []invoiceCardDTO {
	idx := -1
	for i := range cards {
		if cards[i].ID == InvoiceCardHistoryID {
			idx = i
			break
		}
	}
	if idx < 0 || idx == len(cards)-1 {
		return cards
	}
	hist := cards[idx]
	out := make([]invoiceCardDTO, 0, len(cards))
	out = append(out, cards[:idx]...)
	out = append(out, cards[idx+1:]...)
	return append(out, hist)
}

// ListInvoiceCards 发票卡片列表（含每张卡的胶囊分组与记录数）。
func (h *FleetHandler) ListInvoiceCards(c *gin.Context) {
	ctx := c.Request.Context()
	groups, err := h.invoiceCardRows(ctx)
	if err != nil {
		logger.Errorf(ctx, "list invoice cards failed: %v", err)
		c.Error(errors.NewInternalServerError("list invoice cards failed"))
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": h.buildInvoiceCardDTOs(ctx, groups)})
}

// invoiceCardNameTaken 卡片重名判定（同一 parent_scope 内不允许同名）。
func (h *FleetHandler) invoiceCardNameTaken(ctx context.Context, name, exceptID string) bool {
	q := h.db.WithContext(ctx).Model(&types.FleetCertGroup{}).
		Where("tenant_id = 0 AND parent_scope = ? AND name = ? AND deleted_at IS NULL", InvoiceCardParentScope, name)
	if exceptID != "" {
		q = q.Where("id <> ?", exceptID)
	}
	var cnt int64
	return q.Count(&cnt).Error == nil && cnt > 0
}

// CreateInvoiceCard 新增自定义卡片，并同步创建 1 个同名初始胶囊分组。
//
// 为什么必须同时建分类：卡片的方块标签来自分类行，只建卡片会让新卡片
// 「有卡无标签」，点进去是空表 —— 用户会以为创建失败。
func (h *FleetHandler) CreateInvoiceCard(c *gin.Context) {
	ctx := c.Request.Context()
	var req struct {
		Name string `json:"name"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.Error(errors.NewBadRequestError("invalid request body: " + err.Error()))
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		c.Error(errors.NewBadRequestError("卡片名称不能为空"))
		return
	}
	if len([]rune(name)) > 20 {
		c.Error(errors.NewBadRequestError("卡片名称不能超过 20 个字"))
		return
	}
	if h.invoiceCardNameTaken(ctx, name, "") {
		c.Error(errors.NewConflictError("已存在同名卡片"))
		return
	}
	// 与分类重名会让「卡片名 == 分类名」的推断（上传落库、反查卡片）产生歧义
	var dupCat int64
	h.db.WithContext(ctx).Model(&types.FleetCategory{}).
		Where("tenant_id = 0 AND scope = ? AND name = ? AND deleted_at IS NULL", "invoice", name).
		Count(&dupCat)
	if dupCat > 0 {
		c.Error(errors.NewConflictError("已存在同名分类，请换一个名称"))
		return
	}
	if _, err := h.createInvoiceCardWithCategory(ctx, name); err != nil {
		logger.Errorf(ctx, "create invoice card failed: %v", err)
		c.Error(errors.NewInternalServerError("create invoice card failed: " + err.Error()))
		return
	}
	groups, _ := h.invoiceCardRows(ctx)
	c.JSON(http.StatusOK, gin.H{"success": true, "data": h.buildInvoiceCardDTOs(ctx, groups)})
}

// createInvoiceCardWithCategory 建卡 + 建同名初始分类（同事务），返回卡片分组 id。
//
// 两个业务约束（第 99 轮）：
//  1. **初始字段为空**：用户要求「新建卡片默认字段为 []，完全自主配置」。
//     旧实现塞了 invoiceDefaultStandardSubs（17 个预设字段），新卡片一建出来就带着
//     一堆用户没选过的列，与「自主配置」直接冲突。
//  2. **排在历史记录之前**：sort_order 取「历史记录卡的 sort_order」而不是 max+1 ——
//     否则新卡永远排到历史记录后面（真机：体检发票出现在最右侧，历史记录被挤到中间）。
func (h *FleetHandler) createInvoiceCardWithCategory(ctx context.Context, name string) (string, error) {
	now := timeNowUTC()
	// 历史记录卡的排序位：新卡必须插在它前面，留 1 的间隔避免并列
	var histOrder int
	if err := h.db.WithContext(ctx).Model(&types.FleetCertGroup{}).
		Where("id = ? AND deleted_at IS NULL", InvoiceCardHistoryID).
		Select("COALESCE(sort_order, 0)").Scan(&histOrder).Error; err != nil {
		histOrder = 0
	}
	sortOrder := histOrder
	if sortOrder <= 0 {
		// 历史记录卡尚未迁移（首次启动前）：退化为「当前最大值 + 10」
		var maxOrder int
		h.db.WithContext(ctx).Model(&types.FleetCertGroup{}).
			Where("tenant_id = 0 AND parent_scope = ? AND deleted_at IS NULL", InvoiceCardParentScope).
			Select("COALESCE(MAX(sort_order), 0)").Scan(&maxOrder)
		sortOrder = maxOrder + 10
	} else {
		// 插在历史记录之前：取「历史记录前一张卡」与历史记录的中点；
		// 没有前一张卡时直接用 histOrder-1。
		var prevOrder int
		h.db.WithContext(ctx).Model(&types.FleetCertGroup{}).
			Where("tenant_id = 0 AND parent_scope = ? AND deleted_at IS NULL AND id <> ? AND sort_order < ?",
				InvoiceCardParentScope, InvoiceCardHistoryID, histOrder).
			Select("COALESCE(MAX(sort_order), 0)").Scan(&prevOrder)
		if prevOrder > 0 && histOrder-prevOrder > 1 {
			sortOrder = (prevOrder + histOrder) / 2
		} else if histOrder > 1 {
			sortOrder = histOrder - 1
		}
	}
	groupID := invoiceCardGroupIDPrefix + strings.ReplaceAll(uuid.New().String(), "-", "")[:12]
	grp := types.FleetCertGroup{
		ID: groupID, TenantID: 0, ParentScope: InvoiceCardParentScope,
		Name: name, SortOrder: sortOrder, Builtin: false,
		CreatedAt: now, UpdatedAt: now,
	}
	cat := types.FleetCategory{
		ID: uuid.NewString(), TenantID: 0, Scope: "invoice", GroupID: groupID,
		Name: name, Subs: []types.FleetCategorySub{}, SortOrder: 1, Enabled: true,
		CreatedAt: now, UpdatedAt: now,
	}
	err := h.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&grp).Error; err != nil {
			return err
		}
		return tx.Create(&cat).Error
	})
	if err != nil {
		return "", err
	}
	return groupID, nil
}

// UpdateInvoiceCard 重命名卡片（第 102 轮起内置业务卡也允许改名）。
//
// 级联铁律：卡片名与它唯一的同名分类必须**同一事务**一起改，并走
// propagateCategoryRename 把存量票据的 4 个分类键改写 —— 只改卡片名会让
// 页面上标签变了、记录还挂在旧名下（列表 0 条），与 2026-10-20 的分类改名事故同源。
//
// 第 102 轮变更：需求要求「除历史记录外所有业务卡片（含能耗/通行费/其它票据）
// 均可改名与删除」。原实现对 `grp.Builtin` 直接拒绝，导致三张内置卡永久锁死。
// 内置标记（builtin）保留原有语义（前端不再渲染成「可编辑」以外的差异），
// 但**不再**作为改名/删除的门槛；唯一永久锁定的仍是历史记录卡。
func (h *FleetHandler) UpdateInvoiceCard(c *gin.Context) {
	ctx := c.Request.Context()
	id := strings.TrimSpace(c.Param("id"))
	var req struct {
		Name string `json:"name"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.Error(errors.NewBadRequestError("invalid request body: " + err.Error()))
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		c.Error(errors.NewBadRequestError("卡片名称不能为空"))
		return
	}
	if err := h.renameInvoiceCardGroup(ctx, id, name); err != nil {
		var appErr *errors.AppError
		if stderrors.As(err, &appErr) {
			c.Error(appErr)
			return
		}
		logger.Errorf(ctx, "update invoice card failed: %v", err)
		c.Error(errors.NewInternalServerError("update invoice card failed: " + err.Error()))
		return
	}
	groups, _ := h.invoiceCardRows(ctx)
	c.JSON(http.StatusOK, gin.H{"success": true, "data": h.buildInvoiceCardDTOs(ctx, groups)})
}

// renameInvoiceCardGroup 是改名核心（可单测，不依赖 gin 上下文）。
//
// 错误口径与 HTTP 状态一一对应：
//   - 卡片不存在 → 404；
//   - 历史记录卡 → 400（永久锁定）；
//   - 同名卡片 / 同名分类 / 提取规则冲突 → 409。
func (h *FleetHandler) renameInvoiceCardGroup(ctx context.Context, id, name string) error {
	id = strings.TrimSpace(id)
	name = strings.TrimSpace(name)
	if name == "" {
		return errors.NewBadRequestError("卡片名称不能为空")
	}
	var grp types.FleetCertGroup
	if err := h.db.WithContext(ctx).
		Where("id = ? AND tenant_id = 0 AND parent_scope = ? AND deleted_at IS NULL", id, InvoiceCardParentScope).
		First(&grp).Error; err != nil {
		return errors.NewNotFoundError("卡片不存在")
	}
	if grp.ID == InvoiceCardHistoryID {
		return errors.NewBadRequestError("历史记录卡片不可改名")
	}
	oldName := strings.TrimSpace(grp.Name)
	if name == oldName {
		return nil
	}
	if h.invoiceCardNameTaken(ctx, name, id) {
		return errors.NewConflictError("已存在同名卡片")
	}
	var dupCat int64
	h.db.WithContext(ctx).Model(&types.FleetCategory{}).
		Where("tenant_id = 0 AND scope = ? AND name = ? AND group_id <> ? AND deleted_at IS NULL", "invoice", name, id).
		Count(&dupCat)
	if dupCat > 0 {
		return errors.NewConflictError("已存在同名分类，请换一个名称")
	}
	now := timeNowUTC()
	err := h.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Model(&types.FleetCertGroup{}).
			Where("id = ? AND deleted_at IS NULL", id).
			Updates(map[string]any{"name": name, "updated_at": now}).Error; err != nil {
			return err
		}
		// 只改「与卡片同名的分类」：能耗卡有 4 个不同名分类，改名卡片不应连带它们。
		var sameName []types.FleetCategory
		if err := tx.WithContext(ctx).
			Where("tenant_id = 0 AND scope = ? AND group_id = ? AND name = ? AND deleted_at IS NULL", "invoice", id, oldName).
			Find(&sameName).Error; err != nil {
			return err
		}
		for i := range sameName {
			if err := tx.Model(&types.FleetCategory{}).
				Where("id = ?", sameName[i].ID).
				Updates(map[string]any{"name": name, "updated_at": now}).Error; err != nil {
				return err
			}
			if err := h.propagateCategoryRename(ctx, tx, "invoice", oldName, name); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		if stderrors.Is(err, ErrRenameCertTypeConflict) {
			return errors.NewConflictError(
				fmt.Sprintf("该知识库下已存在「%s」的提取规则配置，请先处理后再改名", name))
		}
		return err
	}
	return nil
}

// DeleteInvoiceCard 删除卡片（第 102 轮起内置业务卡也允许删除）。
//
// 守卫（与需求逐字一致）：卡片下**任一分类**存在记录即拒绝删除，且**全部**分类
// 都不删（不能删一半留一半，否则记录会指向已消失的胶囊）。
// 分类删除走同一套「软删分类 + 级联清理提取配置」实现，避免留下孤儿配置。
func (h *FleetHandler) DeleteInvoiceCard(c *gin.Context) {
	ctx := c.Request.Context()
	id := strings.TrimSpace(c.Param("id"))
	if err := h.deleteInvoiceCardGroup(ctx, id); err != nil {
		var appErr *errors.AppError
		if stderrors.As(err, &appErr) {
			c.Error(appErr)
			return
		}
		logger.Errorf(ctx, "delete invoice card failed: %v", err)
		c.Error(errors.NewInternalServerError("delete invoice card failed"))
		return
	}
	groups, _ := h.invoiceCardRows(ctx)
	c.JSON(http.StatusOK, gin.H{"success": true, "data": h.buildInvoiceCardDTOs(ctx, groups)})
}

// deleteInvoiceCardGroup 是删除核心（可单测，不依赖 gin 上下文）。
func (h *FleetHandler) deleteInvoiceCardGroup(ctx context.Context, id string) error {
	id = strings.TrimSpace(id)
	var grp types.FleetCertGroup
	if err := h.db.WithContext(ctx).
		Where("id = ? AND tenant_id = 0 AND parent_scope = ? AND deleted_at IS NULL", id, InvoiceCardParentScope).
		First(&grp).Error; err != nil {
		return errors.NewNotFoundError("卡片不存在")
	}
	if grp.ID == InvoiceCardHistoryID {
		return errors.NewBadRequestError("历史记录卡片不可删除")
	}
	var cats []types.FleetCategory
	if err := h.db.WithContext(ctx).
		Where("tenant_id = 0 AND scope = ? AND group_id = ? AND deleted_at IS NULL", "invoice", id).
		Find(&cats).Error; err != nil {
		return errors.NewInternalServerError("load card categories failed")
	}
	total := 0
	for _, cat := range cats {
		n, err := h.countFleetCategoryRefs(ctx, "invoice", cat.Name)
		if err != nil {
			logger.Errorf(ctx, "count card refs failed: %v", err)
			return errors.NewInternalServerError("check card references failed")
		}
		total += n
	}
	if total > 0 {
		return errors.NewConflictError(
			fmt.Sprintf("该卡片下仍有 %d 条记录，请先清空记录后再删除", total))
	}
	now := timeNowUTC()
	if err := h.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		for _, cat := range cats {
			if err := tx.Model(&types.FleetCategory{}).
				Where("id = ?", cat.ID).Update("deleted_at", now).Error; err != nil {
				return err
			}
			if _, err := softDeleteExtractConfigsOfCategoryTx(ctx, tx, "invoice", cat.Name, 0, true, now); err != nil {
				return err
			}
		}
		return tx.Model(&types.FleetCertGroup{}).
			Where("id = ?", id).Update("deleted_at", now).Error
	}); err != nil {
		return err
	}
	return nil
}
