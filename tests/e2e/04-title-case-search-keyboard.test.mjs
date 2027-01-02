import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { loadTsModule } from './helpers/ts-loader.mjs';

test('formatProperNoun normalizes casing while preserving acronyms, units, CamelCase, and Hindi', () => {
  const { formatProperNoun } = loadTsModule('src/lib/text/title-case.ts');

  assert.equal(formatProperNoun('kala namak'), 'Kala Namak');
  assert.equal(formatProperNoun('beard garem'), 'Beard Garem');
  assert.equal(formatProperNoun('jambo beard mini'), 'Jambo Beard Mini');
  assert.equal(formatProperNoun('High Speed Diesel (HSD)'), 'High Speed Diesel (HSD)');
  assert.equal(formatProperNoun('InkTank Printer Ink - Cyan'), 'InkTank Printer Ink - Cyan');
  assert.equal(formatProperNoun('Bol. AT-MOX'), 'Bol. AT-MOX');
  assert.equal(formatProperNoun('Box (500 g)'), 'Box (500 g)');
  assert.equal(formatProperNoun('water bottle (1 l)'), 'Water Bottle (1 L)');
  assert.equal(formatProperNoun('78 mm thermal paper roll'), '78 mm Thermal Paper Roll');
  assert.equal(formatProperNoun('sprite (for mocktails)'), 'Sprite (For Mocktails)');
  assert.equal(formatProperNoun('red chilli powder — mdh'), 'Red Chilli Powder — MDH');
  assert.equal(formatProperNoun('लाल मिर्च पाउडर'), 'लाल मिर्च पाउडर');
});

test('Loose brand pill is never suppressed while Generic stays hidden', () => {
  const display = loadTsModule('src/lib/inventory/display.ts');

  const loose = display.formatInventoryItemDisplay({
    name: 'Red Chilli Powder — Loose',
    brand_name: 'Loose',
    item_code: 'SPM-042',
  });
  assert.equal(loose.canonicalName, 'Red Chilli Powder');
  assert.equal(loose.brandLabel, 'Loose');

  const mdh = display.formatInventoryItemDisplay({
    name: 'Red Chilli Powder — mdh',
    brand_name: 'mdh',
    item_code: 'SPM-RCP-MDH',
  });
  assert.equal(mdh.canonicalName, 'Red Chilli Powder');
  assert.equal(mdh.brandLabel, 'MDH');

  const generic = display.formatInventoryItemDisplay({
    name: 'kala namak',
    brand_name: 'Generic',
    item_code: 'SPM-001',
  });
  assert.equal(generic.canonicalName, 'Kala Namak');
  assert.equal(generic.brandLabel, null);
});

test('Search decouples Hindi mirch from unrelated English chilli items and ranks relevance properly', () => {
  const search = loadTsModule('src/lib/inventory/search.ts');

  const aliasesMap = {
    'grp-rcp': ['Lal Mirch', 'Lal Mirch Powder', 'Chilli Powder'],
  };

  const items = [
    { id: 'frz-007', name: 'Herb Chilli Burger Patty', item_code: 'FRZ-007' },
    { id: 'spm-005', name: 'Chilli Flakes', item_code: 'SPM-005' },
    { id: 'sau-006', name: 'Sweet Chilli Sauce', item_code: 'SAU-006' },
    { id: 'spm-042', group_id: 'grp-rcp', name: 'Red Chilli Powder — Loose', brand_name: 'Loose', item_code: 'SPM-042' },
    { id: 'veg-018', name: 'Hari Mirch', item_code: 'VEG-018' },
    { id: 'spm-015', name: 'Mirch', item_code: 'SPM-015' },
  ];

  // Searching "mirch" MUST exclude Herb Chilli Burger Patty, Chilli Flakes, Sweet Chilli Sauce
  const mirchResults = search.filterInventoryItems(items, 'mirch', aliasesMap);
  const mirchCodes = mirchResults.map((r) => r.item_code);
  assert.ok(!mirchCodes.includes('FRZ-007'), 'Should exclude Herb Chilli Burger Patty');
  assert.ok(!mirchCodes.includes('SPM-005'), 'Should exclude Chilli Flakes');
  assert.ok(!mirchCodes.includes('SAU-006'), 'Should exclude Sweet Chilli Sauce');
  assert.ok(mirchCodes.includes('VEG-018'), 'Should match Hari Mirch');
  assert.ok(mirchCodes.includes('SPM-042'), 'Should inherit group alias Lal Mirch onto Red Chilli Powder');
  assert.equal(mirchCodes[0], 'SPM-015', 'Exact match should rank #1');
  assert.equal(mirchCodes[1], 'VEG-018', 'Canonical whole-word Hari Mirch should rank ahead of alias match');

  // Searching "chilly" still matches English chilli spelling variants
  const chillyResults = search.filterInventoryItems(items, 'chilly', aliasesMap);
  const chillyCodes = chillyResults.map((r) => r.item_code);
  assert.ok(chillyCodes.includes('SPM-005'));
  assert.ok(chillyCodes.includes('FRZ-007'));
  assert.ok(chillyCodes.includes('SPM-042'));
});

