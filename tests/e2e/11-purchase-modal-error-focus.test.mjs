import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { WORKSPACE_ROOT } from './helpers/env.mjs';
import { loadTsModule } from './helpers/ts-loader.mjs';

const { validatePurchaseDraft, getPurchaseLineRowId } = loadTsModule(
  'src/lib/purchases/purchase-validation.ts'
);

const enPurchases = JSON.parse(
  fs.readFileSync(path.join(WORKSPACE_ROOT, 'src/locales/en/purchases.json'), 'utf8')
);
const hiPurchases = JSON.parse(
  fs.readFileSync(path.join(WORKSPACE_ROOT, 'src/locales/hi/purchases.json'), 'utf8')
);

function makeTranslator(dict) {
  return (key, params) => {
    const parts = key.replace(/^purchases\./, '').split('.');
    let cur = dict;
    for (const p of parts) {
      cur = cur && typeof cur === 'object' ? cur[p] : undefined;
    }
    if (typeof cur !== 'string') return key;
    if (!params) return cur;
    return cur.replace(/\{([a-zA-Z0-9_]+)\}/g, (m, k) => (k in params ? String(params[k]) : m));
  };
}

const tEn = makeTranslator(enPurchases);
const tHi = makeTranslator(hiPurchases);

function makeValidLine(index, overrides = {}) {
  const n = index + 1;
  return {
    id: `row-${n}`,
    item_id: `item-${n}`,
    item_name: `Item ${n}`,
    use_pack: false,
    base_unit_canonical: 'kg',
    base_unit_symbol: 'kg',
    quantity: '5',
    rate: '100',
    line_total: '500',
    unit_selection_pending: false,
    ...overrides,
  };
}

test('validatePurchaseDraft catches single-row missing unit on 8-item bill preserving #6 rowNumber and EN/HI messages', () => {
  const lines = Array.from({ length: 8 }, (_, idx) =>
    idx === 5
      ? makeValidLine(idx, {
          item_name: 'Bread Crumbs',
          quantity: '2',
          rate: '120',
          line_total: '240',
          unit_selection_pending: true,
        })
      : makeValidLine(idx)
  );

  const resEn = validatePurchaseDraft(
    { selectedVendorId: 'v-1', purchaseDate: '2026-12-15', conveyance: '50', lines },
    { locale: 'en', t: tEn }
  );

  assert.equal(resEn.isValid, false);
  assert.equal(resEn.hasHeaderErrors, false);
  assert.deepEqual(resEn.errorRowIds, ['row-6']);
  assert.equal(resEn.rowErrorsById['row-6'].rowNumber, 6);
  assert.equal(resEn.rowErrorsById['row-6'].itemName, 'Bread Crumbs');
  assert.deepEqual(resEn.rowErrorsById['row-6'].fieldOrder, ['unit']);
  assert.equal(resEn.rowErrorsById['row-6'].fields.unit, 'Select a unit');
  assert.deepEqual(resEn.firstErrorTarget, {
    kind: 'row',
    rowId: 'row-6',
    rowNumber: 6,
    field: 'unit',
  });
  assert.ok(resEn.firstErrorMessage.includes('#6'));
  assert.ok(resEn.firstErrorMessage.includes('Bread Crumbs'));

  const resHi = validatePurchaseDraft(
    { selectedVendorId: 'v-1', purchaseDate: '2026-12-15', conveyance: '', lines },
    { locale: 'hi', t: tHi }
  );
  assert.equal(resHi.rowErrorsById['row-6'].fields.unit, 'यूनिट चुनें');
  assert.ok(resHi.firstErrorMessage.includes('#6'));
  assert.ok(resHi.firstErrorMessage.includes('Bread Crumbs'));
});

