// 第 100 轮门禁：UI 偏好（抽屉宽度 / 列筛选）后端持久化的合并语义。
//
// 用户口径：「改了配置就得一直在」——换浏览器、清缓存、重启容器都不许回退。
// 后端作为权威值，必须满足：
//   ① 按 key 增量合并（改列宽不能把列勾选抹掉）；
//   ② 空串 = 删除该 key（用户点「恢复默认」）；
//   ③ 上限保护（单值 512 字符 / 总量 200 key）；
//   ④ JSON 往返（DB jsonb 列）不丢字段。
package service

import (
	"testing"

	"github.com/Tencent/WeKnora/internal/types"
	"github.com/stretchr/testify/require"
)

func TestRound100UiPrefsMergeSemantics(t *testing.T) {
	repo := &switchTenantUserRepo{users: map[string]types.User{
		"alice": {ID: "alice"},
	}}
	users := &userService{userRepo: repo}
	ctx := t.Context()

	// ① 第一次写入两个 key
	prefs, err := users.UpdateUserPreferences(ctx, "alice", types.UserPreferences{
		UiPrefs: map[string]string{
			"setting-drawer:width:能耗发票设置": "980",
			"invoice-list:columns:电费发票":  "invoiceNo,amount",
		},
	})
	require.NoError(t, err)
	require.Equal(t, "980", prefs.UiPrefs["setting-drawer:width:能耗发票设置"])
	require.Equal(t, "invoiceNo,amount", prefs.UiPrefs["invoice-list:columns:电费发票"])

	// ② 只改宽度：列勾选必须原样保留（增量合并，不是整体替换）
	prefs, err = users.UpdateUserPreferences(ctx, "alice", types.UserPreferences{
		UiPrefs: map[string]string{"setting-drawer:width:能耗发票设置": "1120"},
	})
	require.NoError(t, err)
	require.Equal(t, "1120", prefs.UiPrefs["setting-drawer:width:能耗发票设置"])
	require.Equal(t, "invoiceNo,amount", prefs.UiPrefs["invoice-list:columns:电费发票"],
		"改一个 key 不得抹掉其它 key")

	// ③ 空串 = 删除该 key
	prefs, err = users.UpdateUserPreferences(ctx, "alice", types.UserPreferences{
		UiPrefs: map[string]string{"setting-drawer:width:能耗发票设置": ""},
	})
	require.NoError(t, err)
	_, exists := prefs.UiPrefs["setting-drawer:width:能耗发票设置"]
	require.False(t, exists, "空串必须删除该 key")
	require.Equal(t, "invoiceNo,amount", prefs.UiPrefs["invoice-list:columns:电费发票"])

	// ④ 超长值 / 超长键一律拒绝（不写库、不报错）
	prefs, err = users.UpdateUserPreferences(ctx, "alice", types.UserPreferences{
		UiPrefs: map[string]string{
			"too-long-value": string(make([]byte, 600)),
			string(make([]byte, 200)): "x",
			"ok-key":                  "ok",
		},
	})
	require.NoError(t, err)
	require.Equal(t, "ok", prefs.UiPrefs["ok-key"])
	_, bad := prefs.UiPrefs["too-long-value"]
	require.False(t, bad, "超长值必须被拒绝")

	// ⑤ JSON 往返（模拟 jsonb 列读写）不丢 ui_prefs
	raw, err := prefs.Value()
	require.NoError(t, err)
	var decoded types.UserPreferences
	require.NoError(t, decoded.Scan(raw))
	require.Equal(t, "ok", decoded.UiPrefs["ok-key"])
	require.Equal(t, "invoiceNo,amount", decoded.UiPrefs["invoice-list:columns:电费发票"])

	// ⑥ nil patch 不动 ui_prefs（其它偏好块的 PATCH 不得清空 UI 偏好）
	prefs, err = users.UpdateUserPreferences(ctx, "alice", types.UserPreferences{})
	require.NoError(t, err)
	require.Equal(t, "ok", prefs.UiPrefs["ok-key"])
}