test('Modal stack closes ONLY topmost overlay in LIFO order and stepListIndex wraps cleanly', () => {
  const { createModalStackController } = loadTsModule('src/lib/keyboard/modal-stack.ts');
  const { stepListIndex } = loadTsModule('src/hooks/useListKeyboardNav.ts');

  const closed = [];
  const stack = createModalStackController();
  const idOuter = Symbol('outer');
  const idPicker = Symbol('picker');
  const idAddBrand = Symbol('add-brand');

  stack.push({ id: idOuter, onEscape: () => closed.push('outer'), restoreFocusTo: null });
  stack.push({ id: idPicker, onEscape: () => closed.push('picker'), restoreFocusTo: null });
  stack.push({ id: idAddBrand, onEscape: () => closed.push('add-brand'), restoreFocusTo: null });

  assert.equal(stack.triggerTopEscape(), true);
  assert.deepEqual(closed, ['add-brand']);
  stack.pop(idAddBrand);

  assert.equal(stack.triggerTopEscape(), true);
  assert.deepEqual(closed, ['add-brand', 'picker']);
  stack.pop(idPicker);

  assert.equal(stack.triggerTopEscape(), true);
  assert.deepEqual(closed, ['add-brand', 'picker', 'outer']);
  stack.pop(idOuter);
  assert.equal(stack.triggerTopEscape(), false);

  // List index stepping
  assert.equal(stepListIndex(0, 1, 5, true), 1);
  assert.equal(stepListIndex(4, 1, 5, true), 0);
  assert.equal(stepListIndex(0, -1, 5, true), 4);
  assert.equal(stepListIndex(-1, 1, 5, true), 0);
  assert.equal(stepListIndex(0, 1, 0, true), -1);
});


