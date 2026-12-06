import ExcelJS from 'exceljs';
import { normalizeUnit } from '@/lib/sops/costing/units';

export const ACCOUNTING_CLASSIFICATIONS = [
  'Dairy',
  'Mandi',
  'Grocery',
  'Housekeeping',
  'Mineral Water',
  'Gas',
  'Koyla',
  'Other',
] as const;

export type AccountingClassification = (typeof ACCOUNTING_CLASSIFICATIONS)[number];

export interface ClosingExportRawItem {
  itemId: string;
  sku: string;
  name: string;
  brandName: string;
  category: string;
  classification: AccountingClassification;
  baseUnitSymbol: string;
  /** Authoritative rate per baseUnitSymbol (consistent costing basis across row) */
  baseUnitRate: number;
  /** Opening quantity in baseUnitSymbol */
  openingBaseQty: number;
  /** Monthly purchased quantity in baseUnitSymbol */
  purchasedBaseQty: number;
  /** Authoritative monthly purchase value (₹) */
  purchaseValue: number;
  /** Latest purchase date (YYYY-MM-DD) or null */
  latestPurchaseDate: string | null;
  /** Latest purchase price per baseUnitSymbol or null */
  latestPurchaseBasePrice: number | null;
  /** Purchase line/txn count in month */
  purchaseTxnsCount: number;
  /** Distinct purchase dates in month (sorted ascending YYYY-MM-DD) */
  distinctPurchaseDates: string[];
  /** Recorded Store Issues quantity in baseUnitSymbol */
  recordedConsumptionBaseQty: number;
  /** Closing quantity in baseUnitSymbol */
  closingBaseQty: number;
  /** Count status label */
  countStatus: 'Counted' | 'Uncounted → 0' | 'No Closing Count';
}

export interface ClosingExportMetadata {
  month: string;
  monthLabel: string;
  countDate: string;
  locationLabel: string;
  statusLabel: string;
  exportedAt: string;
}

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const r3 = (n: number) => Math.round((n + Number.EPSILON) * 1000) / 1000;
const r4 = (n: number) => Math.round((n + Number.EPSILON) * 10000) / 10000;

function computeAvgDaysBetweenPurchases(dates: string[]): number | null {
  if (!dates || dates.length < 2) return null;
  const sorted = Array.from(new Set(dates)).sort();
  if (sorted.length < 2) return null;
  const firstMs = Date.parse(`${sorted[0]}T00:00:00Z`);
  const lastMs = Date.parse(`${sorted[sorted.length - 1]}T00:00:00Z`);
  if (!Number.isFinite(firstMs) || !Number.isFinite(lastMs)) return null;
  const spanDays = (lastMs - firstMs) / (1000 * 60 * 60 * 24);
  return Math.round((spanDays / (sorted.length - 1)) * 10) / 10;
}

function resolveRowDisplayUnit(item: ClosingExportRawItem): {
  displayUnit: string;
  factor: number;
} {
  const norm = normalizeUnit(item.baseUnitSymbol);
  const maxQty = Math.max(
    Math.abs(item.openingBaseQty),
    Math.abs(item.purchasedBaseQty),
    Math.abs(item.recordedConsumptionBaseQty),
    Math.abs(item.closingBaseQty)
  );

  if (norm === 'g' && maxQty >= 1000) {
    return { displayUnit: 'kg', factor: 1000 };
  }
  if (norm === 'ml' && maxQty >= 1000) {
    return { displayUnit: 'L', factor: 1000 };
  }
  return {
    displayUnit: norm === 'l' ? 'L' : item.baseUnitSymbol || 'unit',
    factor: 1,
  };
}