test('validatePurchaseDraft inspects all rows in one pass for multi-row mixed errors', () => {
  const lines = [
    makeValidLine(0),
    makeValidLine(1, { item_id: '', item_name: '' }), // row 2: missing item
    makeValidLine(2),
    makeValidLine(3),
    makeValidLine(4),
    makeValidLine(5, {
      item_name: 'Bread Crumbs',
      unit_selection_pending: true,
      line_total: '',
    }), // row 6: missing unit + empty amount
    makeValidLine(6),
    makeValidLine(7, {
      item_name: 'Sugar',
      quantity: '0',
      rate: '-10',
      line_total: '0',
    }), // row 8: qty <= 0 + negative rate
  ];

  const res = validatePurchaseDraft(
    { selectedVendorId: 'v-1', purchaseDate: '2026-12-15', conveyance: '0', lines },
    { locale: 'en', t: tEn }
  );

  assert.equal(res.isValid, false);
  assert.deepEqual(res.errorRowIds, ['row-2', 'row-6', 'row-8']);
  assert.deepEqual(res.rowErrorsById['row-2'].fieldOrder, ['item']);
  assert.deepEqual(res.rowErrorsById['row-6'].fieldOrder, ['unit', 'amount']);
  assert.deepEqual(res.rowErrorsById['row-8'].fieldOrder, ['qty', 'rate']);
  assert.equal(res.summaryMessage, '3 items need attention before saving.');

  const resHi = validatePurchaseDraft(
    { selectedVendorId: 'v-1', purchaseDate: '2026-12-15', conveyance: '0', lines },
    { locale: 'hi', t: tHi }
  );
  assert.equal(resHi.summaryMessage, 'सेव करने से पहले 3 आइटम ठीक करें।');
});

test('validatePurchaseDraft validates header errors (vendor, invalid calendar date, negative conveyance) alongside row errors', () => {
  const lines = [
    makeValidLine(0),
    makeValidLine(1, { item_name: 'Oil', line_total: '-5' }),
  ];

  const res = validatePurchaseDraft(
    {
      selectedVendorId: '',
      purchaseDate: '2026-02-30',
      conveyance: '-25',
      lines,
    },
    { locale: 'en', t: tEn }
  );

  assert.equal(res.isValid, false);
  assert.equal(res.hasHeaderErrors, true);
  assert.equal(res.headerErrors.vendor, 'Select a vendor');
  assert.equal(res.headerErrors.purchaseDate, 'Select valid date');
  assert.equal(res.headerErrors.conveyance, 'Enter valid conveyance');
  assert.deepEqual(res.errorRowIds, ['row-2']);
  assert.deepEqual(res.rowErrorsById['row-2'].fieldOrder, ['amount']);
  assert.deepEqual(res.firstErrorTarget, { kind: 'header', field: 'vendor' });
  assert.equal(res.summaryMessage, 'Fix the highlighted bill details and 1 item(s) before saving.');
});

test('validatePurchaseDraft supports live partial fix and full resolution transitions', () => {
  const initialLines = Array.from({ length: 8 }, (_, idx) => {
    if (idx === 5) {
      return makeValidLine(idx, {
        item_name: 'Bread Crumbs',
        unit_selection_pending: true,
      });
    }
    if (idx === 7) {
      return makeValidLine(idx, {
        item_name: 'Butter',
        quantity: '',
        rate: '500',
        line_total: '',
      });
    }
    return makeValidLine(idx);
  });

  const step1 = validatePurchaseDraft(
    { selectedVendorId: 'v-1', purchaseDate: '2026-12-15', conveyance: '', lines: initialLines },
    { locale: 'en', t: tEn }
  );
  assert.deepEqual(step1.errorRowIds, ['row-6', 'row-8']);

  // User fixes row #6 unit only (moving quantity into pack_quantity just like handleSelectResolvedUnit)
  const afterPartialFix = initialLines.map((l, idx) =>
    idx === 5
      ? {
          ...l,
          unit_selection_pending: false,
          use_pack: true,
          pack_unit: 'Packet',
          pack_quantity: l.quantity,
          pack_rate: l.rate,
          conversion_factor: 1,
        }
      : l
  );
  const step2 = validatePurchaseDraft(
    { selectedVendorId: 'v-1', purchaseDate: '2026-12-15', conveyance: '', lines: afterPartialFix },
    { locale: 'en', t: tEn }
  );
  assert.equal(step2.isValid, false);
  assert.equal(step2.rowErrorsById['row-6'], undefined);
  assert.deepEqual(step2.errorRowIds, ['row-8']);
  assert.deepEqual(step2.rowErrorsById['row-8'].fieldOrder, ['qty', 'amount']);

  // User fixes row #8 qty & amount
  const afterFullFix = afterPartialFix.map((l, idx) =>
    idx === 7 ? { ...l, quantity: '3', line_total: '1500' } : l
  );
  const step3 = validatePurchaseDraft(
    { selectedVendorId: 'v-1', purchaseDate: '2026-12-15', conveyance: '', lines: afterFullFix },
    { locale: 'en', t: tEn }
  );
  assert.equal(step3.isValid, true);
  assert.deepEqual(step3.errorRowIds, []);
  assert.equal(step3.firstErrorMessage, null);
  assert.equal(step3.summaryMessage, null);
  assert.equal(step3.firstErrorTarget, null);
});

