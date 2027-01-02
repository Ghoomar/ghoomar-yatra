-- =============================================================================
-- Migration: 20270102200000_backfill_hindi_master_names.sql
-- Purpose: Safely backfill remaining NULL / blank / corrupted / Latin-only
--          Hindi display names on live master-data tables without touching
--          existing valid Devanagari or custom-edited Hindi values.
-- Notes:
--   - Strictly idempotent & pg-safeupdate compliant (explicit WHERE on every UPDATE).
--   - Preserves Arabic numerals (0-9) only (zero Devanagari digits ०-९).
--   - RTO state prefix codes (UP16, UP21, UP22, UP23, DL, HR, UK) in
--     vehicle_origin_locations are intentionally left in English per AGENTS.md §6.
--   - Test placeholder record 'asdf' in yatra_canonical_dishes / yatra_recipes
--     is intentionally left untouched.
-- =============================================================================

-- 1. Employees (1 Latin-only row: 'Bobby Pal' -> 'बॉबी पाल')
UPDATE public.employees
SET name_hi = 'बॉबी पाल'
WHERE id = '71c12d2c-be80-49fc-ada8-7bdd858c3943'
  AND (
    name_hi IS NULL
    OR btrim(name_hi) = ''
    OR name_hi ILIKE '%[object Object]%'
    OR (name_hi !~ '[\u0900-\u097F]' AND lower(btrim(name_hi)) = lower(btrim(name)))
  );

-- 2. Vendors (1 Latin-only row: 'Ateeb subji vendor' -> 'अतीब सब्ज़ी वेंडर')
UPDATE public.vendors
SET name_hi = 'अतीब सब्ज़ी वेंडर'
WHERE id = 'b805b15c-53a7-4f7e-bce2-b3be794343dd'
  AND (
    name_hi IS NULL
    OR btrim(name_hi) = ''
    OR name_hi ILIKE '%[object Object]%'
    OR (name_hi !~ '[\u0900-\u097F]' AND lower(btrim(name_hi)) = lower(btrim(name)))
  );

