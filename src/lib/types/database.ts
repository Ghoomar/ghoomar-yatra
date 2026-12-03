export type RoleName = 
  | 'Admin'
  | 'Owner'
  | 'General Manager'
  | 'Accountant'
  | 'Cashier'
  | 'Storekeeper'
  | 'Department Head'
  | 'Gate Staff'
  | 'Viewer';

export interface UserProfile {
  id: string;
  full_name: string;
  email: string;
  phone?: string | null;
  role_id: string;
  role?: { id: string; name: RoleName; name_hi?: string };
  locale?: 'en' | 'hi';
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface InventoryItemPosition {
  item_id: string;
  item_code: string;
  name: string;
  name_hi?: string | null;
  category_id: string;
  category_name?: string;
  category_name_hi?: string | null;
  inventory_class: 'Food Raw Material' | 'Non-Food Consumable' | 'Physical Asset' | 'Uniform';
  unit_id: string;
  unit_symbol?: string;
  unit_symbol_hi?: string | null;
  minimum_stock: number;
  preferred_stock: number;
  replenishment_frequency: string;
  storage_type: string;
  current_quantity: number;
  wac_cost: number;
  current_stock_value: number;
  last_movement_at?: string;
  is_active?: boolean;
}

export interface InventoryItem {
  id: string;
  item_code: string;
  name: string;
  name_hi?: string | null;
  name_hi_is_custom?: boolean;
  category_id: string;
  inventory_class: 'Food Raw Material' | 'Non-Food Consumable' | 'Physical Asset' | 'Uniform';
  unit_id: string;
  secondary_unit_id?: string | null;
  conversion_factor?: number | null;
  minimum_stock: number;
  preferred_stock: number;
  replenishment_frequency: string;
  storage_type: string;
  notes?: string | null;
  is_active: boolean;
  current_stock?: number;
  current_weighted_average_cost?: number;
  created_at?: string;
  updated_at?: string;
}

export interface VendorCategory {
  id: string;
  name: string;
  name_hi?: string | null;
  description?: string | null;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface Unit {
  id: string;
  name: string;
  name_hi?: string | null;
  symbol: string;
  symbol_hi?: string | null;
  is_active: boolean;
  created_at?: string;
}

export interface InventoryCategory {
  id: string;
  name: string;
  name_hi?: string | null;
  inventory_class: 'Food Raw Material' | 'Non-Food Consumable' | 'Physical Asset' | 'Uniform';
  is_active: boolean;
  created_at?: string;
}

export interface Department {
  id: string;
  name: string;
  name_hi?: string | null;
  code?: string | null;
  is_active: boolean;
  created_at?: string;
}

export interface Team {
  id: string;
  department_id: string;
  name: string;
  name_hi?: string | null;
  code?: string | null;
  is_active: boolean;
  created_at?: string;
  department?: { id: string; name: string; name_hi?: string | null };
}

export interface EmployeeRole {
  id: string;
  team_id: string;
  name: string;
  name_hi?: string | null;
  can_receive_store_issues?: boolean;
  is_active: boolean;
  created_at?: string;
  team?: { id: string; name: string; name_hi?: string | null; department_id: string; department?: { id: string; name: string; name_hi?: string | null } };
}

export interface Shift {
  id: string;
  name: string;
  name_hi?: string | null;
  start_time: string;
  end_time: string;
  crosses_midnight: boolean;
  grace_minutes: number;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface EmployeeEmploymentHistory {
  id: string;
  employee_id: string;
  event_type: 'joined' | 'left' | 'rejoined' | 'status_change';
  effective_date: string;
  previous_status?: string | null;
  new_status: string;
  notes?: string | null;
  changed_by?: string | null;
  created_at?: string;
}

export interface Employee {
  id: string;
  petpooja_emp_id?: number | null;
  employee_code?: string | null;
  name: string;
  phone?: string | null;
  email?: string | null;
  gender?: 'Male' | 'Female' | 'Other' | null;
  date_of_birth?: string | null;
  permanent_address?: string | null;
  department_id?: string | null;
  team_id?: string | null;
  role_id?: string | null;
  designation?: string | null;
  employment_type?: 'Full-Time' | 'Part-Time' | 'Contract' | 'Daily' | string;
  assigned_shift_id?: string | null;
  is_attendance_exempt?: boolean;
  is_contractor_aggregate?: boolean;
  joining_date: string;
  employment_status: EmploymentStatus;
  monthly_salary: number;
  allotted_weekly_off?: number | null;
  contractor_name?: string | null;
  bank_details?: any;
  leaving_date?: string | null;
  emergency_mobile?: string | null;
  emergency_contact_name?: string | null;
  emergency_contact_relation?: string | null;
  emergency_contact_address?: string | null;
  reference_name?: string | null;
  reference_number?: string | null;
  aadhaar_uploaded?: boolean;
  photo_uploaded?: boolean;
  pan_uploaded?: boolean;
  fingerprint_added?: boolean;
  created_at?: string;
  updated_at?: string;
  department?: Department | null;
  team?: Team | null;
  role?: EmployeeRole | null;
  assigned_shift?: Shift | null;
}

export interface Attendance {
  id: string;
  employee_id: string;
  business_date: string;
  status: 'FD' | 'HD' | 'Absent' | 'Present' | 'Half Day' | 'Weekly Off' | 'Leave';
  shift_multiplier: number;
  source: 'petpooja_biometric' | 'manual' | 'admin_override';
  petpooja_emp_id?: number | null;
  punch_in?: string | null;
  punch_out?: string | null;
  working_hours?: string | null;
  break_hours?: string | null;
  import_batch_id?: string | null;
  overtime_hours?: number;
  penalty_amount?: number;
  notes?: string | null;
  marked_by?: string | null;
  raw_metadata?: any;
  is_admin_override?: boolean;
  original_status?: string | null;
  original_shift_multiplier?: number | null;
  original_punch_in?: string | null;
  original_punch_out?: string | null;
  original_working_hours?: string | null;
  override_reason?: string | null;
  overridden_by?: string | null;
  overridden_at?: string | null;
  scheduled_start_time?: string | null;
  arrival_delta_minutes?: number | null;
  created_at?: string;
  updated_at?: string;
}

export interface AttendanceImportBatch {
  id: string;
  business_date: string;
  file_name: string;
  file_checksum: string;
  record_count: number;
  mapped_count: number;
  unmapped_count: number;
  fd_count: number;
  hd_count: number;
  absent_count: number;
  report_structure?: string;
  source: string;
  imported_by?: string | null;
  raw_metadata?: any;
  created_at: string;
  updated_at: string;
}

export interface InventoryItemMaster {
  id: string;
  item_code: string;
  name: string;
  category_id?: string | null;
  inventory_class: 'Food Raw Material' | 'Non-Food Consumable' | 'Physical Asset' | 'Uniform';
  unit_id?: string | null;
  secondary_unit_id?: string | null;
  minimum_stock: number;
  preferred_stock: number;
  replenishment_frequency?: string | null;
  storage_type?: string | null;
  current_stock: number;
  current_weighted_average_cost: number;
  is_active: boolean;
  notes?: string | null;
  created_at?: string;
  updated_at?: string;
  unit?: { symbol: string; name: string };
  category?: { name: string };
}

export interface Vendor {
  id: string;
  vendor_code: string;
  name: string;
  contact_person?: string | null;
  phone?: string | null;
  alternate_phone?: string | null;
  address?: string | null;
  payment_terms?: string | null;
  payment_frequency?: string | null;
  preferred_payment_method_id?: string | null;
  supplier_categories?: string[] | null;
  is_active: boolean;
  notes?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface VendorOutstandingSummary {
  vendor_id: string;
  vendor_code: string;
  vendor_name: string;
  contact_person?: string;
  phone?: string;
  alternate_phone?: string;
  total_purchased: number;
  total_paid: number;
  outstanding_balance: number;
  last_purchase_date?: string;
  is_active?: boolean;
  payment_terms?: string;
  payment_frequency?: string;
  supplier_categories?: string[];
}

export interface VendorLedgerEntry {
  id: string;
  date: string;
  type: 'purchase' | 'payment';
  reference_number: string;
  invoice_number?: string;
  description: string;
  debit: number;   // payment reduces liability
  credit: number;  // purchase increases liability
  running_balance: number;
}

export interface DailySalesSummary {
  sales_report_id: string;
  business_date: string;
  is_reported: boolean;
  gross_sales: number;
  discounts: number;
  tax_amount: number;
  net_sales: number;
  bill_count: number;
  customer_count: number;
  avg_spend_per_customer: number;
  total_payment_commissions: number;
  net_revenue_after_commission: number;
  last_updated_at: string;
}

export interface DailyFinancialSummary {
  business_date: string;
  closing_status: 'open' | 'closed' | 'reopened';
  revenue: number;
  sales_reported: boolean;
  revenue_last_updated?: string;
  customer_food_consumption: number;
  staff_food_consumption: number;
  wastage_cost: number;
  operational_consumption?: number;
  total_material_consumption: number;
  variable_expenses: number;
  payment_commissions: number;
  gross_operating_surplus: number;
}

export interface DailyTargetProgress {
  business_date: string;
  revenue_achieved: number;
  day_of_week: number;
  daily_target: number;
  target_achievement_percent: number;
  remaining_revenue_to_target: number;
  /** Retired view compatibility columns; active metrics use operating_metrics. */
  total_visitors: null;
  revenue_per_visitor: null;
  revenue_updated_at?: string;
  last_visitor_at?: null;
}

export type SalaryPeriodStatus = 'draft' | 'closed';
export type SalaryPaymentStatus = 'Pending' | 'Partial' | 'Cleared' | 'Overpaid / Advance';
export type SalaryPaymentType = 'Salary Payment' | 'Advance Salary' | 'Settlement';
export type SalaryPaymentMethod = 'Bank Transfer' | 'Cash' | 'UPI' | 'Cheque';

export interface EmployeeSalaryPeriod {
  id: string;
  employee_id: string;
  salary_month: string; // 'YYYY-MM'
  salary_year?: number | null;
  salary_month_num?: number | null;
  monthly_salary: number;
  days_in_month: number;
  present_days: number;
  allotted_weekly_off: number | null;
  pay_days: number;
  per_day_salary: number;
  gross_earned_salary: number;
  attendance_penalties: number;
  manual_deductions: number;
  total_deductions: number;
  net_earned_salary: number;
  previous_pending_salary: number;
  total_salary_due: number;
  closing_pending_salary: number | null;
  paid_amount?: number;
  pending_balance?: number;
  payment_status?: SalaryPaymentStatus;
  is_contractor_aggregate?: boolean;
  pdf_group?: string | null;
  status: SalaryPeriodStatus;
  notes?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface SalaryPaymentAllocation {
  id: string;
  payment_id: string;
  salary_period_id: string;
  allocated_amount: number;
  salary_month?: string;
  created_at?: string;
}

export interface EmployeeSalaryPayment {
  id: string;
  employee_id: string;
  salary_period_id?: string | null;
  salary_month?: string | null;
  payment_date: string;
  amount: number;
  payment_method: SalaryPaymentMethod;
  reference_number?: string | null;
  payment_type: SalaryPaymentType;
  notes?: string | null;
  recorded_by?: string | null;
  unallocated_advance?: number;
  updated_by?: string | null;
  updated_at?: string;
  created_at?: string;
  allocations?: SalaryPaymentAllocation[];
}

export interface EmployeeSalarySummaryRow {
  period_id: string;
  employee_id: string;
  employee_code?: string | null;
  employee_name: string;
  employment_status: string;
  department_name?: string | null;
  department_name_hi?: string | null;
  role_name?: string | null;
  role_name_hi?: string | null;
  contractor_name?: string | null;
  salary_month: string;
  monthly_salary: number;
  days_in_month: number;
  present_days: number;
  allotted_weekly_off: number | null;
  pay_days: number;
  per_day_salary: number;
  gross_earned_salary: number;
  attendance_penalties: number;
  manual_deductions: number;
  total_deductions: number;
  net_earned_salary: number;
  previous_pending_salary: number;
  total_salary_due: number;
  total_salary_given: number;
  pending_salary_balance: number;
  payments_count: number;
  last_payment_date?: string | null;
  period_status: SalaryPeriodStatus;
  notes?: string | null;
  updated_at?: string;
  // Hardened M1 view + FIFO / lifecycle fields
  paid_amount?: number;
  pending_balance?: number;
  payment_status?: SalaryPaymentStatus | string;
  is_contractor_aggregate?: boolean;
  pdf_group?: string | null;
  is_attendance_exempt?: boolean;
  leaving_date?: string | null;
  pending_clearance?: boolean;
}

export interface EmployeeFinancialBalance {
  employee_id: string;
  employee_code?: string;
  employee_name: string;
  employment_status: string;
  monthly_salary: number;
  department_name?: string;
  department_name_hi?: string;
  role_name?: string;
  role_name_hi?: string;
  outstanding_advance_balance: number;
  last_transaction_at?: string;
}

export type BreakEvenStatus = 'Healthy' | 'At Risk' | 'Below Break-Even';

export interface MTDFinancialSummary {
  month_start_date: string;
  selected_date: string;
  days_in_month: number;
  day_of_month: number;
  days_elapsed: number;
  days_remaining: number;
  mtd_net_sales: number;
  mtd_gross_sales: number;
  mtd_discounts: number;
  mtd_customer_food_cost: number;
  mtd_staff_food_cost: number;
  mtd_wastage_cost: number;
  mtd_total_material_consumption: number;
  mtd_variable_expenses: number;
  mtd_payment_commissions: number;
  mtd_gross_operating_surplus: number;
  days_reported: number;
  mtd_property_rent?: number;
  mtd_investor_share?: number;
}

export type EmploymentStatus = 'Active' | 'Inactive' | 'Left' | 'On Leave' | 'Resigned' | 'Terminated';

export type InventoryStorageType = 'Ambient' | 'Refrigerated' | 'Frozen' | 'Fresh' | 'Other';

export type ReplenishmentFrequency = 'Daily' | 'Periodic' | 'Monthly' | 'As Required';

export type InventoryClass = 'Food Raw Material' | 'Non-Food Consumable' | 'Physical Asset' | 'Uniform';

export interface FinancialCostRule {
  id: string;
  cost_name: string;
  category: string;
  calculation_method: 'fixed_monthly' | 'percentage_of_revenue' | 'actual_variable' | 'meter_based' | 'monthly_estimated' | string;
  amount_or_rate: number;
  start_date: string;
  end_date?: string | null;
  is_active: boolean;
  cost_classification: 'Fixed' | 'Variable';
  include_in_daily_profit: boolean;
  include_in_break_even: boolean;
  notes?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface MeterReadingLedger {
  id: string;
  meter_id: string;
  business_date: string;
  reading_timestamp: string;
  reading_value: number;
  is_reset: boolean;
  notes?: string | null;
  recorded_by?: string | null;
  created_at?: string;
  previous_reading_value?: number | null;
  previous_reading_timestamp?: string | null;
  previous_is_reset?: boolean | null;
  delta_consumption: number;
  meter?: {
    id: string;
    meter_name: string;
    meter_number?: string | null;
    unit?: string;
  };
}

export interface VehicleRegistrationPrefix {
  id: string;
  prefix: string;
  location_name: string;
  name_hi?: string | null;
  state: string;
  district?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

// ==========================================
// INVENTORY LOCATION MANAGEMENT
// ==========================================

export type LocationType =
  | 'central_store'
  | 'kitchen_section'
  | 'service_bar'
  | 'dining_hall'
  | 'customer_fridge'
  | 'activity_area'
  | 'restroom'
  | 'stall_counter'
  | 'general_storage';

export interface LocationStockSummary {
  total_items: number;
  positive_items: number;
  total_quantity: number;
}

export interface InventoryLocation {
  id: string;
  code: string;
  name: string;
  name_hi?: string | null;
  location_type: LocationType | string;
  department_id?: string | null;
  parent_location_id?: string | null;
  is_active: boolean;
  notes?: string | null;
  created_at?: string;
  updated_at?: string;
  department?: {
    id: string;
    name: string;
    name_hi?: string | null;
    code?: string | null;
  } | null;
  parent_location?: {
    id: string;
    code: string;
    name: string;
    name_hi?: string | null;
  } | null;
  stock_summary?: LocationStockSummary;
  has_positive_stock?: boolean;
  has_historical_records?: boolean;
  is_system_reserved?: boolean;
  can_delete?: boolean;
}

export interface LocationDeletionSafeguardItem {
  id: string;
  item_code: string;
  name: string;
  name_hi?: string | null;
  quantity: number;
  unit: string;
  unit_hi?: string | null;
}

export interface LocationDeletionErrorResponse {
  error: string;
  rule: 'HAS_STOCK' | 'HAS_HISTORY' | 'RESERVED_STORE';
  items?: LocationDeletionSafeguardItem[];
  history_counts?: {
    stock_movements: number;
    consumption_issues: number;
    asset_ledger: number;
    child_locations: number;
  };
}

export interface GeneratorDiagnosticLog {
  id: string;
  business_date: string;
  recorded_at: string;
  runtime_hours: number;
  runtime_minutes: number;
  total_runtime_minutes: number;
  total_starts: number;
  fuel_level_pct: number;
  energy_acc_kwh: number;
  notes?: string | null;
  created_by?: string | null;
  created_at: string;
}

export interface Meter {
  id: string;
  meter_name: string;
  meter_number: string;
  meter_type: string;
  location: string;
  is_active: boolean;
  unit: string;
  meter_multiplier: number;
  sanctioned_load_kva?: number | null;
  tariff_category?: string | null;
  created_at?: string;
}

export interface ElectricityBillReconciliation {
  id: string;
  meter_id: string;
  bill_month: string;
  bill_number?: string | null;
  billing_period_start: string;
  billing_period_end: string;
  billed_kvah: number;
  energy_charges: number;
  demand_charges: number;
  electricity_duty: number;
  fppa_charges: number;
  other_operational_charges: number;
  lpsc_charges: number;
  arrears_charges: number;
  operational_bill_cost: number;
  current_bill_amount: number;
  final_payable_amount: number;
  effective_rate_per_kvah: number;
  source_reference?: string | null;
  notes?: string | null;
  status: 'DRAFT' | 'RECONCILED' | 'DISPUTED';
  created_by?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface DailyElectricityAllocation {
  business_date: string;
  meter_id: string;
  intervals_count: number;
  covered_seconds: number;
  daily_kvah: number;
  allocation_status: 'measured' | 'allocated' | 'partial' | 'uncovered';
  bill_reconciliation_id?: string | null;
  bill_month?: string | null;
  effective_rate_per_kvah?: number | null;
  operational_cost: number;
  cost_type: 'reconciled' | 'estimated';
}



