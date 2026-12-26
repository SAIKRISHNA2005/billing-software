export const MAX_SAFE_PAISE = 99999999999999; // 999,999,999,999.99 INR (14 sig digits, lossless in IEEE 754 & Sheets)
export const MAX_WHOLE_RUPEES = Math.floor(MAX_SAFE_PAISE / 100);
const MAX_SAFE_LAST_TWO_PAISE = MAX_SAFE_PAISE % 100;

export interface ParsePaiseOptions {
  allowNegative?: boolean;
  allowZero?: boolean;
}

export class FinancialValidationError extends Error {
  code = 'FINANCIAL_VALIDATION_ERROR';
  constructor(message: string) {
    super(`FINANCIAL_VALIDATION_ERROR: ${message}`);
    this.name = 'FinancialValidationError';
  }
}

function isValidIndianGrouping(intPart: string): boolean {
  if (!intPart.includes(',')) {
    return /^\d+$/.test(intPart);
  }
  return /^\d{1,2}(,\d{2})*,\d{3}$/.test(intPart);
}

export function parseToPaise(value: unknown, opts: ParsePaiseOptions = {}): number {
  const allowNegative = !!opts.allowNegative;
  const allowZero = opts.allowZero !== false;

  if (value === null || value === undefined) {
    throw new FinancialValidationError('Amount cannot be null or undefined.');
  }
  if (typeof value === 'boolean' || typeof value === 'object') {
    throw new FinancialValidationError('Amount must be a decimal string or finite number.');
  }

  let str: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new FinancialValidationError('Amount must be a finite number.');
    }
    str = String(value);
    if (str.includes('e') || str.includes('E')) {
      throw new FinancialValidationError(`Scientific notation is not supported: "${str}"`);
    }
  } else if (typeof value === 'string') {
    str = value.trim();
    if (str === '') {
      throw new FinancialValidationError('Amount cannot be empty or whitespace-only.');
    }
  } else {
    throw new FinancialValidationError(`Unsupported amount type: ${typeof value}`);
  }

  if (!/^-?[0-9,]+(\.[0-9]+)?$/.test(str)) {
    throw new FinancialValidationError(`Invalid numeric amount format: "${String(value)}"`);
  }

  const isNegative = str.charAt(0) === '-';
  if (isNegative) {
    if (!allowNegative) {
      throw new FinancialValidationError(`Negative amounts are not allowed: "${String(value)}"`);
    }
    str = str.substring(1);
    if (str === '') {
      throw new FinancialValidationError(`Invalid negative amount: "${String(value)}"`);
    }
  }

  const dotIdx = str.indexOf('.');
  const intPart = dotIdx === -1 ? str : str.substring(0, dotIdx);
  let fracPart = dotIdx === -1 ? '' : str.substring(dotIdx + 1);

  if (intPart === '' || !isValidIndianGrouping(intPart)) {
    throw new FinancialValidationError(`Invalid integer or Indian comma grouping: "${String(value)}"`);
  }

  if (fracPart.length > 2) {
    throw new FinancialValidationError(`More than two decimal places are not supported: "${String(value)}"`);
  }
  while (fracPart.length < 2) {
    fracPart += '0';
  }

  const cleanInt = intPart.replace(/,/g, '');
  if (cleanInt.length > 16) {
    throw new FinancialValidationError(`Amount exceeds maximum supported safe integer: "${String(value)}"`);
  }

  const wholeRupees = parseInt(cleanInt, 10);
  const subPaise = parseInt(fracPart, 10);
  if (!Number.isSafeInteger(wholeRupees) || wholeRupees > MAX_WHOLE_RUPEES) {
    throw new FinancialValidationError(`Amount exceeds maximum supported safe value: "${String(value)}"`);
  }
  if (wholeRupees === MAX_WHOLE_RUPEES && subPaise > MAX_SAFE_LAST_TWO_PAISE) {
    throw new FinancialValidationError(`Amount exceeds maximum safe integer paise: "${String(value)}"`);
  }

  const paise = wholeRupees * 100 + subPaise;
  if (!Number.isSafeInteger(paise)) {
    throw new FinancialValidationError(`Integer overflow while converting to paise: "${String(value)}"`);
  }

  if (!allowZero && paise === 0) {
    throw new FinancialValidationError('Amount must be greater than zero.');
  }

  return isNegative ? (paise === 0 ? 0 : -paise) : paise;
}

export function assertSafePaise(paise: number, label?: string): number {
  if (typeof paise !== 'number' || !Number.isSafeInteger(paise) || Math.abs(paise) > MAX_SAFE_PAISE) {
    throw new FinancialValidationError(`Invalid or overflowing paise integer${label ? ` (${label})` : ''}: ${paise}`);
  }
  return paise;
}

export function addPaise(a: number, b: number): number {
  assertSafePaise(a, 'addend A');
  assertSafePaise(b, 'addend B');
  const sum = a + b;
  if (!Number.isSafeInteger(sum) || Math.abs(sum) > MAX_SAFE_PAISE) {
    throw new FinancialValidationError('Integer overflow during paise addition.');
  }
  return sum;
}

