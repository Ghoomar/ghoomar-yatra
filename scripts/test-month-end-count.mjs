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
    create role anon; create role authenticated;
    create function auth.uid() returns uuid language sql as 'select null::uuid';
    create function has_permission(text) returns boolean language sql as 'select true';
    create table inventory_counts(id uuid primary key default gen_random_uuid(),business_date date,count_type text,
      status text,created_by uuid,approved_at timestamptz,approved_by uuid);
    create table inventory_count_items(count_id uuid,item_id uuid,expected_quantity numeric(12,3),
      physical_quantity numeric(12,3),variance_quantity numeric(12,3),variance_value numeric(12,2));
    create table inventory_locations(id uuid primary key,name text,is_active boolean default true);
    create table inventory_items(id uuid primary key,name text,item_code text,unit_id uuid,group_id uuid,inventory_class text,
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
  const [loc,flour,chilli,sauce,kg,packet] = Array.from({length:6},()=>randomUUID());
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
    const add = (item,quantity,factor='1',request=randomUUID()) => rpc('add',{id,item,quantity,factor,request});
    await add(flour,'276'); await add(chilli,'1.2');
    await assert.rejects(rpc('review',{id}),/incomplete/);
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
    await assert.rejects(rpc('submit',{id,version:draft.version,request:randomUUID()}),/incomplete/);
    draft = await add(sauce,'0');
    let review = await rpc('review',{id});
    assert.equal(review.variances,2);
    await db.query('insert into item_location_stocks values($1,$2,1,now())',[flour,loc]);
    await assert.rejects(rpc('submit',{id,stamp:review.stamp,version:draft.version,request:randomUUID()}),/changed/);
    review = await rpc('review',{id});
    const submit = {id,stamp:review.stamp,version:draft.version,request:randomUUID()};
    // Force a late audit failure and verify the entire ledger transaction rolls back.
    await db.exec('alter table audit_logs add constraint simulate_failure check(false)');
    await assert.rejects(rpc('submit',submit),/simulate_failure/);
    assert.equal((await db.query('select count(*) n from stock_movements')).rows[0].n,0);
    assert.equal((await rpc('get',{id})).status,'draft');
    await db.exec('alter table audit_logs drop constraint simulate_failure');
    assert.equal((await rpc('submit',submit)).status,'approved');
    assert.equal((await rpc('submit',submit)).status,'approved');
    assert.equal((await db.query('select count(*) n from stock_movements')).rows[0].n,2);
    assert.equal((await db.query('select count(*) n from inventory_count_items')).rows[0].n,3);
    assert.equal((await db.query('select count(*) n from inventory_items where last_counted_at is not null')).rows[0].n,3);
    assert.equal((await db.query('select quantity from item_location_stocks where item_id=$1',[flour])).rows[0].quantity,'279.000');
    const next = await rpc('start',{...scope,date:'2026-12-31'});
    await rpc('discard',{id:next.id,version:next.version,request:randomUUID()});
    await assert.rejects(rpc('get',{id:next.id}),/missing/);
    assert.notEqual((await rpc('start',{...scope,date:'2026-12-31'})).id,next.id);
    console.log('PASS: resume, mixed-unit accumulation, retries, correction conflicts, removal, explicit zero, incomplete guard, changed stock, rollback, reconciliation, duplicate submit and discard.');
  } finally { await db.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await test();
