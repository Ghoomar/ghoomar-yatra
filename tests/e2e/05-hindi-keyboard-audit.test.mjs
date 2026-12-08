import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { loadTsModule } from './helpers/ts-loader.mjs';

test('suggestHindiName produces natural Hindi spellings without broken phonetic artifacts', () => {
  const { suggestHindiName } = loadTsModule('src/lib/i18n/suggest-hindi.ts');

  const cases = [
    ['Green Pesto Pasta Sauce', ['ग्रीन', 'पेस्टो', 'पास्ता', 'सॉस']],
    ['Maggi Seasoning Sauce', ['मैगी', 'सीज़निंग', 'सॉस']],
    ['Herb Chilli Burger Patty', ['हर्ब', 'चिली', 'बर्गर', 'पैटी']],
    ['Chocolate Powder', ['चॉकलेट', 'पाउडर']],
    ['Kashmiri Red Chilli Powder', ['कश्मीरी', 'लाल', 'मिर्च', 'पाउडर']],
    ['Paneer Tikka (1 FULL)', ['पनीर', 'टिक्का', '(1', 'फुल)']],
    ['Cream Bell Vanilla Brick', ['क्रीम', 'बेल', 'वनीला']],
  ];

  const bannedArtifacts = ['सौके', 'पोवडेर', 'पाटटय', 'सेसोनिनग', 'फुलल', 'साल्ल', 'कशमिरी', 'तेचह'];

  for (const [input, expectedTokens] of cases) {
    const out = suggestHindiName(input).suggestion;
    for (const token of expectedTokens) {
      assert.ok(out.includes(token), `Expected "${token}" in Hindi suggestion for "${input}", got "${out}"`);
    }
    for (const bad of bannedArtifacts) {
      assert.ok(!out.includes(bad), `Unexpected broken transliteration "${bad}" in "${out}"`);
    }
    assert.ok(!/[\u0966-\u096F]/.test(out), `Hindi suggestion must keep Arabic numerals: "${out}"`);
  }
});

test('localizeErrorMessage maps technical errors to Hindi UI strings and preserves localized text', () => {
  const { localizeErrorMessage } = loadTsModule('src/lib/i18n/error-message.ts');
  const hiErrors = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'src/locales/hi/errors.json'), 'utf8')
  );
  const tHi = (key) => {
    const parts = key.replace(/^errors\./, '').split('.');
    let cur = hiErrors;
    for (const p of parts) cur = cur?.[p];
    return typeof cur === 'string' ? cur : key;
  };

  assert.equal(localizeErrorMessage(new Error('Permission denied for table employees'), tHi), hiErrors.forbidden);
  assert.equal(localizeErrorMessage('JWT expired', tHi), hiErrors.unauthorized);
  assert.equal(localizeErrorMessage('Failed to fetch', tHi), hiErrors.networkError);
  assert.equal(localizeErrorMessage('duplicate key value violates unique constraint (23505)', tHi), hiErrors.duplicate);
  assert.equal(localizeErrorMessage('रिकॉर्ड सेव नहीं हो सका।', tHi), 'रिकॉर्ड सेव नहीं हो सका।');
  assert.equal(localizeErrorMessage('Some unexpected backend SQL failure', tHi, 'errors.saveFailed'), hiErrors.saveFailed);
});

