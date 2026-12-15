export type HeaderErrorField = 'vendor' | 'purchaseDate' | 'conveyance' | 'lines';
export type RowErrorField = 'item' | 'qty' | 'unit' | 'rate' | 'amount';

export interface PurchaseLineValidationInput {
  id?: string | null;
  line_id?: string | null;
  source_request_line_id?: string | null;
  item_id?: string | null;
  item_name?: string | null;
  group_name?: string | null;
  use_pack?: boolean;
  pack_unit?: string | null;
  pack_quantity?: string | number | null;
  pack_rate?: string | number | null;
  conversion_factor?: number | null;
  quantity?: string | number | null;
  rate?: string | number | null;
  line_total?: string | number | null;
  unit_selection_pending?: boolean;
}

export interface PurchaseDraftValidationInput {
  selectedVendorId?: string | null;
  purchaseDate?: string | null;
  conveyance?: string | number | null;
  lines: PurchaseLineValidationInput[];
}

export interface PurchaseHeaderErrors {
  vendor?: string;
  purchaseDate?: string;
  conveyance?: string;
  lines?: string;
}

export interface PurchaseRowErrors {
  rowId: string;
  rowNumber: number;
  itemName: string;
  fields: Partial<Record<RowErrorField, string>>;
  fieldOrder: RowErrorField[];
}

export type PurchaseFirstErrorTarget =
  | { kind: 'header'; field: HeaderErrorField }
  | { kind: 'row'; rowId: string; rowNumber: number; field: RowErrorField };

export interface PurchaseValidationResult {
  isValid: boolean;
  headerErrors: PurchaseHeaderErrors;
  hasHeaderErrors: boolean;
  rowErrorsById: Record<string, PurchaseRowErrors>;
  errorRowIds: string[];
  firstErrorMessage: string | null;
  summaryMessage: string | null;
  firstErrorTarget: PurchaseFirstErrorTarget | null;
}

export type PurchaseValidationTranslator = (
  key: string,
  params?: Record<string, string | number>
) => string;

export interface ValidatePurchaseDraftOptions {
  locale?: 'en' | 'hi';
  t?: PurchaseValidationTranslator;
}

const FALLBACK_MESSAGES: Record<'en' | 'hi', Record<string, string>> = {
  en: {
    'purchases.bills.errSelectVendor': 'Please select a vendor.',
    'purchases.bills.errInvalidPurchaseDate': 'Please select a valid purchase date.',
    'purchases.bills.errInvalidConveyance': 'Conveyance amount cannot be negative.',
    'purchases.bills.emptyItemsNotice': "No items added yet. Click 'Add Item' to start.",
    'purchases.bills.selectUnitRequired': 'Please select a purchase unit for row #{row} ({item}).',
    'purchases.discovery.lineItem': 'Select an item on line {row}.',
    'purchases.discovery.lineQuantity': 'Enter a positive quantity for {item} on line {row}.',
    'purchases.discovery.lineRate': 'Enter a valid rate for {item} on line {row}.',
    'purchases.bills.errRowAmount': 'Enter a valid amount for row #{row} ({item}).',
    'purchases.bills.errMultipleRowsSummary': '{count} items need attention before saving.',
    'purchases.bills.errHeaderAndRowsSummary': 'Fix the highlighted bill details and {count} item(s) before saving.',
    'purchases.bills.fieldErrVendor': 'Select a vendor',
    'purchases.bills.fieldErrDate': 'Select valid date',
    'purchases.bills.fieldErrConveyance': 'Enter valid conveyance',
    'purchases.bills.fieldErrItem': 'Select an item',
    'purchases.bills.fieldErrQty': 'Enter quantity',
    'purchases.bills.fieldErrUnit': 'Select a unit',
    'purchases.bills.fieldErrRate': 'Enter valid rate',
    'purchases.bills.fieldErrAmount': 'Enter valid amount',
  },
  hi: {
    'purchases.bills.errSelectVendor': 'कृपया वेंडर चुनें।',
    'purchases.bills.errInvalidPurchaseDate': 'कृपया सही खरीद की तारीख चुनें।',
    'purchases.bills.errInvalidConveyance': 'परिवहन खर्च शून्य से कम नहीं हो सकता।',
    'purchases.bills.emptyItemsNotice': "अभी कोई सामान नहीं जोड़ा गया। शुरू करने के लिए 'सामान जोड़ें' पर क्लिक करें।",
    'purchases.bills.selectUnitRequired': 'कृपया पंक्ति #{row} ({item}) के लिए खरीद यूनिट चुनें।',
    'purchases.discovery.lineItem': 'पंक्ति {row} में आइटम चुनें।',
    'purchases.discovery.lineQuantity': 'पंक्ति {row} में {item} की मात्रा 0 से अधिक दर्ज करें।',
    'purchases.discovery.lineRate': 'पंक्ति {row} में {item} की सही दर दर्ज करें।',
    'purchases.bills.errRowAmount': 'पंक्ति #{row} ({item}) के लिए सही रकम दर्ज करें।',
    'purchases.bills.errMultipleRowsSummary': 'सेव करने से पहले {count} आइटम ठीक करें।',
    'purchases.bills.errHeaderAndRowsSummary': 'सेव करने से पहले बिल के विवरण और {count} आइटम ठीक करें।',
    'purchases.bills.fieldErrVendor': 'वेंडर चुनें',
    'purchases.bills.fieldErrDate': 'सही तारीख चुनें',
    'purchases.bills.fieldErrConveyance': 'सही परिवहन खर्च दर्ज करें',
    'purchases.bills.fieldErrItem': 'सामान चुनें',
    'purchases.bills.fieldErrQty': 'मात्रा दर्ज करें',
    'purchases.bills.fieldErrUnit': 'यूनिट चुनें',
    'purchases.bills.fieldErrRate': 'सही दर दर्ज करें',
    'purchases.bills.fieldErrAmount': 'सही रकम दर्ज करें',
  },
};

