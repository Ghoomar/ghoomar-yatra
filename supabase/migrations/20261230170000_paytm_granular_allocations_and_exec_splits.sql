-- ============================================================================
-- Migration: 20261230170000_paytm_granular_allocations_and_exec_splits.sql
-- Stage 1: Multi-slab Executive Summary splits, Paytm POS routing master,
--          granular Paytm transactions, 1-to-many bank UTR settlement entries,
--          pure booking_advances liability ledger, multi-split allocations,
--          atomic allocation RPC, and system_settings defaults.
-- Strictly additive, idempotent, RLS-enabled, and pg-safeupdate compliant.
-- ============================================================================

-- 1. Additive columns on public.sales_executive_summaries
ALTER TABLE public.sales_executive_summaries
  ADD COLUMN IF NOT EXISTS payment_cash NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payment_upi NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payment_card NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payment_due NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payment_lancho NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payment_not_paid NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payment_other NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payment_breakdown JSONB,
  ADD COLUMN IF NOT EXISTS order_type_breakdown JSONB,
  ADD COLUMN IF NOT EXISTS total_cgst NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_sgst NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_gst NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS round_off NUMERIC(12,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS waived_off NUMERIC(12,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cancelled_amount NUMERIC(12,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS complimentary_count INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS complimentary_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sales_return_count INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sales_return_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS avg_per_customer NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS avg_per_bill NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS tta_avg_mins NUMERIC(10,2);

-- 2. Configurable Paytm POS ID routing master (zero hardcoding)
CREATE TABLE IF NOT EXISTS public.paytm_pos_master (
  pos_id TEXT PRIMARY KEY,
  display_name_en TEXT NOT NULL,
  display_name_hi TEXT NOT NULL,
  default_channel TEXT NOT NULL CHECK (
    default_channel IN ('restaurant_upi', 'outside_upi', 'card_machine', 'advance', 'other')
  ),
  auto_classify_purpose TEXT,
  strict_cutover_date DATE DEFAULT '2026-12-29',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.paytm_pos_master (
  pos_id, display_name_en, display_name_hi, default_channel, auto_classify_purpose, strict_cutover_date, is_active
) VALUES
  ('Yatra', 'Restaurant Dine-In UPI', 'रेस्टोरेंट डाइन-इन UPI', 'restaurant_upi', NULL, '2026-12-29', true),
  ('POS28631083039', 'Outside Counter UPI', 'बाहरी काउंटर UPI', 'outside_upi', NULL, '2026-12-29', true),
  ('27399500', 'Card Machine', 'कार्ड मशीन', 'card_machine', NULL, '2026-12-29', true),
  ('Advance', 'Booking Advances QR', 'बुकिंग एडवांस QR', 'advance', 'booking_advance', '2026-12-29', true)
ON CONFLICT (pos_id) DO NOTHING;

ALTER TABLE public.paytm_pos_master ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.paytm_pos_master FROM anon, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.paytm_pos_master TO authenticated, service_role;

DROP POLICY IF EXISTS p_select_paytm_pos_master ON public.paytm_pos_master;
CREATE POLICY p_select_paytm_pos_master
  ON public.paytm_pos_master
  FOR SELECT TO authenticated
  USING (true);

DROP POLICY IF EXISTS p_write_paytm_pos_master ON public.paytm_pos_master;
CREATE POLICY p_write_paytm_pos_master
  ON public.paytm_pos_master
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 3. Granular Paytm transactions (modes, MDR/GST, refund original_business_date, settlement summary)
CREATE TABLE IF NOT EXISTS public.paytm_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id TEXT NOT NULL,
  transaction_type TEXT NOT NULL DEFAULT 'ACQUIRING' CHECK (
    transaction_type IN ('ACQUIRING', 'REFUND', 'REVERSAL')
  ),
  order_id TEXT,
  reference_transaction_id TEXT,
  transaction_at TIMESTAMPTZ NOT NULL,
  business_date DATE NOT NULL,
  original_business_date DATE,
  status TEXT NOT NULL DEFAULT 'SUCCESS',
  pos_id TEXT NOT NULL,
  channel_bucket TEXT NOT NULL,
  request_type TEXT,
  payment_mode TEXT NOT NULL,
  mode_group TEXT NOT NULL CHECK (mode_group IN ('UPI', 'Card')),
  card_scheme TEXT,
  issuing_bank TEXT,
  bank_gateway TEXT,
  card_last4 TEXT,
  auth_code TEXT,
  rrn TEXT,
  customer_vpa TEXT,
  fee_factor TEXT,
  additional_comments TEXT,
  amount NUMERIC(12,2) NOT NULL,
  commission NUMERIC(12,2) NOT NULL DEFAULT 0,
  gst_on_fee NUMERIC(12,2) NOT NULL DEFAULT 0,
  total_fee NUMERIC(12,2) GENERATED ALWAYS AS (commission + gst_on_fee) STORED,
  expected_net_amount NUMERIC(12,2) NOT NULL,
  settled_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  settled_at TIMESTAMPTZ,
  is_settled BOOLEAN NOT NULL DEFAULT false,
  allocation_status TEXT NOT NULL DEFAULT 'unresolved' CHECK (
    allocation_status IN ('unresolved', 'partially_allocated', 'resolved')
  ),
  unallocated_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  file_name TEXT,
  imported_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_paytm_txn_id_type UNIQUE (transaction_id, transaction_type)
);

CREATE INDEX IF NOT EXISTS idx_paytm_txn_bdate_channel
  ON public.paytm_transactions (business_date, channel_bucket);
CREATE INDEX IF NOT EXISTS idx_paytm_txn_bdate_mode
  ON public.paytm_transactions (business_date, payment_mode);
CREATE INDEX IF NOT EXISTS idx_paytm_txn_bdate_alloc_status
  ON public.paytm_transactions (business_date, allocation_status);
CREATE INDEX IF NOT EXISTS idx_paytm_txn_ref_id
  ON public.paytm_transactions (reference_transaction_id)
  WHERE reference_transaction_id IS NOT NULL;

ALTER TABLE public.paytm_transactions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.paytm_transactions FROM anon, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.paytm_transactions TO authenticated, service_role;

DROP POLICY IF EXISTS p_select_paytm_transactions ON public.paytm_transactions;
CREATE POLICY p_select_paytm_transactions
  ON public.paytm_transactions
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR public.has_permission('finance.sales')
    OR public.has_permission('finance.profitability')
  );

DROP POLICY IF EXISTS p_write_paytm_transactions ON public.paytm_transactions;
CREATE POLICY p_write_paytm_transactions
  ON public.paytm_transactions
  FOR ALL TO authenticated
  USING (public.is_admin() OR public.has_permission('finance.sales'))
  WITH CHECK (public.is_admin() OR public.has_permission('finance.sales'));

-- 4. Dedicated bank settlement child table (supports 1-to-many split UTRs per txn)
CREATE TABLE IF NOT EXISTS public.paytm_settlement_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  paytm_transaction_id UUID NOT NULL REFERENCES public.paytm_transactions(id) ON DELETE CASCADE,
  payout_id TEXT NOT NULL,
  utr_no TEXT NOT NULL,
  payout_date DATE NOT NULL,
  settled_at TIMESTAMPTZ NOT NULL,
  settled_amount NUMERIC(12,2) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_paytm_settlement_txn_payout_utr UNIQUE (paytm_transaction_id, payout_id, utr_no)
);

CREATE INDEX IF NOT EXISTS idx_paytm_settlement_payout_utr
  ON public.paytm_settlement_entries (payout_date, utr_no);
CREATE INDEX IF NOT EXISTS idx_paytm_settlement_txn_id
  ON public.paytm_settlement_entries (paytm_transaction_id);

ALTER TABLE public.paytm_settlement_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.paytm_settlement_entries FROM anon, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.paytm_settlement_entries TO authenticated, service_role;

DROP POLICY IF EXISTS p_select_paytm_settlement_entries ON public.paytm_settlement_entries;
CREATE POLICY p_select_paytm_settlement_entries
  ON public.paytm_settlement_entries
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR public.has_permission('finance.sales')
    OR public.has_permission('finance.profitability')
  );

