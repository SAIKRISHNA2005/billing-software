/**
 * Transport & Logistics Management System (TMS)
 * Phase 6 - Vendor Finance Calculation Module
 * STRICT RULES: D7 (Single unified formula for Vendor Total Payable & Vendor Pending).
 */

/**
 * Computes Vendor Total Payable and balance for an enquiry.
 * Formula (D7):
 * Total Payable = Advance + Extra Advance + Diesel + Halting + Bonus
 *
 * @param {object} enquiry - The enquiry object with money fields
 * @param {Array<object>} [vendorPayments] - Optional list of vendor payments recorded for this enquiry
 * @returns {object} Breakdown of vendor payable values
 */
function _vfToPaise(val) {
  if (typeof FinanceUtils !== 'undefined' && typeof FinanceUtils.parseOptionalStoredToPaise === 'function') {
    return FinanceUtils.parseOptionalStoredToPaise(val, { allowNegative: false });
  }
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 100);
}

function _vfToRupees(paise) {
  if (typeof FinanceUtils !== 'undefined' && typeof FinanceUtils.paiseToRupeesNumber === 'function') {
    return FinanceUtils.paiseToRupeesNumber(paise);
  }
  return Math.round(paise) / 100;
}

function computeVendorPayable(enquiry, vendorPayments) {
  const advancePaise = _vfToPaise(enquiry?.advanceAmount);
  const extraAdvancePaise = _vfToPaise(enquiry?.extraAdvance);
  const dieselPaise = _vfToPaise(enquiry?.dieselAmount);
  const haltingPaise = _vfToPaise(enquiry?.haltingAmount);
  const bonusPaise = _vfToPaise(enquiry?.bonus);

  const totalPayablePaise = advancePaise + extraAdvancePaise + dieselPaise + haltingPaise + bonusPaise;

  let totalPaidPaise = 0;
  if (Array.isArray(vendorPayments)) {
    for (let i = 0; i < vendorPayments.length; i++) {
      const p = vendorPayments[i];
      if (!p.deletedAt) {
        totalPaidPaise += _vfToPaise(p.amount);
      }
    }
  }

  const balancePaise = totalPayablePaise - totalPaidPaise;

  return {
    advance: _vfToRupees(advancePaise),
    extraAdvance: _vfToRupees(extraAdvancePaise),
    diesel: _vfToRupees(dieselPaise),
    halting: _vfToRupees(haltingPaise),
    bonus: _vfToRupees(bonusPaise),
    totalPayable: _vfToRupees(totalPayablePaise),
    totalPaid: _vfToRupees(totalPaidPaise),
    balance: _vfToRupees(balancePaise),
  };
}

const VendorFinance = {
  computeVendorPayable: computeVendorPayable,
};
