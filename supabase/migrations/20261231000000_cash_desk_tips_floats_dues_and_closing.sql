-- Stage 2: Daily Closing & Cash Desk, 4-Mode Waiter Tips/Change, Purchase Floats,
-- Unified Cash Drawer Ledger, Advance Settlements, Due Receivables/Settlements & Blind Closings.
-- Strictly additive, idempotent, RLS-enabled, and pg-safeupdate-compliant.

-- Helper: GM / Owner / Admin check for authenticated approvals
CREATE OR REPLACE FUNCTION public.is_gm_or_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    JOIN public.roles r ON r.id = p.role_id
    WHERE p.id = auth.uid()
      AND COALESCE(p.is_active, true) = true
      AND r.name IN ('Admin', 'General Manager', 'Owner')
  );
$$;

-- 1. daily_waiter_tips (4 classifications; BorrowedChange strictly excluded from tip income)
CREATE TABLE IF NOT EXISTS public.daily_waiter_tips (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_date DATE NOT NULL,
  employee_id UUID NOT NULL REFERENCES public.employees(id),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  entry_kind TEXT NOT NULL DEFAULT 'DigitalTip' CHECK (
    entry_kind IN ('DigitalTip', 'CashTipKept', 'CashTipHeld', 'BorrowedChange')
  ),
  is_tip_income BOOLEAN GENERATED ALWAYS AS (entry_kind <> 'BorrowedChange') STORED,
  bill_no TEXT,
  notes TEXT,
  payout_status TEXT NOT NULL DEFAULT 'pending' CHECK (
    payout_status IN ('pending', 'paid', 'deferred', 'not_applicable')
  ),
  paid_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  deferred_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (deferred_amount >= 0),
  paid_on_date DATE,
  paid_at TIMESTAMPTZ,
  paid_by UUID,
  waiter_confirmed BOOLEAN NOT NULL DEFAULT false,
  unverified_payout_flag BOOLEAN NOT NULL DEFAULT false,
  unverified_payout_reason TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_daily_waiter_tips_date_emp
  ON public.daily_waiter_tips (business_date, employee_id);
CREATE INDEX IF NOT EXISTS idx_daily_waiter_tips_status_date
  ON public.daily_waiter_tips (payout_status, business_date);

ALTER TABLE public.daily_waiter_tips ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.daily_waiter_tips FROM anon, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.daily_waiter_tips TO authenticated, service_role;

DROP POLICY IF EXISTS p_select_daily_waiter_tips ON public.daily_waiter_tips;
CREATE POLICY p_select_daily_waiter_tips
  ON public.daily_waiter_tips FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR public.is_gm_or_admin()
    OR public.has_permission('operations.daily')
    OR public.has_permission('people.tips')
    OR public.has_permission('finance.sales')
  );

DROP POLICY IF EXISTS p_write_daily_waiter_tips ON public.daily_waiter_tips;
CREATE POLICY p_write_daily_waiter_tips
  ON public.daily_waiter_tips FOR ALL TO authenticated
  USING (
    public.is_admin()
    OR public.is_gm_or_admin()
    OR public.has_permission('operations.daily')
  )
  WITH CHECK (
    public.is_admin()
    OR public.is_gm_or_admin()
    OR public.has_permission('operations.daily')
  );

-- 2. purchase_floats (Imprest clearing account with 3 strict integrity constraints)
CREATE TABLE IF NOT EXISTS public.purchase_floats (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  issued_date DATE NOT NULL,
  employee_id UUID REFERENCES public.employees(id),
  staff_name TEXT NOT NULL,
  issued_amount NUMERIC(12,2) NOT NULL CHECK (issued_amount > 0),
  cash_returned NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (cash_returned >= 0),
  linked_bills_total NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (linked_bills_total >= 0),
  reimbursed_overspend NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (reimbursed_overspend >= 0),
  unaccounted_amount NUMERIC(12,2) GENERATED ALWAYS AS (
    GREATEST(0::numeric, issued_amount - linked_bills_total - cash_returned)
  ) STORED,
  overspend_due NUMERIC(12,2) GENERATED ALWAYS AS (
    GREATEST(0::numeric, (linked_bills_total + cash_returned - issued_amount) - reimbursed_overspend)
  ) STORED,
  status TEXT NOT NULL DEFAULT 'open' CHECK (
    status IN ('open', 'awaiting_bills', 'cleared', 'overspend_due')
  ),
  notes TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_float_return_le_issued CHECK (cash_returned <= issued_amount),
  CONSTRAINT chk_float_reimburse_le_overspend CHECK (
    reimbursed_overspend <= GREATEST(0::numeric, linked_bills_total + cash_returned - issued_amount)
  ),
  CONSTRAINT chk_float_cleared_exact CHECK (
    status <> 'cleared'
    OR (issued_amount + reimbursed_overspend = linked_bills_total + cash_returned)
  )
);

CREATE INDEX IF NOT EXISTS idx_purchase_floats_status_date
  ON public.purchase_floats (status, issued_date);

ALTER TABLE public.purchase_floats ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.purchase_floats FROM anon, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.purchase_floats TO authenticated, service_role;

DROP POLICY IF EXISTS p_select_purchase_floats ON public.purchase_floats;
CREATE POLICY p_select_purchase_floats
  ON public.purchase_floats FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR public.is_gm_or_admin()
    OR public.has_permission('operations.daily')
    OR public.has_permission('finance.purchases')
  );

DROP POLICY IF EXISTS p_write_purchase_floats ON public.purchase_floats;
CREATE POLICY p_write_purchase_floats
  ON public.purchase_floats FOR ALL TO authenticated
  USING (
    public.is_admin()
    OR public.is_gm_or_admin()
    OR public.has_permission('operations.daily')
  )
  WITH CHECK (
    public.is_admin()
    OR public.is_gm_or_admin()
    OR public.has_permission('operations.daily')
  );

-- 3. due_receivables & due_settlements
CREATE TABLE IF NOT EXISTS public.due_receivables (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  original_business_date DATE NOT NULL,
  sales_order_id UUID,
  invoice_no TEXT NOT NULL,
  party_type TEXT NOT NULL CHECK (party_type IN ('staff', 'landlord', 'customer')),
  employee_id UUID REFERENCES public.employees(id),
  party_name TEXT NOT NULL,
  party_phone TEXT,
  original_amount NUMERIC(12,2) NOT NULL CHECK (original_amount > 0),
  settled_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (settled_amount >= 0),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'partially_settled', 'settled')),
  notes TEXT,
  tagged_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_due_receivable_date_invoice UNIQUE (original_business_date, invoice_no)
);

