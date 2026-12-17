-- 第 117-B12 轮：存量发票「所属期」（accounting_period）一次性幂等回填。
--
-- 口径（与后端 DefaultAccountingPeriod 完全一致）：
--   · 水/电/气费（电费发票 / 水费发票 / 气费发票）→ 开票日期前一月（YYYY-MM，跨年自动）；
--   · 其余全部分类 → 开票日期当月（YYYY-MM）；
--   · 开票日期为空或非 YYYY-MM-DD → 保持原样（不写所属期，绝不伪造日期）。
--
-- 幂等铁律：
--   · 已存在合法 YYYY-MM 的 accounting_period 一律跳过（不覆盖用户手改值或锁定值）；
--   · 只写 accounting_period 键，不修改 accounting_period_locked（回填记录保持 false）；
--   · 票面金额 / 票号 / 其它字段零改动。
--
-- 执行方式：
--   1) 干跑：BEGIN; ... ROLLBACK;  并抽样核对；
--   2) 正式：去掉 ROLLBACK，改为 COMMIT。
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
      WHERE NOT COALESCE((x->>'accounting_period') ~ '^[0-9]{4}-(0[1-9]|1[0-2])$', false)
        AND COALESCE((x->>'invoice_date') ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$', false)
    )
)
UPDATE knowledges k
SET custom_metadata = jsonb_set(
  k.custom_metadata::jsonb,
  '{invoices}',
  (
    SELECT COALESCE(jsonb_agg(
      CASE
        -- 已有合法所属期（含用户锁定值）→ 原样保留
        WHEN COALESCE((it->>'accounting_period') ~ '^[0-9]{4}-(0[1-9]|1[0-2])$', false) THEN it
        -- 开票日期合法 → 按分类规则写 accounting_period
        WHEN COALESCE((it->>'invoice_date') ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$', false)
          THEN jsonb_set(
            it,
            '{accounting_period}',
            to_jsonb(
              CASE
                WHEN COALESCE(
                       NULLIF(k.custom_metadata->>'invoice_category', ''),
                       NULLIF(k.custom_metadata->>'fleet_cert_type', ''),
                       NULLIF(it->>'category', ''),
                       '')
                     IN ('电费发票', '水费发票', '气费发票')
                  THEN to_char(to_date(substr(it->>'invoice_date', 1, 10), 'YYYY-MM-DD') - INTERVAL '1 month', 'YYYY-MM')
                ELSE substr(it->>'invoice_date', 1, 7)
              END
            ),
            true
          )
        -- 开票日期缺失/非法 → 原样保留（所属期留空）
        ELSE it
      END
    ), '[]'::jsonb)
    FROM jsonb_array_elements(COALESCE(k.custom_metadata::jsonb->'invoices', '[]'::jsonb)) it
  ),
  false
)
WHERE k.id IN (SELECT id FROM targets);

-- ===== 干跑核对 =====
-- 回填后：有合法所属期的票数 / 仍无所属期的票数 / 锁定数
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

-- 抽样：电费 1 月跨年（应 2025-12）、通行费（当月）、无日期（空）
SELECT k.custom_metadata->>'invoice_category' AS cat,
       inv->>'invoice_date' AS d,
       inv->>'accounting_period' AS ap,
       COALESCE(inv->>'accounting_period_locked','') AS locked
FROM knowledges k
CROSS JOIN LATERAL jsonb_array_elements(COALESCE(k.custom_metadata->'invoices','[]'::jsonb)) inv
WHERE k.deleted_at IS NULL
  AND k.knowledge_base_id = '3919e8d5-190e-4e1f-adca-77af7f117cfc'
  AND COALESCE(k.custom_metadata->>'kind','') = 'invoice'
  AND (
    (COALESCE(k.custom_metadata->>'invoice_category','') = '电费发票' AND inv->>'invoice_date' LIKE '2026-01-%')
    OR COALESCE(k.custom_metadata->>'invoice_category','') = '通行费发票' AND inv->>'invoice_date' LIKE '2026-12-%'
    OR COALESCE(inv->>'invoice_date','') = ''
  )
LIMIT 12;

ROLLBACK;
