package handler

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
)

// TestRound108SubEnumJSONRoundTrip 枚举配置必须经 JSONB 序列化往返不丢（= 重启不丢）。
func TestRound108SubEnumJSONRoundTrip(t *testing.T) {
	disabled := false
	sub := types.FleetCategorySub{
		Name:         "education",
		Label:        "学历",
		Enabled:      true,
		DataType:     "enum",
		EnumMultiple: true,
		EnumOptions: []types.FleetEnumOption{
			{Label: "小学"},
			{Label: "初中", Enabled: &disabled},
			{Label: "大学"},
		},
	}
	raw, err := json.Marshal(sub)
	if err != nil {
		t.Fatalf("序列化失败：%v", err)
	}
	var back types.FleetCategorySub
	if err := json.Unmarshal(raw, &back); err != nil {
		t.Fatalf("反序列化失败：%v", err)
	}
	if !back.EnumMultiple {
		t.Fatal("多选开关丢失")
	}
	if len(back.EnumOptions) != 3 {
		t.Fatalf("选项数量丢失：%d", len(back.EnumOptions))
	}
	if back.EnumOptions[1].Enabled == nil || *back.EnumOptions[1].Enabled {
		t.Fatal("显式关闭的选项必须保持 false（缺省视为启用，不能混淆）")
	}
	if back.EnumOptions[0].Enabled != nil {
		t.Fatal("缺省启用的选项不得凭空写出 enabled 字段")
	}
	if !strings.Contains(string(raw), `"enum_options"`) || !strings.Contains(string(raw), `"enum_multiple"`) {
		t.Fatalf("JSON 键名必须为 snake_case：%s", raw)
	}
}

// TestRound108SubWithoutEnumKeepsOldShape 非枚举字段的序列化形态不得变化（旧数据零污染）。
func TestRound108SubWithoutEnumKeepsOldShape(t *testing.T) {
	raw, err := json.Marshal(types.FleetCategorySub{Name: "invoice_no", Enabled: true, DataType: "text"})
	if err != nil {
		t.Fatalf("序列化失败：%v", err)
	}
	for _, banned := range []string{"enum_options", "enum_multiple"} {
		if strings.Contains(string(raw), banned) {
			t.Fatalf("非枚举字段不得出现 %s：%s", banned, raw)
		}
	}
}

// TestRound108ApplyEnumOptionsToFields 分类里的枚举配置必须注入到提取字段（只取启用项）。
func TestRound108ApplyEnumOptionsToFields(t *testing.T) {
	disabled := false
	subs := []types.FleetCategorySub{
		{
			Name:         "education",
			Label:        "学历",
			Enabled:      true,
			DataType:     "enum",
			EnumMultiple: true,
			EnumOptions: []types.FleetEnumOption{
				{Label: "小学"},
				{Label: "初中", Enabled: &disabled},
				{Label: "大学"},
			},
		},
		{Name: "invoice_no", Enabled: true, DataType: "text"},
	}
	fields := []types.ExtractFieldConfig{
		{Name: "education", Label: "学历", Type: "string", Enabled: true},
		{Name: "invoice_no", Type: "string", Enabled: true},
	}
	applyEnumOptionsToFields(fields, subs)

	if fields[0].Type != "enum" {
		t.Fatalf("字段类型必须被分类配置改成 enum，实际 %q", fields[0].Type)
	}
	if !fields[0].EnumMultiple {
		t.Fatal("多选标记未注入")
	}
	if len(fields[0].EnumOptions) != 2 || fields[0].EnumOptions[0] != "小学" || fields[0].EnumOptions[1] != "大学" {
		t.Fatalf("只应注入启用项，实际 %v", fields[0].EnumOptions)
	}
	// 非枚举字段不得被污染
	if fields[1].Type != "string" || len(fields[1].EnumOptions) != 0 {
		t.Fatalf("非枚举字段被污染：%+v", fields[1])
	}
}

// TestRound108ApplyEnumOptionsByLabel 分类里用中文标签作字段名时也要能匹配（存量分类常见）。
func TestRound108ApplyEnumOptionsByLabel(t *testing.T) {
	subs := []types.FleetCategorySub{
		{
			Name:        "education",
			Label:       "学历",
			Enabled:     true,
			DataType:    "enum",
			EnumOptions: []types.FleetEnumOption{{Label: "本科"}},
		},
	}
	fields := []types.ExtractFieldConfig{{Name: "学历", Type: "string", Enabled: true}}
	applyEnumOptionsToFields(fields, subs)
	if fields[0].Type != "enum" || len(fields[0].EnumOptions) != 1 {
		t.Fatalf("按 label 匹配失败：%+v", fields[0])
	}
}

// TestRound108ApplyEnumSkipsDisabledField 分类里禁用的枚举字段不得被强行启用。
func TestRound108ApplyEnumSkipsDisabledField(t *testing.T) {
	subs := []types.FleetCategorySub{
		{
			Name:        "education",
			Enabled:     false,
			DataType:    "enum",
			EnumOptions: []types.FleetEnumOption{{Label: "本科"}},
		},
	}
	fields := []types.ExtractFieldConfig{{Name: "education", Type: "string", Enabled: false}}
	applyEnumOptionsToFields(fields, subs)
	if fields[0].Type == "enum" {
		t.Fatal("禁用字段不得被注入枚举约束（会把用户关掉的字段又写进 Prompt）")
	}
}