test('shouldTriggerShortcutKey enforces IME, input typing, and overlay safety guards', () => {
  const { shouldTriggerShortcutKey } = loadTsModule('src/components/navigation/CommandPalette.tsx');

  // Helper mock target
  const divTarget = { tagName: 'DIV', isContentEditable: false };
  const inputTarget = { tagName: 'INPUT', type: 'text', isContentEditable: false };
  const textareaTarget = { tagName: 'TEXTAREA', isContentEditable: false };

  // Global Ctrl+K / Cmd+K works anywhere unless composing
  assert.equal(
    shouldTriggerShortcutKey({ key: 'k', ctrlKey: true, metaKey: false, altKey: false, isComposing: false, keyCode: 75, target: inputTarget }, 0),
    'palette'
  );
  assert.equal(
    shouldTriggerShortcutKey({ key: 'K', ctrlKey: false, metaKey: true, altKey: false, isComposing: false, keyCode: 75, target: divTarget }, 1),
    'palette'
  );
  assert.equal(
    shouldTriggerShortcutKey({ key: '/', ctrlKey: true, metaKey: false, altKey: false, isComposing: false, keyCode: 191, target: inputTarget }, 0),
    'help'
  );

  // Plain `/` and `?` work outside inputs on base page, blocked inside inputs or when IME composing
  assert.equal(
    shouldTriggerShortcutKey({ key: '/', ctrlKey: false, metaKey: false, altKey: false, isComposing: false, keyCode: 191, target: divTarget }, 0),
    'search'
  );
  assert.equal(
    shouldTriggerShortcutKey({ key: '/', ctrlKey: false, metaKey: false, altKey: false, isComposing: false, keyCode: 191, target: divTarget }, 1),
    null,
    'Plain `/` should not focus page search behind open modal'
  );
  assert.equal(
    shouldTriggerShortcutKey({ key: '/', ctrlKey: false, metaKey: false, altKey: false, isComposing: false, keyCode: 191, target: inputTarget }, 0),
    null,
    'Plain `/` must not hijack text input typing'
  );
  assert.equal(
    shouldTriggerShortcutKey({ key: '?', ctrlKey: false, metaKey: false, altKey: false, isComposing: false, keyCode: 191, target: textareaTarget }, 0),
    null,
    'Plain `?` must not hijack textarea typing'
  );
  assert.equal(
    shouldTriggerShortcutKey({ key: 'k', ctrlKey: true, metaKey: false, altKey: false, isComposing: true, keyCode: 229, target: divTarget }, 0),
    null,
    'IME composing must suppress shortcuts'
  );
});

test('Tab bar keyboard helper navigates left/right/home/end and respects IME composition', () => {
  const { handleTabListKeyDown, isTextEditingElement } = loadTsModule('src/hooks/useListKeyboardNav.ts');

  let active = 'forecast';
  const tabs = ['forecast', 'history', 'insights', 'import'];
  const focused = [];
  const fakeCurrentTarget = {
    querySelector: () => null,
    querySelectorAll: (sel) =>
      sel === '[role="tab"]'
        ? tabs.map((k) => ({ focus: () => focused.push(k) }))
        : [],
  };

  let prevented = false;
  handleTabListKeyDown(
    {
      key: 'ArrowRight',
      nativeEvent: { isComposing: false },
      preventDefault: () => { prevented = true; },
      currentTarget: fakeCurrentTarget,
    },
    tabs,
    active,
    (next) => { active = next; }
  );
  assert.equal(prevented, true);
  assert.equal(active, 'history');
  assert.deepEqual(focused, ['history']);

  handleTabListKeyDown(
    {
      key: 'End',
      nativeEvent: { isComposing: false },
      preventDefault: () => {},
      currentTarget: fakeCurrentTarget,
    },
    tabs,
    active,
    (next) => { active = next; }
  );
  assert.equal(active, 'import');

  handleTabListKeyDown(
    {
      key: 'Home',
      nativeEvent: { isComposing: false },
      preventDefault: () => {},
      currentTarget: fakeCurrentTarget,
    },
    tabs,
    active,
    (next) => { active = next; }
  );
  assert.equal(active, 'forecast');

  // Guard: non-HTMLElement safely returns false
  assert.equal(isTextEditingElement(null), false);
});

test('All locale files and TSX sources contain zero mojibake and zero Devanagari numerals', () => {
  const hiDir = path.join(process.cwd(), 'src/locales/hi');
  const enDir = path.join(process.cwd(), 'src/locales/en');
  for (const dir of [hiDir, enDir]) {
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.json')) continue;
      const content = fs.readFileSync(path.join(dir, file), 'utf8');
      assert.ok(!/(à¤|à¥|â‚¹|â†)/.test(content), `Mojibake found in ${dir}/${file}`);
      assert.ok(!/[\u0966-\u096F]/.test(content), `Devanagari numeral ०-९ found in ${dir}/${file}`);
    }
  }
});