CREATE INDEX IF NOT EXISTS idx_due_receivables_status_date
  ON public.due_receivables (status, original_business_date);

ALTER TABLE public.due_receivables ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.due_receivables FROM anon, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.due_receivables TO authenticated, service_role;

DROP POLICY IF EXISTS p_select_due_receivables ON public.due_receivables;
CREATE POLICY p_select_due_receivables
  ON public.due_receivables FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR public.is_gm_or_admin()
    OR public.has_permission('operations.daily')
    OR public.has_permission('finance.sales')
  );

DROP POLICY IF EXISTS p_write_due_receivables ON public.due_receivables;
CREATE POLICY p_write_due_receivables
  ON public.due_receivables FOR ALL TO authenticated
  USING (
    public.is_admin()
    OR public.is_gm_or_admin()
    OR public.has_permission('operations.daily')
  )
  WITH CHECK (
    public.is_admin()
    OR public.is_gm_or_admin()
    OR public.has_permission('operations.daily')
  );

CREATE TABLE IF NOT EXISTS public.due_settlements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  due_receivable_id UUID NOT NULL REFERENCES public.due_receivables(id) ON DELETE CASCADE,
  settled_date DATE NOT NULL,
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  settlement_mode TEXT NOT NULL CHECK (
    settlement_mode IN ('cash', 'upi', 'card', 'salary_deduction', 'rent_offset')
  ),
  paytm_transaction_id UUID REFERENCES public.paytm_transactions(id) ON DELETE SET NULL,
  salary_payment_id UUID,
  notes TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_due_settlements_receivable
  ON public.due_settlements (due_receivable_id, settled_date);

ALTER TABLE public.due_settlements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.due_settlements FROM anon, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.due_settlements TO authenticated, service_role;

DROP POLICY IF EXISTS p_select_due_settlements ON public.due_settlements;
CREATE POLICY p_select_due_settlements
  ON public.due_settlements FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR public.is_gm_or_admin()
    OR public.has_permission('operations.daily')
    OR public.has_permission('finance.sales')
  );

DROP POLICY IF EXISTS p_write_due_settlements ON public.due_settlements;
CREATE POLICY p_write_due_settlements
  ON public.due_settlements FOR ALL TO authenticated
  USING (
    public.is_admin()
    OR public.is_gm_or_admin()
    OR public.has_permission('operations.daily')
  )
  WITH CHECK (
    public.is_admin()
    OR public.is_gm_or_admin()
    OR public.has_permission('operations.daily')
  );

-- 4. daily_cash_drawer_entries (single unified cash ledger, phase-tagged)
CREATE TABLE IF NOT EXISTS public.daily_cash_drawer_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_date DATE NOT NULL,
  closing_phase TEXT NOT NULL DEFAULT 'shift' CHECK (closing_phase IN ('shift', 'closing_payout')),
  entry_type TEXT NOT NULL CHECK (
    entry_type IN (
      'expense',
      'vendor_payment',
      'staff_salary',
      'driver_commission',
      'purchase_float_out',
      'purchase_float_return',
      'purchase_float_reimburse',
      'extra_cash_in',
      'cash_advance_in',
      'old_due_cash_in',
      'advance_refund_out',
      'deferred_tip_payout',
      'cash_tip_held_in',
      'borrowed_change_in',
      'digital_tip_payout',
      'cash_tip_held_payout',
      'borrowed_change_return',
      'safe_drop'
    )
  ),
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  category_label TEXT,
  description TEXT NOT NULL,
  recipient_name TEXT,
  expense_id UUID,
  expense_category_id UUID,
  vendor_id UUID,
  vendor_payment_record_id UUID,
  employee_id UUID,
  salary_payment_id UUID,
  purchase_float_id UUID REFERENCES public.purchase_floats(id) ON DELETE SET NULL,
  booking_advance_id UUID REFERENCES public.booking_advances(id) ON DELETE SET NULL,
  due_settlement_id UUID REFERENCES public.due_settlements(id) ON DELETE SET NULL,
  waiter_tip_id UUID REFERENCES public.daily_waiter_tips(id) ON DELETE CASCADE,
  approval_status TEXT NOT NULL DEFAULT 'auto_approved' CHECK (
    approval_status IN ('auto_approved', 'pending_approval', 'approved', 'rejected')
  ),
  approved_by_user_id UUID,
  approved_at TIMESTAMPTZ,
  approval_note TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_drawer_phase_matches_type CHECK (
    (
      entry_type IN ('digital_tip_payout', 'cash_tip_held_payout', 'borrowed_change_return', 'safe_drop')
      AND closing_phase = 'closing_payout'
    )
    OR (
      entry_type NOT IN ('digital_tip_payout', 'cash_tip_held_payout', 'borrowed_change_return', 'safe_drop')
      AND closing_phase = 'shift'
    )
  ),
  CONSTRAINT chk_drawer_vendor_category CHECK (
    entry_type <> 'vendor_payment'
    OR (category_label IS NOT NULL AND length(trim(category_label)) > 0)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_drawer_waiter_tip_entry_type
  ON public.daily_cash_drawer_entries (waiter_tip_id, entry_type)
  WHERE waiter_tip_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_drawer_entries_date_phase_type
  ON public.daily_cash_drawer_entries (business_date, closing_phase, entry_type);
CREATE INDEX IF NOT EXISTS idx_drawer_entries_approval_date
  ON public.daily_cash_drawer_entries (approval_status, business_date);

ALTER TABLE public.daily_cash_drawer_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.daily_cash_drawer_entries FROM anon, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.daily_cash_drawer_entries TO authenticated, service_role;

DROP POLICY IF EXISTS p_select_daily_cash_drawer_entries ON public.daily_cash_drawer_entries;
CREATE POLICY p_select_daily_cash_drawer_entries
  ON public.daily_cash_drawer_entries FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR public.is_gm_or_admin()
    OR public.has_permission('operations.daily')
    OR public.has_permission('finance.expenses')
    OR public.has_permission('finance.sales')
  );

DROP POLICY IF EXISTS p_write_daily_cash_drawer_entries ON public.daily_cash_drawer_entries;
CREATE POLICY p_write_daily_cash_drawer_entries
  ON public.daily_cash_drawer_entries FOR ALL TO authenticated
  USING (
    public.is_admin()
    OR public.is_gm_or_admin()
    OR public.has_permission('operations.daily')
  )
  WITH CHECK (
    public.is_admin()
    OR public.is_gm_or_admin()
    OR public.has_permission('operations.daily')
  );

