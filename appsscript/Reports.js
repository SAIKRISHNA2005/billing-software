/**
 * Transport & Logistics Management System (TMS)
 * Phase 16 — Reports Backend Module
 */

var ReportsModule = (function () {
  var ENQUIRIES_SHEET = 'enquiries';
  var BILLS_SHEET = 'bills';
  var LOADING_EXPENSES_SHEET = 'loading_expenses';
  var GENERAL_EXPENSES_SHEET = 'general_expenses';

  function _toPaise(val) {
    return (typeof FinanceUtils !== 'undefined' && typeof FinanceUtils.parseOptionalStoredToPaise === 'function')
      ? FinanceUtils.parseOptionalStoredToPaise(val, { allowNegative: false })
      : Math.max(0, Math.round((Number(val) || 0) * 100));
  }

  function _toRupees(paise) {
    return (typeof FinanceUtils !== 'undefined' && typeof FinanceUtils.paiseToRupeesNumber === 'function')
      ? FinanceUtils.paiseToRupeesNumber(paise)
      : Math.round(paise) / 100;
  }

  /**
   * Helper to normalize any date value strictly to Asia/Kolkata 'YYYY-MM-DD'.
   * Handles Date objects, ISO timestamps (converting UTC instant to IST),
   * YYYY-MM-DD, and DD-MM-YYYY / DD/MM/YYYY. Rejects invalid calendar dates.
   */
  function _isValidYmd(y, m, d) {
    if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return false;
    var chk = new Date(Date.UTC(y, m - 1, d));
    return chk.getUTCFullYear() === y && chk.getUTCMonth() === m - 1 && chk.getUTCDate() === d;
  }

  function _instantToIstISO(dt) {
    if (typeof Utilities !== 'undefined' && typeof Utilities.formatDate === 'function') {
      return Utilities.formatDate(dt, 'Asia/Kolkata', 'yyyy-MM-dd');
    }
    var ist = new Date(dt.getTime() + 330 * 60 * 1000);
    return ist.getUTCFullYear() + '-' + ('0' + (ist.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + ist.getUTCDate()).slice(-2);
  }

  function formatDateISO(d) {
    if (!d) return '';
    if (d instanceof Date) {
      if (isNaN(d.getTime())) return '';
      return _instantToIstISO(d);
    }
    var s = String(d).trim();
    if (!s) return '';

    var ymd = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (ymd) {
      var y1 = parseInt(ymd[1], 10), m1 = parseInt(ymd[2], 10), d1 = parseInt(ymd[3], 10);
      return _isValidYmd(y1, m1, d1) ? y1 + '-' + ('0' + m1).slice(-2) + '-' + ('0' + d1).slice(-2) : '';
    }

    var dmy = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (dmy) {
      var d2 = parseInt(dmy[1], 10), m2 = parseInt(dmy[2], 10), y2 = parseInt(dmy[3], 10);
      return _isValidYmd(y2, m2, d2) ? y2 + '-' + ('0' + m2).slice(-2) + '-' + ('0' + d2).slice(-2) : '';
    }

    if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s)) {
      var norm = s.indexOf('T') !== -1 ? s : s.replace(' ', 'T');
      var hasZone = /Z$|[+-]\d{2}:?\d{2}$/i.test(norm);
      var dt = new Date(hasZone ? norm : norm + '+05:30');
      if (!isNaN(dt.getTime())) return _instantToIstISO(dt);
      return '';
    }

    try {
      var dateObj = new Date(s);
      if (!isNaN(dateObj.getTime())) return _instantToIstISO(dateObj);
    } catch (e) {
      console.warn('[ReportsModule] Date parse fallback for "' + s + '":', e && e.message ? e.message : e);
    }
    return '';
  }

  function formatDateDisplay(d) {
    var iso = formatDateISO(d);
    if (!iso || iso.length < 10) return String(d || '');
    var parts = iso.split('-');
    if (parts.length === 3) {
      return parts[2] + '-' + parts[1] + '-' + parts[0];
    }
    return iso;
  }

  /**
   * Daily Report — Calculates key metrics & detail tables for a single IST date,
   * an inclusive IST date range (fromDate/toDate), or all active records (all=true).
   */
  function getDailyReport(params) {
    params = params || {};
    var isViewAll = String(params.all).toLowerCase() === 'true' || params.view === 'all';
    var hasRange = Boolean((params.fromDate && String(params.fromDate).trim()) || (params.toDate && String(params.toDate).trim()));

    var fromKey = '';
    var toKey = '';
    var targetDate = '';

    if (hasRange && !isViewAll) {
      if (params.fromDate && String(params.fromDate).trim() !== '') {
        fromKey = formatDateISO(params.fromDate);
        if (!fromKey) {
          var fErr = new Error('VALIDATION_ERROR: Invalid fromDate "' + params.fromDate + '". Expected YYYY-MM-DD or DD-MM-YYYY.');
          fErr.code = 'VALIDATION_ERROR';
          throw fErr;
        }
      }
      if (params.toDate && String(params.toDate).trim() !== '') {
        toKey = formatDateISO(params.toDate);
        if (!toKey) {
          var tErr = new Error('VALIDATION_ERROR: Invalid toDate "' + params.toDate + '". Expected YYYY-MM-DD or DD-MM-YYYY.');
          tErr.code = 'VALIDATION_ERROR';
          throw tErr;
        }
      }
      if (fromKey && toKey && fromKey > toKey) {
        var rErr = new Error('VALIDATION_ERROR: fromDate cannot be after toDate.');
        rErr.code = 'VALIDATION_ERROR';
        throw rErr;
      }
      targetDate = fromKey || toKey;
    } else if (!isViewAll && params.date !== undefined && params.date !== null && String(params.date).trim() !== '') {
      targetDate = formatDateISO(params.date);
      if (!targetDate) {
        var dErr = new Error('VALIDATION_ERROR: Invalid date "' + params.date + '". Expected YYYY-MM-DD or DD-MM-YYYY.');
        dErr.code = 'VALIDATION_ERROR';
        throw dErr;
      }
      fromKey = targetDate;
      toKey = targetDate;
    } else {
      targetDate = formatDateISO(new Date());
      if (!isViewAll) {
        fromKey = targetDate;
        toKey = targetDate;
      }
    }

    function _inWindow(dateVal) {
      if (isViewAll) return true;
      var k = formatDateISO(dateVal);
      if (!k) return false;
      if (fromKey && k < fromKey) return false;
      if (toKey && k > toKey) return false;
      return true;
    }

    var enquiries = SheetRepoModule.getAllRows(ENQUIRIES_SHEET).filter(function (e) { return !e.deletedAt; });
    var bills = SheetRepoModule.getAllRows(BILLS_SHEET).filter(function (b) { return !b.deletedAt; });
    var loadingExps = SheetRepoModule.getAllRows(LOADING_EXPENSES_SHEET).filter(function (x) { return !x.deletedAt; });
    var generalExps = SheetRepoModule.getAllRows(GENERAL_EXPENSES_SHEET).filter(function (x) { return !x.deletedAt; });

    var companies = SheetRepoModule.getAllRows('companies');
    var clients = SheetRepoModule.getAllRows('clients');

    var companyMap = {};
    companies.forEach(function (c) { companyMap[c.id] = c.name; });
    var clientMap = {};
    clients.forEach(function (c) { clientMap[c.id] = c.name; });

    // 1. Enquiries created or booked within the requested IST date/range
    var todayEnquiries = enquiries.filter(function (e) {
      if (isViewAll) return true;
      return _inWindow(e.createdAt) || _inWindow(e.bookingDate) || _inWindow(e.date);
    });

    // 2. Completed jobs within window
    var todayCompleted = enquiries.filter(function (e) {
      var stage = (e.stage || '').toUpperCase();
      var isCompletedStage = (stage === 'COMPLETED' || stage === 'BILLING' || stage === 'PROCESSED');
      return isCompletedStage && _inWindow(e.completedAt || e.updatedAt);
    });

    // 3. Pending jobs (active before COMPLETED)
    var todayPending = todayEnquiries.filter(function (e) {
      var stage = (e.stage || '').toUpperCase();
      return stage !== 'COMPLETED' && stage !== 'BILLING' && stage !== 'PROCESSED';
    });

    // 4. Bills processed within window
    var todayBills = bills.filter(function (b) {
      return b.status === 'PROCESSED' && _inWindow(b.processedAt || b.billingDate);
    });

    var _toPaise = function (v) {
      if (typeof FinanceUtils !== 'undefined' && typeof FinanceUtils.parseOptionalStoredToPaise === 'function') {
        return FinanceUtils.parseOptionalStoredToPaise(v, { allowNegative: false });
      }
      var n = Number(v);
      return !isFinite(n) || n < 0 ? 0 : Math.round(n * 100);
    };
    var _toRupees = function (p) {
      return (typeof FinanceUtils !== 'undefined' && typeof FinanceUtils.paiseToRupeesNumber === 'function')
        ? FinanceUtils.paiseToRupeesNumber(p)
        : Math.round(p) / 100;
    };

    var totalBillingTodayPaise = 0;
    todayBills.forEach(function (b) {
      totalBillingTodayPaise += _toPaise(b.totalAmount);
    });
    var totalBillingToday = _toRupees(totalBillingTodayPaise);

    // 5. Total Expenses within window (loading + general)
    var todayLoadingExpTotalPaise = 0;
    loadingExps.forEach(function (x) {
      if (_inWindow(x.expenseDate || x.createdAt)) {
        todayLoadingExpTotalPaise += _toPaise(x.amount);
      }
    });

    var todayGeneralExpTotalPaise = 0;
    generalExps.forEach(function (x) {
      if (_inWindow(x.expenseDate || x.createdAt)) {
        todayGeneralExpTotalPaise += _toPaise(x.amount);
      }
    });

    var todayLoadingExpTotal = _toRupees(todayLoadingExpTotalPaise);
    var todayGeneralExpTotal = _toRupees(todayGeneralExpTotalPaise);
    var totalExpensesToday = _toRupees(todayLoadingExpTotalPaise + todayGeneralExpTotalPaise);

    var movements = SheetRepoModule.getAllRows('movements').filter(function (m) { return !m.deletedAt; });
    var movMap = {};
    movements.forEach(function (m) { movMap[m.enquiryId] = m; });
    var vehicleMap = {};
    SheetRepoModule.getAllRows('vehicles').forEach(function (v) { vehicleMap[v.id] = v.vehicleNumber; });
    var driverMap = {};
    SheetRepoModule.getAllRows('drivers').forEach(function (d) { driverMap[d.id] = d.phone || d.name; });
    var containerMap = {};
    SheetRepoModule.getAllRows('containers').forEach(function (c) { containerMap[c.id] = c; });
    var billMap = {};
    bills.forEach(function (b) { billMap[b.id] = b.billNumber; });

    // Do NOT silently fall back to ALL enquiries/bills when an explicit date or range returns 0 records.
    var displayEnquiries = isViewAll ? enquiries : todayEnquiries;

    var enquiriesDetail = displayEnquiries.map(function (e) {
      var mov = movMap[e.id] || {};
      var conObj = containerMap[e.containerId] || {};
      return {
        id: e.id,
        creationDate: formatDateDisplay(e.createdAt || e.date),
        bookingDate: formatDateDisplay(e.bookingDate || e.date || e.createdAt),
        companyName: companyMap[e.companyId] || e.companyId || '',
        loadingType: e.loadingType || 'Import',
        clientName: clientMap[e.clientId] || e.clientId || '',
        billingNumber: billMap[e.billId] || e.billNumber || e.billId || '',
        bookingNumber: e.bookingNumber || e.transactionNo || e.transactionNumber || e.id || '',
        feet: e.containerSize || conObj.containerType || '40 FT',
        containerNumber: conObj.containerNumber || e.containerNo || e.containerNumber || '',
        sealNumber: e.sealNumber || '',
        vehicleNumber: vehicleMap[e.vehicleId] || e.vehicleNo || e.vehicleNumber || '',
        driverNumber: driverMap[e.driverId] || e.driverPhone || e.driverInfo || '',
        diesel: _toRupees(_toPaise(e.dieselAmount)),
        advance: _toRupees(_toPaise(e.advanceAmount)),
        companyIn: mov.companyInTime || '',
        companyOut: mov.companyOutTime || '',
        printIn: mov.printInTime || '',
        printOut: mov.printOutTime || '',
        portIn: mov.portInTime || '',
        portOut: mov.portOutTime || '',
        movementStatus: mov.movementStatus || 'NOT_MOVED',
        shippingStatus: mov.shippingStatus || 'PENDING',
        comments: e.comments || e.remarks || '',
        transactionNo: e.transactionNo || e.transactionNumber || '',
        vehicleNo: vehicleMap[e.vehicleId] || e.vehicleNo || e.vehicleNumber || '',
        containerNo: conObj.containerNumber || e.containerNo || e.containerNumber || '',
        stage: e.stage || 'ENQUIRY_CREATED',
        freightAmount: _toRupees(_toPaise(e.freightAmount))
      };
    });

    var billsDetail = (isViewAll ? bills : todayBills).map(function (b) {
      return {
        id: b.id,
        billNumber: b.billNumber || '',
        status: b.status || 'DRAFT',
        companyName: companyMap[b.companyId] || b.companyId || '',
        clientName: clientMap[b.clientId] || b.clientId || '',
        totalAmount: _toRupees(_toPaise(b.totalAmount)),
        paidAmount: _toRupees(_toPaise(b.paidAmount)),
        pendingAmount: _toRupees(_toPaise(b.pendingAmount)),
        paymentStatus: b.paymentStatus || 'UNPAID',
        billingDate: formatDateDisplay(b.billingDate) || ''
      };
    });

    return {
      date: targetDate,
      fromDate: isViewAll ? null : (fromKey || null),
      toDate: isViewAll ? null : (toKey || null),
      timezone: 'Asia/Kolkata',
      displayDate: formatDateDisplay(targetDate),
      isShowingAll: isViewAll,
      totalEnquiries: displayEnquiries.length,
      completedJobs: todayCompleted.length,
      pendingJobs: todayPending.length,
      billsGenerated: isViewAll ? bills.length : todayBills.length,
      totalBilling: isViewAll
        ? _toRupees(bills.reduce(function (sum, b) { return sum + _toPaise(b.totalAmount); }, 0))
        : totalBillingToday,
      totalExpenses: totalExpensesToday,
      loadingExpensesTotal: todayLoadingExpTotal,
      generalExpensesTotal: todayGeneralExpTotal,
      enquiriesDetail: enquiriesDetail,
      billsDetail: billsDetail
    };
  }

  /**
   * Company-wise Report — Aggregates trips, completed, pending, and total billing per company
   */
  function getCompanyReport(params) {
    params = params || {};
    var enquiries = SheetRepoModule.getAllRows(ENQUIRIES_SHEET).filter(function (e) { return !e.deletedAt; });
    var bills = SheetRepoModule.getAllRows(BILLS_SHEET).filter(function (b) { return !b.deletedAt; });
    var companies = SheetRepoModule.getAllRows('companies');
    var clients = SheetRepoModule.getAllRows('clients');

    var companyMap = {};
    companies.forEach(function (c) { companyMap[c.id] = c.name; });

    // Filter enquiries by date range, company, client, loadingType, stage
    if (params.companyId) {
      enquiries = enquiries.filter(function (e) { return e.companyId === params.companyId; });
    }
    if (params.clientId) {
      enquiries = enquiries.filter(function (e) { return e.clientId === params.clientId; });
    }
    if (params.loadingType) {
      enquiries = enquiries.filter(function (e) { return (e.loadingType || '').toUpperCase() === String(params.loadingType).toUpperCase(); });
    }
    if (params.stage) {
      enquiries = enquiries.filter(function (e) { return (e.stage || '').toUpperCase() === String(params.stage).toUpperCase(); });
    }
    if (params.dateFrom) {
      enquiries = enquiries.filter(function (e) { return formatDateISO(e.createdAt) >= params.dateFrom; });
    }
    if (params.dateTo) {
      enquiries = enquiries.filter(function (e) { return formatDateISO(e.createdAt) <= params.dateTo; });
    }

    // Group billing by companyId (integer paise)
    var companyBillingMapPaise = {};
    bills.forEach(function (b) {
      if (b.status === 'PROCESSED') {
        var cid = b.companyId || 'UNKNOWN';
        var amtP = (typeof FinanceUtils !== 'undefined' && typeof FinanceUtils.parseOptionalStoredToPaise === 'function')
          ? FinanceUtils.parseOptionalStoredToPaise(b.totalAmount, { allowNegative: false })
          : Math.max(0, Math.round((Number(b.totalAmount) || 0) * 100));
        companyBillingMapPaise[cid] = (companyBillingMapPaise[cid] || 0) + amtP;
      }
    });
    var companyBillingMap = {};
    Object.keys(companyBillingMapPaise).forEach(function (cid) {
      companyBillingMap[cid] = (typeof FinanceUtils !== 'undefined' && typeof FinanceUtils.paiseToRupeesNumber === 'function')
        ? FinanceUtils.paiseToRupeesNumber(companyBillingMapPaise[cid])
        : Math.round(companyBillingMapPaise[cid]) / 100;
    });

    // Group enquiries by companyId
    var companyGroups = {};
    enquiries.forEach(function (e) {
      var cid = e.companyId || 'UNKNOWN';
      if (!companyGroups[cid]) {
        companyGroups[cid] = {
          companyId: cid,
          companyName: companyMap[cid] || cid,
          totalTrips: 0,
          completedTrips: 0,
          pendingTrips: 0,
          totalBilling: 0,
          trips: []
        };
      }

      companyGroups[cid].totalTrips += 1;
      var stage = (e.stage || '').toUpperCase();
      if (stage === 'COMPLETED' || stage === 'BILLING' || stage === 'PROCESSED') {
        companyGroups[cid].completedTrips += 1;
      } else {
        companyGroups[cid].pendingTrips += 1;
      }

      companyGroups[cid].trips.push(e);
    });

    // Format output list
    var items = [];
    var grandTotalTrips = 0;
    var grandTotalCompleted = 0;
    var grandTotalPending = 0;
    var grandTotalBillingPaise = 0;

    Object.keys(companyGroups).forEach(function (cid) {
      var group = companyGroups[cid];
      group.totalBilling = _toRupees(_toPaise(companyBillingMap[cid] || 0));

      grandTotalTrips += group.totalTrips;
      grandTotalCompleted += group.completedTrips;
      grandTotalPending += group.pendingTrips;
      grandTotalBillingPaise += _toPaise(group.totalBilling);

      items.push(group);
    });

    // Sort by total trips descending
    items.sort(function (a, b) { return b.totalTrips - a.totalTrips; });

    return {
      items: items,
      totals: {
        totalTrips: grandTotalTrips,
        completedTrips: grandTotalCompleted,
        pendingTrips: grandTotalPending,
        totalBilling: _toRupees(grandTotalBillingPaise)
      }
    };
  }

  /**
   * Billing Summary Report — Aggregates processed bills with company/client/FY filters
   */
  function getBillingReport(params) {
    params = params || {};
    var bills = SheetRepoModule.getAllRows(BILLS_SHEET).filter(function (b) { return !b.deletedAt; });
    var companies = SheetRepoModule.getAllRows('companies');
    var clients = SheetRepoModule.getAllRows('clients');

    var companyMap = {};
    companies.forEach(function (c) { companyMap[c.id] = c.name; });
    var clientMap = {};
    clients.forEach(function (c) { clientMap[c.id] = c.name; });

    // Apply filters
    if (params.status) {
      bills = bills.filter(function (b) { return (b.status || '').toUpperCase() === String(params.status).toUpperCase(); });
    }
    if (params.financialYear) {
      bills = bills.filter(function (b) { return b.financialYear === params.financialYear; });
    }
    if (params.companyId) {
      bills = bills.filter(function (b) { return b.companyId === params.companyId; });
    }
    if (params.clientId) {
      bills = bills.filter(function (b) { return b.clientId === params.clientId; });
    }
    if (params.dateFrom) {
      bills = bills.filter(function (b) { return formatDateISO(b.billingDate || b.createdAt) >= params.dateFrom; });
    }
    if (params.dateTo) {
      bills = bills.filter(function (b) { return formatDateISO(b.billingDate || b.createdAt) <= params.dateTo; });
    }

    var allPayments = SheetRepoModule.getAllRows('bill_payments') || [];
    var hasFinanceUtils = typeof FinanceUtils !== 'undefined';
    var toPaise = function (v) {
      if (hasFinanceUtils) {
        return FinanceUtils.parseOptionalStoredToPaise(v, { allowNegative: false });
      }
      var n = parseFloat(v);
      return isNaN(n) || n < 0 ? 0 : Math.round(n * 100);
    };
    var toRupees = function (p) {
      return hasFinanceUtils ? FinanceUtils.paiseToRupeesNumber(p) : Math.round(p) / 100;
    };

    var paidByBillPaise = {};
    allPayments.forEach(function (p) {
      if (!p || p.deletedAt || !p.billId) return;
      var bid = String(p.billId);
      var amtP = toPaise(p.amount);
      paidByBillPaise[bid] = (paidByBillPaise[bid] || 0) + amtP;
    });

    var totalBilledPaise = 0;
    var totalPaidPaise = 0;
    var totalBalancePaise = 0;
    var processedCount = 0;
    var draftCount = 0;

    var items = bills.map(function (b) {
      var amtPaise = toPaise(b.totalAmount);
      var paidPaise = paidByBillPaise[String(b.id)] || 0;
      var balPaise = Math.max(0, amtPaise - paidPaise);

      totalBilledPaise += amtPaise;
      totalPaidPaise += paidPaise;
      totalBalancePaise += balPaise;

      if (b.status === 'PROCESSED') processedCount++;
      else draftCount++;

      return {
        id: b.id,
        billNumber: b.billNumber || 'DRAFT',
        financialYear: b.financialYear || '-',
        billingDate: b.billingDate || '',
        companyName: companyMap[b.companyId] || b.companyId || '',
        clientName: clientMap[b.clientId] || b.clientId || '',
        status: b.status || 'DRAFT',
        totalAmount: toRupees(amtPaise),
        paidAmount: toRupees(paidPaise),
        balanceAmount: toRupees(balPaise)
      };
    });

    return {
      items: items,
      totals: {
        totalBills: bills.length,
        processedCount: processedCount,
        draftCount: draftCount,
        totalBilled: toRupees(totalBilledPaise),
        totalPaid: toRupees(totalPaidPaise),
        totalBalance: toRupees(totalBalancePaise)
      }
    };
  }

  return {
    getDailyReport: getDailyReport,
    getCompanyReport: getCompanyReport,
    getBillingReport: getBillingReport
  };
})();

if (typeof module !== 'undefined') {
  module.exports = ReportsModule;
}
