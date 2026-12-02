/**
 * 列显隐缓存的统一清理（第 84 轮）。
 *
 * 背景：各列表页把「用户勾选的可见列」存在 localStorage（键形如
 * `weknora-fleet-vehicle-archive-道路运输经营许可证-cols-v5`）。用户在
 * 设置抽屉里改了「默认表头 / 启用字段」并保存后，`initColumns()` 仍会
 * 先读这份旧存档 → 列表继续显示旧列，必须手动去 `[☰ 字段]` 点「重置」
 * 才能看到改动。这是「保存了却没生效」的根因。
 *
 * 口径：保存成功后由页面显式清掉**当前视图**的缓存，再按最新 subs 重建
 * 可见列。只清当前 key，不动其它分类/其它模块的偏好。
 */

/** 清掉指定列缓存键（不存在时静默）。 */
export function clearColumnCache(keys: Array<string | null | undefined>): void {
  for (const k of keys) {
    const key = String(k || '').trim()
    if (!key) continue
    try {
      localStorage.removeItem(key)
    } catch {
      /* 隐私模式下 localStorage 可能抛错，忽略即可 */
    }
  }
}

/**
 * 按前缀清掉一批列缓存（用于「一卡一设」后一次清干净同一菜单下所有卡片）。
 *
 * 只匹配以 `prefix` 开头且包含 `cols` 的键，避免误删非列缓存的偏好。
 */
export function clearColumnCacheByPrefix(prefix: string): void {
  const p = String(prefix || '').trim()
  if (!p) return
  try {
    const doomed: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (!k) continue
      if (k.startsWith(p) && k.includes('cols')) doomed.push(k)
    }
    for (const k of doomed) localStorage.removeItem(k)
  } catch {
    /* ignore */
  }
}
