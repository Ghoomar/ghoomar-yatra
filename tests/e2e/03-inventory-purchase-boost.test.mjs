import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

import { loadTsModule } from './helpers/ts-loader.mjs';
import { WORKSPACE_ROOT } from './helpers/env.mjs';

const require = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// 1. Alias-First Search Display & "chilly" Bug Prevention
// ---------------------------------------------------------------------------

test('Search display promotes genuine matched alias & suppresses bare generic tokens like "chilly"', () => {
  const display = loadTsModule('src/lib/inventory/display.ts');

  const aliasesMap = {
    'dal-004': ['Kala Chana'],
    'bak-008': ['Jambo Beard Big', 'Bread'],
    'bak-002': ['beard garem'],
    'veg-018': ['Chilly', 'Green Chilly', 'mirch'],
    'spm-005': ['chilly', 'Chilly Flakes'],
    'spm-010': ['chilly', 'Kali Mirch', 'mirch'],
    'spm-018': ['chilly', 'Safed Mirch', 'mirch'],
  };

  // A. "kala chana" -> promotes "Kala Chana" primary, "Black Chana" in subtitle
  const kala = display.resolveInventorySearchDisplay(
    { id: 'dal-004', name: 'Black Chana', item_code: 'DAL-004' },
    'Black Chana',
    'kala chana',
    aliasesMap
  );
  assert.equal(kala.isAliasPromoted, true);
  assert.equal(kala.primaryName, 'Kala Chana');
  assert.equal(kala.canonicalSubtitle, 'Black Chana');

  // B. "jambo" -> promotes "Jambo Beard Big", "Sandwich Bread" in subtitle
  const jambo = display.resolveInventorySearchDisplay(
    { id: 'bak-008', name: 'Sandwich Bread', item_code: 'BAK-008' },
    'Sandwich Bread',
    'jambo',
    aliasesMap
  );
  assert.equal(jambo.isAliasPromoted, true);
  assert.equal(jambo.primaryName, 'Jambo Beard Big');
  assert.equal(jambo.canonicalSubtitle, 'Sandwich Bread');

  // C. "beard garem" -> promotes Title-Cased "Beard Garem", "Bread Crumbs" in subtitle
  const crumbs = display.resolveInventorySearchDisplay(
    { id: 'bak-002', name: 'Bread Crumbs', item_code: 'BAK-002' },
    'Bread Crumbs',
    'beard garem',
    aliasesMap
  );
  assert.equal(crumbs.isAliasPromoted, true);
  assert.equal(crumbs.primaryName, 'Beard Garem');
  assert.equal(crumbs.canonicalSubtitle, 'Bread Crumbs');

  // D. "chilly" on Chilli Flakes -> canonical name matches via spelling normalization, no alias badge
  const flakes = display.resolveInventorySearchDisplay(
    { id: 'spm-005', name: 'Chilli Flakes', item_code: 'SPM-005' },
    'Chilli Flakes',
    'chilly',
    aliasesMap
  );
  assert.equal(flakes.isAliasPromoted, false);
  assert.equal(flakes.primaryName, 'Chilli Flakes');
  assert.equal(flakes.canonicalSubtitle, null);

  // E. "chilly" on Hari Mirch -> promotes descriptive "Green Chilly" (never bare "Chilly"!)
  const hari = display.resolveInventorySearchDisplay(
    { id: 'veg-018', name: 'Hari Mirch', item_code: 'VEG-018' },
    'Hari Mirch',
    'chilly',
    aliasesMap
  );
  assert.equal(hari.isAliasPromoted, true);
  assert.equal(hari.primaryName, 'Green Chilly');
  assert.equal(hari.canonicalSubtitle, 'Hari Mirch');

  // F. "chilly" on Black Pepper Powder & White Pepper Powder -> never echoes bare "chilly"
  const blackPepper = display.resolveInventorySearchDisplay(
    { id: 'spm-010', name: 'Black Pepper Powder', item_code: 'SPM-010' },
    'Black Pepper Powder',
    'chilly',
    aliasesMap
  );
  assert.equal(blackPepper.isAliasPromoted, false);
  assert.equal(blackPepper.aliasMatch.matchedAliases.length, 0);

  // G. Multi-variant group row aggregates variant aliases
  const multiGrp = display.resolveInventorySearchDisplay(
    {
      id: 'grp-bread',
      name: 'Bread',
      variants: [
        { id: 'bak-008', name: 'Sandwich Bread', item_code: 'BAK-008', brand_name: 'Generic' },
        { id: 'bak-009', name: 'Brown Bread', item_code: 'BAK-009', brand_name: 'Harvest' },
      ],
    },
    'Bread',
    'jambo beard',
    aliasesMap
  );
  assert.equal(multiGrp.isAliasPromoted, true);
  assert.equal(multiGrp.primaryName, 'Jambo Beard Big');
  assert.equal(multiGrp.canonicalSubtitle, 'Bread');
});