test('Group-level Hindi aliases promote headline cleanly and bare patta/gobhi stay suppressed', () => {
  const { resolveInventorySearchDisplay, highlightMatchSegments } = loadTsModule('src/lib/inventory/display.ts');

  // Mirrors live Supabase inventory_item_aliases structure:
  // VEG-008/VEG-010 store Hindi aliases on group_id (item_id = null),
  // while VEG-019/SPM-047 store colloquial aliases on item_id (group_id = null).
  const aliasesMap = {
    'grp-cabbage': ['Patta Gobhi'],
    'grp-cauliflower': ['Fool Gobhi', 'Phool Gobhi'],
    'veg-019': ['Patta', 'Kadi Patta', 'Kadi'],
    'spm-047': ['Patta', 'Tez Patta', 'Bay Leaf'],
  };

  // A. Cabbage + "patta" -> Patta Gobhi (subtitle: Cabbage) with "Patta" highlighted
  const cabPatta = resolveInventorySearchDisplay(
    { id: 'veg-008', group_id: 'grp-cabbage', name: 'Cabbage', name_hi: 'पत्ता गोभी', item_code: 'VEG-008' },
    'Cabbage',
    'patta',
    aliasesMap
  );
  assert.equal(cabPatta.isAliasPromoted, true);
  assert.equal(cabPatta.primaryName, 'Patta Gobhi');
  assert.equal(cabPatta.canonicalSubtitle, 'Cabbage');
  assert.deepEqual(
    highlightMatchSegments(cabPatta.primaryName, 'patta').filter((s) => s.highlight).map((s) => s.text.toLowerCase()),
    ['patta']
  );

  // B. Cabbage + "gobhi" -> Patta Gobhi (subtitle: Cabbage) with "Gobhi" highlighted
  const cabGobhi = resolveInventorySearchDisplay(
    { id: 'veg-008', group_id: 'grp-cabbage', name: 'Cabbage', name_hi: 'पत्ता गोभी', item_code: 'VEG-008' },
    'Cabbage',
    'gobhi',
    aliasesMap
  );
  assert.equal(cabGobhi.isAliasPromoted, true);
  assert.equal(cabGobhi.primaryName, 'Patta Gobhi');
  assert.equal(cabGobhi.canonicalSubtitle, 'Cabbage');
  assert.deepEqual(
    highlightMatchSegments(cabGobhi.primaryName, 'gobhi').filter((s) => s.highlight).map((s) => s.text.toLowerCase()),
    ['gobhi']
  );

  // C. Cauliflower + "gobhi" -> prefers Phool Gobhi over Fool Gobhi (subtitle: Cauliflower)
  const caulGobhi = resolveInventorySearchDisplay(
    { id: 'veg-010', group_id: 'grp-cauliflower', name: 'Cauliflower', name_hi: 'गोभी', item_code: 'VEG-010' },
    'Cauliflower',
    'gobhi',
    aliasesMap
  );
  assert.equal(caulGobhi.isAliasPromoted, true);
  assert.equal(caulGobhi.primaryName, 'Phool Gobhi');
  assert.equal(caulGobhi.canonicalSubtitle, 'Cauliflower');

  // D. Bare "Patta" never promotes on VEG-019 or SPM-047; descriptive multi-word aliases win
  const curryPatta = resolveInventorySearchDisplay(
    { id: 'veg-019', group_id: 'grp-curry', name: 'Curry Leaves', name_hi: 'करी पत्ते', item_code: 'VEG-019' },
    'Curry Leaves',
    'patta',
    aliasesMap
  );
  assert.equal(curryPatta.isAliasPromoted, true);
  assert.equal(curryPatta.primaryName, 'Kadi Patta');
  assert.equal(curryPatta.canonicalSubtitle, 'Curry Leaves');

  const bayPatta = resolveInventorySearchDisplay(
    { id: 'spm-047', group_id: 'grp-bay', name: 'Bay Leaf', name_hi: 'बे पत्ता', item_code: 'SPM-047' },
    'Bay Leaf',
    'patta',
    aliasesMap
  );
  assert.equal(bayPatta.isAliasPromoted, true);
  assert.equal(bayPatta.primaryName, 'Tez Patta');
  assert.equal(bayPatta.canonicalSubtitle, 'Bay Leaf');

  // E. Standalone bare "Gobhi" or "Patta" ONLY alias must never promote
  const bareOnly = resolveInventorySearchDisplay(
    { id: 'test-bare', group_id: 'grp-bare', name: 'Sample Veg', item_code: 'TST-001' },
    'Sample Veg',
    'gobhi',
    { 'grp-bare': ['Gobhi', 'Patta'] }
  );
  assert.equal(bareOnly.isAliasPromoted, false);
  assert.equal(bareOnly.primaryName, 'Sample Veg');

  // F. Source contract: /inventory and InventoryItemPicker pass group_id to resolveInventorySearchDisplay
  const invSrc = fs.readFileSync(path.join(process.cwd(), 'src/app/inventory/page.tsx'), 'utf8');
  assert.match(invSrc, /resolveInventorySearchDisplay\(\s*\{[\s\S]*?group_id:\s*item\.group_id/);
  const pickerSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/inventory/InventoryItemPicker.tsx'), 'utf8');
  assert.match(pickerSrc, /resolveInventorySearchDisplay\(\s*\{[\s\S]*?group_id:\s*grp\.group_id\s*\|\|\s*grp\.id/);
});