DROP POLICY IF EXISTS p_write_paytm_settlement_entries ON public.paytm_settlement_entries;
CREATE POLICY p_write_paytm_settlement_entries
  ON public.paytm_settlement_entries
  FOR ALL TO authenticated
  USING (public.is_admin() OR public.has_permission('finance.sales'))
  WITH CHECK (public.is_admin() OR public.has_permission('finance.sales'));

-- 5. Pure deferred-revenue liability ledger (ready for future Customer & Bookings modules)
CREATE TABLE IF NOT EXISTS public.booking_advances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NULL,
  booking_id UUID NULL,
  booking_group_id UUID NULL,
  received_date DATE NOT NULL,
  event_date DATE NULL,
  guest_name TEXT NULL,
  guest_phone TEXT NULL,
  payer_vpa TEXT NULL,
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  amount_utilized NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (amount_utilized >= 0),
  amount_refunded NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (amount_refunded >= 0),
  payment_mode TEXT NOT NULL CHECK (payment_mode IN ('Cash', 'UPI', 'Card')),
  paytm_transaction_id UUID UNIQUE REFERENCES public.paytm_transactions(id) ON DELETE SET NULL,
  assignment_status TEXT NOT NULL DEFAULT 'unassigned' CHECK (
    assignment_status IN ('unassigned', 'assigned')
  ),
  lifecycle_status TEXT NOT NULL DEFAULT 'held' CHECK (
    lifecycle_status IN ('held', 'partially_settled', 'settled', 'refunded')
  ),
  notes TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_booking_advances_status_date
  ON public.booking_advances (assignment_status, lifecycle_status, received_date);