// ---------------------------------------------------------------------------
// 2. Standard Unit Conversions, Unified Purchase Units & Nested Packaging
// ---------------------------------------------------------------------------

test('Standard unit conversions auto-lock accurately and nested packaging resolves recursively', () => {
  const pu = loadTsModule('src/lib/inventory/purchase-units.ts');

  assert.equal(pu.getStandardConversionFactor('kg', 'g'), 1000);
  assert.equal(pu.getStandardConversionFactor('g', 'kg'), 0.001);
  assert.equal(pu.getStandardConversionFactor('g', 'mg'), 1000);
  assert.equal(pu.getStandardConversionFactor('L', 'ml'), 1000);
  assert.equal(pu.getStandardConversionFactor('ml', 'L'), 0.001);
  assert.equal(pu.getStandardConversionFactor('dozen', 'pcs'), 12);
  assert.equal(pu.getStandardConversionFactor('g', 'g'), 1);
  assert.equal(pu.getStandardConversionFactor('Bottle', 'g'), null);

  const units = [
    { id: 'u-g', name: 'Gram', symbol: 'g', is_active: true },
    { id: 'u-kg', name: 'Kilogram', symbol: 'kg', is_active: true },
    { id: 'u-pcs', name: 'Pieces', symbol: 'pcs', is_active: true },
  ];

  // Direct + Nested packaging tree (Bottle 850g, Box = 12 x Bottle = 10,200g)
  const packs = [
    {
      id: 'pkg-bottle',
      inventory_item_id: 'item-1',
      pack_unit_name: 'Bottle (850 g)',
      pack_size_in_base_units: 850,
      is_default: true,
      is_active: true,
    },
    {
      id: 'pkg-box',
      inventory_item_id: 'item-1',
      pack_unit_name: 'Box',
      pack_size_in_base_units: 10200,
      parent_packaging_unit_id: 'pkg-bottle',
      units_per_parent: 12,
      is_default: false,
      is_active: true,
    },
  ];

  const tree = pu.resolvePackagingTree(packs);
  assert.equal(tree.get('pkg-bottle')?.effectiveSize, 850);
  assert.equal(tree.get('pkg-box')?.effectiveSize, 10200);
  assert.equal(tree.get('pkg-box')?.isNested, true);

  // If child bottle updates to 900g, resolvePackagingTree computes 10,800g
  const updatedTree = pu.resolvePackagingTree([
    { ...packs[0], pack_size_in_base_units: 900 },
    packs[1],
  ]);
  assert.equal(updatedTree.get('pkg-box')?.effectiveSize, 10800);

  // Unified getItemPurchaseUnits surfaces demoted base g, standard kg, Bottle, and nested Box
  const opts = pu.getItemPurchaseUnits(
    { id: 'item-1', unit_id: 'u-g' },
    units,
    packs,
    'en'
  );
  const keys = opts.map((o) => o.label);
  const baseOpt = opts.find((o) => o.kind === 'base');
  assert.ok(baseOpt);
  assert.equal(baseOpt.label, 'g (Base unit)');
  assert.equal(baseOpt.shortSymbol, 'g');
  assert.equal(baseOpt.tier, 'base');
  assert.equal(baseOpt.factorToBase, 1);
  assert.ok(keys.some((k) => k.includes('Kilogram')));
  assert.ok(keys.some((k) => k.includes('Bottle (850 g)')));
  const boxOpt = opts.find((o) => o.packagingUnitId === 'pkg-box');
  assert.ok(boxOpt);
  assert.equal(boxOpt.factorToBase, 10200);
  assert.equal(boxOpt.isNested, true);
});

// ---------------------------------------------------------------------------
// 3. Per-User Purchase Draft Retention & User Isolation
// ---------------------------------------------------------------------------

