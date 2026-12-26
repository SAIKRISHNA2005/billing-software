/**
 * Phase 8: Central Integer-Paise Financial Parsing and Arithmetic Utility.
 * Eliminates IEEE 754 floating-point drift across Billing, Payments, and Expenses.
 */
var FinanceUtils = (function () {
  // 14 significant digits (₹999,999,999,999.99): strictly below 2^45 rupees (ulp < 0.005)
  // and within Google Sheets' 15-significant-digit IEEE 754 storage/display precision.
  var MAX_SAFE_PAISE = 99999999999999; // 999,999,999,999.99 INR
  var MAX_WHOLE_RUPEES = Math.floor(MAX_SAFE_PAISE / 100); // 999999999999
  var MAX_SAFE_LAST_TWO_PAISE = MAX_SAFE_PAISE % 100; // 99

  function _validationError(msg) {
    var err = new Error('FINANCIAL_VALIDATION_ERROR: ' + msg);
    err.code = 'FINANCIAL_VALIDATION_ERROR';
    return err;
  }

  function _isValidIndianGrouping(intPart) {
    if (intPart.indexOf(',') === -1) {
      return /^\d+$/.test(intPart);
    }
    return /^\d{1,2}(,\d{2})*,\d{3}$/.test(intPart);
  }

  /**
   * Parses a numeric string or finite JS number into integer paise without floating-point arithmetic.
   * Options:
   * - allowNegative (default false)
   * - allowZero (default true)
   */
  function parseToPaise(value, opts) {
    opts = opts || {};
    var allowNegative = !!opts.allowNegative;
    var allowZero = opts.allowZero !== false;

    if (value === null || value === undefined) {
      throw _validationError('Amount cannot be null or undefined.');
    }
    if (typeof value === 'boolean' || typeof value === 'object') {
      throw _validationError('Amount must be a decimal string or finite number.');
    }

    var str;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        throw _validationError('Amount must be a finite number.');
      }
      str = String(value);
      if (str.indexOf('e') !== -1 || str.indexOf('E') !== -1) {
        throw _validationError('Scientific notation is not supported: "' + str + '"');
      }
    } else if (typeof value === 'string') {
      str = value.trim();
      if (str === '') {
        throw _validationError('Amount cannot be empty or whitespace-only.');
      }
    } else {
      throw _validationError('Unsupported amount type: ' + typeof value);
    }

    // Reject scientific notation, currency symbols, spaces inside number, or unexpected chars
    if (!/^-?[0-9,]+(\.[0-9]+)?$/.test(str)) {
      throw _validationError('Invalid numeric amount format: "' + value + '"');
    }

    var isNegative = str.charAt(0) === '-';
    if (isNegative) {
      if (!allowNegative) {
        throw _validationError('Negative amounts are not allowed: "' + value + '"');
      }
      str = str.substring(1);
      if (str === '') {
        throw _validationError('Invalid negative amount: "' + value + '"');
      }
    }

    var dotIdx = str.indexOf('.');
    var intPart = dotIdx === -1 ? str : str.substring(0, dotIdx);
    var fracPart = dotIdx === -1 ? '' : str.substring(dotIdx + 1);

    if (intPart === '' || !_isValidIndianGrouping(intPart)) {
      throw _validationError('Invalid integer or Indian comma grouping: "' + value + '"');
    }

    if (fracPart.length > 2) {
      throw _validationError('More than two decimal places are not supported: "' + value + '"');
    }
    while (fracPart.length < 2) {
      fracPart += '0';
    }

    var cleanInt = intPart.replace(/,/g, '');
    // Reject leading zeros on multi-digit integers? Allow "0", "00" -> 0, or normal numbers
    if (cleanInt.length > 16) {
      throw _validationError('Amount exceeds maximum supported safe integer: "' + value + '"');
    }

    var wholeRupees = parseInt(cleanInt, 10);
    var subPaise = parseInt(fracPart, 10);
    if (!Number.isSafeInteger(wholeRupees) || wholeRupees > MAX_WHOLE_RUPEES) {
      throw _validationError('Amount exceeds maximum supported safe value: "' + value + '"');
    }
    if (wholeRupees === MAX_WHOLE_RUPEES && subPaise > MAX_SAFE_LAST_TWO_PAISE) {
      throw _validationError('Amount exceeds maximum safe integer paise: "' + value + '"');
    }

    var paise = wholeRupees * 100 + subPaise;
    if (!Number.isSafeInteger(paise)) {
      throw _validationError('Integer overflow while converting to paise: "' + value + '"');
    }

    if (!allowZero && paise === 0) {
      throw _validationError('Amount must be greater than zero.');
    }

    return isNegative ? (paise === 0 ? 0 : -paise) : paise;
  }

  function assertSafePaise(paise, label) {
    if (typeof paise !== 'number' || !Number.isSafeInteger(paise) || Math.abs(paise) > MAX_SAFE_PAISE) {
      throw _validationError('Invalid or overflowing paise integer' + (label ? ' (' + label + ')' : '') + ': ' + paise);
    }
    return paise;
  }

  function addPaise(a, b) {
    assertSafePaise(a, 'addend A');
    assertSafePaise(b, 'addend B');
    var sum = a + b;
    if (!Number.isSafeInteger(sum) || Math.abs(sum) > MAX_SAFE_PAISE) {
      throw _validationError('Integer overflow during paise addition.');
    }
    return sum;
  }

  function subPaise(a, b) {
    assertSafePaise(a, 'minuend');
    assertSafePaise(b, 'subtrahend');
    var diff = a - b;
    if (!Number.isSafeInteger(diff) || Math.abs(diff) > MAX_SAFE_PAISE) {
      throw _validationError('Integer overflow during paise subtraction.');
    }
    return diff;
  }

  function sumPaise(items) {
    if (!Array.isArray(items)) {
      throw _validationError('sumPaise requires an array.');
    }
    var total = 0;
    for (var i = 0; i < items.length; i++) {
      total = addPaise(total, items[i]);
    }
    return total;
  }

  function paiseToDecimalString(paise) {
    assertSafePaise(paise, 'format');
    var isNegative = paise < 0;
    var abs = Math.abs(paise);
    var rupees = Math.floor(abs / 100);
    var cents = abs % 100;
    var centsStr = cents < 10 ? '0' + cents : String(cents);
    return (isNegative ? '-' : '') + String(rupees) + '.' + centsStr;
  }

  function paiseToRupeesNumber(paise) {
    return Number(paiseToDecimalString(paise));
  }

  /**
   * Parses an optional stored field (blank/null/undefined -> 0 paise, otherwise strict parse).
   * Never silently coerces malformed strings to 0.
   */
  function parseOptionalStoredToPaise(value, opts) {
    if (value === null || value === undefined || value === '') {
      return 0;
    }
    if (typeof value === 'string' && value.trim() === '') {
      return 0;
    }
    return parseToPaise(value, opts);
  }

  /**
   * Constant-time string comparison to avoid timing side-channels on secrets/hashes.
   */
  function constantTimeEqual(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    var maxLen = Math.max(a.length, b.length);
    var diff = a.length ^ b.length;
    for (var i = 0; i < maxLen; i++) {
      var ca = i < a.length ? a.charCodeAt(i) : 0;
      var cb = i < b.length ? b.charCodeAt(i) : 0;
      diff |= (ca ^ cb);
    }
    return diff === 0;
  }

  /**
   * Authoritative integer-paise billing calculation engine (Phase 2A).
   * Single canonical rule across Billing, Payments, Reports, and ReportingSync:
   * - Never fabricates tax when no tax column/rate is present (taxPaise defaults to 0).
   * - subtotalPaise = totalPaise - taxPaise (or sum of items when items are provided).
   * - paidPaise = sum of active (non-deleted) bill_payments.
   * - pendingPaise = outstandingPaise = max(0, totalPaise - paidPaise).
   */
  function computeBillTotals(params) {
    params = params || {};
    var hasTax = params.taxAmount !== undefined && params.taxAmount !== null && params.taxAmount !== '';
    var taxPaise = hasTax ? parseOptionalStoredToPaise(params.taxAmount, { allowNegative: false }) : 0;

    var totalPaise;
    var subtotalPaise;
    if (Array.isArray(params.items) && params.items.length > 0) {
      var itemsSumPaise = 0;
      for (var i = 0; i < params.items.length; i++) {
        var it = params.items[i];
        if (!it || it.deletedAt) continue;
        itemsSumPaise = addPaise(itemsSumPaise, parseToPaise(it.amount, { allowNegative: true, allowZero: true }));
      }
      subtotalPaise = itemsSumPaise;
      totalPaise = hasTax ? addPaise(subtotalPaise, taxPaise) : itemsSumPaise;
    } else {
      totalPaise = parseOptionalStoredToPaise(params.totalAmount, { allowNegative: false });
      var hasSub = params.subtotal !== undefined && params.subtotal !== null && params.subtotal !== '' && Number(params.subtotal) > 0;
      subtotalPaise = hasSub ? parseOptionalStoredToPaise(params.subtotal, { allowNegative: false }) : subPaise(totalPaise, taxPaise);
    }

    var paidPaise = 0;
    if (Array.isArray(params.payments)) {
      for (var p = 0; p < params.payments.length; p++) {
        var pay = params.payments[p];
        if (!pay || pay.deletedAt) continue;
        paidPaise = addPaise(paidPaise, parseOptionalStoredToPaise(pay.amount, { allowNegative: false }));
      }
    } else if (params.paidAmount !== undefined && params.paidAmount !== null && params.paidAmount !== '') {
      paidPaise = parseOptionalStoredToPaise(params.paidAmount, { allowNegative: false });
    }

    var pendingPaise = Math.max(0, subPaise(totalPaise, paidPaise));
    var overpaidPaise = paidPaise > totalPaise ? subPaise(paidPaise, totalPaise) : 0;

    var paymentStatus = 'UNPAID';
    if (totalPaise > 0 && paidPaise >= totalPaise) {
      paymentStatus = 'PAID';
    } else if (paidPaise > 0) {
      paymentStatus = 'PARTIAL';
    }

    return {
      subtotalPaise: subtotalPaise,
      taxPaise: taxPaise,
      totalPaise: totalPaise,
      paidPaise: paidPaise,
      pendingPaise: pendingPaise,
      outstandingPaise: pendingPaise,
      overpaidPaise: overpaidPaise,
      subtotal: paiseToRupeesNumber(subtotalPaise),
      taxAmount: paiseToRupeesNumber(taxPaise),
      totalAmount: paiseToRupeesNumber(totalPaise),
      paidAmount: paiseToRupeesNumber(paidPaise),
      pendingAmount: paiseToRupeesNumber(pendingPaise),
      outstandingAmount: paiseToRupeesNumber(pendingPaise),
      overpaidAmount: paiseToRupeesNumber(overpaidPaise),
      paymentStatus: paymentStatus,
    };
  }

  /**
   * Validates persisted bill invariants against authoritative calculation.
   * Returns { valid: boolean, mismatches: Array<{ field, expected, actual }> }.
   */
  function validateBillInvariants(bill, items, payments) {
    var mismatches = [];
    if (!bill) {
      return { valid: false, mismatches: [{ field: 'bill', expected: 'present', actual: 'missing' }] };
    }
    var auth = computeBillTotals({
      totalAmount: bill.totalAmount,
      taxAmount: bill.taxAmount,
      subtotal: bill.subtotal,
      items: items,
      payments: payments,
      paidAmount: Array.isArray(payments) ? undefined : bill.paidAmount,
    });

    var storedTotalP = parseOptionalStoredToPaise(bill.totalAmount, { allowNegative: false });
    if (Array.isArray(items) && items.length > 0 && storedTotalP !== auth.totalPaise) {
      mismatches.push({ field: 'totalAmount', expected: auth.totalAmount, actual: paiseToRupeesNumber(storedTotalP) });
    }
    var storedPaidP = parseOptionalStoredToPaise(bill.paidAmount, { allowNegative: false });
    if (Array.isArray(payments) && storedPaidP !== auth.paidPaise) {
      mismatches.push({ field: 'paidAmount', expected: auth.paidAmount, actual: paiseToRupeesNumber(storedPaidP) });
    }
    if (bill.pendingAmount !== undefined && bill.pendingAmount !== '') {
      var storedPendP = parseOptionalStoredToPaise(bill.pendingAmount, { allowNegative: false });
      if (storedPendP !== auth.pendingPaise) {
        mismatches.push({ field: 'pendingAmount', expected: auth.pendingAmount, actual: paiseToRupeesNumber(storedPendP) });
      }
    }
    if (bill.outstandingAmount !== undefined && bill.outstandingAmount !== '') {
      var storedOutP = parseOptionalStoredToPaise(bill.outstandingAmount, { allowNegative: false });
      if (storedOutP !== auth.outstandingPaise) {
        mismatches.push({ field: 'outstandingAmount', expected: auth.outstandingAmount, actual: paiseToRupeesNumber(storedOutP) });
      }
    }
    return { valid: mismatches.length === 0, expected: auth, mismatches: mismatches };
  }

  return {
    MAX_SAFE_PAISE: MAX_SAFE_PAISE,
    MAX_WHOLE_RUPEES: MAX_WHOLE_RUPEES,
    parseToPaise: parseToPaise,
    parseOptionalStoredToPaise: parseOptionalStoredToPaise,
    assertSafePaise: assertSafePaise,
    addPaise: addPaise,
    subPaise: subPaise,
    sumPaise: sumPaise,
    paiseToDecimalString: paiseToDecimalString,
    paiseToRupeesNumber: paiseToRupeesNumber,
    constantTimeEqual: constantTimeEqual,
    computeBillTotals: computeBillTotals,
    validateBillInvariants: validateBillInvariants,
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = FinanceUtils;
}
