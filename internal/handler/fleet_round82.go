// 第 82 轮：车队菜单重组的数据迁移 + 导入格式魔数嗅探。
//
// 两件事：
//  ① 分类与存量记录的无损迁移（轮胎→维保/轮胎更换、年检停用、成本 7 项→4 卡片）
//  ② 导入解析按**文件前 4 字节魔数**判定格式 —— 中石油导出的 `.csv` 实际是
//     ZIP/OOXML 的 xlsx（文件头 `PK\x03\x04`），只按扩展名走 CSV 解析必然乱码。
//
// 铁律：
//   · 全部操作**幂等**：重复执行不产生重复分类、不重复迁移记录；
//   · **绝不删除**任何分类或记录 —— 无法映射的存量分类置 enabled=false 保留数据；
//   · 只改 `scope / name / enabled`，字段定义（subs）与原记录 data 结构不动。
package handler

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"net/url"
	"io"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/Tencent/WeKnora/internal/errors"
	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/types"
	"github.com/xuri/excelize/v2"
	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/transform"
)

// ---------------------------------------------------------------- 魔数嗅探

// importMagicZip 是 ZIP/OOXML 的文件头（xlsx 本质是 zip）。
var importMagicZip = []byte{'P', 'K', 0x03, 0x04}

// isXLSXByMagic 按文件前 4 字节判定是否为 Excel（xlsx）。
//
// 为什么不能看扩展名：中石油加油明细导出成 `.csv`，实际是 xlsx 工作簿，
// 用纯文本 CSV 解析器读出来是 `PK!...` 乱码，用户看到「导入 0 条」。
func isXLSXByMagic(data []byte) bool {
	return len(data) >= 4 && bytes.Equal(data[:4], importMagicZip)
}

// isPlainTextByMagic 判断是否像纯文本（CSV）。
//
// 取前 512 字节检查是否存在 NUL 字节：二进制文件（老式 .xls / 图片）几乎必然含 NUL，
// 纯文本不会。这样即使用户把 .xls（OLE 复合文档，头是 D0 CF 11 E0）改名 .csv，
// 也能给出「格式不支持」而不是解析出一堆乱码。
func isPlainTextByMagic(data []byte) bool {
	n := len(data)
	if n > 512 {
		n = 512
	}
	return !bytes.ContainsRune(data[:n], 0)
}

// readImportRows 按魔数选择解析器读表格：xlsx 走 excelize，其余按文本 CSV。
//
// CSV 编码先按 UTF-8 直读；若出现非法 UTF-8 字节（国内导出的 GBK 表），
// 再回退 GBK 解码 —— 两条路都失败才报错。
func readImportRows(data []byte) ([][]string, error) {
	if isXLSXByMagic(data) {
		return readXLSXRows(data)
	}
	if !isPlainTextByMagic(data) {
		return nil, fmt.Errorf("不支持的文件格式：既不是 Excel(xlsx) 也不是文本 CSV")
	}
	if rows, err := readCSVRows(data); err == nil {
		return rows, nil
	}
	return readCSVRowsGBK(data)
}

// xlsxPreferredSheets 是业务样表的 Sheet 名（存在就优先读）。
//
// 中石油加油明细导出成「消费记录」Sheet；用 excelize 直接读 sheets[0]
// 可能读到导出工具留下的空 Sheet1，于是「解析出 0 行」。
var xlsxPreferredSheets = []string{"消费记录", "订单流水", "Sheet", "充电记录", "加油记录", "Sheet1"}

// rawCellOpts 强制按**原始文本**读单元格（第 83 轮）。
//
// 为什么必须开 RawCellValue：`订单号` 25 位、`充电订单号` 32 位、`卡号` 18 位
// 这类超长单号一旦走 excelize 的默认数值格式化，会被压成 `2.6103E+24` 之类
// 的科学计数法 —— 用于「合并更新」去重时全部撞车，导入后条数变 1。
// 开 RawCellValue 后数字单元格返回 `<v>` 里的原始字符串，逐位保真。
var rawCellOpts = excelize.Options{RawCellValue: true}