test('Per-user purchase invoice draft storage isolates users and preserves line order', () => {
  const store = new Map();
  const prevWindow = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
  };

  try {
    const draftMod = loadTsModule('src/lib/purchases/draft.ts', { fresh: true });
    const linesA = [
      { item_id: 'i-1', item_name: 'Maida', quantity: '50', rate: '34', line_total: '1700', line_notes: 'fresh batch' },
      { item_id: 'i-2', item_name: 'Oil', quantity: '2', rate: '1800', line_total: '3600' },
    ];
    draftMod.savePurchaseDraft('user-A', {
      draftId: 'd-A',
      selectedVendorId: 'v-1',
      purchaseDate: '2026-12-06',
      invoiceNumber: 'INV-101',
      freight: '50',
      notes: 'Keep in store',
      lines: linesA,
    });

    // User B sees nothing
    assert.equal(draftMod.loadPurchaseDraft('user-B'), null);

    // User B saves own draft without overwriting User A
    draftMod.savePurchaseDraft('user-B', {
      draftId: 'd-B',
      selectedVendorId: 'v-2',
      purchaseDate: '2026-12-06',
      invoiceNumber: 'INV-202',
      freight: '',
      notes: '',
      lines: [{ item_id: 'i-9', item_name: 'Sugar', quantity: '10', rate: '45', line_total: '450' }],
    });

    const loadedA = draftMod.loadPurchaseDraft('user-A');
    const loadedB = draftMod.loadPurchaseDraft('user-B');
    assert.equal(loadedA?.invoiceNumber, 'INV-101');
    assert.equal(loadedA?.lines.length, 2);
    assert.equal(loadedA?.lines[0].item_id, 'i-1');
    assert.equal(loadedA?.lines[0].line_notes, 'fresh batch');
    assert.equal(loadedA?.lines[1].item_id, 'i-2');
    assert.equal(loadedB?.invoiceNumber, 'INV-202');

    draftMod.clearPurchaseDraft('user-A');
    assert.equal(draftMod.loadPurchaseDraft('user-A'), null);
    assert.equal(draftMod.loadPurchaseDraft('user-B')?.invoiceNumber, 'INV-202');
  } finally {
    globalThis.window = prevWindow;
  }
});

// ---------------------------------------------------------------------------
// 4. Live Supabase DB Verification & Transactional Trigger / Order Tests
// ---------------------------------------------------------------------------