export interface ConvertedExportRow {
  sno: number;
  sku: string;
  name: string;
  brand: string;
  category: string;
  classification: AccountingClassification;
  unit: string;
  unitRate: number;
  openingQty: number;
  openingVal: number;
  purchasedQty: number;
  purchaseVal: number;
  latestPurchaseDate: string;
  latestPurchasePrice: number | string;
  purchaseTxnsCount: number;
  avgDaysBetweenPurchases: number | string;
  recordedQty: number;
  recordedVal: number;
  calcConsumptionQty: number;
  calcConsumptionVal: number;
  closingQty: number;
  closingVal: number;
  countStatus: string;
  expectedSystemQty: number;
  stockBalanceVarianceQty: number;
  stockValueVariance: number;
  consumptionVarianceQty: number;
}

const INR_FMT = '₹#,##0.00';
const QTY_FMT = '#,##0.###';

const HEADER_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FF1E3A34' },
};
const ZEBRA_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFF9FAFB' },
};
const TOTAL_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFE5E7EB' },
};
const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FFD1D5DB' } },
  left: { style: 'thin', color: { argb: 'FFD1D5DB' } },
  bottom: { style: 'thin', color: { argb: 'FFD1D5DB' } },
  right: { style: 'thin', color: { argb: 'FFD1D5DB' } },
};

