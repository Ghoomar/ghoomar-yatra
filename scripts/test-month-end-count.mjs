import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const migration = name => readFileSync(new URL('../supabase/migrations/' + name, import.meta.url), 'utf8');
export async function fixture() {
  const db = new PGlite();
  await db.exec(`
    create schema auth;
    create role anon; create role authenticated; create role service_role;
    create function auth.uid() returns uuid language sql as 'select null::uuid';
    create function has_permission(text) returns boolean language sql as 'select true';
    create table units(id uuid primary key,symbol text);
    create table item_packaging_units(id uuid primary key,inventory_item_id uuid,is_active boolean,pack_size_in_base_units numeric);
    create table yatra_ingredient_unit_conversions(id uuid primary key,inventory_item_id uuid,ingredient_group_id uuid,
      from_unit text,to_unit text,multiplier numeric,is_verified boolean,verified_at timestamptz);
    create table purchase_headers(id uuid primary key,purchase_date date,status text);
    create table inventory_counts(id uuid primary key default gen_random_uuid(),business_date date,count_type text,
      status text,created_by uuid,approved_at timestamptz,approved_by uuid);
    create table inventory_count_items(count_id uuid,item_id uuid,expected_quantity numeric(12,3),
      physical_quantity numeric(12,3),variance_quantity numeric(12,3),variance_value numeric(12,2));
    create table inventory_locations(id uuid primary key,name text,is_active boolean default true);
    create table inventory_items(id uuid primary key,name_hi text,name text,item_code text,unit_id uuid,group_id uuid,inventory_class text,secondary_unit_id uuid,conversion_factor numeric,
      current_weighted_average_cost numeric default 10,current_stock numeric default 0,is_active boolean default true,
      is_costed boolean default true,last_counted_at timestamptz, updated_at timestamptz);
    create view inventory_current_position as select id item_id,unit_id,inventory_class,is_active,
      current_stock current_quantity,current_weighted_average_cost wac_cost from inventory_items;
    create table item_location_stocks(item_id uuid,location_id uuid,quantity numeric,updated_at timestamptz,unique(item_id,location_id));
    create table stock_movements(id uuid default gen_random_uuid(),business_date date,item_id uuid,group_id uuid,
      movement_type text,quantity numeric,unit_cost numeric,total_value numeric,source_location_id uuid,destination_location_id uuid,
      department_id uuid,responsible_person_id uuid,purpose text,reference_id uuid,reference_type text,notes text,created_by uuid);
    create table audit_logs(user_id uuid,action text,entity_type text,entity_id text,new_values jsonb);
  `);
  for (const [file, start, end] of [
    ['20261116142000_wac_uncosted_opening_stock.sql','public.execute_inventory_transaction','$function$;'],
    ['20261124000000_phase1_inventory_abc_par_and_purchase_requests.sql','public.record_inventory_count_verification','$$;'],
  ]) {
    const sql = migration(file);
    const offset = sql.toLowerCase().indexOf('create or replace function ' + start);
    assert.ok(offset >= 0);
    await db.exec(sql.slice(offset,sql.indexOf(end,offset) + end.length));
  }
  await db.exec(migration('20261130091603_month_end_count.sql'));
  const rebase = migration('20261130074347_purchase_catalogue_and_freight.sql');
  const begin = rebase.indexOf('create or replace function public.rebase_inventory_item');
  await db.exec(rebase.slice(begin,rebase.indexOf('revoke all on function public.rebase_inventory_item',begin)));
  await db.exec(migration('20261130120922_month_end_consumption.sql'));
  await db.exec(migration('20261130121354_month_end_measured_verification.sql'));
  const [loc,flour,chilli,sauce,kg,packet] = Array.from({length:6},()=>randomUUID());
  await db.query("insert into units values ($1,'kg'),($2,'pkt'),(gen_random_uuid(),'g'),(gen_random_uuid(),'ml'),(gen_random_uuid(),'L')",[kg,packet]);
  await db.query("insert into inventory_locations(id,name) values($1,'Store')",[loc]);
  for (const [id,name,code,unit] of [[flour,'Gehu Aata','FL-01',kg],[chilli,'Red Chilli Powder','CH-01',kg],[sauce,'Cheese Sauce','SA-01',packet]]) {
    await db.query("insert into inventory_items(id,name,item_code,unit_id,inventory_class) values($1,$2,$3,$4,'Food Raw Material')",[id,name,code,unit]);
  }
  const rpc = async (action,args) => (await db.query('select month_end_count($1,$2) as result',[action,JSON.stringify(args)])).rows[0].result;
  return {db,rpc,loc,flour,chilli,sauce,kg,packet};
}