test('Live Supabase DB corrections, packaging trigger & purchase_lines sort_order verify cleanly', async () => {
  const envPath = path.join(WORKSPACE_ROOT, '.env.local');
  if (!fs.existsSync(envPath)) return;
  for (const l of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = l.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  if (!process.env.DATABASE_URL) return;

  const { Client } = require('pg');
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();

  try {
    // A. Verify DIS-002 & AAT-007 live balances & November 2026 snapshots
    const itemsRes = await client.query(`
      SELECT item_code, current_stock::numeric, current_weighted_average_cost::numeric, brand_name
      FROM inventory_items
      WHERE item_code IN ('DIS-002', 'AAT-007', 'ITM-TIN-127223-534')
    `);
    const byCode = Object.fromEntries(itemsRes.rows.map((r) => [r.item_code, r]));

    assert.equal(Number(byCode['DIS-002'].current_stock), 400);
    assert.equal(Number(byCode['DIS-002'].current_weighted_average_cost), 2);
    assert.equal(Number(byCode['AAT-007'].current_stock), 75000);
    assert.equal(Number(byCode['AAT-007'].current_weighted_average_cost), 0.034);
    assert.equal(byCode['ITM-TIN-127223-534'].brand_name, 'Golden Crown');
    assert.equal(Number(byCode['ITM-TIN-127223-534'].current_stock), 15600);

    // B. Verify November 2026 month_end_consumption values (query under service_role view guard)
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE service_role');
    const novRes = await client.query(`
      SELECT sku AS item_code, opening::numeric, purchases::numeric, physical::numeric, expected::numeric, consumption::numeric, unit_cost::numeric, purchase_value::numeric
      FROM month_end_consumption
      WHERE closing_period = '2026-11-01'::date
        AND sku IN ('DIS-002', 'AAT-007')
    `);
    await client.query('ROLLBACK');
    const novByCode = Object.fromEntries(novRes.rows.map((r) => [r.item_code, r]));
    assert.equal(Number(novByCode['DIS-002'].opening), 40);
    assert.equal(Number(novByCode['DIS-002'].purchases), 40);
    assert.equal(Number(novByCode['DIS-002'].physical), 8);
    assert.equal(Number(novByCode['DIS-002'].expected), 80);
    assert.equal(Number(novByCode['DIS-002'].consumption), 72);
    assert.equal(Number(novByCode['DIS-002'].unit_cost), 100);
    assert.equal(Number(novByCode['DIS-002'].purchase_value), 4000);

    assert.equal(Number(novByCode['AAT-007'].opening), 39000);
    assert.equal(Number(novByCode['AAT-007'].purchases), 250000);
    assert.equal(Number(novByCode['AAT-007'].physical), 25000);
    assert.equal(Number(novByCode['AAT-007'].expected), 289000);
    assert.equal(Number(novByCode['AAT-007'].consumption), 264000);
    assert.equal(Number(novByCode['AAT-007'].unit_cost), 0.034);
    assert.equal(Number(novByCode['AAT-007'].purchase_value), 8500);

    // C. Verify Green Chilli Sauce & White Pepper Powder & Kitchen King Masala — MDH packagings exist
    const pkgRes = await client.query(`
      SELECT i.item_code, p.pack_unit_name, p.pack_size_in_base_units::numeric
      FROM item_packaging_units p
      JOIN inventory_items i ON i.id = p.inventory_item_id
      WHERE i.item_code IN ('CHI-010', 'SPM-018', 'SPM-014-MDH', 'ITM-TIN-127223-534') AND p.is_active = true
    `);
    assert.ok(pkgRes.rows.some((r) => r.item_code === 'CHI-010' && Number(r.pack_size_in_base_units) === 800));
    assert.ok(pkgRes.rows.some((r) => r.item_code === 'SPM-018' && Number(r.pack_size_in_base_units) === 100));
    assert.ok(pkgRes.rows.some((r) => r.item_code === 'SPM-014-MDH' && r.pack_unit_name === 'Box (100 g)'));
    assert.ok(pkgRes.rows.some((r) => r.item_code === 'ITM-TIN-127223-534' && r.pack_unit_name === 'Tin (650 g)'));

    // D. Transactional DB trigger test for nested item_packaging_units (rolled back)
    const anyItem = await client.query(`SELECT id FROM inventory_items WHERE item_code = 'AAT-007' LIMIT 1`);
    const itemId = anyItem.rows[0].id;
    await client.query('BEGIN');
    const childIns = await client.query(
      `INSERT INTO item_packaging_units(inventory_item_id, brand_name, pack_unit_name, pack_size_in_base_units, is_active)
       VALUES ($1, 'TestBrand', 'Bottle', 850, true) RETURNING id`,
      [itemId]
    );
    const childId = childIns.rows[0].id;
    const parentIns = await client.query(
      `INSERT INTO item_packaging_units(inventory_item_id, brand_name, pack_unit_name, pack_size_in_base_units, parent_packaging_unit_id, units_per_parent, is_active)
       VALUES ($1, 'TestBrand', 'Box', 1, $2, 12, true) RETURNING id, pack_size_in_base_units::numeric`,
      [itemId, childId]
    );
    assert.equal(Number(parentIns.rows[0].pack_size_in_base_units), 10200);
    await client.query(`UPDATE item_packaging_units SET pack_size_in_base_units = 900 WHERE id = $1`, [childId]);
    const parentAfter = await client.query(
      `SELECT pack_size_in_base_units::numeric FROM item_packaging_units WHERE id = $1`,
      [parentIns.rows[0].id]
    );
    assert.equal(Number(parentAfter.rows[0].pack_size_in_base_units), 10800);
    await client.query('ROLLBACK');

    // E. Transactional sort_order preservation test via edit_purchase_invoice (rolled back)
    const samplePo = await client.query(`
      SELECT ph.id, ph.vendor_id, ph.purchase_date, ph.invoice_number, ph.notes,
             jsonb_agg(jsonb_build_object(
               'item_id', pl.item_id,
               'quantity', pl.quantity,
               'rate', pl.rate,
               'total_amount', pl.total_amount,
               'packaging_unit_id', pl.packaging_unit_id,
               'brand_name_snapshot', pl.brand_name_snapshot,
               'pack_unit_snapshot', pl.pack_unit_snapshot,
               'pack_quantity', pl.pack_quantity,
               'pack_rate', pl.pack_rate,
               'conversion_factor_snapshot', pl.conversion_factor_snapshot
             ) ORDER BY pl.sort_order ASC, pl.id ASC) AS lines
      FROM purchase_headers ph
      JOIN purchase_lines pl ON pl.purchase_id = ph.id
      WHERE ph.status <> 'cancelled'
      GROUP BY ph.id
      HAVING count(pl.id) >= 2
      LIMIT 1
    `);
    if (samplePo.rows.length > 0) {
      const po = samplePo.rows[0];
      const origLines = po.lines;
      const reversedWithOrder = [...origLines].reverse().map((l, idx) => ({ ...l, sort_order: idx }));
      await client.query('BEGIN');
      await client.query(
        `SELECT public.edit_purchase_invoice($1, $2, $3, $4, $5, $6::jsonb, NULL)`,
        [po.id, po.vendor_id, po.purchase_date, po.invoice_number, po.notes, JSON.stringify(reversedWithOrder)]
      );
      const reloaded = await client.query(
        `SELECT item_id, sort_order FROM purchase_lines WHERE purchase_id = $1 ORDER BY sort_order ASC, id ASC`,
        [po.id]
      );
      assert.equal(reloaded.rows[0].item_id, reversedWithOrder[0].item_id);
      assert.equal(reloaded.rows[0].sort_order, 0);
      assert.equal(reloaded.rows[1].item_id, reversedWithOrder[1].item_id);
      assert.equal(reloaded.rows[1].sort_order, 1);
      await client.query('ROLLBACK');
    }

    // F. Transactional recalculate_packaging_unit_history with 2 lines of the same item & quantity (rolled back)
    const vendorRow = await client.query(`SELECT id FROM vendors WHERE is_active = true LIMIT 1`);
    const unitRow = await client.query(`SELECT unit_id FROM inventory_items WHERE id = $1`, [itemId]);
    if (vendorRow.rows.length > 0 && unitRow.rows.length > 0) {
      await client.query('BEGIN');
      const pkgIns = await client.query(
        `INSERT INTO item_packaging_units(inventory_item_id, brand_name, pack_unit_name, pack_size_in_base_units, is_active)
         VALUES ($1, 'TestRecalc', 'Bag', 500, true) RETURNING id`,
        [itemId]
      );
      const pkgId = pkgIns.rows[0].id;
      const poId = '11111111-2222-4333-8444-555555555555';
      await client.query(
        `SELECT public.save_purchase_bill($1, true, $2, '2026-12-06', 'TEST-RECALC-01', 'test', $3::jsonb, 0, NULL, '{}')`,
        [
          poId,
          vendorRow.rows[0].id,
          JSON.stringify([
            {
              item_id: itemId,
              unit_id: unitRow.rows[0].unit_id,
              quantity: 1000,
              rate: 0.04,
              total_amount: 40,
              packaging_unit_id: pkgId,
              brand_name_snapshot: 'TestRecalc',
              pack_unit_snapshot: 'Bag',
              pack_quantity: 2,
              pack_rate: 20,
              conversion_factor_snapshot: 500,
              sort_order: 0,
            },
            {
              item_id: itemId,
              unit_id: unitRow.rows[0].unit_id,
              quantity: 1000,
              rate: 0.04,
              total_amount: 40,
              packaging_unit_id: pkgId,
              brand_name_snapshot: 'TestRecalc',
              pack_unit_snapshot: 'Bag',
              pack_quantity: 2,
              pack_rate: 20,
              conversion_factor_snapshot: 500,
              sort_order: 1,
            },
          ]),
        ]
      );
      await client.query(`UPDATE item_packaging_units SET pack_size_in_base_units = 600 WHERE id = $1`, [pkgId]);
      const recalcRes = await client.query(`SELECT public.recalculate_packaging_unit_history($1, NULL) AS res`, [pkgId]);
      assert.equal(recalcRes.rows[0].res.updated_lines, 2);
      const updatedLines = await client.query(
        `SELECT quantity::numeric, sort_order FROM purchase_lines WHERE purchase_id = $1 ORDER BY sort_order ASC`,
        [poId]
      );
      assert.equal(updatedLines.rows.length, 2);
      assert.equal(Number(updatedLines.rows[0].quantity), 1200);
      assert.equal(Number(updatedLines.rows[1].quantity), 1200);
      await client.query('ROLLBACK');
    }
  } finally {
    await client.end();
  }
});
