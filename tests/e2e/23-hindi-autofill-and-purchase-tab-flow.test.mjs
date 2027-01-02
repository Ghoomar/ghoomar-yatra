import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { WORKSPACE_ROOT } from './helpers/env.mjs';
import { loadTsModule } from './helpers/ts-loader.mjs';

const { suggestHindiName } = loadTsModule('src/lib/i18n/suggest-hindi.ts');

test('suggestHindiName converts Bharat Petroleum and 14+ vendor/person/item names to natural Devanagari', () => {
  assert.equal(suggestHindiName('Bharat Petroleum', 'vendor').suggestion, 'भारत पेट्रोलियम');
  assert.equal(suggestHindiName('BHARAT PETROLEUM', 'vendor').suggestion, 'भारत पेट्रोलियम');

  const cases = [
    ['Bharat Petroleum', 'vendor', ['भारत', 'पेट्रोलियम']],
    ['Indian Oil Corporation', 'vendor', ['इंडियन', 'ऑयल', 'कॉर्पोरेशन']],
    ['Hindustan Petroleum', 'vendor', ['हिंदुस्तान', 'पेट्रोलियम']],
    ['Sharma Traders', 'vendor', ['शर्मा', 'ट्रेडर्स']],
    ['Gupta Enterprises', 'vendor', ['गुप्ता', 'एंटरप्राइजेज']],
    ['Gupta Milk Depot', 'vendor', ['गुप्ता', 'मिल्क', 'डिपो']],
    ['Shri Balaji Kirana Bhandar', 'vendor', ['श्री', 'बालाजी', 'किराना', 'भंडार']],
    ['Agarwal Brothers Moradabad', 'vendor', ['अग्रवाल', 'ब्रदर्स', 'मुरादाबाद']],
    ['Ramesh Kumar Sharma', 'person', ['रमेश', 'कुमार', 'शर्मा']],
    ['Mohammad Imran Khan', 'person', ['मोहम्मद', 'इमरान', 'खान']],
    ['Sunita Devi', 'person', ['सुनीता', 'देवी']],
    ['Fresh Paneer', 'inventory_item', ['पनीर']],
    ['Amul Butter 500g', 'inventory_item', ['अमूल', '500']],
    ['Kitchen & Production', 'department', ['रसोई', 'एवं', 'उत्पादन']],
    ['Dal Makhani', 'menu_item', ['दाल', 'मखनी']],
    ['Bharat Petroleum Bill', 'expense_category', ['भारत', 'पेट्रोलियम']],
  ];

  for (const [input, entityType, expectedTokens] of cases) {
    const res = suggestHindiName(input, entityType);
    assert.equal(typeof res.suggestion, 'string');
    assert.ok(
      /[\u0900-\u097F]/.test(res.suggestion),
      `Expected Devanagari output for "${input}" (${entityType}), got "${res.suggestion}"`
    );
    assert.ok(
      !/[\u0966-\u096F]/.test(res.suggestion),
      `Must keep Arabic digits 0-9 (no Devanagari ०-९) for "${input}", got "${res.suggestion}"`
    );
    for (const token of expectedTokens) {
      assert.ok(
        res.suggestion.includes(token),
        `Expected "${token}" in suggestion for "${input}" (${entityType}), got "${res.suggestion}"`
      );
    }
  }
});

test('VendorModal and locales implement live Hindi auto-fill, isCustomHindi, and single plus signs', () => {
  const vendorSrc = fs.readFileSync(
    path.join(WORKSPACE_ROOT, 'src/components/vendors/VendorModal.tsx'),
    'utf8'
  );
  assert.ok(vendorSrc.includes('isCustomHindi'), 'VendorModal must track isCustomHindi');
  assert.ok(vendorSrc.includes('syncAutoHindi('), 'VendorModal must live auto-fill Hindi name');
  assert.ok(vendorSrc.includes("suggestHindiName(base, 'vendor').suggestion"));
  assert.ok(vendorSrc.includes('setIsCustomHindi(false)'), 'Auto-fill button must reset isCustomHindi');
  assert.equal(/<select\b/.test(vendorSrc), false, 'VendorModal must not use native <select>');

  const enPurchases = JSON.parse(
    fs.readFileSync(path.join(WORKSPACE_ROOT, 'src/locales/en/purchases.json'), 'utf8')
  );
  const hiPurchases = JSON.parse(
    fs.readFileSync(path.join(WORKSPACE_ROOT, 'src/locales/hi/purchases.json'), 'utf8')
  );
  for (const key of ['addShopName', 'addAltPhone', 'addPaymentTerms']) {
    assert.ok(
      !String(enPurchases.vendors.modal[key]).trim().startsWith('+'),
      `EN purchases.vendors.modal.${key} must not start with "+" (Plus icon already rendered)`
    );
    assert.ok(
      !String(hiPurchases.vendors.modal[key]).trim().startsWith('+'),
      `HI purchases.vendors.modal.${key} must not start with "+" (Plus icon already rendered)`
    );
  }
});

