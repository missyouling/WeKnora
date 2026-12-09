package handler

import (
	"encoding/json"
	"strings"

	"github.com/Tencent/WeKnora/internal/types"
)

// 提取规则的「内置业务 Prompt」回传（第 107 轮）。
//
// 背景：设置抽屉「高级模式」里原先的「恢复默认模板」调的是前端
// `buildExtractPrompt` —— 它按「字段清单 + 逐字段正则」拼一段文本，
// 本质是**规则转储**，不是票种业务口径（例如电费票不会说「购买方为用电企业、
// 销售方为国家电网」这类判断依据）。用户点一次「恢复默认」就把出厂写好的
// 业务 Prompt 覆盖成规则列表，提取质量随之退化。
//
// 修复口径：出厂业务 Prompt 的**唯一真相源在后端**（`defaultInvoicePromptTemplate`，
// 同时被启动回填与真实提取链路使用）。前端只需要拿到它做「恢复内置默认」，
// 因此由读接口顺带回传，不在前端重复硬编码一份（两处硬编码必然漂移）。
//
// 为什么不加字段到 `types.KbExtractConfig`：
//   该结构体直接映射数据库表；加一个 `gorm:"-"` 字段虽不建列，但会让「数据模型」
//   与「接口展示」继续耦合。这里改成读出后转 map 再注入，模型保持纯净，
//   也不影响任何写入路径。

// withBuiltinPrompt 给提取规则响应注入 `builtin_prompt`（仅发票 scope 有出厂口径）。
//
// 返回可直接 JSON 序列化的 map；任何序列化异常时原样返回一个只含原结构的结果，
// 不让读接口因为「附加字段」而失败。
func withBuiltinPrompt(ec *types.KbExtractConfig, scope, certType string) any {
	if ec == nil {
		return ec
	}
	raw, err := json.Marshal(ec)
	if err != nil {
		return ec
	}
	out := map[string]any{}
	if uerr := json.Unmarshal(raw, &out); uerr != nil {
		return ec
	}
	if strings.EqualFold(strings.TrimSpace(scope), types.FleetCategoryScopeInvoice) {
		if name := strings.TrimSpace(certType); name != "" {
			out["builtin_prompt"] = defaultInvoicePromptTemplate(name)
		}
	}
	return out
}