-- 5. booking_advance_settlements (event-day utilization & refund history)
CREATE TABLE IF NOT EXISTS public.booking_advance_settlements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_advance_id UUID NOT NULL REFERENCES public.booking_advances(id) ON DELETE CASCADE,
  business_date DATE NOT NULL,
  settlement_type TEXT NOT NULL CHECK (
    settlement_type IN ('applied_to_bill', 'cash_refund', 'paytm_refund')
  ),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  sales_order_id UUID,
  invoice_no TEXT,
  paytm_transaction_id UUID REFERENCES public.paytm_transactions(id) ON DELETE SET NULL,
  notes TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_adv_settlement_invoice_req CHECK (
    settlement_type <> 'applied_to_bill'
    OR (invoice_no IS NOT NULL AND length(trim(invoice_no)) > 0)
  )
);

CREATE INDEX IF NOT EXISTS idx_booking_adv_settlements_adv_date
  ON public.booking_advance_settlements (booking_advance_id, business_date);

ALTER TABLE public.booking_advance_settlements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.booking_advance_settlements FROM anon, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.booking_advance_settlements TO authenticated, service_role;

DROP POLICY IF EXISTS p_select_booking_adv_settlements ON public.booking_advance_settlements;
CREATE POLICY p_select_booking_adv_settlements
  ON public.booking_advance_settlements FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR public.is_gm_or_admin()
    OR public.has_permission('operations.daily')
    OR public.has_permission('finance.sales')
  );

DROP POLICY IF EXISTS p_write_booking_adv_settlements ON public.booking_advance_settlements;
CREATE POLICY p_write_booking_adv_settlements
  ON public.booking_advance_settlements FOR ALL TO authenticated
  USING (
    public.is_admin()
    OR public.is_gm_or_admin()
    OR public.has_permission('operations.daily')
  )
  WITH CHECK (
    public.is_admin()
    OR public.is_gm_or_admin()
    OR public.has_permission('operations.daily')
  );

-- 6. daily_cash_closings (immutable blind count, provisional vs final separation)
CREATE TABLE IF NOT EXISTS public.daily_cash_closings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_date DATE NOT NULL UNIQUE,
  opening_float NUMERIC(12,2) NOT NULL DEFAULT 0,
  opening_float_audit JSONB,
  outdoor_handover_memo NUMERIC(12,2),
  denominations JSONB,
  blind_count_submitted_at TIMESTAMPTZ,
  counted_cash_before_tips NUMERIC(12,2),
  original_blind_count JSONB,
  recount_history JSONB NOT NULL DEFAULT '[]'::JSONB,
  provisional_estimated_cash_sales NUMERIC(12,2),
  provisional_expected_cash NUMERIC(12,2),
  provisional_over_short NUMERIC(12,2),
  final_cash_sales NUMERIC(12,2),
  final_expected_cash NUMERIC(12,2),
  final_over_short NUMERIC(12,2),
  variance_note TEXT,
  digital_tips_paid NUMERIC(12,2) NOT NULL DEFAULT 0,
  cash_tips_held_paid NUMERIC(12,2) NOT NULL DEFAULT 0,
  borrowed_change_returned NUMERIC(12,2) NOT NULL DEFAULT 0,
  deferred_tips_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  safe_drop NUMERIC(12,2) NOT NULL DEFAULT 0,
  closing_cash_after_tips NUMERIC(12,2),
  paytm_net_txn_value NUMERIC(12,2) NOT NULL DEFAULT 0,
  paytm_expected_net_payable NUMERIC(12,2) NOT NULL DEFAULT 0,
  paytm_mdr_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  petpooja_mode_mismatch NUMERIC(12,2) NOT NULL DEFAULT 0,
  unresolved_paytm_count INTEGER NOT NULL DEFAULT 0,
  unresolved_paytm_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  tip_allocation_gap NUMERIC(12,2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'counted', 'provisional', 'final')),
  closed_by UUID,
  closed_at TIMESTAMPTZ,
  finalized_by UUID,
  finalized_at TIMESTAMPTZ,
  reopen_history JSONB NOT NULL DEFAULT '[]'::JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.daily_cash_closings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.daily_cash_closings FROM anon, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.daily_cash_closings TO authenticated, service_role;

DROP POLICY IF EXISTS p_select_daily_cash_closings ON public.daily_cash_closings;
CREATE POLICY p_select_daily_cash_closings
  ON public.daily_cash_closings FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR public.is_gm_or_admin()
    OR public.has_permission('operations.daily')
    OR public.has_permission('finance.sales')
    OR public.has_permission('finance.profitability')
  );

DROP POLICY IF EXISTS p_write_daily_cash_closings ON public.daily_cash_closings;
CREATE POLICY p_write_daily_cash_closings
  ON public.daily_cash_closings FOR ALL TO authenticated
  USING (
    public.is_admin()
    OR public.is_gm_or_admin()
    OR public.has_permission('operations.daily')
  )
  WITH CHECK (
    public.is_admin()
    OR public.is_gm_or_admin()
    OR public.has_permission('operations.daily')
  );

-- 7. Additive columns on existing public.expenses (real live table name)
ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS approval_status TEXT NOT NULL DEFAULT 'auto_approved',
  ADD COLUMN IF NOT EXISTS approved_by_user_id UUID,
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cash_drawer_entry_id UUID;

-- 8. Seed non-fuel everyday operating expense categories (NO Fuel/Petrol/Diesel/LPG/Coal!)
INSERT INTO public.expense_categories (name, name_hi, display_order, is_active) VALUES
  ('Camel Care', 'ऊँट देखभाल', 20, true),
  ('Maintenance & Repairs', 'मरम्मत और रखरखाव', 21, true),
  ('Conveyance', 'आना-जाना / किराया', 22, true),
  ('Staff Room Rent & Welfare', 'स्टाफ कमरा व सुविधाएं', 23, true),
  ('Laundry', 'लॉन्ड्री / धुलाई', 24, true),
  ('DJ & Events', 'डीजे और इवेंट्स', 25, true),
  ('Stationery', 'स्टेशनरी', 26, true),
  ('Flowers & Decor', 'फूल और सजावट', 27, true),
  ('Paan & Kulhad', 'पान और कुल्हड़', 28, true),
  ('Bank / UPI Charges', 'बैंक / UPI चार्ज', 29, true)
