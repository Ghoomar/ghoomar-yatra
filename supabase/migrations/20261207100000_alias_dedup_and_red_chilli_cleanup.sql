-- Migration: 20261207100000_alias_dedup_and_red_chilli_cleanup.sql
-- 1. Remove noisy single-word generic tokens ('chili', 'chilli', 'chilly', 'chily', 'mirch', 'mirchi') from inventory_item_aliases.
-- 2. Cleanly sync Red Chilli Powder group aliases ('Lal Mirch', 'Lal Mirch Powder', etc.) across Goldiee / Loose / MDH while keeping brand-specific aliases on their own SKU.
-- 3. Deduplicate inventory_item_aliases case-insensitively and enforce partial unique indexes for both item-level and group-level aliases.

-- 1. Remove generic noisy single-word tokens
DELETE FROM public.inventory_item_aliases
WHERE lower(btrim(alias)) IN ('chili', 'chilli', 'chilly', 'chily', 'mirch', 'mirchi');

-- 2. Clean up Red Chilli Powder (group b7ba95c3-df40-4487-b5e4-d1bf94dbcaec)
-- Move 'Red Chilli Powder (Loose)' off Goldiee (SPM-022) if present, and elevate ingredient-level aliases to group level
DELETE FROM public.inventory_item_aliases
WHERE item_id IN (SELECT id FROM public.inventory_items WHERE item_code = 'SPM-022')
  AND lower(btrim(alias)) = 'red chilli powder (loose)';

-- Ensure SPM-022 Goldiee only keeps brand-specific alias 'Goldiee Red Chilli Powder' at item level,
-- while ingredient-level aliases live cleanly on group_id = 'b7ba95c3-df40-4487-b5e4-d1bf94dbcaec'
DELETE FROM public.inventory_item_aliases
WHERE item_id IN (
    SELECT id FROM public.inventory_items WHERE group_id = 'b7ba95c3-df40-4487-b5e4-d1bf94dbcaec'
  )
  AND lower(btrim(alias)) IN (
    'lal mirch powder',
    'लाल मिर्च पाउडर',
    'chilli powder',
    'chili powder',
    'chilly powder',
    'red chilli',
    'red chili',
    'lal mirch'
  );

INSERT INTO public.inventory_item_aliases (item_id, group_id, alias, normalized_alias, alias_type)
VALUES
  (NULL, 'b7ba95c3-df40-4487-b5e4-d1bf94dbcaec', 'Lal Mirch Powder', 'lal mirch powder', 'hindi'),
  (NULL, 'b7ba95c3-df40-4487-b5e4-d1bf94dbcaec', 'लाल मिर्च पाउडर', 'लाल मिर्च पाउडर', 'hindi'),
  (NULL, 'b7ba95c3-df40-4487-b5e4-d1bf94dbcaec', 'Lal Mirch', 'lal mirch', 'hindi'),
  (NULL, 'b7ba95c3-df40-4487-b5e4-d1bf94dbcaec', 'Chilli Powder', 'chilli powder', 'common'),
  (NULL, 'b7ba95c3-df40-4487-b5e4-d1bf94dbcaec', 'Chili Powder', 'chili powder', 'colloquial'),
  (NULL, 'b7ba95c3-df40-4487-b5e4-d1bf94dbcaec', 'Chilly Powder', 'chilly powder', 'colloquial'),
  (NULL, 'b7ba95c3-df40-4487-b5e4-d1bf94dbcaec', 'Red Chilli', 'red chilli', 'common'),
  (NULL, 'b7ba95c3-df40-4487-b5e4-d1bf94dbcaec', 'Red Chili', 'red chili', 'colloquial')
ON CONFLICT DO NOTHING;

-- 3. Deduplicate any remaining duplicates in inventory_item_aliases (both item-level and group-level)
DELETE FROM public.inventory_item_aliases a
USING public.inventory_item_aliases b
WHERE a.item_id IS NOT NULL
  AND a.item_id = b.item_id
  AND lower(btrim(a.alias)) = lower(btrim(b.alias))
  AND (a.created_at > b.created_at OR (a.created_at = b.created_at AND a.id > b.id));

DELETE FROM public.inventory_item_aliases a
USING public.inventory_item_aliases b
WHERE a.item_id IS NULL
  AND b.item_id IS NULL
  AND a.group_id IS NOT NULL
  AND a.group_id = b.group_id
  AND lower(btrim(a.alias)) = lower(btrim(b.alias))
  AND (a.created_at > b.created_at OR (a.created_at = b.created_at AND a.id > b.id));

-- 4. Enforce case-insensitive partial unique indexes so duplicates can NEVER recur
CREATE UNIQUE INDEX IF NOT EXISTS uq_inv_item_alias_ci
  ON public.inventory_item_aliases (item_id, lower(btrim(alias)))
  WHERE item_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_inv_group_alias_ci
  ON public.inventory_item_aliases (group_id, lower(btrim(alias)))
  WHERE item_id IS NULL AND group_id IS NOT NULL;