ALTER TABLE public.booking_advances ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.booking_advances FROM anon, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.booking_advances TO authenticated, service_role;

DROP POLICY IF EXISTS p_select_booking_advances ON public.booking_advances;
CREATE POLICY p_select_booking_advances
  ON public.booking_advances
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR public.has_permission('finance.sales')
    OR public.has_permission('finance.profitability')
  );

DROP POLICY IF EXISTS p_write_booking_advances ON public.booking_advances;
CREATE POLICY p_write_booking_advances
  ON public.booking_advances
  FOR ALL TO authenticated
  USING (public.is_admin() OR public.has_permission('finance.sales'))
  WITH CHECK (public.is_admin() OR public.has_permission('finance.sales'));

-- 6. Multi-split allocation child table
CREATE TABLE IF NOT EXISTS public.paytm_transaction_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  paytm_transaction_id UUID NOT NULL REFERENCES public.paytm_transactions(id) ON DELETE CASCADE,
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  allocation_type TEXT NOT NULL CHECK (
    allocation_type IN (
      'bill_payment',
      'digital_tip',
      'booking_advance',
      'due_collection',
      'same_day_reversal',
      'prior_day_refund',
      'advance_refund',
      'non_operating'
    )
  ),
  sales_order_id UUID,
  invoice_no TEXT,
  booking_advance_id UUID REFERENCES public.booking_advances(id) ON DELETE SET NULL,
  waiter_employee_id UUID,
  notes TEXT,
  match_source TEXT NOT NULL DEFAULT 'manual' CHECK (
    match_source IN ('auto_pos_rule', 'auto_bill_match', 'manual')
  ),
  allocated_by UUID,
  allocated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_paytm_alloc_txn_id
  ON public.paytm_transaction_allocations (paytm_transaction_id);
CREATE INDEX IF NOT EXISTS idx_paytm_alloc_advance_id
  ON public.paytm_transaction_allocations (booking_advance_id)
  WHERE booking_advance_id IS NOT NULL;

ALTER TABLE public.paytm_transaction_allocations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.paytm_transaction_allocations FROM anon, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.paytm_transaction_allocations TO authenticated, service_role;

DROP POLICY IF EXISTS p_select_paytm_allocations ON public.paytm_transaction_allocations;
CREATE POLICY p_select_paytm_allocations
  ON public.paytm_transaction_allocations
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR public.has_permission('finance.sales')
    OR public.has_permission('finance.profitability')
  );

DROP POLICY IF EXISTS p_write_paytm_allocations ON public.paytm_transaction_allocations;
CREATE POLICY p_write_paytm_allocations
  ON public.paytm_transaction_allocations
  FOR ALL TO authenticated
  USING (public.is_admin() OR public.has_permission('finance.sales'))
  WITH CHECK (public.is_admin() OR public.has_permission('finance.sales'));

