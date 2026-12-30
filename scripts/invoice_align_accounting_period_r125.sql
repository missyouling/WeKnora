-- 第 117-B12.5 轮：全库所属期一次性干净对齐（幂等，仅改 accounting_period / accounting_period_locked）。
--
-- 规则（与后端 ReconcileInvoiceAccountingPeriodsOnSave / DefaultAccountingPeriod 同口径）：
--   1. 合法开票日期 + 所属期为空 → 按所在分类当前 accounting_period_prev_month 补齐（上月/当月）；
--   2. 所属期等于分类当前规则默认值 → 一律解除误锁（accounting_period_locked = false）；
--   3. 已锁定且非默认值（合法手动覆盖）→ 原样保留；
--   4. 未锁定但值偏离规则 → 按分类当前规则重算对齐；
--   5. 开票日期为空/非法 → 所属期保持原值，绝不伪造日期；
--   6. **绝不触碰任何分类字段**（invoice_category / fleet_cert_type / invoices[].category / invoice_type）。
--   7. 分类归属优先级与后端一致：文件级 invoice_category > fleet_cert_type > 票级 category > invoice_type。
--
-- 幂等：重复执行时 changed 行为 0。
WITH inv_rows AS (
  SELECT k.id AS kid,
         x.inv, x.ord,
         COALESCE(NULLIF(k.custom_metadata->>'invoice_category',''), NULLIF(k.custom_metadata->>'fleet_cert_type',''),
                  NULLIF(x.inv->>'category',''), NULLIF(x.inv->>'invoice_type','')) AS cat,
         COALESCE(x.inv->>'accounting_period','') AS old_ap,
         LOWER(COALESCE(x.inv->>'accounting_period_locked','false')) = 'true' AS old_locked,
         COALESCE(x.inv->>'invoice_date','') ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' AS valid_date
  FROM knowledges k
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(k.custom_metadata->'invoices')='array' THEN k.custom_metadata->'invoices' ELSE '[]'::jsonb END
  ) WITH ORDINALITY AS x(inv, ord)
  WHERE k.deleted_at IS NULL AND COALESCE(k.custom_metadata->>'kind','')='invoice'
),
plan AS (
  SELECT r.*,
         CASE WHEN r.valid_date THEN
           CASE WHEN COALESCE(c.accounting_period_prev_month,false)
             THEN to_char(to_date(r.inv->>'invoice_date','YYYY-MM-DD') - INTERVAL '1 month','YYYY-MM')
             ELSE substring(r.inv->>'invoice_date',1,7) END
         ELSE '' END AS def_ap
  FROM inv_rows r
  LEFT JOIN fleet_categories c ON c.deleted_at IS NULL AND c.scope='invoice' AND c.name=r.cat
),
plan2 AS (
  SELECT p.*,
         (p.valid_date AND p.old_locked AND p.old_ap ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND p.old_ap <> p.def_ap) AS keep_override
  FROM plan p
),
plan3 AS (
  SELECT p.*,
         CASE WHEN p.valid_date THEN CASE WHEN p.keep_override THEN p.old_ap ELSE p.def_ap END ELSE p.old_ap END AS new_ap,
         CASE WHEN p.valid_date THEN p.keep_override ELSE p.old_locked END AS new_locked
  FROM plan2 p
),
plan4 AS (
  SELECT p.*,
         p.old_ap IS DISTINCT FROM p.new_ap AS need_ap,
         p.old_locked IS DISTINCT FROM p.new_locked AS need_lk
  FROM plan3 p
),
agg AS (
  SELECT kid,
         jsonb_agg(
           CASE
             WHEN need_lk AND need_ap THEN jsonb_set(jsonb_set(inv, '{accounting_period}', to_jsonb(new_ap), true), '{accounting_period_locked}', to_jsonb(new_locked), true)
             WHEN need_lk THEN jsonb_set(inv, '{accounting_period_locked}', to_jsonb(new_locked), true)
             WHEN need_ap THEN jsonb_set(inv, '{accounting_period}', to_jsonb(new_ap), true)
             ELSE inv
           END ORDER BY ord
         ) AS new_invs,
         bool_or(need_ap OR need_lk) AS changed
  FROM plan4 GROUP BY kid
)
UPDATE knowledges k
SET custom_metadata = jsonb_set(k.custom_metadata, '{invoices}', a.new_invs)
FROM agg a
WHERE k.id = a.kid AND a.changed;