-- 3. Serving Configurations (all 35 NULL rows -> clean Hindi with Arabic digits 0-9)
UPDATE public.yatra_serving_configurations AS sc
SET name_hi = v.name_hi
FROM (VALUES
  ('6687b4e8-e954-4291-9db9-f2cffad763ef'::uuid, '1 पीस (1 पीस)'),
  ('f98ed337-22f5-4493-89fb-3df0cb26fa09'::uuid, 'आ ला कार्ट (317 ग्रा)'),
  ('46181353-633d-4923-b23a-41a065ad945d'::uuid, 'आ ला कार्ट (327 ग्रा)'),
  ('d0acdfbb-a018-4e17-aa8e-b02ca5194df1'::uuid, 'आ ला कार्ट (340 ग्रा)'),
  ('0153a816-5b0d-4c55-9dc1-2ac9e5917819'::uuid, 'आ ला कार्ट (342 ग्रा)'),
  ('05054c06-cf00-4dd2-9a16-7063ac80f0d2'::uuid, 'आ ला कार्ट (350 ग्रा)'),
  ('74468549-807a-4369-a5d2-67698f0a577c'::uuid, 'आ ला कार्ट (350 ग्रा)'),
  ('4cceb18c-16f1-4885-ba28-650efc91582f'::uuid, 'आ ला कार्ट (350 ग्रा)'),
  ('fc753b96-9837-41e1-9a93-6898f351f9e1'::uuid, 'आ ला कार्ट (350 ग्रा)'),
  ('829b1152-89df-4dfa-9849-7f7653a63f0f'::uuid, 'आ ला कार्ट (350 ग्रा)'),
  ('db5f6e89-002c-4e0b-96cf-8a5ae9523607'::uuid, 'आ ला कार्ट (366 ग्रा)'),
  ('f850f7c0-2491-430f-a92c-e8d718be9854'::uuid, 'आ ला कार्ट (370 ग्रा)'),
  ('a225b924-25b4-4d95-b229-e84f9e7f5485'::uuid, 'आ ला कार्ट (370 ग्रा)'),
  ('6fa9a758-eefe-4a0e-9018-1f3d50a9f1fd'::uuid, 'आ ला कार्ट (372 ग्रा)'),
  ('7e3999d3-d909-4064-9f58-095d52ff180e'::uuid, 'आ ला कार्ट (436 ग्रा)'),
  ('1df83374-a9c8-4205-bff7-1b4461d7eb24'::uuid, 'आ ला कार्ट (456 ग्रा)'),
  ('809f226d-35e5-4b28-8d28-3fb881081dcc'::uuid, 'आ ला कार्ट (495 ग्रा)'),
  ('f5271f4d-4c05-4753-acbb-adf892116a72'::uuid, 'कॉम्बो (160 ग्रा)'),
  ('78a9307c-da6e-48ff-8ece-c3817d78dc59'::uuid, 'कॉम्बो (200 ग्रा)'),
  ('d3fc21ab-f06d-4e0a-9e65-d29a3428319a'::uuid, 'कॉम्बो (200 ग्रा)'),
  ('7991e5bf-bca3-4835-a3a0-37cc92f027aa'::uuid, 'कॉम्बो (300 ग्रा)'),
  ('3370f4f4-77de-4df6-b903-a5dddfc77bec'::uuid, 'कॉम्बो (40 ग्रा)'),
  ('df9c3f66-2843-45b4-9f75-ed82277adee4'::uuid, 'पोर्शन (120 ग्रा)'),
  ('57617e6a-f9f0-45d3-951d-52b003a1de96'::uuid, 'पोर्शन (65 ग्रा)'),
  ('08d7d354-eefd-4666-85a3-ee42231be75b'::uuid, 'पोर्शन (90 ग्रा)'),
  ('4947e354-ded7-4260-8235-662753f3b352'::uuid, 'स्टैंडर्ड (1 पीस)'),
  ('962d0d91-ba8f-478c-bd67-7dc760a0914d'::uuid, 'स्टैंडर्ड (1 पीस)'),
  ('b43a5aa6-d1ba-4adc-8fb0-d3a2950eae9f'::uuid, 'स्टैंडर्ड (15 ग्रा)'),
  ('d02cb626-89d5-4493-a7e8-1bf1fa91092d'::uuid, 'स्टैंडर्ड (2 पीस)'),
  ('43b10fc7-96d4-4083-af64-e471c37e2628'::uuid, 'स्टैंडर्ड (200 ग्रा)'),
  ('8fd9f0d7-4b07-4c1c-a4ac-5001c7d63ff8'::uuid, 'स्टैंडर्ड (261 ग्रा)'),
  ('d8d5cfcf-18d1-4b2a-a59f-8f3cb63a5194'::uuid, 'स्टैंडर्ड (293 ग्रा)'),
  ('73eb425a-bbcc-4a56-840a-6f8c8e44a85a'::uuid, 'स्टैंडर्ड (300 ग्रा)'),
  ('c98385ba-9d0f-46f6-8264-e6b09819578e'::uuid, 'स्टैंडर्ड (300 ग्रा)'),
  ('5575f88b-95f0-459d-ac7b-b0dcd7ba986c'::uuid, 'थाली (100 ग्रा)')
) AS v(id, name_hi)
WHERE sc.id = v.id
  AND (
    sc.name_hi IS NULL
    OR btrim(sc.name_hi) = ''
    OR sc.name_hi ILIKE '%[object Object]%'
    OR (sc.name_hi !~ '[\u0900-\u097F]' AND lower(btrim(sc.name_hi)) = lower(btrim(sc.name)))
  );

-- 4. Generic corrupted-value safety sweep guard (if any '[object Object]' ever entered
--    expense_categories or paytm_pos_master before commit 5878ce1).
--    Currently 0 rows affected on live DB; kept idempotent for clean replay.
UPDATE public.expense_categories
SET name_hi = NULL
WHERE name_hi IS NOT NULL
  AND (name_hi ILIKE '%[object Object]%' OR name_hi LIKE '{"suggestion":%');

UPDATE public.paytm_pos_master
SET display_name_hi = display_name_en
WHERE display_name_hi IS NOT NULL
  AND (display_name_hi ILIKE '%[object Object]%' OR display_name_hi LIKE '{"suggestion":%');