test('All direct suggestHindiName callers read .suggestion (no raw object leakage)', () => {
  function walk(dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, out);
      else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
    }
    return out;
  }

  const files = walk(path.join(WORKSPACE_ROOT, 'src'));
  const offenders = [];

  for (const file of files) {
    if (file.endsWith(path.join('src', 'lib', 'i18n', 'suggest-hindi.ts'))) continue;
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes('suggestHindiName(')) continue;

    // Match `suggestHindiName(...)` with balanced single-level parens and verify `.suggestion` follows
    const re = /suggestHindiName\((?:[^()]+|\([^()]*\))*\)/g;
    let match;
    while ((match = re.exec(text)) !== null) {
      const callEnd = match.index + match[0].length;
      const before = text.slice(Math.max(0, match.index - 20), match.index);
      const after = text.slice(callEnd, callEnd + 16);
      if (/\b(?:function|import)\b/.test(before)) continue;
      if (/\|\|\s*$/.test(before) && !/^\s*\.\s*suggestion\b/.test(after)) {
        offenders.push(`${path.relative(WORKSPACE_ROOT, file)}: ${match[0]}`);
      }
    }
  }

  assert.deepEqual(offenders, [], `Found suggestHindiName callers missing .suggestion: ${offenders.join(', ')}`);
});

test('EmployeeModal, ExpenseCategoriesManager, PaytmPosManager, and BilingualNameInput consumers track isCustomHindi', () => {
  const checkedFiles = [
    'src/components/people/EmployeeModal.tsx',
    'src/components/inventory/CountInlineItemEditorDrawer.tsx',
    'src/components/admin/settings/ExpenseCategoriesManager.tsx',
    'src/components/admin/settings/PaytmPosManager.tsx',
    'src/components/inventory/ItemModal.tsx',
    'src/components/admin/menu/CategoryModal.tsx',
    'src/components/admin/menu/ParentCategoryModal.tsx',
    'src/components/activities/ActivityMasterModal.tsx',
    'src/components/admin/EditCostRuleModal.tsx',
    'src/components/admin/PaymentMethodModal.tsx',
    'src/components/admin/UnitModal.tsx',
    'src/components/inventory/InventoryCategoryModal.tsx',
    'src/components/admin/OrgHierarchyModal.tsx',
  ];

  for (const rel of checkedFiles) {
    const src = fs.readFileSync(path.join(WORKSPACE_ROOT, rel), 'utf8');
    assert.ok(
      src.includes('isCustomHindi') || src.includes('isCustomDeptHi'),
      `${rel} must track custom Hindi edits to prevent silent overwrite`
    );
    assert.equal(/<select\b/.test(src), false, `${rel} must not use native <select>`);
  }
});

test('PurchaseModal implements clean Tab/Shift+Tab focus flow with zero positive tabIndex and IME safety', () => {
  const modalSrc = fs.readFileSync(
    path.join(WORKSPACE_ROOT, 'src/components/purchases/PurchaseModal.tsx'),
    'utf8'
  );

  // Zero positive tabIndex
  const positiveTabMatches = modalSrc.match(/tabIndex=\{\s*[1-9]\d*\s*\}|tabIndex="[1-9]\d*"/g);
  assert.equal(positiveTabMatches, null, `PurchaseModal must not use positive tabIndex: ${positiveTabMatches}`);

  // Refs & controls wired
  assert.ok(modalSrc.includes('bottomAddItemRef'));
  assert.ok(modalSrc.includes('deliveryInputRef'));
  assert.ok(modalSrc.includes('saveButtonRef'));
  assert.ok(modalSrc.includes('e.nativeEvent.isComposing'), 'Tab handlers must guard IME composition');
  assert.ok(modalSrc.includes('onFocus={(e) => e.currentTarget.select()}'), 'Delivery input should auto-select on focus');
  assert.ok(modalSrc.includes('data-purchase-bottom-add-item="true"'));
  assert.ok(modalSrc.includes('tabIndex={-1}'), 'Duplicate top-right Add Item and delete buttons should have tabIndex={-1}');
  assert.equal(/<select\b/.test(modalSrc), false, 'PurchaseModal must not use native <select>');
});