async function test() {
  const {db,rpc,loc,flour,chilli,sauce} = await fixture();
  try {
    const scope = {location:loc,class:'CONSUMABLES',date:'2026-11-30'};
    let draft = await rpc('start',scope);
    const id = draft.id;
    assert.equal((await rpc('start',{...scope,date:'2026-11-01'})).id,id);
    const factor = async (item,symbol) => (await db.query('select month_end_unit_factor($1,(select id from units where symbol=$2)) f',[item,symbol])).rows[0].f;
    assert.equal(await factor(sauce,'kg'),null);
    assert.equal(Number(await factor(chilli,'g')),0.001);
    await assert.rejects(rpc('add',{id,item:sauce,unit:flour,quantity:2,factor:1,request:randomUUID()}),/quantity/);
    const add = (item,quantity,factor='1',request=randomUUID()) => rpc('add',{id,item,quantity,factor,request});
    await add(flour,'276'); await add(chilli,'1.2');
    assert.deepEqual((await rpc('review',{id})).missing,[]);
    await add(sauce,'3');
    const request = randomUUID();
    await add(chilli,'300','0.001',request);
    await add(flour,'2'); await add(chilli,'300','0.001',request);
    draft = await rpc('get',{id});
    assert.deepEqual(draft.totals,{[flour]:'278',[chilli]:'1.5',[sauce]:'3'});
    const oldVersion = draft.version;
    draft = await rpc('replace',{id,item:flour,quantity:'279',factor:'1',version:oldVersion,request:randomUUID()});
    assert.equal(draft.totals[flour],'279');
    await assert.rejects(rpc('remove',{id,item:sauce,version:oldVersion,request:randomUUID()}),/changed/);
    draft = await rpc('remove',{id,item:sauce,version:draft.version,request:randomUUID()});
    assert.equal((await rpc('get',{id})).totals[sauce],undefined);
    await assert.rejects(rpc('submit',{id,version:draft.version,request:randomUUID()}),/changed/);
    draft = await add(sauce,'0');
    let review = await rpc('review',{id});
    assert.equal(review.variances,2);
    await db.query("select execute_inventory_transaction($1,'2026-11-01','opening',1,p_destination_location_id=>$2)",[flour,loc]);
    await assert.rejects(rpc('submit',{id,stamp:review.stamp,version:draft.version,request:randomUUID()}),/changed/);
    review = await rpc('review',{id});
    const submit = {id,stamp:review.stamp,version:draft.version,request:randomUUID()};
    // Force a late audit failure and verify the entire ledger transaction rolls back.
    await db.exec('alter table audit_logs add constraint simulate_failure check(false)');
    await assert.rejects(rpc('submit',submit),/simulate_failure/);
    assert.equal((await db.query('select count(*) n from stock_movements')).rows[0].n,1);
    assert.equal((await rpc('get',{id})).status,'draft');
    await db.exec('alter table audit_logs drop constraint simulate_failure');
    assert.equal((await rpc('submit',submit)).status,'approved');
    assert.equal((await rpc('submit',submit)).status,'approved');
    assert.equal((await db.query('select count(*) n from stock_movements')).rows[0].n,3);
    assert.equal((await db.query('select count(*) n from inventory_count_items')).rows[0].n,3);
    assert.equal((await db.query('select count(*) n from inventory_items where last_counted_at is not null')).rows[0].n,3);
    assert.equal((await db.query('select quantity from item_location_stocks where item_id=$1',[flour])).rows[0].quantity,'279.000');
    const next = await rpc('start',{...scope,date:'2026-12-31'});
    await rpc('discard',{id:next.id,version:next.version,request:randomUUID()});
    await assert.rejects(rpc('get',{id:next.id}),/missing/);
    assert.notEqual((await rpc('start',{...scope,date:'2026-12-31'})).id,next.id);
    await accountingTest();
    console.log('PASS: resume, mixed-unit accumulation, retries, correction conflicts, removal, explicit zero, incomplete guard, changed stock, rollback, reconciliation, duplicate submit and discard.');
  } finally { await db.close(); }
}

