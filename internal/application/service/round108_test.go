package service

import (
	"strings"
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
)

// TestRound108FieldsSchemaEnumSingle 单选枚举必须在 Schema 里给出可选值与单选标注。
func TestRound108FieldsSchemaEnumSingle(t *testing.T) {
	got := BuildFieldsSchema([]types.ExtractFieldConfig{
		{
			Name:        "education",
			Label:       "学历",
			Type:        "enum",
			Enabled:     true,
			EnumOptions: []string{"小学", "初中", "高中", "大学"},
		},
	})
	for _, want := range []string{
		`"type": "string"`,
		`"enum": ["小学", "初中", "高中", "大学"]`,
		`枚举(单选)，可选值：[小学, 初中, 高中, 大学]`,
	} {
		if !strings.Contains(got, want) {
			t.Fatalf("单选枚举 Schema 缺少 %q，实际：\n%s", want, got)
		}
	}
	// 多选专用描述不能串到单选项上
	if strings.Contains(got, "枚举(多选)") {
		t.Fatalf("单选字段不得出现多选标注：\n%s", got)
	}
}

// TestRound108FieldsSchemaEnumMultiple 多选枚举必须是数组 + items.enum。
func TestRound108FieldsSchemaEnumMultiple(t *testing.T) {
	got := BuildFieldsSchema([]types.ExtractFieldConfig{
		{
			Name:         "tags",
			Label:        "标签",
			Type:         "enum",
			Enabled:      true,
			EnumMultiple: true,
			EnumOptions:  []string{"高中", "大学"},
		},
	})
	for _, want := range []string{
		`"type": "array"`,
		`"items": {"type": "string", "enum": ["高中", "大学"]}`,
		`枚举(多选)，可选值：[高中, 大学]`,
	} {
		if !strings.Contains(got, want) {
			t.Fatalf("多选枚举 Schema 缺少 %q，实际：\n%s", want, got)
		}
	}
}

// TestRound108FieldsSchemaEnumWithoutOptions 未配选项时退化为普通字符串，不得吐空 enum。
func TestRound108FieldsSchemaEnumWithoutOptions(t *testing.T) {
	got := BuildFieldsSchema([]types.ExtractFieldConfig{
		{Name: "level", Type: "enum", Enabled: true},
	})
	if strings.Contains(got, `"enum"`) {
		t.Fatalf("无选项时不得输出空 enum（部分模型会直接拒收）：\n%s", got)
	}
	if !strings.Contains(got, `"type": "string"`) {
		t.Fatalf("无选项时必须退化为普通字符串：\n%s", got)
	}
}