ON CONFLICT (name) DO NOTHING;

-- 9. Helper RPC: recompute purchase_float status strictly from generated columns
CREATE OR REPLACE FUNCTION public.fn_sync_purchase_float_status(p_float_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.purchase_floats%ROWTYPE;
  v_new_status TEXT;
BEGIN
  SELECT * INTO v_row
  FROM public.purchase_floats
  WHERE id = p_float_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PURCHASE_FLOAT_NOT_FOUND';
  END IF;

  IF (v_row.issued_amount + v_row.reimbursed_overspend) = (v_row.linked_bills_total + v_row.cash_returned) THEN
    v_new_status := 'cleared';
  ELSIF v_row.overspend_due > 0 THEN
    v_new_status := 'overspend_due';
  ELSIF v_row.linked_bills_total > 0 OR v_row.cash_returned > 0 THEN
    v_new_status := 'awaiting_bills';
  ELSE
    v_new_status := 'open';
  END IF;

  UPDATE public.purchase_floats
  SET status = v_new_status,
      updated_at = now()
  WHERE id = p_float_id;

  RETURN jsonb_build_object(
    'id', p_float_id,
    'status', v_new_status,
    'unaccounted_amount', v_row.unaccounted_amount,
    'overspend_due', v_row.overspend_due
  );
END;
$$;

-- 10. Atomic RPC: record waiter tip / held tip / borrowed change (+ linked shift drawer inflow)
CREATE OR REPLACE FUNCTION public.fn_record_waiter_tip_atomic(
  p_business_date DATE,
  p_employee_id UUID,
  p_amount NUMERIC,
  p_entry_kind TEXT,
  p_bill_no TEXT DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_user_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tip public.daily_waiter_tips%ROWTYPE;
  v_emp_name TEXT;
  v_payout_status TEXT;
  v_drawer_id UUID;
  v_entry_type TEXT;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT';
  END IF;
  IF p_entry_kind NOT IN ('DigitalTip', 'CashTipKept', 'CashTipHeld', 'BorrowedChange') THEN
    RAISE EXCEPTION 'INVALID_ENTRY_KIND: %', p_entry_kind;
  END IF;

  SELECT name INTO v_emp_name FROM public.employees WHERE id = p_employee_id;
  IF v_emp_name IS NULL THEN
    RAISE EXCEPTION 'EMPLOYEE_NOT_FOUND';
  END IF;

  v_payout_status := CASE WHEN p_entry_kind = 'CashTipKept' THEN 'not_applicable' ELSE 'pending' END;

  INSERT INTO public.daily_waiter_tips (
    business_date, employee_id, amount, entry_kind, bill_no, notes,
    payout_status, created_by
  ) VALUES (
    p_business_date, p_employee_id, round(p_amount, 2), p_entry_kind,
    NULLIF(trim(COALESCE(p_bill_no, '')), ''),
    NULLIF(trim(COALESCE(p_notes, '')), ''),
    v_payout_status, p_user_id
  )
  RETURNING * INTO v_tip;

  IF p_entry_kind IN ('CashTipHeld', 'BorrowedChange') THEN
    v_entry_type := CASE WHEN p_entry_kind = 'CashTipHeld' THEN 'cash_tip_held_in' ELSE 'borrowed_change_in' END;
    INSERT INTO public.daily_cash_drawer_entries (
      business_date, closing_phase, entry_type, direction, amount,
      description, recipient_name, employee_id, waiter_tip_id,
      approval_status, created_by
    ) VALUES (
      p_business_date, 'shift', v_entry_type, 'in', round(p_amount, 2),
      CASE WHEN p_entry_kind = 'CashTipHeld' THEN 'Cash tip held in drawer' ELSE 'Borrowed change from waiter' END,
      v_emp_name, p_employee_id, v_tip.id,
      'auto_approved', p_user_id
    )
    RETURNING id INTO v_drawer_id;
  END IF;

  RETURN jsonb_build_object(
    'tip_id', v_tip.id,
    'entry_kind', v_tip.entry_kind,
    'is_tip_income', v_tip.is_tip_income,
    'payout_status', v_tip.payout_status,
    'drawer_entry_id', v_drawer_id
  );
END;
$$;

-- 11. Atomic RPC: settle waiter tip payout (closing payout, defer, or pay prior-day deferred in shift)
CREATE OR REPLACE FUNCTION public.fn_settle_waiter_tip_payout_atomic(
  p_tip_id UUID,
  p_payout_business_date DATE,
  p_action TEXT,
  p_waiter_confirmed BOOLEAN DEFAULT false,
  p_unverified_flag BOOLEAN DEFAULT false,
  p_unverified_reason TEXT DEFAULT NULL,
  p_user_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tip public.daily_waiter_tips%ROWTYPE;
  v_emp_name TEXT;
  v_drawer_id UUID;
  v_phase TEXT;
  v_entry_type TEXT;
  v_pay_amt NUMERIC(12,2);
  v_desc TEXT;
BEGIN
  SELECT * INTO v_tip
  FROM public.daily_waiter_tips
  WHERE id = p_tip_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'WAITER_TIP_NOT_FOUND';
  END IF;
  IF v_tip.entry_kind = 'CashTipKept' THEN
    RAISE EXCEPTION 'CASH_TIP_KEPT_NOT_PAYABLE';
  END IF;
  IF v_tip.payout_status = 'paid' THEN
    RAISE EXCEPTION 'TIP_ALREADY_PAID';
  END IF;

  SELECT name INTO v_emp_name FROM public.employees WHERE id = v_tip.employee_id;

  IF p_action = 'defer' THEN
    UPDATE public.daily_waiter_tips
    SET payout_status = 'deferred',
        deferred_amount = v_tip.amount,
        paid_amount = 0,
        paid_on_date = NULL,
        paid_at = NULL,
        paid_by = NULL,
        waiter_confirmed = false
    WHERE id = p_tip_id;

    RETURN jsonb_build_object(
      'tip_id', p_tip_id,
      'payout_status', 'deferred',
      'deferred_amount', v_tip.amount,
      'drawer_entry_id', NULL
    );
  ELSIF p_action = 'pay_at_closing' THEN
    v_phase := 'closing_payout';
    v_entry_type := CASE v_tip.entry_kind
      WHEN 'DigitalTip' THEN 'digital_tip_payout'
      WHEN 'CashTipHeld' THEN 'cash_tip_held_payout'
      WHEN 'BorrowedChange' THEN 'borrowed_change_return'
    END;
    v_pay_amt := v_tip.amount;
    v_desc := CASE v_tip.entry_kind
      WHEN 'DigitalTip' THEN 'Digital tip payout at closing'
      WHEN 'CashTipHeld' THEN 'Cash tip held returned at closing'
      WHEN 'BorrowedChange' THEN 'Borrowed change returned at closing'
    END;
  ELSIF p_action = 'pay_deferred_in_shift' THEN
    IF v_tip.payout_status <> 'deferred' THEN
      RAISE EXCEPTION 'TIP_NOT_DEFERRED';
    END IF;
    v_phase := 'shift';
    v_entry_type := 'deferred_tip_payout';
    v_pay_amt := CASE WHEN v_tip.deferred_amount > 0 THEN v_tip.deferred_amount ELSE v_tip.amount END;
    v_desc := 'Prior-day deferred tip payout (' || to_char(v_tip.business_date, 'YYYY-MM-DD') || ')';
  ELSE
    RAISE EXCEPTION 'INVALID_PAYOUT_ACTION: %', p_action;
  END IF;

  INSERT INTO public.daily_cash_drawer_entries (
    business_date, closing_phase, entry_type, direction, amount,
    description, recipient_name, employee_id, waiter_tip_id,
    approval_status, created_by
  ) VALUES (
    p_payout_business_date, v_phase, v_entry_type, 'out', round(v_pay_amt, 2),
    v_desc, COALESCE(v_emp_name, 'Waiter'), v_tip.employee_id, p_tip_id,
    'auto_approved', p_user_id
  )
  RETURNING id INTO v_drawer_id;

  UPDATE public.daily_waiter_tips
  SET payout_status = 'paid',
      paid_amount = round(v_pay_amt, 2),
      deferred_amount = 0,
      paid_on_date = p_payout_business_date,
      paid_at = now(),
      paid_by = p_user_id,
      waiter_confirmed = COALESCE(p_waiter_confirmed, false),
      unverified_payout_flag = COALESCE(p_unverified_flag, false),
      unverified_payout_reason = NULLIF(trim(COALESCE(p_unverified_reason, '')), '')
  WHERE id = p_tip_id;

  RETURN jsonb_build_object(
    'tip_id', p_tip_id,
    'payout_status', 'paid',
    'paid_amount', round(v_pay_amt, 2),
    'paid_on_date', p_payout_business_date,
    'drawer_entry_id', v_drawer_id
  );
END;
$$;

-- 12. Atomic RPC: settle or refund booking advance (+ optional cash_refund drawer entry)
CREATE OR REPLACE FUNCTION public.fn_record_advance_settlement_atomic(
  p_advance_id UUID,
  p_business_date DATE,
  p_settlement_type TEXT,
  p_amount NUMERIC,
  p_invoice_no TEXT DEFAULT NULL,
  p_sales_order_id UUID DEFAULT NULL,
  p_paytm_txn_id UUID DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_user_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_adv public.booking_advances%ROWTYPE;
  v_remaining NUMERIC(12,2);
  v_new_utilized NUMERIC(12,2);
  v_new_refunded NUMERIC(12,2);
  v_new_status TEXT;
  v_settlement_id UUID;
  v_drawer_id UUID;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'INVALID_SETTLEMENT_AMOUNT';
  END IF;
  IF p_settlement_type NOT IN ('applied_to_bill', 'cash_refund', 'paytm_refund') THEN
    RAISE EXCEPTION 'INVALID_SETTLEMENT_TYPE: %', p_settlement_type;
  END IF;
  IF p_settlement_type = 'applied_to_bill' AND length(trim(COALESCE(p_invoice_no, ''))) = 0 THEN
    RAISE EXCEPTION 'INVOICE_NO_REQUIRED';
  END IF;

  SELECT * INTO v_adv
  FROM public.booking_advances
  WHERE id = p_advance_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'BOOKING_ADVANCE_NOT_FOUND';
  END IF;

  v_remaining := round(v_adv.amount - v_adv.amount_utilized - v_adv.amount_refunded, 2);
  IF round(p_amount, 2) > v_remaining THEN
    RAISE EXCEPTION 'ADVANCE_OVER_SETTLED: requested %, remaining %', p_amount, v_remaining;
  END IF;

  INSERT INTO public.booking_advance_settlements (
    booking_advance_id, business_date, settlement_type, amount,
    sales_order_id, invoice_no, paytm_transaction_id, notes, created_by
  ) VALUES (
    p_advance_id, p_business_date, p_settlement_type, round(p_amount, 2),
    p_sales_order_id,
    NULLIF(trim(COALESCE(p_invoice_no, '')), ''),
    p_paytm_txn_id,
    NULLIF(trim(COALESCE(p_notes, '')), ''),
    p_user_id
  )
  RETURNING id INTO v_settlement_id;

  IF p_settlement_type = 'cash_refund' THEN
    INSERT INTO public.daily_cash_drawer_entries (
      business_date, closing_phase, entry_type, direction, amount,
      description, recipient_name, booking_advance_id,
      approval_status, created_by
    ) VALUES (
      p_business_date, 'shift', 'advance_refund_out', 'out', round(p_amount, 2),
      COALESCE(NULLIF(trim(COALESCE(p_notes, '')), ''), 'Booking advance cash refund'),
      COALESCE(v_adv.guest_name, v_adv.payer_vpa, 'Guest'),
      p_advance_id, 'auto_approved', p_user_id
    )
    RETURNING id INTO v_drawer_id;
  END IF;

  v_new_utilized := v_adv.amount_utilized + CASE WHEN p_settlement_type = 'applied_to_bill' THEN round(p_amount, 2) ELSE 0 END;
  v_new_refunded := v_adv.amount_refunded + CASE WHEN p_settlement_type IN ('cash_refund', 'paytm_refund') THEN round(p_amount, 2) ELSE 0 END;

  IF (v_new_utilized + v_new_refunded) >= v_adv.amount - 0.009 THEN
    v_new_status := CASE WHEN v_new_utilized > 0 THEN 'settled' ELSE 'refunded' END;
  ELSIF (v_new_utilized + v_new_refunded) > 0 THEN
    v_new_status := 'partially_settled';
  ELSE
    v_new_status := 'held';
  END IF;

  UPDATE public.booking_advances
  SET amount_utilized = v_new_utilized,
      amount_refunded = v_new_refunded,
      lifecycle_status = v_new_status,
      updated_at = now()
  WHERE id = p_advance_id;

  RETURN jsonb_build_object(
    'settlement_id', v_settlement_id,
    'drawer_entry_id', v_drawer_id,
    'amount_utilized', v_new_utilized,
    'amount_refunded', v_new_refunded,
    'lifecycle_status', v_new_status
  );
END;
$$;

-- 13. Atomic RPC: submit blind cash count (server denomination check, immutable first count, Admin-only float override)
CREATE OR REPLACE FUNCTION public.fn_submit_blind_cash_count_atomic(
  p_business_date DATE,
  p_denominations JSONB,
  p_counted_cash NUMERIC DEFAULT NULL,
  p_outdoor_memo NUMERIC DEFAULT NULL,
  p_recount_reason TEXT DEFAULT NULL,
  p_opening_float_override NUMERIC DEFAULT NULL,
  p_opening_override_reason TEXT DEFAULT NULL,
  p_user_id UUID DEFAULT NULL,
  p_caller_is_admin BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_d500 INT; v_d200 INT; v_d100 INT; v_d50 INT; v_d20 INT; v_d10 INT;
  v_coins NUMERIC(12,2);
  v_computed_cash NUMERIC(12,2);
  v_carried_float NUMERIC(12,2) := 0;
  v_effective_opening NUMERIC(12,2);
  v_override_audit JSONB := NULL;
  v_existing public.daily_cash_closings%ROWTYPE;
  v_has_existing BOOLEAN := false;
  v_snapshot JSONB;
  v_recount_history JSONB;
BEGIN
  v_d500 := COALESCE((p_denominations->>'500')::INT, 0);
  v_d200 := COALESCE((p_denominations->>'200')::INT, 0);
  v_d100 := COALESCE((p_denominations->>'100')::INT, 0);
  v_d50  := COALESCE((p_denominations->>'50')::INT, 0);
  v_d20  := COALESCE((p_denominations->>'20')::INT, 0);
  v_d10  := COALESCE((p_denominations->>'10')::INT, 0);
  v_coins := round(COALESCE((p_denominations->>'coins')::NUMERIC, 0), 2);

  IF v_d500 < 0 OR v_d200 < 0 OR v_d100 < 0 OR v_d50 < 0 OR v_d20 < 0 OR v_d10 < 0 OR v_coins < 0 THEN
    RAISE EXCEPTION 'INVALID_DENOMINATION_COUNT';
  END IF;

  v_computed_cash := round(
    (v_d500 * 500 + v_d200 * 200 + v_d100 * 100 + v_d50 * 50 + v_d20 * 20 + v_d10 * 10)::NUMERIC + v_coins,
    2
  );

  IF p_counted_cash IS NOT NULL AND ABS(round(p_counted_cash, 2) - v_computed_cash) > 0.009 THEN
    RAISE EXCEPTION 'DENOMINATION_SUM_MISMATCH: expected %, received %', v_computed_cash, p_counted_cash;
  END IF;

  -- Strictly auto-carry opening float from most recent prior closing
  SELECT COALESCE(closing_cash_after_tips, 0) INTO v_carried_float
  FROM public.daily_cash_closings
  WHERE business_date < p_business_date
    AND closing_cash_after_tips IS NOT NULL
  ORDER BY business_date DESC
  LIMIT 1;
  v_carried_float := COALESCE(v_carried_float, 0);

  IF p_opening_float_override IS NOT NULL THEN
    IF NOT (COALESCE(p_caller_is_admin, false) OR public.is_admin()) THEN
      RAISE EXCEPTION 'OPENING_FLOAT_OVERRIDE_FORBIDDEN';
    END IF;
    IF length(trim(COALESCE(p_opening_override_reason, ''))) = 0 THEN
      RAISE EXCEPTION 'OPENING_FLOAT_OVERRIDE_REASON_REQUIRED';
    END IF;
    v_effective_opening := round(p_opening_float_override, 2);
    v_override_audit := jsonb_build_object(
      'carried_float', v_carried_float,
      'override_float', v_effective_opening,
      'reason', trim(p_opening_override_reason),
      'overridden_by', p_user_id,
      'overridden_at', now()
    );
  ELSE
    v_effective_opening := v_carried_float;
  END IF;

  v_snapshot := jsonb_build_object(
    '500', v_d500, '200', v_d200, '100', v_d100,
    '50', v_d50, '20', v_d20, '10', v_d10, 'coins', v_coins
  );

  SELECT * INTO v_existing
  FROM public.daily_cash_closings
  WHERE business_date = p_business_date
  FOR UPDATE;
  v_has_existing := FOUND;

  IF NOT v_has_existing THEN
    INSERT INTO public.daily_cash_closings (
      business_date, opening_float, opening_float_audit, outdoor_handover_memo,
      denominations, blind_count_submitted_at, counted_cash_before_tips,
      original_blind_count, recount_history, status, updated_at
    ) VALUES (
      p_business_date, v_effective_opening, v_override_audit, p_outdoor_memo,
      v_snapshot, now(), v_computed_cash,
      jsonb_build_object(
        'counted_cash', v_computed_cash,
        'denominations', v_snapshot,
        'submitted_by', p_user_id,
        'submitted_at', now()
      ),
      '[]'::JSONB,
      'counted',
      now()
    );
  ELSIF v_existing.original_blind_count IS NULL THEN
    -- First blind count on an existing 'open' row
    UPDATE public.daily_cash_closings
    SET opening_float = CASE WHEN p_opening_float_override IS NOT NULL THEN v_effective_opening ELSE COALESCE(v_existing.opening_float, v_effective_opening) END,
        opening_float_audit = COALESCE(v_override_audit, v_existing.opening_float_audit),
        outdoor_handover_memo = COALESCE(p_outdoor_memo, v_existing.outdoor_handover_memo),
        denominations = v_snapshot,
        blind_count_submitted_at = now(),
        counted_cash_before_tips = v_computed_cash,
        original_blind_count = jsonb_build_object(
          'counted_cash', v_computed_cash,
          'denominations', v_snapshot,
          'submitted_by', p_user_id,
          'submitted_at', now()
        ),
        status = CASE WHEN status = 'open' THEN 'counted' ELSE status END,
        updated_at = now()
    WHERE business_date = p_business_date;
  ELSE
    -- Recount: MUST include reason; NEVER mutates original_blind_count!
    IF length(trim(COALESCE(p_recount_reason, ''))) = 0 THEN
      RAISE EXCEPTION 'RECOUNT_REASON_REQUIRED';
    END IF;
    v_recount_history := COALESCE(v_existing.recount_history, '[]'::JSONB) || jsonb_build_array(
      jsonb_build_object(
        'counted_cash', v_computed_cash,
        'denominations', v_snapshot,
        'reason', trim(p_recount_reason),
        'recounted_by', p_user_id,
        'recounted_at', now()
      )
    );
    UPDATE public.daily_cash_closings
    SET opening_float = CASE WHEN p_opening_float_override IS NOT NULL THEN v_effective_opening ELSE v_existing.opening_float END,
        opening_float_audit = COALESCE(v_override_audit, v_existing.opening_float_audit),
        outdoor_handover_memo = COALESCE(p_outdoor_memo, v_existing.outdoor_handover_memo),
        denominations = v_snapshot,
        counted_cash_before_tips = v_computed_cash,
        recount_history = v_recount_history,
        updated_at = now()
    WHERE business_date = p_business_date;
  END IF;

  RETURN jsonb_build_object(
    'business_date', p_business_date,
    'counted_cash_before_tips', v_computed_cash,
    'opening_float', v_effective_opening,
    'carried_float', v_carried_float,
    'is_recount', (v_has_existing AND v_existing.original_blind_count IS NOT NULL)
  );
END;
$$;

-- 14. Atomic RPC: create cash drawer entry + canonical linked record in one transaction
CREATE OR REPLACE FUNCTION public.fn_create_cash_drawer_entry_atomic(
  p_payload JSONB,
  p_user_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_business_date DATE;
  v_entry_type TEXT;
  v_closing_phase TEXT;
  v_direction TEXT;
  v_amount NUMERIC(12,2);
  v_category_label TEXT;
  v_description TEXT;
  v_recipient TEXT;
  v_expense_cat_id UUID;
  v_vendor_id UUID;
  v_employee_id UUID;
  v_float_id UUID;
  v_due_id UUID;
  v_cash_pm_id UUID;
  v_self_limit NUMERIC(12,2) := 1000;
  v_approval_status TEXT := 'auto_approved';
  v_expense_id UUID;
  v_vendor_pay_id UUID;
  v_salary_pay_id UUID;
  v_adv_id UUID;
  v_due_settle_id UUID;
  v_drawer_id UUID;
  v_emp_name TEXT;
  v_vendor_name TEXT;
  v_due_row public.due_receivables%ROWTYPE;
BEGIN
  v_business_date := (p_payload->>'business_date')::DATE;
  v_entry_type := trim(COALESCE(p_payload->>'entry_type', ''));
  v_amount := round(COALESCE((p_payload->>'amount')::NUMERIC, 0), 2);
  v_category_label := NULLIF(trim(COALESCE(p_payload->>'category_label', '')), '');
  v_description := NULLIF(trim(COALESCE(p_payload->>'description', '')), '');
  v_recipient := NULLIF(trim(COALESCE(p_payload->>'recipient_name', '')), '');

  IF v_business_date IS NULL OR v_amount <= 0 THEN
    RAISE EXCEPTION 'INVALID_DRAWER_ENTRY';
  END IF;
  IF v_description IS NULL THEN
    v_description := initcap(replace(v_entry_type, '_', ' '));
  END IF;

  -- Determine canonical phase & direction server-side
  IF v_entry_type IN ('digital_tip_payout', 'cash_tip_held_payout', 'borrowed_change_return', 'safe_drop') THEN
    v_closing_phase := 'closing_payout';
    v_direction := 'out';
  ELSIF v_entry_type IN ('extra_cash_in', 'cash_advance_in', 'old_due_cash_in', 'purchase_float_return', 'cash_tip_held_in', 'borrowed_change_in') THEN
    v_closing_phase := 'shift';
    v_direction := 'in';
  ELSE
    v_closing_phase := 'shift';
    v_direction := 'out';
  END IF;

  SELECT id INTO v_cash_pm_id FROM public.payment_methods WHERE lower(name) = 'cash' LIMIT 1;

  -- Canonical linked record creation per entry_type
  IF v_entry_type = 'expense' THEN
    v_expense_cat_id := NULLIF(p_payload->>'expense_category_id', '')::UUID;
    IF v_expense_cat_id IS NULL THEN
      RAISE EXCEPTION 'EXPENSE_CATEGORY_REQUIRED';
    END IF;
    SELECT COALESCE((value)::TEXT::NUMERIC, 1000) INTO v_self_limit
    FROM public.system_settings WHERE key = 'cashier_self_expense_limit';
    v_self_limit := COALESCE(v_self_limit, 1000);
    v_approval_status := CASE WHEN v_amount > v_self_limit THEN 'pending_approval' ELSE 'auto_approved' END;

    INSERT INTO public.expenses (
      business_date, expense_date, category_id, description, amount,
      payment_method_id, paid_to, approved_by, notes, recorded_by, approval_status
    ) VALUES (
      v_business_date, v_business_date, v_expense_cat_id, v_description, v_amount,
      v_cash_pm_id, v_recipient,
      CASE WHEN v_approval_status = 'auto_approved' THEN 'Self (Within Limit)' ELSE NULL END,
      NULLIF(trim(COALESCE(p_payload->>'notes', '')), ''),
      p_user_id, v_approval_status
    )
    RETURNING id INTO v_expense_id;

  ELSIF v_entry_type = 'vendor_payment' THEN
    v_vendor_id := NULLIF(p_payload->>'vendor_id', '')::UUID;
    IF v_vendor_id IS NULL THEN
      RAISE EXCEPTION 'VENDOR_REQUIRED';
    END IF;
    IF v_category_label IS NULL THEN
      RAISE EXCEPTION 'VENDOR_CATEGORY_REQUIRED';
    END IF;
    SELECT name INTO v_vendor_name FROM public.vendors WHERE id = v_vendor_id;
    v_recipient := COALESCE(v_recipient, v_vendor_name, 'Vendor');

    INSERT INTO public.vendor_payments (
      payment_number, vendor_id, payment_date, business_date, amount,
      payment_method_id, notes, created_by
    ) VALUES (
      'CD-' || to_char(v_business_date, 'YYYYMMDD') || '-' || upper(substring(gen_random_uuid()::TEXT, 1, 6)),
      v_vendor_id, v_business_date, v_business_date, v_amount,
      v_cash_pm_id,
      COALESCE(v_category_label, '') || CASE WHEN v_description IS NOT NULL THEN ' — ' || v_description ELSE '' END,
      p_user_id
    )
    RETURNING id INTO v_vendor_pay_id;

  ELSIF v_entry_type = 'staff_salary' THEN
    v_employee_id := NULLIF(p_payload->>'employee_id', '')::UUID;
    IF v_employee_id IS NULL THEN
      RAISE EXCEPTION 'EMPLOYEE_REQUIRED';
    END IF;
    SELECT name INTO v_emp_name FROM public.employees WHERE id = v_employee_id;
    v_recipient := COALESCE(v_recipient, v_emp_name, 'Staff');

    INSERT INTO public.employee_salary_payments (
      employee_id, payment_date, salary_month, amount, payment_method,
      payment_type, notes, recorded_by
    ) VALUES (
      v_employee_id, v_business_date, to_char(v_business_date, 'YYYY-MM'),
      v_amount, 'Cash',
      COALESCE(NULLIF(trim(COALESCE(p_payload->>'salary_payment_type', '')), ''), 'Advance'),
      v_description, p_user_id
    )
    RETURNING id INTO v_salary_pay_id;

  ELSIF v_entry_type = 'purchase_float_out' THEN
    v_employee_id := NULLIF(p_payload->>'employee_id', '')::UUID;
    IF v_employee_id IS NOT NULL THEN
      SELECT name INTO v_emp_name FROM public.employees WHERE id = v_employee_id;
    END IF;
    v_recipient := COALESCE(v_recipient, v_emp_name, 'Staff');

    INSERT INTO public.purchase_floats (
      issued_date, employee_id, staff_name, issued_amount, status, notes, created_by
    ) VALUES (
      v_business_date, v_employee_id, v_recipient, v_amount, 'open', v_description, p_user_id
    )
    RETURNING id INTO v_float_id;

  ELSIF v_entry_type = 'purchase_float_return' THEN
    v_float_id := NULLIF(p_payload->>'purchase_float_id', '')::UUID;
    IF v_float_id IS NULL THEN
      RAISE EXCEPTION 'PURCHASE_FLOAT_ID_REQUIRED';
    END IF;
    UPDATE public.purchase_floats
    SET cash_returned = cash_returned + v_amount,
        updated_at = now()
    WHERE id = v_float_id;
    PERFORM public.fn_sync_purchase_float_status(v_float_id);

  ELSIF v_entry_type = 'purchase_float_reimburse' THEN
    v_float_id := NULLIF(p_payload->>'purchase_float_id', '')::UUID;
    IF v_float_id IS NULL THEN
      RAISE EXCEPTION 'PURCHASE_FLOAT_ID_REQUIRED';
    END IF;
    UPDATE public.purchase_floats
    SET reimbursed_overspend = reimbursed_overspend + v_amount,
        updated_at = now()
    WHERE id = v_float_id;
    PERFORM public.fn_sync_purchase_float_status(v_float_id);

  ELSIF v_entry_type = 'cash_advance_in' THEN
    INSERT INTO public.booking_advances (
      received_date, event_date, guest_name, guest_phone, amount,
      payment_mode, assignment_status, lifecycle_status, notes, created_by
    ) VALUES (
      v_business_date,
      NULLIF(p_payload->>'event_date', '')::DATE,
      v_recipient,
      NULLIF(trim(COALESCE(p_payload->>'guest_phone', '')), ''),
      v_amount, 'Cash',
      CASE WHEN v_recipient IS NOT NULL THEN 'assigned' ELSE 'unassigned' END,
      'held', v_description, p_user_id
    )
    RETURNING id INTO v_adv_id;

  ELSIF v_entry_type = 'old_due_cash_in' THEN
    v_due_id := NULLIF(p_payload->>'due_receivable_id', '')::UUID;
    IF v_due_id IS NOT NULL THEN
      SELECT * INTO v_due_row FROM public.due_receivables WHERE id = v_due_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'DUE_RECEIVABLE_NOT_FOUND';
      END IF;
      IF v_amount > (v_due_row.original_amount - v_due_row.settled_amount) + 0.009 THEN
        RAISE EXCEPTION 'DUE_OVER_SETTLED';
      END IF;
      INSERT INTO public.due_settlements (
        due_receivable_id, settled_date, amount, settlement_mode, notes, created_by
      ) VALUES (
        v_due_id, v_business_date, v_amount, 'cash', v_description, p_user_id
      )
      RETURNING id INTO v_due_settle_id;

      UPDATE public.due_receivables
      SET settled_amount = settled_amount + v_amount,
          status = CASE
            WHEN (settled_amount + v_amount) >= original_amount - 0.009 THEN 'settled'
            ELSE 'partially_settled'
          END
      WHERE id = v_due_id;
      v_recipient := COALESCE(v_recipient, v_due_row.party_name);
    END IF;
  END IF;

  INSERT INTO public.daily_cash_drawer_entries (
    business_date, closing_phase, entry_type, direction, amount,
    category_label, description, recipient_name,
    expense_id, expense_category_id, vendor_id, vendor_payment_record_id,
    employee_id, salary_payment_id, purchase_float_id, booking_advance_id,
    due_settlement_id, approval_status, created_by
  ) VALUES (
    v_business_date, v_closing_phase, v_entry_type, v_direction, v_amount,
    v_category_label, v_description, v_recipient,
    v_expense_id, v_expense_cat_id, v_vendor_id, v_vendor_pay_id,
    v_employee_id, v_salary_pay_id, v_float_id, v_adv_id,
    v_due_settle_id, v_approval_status, p_user_id
  )
  RETURNING id INTO v_drawer_id;

  IF v_expense_id IS NOT NULL THEN
    UPDATE public.expenses
    SET cash_drawer_entry_id = v_drawer_id
    WHERE id = v_expense_id;
  END IF;

  RETURN jsonb_build_object(
    'drawer_entry_id', v_drawer_id,
    'entry_type', v_entry_type,
    'closing_phase', v_closing_phase,
    'direction', v_direction,
    'approval_status', v_approval_status,
    'expense_id', v_expense_id,
    'vendor_payment_record_id', v_vendor_pay_id,
    'salary_payment_id', v_salary_pay_id,
    'purchase_float_id', v_float_id,
    'booking_advance_id', v_adv_id,
    'due_settlement_id', v_due_settle_id
  );
END;
$$;