test('validatePurchaseDraft handles pack mode, zero-rate samples, empty lines, and deterministic fallback row IDs', () => {
  const emptyRes = validatePurchaseDraft(
    { selectedVendorId: 'v-1', purchaseDate: '2026-12-15', conveyance: '', lines: [] },
    { locale: 'en', t: tEn }
  );
  assert.equal(emptyRes.isValid, false);
  assert.ok(emptyRes.headerErrors.lines);

  const packValidRes = validatePurchaseDraft(
    {
      selectedVendorId: 'v-1',
      purchaseDate: '2026-12-15',
      conveyance: '',
      lines: [
        {
          item_id: 'i-1',
          item_name: 'Free Sample Oil',
          use_pack: true,
          pack_unit: 'Bottle',
          pack_quantity: '2',
          pack_rate: '0',
          conversion_factor: 1,
          line_total: '0',
          unit_selection_pending: false,
        },
      ],
    },
    { locale: 'en', t: tEn }
  );
  assert.equal(packValidRes.isValid, true);

  const missingPackUnitRes = validatePurchaseDraft(
    {
      selectedVendorId: 'v-1',
      purchaseDate: '2026-12-15',
      conveyance: '',
      lines: [
        {
          item_id: 'i-1',
          item_name: 'Oil',
          use_pack: true,
          pack_unit: '',
          pack_quantity: 'abc',
          pack_rate: '100',
          conversion_factor: 1,
          line_total: '100',
        },
      ],
    },
    { locale: 'en', t: tEn }
  );
  assert.equal(missingPackUnitRes.isValid, false);
  assert.deepEqual(missingPackUnitRes.rowErrorsById['row-1'].fieldOrder, ['qty', 'unit']);
  assert.equal(getPurchaseLineRowId({ line_id: 'db-line-9' }, 0), 'db-line-9');
});

test('PurchaseModal.tsx and globals.css implement error-focus mode contracts without native <select>', () => {
  const modalSrc = fs.readFileSync(
    path.join(WORKSPACE_ROOT, 'src/components/purchases/PurchaseModal.tsx'),
    'utf8'
  );
  const cssSrc = fs.readFileSync(path.join(WORKSPACE_ROOT, 'src/app/globals.css'), 'utf8');

  assert.equal(/<select\b/.test(modalSrc), false, 'PurchaseModal must not use native <select>');
  assert.ok(modalSrc.includes('noValidate'), 'PurchaseModal form must use noValidate so SearchableSelect required never blocks custom error-focus');
  assert.ok(modalSrc.includes('validatePurchaseDraft('));
  assert.ok(modalSrc.includes('errorFocusMode'));
  assert.ok(modalSrc.includes('errorAttentionNonce'));
  assert.ok(modalSrc.includes('data-purchase-error-focus-bar="true"'));
  assert.ok(modalSrc.includes('data-purchase-show-all="true"'));
  assert.ok(modalSrc.includes('data-purchase-row-id={rowId}'));
  assert.ok(modalSrc.includes('data-purchase-field-error='));
  assert.ok(modalSrc.includes('focusBarRowsFixedHeaderPending'));
  assert.equal(/!(?:border|bg)-rose-/.test(modalSrc), false, 'Header triggers must not use !important rose utilities that block @keyframes yatra-field-flash');

  assert.ok(cssSrc.includes('@keyframes yatra-error-shake'));
  assert.ok(cssSrc.includes('@keyframes yatra-field-flash'));
  assert.ok(cssSrc.includes('prefers-reduced-motion: reduce'));
  assert.ok(cssSrc.includes('#fff1f2'));
});
