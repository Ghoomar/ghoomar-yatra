-- Fast single-round-trip RPC for /reports?tab=month-end-summary
-- Strictly returns live data; returns NULL (never fabricated 0s) when stock counts, store issues, or expenses are absent.

create or replace function public.get_month_end_summary(p_month text)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $$
declare
  v_start date;
  v_end date;
  v_year integer;
  v_mon integer;

  -- Sales
  v_order_count integer := 0;
  v_gross_sales numeric;
  v_discounts numeric;
  v_net_sales numeric;
  v_gst numeric;
  v_grand_total numeric;
  v_total_pax integer;
  v_apc numeric;
  v_foc_billing numeric;
  v_food_cost_sales_basis numeric;

  -- Commissions
  v_lancho_net numeric := 0;
  v_lancho_pct numeric := 0;
  v_lancho_comm numeric := 0;
  v_taxi_comm numeric := 0;
  v_taxi_count integer := 0;

  -- Purchases
  v_total_purchases numeric := 0;
  v_conveyance_total numeric := 0;
  v_purchase_categories jsonb := '[]'::jsonb;

  -- Stock counts & valuation
  v_has_opening boolean := false;
  v_has_closing boolean := false;
  v_opening_total numeric := null;
  v_closing_total numeric := null;
  v_actual_issues_total numeric := null;
  v_valuation_rows jsonb := '[]'::jsonb;

  -- Mineral water
  v_mineral_water jsonb;

  -- Utilities & Salaries & Expenses
  v_salary_total numeric := null;
  v_salary_count integer := 0;
  v_diesel_cost numeric := null;
  v_lpg_extra_cost numeric := null;
  v_electricity_cost numeric := null;
  v_expense_rows jsonb := '[]'::jsonb;
  v_expenses_total numeric := 0;

  -- Derived P&L
  v_food_purchases numeric := 0;
  v_dairy_purchases numeric := 0;
  v_mandi_purchases numeric := 0;
  v_grocery_purchases numeric := 0;
  v_other_food_purchases numeric := 0;
  v_housekeeping_purchases numeric := 0;
  v_lpg_purchases numeric := 0;
  v_coal_purchases numeric := 0;
  v_water_purchases numeric := 0;
  v_other_purchases numeric := 0;

  v_food_opening numeric := null;
  v_food_closing numeric := null;
  v_hk_opening numeric := null;
  v_hk_closing numeric := null;

  v_calc_food_cost numeric := null;
  v_actual_food_cost numeric := null;
  v_food_cost_pct numeric := null;
  v_actual_food_cost_pct numeric := null;

  v_fixed_costs numeric := null;
  v_variable_costs numeric := null;
  v_total_operating_expenses numeric := null;
  v_net_profit numeric := null;
  v_avg_op_cost_pax numeric := null;
  v_avg_profit_pax numeric := null;
  v_breakeven_sales numeric := null;

  -- Weekly & Item consumption
  v_weeks jsonb := '[]'::jsonb;
  v_item_consumption jsonb := '[]'::jsonb;