async function accountingTest() {
  const {db,rpc,loc,flour:bottle,chilli:frooti,sauce:salt,kg:unit} = await fixture();
  try {
    const oregano=randomUUID(), explicitZero=randomUUID(), empty=randomUUID(), surplus=randomUUID(), other=randomUUID();
    await db.query("insert into inventory_locations(id,name) values($1,'Other')",[other]);
    for (const [item,name] of [[oregano,'Oregano'],[explicitZero,'Measured zero'],[empty,'Empty'],[surplus,'Surplus']]) {
      await db.query("insert into inventory_items(id,name,item_code,unit_id,inventory_class) values($1,$2,$2,$3,'Food Raw Material')",[item,name,unit]);
    }
    const move = (item,date,type,qty,location=loc,reference=null) => db.query(
      "select execute_inventory_transaction($1,$2,$3,$4,p_destination_location_id=>$5,p_reference_id=>$6,p_reference_type=>'purchase_header')",
      [item,date,type,qty,location,reference]);
    await move(bottle,'2026-10-31','count_adjustment',22);
    await move(bottle,'2026-11-10','purchase',1600);
    await move(frooti,'2026-11-11','purchase',30);
    await move(salt,'2026-11-13','purchase',21);
    await move(oregano,'2026-11-15','purchase',4);
    await move(explicitZero,'2026-11-01','opening',1);
    await move(frooti,'2026-11-10','purchase',9,other);
    const draft=await rpc('start',{date:'2026-11-12',measured:'2026-12-02',class:'CONSUMABLES',location:loc});
    const id=draft.id;
    for (const [item,quantity] of [[bottle,15],[explicitZero,0],[surplus,2]]) {
      await rpc('add',{id,item,quantity,factor:1,request:randomUUID()});
    }
    const review=await rpc('review',{id});
    assert.deepEqual(new Set(review.missing.map(row=>row.id)),new Set([frooti,salt,oregano]));
    const submit={id,stamp:review.stamp,version:(await rpc('get',{id})).version,request:randomUUID()};
    await assert.rejects(rpc('submit',submit),/acknowledge/);
    assert.equal((await rpc('get',{id})).status,'draft');
    await rpc('submit',{...submit,acknowledge_zero:true});
    const history=async()=>new Map((await rpc('history',{id})).map(row=>[row.item_id,row]));
    let rows=await history();
    assert.equal(rows.size,7);
    assert.equal(rows.get(bottle).consumption,1607);
    assert.equal(rows.get(frooti).consumption,30);
    assert.equal(rows.get(empty).physical,0);
    assert.equal(rows.get(empty).entered,false);
    assert.equal(rows.get(explicitZero).entered,true);
    const verification=await db.query("select id,(last_counted_at at time zone 'Asia/Kolkata')::date::text as counted from inventory_items");
    const measuredDates=new Map(verification.rows.map(r=>[r.id,r.counted]));
    assert.equal(measuredDates.get(explicitZero),'2026-12-02');
    assert.equal(measuredDates.get(frooti),null);
    assert.equal(measuredDates.get(empty),null);
    assert.equal(rows.get(explicitZero).opening,1);
    assert.equal(rows.get(surplus).consumption,-2);
    const bill=randomUUID();
    await db.query("insert into purchase_headers values($1,'2026-11-22','approved')",[bill]);
    await move(frooti,'2026-12-05','purchase',100,loc,bill);
    await move(frooti,'2026-12-08','purchase',12);
    rows=await history();
    assert.equal(rows.get(frooti).purchases,130);
    assert.equal(rows.get(frooti).consumption,130);
    assert.equal(rows.get(frooti).physical,0);
    assert.equal((await db.query('select closing_measured_on::text d from inventory_counts where id=$1',[id])).rows[0].d,'2026-12-02');
    const dec=(await db.query("select opening,expected from month_end_balances('2026-12-01',$1) where item_id=$2",[loc,frooti])).rows[0];
    assert.equal(Number(dec.opening),0);
    assert.equal(Number(dec.expected),12);
    const combined=(await db.query("select opening from month_end_balances('2026-12-01',null) where item_id=$1",[frooti])).rows[0];
    assert.equal(Number(combined.opening),9);
    await db.query('update stock_movements set quantity=80 where reference_id=$1',[bill]);
    assert.equal((await history()).get(frooti).consumption,110);
    await db.query("update purchase_headers set status='cancelled' where id=$1",[bill]);
    assert.equal((await history()).get(frooti).consumption,30);
    await db.query('delete from stock_movements where reference_id=$1',[bill]);
    assert.equal((await history()).get(frooti).consumption,30);
    await db.exec("create or replace function has_permission(text) returns boolean language sql as 'select false'");
    await assert.rejects(rpc('history',{id}),/forbidden/);
    console.log('PASS: complete history, effective month, opening, signed surplus, all missing items, confirmed and explicit zeros, scope isolation, backdating, edit, cancellation, deletion, next opening and count permission.');
  } finally {await db.close();}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await test();
