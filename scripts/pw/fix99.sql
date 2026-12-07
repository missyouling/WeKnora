-- 第 99 轮：清理发票分类的重复行与测试残留（幂等，可重复执行）。
--
-- 背景：第 98 轮的「新建分类」路径会每次新增一条分类行（而非更新），
-- 真机上同一张能耗卡下累积了 4 条「电费发票」。读取层已按 tabs 去重，
-- 但数据本身仍是脏的：记录数统计、改名级联、删除守卫都会受影响。

-- 1) 同一 group_id 下同名分类只保留 sort_order 最小的一条
UPDATE fleet_categories SET deleted_at = NOW()
WHERE scope = 'invoice' AND deleted_at IS NULL
  AND group_id IS NOT NULL AND group_id <> ''
  AND id IN (
    SELECT id FROM (
      SELECT id, ROW_NUMBER() OVER (
        PARTITION BY group_id, name ORDER BY sort_order ASC, created_at ASC
      ) AS rn
      FROM fleet_categories
      WHERE scope = 'invoice' AND deleted_at IS NULL
        AND group_id IS NOT NULL AND group_id <> ''
    ) t WHERE t.rn > 1
  );

-- 2) 清理验收脚本留下的临时卡片与分类
UPDATE fleet_categories SET deleted_at = NOW()
WHERE scope = 'invoice' AND deleted_at IS NULL
  AND (name LIKE '临时%' OR name LIKE '体检%' OR name LIKE '探针%' OR name LIKE '%副本%');

UPDATE fleet_cert_groups SET deleted_at = NOW()
WHERE parent_scope = 'invoice' AND builtin = false AND deleted_at IS NULL;

-- 3) 输出结果
SELECT count(*) AS invoice_alive FROM fleet_categories
WHERE scope = 'invoice' AND deleted_at IS NULL;

SELECT name, COALESCE(group_id, '(none)') AS grp, sort_order
FROM fleet_categories
WHERE scope = 'invoice' AND deleted_at IS NULL
ORDER BY sort_order ASC;
