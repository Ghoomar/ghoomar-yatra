import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const XLSX = require('xlsx');

function toBufferFromAoa(aoa, sheetName = 'Sheet1') {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

function addDaysIso(isoDate, deltaDays) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * 1. Orders Master (.xlsx) — Row 6 header (0-idx 5) with extended Phase 2 columns:
 *    Tip (₹), Order Cancel Reason, Sub Order Type
 */
export function buildOrdersMasterXlsx({
  businessDate = '2099-01-10',
  dateHeader,
  rows = [],
} = {}) {
  const periodText = dateHeader ?? `${businessDate} to ${businessDate}`;
  const headers = [
    'Invoice No.',
    'Date',
    'Biller',
    'KOT No.',
    'Payment Type',
    'Order Type',
    'Sub Order Type',
    'Status',
    'Area',
    'Assign To',
    'Name',
    'Phone',
    'Covers',
    'Gross Amount',
    'Discount',
    'Net Sales',
    'Total Tax',
    'Round Off',
    'Waived Off',
    'Tip (₹)',
    'Order Cancel Reason',
    'Grand Total',
  ];

  const aoa = [
    ['Date:', periodText],
    ['Name:', 'Orders Master Report'],
    ['Restaurant Name:', 'Ghoomar Yatra'],
    [],
    [],
    headers,
  ];

  for (const r of rows) {
    aoa.push([
      r.invoiceNo ?? '',
      r.date ?? `${businessDate} 13:00:00`,
      r.biller ?? 'Ajay',
      r.kotNo ?? '',
      r.paymentType ?? 'Cash',
      r.orderType ?? 'Dine In',
      r.subOrderType ?? '',
      r.status ?? 'Success',
      r.area ?? '',
      r.assignTo ?? '',
      r.customerName ?? '',
      r.customerPhone ?? '',
      r.covers ?? 2,
      r.grossAmount ?? 500,
      r.discount ?? 0,
      r.netSales ?? 500,
      r.totalTax ?? 25,
      r.roundOff ?? 0,
      r.waivedOff ?? 0,
      r.tipAmount ?? 0,
      r.cancelReason ?? '',
      r.grandTotal ?? 525,
    ]);
  }

  return toBufferFromAoa(aoa, 'Sheet1');
}

/**
 * 2. KOT Itemwise Process Time Report (.xlsx)
 *    Sheet1, Rows 1-3 metadata (Date: YYYY-MM-DD 02:30:00 to nextDay 02:30:00),
 *    Rows 4-5 blank, Row 6 (0-idx 5) exact 11 headers.
 */
export function buildKotItemwiseXlsx({
  businessDate = '2099-01-10',
  dateHeader,
  rows = [],
} = {}) {
  const nextDate = addDaysIso(businessDate, 1);
  const periodText = dateHeader ?? `${businessDate} 02:30:00 to ${nextDate} 02:30:00`;
  const headers = [
    'KOT ID',
    'Order Type',
    'Table No',
    'Server Name',
    'Item Name',
    'Qty',
    'Price',
    'Item Status',
    'Punch Time',
    'Prepared Time',
    'Preparation Time Taken (mins)',
  ];

  const aoa = [
    ['Date:', periodText],
    ['Name:', 'KOT Itemwise Process Time Report'],
    ['Restaurant Name:', 'Ghoomar Yatra'],
    [],
    [],
    headers,
  ];

  for (const r of rows) {
    aoa.push([
      r.kotId ?? 1,
      r.orderType ?? 'Dine In',
      r.tableNo ?? 1,
      r.serverName ?? 'Ajay',
      r.itemName ?? 'Dal Baati Churma',
      r.qty ?? 1,
      r.price ?? 250,
      r.itemStatus ?? 'Success',
      r.punchTime ?? `${businessDate} 13:05:00`,
      r.preparedTime ?? `${businessDate} 13:20:00`,
      r.prepTimeMins ?? 15,
    ]);
  }

  return toBufferFromAoa(aoa, 'Sheet1');
}

/**
 * 3. Attendo Attendance Master (.xlsx)
 *    Sheet 'Attendance-Master', Header Row 1 (0-idx 0) exact 11 columns.
 *    Date: DD-MM-YYYY; Punch In/Out: hh:mm AM/PM or '-'; Working Hours: '12h 11m' or '-'.
 */
export function buildAttendoMasterXlsx({ rows = [] } = {}) {
  const headers = [
    'Employee ID',
    'Employee Name',
    'Department',
    'Designation',
    'Date',
    'Day',
    'Punch In',
    'Punch Out',
    'Total Working Hours',
    'Total Break',
    'Status',
  ];

  const aoa = [headers];
  for (const r of rows) {
    aoa.push([
      String(r.employeeId ?? ''),
      r.employeeName ?? '',
      r.department ?? 'Service & Beverage',
      r.designation ?? 'Waiter',
      r.date ?? '10-01-2099',
      r.day ?? 'Saturday',
      r.punchIn ?? '10:00 AM',
      r.punchOut ?? '10:00 PM',
      r.workingHours ?? '12h 0m',
      r.totalBreak ?? '-',
      r.status ?? 'FD',
    ]);
  }

  return toBufferFromAoa(aoa, 'Attendance-Master');
}

/**
 * 4. Order Audit: Item Wise (.xlsx)
 *    Sheet1, Rows 1-3 metadata (Date:), Rows 4-5 blank, Row 6 (0-idx 5) exact 15 headers.
 */
export function buildOrderAuditXlsx({
  dateRangeText = '2099-01-10 to 2099-01-12',
  rows = [],
} = {}) {
  const headers = [
    'Created',
    'Invoice No.',
    'Order Type',
    'Payment Type',
    'Customer Name',
    'Customer Phone',
    'Status',
    'Item Name',
    'Item Modified Date',
    'By User',
    'Old Value',
    'New Value',
    'Item Status',
    'When',
    'Reason',
  ];

  const aoa = [
    ['Date:', dateRangeText],
    ['Name:', 'Order Audit: Item Wise'],
    ['Restaurant Name:', 'Ghoomar Yatra'],
    [],
    [],
    headers,
  ];

  for (const r of rows) {
    aoa.push([
      r.created ?? '2099-01-10 20:00:00',
      r.invoiceNo ?? 'TEST-E2E-1001',
      r.orderType ?? 'Dine In (1)',
      r.paymentType ?? 'Cash',
      r.customerName ?? '',
      r.customerPhone ?? '',
      r.status ?? 'Success',
      r.itemName ?? 'Mineral Water',
      r.itemModifiedDate ?? '2099-01-10 20:05:00',
      r.byUser ?? 'Ajay (Ajay)',
      r.oldValue ?? 2,
      r.newValue ?? 1,
      r.itemStatus ?? 'Modified',
      r.when ?? 'After Print',
      r.reason ?? 'TEST-E2E-audit',
    ]);
  }

  return toBufferFromAoa(aoa, 'Sheet1');
}

/**
 * 5. Order Print Count Report (.xlsx)
 *    Sheet1, Rows 1-3 metadata (Date:), Rows 4-5 blank, Row 6 (0-idx 5) exact 4 headers.
 */
export function buildOrderPrintCountXlsx({
  dateRangeText = '2099-01-10 to 2099-01-12',
  rows = [],
} = {}) {
  const headers = ['Invoice No.', 'Date', 'No. Of Prints', 'Print Timing'];

  const aoa = [
    ['Date:', dateRangeText],
    ['Name:', 'Order Print Count Report'],
    ['Restaurant Name:', 'Ghoomar Yatra'],
    [],
    [],
    headers,
  ];

  for (const r of rows) {
    aoa.push([
      r.invoiceNo ?? 'TEST-E2E-1001',
      r.date ?? '2099-01-10 20:00:00',
      r.noOfPrints ?? 2,
      r.printTiming ?? '2099-01-10 20:00:05, 2099-01-10 20:02:10',
    ]);
  }

  return toBufferFromAoa(aoa, 'Sheet1');
}

/**
 * 6. Due Payment Report (.xlsx)
 *    Sheet1, Rows 1-3 metadata (Date:), Rows 4-5 blank, Row 6 (0-idx 5) exact 8 headers,
 *    Row 7 (0-idx 6) is ["Total", "", "", "", "", sumTotal, sumReceived, sumRemaining] (parser MUST skip).
 */
export function buildDuePaymentXlsx({
  dateRangeText = '2099-01-10 to 2099-01-12',
  rows = [],
  includeTotalRow = true,
  totalOverrides = null,
} = {}) {
  const headers = [
    'Invoice No.',
    'Date',
    'Customer Name',
    'Customer Phone',
    'Settled By',
    'Total',
    'Received Amount',
    'Remaining Amount',
  ];

  const aoa = [
    ['Date:', dateRangeText],
    ['Name:', 'Due Payment Report'],
    ['Restaurant Name:', 'Ghoomar Yatra'],
    [],
    [],
    headers,
  ];

  const sumTotal =
    totalOverrides?.total ?? rows.reduce((s, r) => s + Number(r.total ?? 0), 0);
  const sumReceived =
    totalOverrides?.receivedAmount ??
    rows.reduce((s, r) => s + Number(r.receivedAmount ?? 0), 0);
  const sumRemaining =
    totalOverrides?.remainingAmount ??
    rows.reduce((s, r) => s + Number(r.remainingAmount ?? 0), 0);

  if (includeTotalRow) {
    aoa.push(['Total', '', '', '', '', sumTotal, sumReceived, sumRemaining]);
  }

  for (const r of rows) {
    aoa.push([
      r.invoiceNo ?? 'TEST-E2E-DUE-1',
      r.date ?? '2099-01-10 20:30:00',
      r.customerName ?? 'Test Customer',
      r.customerPhone ?? '9876543210',
      r.settledBy ?? 'Ajay (Ajay)',
      r.total ?? 1000,
      r.receivedAmount ?? 0,
      r.remainingAmount ?? 1000,
    ]);
  }

  return toBufferFromAoa(aoa, 'Sheet1');
}

/**
 * 7. Complimentary Orders Summary (.xlsx)
 *    Sheet1, Rows 1-3 metadata (NO Date: row), Row 4 blank, Row 5 (0-idx 4) exact 14 headers.
 *    Created Date formatted as 'D Mon YYYY'.
 */
export function buildComplimentaryOrdersXlsx({ rows = [] } = {}) {
  const headers = [
    'Created Date',
    'Customer Name',
    'Customer Phone',
    'Reason',
    'GSTIN',
    'Order No.',
    'Order Type',
    'Taxable Amount (₹)',
    'Discount (₹)',
    'Container Charge (₹)',
    'Tax (₹)',
    'Round Off (₹)',
    'Grand Total (₹)',
    'Remark',
  ];

  const aoa = [
    ['Name:', 'Restaurant Wise Complimentary Orders Summary'],
    ['Restaurant Name:', 'Ghoomar Yatra'],
    ['Restaurant Address:', 'Ghoomar Village, The Skywalk, Pacific Mall, NSP, Pitampura, Delhi'],
    [],
    headers,
  ];

  for (const r of rows) {
    aoa.push([
      r.createdDate ?? '10 Jan 2099',
      r.customerName ?? '',
      r.customerPhone ?? '',
      r.reason ?? 'TEST-E2E-comp',
      r.gstin ?? '',
      r.orderNo ?? 'C1',
      r.orderType ?? 'Dine In (1)',
      r.taxableAmount ?? 200,
      r.discount ?? 0,
      r.containerCharge ?? 0,
      r.tax ?? 10,
      r.roundOff ?? 0,
      r.grandTotal ?? 210,
      r.remark ?? '',
    ]);
  }

  return toBufferFromAoa(aoa, 'Sheet1');
}

/**
 * 8. Discounted Orders Summary (.xlsx)
 *    Sheet1, Rows 1-3 metadata (NO Date: row), Row 4 blank, Row 5 (0-idx 4) exact 14 headers.
 *    Created Date formatted as 'D Mon YYYY'.
 */
export function buildDiscountedOrdersXlsx({ rows = [] } = {}) {
  const headers = [
    'Created Date',
    'Order No.',
    'Order Type',
    'Biller Name',
    'Customer Name',
    'Customer Phone',
    'Coupon',
    'Discount',
    'Reason',
    'My Amount (₹)',
    'Discount (₹)',
    'Tax (₹)',
    'Round Off (₹)',
    'Grand Total (₹)',
  ];

  const aoa = [
    ['Name:', 'Restaurant Wise Discounted Orders Summary'],
    ['Restaurant Name:', 'Ghoomar Yatra'],
    ['Restaurant Address:', 'Ghoomar Village, The Skywalk, Pacific Mall, NSP, Pitampura, Delhi'],
    [],
    headers,
  ];

  for (const r of rows) {
    aoa.push([
      r.createdDate ?? '10 Jan 2099',
      r.orderNo ?? 'TEST-E2E-DISC-1',
      r.orderType ?? 'Dine In (1)',
      r.billerName ?? 'Ajay',
      r.customerName ?? '',
      r.customerPhone ?? '',
      r.coupon ?? '',
      r.discountLabel ?? 'Special Discount',
      r.reason ?? '',
      r.myAmount ?? 500,
      r.discountAmount ?? 50,
      r.tax ?? 22.5,
      r.roundOff ?? 0.5,
      r.grandTotal ?? 473,
    ]);
  }

  return toBufferFromAoa(aoa, 'Sheet1');
}