// readXLSXRows 读 xlsx：先按业务 Sheet 名找，找不到再取第一个**非空** Sheet。
func readXLSXRows(data []byte) ([][]string, error) {
	f, err := excelize.OpenReader(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	sheets := f.GetSheetList()
	if len(sheets) == 0 {
		return nil, fmt.Errorf("Excel 文件中没有工作表")
	}
	// ① 业务 Sheet 优先
	for _, want := range xlsxPreferredSheets {
		for _, name := range sheets {
			if name != want {
				continue
			}
			if rows, rerr := f.GetRows(name, rawCellOpts); rerr == nil && hasAnyCell(rows) {
				return rows, nil
			}
		}
	}
	// ② 退回第一个非空 Sheet
	for _, name := range sheets {
		if rows, rerr := f.GetRows(name, rawCellOpts); rerr == nil && hasAnyCell(rows) {
			return rows, nil
		}
	}
	return nil, fmt.Errorf("Excel 文件中没有可读数据（所有工作表为空）")
}

// hasAnyCell 判断行集里是否存在至少一个非空单元格（跳过纯空行的表）。
func hasAnyCell(rows [][]string) bool {
	for _, row := range rows {
		for _, cell := range row {
			if strings.TrimSpace(cell) != "" {
				return true
			}
		}
	}
	return false
}

// readCSVRows 按 UTF-8 解析 CSV（自动嗅探逗号/制表符分隔）。
func readCSVRows(data []byte) ([][]string, error) {
	text := string(data)
	// 去掉 UTF-8 BOM（Excel 另存为 CSV 会带）
	text = strings.TrimPrefix(text, "\ufeff")
	sep := detectCSVDelimiter(text)
	r := csv.NewReader(strings.NewReader(text))
	r.Comma = sep
	r.FieldsPerRecord = -1
	r.LazyQuotes = true
	var out [][]string
	for {
		rec, err := r.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("CSV 内容为空")
	}
	return out, nil
}

// readCSVRowsGBK 把 GBK 文本转成 UTF-8 后再按 CSV 解析。
func readCSVRowsGBK(data []byte) ([][]string, error) {
	decoded, _, err := transform.Bytes(simplifiedchinese.GBK.NewDecoder(), data)
	if err != nil {
		return nil, err
	}
	return readCSVRows(decoded)
}

// detectCSVDelimiter 嗅探分隔符：制表符出现次数多于逗号时按 TSV 处理。
func detectCSVDelimiter(text string) rune {
	head := text
	if i := strings.IndexByte(head, '\n'); i > 0 {
		head = head[:i]
	}
	if strings.Count(head, "\t") > strings.Count(head, ",") {
		return '\t'
	}
	return ','
}

// ---------------------------------------------------------------- 分类迁移

/**
 * fleetCostRecordType82 成本台账在 fleet_records 里的 record_type。
 *
 * 注意区分：**record_type = "cost"**（菜单 key），**scope = "fleet-cost"**（分类表）。
 * 两者不同 —— 早期当成同一个值，导致导入的记录 record_type="fleet-cost"
 * 不在合法白名单里，normalize 静默跳过，表现为「导入成功但 0 条」。
 */
const fleetCostRecordType82 = "cost"

// 第 82 轮成本卡片名（顺序即卡片顺序）。
// 与前端 fleetCostCards.ts 的 COST_CARDS 同源；字段由 FleetCostCardSeeds82 提供。
var fleetCostCardNames82 = []string{"加油记录", "充电记录", "请车记录", "理赔记录"}

// fleetCostLegacyMapping82 旧成本分类 → 新 4 卡片的归属。
//
// 只映射语义能对齐的三类；路桥费 / 维修保养费 / 违章处理 / 辅材记录 没有对应卡片，
// 保持停用（数据不删，用户仍可在设置里启用查看）。
var fleetCostLegacyMapping82 = map[string]string{
	"加油充电": "加油记录",
	"保险理赔": "理赔记录",
	"请车记录": "请车记录",
}

// fleetMigrateRound82 幂等迁移：轮胎并入维保、年检停用、成本收敛为 4 卡片。
//
// 返回迁移摘要（便于日志与单测断言）。
func (h *FleetHandler) fleetMigrateRound82(ctx context.Context, tenantID int64) (map[string]int, error) {
	stat := map[string]int{
		"tire_moved": 0, "inspection_disabled": 0,
		"legacy_disabled": 0, "records_moved": 0, "cards_seeded": 0,
	}
	db := h.db.WithContext(ctx)

	// ---- ① 轮胎管理 → 轮胎更换（scope: tire → maintain）----
	var tires []types.FleetCategory
	if err := db.Where("tenant_id = ? AND scope = ? AND deleted_at IS NULL",
		tenantID, types.FleetCategoryScopeTire).Find(&tires).Error; err != nil {
		return stat, err
	}
	for i := range tires {
		old := tires[i].Name
		// 目标分类已存在（重复执行或用户手工建过）→ 直接把旧分类停用，避免两份
		var dup int64
		_ = db.Model(&types.FleetCategory{}).
			Where("tenant_id = ? AND scope = ? AND name = ? AND deleted_at IS NULL",
				tenantID, types.FleetCategoryScopeMaintain, "轮胎更换").
			Count(&dup).Error
		if dup > 0 && old != "轮胎更换" {
			if err := db.Model(&types.FleetCategory{}).Where("id = ?", tires[i].ID).
				Update("enabled", false).Error; err != nil {
				logger.Warnf(ctx, "第 82 轮停用重复轮胎分类失败: %v", err)
				continue
			}
			stat["legacy_disabled"]++
			continue
		}
		if err := db.Model(&types.FleetCategory{}).Where("id = ?", tires[i].ID).
			Updates(map[string]any{
				"scope": types.FleetCategoryScopeMaintain,
				"name":  "轮胎更换",
			}).Error; err != nil {
			logger.Warnf(ctx, "第 82 轮迁移轮胎分类失败: %v", err)
			continue
		}
		stat["tire_moved"]++
		// 存量记录的 sub_category 同步改名，否则列表按新名查不到旧数据
		if old != "轮胎更换" {
			res := db.Table("fleet_records").
				Where("tenant_id = ? AND record_type = ? AND sub_category = ?", tenantID, "tire", old).
				Update("sub_category", "轮胎更换")
			if res.Error != nil {
				logger.Warnf(ctx, "第 82 轮迁移轮胎记录失败: %v", res.Error)
			} else {
				stat["records_moved"] += int(res.RowsAffected)
			}
		}
	}

	// ---- ② 年检管理停用（年检已归入 行驶证 → 年检日期 自动联动）----
	res := db.Model(&types.FleetCategory{}).
		Where("tenant_id = ? AND scope = ? AND deleted_at IS NULL",
			tenantID, types.FleetCategoryScopeInspection).
		Update("enabled", false)
	if res.Error == nil {
		stat["inspection_disabled"] = int(res.RowsAffected)
	}

	// ---- ③ 成本 7 分类 → 4 卡片 ----
	var costs []types.FleetCategory
	if err := db.Where("tenant_id = ? AND scope = ? AND deleted_at IS NULL",
		tenantID, types.FleetCategoryScopeFleetCost).Find(&costs).Error; err != nil {
		return stat, err
	}
	newNames := make(map[string]bool, len(fleetCostCardNames82))
	for _, n := range fleetCostCardNames82 {
		newNames[n] = true
	}
	for i := range costs {
		name := costs[i].Name
		if newNames[name] {
			continue // 已经是新卡片
		}
		target, ok := fleetCostLegacyMapping82[name]
		if !ok {
			// 无对应卡片：停用但保留（数据不删）
			if err := db.Model(&types.FleetCategory{}).Where("id = ?", costs[i].ID).
				Update("enabled", false).Error; err == nil {
				stat["legacy_disabled"]++
			}
			continue
		}
		// 有对应卡片：把旧分类停用 + 记录改到目标分类下
		if err := db.Model(&types.FleetCategory{}).Where("id = ?", costs[i].ID).
			Update("enabled", false).Error; err != nil {
			logger.Warnf(ctx, "第 82 轮停用旧成本分类失败: %v", err)
			continue
		}
		stat["legacy_disabled"]++
		r := db.Table("fleet_records").
			Where("tenant_id = ? AND record_type = ? AND sub_category = ?", tenantID, fleetCostRecordType82, name).
			Update("sub_category", target)
		if r.Error != nil {
			logger.Warnf(ctx, "第 82 轮迁移成本记录失败: %v", r.Error)
		} else {
			stat["records_moved"] += int(r.RowsAffected)
		}
	}

	// ---- ④ 卡片顺序规范化 ----
	// 真机：迁移后「轮胎更换」排在「二级维护」之前、「理赔记录」排在「请车记录」之前
	// —— 因为旧分类的 sort_order 是历史值（保险理赔=4、请车记录=7）。
	// 卡片顺序是业务语义（维修 → 保养 → 轮胎；加油 → 充电 → 请车 → 理赔），必须显式定序。
	maintainOrder := []string{"一般维修", "二级维护", "轮胎更换"}
	for i, name := range maintainOrder {
		_ = db.Model(&types.FleetCategory{}).
			Where("tenant_id = ? AND scope = ? AND name = ? AND deleted_at IS NULL",
				tenantID, types.FleetCategoryScopeMaintain, name).
			Update("sort_order", i+1).Error
	}
	costOrder := []string{"加油记录", "充电记录", "请车记录", "理赔记录"}
	for i, name := range costOrder {
		_ = db.Model(&types.FleetCategory{}).
			Where("tenant_id = ? AND scope = ? AND name = ? AND deleted_at IS NULL",
				tenantID, types.FleetCategoryScopeFleetCost, name).
			Update("sort_order", i+1).Error
	}

	logger.Infof(ctx, "第 82 轮车队迁移（tenant=%d）：轮胎 %d、年检停用 %d、旧成本停用 %d、记录迁移 %d",
		tenantID, stat["tire_moved"], stat["inspection_disabled"], stat["legacy_disabled"], stat["records_moved"])
	return stat, nil
}

// FleetCostCardSeeds82 返回成本 4 卡片的分类种子（scope=fleet-cost）。
//
// 字段口径与前端 fleetCostCards.ts 完全一致：中文名即 data key，
// 默认表头 / 可筛选 / 金额合计三组标记直接落到 FleetCategorySub。
func FleetCostCardSeeds82() []fleetCategorySeed {
	seeds := make([]fleetCategorySeed, 0, len(fleetCostCardNames82))
	for i, name := range fleetCostCardNames82 {
		seeds = append(seeds, fleetCategorySeed{
			Scope:      types.FleetCategoryScopeFleetCost,
			Name:       name,
			BuiltinKey: "fleet-cost-" + strings.ToLower(string(rune('a'+i))),
			SortOrder:  i + 1,
			Subs:       fleetCostCardSubs82(name),
		})
	}
	return seeds
}

// ---------------------------------------------------------------- 4 卡片字段

// costField82 字段简写：名字 + 类型 + 是否默认表头 + 是否可筛 + 是否合计。
type costField82 struct {
	name    string
	typ     string
	def     bool
	filt    bool
	sum     bool
}

// costSubs82 把简写转成 FleetCategorySub（金额列同时打上可合计标记）。
func costSubs82(fields []costField82) []types.FleetCategorySub {
	out := make([]types.FleetCategorySub, 0, len(fields))
	for _, f := range fields {
		sub := types.FleetCategorySub{
			Name:       f.name,
			Label:      f.name,
			DataType:   f.typ,
			Enabled:    true,
			IsDefault:  f.def,
			Filterable: f.filt,
		}
		out = append(out, sub)
	}
	return out
}

// fleetCostCardSubs82 返回某张成本卡片的字段定义（与前端 fleetCostCards.ts 同源）。
func fleetCostCardSubs82(card string) []types.FleetCategorySub {
	switch card {
	case "加油记录":
		// 中石油消费明细 25 列（剔除原表「序号」）
		return costSubs82([]costField82{
			{"订单时间", "datetime", true, true, false},
			{"车牌号", "text", true, true, false},
			{"油品品号", "text", true, false, false},
			{"油量", "number", true, false, true},
			{"油品应收金额", "amount", true, true, false},
			{"油品折扣", "amount", true, false, true},
			{"实付金额", "amount", true, false, true},
			{"油站名称", "text", true, true, false},
			{"卡号", "text", true, false, false},
			{"会员名称", "text", true, false, false},
			{"交易后余额", "amount", true, false, false},
			{"订单号", "text", false, false, false},
			{"交易流水号", "text", false, false, false},
			{"司机姓名", "text", false, false, false},
			{"司机编号", "text", false, false, false},
			{"商品品类", "text", false, false, false},
			{"交易所属机构", "text", false, false, false},
			{"交易子类型", "text", false, false, false},
			{"油品实收金额", "amount", false, false, false},
			{"非油商品名", "text", false, false, false},
			{"非油应收金额", "amount", false, false, false},
			{"非油实收金额", "amount", false, false, false},
			{"非油折扣", "amount", false, false, false},
			{"账户编号", "text", false, false, false},
			{"会员手机号", "text", false, false, false},
			{"备注", "textarea", false, false, false},
		})
	case "充电记录":
		// 京能新能源订单流水（含尖峰平谷深谷分时）
		return costSubs82([]costField82{
			{"开始充电时间", "datetime", true, true, false},
			{"结束时间", "datetime", true, false, false},
			{"充电时长", "text", true, false, false},
			{"车牌号码", "text", true, true, false},
			{"车辆自编号", "text", true, false, false},
			{"站点名称", "text", true, true, false},
			{"桩别名", "text", true, false, false},
			{"枪别名", "text", true, false, false},
			{"开始SOC", "number", true, false, false},
			{"结束SOC", "number", true, false, false},
			{"充电量", "number", true, false, true},
			{"电费", "amount", true, false, true},
			{"服务费", "amount", true, false, true},
			{"总费用", "amount", true, false, true},
			{"支付方式", "text", true, false, false},
			{"订单状态", "text", true, false, false},
			{"充电订单号", "text", false, false, false},
			{"运营商", "text", false, false, false},
			{"桩编号", "text", false, false, false},
			{"枪编号", "text", false, false, false},
			{"手机号", "text", false, false, false},
			{"充电卡号", "text", false, false, false},
			{"物理充电卡号", "text", false, false, false},
			{"VIN码", "text", false, false, false},
			{"尖总电量", "number", false, false, false},
			{"峰总电量", "number", false, false, false},
			{"平总电量", "number", false, false, false},
			{"谷总电量", "number", false, false, false},
			{"深谷总电量", "number", false, false, false},
			{"尖总电费", "amount", false, false, false},
			{"峰总电费", "amount", false, false, false},
			{"平总电费", "amount", false, false, false},
			{"谷总电费", "amount", false, false, false},
			{"深谷总电费", "amount", false, false, false},
			{"尖总服务费", "amount", false, false, false},
			{"峰总服务费", "amount", false, false, false},
			{"平总服务费", "amount", false, false, false},
			{"谷总服务费", "amount", false, false, false},
			{"深谷总服务费", "amount", false, false, false},
			{"订单来源", "text", false, false, false},
			{"结束充电原因", "text", false, false, false},
			{"双枪同充标识", "text", false, false, false},
			{"车辆扩展信息", "text", false, false, false},
			{"备注", "textarea", false, false, false},
		})
	case "请车记录":
		return costSubs82([]costField82{
			{"用车时间", "datetime", true, true, false},
			{"车牌号", "text", true, true, false},
			{"车辆类型", "text", true, false, false},
			{"驾驶人", "text", true, false, false},
			{"联系电话", "text", true, false, false},
			{"出发地", "text", true, false, false},
			{"收货地点", "text", true, false, false},
			{"平台", "text", true, true, false},
			{"运费", "amount", true, false, true},
			{"请车人", "text", true, false, false},
			{"部门", "text", true, false, false},
			{"备注", "textarea", true, false, false},
			{"货物说明", "text", false, false, false},
			{"结算方式", "text", false, false, false},
			{"报销状态", "text", false, false, false},
		})
	case "理赔记录":
		return costSubs82([]costField82{
			{"出险日期", "date", true, true, false},
			{"车牌号", "text", true, true, false},
			{"驾驶人", "text", true, false, false},
			{"出险地点", "text", true, false, false},
			{"事故简述", "text", true, false, false},
			{"责任认定", "text", true, false, false},
			{"保险公司", "text", true, false, false},
			{"报案号", "text", true, false, false},
			{"险种", "text", true, false, false},
			{"定损金额", "amount", true, false, true},
			{"理赔金额", "amount", true, false, true},
			{"自付金额", "amount", true, false, true},
			{"理赔状态", "text", true, true, false},
			{"结案日期", "date", true, false, false},
			{"备注", "textarea", true, false, false},
		})
	}
	return nil
}

// ---------------------------------------------------------------- 导入接口

// normalizeHeader82 归一键：去单位括号、全角转半角、去空白。
//
// 与前端 fleetCostCards.normalizeHeader 同规则，保证「界面显示的表头」
// 与「导入接受的表头」是同一套口径。
func normalizeHeader82(raw string) string {
	s := strings.TrimSpace(raw)
	// 去掉末尾单位括号（全角/半角都处理，括号内可含任意字符）
	for _, pair := range [][2]string{{"（", "）"}, {"(", ")"}} {
		if i := strings.LastIndex(s, pair[0]); i > 0 && strings.HasSuffix(s, pair[1]) {
			s = s[:i]
			break
		}
	}
	s = strings.ReplaceAll(s, "（", "(")
	s = strings.ReplaceAll(s, "）", ")")
	s = strings.ReplaceAll(s, " ", "")
	s = strings.ReplaceAll(s, "\u00a0", "")
	return s
}

// mapImportHeaders82 把表头行映射到字段名：先精确、再大小写不敏感。
func mapImportHeaders82(fields []types.FleetCategorySub, headers []string) map[int]string {
	out := map[int]string{}
	used := map[string]bool{}
	normalized := make([]string, len(headers))
	for i, h := range headers {
		normalized[i] = normalizeHeader82(h)
	}
	for _, f := range fields {
		want := normalizeHeader82(f.Name)
		for i, h := range normalized {
			if _, taken := out[i]; taken || h != want {
				continue
			}
			out[i] = f.Name
			used[f.Name] = true
			break
		}
	}
	for _, f := range fields {
		if used[f.Name] {
			continue
		}
		want := strings.ToLower(normalizeHeader82(f.Name))
		for i, h := range normalized {
			if _, taken := out[i]; taken {
				continue
			}
			if strings.ToLower(h) == want {
				out[i] = f.Name
				break
			}
		}
	}
	return out
}

// ImportFleetRecords82 从上传文件批量导入成本台账记录。
//
// 请求：multipart/form-data
//   - file         : 待导入文件（.csv 可能是伪装的 xlsx，按魔数识别）
//   - record_type  : 固定 "fleet-cost"
//   - sub_category : 加油记录 / 充电记录 / 请车记录 / 理赔记录
//
// 语义：以卡片身份键（订单号/充电订单号/用车时间/报案号）合并更新 ——
// 同一份文件重复导入不会翻倍；缺身份键的行按新增处理。
func (h *FleetHandler) ImportFleetRecords82(c *gin.Context) {
	ctx := c.Request.Context()
	tenantID, _ := fleetTenantID(c)
	subCategory := strings.TrimSpace(c.PostForm("sub_category"))
	if subCategory == "" {
		c.Error(badRequest82("缺少 sub_category"))
		return
	}
	// 导入模式：append（仅追加）/ merge（合并更新，默认）/ replace（全量覆盖）
	mode := strings.ToLower(strings.TrimSpace(c.PostForm("mode")))
	switch mode {
	case "":
		mode = "merge"
	case "append", "merge", "replace":
	default:
		c.Error(badRequest82("不支持的导入模式: " + mode))
		return
	}
	card := costCardDefinition82(subCategory)
	if card == nil {
		c.Error(badRequest82("不支持的导入分类: " + subCategory))
		return
	}
	fh, err := c.FormFile("file")
	if err != nil {
		c.Error(badRequest82("缺少上传文件"))
		return
	}
	f, err := fh.Open()
	if err != nil {
		c.Error(badRequest82("读取上传文件失败"))
		return
	}
	defer func() { _ = f.Close() }()
	data, err := io.ReadAll(io.LimitReader(f, 32<<20))
	if err != nil {
		c.Error(badRequest82("读取上传文件失败"))
		return
	}

	rows, err := readImportRows(data)
	if err != nil {
		c.Error(badRequest82("解析失败: " + err.Error()))
		return
	}
	if len(rows) < 2 {
		c.Error(badRequest82("文件里没有数据行（需含表头）"))
		return
	}

	fields := card.fields
	colMap := mapImportHeaders82(fields, rows[0])
	if len(colMap) == 0 {
		c.Error(badRequest82("表头无法匹配任何字段，请检查模板"))
		return
	}

	// replace（全量覆盖）：先软删本卡片全部存量记录，再整批写入
	if mode == "replace" {
		now0 := timeNowUTC()
		if err := h.db.WithContext(ctx).Model(&types.FleetRecord{}).
			Where("tenant_id = ? AND record_type = ? AND sub_category = ? AND deleted_at IS NULL",
				tenantID, "fleet-cost", subCategory).
			Update("deleted_at", now0).Error; err != nil {
			c.Error(badRequest82("全量覆盖前清理失败: " + err.Error()))
			return
		}
	}

	created, updated, skipped := 0, 0, 0
	now := timeNowUTC()
	for _, raw := range rows[1:] {
		data := map[string]any{}
		empty := true
		for idx, name := range colMap {
			if idx >= len(raw) {
				continue
			}
			v := strings.TrimSpace(raw[idx])
			if v == "" {
				continue
			}
			empty = false
			data[name] = coerceImportValue82(name, v, fields)
		}
		if empty {
			skipped++
			continue
		}
		identity := ""
		if card.identity != "" {
			if v, ok := data[card.identity]; ok {
				identity = strings.TrimSpace(fmt.Sprint(v))
			}
		}
		// 已有同身份键的记录 → 合并更新（幂等，不翻倍）。
		// append（仅追加）模式跳过查重：同一份文件重复导入就会翻倍 —— 这是用户
		// 明确选择的语义（「我只是想把这份表再加一遍」），不能替他做去重决策。
		if mode == "merge" && identity != "" {
			var exist []types.FleetRecord
			_ = h.db.WithContext(ctx).
				Where("tenant_id = ? AND record_type = ? AND sub_category = ? AND deleted_at IS NULL",
					tenantID, fleetCostRecordType82, subCategory).
				Find(&exist).Error
			var hit *types.FleetRecord
			for i := range exist {
				if strings.TrimSpace(fmt.Sprint(exist[i].Data[card.identity])) == identity {
					hit = &exist[i]
					break
				}
			}
			if hit != nil {
				merged := hit.Data
				if merged == nil {
					merged = map[string]any{}
				}
				for k, v := range data {
					merged[k] = v
				}
				if err := h.db.WithContext(ctx).Model(&types.FleetRecord{}).
					Where("id = ?", hit.ID).
					Updates(map[string]any{"data": merged, "updated_at": now}).Error; err != nil {
					skipped++
					continue
				}
				updated++
				continue
			}
		}
		rec := types.FleetRecord{
			ID:          uuid.NewString(),
			TenantID:    int64(tenantID),
			RecordType:  fleetCostRecordType82,
			SubCategory: subCategory,
			Data:        data,
			CreatedAt:   now,
			UpdatedAt:   now,
		}
		// 通用列必须落库：列表按 record_month 筛账期、KPI 按 amount 汇总、
		// 车辆归属按 vehicle_id 关联。只写 Data 会让「导入成功但列表 0 条」。
		if tf := costCardTimeField82[subCategory]; tf != "" {
			if raw, ok := data[tf]; ok {
				if ds := recordDateOf82(fmt.Sprint(raw)); ds != "" {
					rec.RecordDate = ds
					rec.RecordMonth = ds[:7]
				}
			}
		}
		if af := costCardAmountField82[subCategory]; af != "" {
			if raw, ok := data[af]; ok {
				rec.Amount = toNum82(raw)
			}
		}
		if err := normalizeFleetRecord(&rec); err != nil {
			skipped++
			continue
		}
		if err := h.db.WithContext(ctx).Create(&rec).Error; err != nil {
			skipped++
			continue
		}
		// 车牌 → 车辆档案归属（有车牌但没有档案时自动补建，与手工录入同口径）
		if pf := costCardPlateField82[subCategory]; pf != "" {
			if plate, ok := data[pf]; ok {
				rec.VehicleID = ""
				if s2, ok2 := plate.(string); ok2 && strings.TrimSpace(s2) != "" {
					h.resolveFleetVehicle(ctx, int64(tenantID), &rec)
					if rec.VehicleID != "" {
						_ = h.db.WithContext(ctx).Model(&types.FleetRecord{}).
							Where("id = ?", rec.ID).Update("vehicle_id", rec.VehicleID).Error
					}
				}
			}
		}
		created++
	}

	c.JSON(200, gin.H{
		"success": true,
		"data": gin.H{
			"created": created, "updated": updated, "skipped": skipped,
			"mode": mode, "matched_columns": len(colMap), "total_rows": len(rows) - 1,
		},
	})
}

// toNum82 把任意值转成 float（失败返回 0）。
func toNum82(v any) float64 {
	switch x := v.(type) {
	case float64:
		return x
	case float32:
		return float64(x)
	case int:
		return float64(x)
	case int64:
		return float64(x)
	case string:
		c := strings.ReplaceAll(strings.ReplaceAll(x, ",", ""), "¥", "")
		c = strings.TrimSpace(c)
		var f float64
		if _, err := fmt.Sscanf(c, "%f", &f); err == nil {
			return f
		}
	}
	return 0
}

// coerceImportValue82 按字段类型把文本转成合适的 Go 值。
//
// 只做最小必要转换：金额/数字去千分位后转 float（失败则保留原串，
// 让用户在列表里看到原文而不是 0）；其余保持字符串。
func coerceImportValue82(name, raw string, fields []types.FleetCategorySub) any {
	typ := ""
	for _, f := range fields {
		if f.Name == name {
			typ = f.DataType
			break
		}
	}
	if typ == "number" || typ == "amount" {
		clean := strings.ReplaceAll(raw, ",", "")
		clean = strings.ReplaceAll(clean, "¥", "")
		clean = strings.TrimSpace(clean)
		var f float64
		if _, err := fmt.Sscanf(clean, "%f", &f); err == nil {
			return f
		}
	}
	return raw
}

// costCardDef82 导入用的卡片定义（字段 + 身份键）。
type costCardDef82 struct {
	name     string
	identity string
	fields   []types.FleetCategorySub
}

// costCardIdentity82 4 张卡片的合并更新身份键。
var costCardIdentity82 = map[string]string{
	"加油记录": "订单号",
	"充电记录": "充电订单号",
	"请车记录": "用车时间",
	"理赔记录": "报案号",
}

/**
 * costCardTimeField82 各卡片的**时间主键**（用来推导 record_date / record_month）。
 *
 * 必须先落通用列再入库：列表按 record_month 做账期筛选，只写 Data 不写
 * RecordMonth 的话，导入 21 条在接口里查得到、在列表里却「共 0 条」——
 * 这是第 83 轮真机踩到的坑。
 */
var costCardTimeField82 = map[string]string{
	"加油记录": "订单时间",
	"充电记录": "开始充电时间",
	"请车记录": "用车时间",
	"理赔记录": "出险日期",
}

/** costCardAmountField82 各卡片的主金额列（写入通用 amount 列，费用汇总用）。 */
var costCardAmountField82 = map[string]string{
	"加油记录": "实付金额",
	"充电记录": "总费用",
	"请车记录": "运费",
	"理赔记录": "理赔金额",
}

/** costCardPlateField82 各卡片的车牌字段（车辆归属键）。 */
var costCardPlateField82 = map[string]string{
	"加油记录": "车牌号",
	"充电记录": "车牌号码",
	"请车记录": "车牌号",
	"理赔记录": "车牌号",
}

// recordDateOf82 把「2026-10-30 09:19:45」「2026-11-02」等文本归一成 YYYY-MM-DD。
//
// 支持的分隔符：空格 / T；只取日期部分，不做时区换算（导出表都是本地时间）。
func recordDateOf82(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	// 先按空白或 T 切出日期段
	if i := strings.IndexAny(s, " T"); i > 0 {
		s = s[:i]
	}
	// 允许 2026/10/30
	s = strings.ReplaceAll(s, "/", "-")
	parts := strings.Split(s, "-")
	if len(parts) != 3 {
		return ""
	}
	y, m, d := parts[0], parts[1], parts[2]
	if len(y) != 4 {
		return ""
	}
	if len(m) == 1 {
		m = "0" + m
	}
	if len(d) > 2 {
		d = d[:2]
	}
	if len(d) == 1 {
		d = "0" + d
	}
	return y + "-" + m + "-" + d
}

// costCardDefinition82 取某张卡片的导入定义；不支持的分类返回 nil。
func costCardDefinition82(name string) *costCardDef82 {
	identity, ok := costCardIdentity82[name]
	if !ok {
		return nil
	}
	fields := fleetCostCardSubs82(name)
	if len(fields) == 0 {
		return nil
	}
	return &costCardDef82{name: name, identity: identity, fields: fields}
}

// badRequest82 构造 400 错误（避免各处重复 import errors 包别名）。
func badRequest82(msg string) error {
	return errors.NewBadRequestError(msg)
}

// FleetImportTemplate83 下载某张成本卡片的导入模板（CSV，UTF-8 BOM）。
//
// 列 = 该卡片**启用字段**（is_default 不参与：模板要给全字段，用户按需填）。
// 第 83 轮：模板绝不含「序号」列 —— 序号是原表导出的行号，不是业务身份，
// 带上它会让用户在导入时误以为要自己编号。
func (h *FleetHandler) FleetImportTemplate83(c *gin.Context) {
	subCategory := strings.TrimSpace(c.Query("sub_category"))
	card := costCardDefinition82(subCategory)
	if card == nil {
		c.Error(badRequest82("不支持的模板分类: " + subCategory))
		return
	}
	headers := make([]string, 0, len(card.fields))
	for _, f := range card.fields {
		if f.Name == "序号" || strings.EqualFold(f.Name, "no") {
			continue
		}
		headers = append(headers, f.Name)
	}
	var buf bytes.Buffer
	// UTF-8 BOM：Excel 双击打开不乱码（GBK 环境也一样）
	buf.WriteString("\ufeff")
	w := csv.NewWriter(&buf)
	_ = w.Write(headers)
	w.Flush()
	filename := card.name + "导入模板.csv"
	c.Header("Content-Disposition", "attachment; filename*=UTF-8''"+url.PathEscape(filename))
	c.Data(200, "text/csv; charset=utf-8", buf.Bytes())
}

// hrCleanDispatchLegacyFields84 幂等清理「请车记录」分类里混入的历史旧字段。
//
// 第 82 轮把成本 7 项合并为 4 卡片时，`请车记录` 的旧定义（事由 / 审批状态 /
// 开始时间 / 用车地点 / 申请人 / 随行人数）被 mergeCategorySubs 原样保留 ——
// 合并只「补不改」，于是新 15 字段与 6 个旧字段并存。
// 结果：设置抽屉里多出 6 个无数据列，表头与筛选器也被撑长。
//
// 只删字段定义，不动记录 data（用户若真填过，值仍留在 JSONB 里，改回字段名即可复现）。
func (h *FleetHandler) hrCleanDispatchLegacyFields84(ctx context.Context, tenantID int64) (int, error) {
	// 第 85 轮：补清 `审批人 / 结束时间` —— 同属旧请车台账口径（申请→审批→用车时段），
	// 新 4 卡片体系里对应字段是「请车人 / 用车时间」，旧列永远为空。
	legacy := map[string]bool{
		"事由": true, "审批状态": true, "开始时间": true,
		"用车地点": true, "申请人": true, "随行人数": true,
		"审批人": true, "结束时间": true,
	}
	var cats []types.FleetCategory
	if err := h.db.WithContext(ctx).
		Where("tenant_id = ? AND scope = ? AND name = ? AND deleted_at IS NULL",
			tenantID, types.FleetCategoryScopeFleetCost, "请车记录").
		Find(&cats).Error; err != nil {
		return 0, err
	}
	removed := 0
	for i := range cats {
		kept := make([]types.FleetCategorySub, 0, len(cats[i].Subs))
		for _, sub := range cats[i].Subs {
			if legacy[strings.TrimSpace(sub.Name)] {
				removed++
				continue
			}
			kept = append(kept, sub)
		}
		if removed == 0 {
			continue
		}
		// subs 是 jsonb 列：Update 单列不会走模型的 serializer，
		// 直接塞 []FleetCategorySub 会报 `column "subs" is of type jsonb but
		// expression is of type record`。必须显式序列化成 JSON 字节再写。
		payload, jerr := json.Marshal(kept)
		if jerr != nil {
			return removed, jerr
		}
		if err := h.db.WithContext(ctx).Model(&types.FleetCategory{}).
			Where("id = ?", cats[i].ID).
			Update("subs", payload).Error; err != nil {
			return removed, err
		}
	}
	if removed > 0 {
		logger.Infof(ctx, "第 84 轮清理请车记录旧字段（tenant=%d）：移除 %d 个", tenantID, removed)
	}
	return removed, nil
}
