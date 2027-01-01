/**
 * Transport & Logistics Management System (TMS)
 * Phase 10 — Optimized Live Executive Dashboard Backend Module
 * Uses selective-column reads, single-pass aggregation, and integer-paise arithmetic.
 * Always computes directly from authoritative Google Sheets (no dashboard_kpi_cache).
 */

var DashboardModule = (function () {
  var ENQUIRIES_SHEET = 'enquiries';
  var BILLS_SHEET = 'bills';
  var LOADING_EXPENSES_SHEET = 'loading_expenses';
  var GENERAL_EXPENSES_SHEET = 'general_expenses';
  var VENDORS_SHEET = 'vendors';
  var VENDOR_PAYMENTS_SHEET = 'vendor_payments';
  var SUMMARY_CACHE_KEY = 'tms_dashboard_summary_v1';
  var SUMMARY_CACHE_TTL_SEC = 45;
  var SUMMARY_CACHE_MAX_BYTES = 95000;

  function _readSummaryCache(todayStr) {
    try {
      if (typeof CacheService === 'undefined' || !CacheService.getScriptCache) return null;
      var raw = CacheService.getScriptCache().get(SUMMARY_CACHE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || parsed.computedDate !== todayStr || !parsed.summary) return null;
      return parsed.summary;
    } catch (_e) {
      return null;
    }
  }

  function _writeSummaryCache(todayStr, summary) {
    try {
      if (typeof CacheService === 'undefined' || !CacheService.getScriptCache) return;
      var serialized = JSON.stringify({ computedDate: todayStr, summary: summary });
      if (serialized.length < SUMMARY_CACHE_MAX_BYTES) {
        CacheService.getScriptCache().put(SUMMARY_CACHE_KEY, serialized, SUMMARY_CACHE_TTL_SEC);
      }
    } catch (_e) {
      // Non-fatal: dashboard summary still returns live computed data
    }
  }

  function invalidateSummaryCache() {
    try {
      if (typeof CacheService !== 'undefined' && CacheService.getScriptCache) {
        CacheService.getScriptCache().remove(SUMMARY_CACHE_KEY);
      }
    } catch (_e) {
      // Non-fatal
    }
  }

  function formatDateISO(d) {
    if (!d) return '';
    if (typeof d === 'string') {
      var trimmed = d.trim();
      if (!trimmed) return '';
      if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
      var dmy = trimmed.match(/^(\d{2})-(\d{2})-(\d{4})$/);
      if (dmy) return dmy[3] + '-' + dmy[2] + '-' + dmy[1];
      if (trimmed.indexOf('T') !== -1) {
        try {
          var isoDate = new Date(trimmed);
          if (!isNaN(isoDate.getTime())) {
            // Convert UTC instant to Asia/Kolkata (+05:30) business date (DEF-3 / DEF-14)
            var istMs = isoDate.getTime() + (330 * 60 * 1000);
            var istObj = new Date(istMs);
            return istObj.getUTCFullYear() + '-' + ('0' + (istObj.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + istObj.getUTCDate()).slice(-2);
          }
        } catch (_isoErr) {
          return trimmed.substring(0, 10);
        }
        return trimmed.substring(0, 10);
      }
    }
    try {
      var dateObj = new Date(d);
      if (isNaN(dateObj.getTime())) return '';
      var ist = new Date(dateObj.getTime() + (330 * 60 * 1000));
      var year = ist.getUTCFullYear();
      var month = ('0' + (ist.getUTCMonth() + 1)).slice(-2);
      var day = ('0' + ist.getUTCDate()).slice(-2);
      return year + '-' + month + '-' + day;
    } catch (e) {
      return String(d).substring(0, 10);
    }
  }

  function _toPaise(val) {
    if (typeof FinanceUtils !== 'undefined' && FinanceUtils.parseOptionalStoredToPaise) {
      return FinanceUtils.parseOptionalStoredToPaise(val, { allowNegative: false });
    }
    return Math.round((parseFloat(val) || 0) * 100);
  }

  function _addPaise(a, b) {
    if (typeof FinanceUtils !== 'undefined' && FinanceUtils.addPaise) {
      return FinanceUtils.addPaise(a, b);
    }
    return a + b;
  }

  function _subPaise(a, b) {
    if (typeof FinanceUtils !== 'undefined' && FinanceUtils.subPaise) {
      return FinanceUtils.subPaise(a, b);
    }
    return a - b;
  }

  function _toRupees(paise) {
    if (typeof FinanceUtils !== 'undefined' && FinanceUtils.paiseToRupeesNumber) {
      return FinanceUtils.paiseToRupeesNumber(paise);
    }
    return paise / 100;
  }

  /**
   * Reads only the required columns from a sheet (header-mapped, skipping unrequested columns).
   * Groups adjacent needed columns into contiguous spans to minimize Spreadsheet service calls.
   */
  function readSelectiveColumns(sheetName, neededCols, perf, includeDeleted) {
    var sheet = SheetRepoModule.getSheet(sheetName);
    var lastRow = sheet.getLastRow();
    var lastCol = sheet.getLastColumn();
    perf.sheetsRead += 1;
    perf.serviceCalls += 2; // getLastRow + getLastColumn

    if (lastRow < 2 || lastCol < 1) {
      return [];
    }

    var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
    perf.serviceCalls += 1;

    var headerToCol = {};
    for (var c = 0; c < headers.length; c++) {
      var h = String(headers[c] || '').trim();
      if (h && !headerToCol[h]) {
        headerToCol[h] = c + 1; // 1-indexed
      }
    }

    var targetColsSet = {};
    for (var i = 0; i < neededCols.length; i++) {
      var colIdx = headerToCol[neededCols[i]];
      if (colIdx) targetColsSet[colIdx] = neededCols[i];
    }
    if (!includeDeleted && headerToCol.deletedAt) {
      targetColsSet[headerToCol.deletedAt] = 'deletedAt';
    }
    if (!includeDeleted && sheetName === VENDORS_SHEET && headerToCol.active) {
      targetColsSet[headerToCol.active] = 'active';
    }

    var sortedColIndices = Object.keys(targetColsSet)
      .map(function (k) { return parseInt(k, 10); })
      .sort(function (a, b) { return a - b; });

    if (sortedColIndices.length === 0) {
      return [];
    }

    // Single bounded span [minCol..maxCol] per sheet: avoids extra RPC round-trips while bounding leading/trailing columns
    var minCol = sortedColIndices[0];
    var maxCol = sortedColIndices[sortedColIndices.length - 1];
    var width = maxCol - minCol + 1;
    var numDataRows = lastRow - 1;
    var spanVals = sheet.getRange(2, minCol, numDataRows, width).getValues();
    perf.serviceCalls += 1;

    perf.rowsRead += numDataRows;
    perf.columnsRead += width;
    perf.totalColumnsInSheets += lastCol;
    perf.cellsRead += numDataRows * width;
    perf.cellsAvoided += numDataRows * Math.max(0, lastCol - width);

    var delCol = headerToCol.deletedAt || 0;
    var activeCol = (sheetName === VENDORS_SHEET && headerToCol.active) ? headerToCol.active : 0;
    var rows = [];
    for (var r = 0; r < numDataRows; r++) {
      var rowSlice = spanVals[r];
      if (!includeDeleted && delCol && delCol >= minCol && delCol <= maxCol && rowSlice[delCol - minCol]) {
        continue;
      }
      if (!includeDeleted && activeCol && activeCol >= minCol && activeCol <= maxCol) {
        var activeVal = rowSlice[activeCol - minCol];
        if (activeVal === false || (typeof activeVal === 'string' && activeVal.trim().toLowerCase() === 'false')) {
          continue;
        }
      }
      var obj = {};
      for (var ci = 0; ci < sortedColIndices.length; ci++) {
        var col = sortedColIndices[ci];
        obj[targetColsSet[col]] = rowSlice[col - minCol];
      }
      rows.push(obj);
    }

    return rows;
  }

  /**
   * Calculates dashboard summary KPIs, charts data, and recent bills
   */
  function getDashboardSummary(payload) {
    var startMs = Date.now();
    var perf = {
      sheetsRead: 0,
      serviceCalls: 0,
      rowsRead: 0,
      columnsRead: 0,
      totalColumnsInSheets: 0,
      cellsRead: 0,
      cellsAvoided: 0,
      durationMs: 0
    };

    var todayStr = formatDateISO(new Date());
    var bypassCache = Boolean(payload && payload.bypassCache);
    if (!bypassCache) {
      var cachedSummary = _readSummaryCache(todayStr);
      if (cachedSummary) {
        if (payload && payload.includeMetrics) {
          return Object.assign({}, cachedSummary, {
            _perf: {
              cacheHit: true,
              sheetsRead: 0,
              serviceCalls: 0,
              rowsRead: 0,
              columnsRead: 0,
              totalColumnsInSheets: 0,
              cellsRead: 0,
              cellsAvoided: 0,
              durationMs: Date.now() - startMs,
            },
          });
        }
        return cachedSummary;
      }
    }

    var enquiries = readSelectiveColumns(ENQUIRIES_SHEET, [
      'id', 'enquiryNumber', 'transactionNumber', 'transactionNo', 'companyId', 'clientId',
      'vendorId', 'vehicleId', 'date', 'loadingType', 'vehicleNumber', 'vehicleNo', 'stage', 'billId',
      'freightAmount', 'haltingAmount', 'advanceAmount', 'extraAdvance', 'dieselAmount',
      'bonus', 'createdAt', 'updatedAt'
    ], perf, false);

    var bills = readSelectiveColumns(BILLS_SHEET, [
      'id', 'billNumber', 'companyId', 'clientId', 'status', 'billingDate',
      'totalAmount', 'processedAt', 'createdAt'
    ], perf, false);

    var loadingExps = readSelectiveColumns(LOADING_EXPENSES_SHEET, [
      'amount', 'category', 'expenseDate', 'createdAt'
    ], perf, false);

    var generalExps = readSelectiveColumns(GENERAL_EXPENSES_SHEET, [
      'amount', 'category', 'expenseDate', 'createdAt'
    ], perf, false);

    var vendors = readSelectiveColumns(VENDORS_SHEET, ['id'], perf, false);
    var vendorPayments = readSelectiveColumns(VENDOR_PAYMENTS_SHEET, ['vendorId', 'amount'], perf, false);
    var companies = readSelectiveColumns('companies', ['id', 'name'], perf, true);
    var clients = readSelectiveColumns('clients', ['id', 'name'], perf, true);

    var companyMap = {};
    for (var ci = 0; ci < companies.length; ci++) {
      companyMap[companies[ci].id] = companies[ci].name;
    }
    var clientMap = {};
    for (var cli = 0; cli < clients.length; cli++) {
      clientMap[clients[cli].id] = clients[cli].name;
    }

    // Initialize 14-day trend map
    var dailyTrendMap = {};
    for (var i = 13; i >= 0; i--) {
      var d = new Date();
      d.setDate(d.getDate() - i);
      var ds = formatDateISO(d);
      var monthDay = (d.getDate() < 10 ? '0' : '') + d.getDate() + '/' + (d.getMonth() + 1 < 10 ? '0' : '') + (d.getMonth() + 1);
      dailyTrendMap[ds] = { date: ds, displayDate: monthDay, _revPaise: 0, billsCount: 0, trips: 0 };
    }

    var allDailyData = {};
    var todaysTripsCount = 0;
    var todaysEnquiriesCount = 0;
    var unbilledCompleted = [];
    var pendingBillsPaise = 0;
    var pendingCompanyPaiseMap = {};
    var vendorPayablePaiseByVendor = {};

    // Single pass over enquiries
    for (var ei = 0; ei < enquiries.length; ei++) {
      var e = enquiries[ei];
      var createdIso = formatDateISO(e.createdAt);
      var updatedIso = formatDateISO(e.updatedAt);
      if (createdIso === todayStr || updatedIso === todayStr) {
        todaysTripsCount++;
      }
      if (createdIso === todayStr) {
        todaysEnquiriesCount++;
      }

      var stage = String(e.stage || '').toUpperCase();
      if (stage === 'COMPLETED' && (!e.billId || e.billId === '')) {
        unbilledCompleted.push(e);
        var pendPaise = _addPaise(_toPaise(e.freightAmount), _toPaise(e.haltingAmount));
        pendingBillsPaise = _addPaise(pendingBillsPaise, pendPaise);
        var pCompName = companyMap[e.companyId] || e.companyId || 'Other';
        if (!pendingCompanyPaiseMap[pCompName]) {
          pendingCompanyPaiseMap[pCompName] = { count: 0, amountPaise: 0 };
        }
        pendingCompanyPaiseMap[pCompName].count += 1;
        pendingCompanyPaiseMap[pCompName].amountPaise = _addPaise(pendingCompanyPaiseMap[pCompName].amountPaise, pendPaise);
      }

      if (e.vendorId) {
        var vPayPaise = _addPaise(
          _addPaise(_toPaise(e.advanceAmount), _toPaise(e.extraAdvance)),
          _addPaise(_toPaise(e.dieselAmount), _addPaise(_toPaise(e.haltingAmount), _toPaise(e.bonus)))
        );
        vendorPayablePaiseByVendor[e.vendorId] = _addPaise(vendorPayablePaiseByVendor[e.vendorId] || 0, vPayPaise);
      }

      var enqDay = formatDateISO(e.createdAt || e.date);
      if (enqDay) {
        if (!allDailyData[enqDay]) {
          allDailyData[enqDay] = { date: enqDay, _revPaise: 0, billsCount: 0, trips: 0 };
        }
        allDailyData[enqDay].trips += 1;
      }
    }

    // Single pass over bills
    var todaysProcessedBillsCount = 0;
    var todaysRevenuePaise = 0;
    var companyBillingPaiseChart = {};
    var companyProcessedCounts = {};
    var processedBills = [];

    for (var bi = 0; bi < bills.length; bi++) {
      var b = bills[bi];
      if (b.status === 'PROCESSED') {
        processedBills.push(b);
        var bTotalPaise = _toPaise(b.totalAmount);
        var procIso = formatDateISO(b.processedAt || b.billingDate);
        if (procIso === todayStr) {
          todaysProcessedBillsCount++;
          todaysRevenuePaise = _addPaise(todaysRevenuePaise, bTotalPaise);
        }

        var cName = companyMap[b.companyId] || b.companyId || 'Other';
        companyBillingPaiseChart[cName] = _addPaise(companyBillingPaiseChart[cName] || 0, bTotalPaise);
        companyProcessedCounts[cName] = (companyProcessedCounts[cName] || 0) + 1;

        var billDs = formatDateISO(b.billingDate || b.processedAt || b.createdAt);
        if (billDs) {
          if (dailyTrendMap[billDs]) {
            dailyTrendMap[billDs]._revPaise = _addPaise(dailyTrendMap[billDs]._revPaise, bTotalPaise);
            dailyTrendMap[billDs].billsCount += 1;
          }
          if (!allDailyData[billDs]) {
            allDailyData[billDs] = { date: billDs, _revPaise: 0, billsCount: 0, trips: 0 };
          }
          allDailyData[billDs]._revPaise = _addPaise(allDailyData[billDs]._revPaise, bTotalPaise);
          allDailyData[billDs].billsCount += 1;
        }
      }
    }

    // Expenses (integer paise)
    var todaysExpensesPaise = 0;
    var totalLoadingPaise = 0;
    for (var li = 0; li < loadingExps.length; li++) {
      var lx = loadingExps[li];
      var lPaise = _toPaise(lx.amount);
      totalLoadingPaise = _addPaise(totalLoadingPaise, lPaise);
      if (formatDateISO(lx.expenseDate || lx.createdAt) === todayStr) {
        todaysExpensesPaise = _addPaise(todaysExpensesPaise, lPaise);
      }
    }

    var totalGeneralPaise = 0;
    for (var gi = 0; gi < generalExps.length; gi++) {
      var gx = generalExps[gi];
      var gPaise = _toPaise(gx.amount);
      totalGeneralPaise = _addPaise(totalGeneralPaise, gPaise);
      if (formatDateISO(gx.expenseDate || gx.createdAt) === todayStr) {
        todaysExpensesPaise = _addPaise(todaysExpensesPaise, gPaise);
      }
    }

    // Vendor pending (O(vendors + vendorPayments))
    var vendorPaidPaiseMap = {};
    for (var vpi = 0; vpi < vendorPayments.length; vpi++) {
      var vp = vendorPayments[vpi];
      var vid = vp.vendorId;
      vendorPaidPaiseMap[vid] = _addPaise(vendorPaidPaiseMap[vid] || 0, _toPaise(vp.amount));
    }

    var totalVendorPendingPaise = 0;
    var totalVendorCreditPaise = 0;
    var netVendorBalancePaise = 0;
    for (var vi = 0; vi < vendors.length; vi++) {
      var vId = vendors[vi].id;
      var payableP = vendorPayablePaiseByVendor[vId] || 0;
      var paidP = vendorPaidPaiseMap[vId] || 0;
      var pendP = _subPaise(payableP, paidP);
      netVendorBalancePaise = _addPaise(netVendorBalancePaise, pendP);
      if (pendP > 0) {
        totalVendorPendingPaise = _addPaise(totalVendorPendingPaise, pendP);
      } else if (pendP < 0) {
        totalVendorCreditPaise = _addPaise(totalVendorCreditPaise, pendP);
      }
    }

    var currentFY = FinancialYearModule.getFinancialYear(new Date());

    var chartItems = Object.keys(companyBillingPaiseChart).map(function (cName) {
      return {
        companyName: cName,
        totalBilling: _toRupees(companyBillingPaiseChart[cName]),
        billsCount: companyProcessedCounts[cName] || 0
      };
    });

    var pendingBillsCompanyChart = Object.keys(pendingCompanyPaiseMap).map(function (cName) {
      return {
        companyName: cName,
        count: pendingCompanyPaiseMap[cName].count,
        amount: _toRupees(pendingCompanyPaiseMap[cName].amountPaise)
      };
    });

    var totalLoadingAmount = _toRupees(totalLoadingPaise);
    var totalGeneralAmount = _toRupees(totalGeneralPaise);

    var expensesComparison = [
      { type: 'Loading Expenses', amount: totalLoadingAmount, count: loadingExps.length },
      { type: 'General Expenses', amount: totalGeneralAmount, count: generalExps.length }
    ];

    var dailyRevenueChart = Object.keys(dailyTrendMap).sort().map(function (k) {
      var item = dailyTrendMap[k];
      return {
        date: item.date,
        displayDate: item.displayDate,
        revenue: _toRupees(item._revPaise),
        billsCount: item.billsCount,
        trips: item.trips
      };
    });

    var allDailyFormatted = {};
    Object.keys(allDailyData).forEach(function (k) {
      var dItem = allDailyData[k];
      allDailyFormatted[k] = {
        date: dItem.date,
        revenue: _toRupees(dItem._revPaise),
        billsCount: dItem.billsCount,
        trips: dItem.trips
      };
    });

    processedBills.sort(function (a, b) {
      return (b.processedAt || b.createdAt || '').localeCompare(a.processedAt || a.createdAt || '');
    });
    var recentBills = processedBills.slice(0, 10).map(function (b) {
      return {
        id: b.id,
        billNumber: b.billNumber,
        companyName: companyMap[b.companyId] || b.companyId,
        clientName: clientMap[b.clientId] || b.clientId,
        totalAmount: _toRupees(_toPaise(b.totalAmount)),
        billingDate: b.billingDate
      };
    });

    var sortedEnquiries = enquiries.slice().sort(function (a, b) {
      return (b.createdAt || b.date || '').localeCompare(a.createdAt || a.date || '');
    });
    var topRecentEnquiries = sortedEnquiries.slice(0, 20);
    var vehicleMap = {};
    var needsVehicleLookup = topRecentEnquiries.some(function (e) {
      return !(e.vehicleNumber || e.vehicleNo) && Boolean(e.vehicleId);
    });
    if (needsVehicleLookup) {
      var vehicleRows = readSelectiveColumns('vehicles', ['id', 'vehicleNumber'], perf, true);
      for (var vi = 0; vi < vehicleRows.length; vi++) {
        if (vehicleRows[vi].id && vehicleRows[vi].vehicleNumber) {
          vehicleMap[vehicleRows[vi].id] = vehicleRows[vi].vehicleNumber;
        }
      }
    }
    var recentEnquiries = topRecentEnquiries.map(function (e) {
      return {
        id: e.id,
        enquiryNumber: e.enquiryNumber || e.id,
        transactionNumber: e.transactionNumber || e.transactionNo || '',
        companyName: companyMap[e.companyId] || e.companyId,
        clientName: clientMap[e.clientId] || e.clientId,
        date: e.date || e.createdAt,
        loadingType: e.loadingType || 'Import',
        vehicleNumber: e.vehicleNumber || e.vehicleNo || vehicleMap[e.vehicleId] || '',
        stage: e.stage || 'BOOKED',
        freightAmount: _toRupees(_toPaise(e.freightAmount))
      };
    });

    perf.durationMs = Date.now() - startMs;

    var summary = {
      computedAt: new Date().toISOString(),
      consistencyNote: 'Live sequential read from authoritative Master sheets (non-atomic cross-sheet snapshot).',
      todaysTrips: todaysTripsCount,
      todaysEnquiries: todaysEnquiriesCount,
      pendingBillsCount: unbilledCompleted.length,
      pendingBillsAmount: _toRupees(pendingBillsPaise),
      processedBillsTodayCount: todaysProcessedBillsCount,
      todaysRevenue: _toRupees(todaysRevenuePaise),
      todaysExpenses: _toRupees(todaysExpensesPaise),
      pendingVendorPayments: _toRupees(totalVendorPendingPaise),
      vendorOverpaidCredit: _toRupees(totalVendorCreditPaise),
      netVendorBalance: _toRupees(netVendorBalancePaise),
      currentFinancialYear: currentFY,
      companyBillingChart: chartItems,
      pendingBillsCompanyChart: pendingBillsCompanyChart,
      expensesComparison: expensesComparison,
      totalLoadingAmount: totalLoadingAmount,
      totalGeneralAmount: totalGeneralAmount,
      dailyRevenueChart: dailyRevenueChart,
      allDailyTrend: allDailyFormatted,
      recentBills: recentBills,
      recentEnquiries: recentEnquiries,
      vehicleAlerts: (typeof MasterDataModule !== 'undefined' && MasterDataModule.getVehicleExpiryAlerts)
        ? MasterDataModule.getVehicleExpiryAlerts()
        : []
    };

    _writeSummaryCache(todayStr, summary);

    if (payload && payload.includeMetrics) {
      summary._perf = Object.assign({ cacheHit: false }, perf);
    }

    return summary;
  }

  return {
    readSelectiveColumns: readSelectiveColumns,
    getDashboardSummary: getDashboardSummary,
    invalidateSummaryCache: invalidateSummaryCache
  };
})();

if (typeof module !== 'undefined') {
  module.exports = DashboardModule;
}
