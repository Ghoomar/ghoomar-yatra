-- Migration: 20261206100000_nov_2026_electricity_reconciliation.sql
-- Reconciles the November 2026 UPPCL electricity bill (labeled DEC-2026 by UPPCL)
-- and inserts the official 01-Dec-2026 00:00 IST midnight anchor reading (543.30).

-- 1. Official UPPCL Midnight Anchor for Nov 2026 Period Close (01-Dec-2026 00:00:00 IST)
INSERT INTO public.meter_readings (
    id,
    meter_id,
    business_date,
    reading_timestamp,
    reading_value,
    is_reset,
    notes,
    created_at
)
VALUES (
    'c1010000-0000-4000-a000-000000000003',
    'bfd3c905-e5d4-4c59-bd75-5046ca5de89c',
    '2026-12-01',
    '2026-11-30T18:30:00Z', -- 01-Dec-2026 00:00:00 IST
    543.30,
    false,
    'Official UPPCL bill reconciliation reading (Nov 2026 billing period close)',
    '2026-11-30T18:30:00Z'
)
ON CONFLICT (id) DO UPDATE SET
    reading_value = EXCLUDED.reading_value,
    reading_timestamp = EXCLUDED.reading_timestamp,
    business_date = EXCLUDED.business_date,
    notes = EXCLUDED.notes;

-- 2. Reconcile November 2026 UPPCL Bill (bill_month = 'DEC-2026')
INSERT INTO public.electricity_bill_reconciliations (
    id,
    meter_id,
    bill_month,
    bill_number,
    billing_period_start,
    billing_period_end,
    billed_kvah,
    energy_charges,
    demand_charges,
    electricity_duty,
    fppa_charges,
    other_operational_charges,
    lpsc_charges,
    arrears_charges,
    source_reference,
    notes,
    status
)
VALUES (
    'b1010000-0000-4000-a000-000000000003',
    'bfd3c905-e5d4-4c59-bd75-5046ca5de89c',
    'DEC-2026',
    '915-077-358-661',
    '2026-11-01',
    '2026-11-30',
    6631.60,
    51001.58,
    13668.75,
    4689.25,
    -2147.05,
    0.00,
    186.80,
    -0.22,
    'UPPCL Bill No: 915-077-358-661 (Bill Date: 02-DEC-2026, Due: 17-DEC-2026)',
    'November 2026 usage reconciliation (LPSC Rs 186.80 excluded from operational costing; Bill Date 02-Dec-2026, Due 17-Dec-2026)',
    'RECONCILED'
)
ON CONFLICT (meter_id, bill_month) DO UPDATE SET
    bill_number = EXCLUDED.bill_number,
    billing_period_start = EXCLUDED.billing_period_start,
    billing_period_end = EXCLUDED.billing_period_end,
    billed_kvah = EXCLUDED.billed_kvah,
    energy_charges = EXCLUDED.energy_charges,
    demand_charges = EXCLUDED.demand_charges,
    electricity_duty = EXCLUDED.electricity_duty,
    fppa_charges = EXCLUDED.fppa_charges,
    other_operational_charges = EXCLUDED.other_operational_charges,
    lpsc_charges = EXCLUDED.lpsc_charges,
    arrears_charges = EXCLUDED.arrears_charges,
    source_reference = EXCLUDED.source_reference,
    notes = EXCLUDED.notes,
    status = EXCLUDED.status,
    updated_at = now();

-- 3. Ensure get_month_end_summary only includes RECONCILED bills when matching by billing_period_start/end
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.get_month_end_summary(text)'::regprocedure);
  v_old text := 'where billing_period_start <= v_end and billing_period_end >= v_start;';
  v_new text := 'where billing_period_start <= v_end and billing_period_end >= v_start and status = ''RECONCILED'';';
BEGIN
  IF strpos(v_def, v_old) > 0 THEN
    EXECUTE replace(v_def, v_old, v_new);
  END IF;
END $$;