export function subPaise(a: number, b: number): number {
  assertSafePaise(a, 'minuend');
  assertSafePaise(b, 'subtrahend');
  const diff = a - b;
  if (!Number.isSafeInteger(diff) || Math.abs(diff) > MAX_SAFE_PAISE) {
    throw new FinancialValidationError('Integer overflow during paise subtraction.');
  }
  return diff;
}

export function sumPaise(items: number[]): number {
  let total = 0;
  for (const item of items) {
    total = addPaise(total, item);
  }
  return total;
}

export function paiseToDecimalString(paise: number): string {
  assertSafePaise(paise, 'format');
  const isNegative = paise < 0;
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100);
  const cents = abs % 100;
  const centsStr = cents < 10 ? `0${cents}` : String(cents);
  return `${isNegative ? '-' : ''}${rupees}.${centsStr}`;
}

export function paiseToRupeesNumber(paise: number): number {
  return Number(paiseToDecimalString(paise));
}

export function parseOptionalStoredToPaise(value: unknown, opts: ParsePaiseOptions = {}): number {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'string' && value.trim() === '') return 0;
  return parseToPaise(value, opts);
}

export interface BillTotalsInput {
  subtotal?: number | string | null;
  taxAmount?: number | string | null;
  totalAmount?: number | string | null;
  paidAmount?: number | string | null;
  items?: Array<{ amount: number | string; deletedAt?: string | null }>;
  payments?: Array<{ amount: number | string; deletedAt?: string | null }>;
}

export interface BillTotalsResult {
  subtotalPaise: number;
  taxPaise: number;
  totalPaise: number;
  paidPaise: number;
  pendingPaise: number;
  outstandingPaise: number;
  overpaidPaise: number;
  subtotal: number;
  taxAmount: number;
  totalAmount: number;
  paidAmount: number;
  pendingAmount: number;
  outstandingAmount: number;
  overpaidAmount: number;
  paymentStatus: 'UNPAID' | 'PARTIAL' | 'PAID';
}

/**
 * Authoritative integer-paise billing calculation engine matching appsscript/Finance.js.
 * Never fabricates tax or silently coerces missing subtotal/outstanding to 0 when total > 0.
 */
export function computeBillTotals(params: BillTotalsInput = {}): BillTotalsResult {
  const hasTax = params.taxAmount !== undefined && params.taxAmount !== null && params.taxAmount !== '';
  const taxPaise = hasTax ? parseOptionalStoredToPaise(params.taxAmount, { allowNegative: false }) : 0;

  let totalPaise: number;
  let subtotalPaise: number;
  if (Array.isArray(params.items) && params.items.length > 0) {
    let itemsSumPaise = 0;
    for (const it of params.items) {
      if (!it || it.deletedAt) continue;
      itemsSumPaise = addPaise(itemsSumPaise, parseToPaise(it.amount, { allowNegative: true, allowZero: true }));
    }
    subtotalPaise = itemsSumPaise;
    totalPaise = hasTax ? addPaise(subtotalPaise, taxPaise) : itemsSumPaise;
  } else {
    totalPaise = parseOptionalStoredToPaise(params.totalAmount, { allowNegative: false });
    const hasSub =
      params.subtotal !== undefined &&
      params.subtotal !== null &&
      params.subtotal !== '' &&
      Number(params.subtotal) > 0;
    subtotalPaise = hasSub
      ? parseOptionalStoredToPaise(params.subtotal, { allowNegative: false })
      : subPaise(totalPaise, taxPaise);
  }

  let paidPaise = 0;
  if (Array.isArray(params.payments)) {
    for (const pay of params.payments) {
      if (!pay || pay.deletedAt) continue;
      paidPaise = addPaise(paidPaise, parseOptionalStoredToPaise(pay.amount, { allowNegative: false }));
    }
  } else if (params.paidAmount !== undefined && params.paidAmount !== null && params.paidAmount !== '') {
    paidPaise = parseOptionalStoredToPaise(params.paidAmount, { allowNegative: false });
  }

  const pendingPaise = Math.max(0, subPaise(totalPaise, paidPaise));
  const overpaidPaise = paidPaise > totalPaise ? subPaise(paidPaise, totalPaise) : 0;

  let paymentStatus: 'UNPAID' | 'PARTIAL' | 'PAID' = 'UNPAID';
  if (totalPaise > 0 && paidPaise >= totalPaise) {
    paymentStatus = 'PAID';
  } else if (paidPaise > 0) {
    paymentStatus = 'PARTIAL';
  }

  return {
    subtotalPaise,
    taxPaise,
    totalPaise,
    paidPaise,
    pendingPaise,
    outstandingPaise: pendingPaise,
    overpaidPaise,
    subtotal: paiseToRupeesNumber(subtotalPaise),
    taxAmount: paiseToRupeesNumber(taxPaise),
    totalAmount: paiseToRupeesNumber(totalPaise),
    paidAmount: paiseToRupeesNumber(paidPaise),
    pendingAmount: paiseToRupeesNumber(pendingPaise),
    outstandingAmount: paiseToRupeesNumber(pendingPaise),
    overpaidAmount: paiseToRupeesNumber(overpaidPaise),
    paymentStatus,
  };
}
