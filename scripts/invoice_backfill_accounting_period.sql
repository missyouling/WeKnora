-- 第 117-B12.1 轮：存量发票「所属期」（accounting_period）全分类重算回填。
--
-- 口径（与后端 DefaultAccountingPeriod 完全一致）：
--   · **全部分类统一**：所属期 = 开票日期上一月（YYYY-MM，跨年自动，如 2026-01 → 2025-12）；
--   · 开票日期为空或非 YYYY-MM-DD → 保持原样（不写所属期，绝不伪造日期）。
--
-- 幂等铁律：
--   · **已锁定**（accounting_period_locked = true）的记录一律不动（保留用户手改值）；
--   · 未锁定记录按开票日期上一月重算（覆盖旧规则写入的「非水电气=当月」值）；
--   · 只写 accounting_period 键，不修改 accounting_period_locked 与其它任何字段。
--
-- 执行方式：
--   1) 干跑：文件末尾为 ROLLBACK，先抽样核对；
--   2) 正式：sed 's/^ROLLBACK;/COMMIT;/' 后执行。
--
-- 注意：knowledge_base_id 过滤值按环境替换（VM 测试库 3919e8d5-...）。

BEGIN;

WITH targets AS (
  SELECT k.id
  FROM knowledges k
  WHERE k.deleted_at IS NULL
    AND k.knowledge_base_id = '3919e8d5-190e-4e1f-adca-77af7f117cfc'
    AND COALESCE(k.custom_metadata->>'kind', '') = 'invoice'
    AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(COALESCE(k.custom_metadata->'invoices', '[]'::jsonb)) x
      WHERE COALESCE(x->>'accounting_period_locked', '') <> 'true'
        AND COALESCE((x->>'invoice_date') ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$', false)
        AND COALESCE(x->>'accounting_period', '') <>
            to_char(to_date(substr(x->>'invoice_date', 1, 10), 'YYYY-MM-DD') - INTERVAL '1 month', 'YYYY-MM')
    )
)
UPDATE knowledges k
SET custom_metadata = jsonb_set(
  k.custom_metadata::jsonb,
  '{invoices}',
  (
    SELECT COALESCE(jsonb_agg(
      CASE
        -- 已锁定 → 原样保留（用户手改值不得覆盖）
        WHEN COALESCE(it->>'accounting_period_locked', '') = 'true' THEN it
        -- 开票日期合法 → 全分类统一按开票日期上一月重算
        WHEN COALESCE((it->>'invoice_date') ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$', false)
          THEN jsonb_set(
            it,
            '{accounting_period}',
            to_jsonb(to_char(to_date(substr(it->>'invoice_date', 1, 10), 'YYYY-MM-DD') - INTERVAL '1 month', 'YYYY-MM')),
            true
          )
        -- 开票日期缺失/非法 → 原样保留
        ELSE it
      END
    ), '[]'::jsonb)
    FROM jsonb_array_elements(COALESCE(k.custom_metadata::jsonb->'invoices', '[]'::jsonb)) it
  ),
  false
)
WHERE k.id IN (SELECT id FROM targets);

-- ===== 核对输出 =====
WITH flat AS (
  SELECT inv
  FROM knowledges k
  CROSS JOIN LATERAL jsonb_array_elements(COALESCE(k.custom_metadata->'invoices', '[]'::jsonb)) inv
  WHERE k.deleted_at IS NULL
    AND k.knowledge_base_id = '3919e8d5-190e-4e1f-adca-77af7f117cfc'
    AND COALESCE(k.custom_metadata->>'kind', '') = 'invoice'
)
SELECT
  count(*) AS total,
  count(*) FILTER (WHERE COALESCE((inv->>'accounting_period') ~ '^[0-9]{4}-(0[1-9]|1[0-2])$', false)) AS filled,
  count(*) FILTER (WHERE NOT COALESCE((inv->>'accounting_period') ~ '^[0-9]{4}-(0[1-9]|1[0-2])$', false)) AS still_empty,
  count(*) FILTER (WHERE COALESCE(inv->>'accounting_period_locked', '') = 'true') AS locked
FROM flat;

-- 抽样：各分类开票日期与重算后的所属期
SELECT COALESCE(k.custom_metadata->>'invoice_category', NULLIF(k.custom_metadata->>'fleet_cert_type', ''), inv->>'category') AS cat,
       inv->>'invoice_date' AS d,
       inv->>'accounting_period' AS ap,
       COALESCE(inv->>'accounting_period_locked', '') AS locked
FROM knowledges k
CROSS JOIN LATERAL jsonb_array_elements(COALESCE(k.custom_metadata->'invoices', '[]'::jsonb)) inv
WHERE k.deleted_at IS NULL
  AND k.knowledge_base_id = '3919e8d5-190e-4e1f-adca-77af7f117cfc'
  AND COALESCE(k.custom_metadata->>'kind', '') = 'invoice'
  AND (
    inv->>'invoice_date' = '2025-10-10'
    OR inv->>'invoice_date' = '2026-12-04'
    OR inv->>'invoice_date' = '2026-12-14'
    OR inv->>'invoice_date' LIKE '2026-01-%'
  )
ORDER BY cat, d
LIMIT 25;

ROLLBACK;