export async function buildClosingExcelWorkbook(
  rawItems: ClosingExportRawItem[],
  meta: ClosingExportMetadata
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Ghoomar Yatra';
  workbook.created = new Date();
  workbook.calcProperties.fullCalcOnLoad = true;

  // Sort deterministically by Classification -> Category -> Name
  const classOrder = new Map(ACCOUNTING_CLASSIFICATIONS.map((c, idx) => [c, idx]));
  const sortedItems = [...rawItems].sort((a, b) => {
    const ca = classOrder.get(a.classification) ?? 99;
    const cb = classOrder.get(b.classification) ?? 99;
    if (ca !== cb) return ca - cb;
    const catCmp = a.category.localeCompare(b.category);
    if (catCmp !== 0) return catCmp;
    return a.name.localeCompare(b.name);
  });

  const rows: ConvertedExportRow[] = sortedItems.map((item, idx) => {
    const { displayUnit, factor } = resolveRowDisplayUnit(item);
    const unitRate = r4(item.baseUnitRate * factor);
    const openingQty = r3(item.openingBaseQty / factor);
    const purchasedQty = r3(item.purchasedBaseQty / factor);
    const recordedQty = r3(item.recordedConsumptionBaseQty / factor);
    const closingQty = r3(item.closingBaseQty / factor);

    const openingVal = r2(openingQty * unitRate);
    const purchaseVal = r2(item.purchaseValue);
    const recordedVal = r2(recordedQty * unitRate);
    const calcConsumptionQty = r3(openingQty + purchasedQty - closingQty);
    const calcConsumptionVal = r2(calcConsumptionQty * unitRate);
    const closingVal = r2(closingQty * unitRate);
    const expectedSystemQty = r3(openingQty + purchasedQty - recordedQty);
    const stockBalanceVarianceQty = r3(closingQty - expectedSystemQty);
    const stockValueVariance = r2(stockBalanceVarianceQty * unitRate);
    const consumptionVarianceQty = r3(calcConsumptionQty - recordedQty);

    const avgDays = computeAvgDaysBetweenPurchases(item.distinctPurchaseDates);
    const latestPrice =
      item.latestPurchaseBasePrice !== null ? r2(item.latestPurchaseBasePrice * factor) : '—';

    return {
      sno: idx + 1,
      sku: item.sku,
      name: item.name,
      brand: item.brandName || 'Generic',
      category: item.category || 'Uncategorized',
      classification: item.classification,
      unit: displayUnit,
      unitRate,
      openingQty,
      openingVal,
      purchasedQty,
      purchaseVal,
      latestPurchaseDate: item.latestPurchaseDate || '—',
      latestPurchasePrice: latestPrice,
      purchaseTxnsCount: item.purchaseTxnsCount,
      avgDaysBetweenPurchases: avgDays !== null ? avgDays : '—',
      recordedQty,
      recordedVal,
      calcConsumptionQty,
      calcConsumptionVal,
      closingQty,
      closingVal,
      countStatus: item.countStatus,
      expectedSystemQty,
      stockBalanceVarianceQty,
      stockValueVariance,
      consumptionVarianceQty,
    };
  });

  const summarySheet = workbook.addWorksheet('Executive Summary', {
    views: [{ showGridLines: true }],
  });
  const detailSheet = workbook.addWorksheet('Complete Inventory Report', {
    views: [{ state: 'frozen', xSplit: 3, ySplit: 5, showGridLines: true }],
  });

  // ============================================================================
  // TAB 2: COMPLETE INVENTORY REPORT
  // ============================================================================
  detailSheet.mergeCells('A1:AA1');
  detailSheet.getCell('A1').value = 'Ghoomar Yatra — Month-End Inventory Closing & Valuation Report';
  detailSheet.getCell('A1').font = { name: 'Calibri', size: 15, bold: true, color: { argb: 'FF1E3A34' } };
  detailSheet.getRow(1).height = 26;

  detailSheet.mergeCells('A2:AA2');
  detailSheet.getCell('A2').value = `Closing Month: ${meta.monthLabel} | Location: ${meta.locationLabel} | Count Date: ${meta.countDate} | Status: ${meta.statusLabel} | Exported: ${meta.exportedAt}`;
  detailSheet.getCell('A2').font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF4B5563' } };
  detailSheet.getRow(2).height = 18;

  // Row 4: Section super-headers
  const superGroups: Array<{ start: string; end: string; title: string; bg: string; fg: string }> = [
    { start: 'A4', end: 'H4', title: 'Item Details', bg: 'FFE8EEF2', fg: 'FF1E3A34' },
    { start: 'I4', end: 'J4', title: 'Opening Stock', bg: 'FFEAF4EE', fg: 'FF14532D' },
    { start: 'K4', end: 'P4', title: 'Monthly Purchases', bg: 'FFFEF3C7', fg: 'FF78350F' },
    { start: 'Q4', end: 'T4', title: 'Consumption', bg: 'FFFCE7F3', fg: 'FF831843' },
    { start: 'U4', end: 'W4', title: 'Closing Stock', bg: 'FFDBEAFE', fg: 'FF1E3A8A' },
    { start: 'X4', end: 'AA4', title: 'Variances', bg: 'FFFEE2E2', fg: 'FF7F1D1D' },
  ];
  detailSheet.getRow(4).height = 22;
  for (const grp of superGroups) {
    detailSheet.mergeCells(`${grp.start}:${grp.end}`);
    const cell = detailSheet.getCell(grp.start);
    cell.value = grp.title;
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: grp.fg } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: grp.bg } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = THIN_BORDER;
  }

  // Row 5: Column headers
  const headers = [
    'S. No.',
    'SKU Code',
    'Item Name',
    'Brand',
    'Category',
    'Classification',
    'Unit',
    'Unit Rate (₹)',
    'Opening Qty',
    'Opening Value (₹)',
    'Purchased Qty',
    'Purchase Value (₹)',
    'Latest Purchase Date',
    'Latest Purchase Price (₹)',
    'Purchase Txns (Count)',
    'Avg Days Between Purchases',
    'Recorded Consumption Qty',
    'Recorded Consumption Value (₹)',
    'Calculated Consumption Qty',
    'Calculated Consumption Value (₹)',
    'Closing Qty',
    'Closing Value (₹)',
    'Count Status',
    'Expected System Stock Qty',
    'Stock Balance Variance Qty',
    'Stock Value Variance (₹)',
    'Consumption Variance Qty',
  ];

  const headerRow = detailSheet.getRow(5);
  headerRow.values = headers;
  headerRow.height = 28;
  headerRow.eachCell((cell) => {
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = HEADER_FILL;
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = THIN_BORDER;
  });

  detailSheet.autoFilter = {
    from: { row: 5, column: 1 },
    to: { row: 5, column: headers.length },
  };

  const firstDataRow = 6;
  const lastDataRow = firstDataRow + rows.length - 1;

  rows.forEach((row, index) => {
    const r = firstDataRow + index;
    const xlRow = detailSheet.getRow(r);
    xlRow.height = 20;

    xlRow.values = [
      row.sno,
      row.sku,
      row.name,
      row.brand,
      row.category,
      row.classification,
      row.unit,
      row.unitRate,
      row.openingQty,
      { formula: `ROUND(I${r}*H${r},2)`, result: row.openingVal },
      row.purchasedQty,
      row.purchaseVal,
      row.latestPurchaseDate,
      row.latestPurchasePrice,
      row.purchaseTxnsCount,
      row.avgDaysBetweenPurchases,
      row.recordedQty,
      { formula: `ROUND(Q${r}*H${r},2)`, result: row.recordedVal },
      { formula: `ROUND(I${r}+K${r}-U${r},3)`, result: row.calcConsumptionQty },
      { formula: `ROUND(S${r}*H${r},2)`, result: row.calcConsumptionVal },
      row.closingQty,
      { formula: `ROUND(U${r}*H${r},2)`, result: row.closingVal },
      row.countStatus,
      { formula: `ROUND(I${r}+K${r}-Q${r},3)`, result: row.expectedSystemQty },
      { formula: `ROUND(U${r}-X${r},3)`, result: row.stockBalanceVarianceQty },
      { formula: `ROUND(Y${r}*H${r},2)`, result: row.stockValueVariance },
      { formula: `ROUND(S${r}-Q${r},3)`, result: row.consumptionVarianceQty },
    ];

    const isZebra = index % 2 === 1;
    xlRow.eachCell((cell, colNumber) => {
      cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF111827' } };
      if (isZebra) cell.fill = ZEBRA_FILL;
      cell.border = THIN_BORDER;

      if (colNumber === 1 || colNumber === 7 || colNumber === 13 || colNumber === 15 || colNumber === 23) {
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      } else if (colNumber >= 8 && colNumber <= 27 && colNumber !== 13 && colNumber !== 23) {
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
      } else {
        cell.alignment = { horizontal: 'left', vertical: 'middle' };
      }

      if ([8, 10, 12, 14, 18, 20, 22, 26].includes(colNumber)) {
        if (typeof cell.value === 'number' || (typeof cell.value === 'object' && cell.value && 'formula' in cell.value)) {
          cell.numFmt = INR_FMT;
        }
      } else if ([9, 11, 17, 19, 21, 24, 25, 27].includes(colNumber)) {
        cell.numFmt = QTY_FMT;
      } else if (colNumber === 16 && typeof cell.value === 'number') {
        cell.numFmt = '0.0';
      }
    });

    // Conditional variance tints on Y, Z, AA
    if (row.stockBalanceVarianceQty < 0) {
      xlRow.getCell(25).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEE2E2' } };
      xlRow.getCell(25).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF991B1B' } };
      xlRow.getCell(26).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEE2E2' } };
      xlRow.getCell(26).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF991B1B' } };
    } else if (row.stockBalanceVarianceQty > 0) {
      xlRow.getCell(25).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCFCE7' } };
      xlRow.getCell(25).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF166534' } };
      xlRow.getCell(26).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCFCE7' } };
      xlRow.getCell(26).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF166534' } };
    }
  });

  // Grand Total row with SUBTOTAL(9, ...)
  const totalOpenVal = r2(rows.reduce((s, r) => s + r.openingVal, 0));
  const totalPurVal = r2(rows.reduce((s, r) => s + r.purchaseVal, 0));
  const totalTxns = rows.reduce((s, r) => s + r.purchaseTxnsCount, 0);
  const totalRecVal = r2(rows.reduce((s, r) => s + r.recordedVal, 0));
  const totalCalcVal = r2(rows.reduce((s, r) => s + r.calcConsumptionVal, 0));
  const totalCloseVal = r2(rows.reduce((s, r) => s + r.closingVal, 0));
  const totalVarVal = r2(rows.reduce((s, r) => s + r.stockValueVariance, 0));

  const grandRowIdx = (rows.length > 0 ? lastDataRow : firstDataRow) + 1;
  const grandRow = detailSheet.getRow(grandRowIdx);
  grandRow.height = 24;
  grandRow.getCell(3).value = 'Grand Total';

  if (rows.length > 0) {
    grandRow.getCell(10).value = { formula: `SUBTOTAL(9,J${firstDataRow}:J${lastDataRow})`, result: totalOpenVal };
    grandRow.getCell(12).value = { formula: `SUBTOTAL(9,L${firstDataRow}:L${lastDataRow})`, result: totalPurVal };
    grandRow.getCell(15).value = { formula: `SUBTOTAL(9,O${firstDataRow}:O${lastDataRow})`, result: totalTxns };
    grandRow.getCell(18).value = { formula: `SUBTOTAL(9,R${firstDataRow}:R${lastDataRow})`, result: totalRecVal };
    grandRow.getCell(20).value = { formula: `SUBTOTAL(9,T${firstDataRow}:T${lastDataRow})`, result: totalCalcVal };
    grandRow.getCell(22).value = { formula: `SUBTOTAL(9,V${firstDataRow}:V${lastDataRow})`, result: totalCloseVal };
    grandRow.getCell(26).value = { formula: `SUBTOTAL(9,Z${firstDataRow}:Z${lastDataRow})`, result: totalVarVal };
  }

  for (let c = 1; c <= headers.length; c++) {
    const cell = grandRow.getCell(c);
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF111827' } };
    cell.fill = TOTAL_FILL;
    cell.border = THIN_BORDER;
    if ([10, 12, 18, 20, 22, 26].includes(c)) {
      cell.numFmt = INR_FMT;
      cell.alignment = { horizontal: 'right', vertical: 'middle' };
    } else if (c === 15) {
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
    }
  }

  // Auto-fit column widths cleanly
  const colWidths = [
    7, 15, 34, 15, 22, 16, 8, 13,
    12, 16, 13, 16, 15, 16, 13, 15,
    15, 17, 15, 17, 12, 16, 15, 15, 16, 17, 16,
  ];
  colWidths.forEach((w, idx) => {
    detailSheet.getColumn(idx + 1).width = w;
  });
  detailSheet.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };

  // ============================================================================
  // TAB 1: EXECUTIVE SUMMARY
  // ============================================================================
  summarySheet.mergeCells('A1:H1');
  summarySheet.getCell('A1').value = 'Ghoomar Yatra — Month-End Inventory Closing & Valuation Summary';
  summarySheet.getCell('A1').font = { name: 'Calibri', size: 16, bold: true, color: { argb: 'FF1E3A34' } };
  summarySheet.getRow(1).height = 28;

  summarySheet.mergeCells('A2:H2');
  summarySheet.getCell('A2').value = `Closing Month: ${meta.monthLabel} | Location: ${meta.locationLabel} | Count Date: ${meta.countDate} | Status: ${meta.statusLabel} | Exported: ${meta.exportedAt}`;
  summarySheet.getCell('A2').font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF4B5563' } };
  summarySheet.getRow(2).height = 18;

  const countedCount = rows.filter((r) => r.countStatus === 'Counted').length;
  const kpiCards: Array<{ col: number; label: string; value: ExcelJS.CellValue; isCurrency?: boolean }> = [
    { col: 1, label: 'Total Items', value: { formula: `COUNTA('Complete Inventory Report'!C${firstDataRow}:C${lastDataRow})`, result: rows.length } },
    { col: 2, label: 'Counted Items', value: { formula: `COUNTIF('Complete Inventory Report'!W${firstDataRow}:W${lastDataRow},"Counted")`, result: countedCount } },
    { col: 3, label: 'Opening Value', value: { formula: `'Complete Inventory Report'!J${grandRowIdx}`, result: totalOpenVal }, isCurrency: true },
    { col: 4, label: 'Purchases Value', value: { formula: `'Complete Inventory Report'!L${grandRowIdx}`, result: totalPurVal }, isCurrency: true },
    { col: 5, label: 'Recorded Consumption', value: { formula: `'Complete Inventory Report'!R${grandRowIdx}`, result: totalRecVal }, isCurrency: true },
    { col: 6, label: 'Calculated Consumption', value: { formula: `'Complete Inventory Report'!T${grandRowIdx}`, result: totalCalcVal }, isCurrency: true },
    { col: 7, label: 'Closing Value', value: { formula: `'Complete Inventory Report'!V${grandRowIdx}`, result: totalCloseVal }, isCurrency: true },
    { col: 8, label: 'Net Variance Value', value: { formula: `'Complete Inventory Report'!Z${grandRowIdx}`, result: totalVarVal }, isCurrency: true },
  ];

  summarySheet.getRow(4).height = 20;
  summarySheet.getRow(5).height = 24;
  for (const kpi of kpiCards) {
    const lblCell = summarySheet.getRow(4).getCell(kpi.col);
    lblCell.value = kpi.label;
    lblCell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: 'FF4B5563' } };
    lblCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F4F6' } };
    lblCell.alignment = { horizontal: 'center', vertical: 'middle' };
    lblCell.border = THIN_BORDER;

    const valCell = summarySheet.getRow(5).getCell(kpi.col);
    valCell.value = rows.length > 0 ? kpi.value : 0;
    valCell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF1E3A34' } };
    valCell.alignment = { horizontal: 'center', vertical: 'middle' };
    valCell.border = THIN_BORDER;
    if (kpi.isCurrency) valCell.numFmt = INR_FMT;
  }

  const writeSummaryGroupTable = (
    startRow: number,
    title: string,
    groupColLetter: 'F' | 'E',
    groupColHeader: string,
    keys: string[]
  ): number => {
    summarySheet.mergeCells(`A${startRow}:H${startRow}`);
    const titleCell = summarySheet.getCell(`A${startRow}`);
    titleCell.value = title;
    titleCell.font = { name: 'Calibri', size: 12, bold: true, color: { argb: 'FF1E3A34' } };
    summarySheet.getRow(startRow).height = 22;

    const hdrRowIdx = startRow + 1;
    const hdrRow = summarySheet.getRow(hdrRowIdx);
    hdrRow.values = [
      groupColHeader,
      'Item Count',
      'Opening Value (₹)',
      'Purchases Value (₹)',
      'Recorded Consumption Value (₹)',
      'Calculated Consumption Value (₹)',
      'Closing Value (₹)',
      'Stock Value Variance (₹)',
    ];
    hdrRow.height = 26;
    hdrRow.eachCell((cell) => {
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = HEADER_FILL;
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell.border = THIN_BORDER;
    });

    const dataStart = hdrRowIdx + 1;
    keys.forEach((key, idx) => {
      const r = dataStart + idx;
      const matching = rows.filter((row) => (groupColLetter === 'F' ? row.classification : row.category) === key);
      const cnt = matching.length;
      const openSum = r2(matching.reduce((s, x) => s + x.openingVal, 0));
      const purSum = r2(matching.reduce((s, x) => s + x.purchaseVal, 0));
      const recSum = r2(matching.reduce((s, x) => s + x.recordedVal, 0));
      const calcSum = r2(matching.reduce((s, x) => s + x.calcConsumptionVal, 0));
      const closeSum = r2(matching.reduce((s, x) => s + x.closingVal, 0));
      const varSum = r2(matching.reduce((s, x) => s + x.stockValueVariance, 0));

      const rangeRef = `'Complete Inventory Report'!$${groupColLetter}$${firstDataRow}:$${groupColLetter}$${lastDataRow}`;
      const rowRef = summarySheet.getRow(r);
      rowRef.height = 20;
      rowRef.values = rows.length > 0
        ? [
            key,
            { formula: `COUNTIF(${rangeRef}, A${r})`, result: cnt },
            { formula: `SUMIF(${rangeRef}, A${r}, 'Complete Inventory Report'!$J$${firstDataRow}:$J$${lastDataRow})`, result: openSum },
            { formula: `SUMIF(${rangeRef}, A${r}, 'Complete Inventory Report'!$L$${firstDataRow}:$L$${lastDataRow})`, result: purSum },
            { formula: `SUMIF(${rangeRef}, A${r}, 'Complete Inventory Report'!$R$${firstDataRow}:$R$${lastDataRow})`, result: recSum },
            { formula: `SUMIF(${rangeRef}, A${r}, 'Complete Inventory Report'!$T$${firstDataRow}:$T$${lastDataRow})`, result: calcSum },
            { formula: `SUMIF(${rangeRef}, A${r}, 'Complete Inventory Report'!$V$${firstDataRow}:$V$${lastDataRow})`, result: closeSum },
            { formula: `SUMIF(${rangeRef}, A${r}, 'Complete Inventory Report'!$Z$${firstDataRow}:$Z$${lastDataRow})`, result: varSum },
          ]
        : [key, 0, 0, 0, 0, 0, 0, 0];

      rowRef.eachCell((cell, colNum) => {
        cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF111827' } };
        if (idx % 2 === 1) cell.fill = ZEBRA_FILL;
        cell.border = THIN_BORDER;
        if (colNum === 1) {
          cell.alignment = { horizontal: 'left', vertical: 'middle' };
          cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF111827' } };
        } else if (colNum === 2) {
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
        } else {
          cell.alignment = { horizontal: 'right', vertical: 'middle' };
          cell.numFmt = INR_FMT;
        }
      });
    });

    const dataEnd = dataStart + keys.length - 1;
    const sumRowIdx = dataEnd + 1;
    const sumRow = summarySheet.getRow(sumRowIdx);
    sumRow.height = 23;
    sumRow.values = [
      'Grand Total',
      { formula: `SUM(B${dataStart}:B${dataEnd})`, result: rows.length },
      { formula: `SUM(C${dataStart}:C${dataEnd})`, result: totalOpenVal },
      { formula: `SUM(D${dataStart}:D${dataEnd})`, result: totalPurVal },
      { formula: `SUM(E${dataStart}:E${dataEnd})`, result: totalRecVal },
      { formula: `SUM(F${dataStart}:F${dataEnd})`, result: totalCalcVal },
      { formula: `SUM(G${dataStart}:G${dataEnd})`, result: totalCloseVal },
      { formula: `SUM(H${dataStart}:H${dataEnd})`, result: totalVarVal },
    ];
    sumRow.eachCell((cell, colNum) => {
      cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF111827' } };
      cell.fill = TOTAL_FILL;
      cell.border = THIN_BORDER;
      if (colNum === 1) cell.alignment = { horizontal: 'left', vertical: 'middle' };
      else if (colNum === 2) cell.alignment = { horizontal: 'center', vertical: 'middle' };
      else {
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
        cell.numFmt = INR_FMT;
      }
    });

    return sumRowIdx;
  };

  const classEndRow = writeSummaryGroupTable(
    7,
    'Summary by Classification',
    'F',
    'Classification',
    [...ACCOUNTING_CLASSIFICATIONS]
  );

  const uniqueCategories = Array.from(new Set(rows.map((r) => r.category))).sort((a, b) => a.localeCompare(b));
  writeSummaryGroupTable(
    classEndRow + 3,
    'Summary by Category',
    'E',
    'Category',
    uniqueCategories.length > 0 ? uniqueCategories : ['Uncategorized']
  );

  [28, 14, 18, 18, 22, 22, 18, 20].forEach((w, idx) => {
    summarySheet.getColumn(idx + 1).width = w;
  });
  summarySheet.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}