function interpolate(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key) => {
    return key in params ? String(params[key]) : match;
  });
}

function isValidIsoDate(val: string | null | undefined): boolean {
  if (!val || typeof val !== 'string') return false;
  const trimmed = val.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

export function getPurchaseLineRowId(line: PurchaseLineValidationInput, index: number): string {
  if (line.id && String(line.id).trim() !== '') return String(line.id);
  if (line.line_id && String(line.line_id).trim() !== '') return String(line.line_id);
  if (line.source_request_line_id && String(line.source_request_line_id).trim() !== '') {
    return String(line.source_request_line_id);
  }
  return `row-${index + 1}`;
}

export function validatePurchaseDraft(
  draft: PurchaseDraftValidationInput,
  options: ValidatePurchaseDraftOptions = {}
): PurchaseValidationResult {
  const locale: 'en' | 'hi' = options.locale === 'hi' ? 'hi' : 'en';
  const msg = (key: string, params?: Record<string, string | number>): string => {
    if (options.t) {
      const translated = options.t(key, params);
      if (translated && translated !== key) return translated;
    }
    const fallback = FALLBACK_MESSAGES[locale][key] || FALLBACK_MESSAGES.en[key] || key;
    return interpolate(fallback, params);
  };

  const headerErrors: PurchaseHeaderErrors = {};
  const lines = Array.isArray(draft?.lines) ? draft.lines : [];

  if (!draft?.selectedVendorId || String(draft.selectedVendorId).trim() === '') {
    headerErrors.vendor = msg('purchases.bills.fieldErrVendor');
  }

  if (!isValidIsoDate(draft?.purchaseDate)) {
    headerErrors.purchaseDate = msg('purchases.bills.fieldErrDate');
  }

  const rawConveyance =
    draft?.conveyance === undefined || draft?.conveyance === null
      ? ''
      : String(draft.conveyance).trim();
  if (rawConveyance !== '') {
    const convNum = Number(rawConveyance);
    if (!Number.isFinite(convNum) || convNum < 0) {
      headerErrors.conveyance = msg('purchases.bills.fieldErrConveyance');
    }
  }

  if (lines.length === 0) {
    headerErrors.lines = msg('purchases.bills.emptyItemsNotice');
  }

  const rowErrorsById: Record<string, PurchaseRowErrors> = {};
  const errorRowIds: string[] = [];

  lines.forEach((line, idx) => {
    const rowNumber = idx + 1;
    const rowId = getPurchaseLineRowId(line, idx);
    const itemName =
      (line.item_name || line.group_name || '').trim() ||
      (locale === 'hi' ? `आइटम #${rowNumber}` : `Item #${rowNumber}`);

    const fields: Partial<Record<RowErrorField, string>> = {};
    const fieldOrder: RowErrorField[] = [];

    // 1. Item
    if (!line.item_id || String(line.item_id).trim() === '') {
      fields.item = msg('purchases.bills.fieldErrItem');
      fieldOrder.push('item');
    }

    // 2. Quantity (> 0, numeric, non-empty)
    const rawQty = line.use_pack ? line.pack_quantity : line.quantity;
    const qtyStr = rawQty === undefined || rawQty === null ? '' : String(rawQty).trim();
    const qtyNum = qtyStr === '' ? NaN : Number(qtyStr);
    if (qtyStr === '' || !Number.isFinite(qtyNum) || qtyNum <= 0) {
      fields.qty = msg('purchases.bills.fieldErrQty');
      fieldOrder.push('qty');
    }

    // 3. Unit (unit_selection_pending or missing pack_unit / invalid pack factor when use_pack is true)
    const hasMissingPackUnit =
      Boolean(line.use_pack) &&
      (!line.pack_unit ||
        String(line.pack_unit).trim() === '' ||
        (line.conversion_factor != null &&
          (!Number.isFinite(Number(line.conversion_factor)) || Number(line.conversion_factor) <= 0)));
    if (line.unit_selection_pending || hasMissingPackUnit) {
      fields.unit = msg('purchases.bills.fieldErrUnit');
      fieldOrder.push('unit');
    }

    // 4. Rate (if provided, must be finite and >= 0)
    const rawRate = line.use_pack ? line.pack_rate : line.rate;
    const rateStr = rawRate === undefined || rawRate === null ? '' : String(rawRate).trim();
    if (rateStr !== '') {
      const rateNum = Number(rateStr);
      if (!Number.isFinite(rateNum) || rateNum < 0) {
        fields.rate = msg('purchases.bills.fieldErrRate');
        fieldOrder.push('rate');
      }
    }

    // 5. Amount (non-empty, finite, >= 0 — matching existing save rules)
    const rawAmt = line.line_total;
    const amtStr = rawAmt === undefined || rawAmt === null ? '' : String(rawAmt).trim();
    const amtNum = amtStr === '' ? NaN : Number(amtStr);
    if (amtStr === '' || !Number.isFinite(amtNum) || amtNum < 0) {
      fields.amount = msg('purchases.bills.fieldErrAmount');
      fieldOrder.push('amount');
    }

    if (fieldOrder.length > 0) {
      rowErrorsById[rowId] = {
        rowId,
        rowNumber,
        itemName,
        fields,
        fieldOrder,
      };
      errorRowIds.push(rowId);
    }
  });

  const hasHeaderErrors = Boolean(
    headerErrors.vendor ||
      headerErrors.purchaseDate ||
      headerErrors.conveyance ||
      headerErrors.lines
  );
  const isValid = !hasHeaderErrors && errorRowIds.length === 0;

  let firstErrorTarget: PurchaseFirstErrorTarget | null = null;
  let firstErrorMessage: string | null = null;

  if (headerErrors.vendor) {
    firstErrorTarget = { kind: 'header', field: 'vendor' };
    firstErrorMessage = msg('purchases.bills.errSelectVendor');
  } else if (headerErrors.purchaseDate) {
    firstErrorTarget = { kind: 'header', field: 'purchaseDate' };
    firstErrorMessage = msg('purchases.bills.errInvalidPurchaseDate');
  } else if (headerErrors.conveyance) {
    firstErrorTarget = { kind: 'header', field: 'conveyance' };
    firstErrorMessage = msg('purchases.bills.errInvalidConveyance');
  } else if (headerErrors.lines) {
    firstErrorTarget = { kind: 'header', field: 'lines' };
    firstErrorMessage = msg('purchases.bills.emptyItemsNotice');
  } else if (errorRowIds.length > 0) {
    const firstRow = rowErrorsById[errorRowIds[0]];
    const firstField = firstRow.fieldOrder[0];
    firstErrorTarget = {
      kind: 'row',
      rowId: firstRow.rowId,
      rowNumber: firstRow.rowNumber,
      field: firstField,
    };
    if (firstField === 'unit') {
      firstErrorMessage = msg('purchases.bills.selectUnitRequired', {
        row: firstRow.rowNumber,
        item: firstRow.itemName,
      });
    } else if (firstField === 'qty') {
      firstErrorMessage = msg('purchases.discovery.lineQuantity', {
        row: firstRow.rowNumber,
        item: firstRow.itemName,
      });
    } else if (firstField === 'rate') {
      firstErrorMessage = msg('purchases.discovery.lineRate', {
        row: firstRow.rowNumber,
        item: firstRow.itemName,
      });
    } else if (firstField === 'amount') {
      firstErrorMessage = msg('purchases.bills.errRowAmount', {
        row: firstRow.rowNumber,
        item: firstRow.itemName,
      });
    } else {
      firstErrorMessage = msg('purchases.discovery.lineItem', {
        row: firstRow.rowNumber,
      });
    }
  }

  let summaryMessage: string | null = null;
  if (!isValid) {
    if (hasHeaderErrors && errorRowIds.length > 0) {
      summaryMessage = msg('purchases.bills.errHeaderAndRowsSummary', {
        count: errorRowIds.length,
      });
    } else if (errorRowIds.length >= 2) {
      summaryMessage = msg('purchases.bills.errMultipleRowsSummary', {
        count: errorRowIds.length,
      });
    } else {
      summaryMessage = firstErrorMessage;
    }
  }

  return {
    isValid,
    headerErrors,
    hasHeaderErrors,
    rowErrorsById,
    errorRowIds,
    firstErrorMessage,
    summaryMessage,
    firstErrorTarget,
  };
}