-- 7. App-wide configurable settings table
CREATE TABLE IF NOT EXISTS public.system_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  description TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.system_settings (key, value, description) VALUES
  ('business_day_rollover_time', '"02:30"'::JSONB, 'IST clock time (HH:MM) separating consecutive restaurant business days.'),
  ('paytm_strict_cutover_date', '"2026-12-29"'::JSONB, 'Date from which strict Paytm POS routing and reconciliation rules apply.'),
  ('cashier_self_expense_limit', '1000'::JSONB, 'Maximum petty cash expense (INR) a cashier may approve directly.'),
  ('cash_variance_tolerance', '50'::JSONB, 'Acceptable daily cash drawer variance (INR) before requiring escalation.')
ON CONFLICT (key) DO NOTHING;

ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.system_settings FROM anon, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.system_settings TO authenticated, service_role;

DROP POLICY IF EXISTS p_select_system_settings ON public.system_settings;
CREATE POLICY p_select_system_settings
  ON public.system_settings
  FOR SELECT TO authenticated
  USING (true);

DROP POLICY IF EXISTS p_write_system_settings ON public.system_settings;
CREATE POLICY p_write_system_settings
  ON public.system_settings
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 8. Atomic RPC: replace allocations for a single Paytm transaction
CREATE OR REPLACE FUNCTION public.fn_replace_paytm_allocations_atomic(
  p_paytm_txn_id UUID,
  p_allocations JSONB,
  p_user_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_txn public.paytm_transactions%ROWTYPE;
  v_max_amount NUMERIC(12,2);
  v_allocated_total NUMERIC(12,2) := 0;
  v_unallocated NUMERIC(12,2);
  v_status TEXT;
  v_inserted_count INT := 0;
  v_actor UUID;
  v_elem JSONB;
  v_amt NUMERIC(12,2);
  v_type TEXT;
  v_source TEXT;
BEGIN
  IF auth.uid() IS NOT NULL
     AND NOT public.is_admin()
     AND NOT public.has_permission('finance.sales') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF p_paytm_txn_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_TRANSACTION_ID';
  END IF;

  IF jsonb_typeof(COALESCE(p_allocations, '[]'::JSONB)) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_ALLOCATIONS_PAYLOAD';
  END IF;

  SELECT * INTO v_txn
  FROM public.paytm_transactions
  WHERE id = p_paytm_txn_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PAYTM_TRANSACTION_NOT_FOUND';
  END IF;

  v_max_amount := ROUND(ABS(v_txn.amount)::NUMERIC, 2);
  v_actor := COALESCE(p_user_id, auth.uid());

  -- Validate every allocation entry and sum amount
  FOR v_elem IN SELECT * FROM jsonb_array_elements(COALESCE(p_allocations, '[]'::JSONB))
  LOOP
    v_amt := ROUND(COALESCE((v_elem->>'amount')::NUMERIC, 0), 2);
    IF v_amt <= 0 THEN
      RAISE EXCEPTION 'INVALID_ALLOCATION_AMOUNT';
    END IF;

    v_type := COALESCE(NULLIF(btrim(v_elem->>'allocation_type'), ''), '');
    IF v_type NOT IN (
      'bill_payment',
      'digital_tip',
      'booking_advance',
      'due_collection',
      'same_day_reversal',
      'prior_day_refund',
      'advance_refund',
      'non_operating'
    ) THEN
      RAISE EXCEPTION 'INVALID_ALLOCATION_TYPE: %', v_type;
    END IF;

    v_source := COALESCE(NULLIF(btrim(v_elem->>'match_source'), ''), 'manual');
    IF v_source NOT IN ('auto_pos_rule', 'auto_bill_match', 'manual') THEN
      RAISE EXCEPTION 'INVALID_MATCH_SOURCE: %', v_source;
    END IF;

    v_allocated_total := ROUND((v_allocated_total + v_amt)::NUMERIC, 2);
  END LOOP;

  IF v_allocated_total > v_max_amount + 0.005 THEN
    RAISE EXCEPTION 'OVER_ALLOCATED: sum % exceeds transaction amount %', v_allocated_total, v_max_amount;
  END IF;

  DELETE FROM public.paytm_transaction_allocations
  WHERE paytm_transaction_id = p_paytm_txn_id;

  IF jsonb_array_length(COALESCE(p_allocations, '[]'::JSONB)) > 0 THEN
    WITH ins AS (
      INSERT INTO public.paytm_transaction_allocations (
        paytm_transaction_id,
        amount,
        allocation_type,
        sales_order_id,
        invoice_no,
        booking_advance_id,
        waiter_employee_id,
        notes,
        match_source,
        allocated_by,
        allocated_at
      )
      SELECT
        p_paytm_txn_id,
        ROUND((e->>'amount')::NUMERIC, 2),
        btrim(e->>'allocation_type'),
        NULLIF(btrim(e->>'sales_order_id'), '')::UUID,
        NULLIF(btrim(e->>'invoice_no'), ''),
        NULLIF(btrim(e->>'booking_advance_id'), '')::UUID,
        NULLIF(btrim(e->>'waiter_employee_id'), '')::UUID,
        NULLIF(btrim(e->>'notes'), ''),
        COALESCE(NULLIF(btrim(e->>'match_source'), ''), 'manual'),
        v_actor,
        now()
      FROM jsonb_array_elements(COALESCE(p_allocations, '[]'::JSONB)) AS e
      RETURNING id
    )
    SELECT COUNT(*)::INT INTO v_inserted_count FROM ins;
  END IF;

  v_unallocated := GREATEST(0::NUMERIC(12,2), ROUND((v_max_amount - v_allocated_total)::NUMERIC, 2));
  IF v_unallocated <= 0.00 THEN
    v_unallocated := 0;
    v_status := 'resolved';
  ELSIF v_allocated_total > 0 THEN
    v_status := 'partially_allocated';
  ELSE
    v_status := 'unresolved';
  END IF;

  UPDATE public.paytm_transactions
  SET
    unallocated_amount = v_unallocated,
    allocation_status = v_status,
    updated_at = now()
  WHERE id = p_paytm_txn_id;

  RETURN jsonb_build_object(
    'success', true,
    'paytm_transaction_id', p_paytm_txn_id,
    'allocated_total', v_allocated_total,
    'unallocated_amount', v_unallocated,
    'allocation_status', v_status,
    'allocations_count', v_inserted_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_replace_paytm_allocations_atomic(UUID, JSONB, UUID) FROM anon, public;
GRANT EXECUTE ON FUNCTION public.fn_replace_paytm_allocations_atomic(UUID, JSONB, UUID) TO authenticated, service_role;

-- 9. Atomic helper RPC: sync settlement summary columns strictly from paytm_settlement_entries
CREATE OR REPLACE FUNCTION public.fn_sync_paytm_settlement_summary(
  p_paytm_txn_ids UUID[]
)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_updated INT := 0;
BEGIN
  IF auth.uid() IS NOT NULL
     AND NOT public.is_admin()
     AND NOT public.has_permission('finance.sales') THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF p_paytm_txn_ids IS NULL OR array_length(p_paytm_txn_ids, 1) IS NULL THEN
    RETURN 0;
  END IF;

  WITH agg AS (
    SELECT
      t.id,
      COALESCE(SUM(se.settled_amount), 0)::NUMERIC(12,2) AS sum_settled,
      MAX(se.settled_at) AS max_settled_at,
      COUNT(se.id)::INT AS entry_count
    FROM public.paytm_transactions t
    LEFT JOIN public.paytm_settlement_entries se
      ON se.paytm_transaction_id = t.id
    WHERE t.id = ANY(p_paytm_txn_ids)
    GROUP BY t.id
  )
  UPDATE public.paytm_transactions t
  SET
    settled_amount = agg.sum_settled,
    settled_at = agg.max_settled_at,
    is_settled = (agg.entry_count > 0 AND agg.max_settled_at IS NOT NULL),
    updated_at = now()
  FROM agg
  WHERE t.id = agg.id;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_sync_paytm_settlement_summary(UUID[]) FROM anon, public;
GRANT EXECUTE ON FUNCTION public.fn_sync_paytm_settlement_summary(UUID[]) TO authenticated, service_role;