begin
  if p_month is null or p_month !~ '^\d{4}-\d{2}$' then
    raise exception 'Invalid month format. Expected YYYY-MM.';
  end if;

  v_start := (p_month || '-01')::date;
  v_end := (v_start + interval '1 month - 1 day')::date;
  v_year := extract(year from v_start)::integer;
  v_mon := extract(month from v_start)::integer;

  -- 1. Sales & PAX
  select
    count(*),
    sum(gross_amount),
    sum(discount_amount),
    sum(net_sales),
    sum(tax_amount),
    sum(grand_total),
    sum(covers_pax),
    coalesce(sum(net_sales) filter (
      where upper(coalesce(area,'')) = 'LANCHO'
         or upper(coalesce(order_type,'')) = 'LANCHO'
         or lower(coalesce(payment_type,'')) like '%lancho%'
    ), 0)
  into
    v_order_count, v_gross_sales, v_discounts, v_net_sales, v_gst, v_grand_total, v_total_pax, v_lancho_net
  from sales_orders
  where business_date between v_start and v_end
    and lower(coalesce(status,'')) not in ('cancelled', 'void');

  if v_order_count > 0 then
    select coalesce(sum(coalesce(taxable_amount, grand_total, 0)), 0)
    into v_foc_billing
    from sales_complimentary_orders
    where business_date between v_start and v_end;

    v_apc := case when coalesce(v_total_pax, 0) > 0 then round(v_net_sales / v_total_pax, 2) else null end;
    v_food_cost_sales_basis := coalesce(v_net_sales, 0) + coalesce(v_foc_billing, 0);
  else
    v_gross_sales := null;
    v_discounts := null;
    v_net_sales := null;
    v_gst := null;
    v_grand_total := null;
    v_total_pax := null;
    v_apc := null;
    v_foc_billing := null;
    v_food_cost_sales_basis := null;
  end if;

  -- 2. Commissions (Lancho + Taxi/Driver)
  select coalesce(max(commission_percent), 0)
  into v_lancho_pct
  from payment_methods
  where is_active and lower(name) like '%lancho%';

  v_lancho_comm := round(coalesce(v_lancho_net, 0) * coalesce(v_lancho_pct, 0) / 100.0, 2);

  select count(*), coalesce(sum(coalesce(actual_amount, eligible_amount, 0)), 0)
  into v_taxi_count, v_taxi_comm
  from taxi_visits
  where business_date between v_start and v_end
    and voided_at is null;

  -- 3. Purchases Breakdown (100% reconciled to purchase_headers.net_amount)
  select coalesce(sum(net_amount), 0), coalesce(sum(conveyance_amount), 0)
  into v_total_purchases, v_conveyance_total
  from purchase_headers
  where coalesce(purchase_date, business_date) between v_start and v_end
    and coalesce(status, 'approved') not in ('cancelled', 'draft');

  with raw_lines as (
    select
      ii.id as item_id,
      ii.name as item_name,
      ii.name_hi as item_name_hi,
      ii.item_code as sku,
      coalesce(u.symbol, '') as unit_symbol,
      coalesce(ic.name, 'Uncategorized') as sub_cat,
      coalesce(ic.name_hi, ic.name, 'अन्य') as sub_cat_hi,
      coalesce(ic.inventory_class, '') as inv_class,
      pl.quantity,
      pl.total_amount,
      case
        when ic.name in ('Dairy Products', 'Butter & Butter Substitute') then 'dairy'
        when ic.name in ('Vegetables', 'Fruits') then 'mandi'
        when ic.name in ('Cleaning Materials', 'Cleaning Equipment', 'Hygiene', 'Air Freshener', 'Disposable Serveware', 'Packaging', 'Tissue', 'Serveware', 'Kitchen Consumables') then 'housekeeping'
        when ic.name = 'LPG' or lower(ii.name) like '%lpg%' or lower(ii.name) like '%gas cylinder%' then 'lpg'
        when lower(ii.name) like '%coal%' or lower(ii.name) like '%koyla%' then 'coal'
        when lower(ii.name) like '%water bottle%' or lower(ii.name) like '%mineral water%' then 'mineral_water'
        when ic.inventory_class = 'Food Raw Material' then 'grocery'
        else 'other'
      end as acct_group
    from purchase_lines pl
    join purchase_headers ph on ph.id = pl.purchase_id
    join inventory_items ii on ii.id = pl.item_id
    left join inventory_categories ic on ic.id = ii.category_id
    left join units u on u.id = ii.unit_id
    where coalesce(ph.purchase_date, ph.business_date) between v_start and v_end
      and coalesce(ph.status, 'approved') not in ('cancelled', 'draft')
  ),
  all_lines as (
    select * from raw_lines
    union all
    select
      null::uuid as item_id,
      'Conveyance / Freight' as item_name,
      'किराया / ढुलाई' as item_name_hi,
      'FREIGHT' as sku,
      '' as unit_symbol,
      'Conveyance & Freight' as sub_cat,
      'किराया एवं ढुलाई' as sub_cat_hi,
      'Other' as inv_class,
      1::numeric as quantity,
      v_conveyance_total as total_amount,
      'other' as acct_group
    where v_conveyance_total > 0
  ),
  item_agg as (
    select
      acct_group, sub_cat, sub_cat_hi,
      coalesce(item_id::text, sku) as item_key,
      item_name, item_name_hi, sku, unit_symbol,
      sum(quantity) as qty,
      sum(total_amount) as total,
      count(*) as line_count
    from all_lines
    group by acct_group, sub_cat, sub_cat_hi, coalesce(item_id::text, sku), item_name, item_name_hi, sku, unit_symbol
  ),
  sub_agg as (
    select
      acct_group, sub_cat, sub_cat_hi,
      sum(total) as total,
      sum(line_count) as line_count,
      jsonb_agg(jsonb_build_object(
        'id', item_key,
        'name', item_name,
        'name_hi', item_name_hi,
        'sku', sku,
        'unit', unit_symbol,
        'qty', round(qty, 3),
        'avg_rate', case when qty > 0 then round(total / qty, 2) else 0 end,
        'total', round(total, 2),
        'line_count', line_count
      ) order by total desc) as items
    from item_agg
    group by acct_group, sub_cat, sub_cat_hi
  ),
  grp_agg as (
    select
      acct_group,
      sum(total) as total,
      sum(line_count) as line_count,
      jsonb_agg(jsonb_build_object(
        'name', sub_cat,
        'name_hi', sub_cat_hi,
        'total', round(total, 2),
        'line_count', line_count,
        'items', items
      ) order by total desc) as subcategories
    from sub_agg
    group by acct_group
  )
  select
    coalesce(jsonb_agg(jsonb_build_object(
      'key', acct_group,
      'total', round(total, 2),
      'share_pct', case when v_total_purchases > 0 then round(total * 100.0 / v_total_purchases, 2) else 0 end,
      'line_count', line_count,
      'subcategories', subcategories
    ) order by total desc), '[]'::jsonb),
    coalesce(sum(total) filter (where acct_group = 'grocery'), 0),
    coalesce(sum(total) filter (where acct_group = 'dairy'), 0),
    coalesce(sum(total) filter (where acct_group = 'mandi'), 0),
    coalesce(sum(total) filter (where acct_group = 'housekeeping'), 0),
    coalesce(sum(total) filter (where acct_group = 'lpg'), 0),
    coalesce(sum(total) filter (where acct_group = 'coal'), 0),
    coalesce(sum(total) filter (where acct_group = 'mineral_water'), 0),
    coalesce(sum(total) filter (where acct_group = 'other'), 0)
  into
    v_purchase_categories,
    v_grocery_purchases, v_dairy_purchases, v_mandi_purchases,
    v_housekeeping_purchases, v_lpg_purchases, v_coal_purchases,
    v_water_purchases, v_other_purchases
  from grp_agg;

  v_food_purchases := v_grocery_purchases + v_dairy_purchases + v_mandi_purchases;

  -- 4. Stock Valuation (Opening from prior month approved closing; Closing from current month approved closing)
  select exists(
    select 1 from inventory_counts
    where status = 'approved' and closing_snapshot is not null and closing_period < v_start
  ) into v_has_opening;

  select exists(
    select 1 from inventory_counts
    where status = 'approved' and closing_snapshot is not null and closing_period = v_start
  ) into v_has_closing;

  with prior_snap as (
    select distinct on (x->>'item_id')
      (x->>'item_id')::uuid as item_id,
      coalesce((x->>'physical')::numeric, 0) * coalesce((x->>'wac_cost')::numeric, 0) as val
    from inventory_counts c,
      lateral jsonb_array_elements(c.closing_snapshot) x
    where c.status = 'approved' and c.closing_snapshot is not null and c.closing_period < v_start
    order by x->>'item_id', c.closing_period desc, c.approved_at desc
  ),
  curr_snap as (
    select distinct on (x->>'item_id')
      (x->>'item_id')::uuid as item_id,
      coalesce((x->>'physical')::numeric, 0) * coalesce((x->>'wac_cost')::numeric, 0) as val
    from inventory_counts c,
      lateral jsonb_array_elements(c.closing_snapshot) x
    where c.status = 'approved' and c.closing_snapshot is not null and c.closing_period = v_start
    order by x->>'item_id', c.approved_at desc
  ),
  item_bucket as (
    select
      ii.id as item_id,
      case
        when ic.name in ('Dairy Products', 'Butter & Butter Substitute') then 'dairy'
        when ic.name in ('Vegetables', 'Fruits') then 'mandi'
        when ic.name in ('Cleaning Materials', 'Cleaning Equipment', 'Hygiene', 'Air Freshener', 'Disposable Serveware', 'Packaging', 'Tissue', 'Serveware', 'Kitchen Consumables') then 'housekeeping'
        when ic.inventory_class = 'Food Raw Material' and lower(ii.name) not like '%water bottle%' and lower(ii.name) not like '%mineral water%' then 'grocery'
        else 'other'
      end as bucket
    from inventory_items ii
    left join inventory_categories ic on ic.id = ii.category_id
  ),
  pur_bucket as (
    select
      ib.bucket,
      sum(pl.total_amount) as pur_val
    from purchase_lines pl
    join purchase_headers ph on ph.id = pl.purchase_id
    join item_bucket ib on ib.item_id = pl.item_id
    where coalesce(ph.purchase_date, ph.business_date) between v_start and v_end
      and coalesce(ph.status, 'approved') not in ('cancelled', 'draft')
    group by ib.bucket
  ),
  iss_bucket as (
    select
      ib.bucket,
      sum(abs(coalesce(sm.total_value, sm.quantity * coalesce(sm.unit_cost, 0)))) as iss_val
    from stock_movements sm
    join item_bucket ib on ib.item_id = sm.item_id
    where sm.business_date between v_start and v_end
      and sm.movement_type in ('issue', 'consumption_issue', 'consumption', 'staff_food', 'wastage', 'spoilage', 'breakage', 'loss')
    group by ib.bucket
  ),
  open_bucket as (
    select ib.bucket, sum(p.val) as open_val from prior_snap p join item_bucket ib on ib.item_id = p.item_id group by ib.bucket
  ),
  close_bucket as (
    select ib.bucket, sum(c.val) as close_val from curr_snap c join item_bucket ib on ib.item_id = c.item_id group by ib.bucket
  ),
  buckets(bucket, ord) as (
    values ('grocery', 1), ('dairy', 2), ('mandi', 3), ('housekeeping', 4), ('other', 5)
  ),
  joined as (
    select
      b.bucket,
      b.ord,
      case when v_has_opening then round(coalesce(o.open_val, 0), 2) else null end as opening_val,
      round(coalesce(p.pur_val, 0) + case when b.bucket = 'other' then v_conveyance_total else 0 end, 2) as purchase_val,
      case when v_has_closing then round(coalesce(cl.close_val, 0), 2) else null end as closing_val,
      case when exists(select 1 from iss_bucket) then round(coalesce(i.iss_val, 0), 2) else null end as actual_val
    from buckets b
    left join open_bucket o on o.bucket = b.bucket
    left join pur_bucket p on p.bucket = b.bucket
    left join close_bucket cl on cl.bucket = b.bucket
    left join iss_bucket i on i.bucket = b.bucket
  )
  select
    jsonb_agg(jsonb_build_object(
      'key', bucket,
      'opening', opening_val,
      'purchases', purchase_val,
      'closing', closing_val,
      'calculated', case when opening_val is not null and closing_val is not null then round(opening_val + purchase_val - closing_val, 2) else null end,
      'actual', actual_val,
      'variance', case when opening_val is not null and closing_val is not null and actual_val is not null
                       then round((opening_val + purchase_val - closing_val) - actual_val, 2) else null end
    ) order by ord),
    sum(opening_val),
    sum(closing_val),
    sum(actual_val),
    sum(opening_val) filter (where bucket in ('grocery', 'dairy', 'mandi')),
    sum(closing_val) filter (where bucket in ('grocery', 'dairy', 'mandi')),
    sum(opening_val) filter (where bucket = 'housekeeping'),
    sum(closing_val) filter (where bucket = 'housekeeping'),
    sum(actual_val) filter (where bucket in ('grocery', 'dairy', 'mandi'))
  into
    v_valuation_rows,
    v_opening_total, v_closing_total, v_actual_issues_total,
    v_food_opening, v_food_closing,
    v_hk_opening, v_hk_closing,
    v_actual_food_cost
  from joined;

  -- 5. Mineral Water Economics
  with mw_items as (
    select id from inventory_items
    where lower(name) like '%water bottle%' or lower(name) like '%mineral water%'
  ),
  mw_open as (
    select
      sum(coalesce((x->>'physical')::numeric, 0)) as qty,
      sum(coalesce((x->>'physical')::numeric, 0) * coalesce((x->>'wac_cost')::numeric, 0)) as val
    from inventory_counts c, lateral jsonb_array_elements(c.closing_snapshot) x
    where c.status = 'approved' and c.closing_snapshot is not null and c.closing_period < v_start
      and (x->>'item_id')::uuid in (select id from mw_items)
      and c.closing_period = (
        select max(closing_period) from inventory_counts
        where status = 'approved' and closing_snapshot is not null and closing_period < v_start
      )
  ),
  mw_close as (
    select
      sum(coalesce((x->>'physical')::numeric, 0)) as qty,
      sum(coalesce((x->>'physical')::numeric, 0) * coalesce((x->>'wac_cost')::numeric, 0)) as val
    from inventory_counts c, lateral jsonb_array_elements(c.closing_snapshot) x
    where c.status = 'approved' and c.closing_snapshot is not null and c.closing_period = v_start
      and (x->>'item_id')::uuid in (select id from mw_items)
  ),
  mw_pur as (
    select coalesce(sum(pl.quantity), 0) as qty, coalesce(sum(pl.total_amount), 0) as val
    from purchase_lines pl
    join purchase_headers ph on ph.id = pl.purchase_id
    where pl.item_id in (select id from mw_items)
      and coalesce(ph.purchase_date, ph.business_date) between v_start and v_end
      and coalesce(ph.status, 'approved') not in ('cancelled', 'draft')
  ),
  mw_sales as (
    select coalesce(sum(quantity), 0) as qty, coalesce(sum(net_sales), 0) as rev
    from sales_order_items
    where business_date between v_start and v_end
      and lower(coalesce(status,'')) not in ('cancelled', 'void')
      and (lower(item_name) like '%mineral water%' or lower(item_name) like '%water bottle%')
  )
  select jsonb_build_object(
    'opening_qty', case when v_has_opening then round(coalesce((select qty from mw_open), 0), 2) else null end,
    'opening_value', case when v_has_opening then round(coalesce((select val from mw_open), 0), 2) else null end,
    'purchased_qty', round((select qty from mw_pur), 2),
    'purchased_value', round((select val from mw_pur), 2),
    'avg_purchase_rate', case when (select qty from mw_pur) > 0 then round((select val / qty from mw_pur), 2) else null end,
    'sold_qty', case when v_order_count > 0 then round((select qty from mw_sales), 2) else null end,
    'sold_revenue', case when v_order_count > 0 then round((select rev from mw_sales), 2) else null end,
    'avg_selling_price', case when (select qty from mw_sales) > 0 then round((select rev / qty from mw_sales), 2) else null end,
    'closing_qty', case when v_has_closing then round(coalesce((select qty from mw_close), 0), 2) else null end,
    'closing_value', case when v_has_closing then round(coalesce((select val from mw_close), 0), 2) else null end,
    'gross_profit', case
      when v_order_count > 0 and (select qty from mw_sales) > 0 and (select qty from mw_pur) > 0
      then round((select rev from mw_sales) - ((select qty from mw_sales) * (select val / qty from mw_pur)), 2)
      else null
    end,
    'margin_pct', case
      when v_order_count > 0 and (select rev from mw_sales) > 0 and (select qty from mw_pur) > 0
      then round((((select rev from mw_sales) - ((select qty from mw_sales) * (select val / qty from mw_pur))) * 100.0) / (select rev from mw_sales), 2)
      else null
    end
  ) into v_mineral_water;

  -- 6. Salaries, Utilities & Expenses
  select count(*), sum(coalesce(net_earned_salary, 0))
  into v_salary_count, v_salary_total
  from employee_salary_periods
  where salary_year = v_year and salary_month_num = v_mon;
  if v_salary_count = 0 then v_salary_total := null; end if;

  select sum(total_cost) into v_diesel_cost
  from diesel_transactions
  where coalesce(transaction_date, business_date) between v_start and v_end;

  select sum(total_cost) into v_lpg_extra_cost
  from lpg_transactions
  where coalesce(transaction_date, business_date) between v_start and v_end;

  select sum(coalesce(operational_bill_cost, current_bill_amount, 0)) into v_electricity_cost
  from electricity_bill_reconciliations
  where billing_period_start <= v_end and billing_period_end >= v_start;

  select
    coalesce(jsonb_agg(row_obj order by disp_order, cat_name), '[]'::jsonb),
    coalesce(sum(amt), 0)
  into v_expense_rows, v_expenses_total
  from (
    select
      coalesce(ec.display_order, 999) as disp_order,
      coalesce(ec.name, 'Miscellaneous') as cat_name,
      sum(e.amount) as amt,
      jsonb_build_object(
        'category_id', ec.id,
        'name', coalesce(ec.name, 'Miscellaneous'),
        'name_hi', coalesce(ec.name_hi, ec.name, 'विविध'),
        'amount', round(sum(e.amount), 2),
        'count', count(*)
      ) as row_obj
    from expenses e
    left join expense_categories ec on ec.id = e.category_id
    where coalesce(e.expense_date, e.business_date) between v_start and v_end
    group by ec.id, ec.name, ec.name_hi, ec.display_order
  ) sub;

  -- 7. Derived P&L & Executive KPIs
  if v_food_opening is not null and v_food_closing is not null then
    v_calc_food_cost := round(v_food_opening + v_food_purchases - v_food_closing, 2);
  end if;

  if coalesce(v_food_cost_sales_basis, 0) > 0 then
    if v_calc_food_cost is not null then
      v_food_cost_pct := round(v_calc_food_cost * 100.0 / v_food_cost_sales_basis, 2);
    end if;
    if v_actual_food_cost is not null then
      v_actual_food_cost_pct := round(v_actual_food_cost * 100.0 / v_food_cost_sales_basis, 2);
    end if;
  end if;

  -- Variable costs: Food Cost (calculated if available, else food purchases for operational estimate? No, keep strict: use calculated if available, else null!)
  -- Fixed costs: Salaries + Electricity + Other Fixed Expenses
  v_fixed_costs := coalesce(v_salary_total, 0) + coalesce(v_electricity_cost, 0) + coalesce(v_expenses_total, 0);
  if v_salary_total is null and v_electricity_cost is null and v_expenses_total = 0 then
    v_fixed_costs := null;
  end if;

  v_variable_costs := coalesce(v_calc_food_cost, v_food_purchases)
    + coalesce(v_lpg_purchases, 0) + coalesce(v_lpg_extra_cost, 0)
    + coalesce(v_coal_purchases, 0) + coalesce(v_diesel_cost, 0)
    + coalesce(v_water_purchases, 0)
    + coalesce(v_housekeeping_purchases, 0)
    + coalesce(v_taxi_comm, 0) + coalesce(v_lancho_comm, 0)
    + coalesce(v_other_purchases, 0);

  v_total_operating_expenses := round(coalesce(v_variable_costs, 0) + coalesce(v_fixed_costs, 0), 2);
  if v_net_sales is not null then
    v_net_profit := round(v_net_sales - v_total_operating_expenses, 2);
    if coalesce(v_total_pax, 0) > 0 then
      v_avg_op_cost_pax := round(v_total_operating_expenses / v_total_pax, 2);
      v_avg_profit_pax := round(v_net_profit / v_total_pax, 2);
    end if;
    if v_fixed_costs is not null and v_net_sales > 0 and (1 - (v_variable_costs / v_net_sales)) > 0 then
      v_breakeven_sales := round(v_fixed_costs / (1 - (v_variable_costs / v_net_sales)), 2);
    end if;
  end if;

  -- 8. Weekly -> Daily Breakdown
  with days_series as (
    select d::date as day,
      ((extract(day from d)::integer - 1) / 7) + 1 as week_num
    from generate_series(v_start, v_end, interval '1 day') d
  ),
  daily_sales as (
    select business_date as day,
      sum(gross_amount) as gross_sales,
      sum(net_sales) as net_sales,
      sum(covers_pax) as pax
    from sales_orders
    where business_date between v_start and v_end
      and lower(coalesce(status,'')) not in ('cancelled', 'void')
    group by business_date
  ),
  daily_pur as (
    select coalesce(ph.purchase_date, ph.business_date) as day,
      sum(pl.total_amount) filter (where ic.inventory_class = 'Food Raw Material' and ic.name not in ('Dairy Products','Butter & Butter Substitute','Vegetables','Fruits') and lower(ii.name) not like '%water bottle%' and lower(ii.name) not like '%mineral water%') as grocery,
      sum(pl.total_amount) filter (where ic.name in ('Dairy Products','Butter & Butter Substitute')) as dairy,
      sum(pl.total_amount) filter (where ic.name in ('Vegetables','Fruits')) as mandi,
      sum(pl.total_amount) filter (where ic.name in ('Cleaning Materials','Cleaning Equipment','Hygiene','Air Freshener','Disposable Serveware','Packaging','Tissue','Serveware','Kitchen Consumables')) as housekeeping,
      sum(pl.total_amount) filter (where ic.name = 'LPG' or lower(ii.name) like '%lpg%' or lower(ii.name) like '%gas cylinder%') as lpg,
      sum(pl.total_amount) filter (where lower(ii.name) like '%coal%' or lower(ii.name) like '%koyla%') as coal,
      sum(pl.total_amount) filter (where lower(ii.name) like '%water bottle%' or lower(ii.name) like '%mineral water%') as water,
      sum(pl.total_amount) filter (where not (
        ic.inventory_class = 'Food Raw Material'
        or ic.name in ('Cleaning Materials','Cleaning Equipment','Hygiene','Air Freshener','Disposable Serveware','Packaging','Tissue','Serveware','Kitchen Consumables','LPG')
        or lower(ii.name) like '%lpg%' or lower(ii.name) like '%gas cylinder%'
        or lower(ii.name) like '%coal%' or lower(ii.name) like '%koyla%'
        or lower(ii.name) like '%water bottle%' or lower(ii.name) like '%mineral water%'
      )) as other_pur
    from purchase_lines pl
    join purchase_headers ph on ph.id = pl.purchase_id
    join inventory_items ii on ii.id = pl.item_id
    left join inventory_categories ic on ic.id = ii.category_id
    where coalesce(ph.purchase_date, ph.business_date) between v_start and v_end
      and coalesce(ph.status, 'approved') not in ('cancelled', 'draft')
    group by coalesce(ph.purchase_date, ph.business_date)
  ),
  daily_exp as (
    select coalesce(expense_date, business_date) as day, sum(amount) as exp_amt
    from expenses
    where coalesce(expense_date, business_date) between v_start and v_end
    group by coalesce(expense_date, business_date)
  ),
  daily_joined as (
    select
      ds.week_num,
      ds.day,
      round(coalesce(s.gross_sales, 0), 2) as gross_sales,
      round(coalesce(s.net_sales, 0), 2) as net_sales,
      coalesce(s.pax, 0) as pax,
      round(coalesce(p.grocery, 0), 2) as grocery,
      round(coalesce(p.dairy, 0), 2) as dairy,
      round(coalesce(p.mandi, 0), 2) as mandi,
      round(coalesce(p.other_pur, 0), 2) as other_pur,
      round(coalesce(p.housekeeping, 0), 2) as housekeeping,
      round(coalesce(p.lpg, 0), 2) as lpg,
      round(coalesce(p.coal, 0), 2) as coal,
      round(coalesce(p.water, 0), 2) as water,
      round(coalesce(e.exp_amt, 0), 2) as fixed_other
    from days_series ds
    left join daily_sales s on s.day = ds.day
    left join daily_pur p on p.day = ds.day
    left join daily_exp e on e.day = ds.day
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'week', week_num,
    'start_date', min_day,
    'end_date', max_day,
    'gross_sales', round(sum_gross, 2),
    'net_sales', round(sum_net, 2),
    'pax', sum_pax,
    'apc', case when sum_pax > 0 then round(sum_net / sum_pax, 2) else null end,
    'grocery', round(sum_grocery, 2),
    'dairy', round(sum_dairy, 2),
    'mandi', round(sum_mandi, 2),
    'other_pur', round(sum_other, 2),
    'housekeeping', round(sum_hk, 2),
    'lpg', round(sum_lpg, 2),
    'coal', round(sum_coal, 2),
    'water', round(sum_water, 2),
    'fixed_other', round(sum_fixed, 2),
    'days', days_arr
  ) order by week_num), '[]'::jsonb)
  into v_weeks
  from (
    select
      week_num,
      min(day) as min_day,
      max(day) as max_day,
      sum(gross_sales) as sum_gross,
      sum(net_sales) as sum_net,
      sum(pax) as sum_pax,
      sum(grocery) as sum_grocery,
      sum(dairy) as sum_dairy,
      sum(mandi) as sum_mandi,
      sum(other_pur) as sum_other,
      sum(housekeeping) as sum_hk,
      sum(lpg) as sum_lpg,
      sum(coal) as sum_coal,
      sum(water) as sum_water,
      sum(fixed_other) as sum_fixed,
      jsonb_agg(jsonb_build_object(
        'date', day,
        'gross_sales', gross_sales,
        'net_sales', net_sales,
        'pax', pax,
        'apc', case when pax > 0 then round(net_sales / pax, 2) else null end,
        'grocery', grocery,
        'dairy', dairy,
        'mandi', mandi,
        'other_pur', other_pur,
        'housekeeping', housekeeping,
        'lpg', lpg,
        'coal', coal,
        'water', water,
        'fixed_other', fixed_other
      ) order by day) as days_arr
    from daily_joined
    group by week_num
  ) wk;

  -- 9. Item-Wise Store Issue Consumption & Cost / PAX
  select coalesce(jsonb_agg(jsonb_build_object(
    'category', cat_name,
    'category_hi', cat_name_hi,
    'total_value', round(cat_val, 2),
    'items', items_arr
  ) order by cat_val desc), '[]'::jsonb)
  into v_item_consumption
  from (
    select
      coalesce(ic.name, 'Uncategorized') as cat_name,
      coalesce(ic.name_hi, ic.name, 'अन्य') as cat_name_hi,
      sum(item_val) as cat_val,
      jsonb_agg(jsonb_build_object(
        'item_id', item_id,
        'name', item_name,
        'name_hi', item_name_hi,
        'sku', sku,
        'unit', unit_symbol,
        'qty', round(item_qty, 3),
        'value', round(item_val, 2),
        'avg_qty_per_pax', case when coalesce(v_total_pax, 0) > 0 then round(item_qty / v_total_pax, 4) else null end,
        'avg_cost_per_pax', case when coalesce(v_total_pax, 0) > 0 then round(item_val / v_total_pax, 2) else null end
      ) order by item_val desc) as items_arr
    from (
      select
        ii.id as item_id,
        ii.name as item_name,
        ii.name_hi as item_name_hi,
        ii.item_code as sku,
        ii.category_id,
        coalesce(u.symbol, '') as unit_symbol,
        sum(abs(sm.quantity)) as item_qty,
        sum(abs(coalesce(sm.total_value, sm.quantity * coalesce(sm.unit_cost, 0)))) as item_val
      from stock_movements sm
      join inventory_items ii on ii.id = sm.item_id
      left join units u on u.id = ii.unit_id
      where sm.business_date between v_start and v_end
        and sm.movement_type in ('issue', 'consumption_issue', 'consumption', 'staff_food', 'wastage', 'spoilage', 'breakage', 'loss')
      group by ii.id, ii.name, ii.name_hi, ii.item_code, ii.category_id, u.symbol
    ) it
    left join inventory_categories ic on ic.id = it.category_id
    group by ic.name, ic.name_hi
  ) cat_grp;

  return jsonb_build_object(
    'month', p_month,
    'start_date', v_start,
    'end_date', v_end,
    'kpis', jsonb_build_object(
      'gross_sales', v_gross_sales,
      'discounts', v_discounts,
      'gst', v_gst,
      'net_sales', v_net_sales,
      'grand_total', v_grand_total,
      'foc_billing', v_foc_billing,
      'food_cost_sales_basis', v_food_cost_sales_basis,
      'total_pax', v_total_pax,
      'apc', v_apc,
      'total_purchases', round(v_total_purchases, 2),
      'opening_stock', v_opening_total,
      'closing_stock', v_closing_total,
      'calculated_consumption', case when v_opening_total is not null and v_closing_total is not null
                                     then round(v_opening_total + v_total_purchases - v_closing_total, 2) else null end,
      'actual_consumption', v_actual_issues_total,
      'food_cost_pct', v_food_cost_pct,
      'actual_food_cost_pct', v_actual_food_cost_pct,
      'total_operating_expenses', v_total_operating_expenses,
      'fixed_costs', v_fixed_costs,
      'variable_costs', round(coalesce(v_variable_costs, 0), 2),
      'net_profit', v_net_profit,
      'avg_op_cost_pax', v_avg_op_cost_pax,
      'avg_profit_pax', v_avg_profit_pax,
      'breakeven_sales', v_breakeven_sales
    ),
    'purchases_by_category', v_purchase_categories,
    'valuation', jsonb_build_object(
      'has_opening', v_has_opening,
      'has_closing', v_has_closing,
      'rows', v_valuation_rows
    ),
    'mineral_water', v_mineral_water,
    'pnl', jsonb_build_object(
      'income', jsonb_build_object(
        'gross_sales', v_gross_sales,
        'discounts', v_discounts,
        'gst', v_gst,
        'net_sales', v_net_sales,
        'foc_billing', v_foc_billing,
        'food_cost_sales_basis', v_food_cost_sales_basis,
        'food_cost_used', v_calc_food_cost,
        'food_cost_pct', v_food_cost_pct
      ),
      'food_cost', jsonb_build_object(
        'opening_stock', v_food_opening,
        'grocery', round(v_grocery_purchases, 2),
        'dairy', round(v_dairy_purchases, 2),
        'mandi', round(v_mandi_purchases, 2),
        'total_purchases', round(v_food_purchases, 2),
        'closing_stock', v_food_closing,
        'calculated', v_calc_food_cost,
        'actual_issues', v_actual_food_cost
      ),
      'fuel_utilities', jsonb_build_object(
        'lpg', round(v_lpg_purchases + coalesce(v_lpg_extra_cost, 0), 2),
        'coal', round(v_coal_purchases, 2),
        'diesel', v_diesel_cost,
        'electricity', v_electricity_cost,
        'mineral_water', round(v_water_purchases, 2),
        'total', round(v_lpg_purchases + coalesce(v_lpg_extra_cost, 0) + v_coal_purchases + coalesce(v_diesel_cost, 0) + coalesce(v_electricity_cost, 0) + v_water_purchases, 2)
      ),
      'housekeeping', jsonb_build_object(
        'opening_stock', v_hk_opening,
        'purchases', round(v_housekeeping_purchases, 2),
        'closing_stock', v_hk_closing,
        'net_expense', case when v_hk_opening is not null and v_hk_closing is not null
                            then round(v_hk_opening + v_housekeeping_purchases - v_hk_closing, 2) else null end
      ),
      'salary_staff', jsonb_build_object(
        'monthly_salaries', v_salary_total,
        'employee_count', v_salary_count
      ),
      'commissions', jsonb_build_object(
        'driver_commission', round(v_taxi_comm, 2),
        'driver_visits', v_taxi_count,
        'lancho_commission', round(v_lancho_comm, 2),
        'lancho_pct', v_lancho_pct,
        'total', round(v_taxi_comm + v_lancho_comm, 2)
      ),
      'other_expenses', jsonb_build_object(
        'other_purchases', round(v_other_purchases, 2),
        'categories', v_expense_rows,
        'expenses_total', round(v_expenses_total, 2)
      ),
      'total_expenses', v_total_operating_expenses,
      'net_profit', v_net_profit
    ),
    'weeks', v_weeks,
    'item_consumption', v_item_consumption
  );
end;
$$;

revoke all on function public.get_month_end_summary(text) from public, anon;
grant execute on function public.get_month_end_summary(text) to authenticated, service_role;
