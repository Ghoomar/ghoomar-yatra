import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTsModule } from './helpers/ts-loader.mjs';

test('normalizeUnit and getUnitDimension keep can distinct from tin', () => {
  const units = loadTsModule('src/lib/sops/costing/units.ts');

  assert.equal(units.normalizeUnit('can'), 'can');
  assert.equal(units.normalizeUnit('Can'), 'can');
  assert.equal(units.normalizeUnit('cans'), 'can');
  assert.equal(units.normalizeUnit('कैन'), 'can');
  assert.equal(units.normalizeUnit('tin'), 'tin');
  assert.equal(units.normalizeUnit('tins'), 'tin');

  assert.equal(units.getUnitDimension('can'), 'CONTAINER');
  assert.equal(units.getUnitDimension('tin'), 'CONTAINER');
  assert.equal(units.areUnitsCompatible('can', 'tin'), false);
  assert.equal(units.areUnitsCompatible('can', 'can'), true);
});

test('Inventory Qty, Rate, and Unit Label display stay synced to can (never tin) for BEV-014 and all Can items', () => {
  const fmt = loadTsModule('src/lib/units/display-format.ts');

  // English
  assert.equal(fmt.formatSmartQty(0, 'can', 'en'), '0 can');
  assert.equal(fmt.formatSmartQty(24, 'can', 'en'), '24 can');
  assert.equal(fmt.formatSmartQty(0, 'tin', 'en'), '0 tin');
  assert.equal(fmt.formatSmartRate(35, 'can', 'en'), '₹35/can');
  assert.equal(fmt.formatUnitLabel('can', 'en'), 'can');
  assert.equal(fmt.formatUnitLabel('Can', 'en'), 'can');

  // Hindi
  assert.equal(fmt.formatSmartQty(0, 'can', 'hi', 'कैन'), '0 कैन');
  assert.equal(fmt.formatSmartQty(24, 'can', 'hi'), '24 कैन');
  assert.equal(fmt.formatSmartQty(0, 'tin', 'hi'), '0 टिन');
  assert.equal(fmt.formatSmartRate(35, 'can', 'hi', { unitSymbolHi: 'कैन' }), '₹35/कैन');
  assert.equal(fmt.formatUnitLabel('can', 'hi', 'कैन'), 'कैन');
});
