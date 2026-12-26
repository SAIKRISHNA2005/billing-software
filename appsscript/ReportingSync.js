/**
 * Transport & Logistics Management System (TMS)
 * Live Reporting & Synchronization System (Phase 9: Header-Based & Retry-Safe)
 * Workbooks:
 * 1. Daily Report (Header-mapped, stable _enquiryId matching)
 * 2. Client-Wise Report (Dynamic sheet per CLIENT, header-mapped, stable _enquiryId matching)
 * 3. Processed Bills (Header-mapped, stable _billId matching)
 */

var ReportingSyncModule = (function () {
  var DAILY_HEADERS = [
    'Creation Date',
    'Booking Date',
    'Company Name',
    'Type',
    'Client Name',
    'Billing Number',
    'Booking Number',
    'Feet',
    'Container Number',
    'Seal Number',
    'Vehicle Number',
    'Driver Number',
    'Diesel',
    'Advance',
    'Company In',
    'Company Out',
    'Print In',
    'Print Out',
    'Port In',
    'Port Out',
    'Movement Status',
    'Shipping Status',
    'Comments',
    '_enquiryId'
  ];

  var PROCESSED_BILLS_HEADERS = [
    'Bill Number',
    'Company Name',
    'Client Name',
    'Billing Date',
    'Financial Year',
    'Subtotal',
    'Tax Amount',
    'Total Amount',
    'Paid Amount',
    'Outstanding Amount',
    'Status',
    'Processed At',
    '_billId'
  ];

  function _schemaError(msg) {
    var err = new Error('SCHEMA_VALIDATION_ERROR: ' + msg);
    err.code = 'SCHEMA_VALIDATION_ERROR';
    return err;
  }

  function _duplicateIdError(msg) {
    var err = new Error('AMBIGUOUS_DUPLICATE_ID: ' + msg);
    err.code = 'AMBIGUOUS_DUPLICATE_ID';
    return err;
  }

  function _toSafeRupees(val) {
    if (typeof FinanceUtils !== 'undefined' && FinanceUtils.parseOptionalStoredToPaise) {
      return FinanceUtils.paiseToRupeesNumber(FinanceUtils.parseOptionalStoredToPaise(val, { allowNegative: false }));
    }
    return Number(val) || 0;
  }

  /**
   * Cleans name for use as a valid Excel/Google Sheet tab name
   */
  function sanitizeSheetName(name) {
    if (!name || typeof name !== 'string') return 'General';
    var clean = name.replace(/[\\/?*\[\]:']/g, ' ').replace(/\s+/g, ' ').trim();
    if (clean.length > 30) clean = clean.substring(0, 30).trim();
    return clean || 'General';
  }

  function safeDateStr(val) {
    if (!val) return '';
    if (val instanceof Date) {
      var y = val.getFullYear();
      var m = ('0' + (val.getMonth() + 1)).slice(-2);
      var d = ('0' + val.getDate()).slice(-2);
      return y + '-' + m + '-' + d;
    }
    var str = String(val);
    if (str.indexOf('T') !== -1) return str.substring(0, 10);
    return str.length > 10 ? str.substring(0, 10) : str;
  }

  var _cachedExternalSS = {};

  var PRODUCTION_SCRIPT_ID = '1loTjhVuqP4DFJrChavoZWzfGj57sjZRneDGuzeLMBwo7BItcHV2bcBLs';

  function getSpreadsheet(propName, payloadId) {
    var id = (payloadId || '').trim();
    if (!id) {
      id = (PropertiesService.getScriptProperties().getProperty(propName) || '').trim();
    }
    if (!id) {
      // Fail-closed isolation: NEVER fall back to Production report workbooks outside Production.
      var runningScriptId = '';
      try {
        if (typeof ScriptApp !== 'undefined' && typeof ScriptApp.getScriptId === 'function') {
          runningScriptId = String(ScriptApp.getScriptId() || '').trim();
        }
      } catch (sidErr) {
        console.warn('[ReportingSync] Unable to inspect running Script ID:', sidErr && sidErr.message ? sidErr.message : sidErr);
      }
      if (runningScriptId === PRODUCTION_SCRIPT_ID) {
        if (propName === 'DAILY_REPORT_SPREADSHEET_ID') id = '1nNV4hNa6C9AV929jrWP3uT_0wXXH4Cl-ESJ1LpZ6Jio';
        if (propName === 'COMPANY_REPORT_SPREADSHEET_ID') id = '1yTJ8wkzCP0zkYfwtBh0xChEfL7GKk5jOGzl2UmPYYHk';
        if (propName === 'PROCESSED_BILLS_SPREADSHEET_ID') id = '1ZhoTFFOARxJiTtnEKyuljFmgTmMWXdxTkVCkuBsH1Ug';
        if (id) {
          console.warn('[ReportingSync] Script Property ' + propName + ' is unset in Production; using pinned Production workbook fallback.');
        }
      }
    }
    if (!id) {
      var cfgErr = new Error('REPORTING_CONFIG_MISSING: Spreadsheet ID for ' + propName + ' is not configured for this environment.');
      cfgErr.code = 'CONFIG_MISSING';
      throw cfgErr;
    }
    if (_cachedExternalSS[id]) {
      return _cachedExternalSS[id];
    }
    var ss = SpreadsheetApp.openById(id);
    _cachedExternalSS[id] = ss;
    return ss;
  }

  function applyHeaderStyles(sheet, headers) {
    var range = sheet.getRange(1, 1, 1, headers.length);
    range.setValues([headers]);
    range.setBackground('#1F4E78');
    range.setFontColor('#FFFFFF');
    range.setFontWeight('bold');
    range.setHorizontalAlignment('center');
    sheet.setFrozenRows(1);
    try {
      sheet.hideColumns(headers.length);
    } catch (e) {
      console.warn('[ReportingSync] Could not hide metadata column on "' + sheet.getName() + '":', e && e.message ? e.message : e);
    }
  }

  /**
   * Builds a 1-indexed header-to-column map and rejects duplicate headers.
   */
  function buildHeaderMap(sheet) {
    var lastCol = sheet.getLastColumn();
    if (lastCol < 1 || sheet.getLastRow() < 1) {
      throw _schemaError('Sheet "' + sheet.getName() + '" has no header row.');
    }
    var rawHeaders = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
    var colByName = {};
    var duplicates = [];
    var headers = [];
    for (var c = 0; c < rawHeaders.length; c++) {
      var h = String(rawHeaders[c] === null || rawHeaders[c] === undefined ? '' : rawHeaders[c]).trim();
      headers.push(h);
      if (!h) continue;
      if (colByName[h]) {
        if (duplicates.indexOf(h) === -1) duplicates.push(h);
      } else {
        colByName[h] = c + 1; // 1-indexed
      }
    }
    if (duplicates.length > 0) {
      throw _schemaError('Duplicate header(s) in "' + sheet.getName() + '": ' + duplicates.join(', '));
    }
    return {
      headers: headers,
      colByName: colByName,
      totalCols: lastCol
    };
  }

  function validateRequiredHeaders(headerMap, requiredHeaders, sheetName) {
    var missing = [];
    for (var i = 0; i < requiredHeaders.length; i++) {
      if (!headerMap.colByName[requiredHeaders[i]]) {
        missing.push(requiredHeaders[i]);
      }
    }
    if (missing.length > 0) {
      throw _schemaError('Missing required header(s) in "' + sheetName + '": ' + missing.join(', '));
    }
  }

  function buildDailyFieldMap(r) {
    return {
      'Creation Date': r.creationDate || '',
      'Booking Date': r.bookingDate || '',
      'Company Name': r.companyName || '',
      'Type': r.loadingType || r.type || 'Import',
      'Client Name': r.clientName || '',
      'Billing Number': r.billingNumber || '-',
      'Booking Number': r.bookingNumber || r.transactionNo || r.id || '',
      'Feet': r.feet || '40 FT',
      'Container Number': r.containerNumber || '',
      'Seal Number': r.sealNumber || '-',
      'Vehicle Number': r.vehicleNumber || '',
      'Driver Number': r.driverNumber || '-',
      'Diesel': _toSafeRupees(r.diesel),
      'Advance': _toSafeRupees(r.advance),
      'Company In': r.companyIn || '',
      'Company Out': r.companyOut || '',
      'Print In': r.printIn || '',
      'Print Out': r.printOut || '',
      'Port In': r.portIn || '',
      'Port Out': r.portOut || '',
      'Movement Status': r.movementStatus || 'NOT_MOVED',
      'Shipping Status': r.shippingStatus || 'PENDING',
      'Comments': r.comments || '',
      '_enquiryId': String(r.id || r.enquiryId || '')
    };
  }

  function _assertValidReportEnquiryId(enquiryId) {
    var trimmed = String(enquiryId || '').trim();
    if (!trimmed) {
      var mErr = new Error('VALIDATION_ERROR: Missing enquiryId for report sync.');
      mErr.code = 'VALIDATION_ERROR';
      throw mErr;
    }
    if (/^MOV-/i.test(trimmed)) {
      var movErr = new Error('VALIDATION_ERROR: Movement ID "' + trimmed + '" cannot be written as _enquiryId in report workbooks (F-17 guard).');
      movErr.code = 'VALIDATION_ERROR';
      throw movErr;
    }
    return trimmed;
  }

  function buildBillFieldMap(b) {
    var subtotalVal;
    var taxVal;
    var totalVal;
    var paidVal;
    var outVal;
    if (typeof FinanceUtils !== 'undefined' && typeof FinanceUtils.computeBillTotals === 'function') {
      var ct = FinanceUtils.computeBillTotals({
        subtotal: b.subtotal,
        taxAmount: b.taxAmount,
        totalAmount: b.totalAmount,
        paidAmount: b.paidAmount,
      });
      subtotalVal = ct.subtotal;
      taxVal = ct.taxAmount;
      totalVal = ct.totalAmount;
      paidVal = ct.paidAmount;
      outVal = (b.outstandingAmount !== undefined && b.outstandingAmount !== null && b.outstandingAmount !== '' && Number(b.outstandingAmount) >= 0 && Number(b.totalAmount || 0) === ct.totalAmount)
        ? (Number(b.outstandingAmount) === 0 && ct.outstandingAmount > 0 ? ct.outstandingAmount : _toSafeRupees(b.outstandingAmount))
        : ct.outstandingAmount;
    } else {
      totalVal = _toSafeRupees(b.totalAmount);
      taxVal = _toSafeRupees(b.taxAmount);
      subtotalVal = _toSafeRupees(b.subtotal) > 0 ? _toSafeRupees(b.subtotal) : Math.max(0, totalVal - taxVal);
      paidVal = _toSafeRupees(b.paidAmount);
      outVal = Math.max(0, totalVal - paidVal);
    }
    return {
      'Bill Number': b.billNumber || b.id || '',
      'Company Name': b.companyName || '',
      'Client Name': b.clientName || '',
      'Billing Date': safeDateStr(b.billingDate),
      'Financial Year': b.financialYear || '',
      'Subtotal': subtotalVal,
      'Tax Amount': taxVal,
      'Total Amount': totalVal,
      'Paid Amount': paidVal,
      'Outstanding Amount': outVal,
      'Status': b.status || 'PROCESSED',
      'Processed At': safeDateStr(b.processedAt || b.createdAt),
      '_billId': String(b.id || b.billId || '')
    };
  }

  function formatRowData(r) {
    var map = buildDailyFieldMap(r);
    return DAILY_HEADERS.map(function (h) { return map[h]; });
  }

  function formatBillRowData(b) {
    var map = buildBillFieldMap(b);
    return PROCESSED_BILLS_HEADERS.map(function (h) { return map[h]; });
  }

  function _findMatchingRows(sheet, colIndex, matchValue) {
    var lastRow = sheet.getLastRow();
    var matches = [];
    if (lastRow <= 1) return matches;
    var values = sheet.getRange(2, colIndex, lastRow - 1, 1).getValues();
    var target = String(matchValue);
    for (var i = 0; i < values.length; i++) {
      if (String(values[i][0]) === target) {
        matches.push(i + 2);
      }
    }
    return matches;
  }

  function _upsertByHeader(sheet, headerMap, idHeader, idValue, fieldMap) {
    var idCol = headerMap.colByName[idHeader];
    var matches = _findMatchingRows(sheet, idCol, idValue);
    if (matches.length > 1) {
      throw _duplicateIdError(
        'Multiple rows (' + matches.length + ') found for ' + idHeader + '=' + idValue + ' in "' + sheet.getName() + '".'
      );
    }

    var rowIndex;
    var rowArray;
    var action;
    if (matches.length === 1) {
      rowIndex = matches[0];
      rowArray = sheet.getRange(rowIndex, 1, 1, headerMap.totalCols).getValues()[0];
      action = 'UPDATED';
    } else {
      rowIndex = sheet.getLastRow() + 1;
      rowArray = [];
      for (var k = 0; k < headerMap.totalCols; k++) rowArray.push('');
      action = 'INSERTED';
    }

    var keys = Object.keys(fieldMap);
    for (var i = 0; i < keys.length; i++) {
      var hName = keys[i];
      var col1Based = headerMap.colByName[hName];
      if (col1Based) {
        rowArray[col1Based - 1] = fieldMap[hName];
      }
    }

    sheet.getRange(rowIndex, 1, 1, headerMap.totalCols).setValues([rowArray]);
    if (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.flush) SpreadsheetApp.flush();
    return action;
  }

  function _deleteByHeader(sheet, headerMap, idHeader, idValue) {
    var idCol = headerMap.colByName[idHeader];
    var matches = _findMatchingRows(sheet, idCol, idValue);
    if (matches.length > 1) {
      throw _duplicateIdError(
        'Multiple rows (' + matches.length + ') found for ' + idHeader + '=' + idValue + ' in "' + sheet.getName() + '".'
      );
    }
    if (matches.length === 1) {
      sheet.deleteRow(matches[0]);
      if (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.flush) SpreadsheetApp.flush();
      return 'DELETED';
    }
    return 'NOT_FOUND';
  }

  function _withLockAndOptionalIdempotency(opName, payload, fn) {
    if (payload && payload.idempotencyKey) {
      if (typeof IdempotencyModule === 'undefined' || !IdempotencyModule.executeWithIdempotency) {
        throw new Error('IDEMPOTENCY_UNAVAILABLE: IdempotencyModule is required when idempotencyKey is provided.');
      }
      return IdempotencyModule.executeWithIdempotency({
        action: 'reporting.' + opName,
        actorId: payload.actorId || 'SYSTEM',
        idempotencyKey: payload.idempotencyKey,
        payload: payload,
        targetSheet: null,
        executeFn: function () {
          return fn();
        }
      });
    }
    if (typeof SheetRepo !== 'undefined' && SheetRepo.withScriptLock) {
      return SheetRepo.withScriptLock('reporting:' + opName, fn);
    }
    return fn();
  }

  /**
   * WORKBOOK 1: Upsert Daily Report Row (header-based, duplicate-safe)
   */
  function syncDailyRow(payload) {
    payload = payload || {};
    var enquiryId = _assertValidReportEnquiryId(payload.id || payload.enquiryId);

    return _withLockAndOptionalIdempotency('syncDailyRow', payload, function () {
      var ss = getSpreadsheet('DAILY_REPORT_SPREADSHEET_ID', payload.dailySpreadsheetId);
      var sheet = ss.getSheetByName('Daily Report');
      if (!sheet) {
        sheet = ss.insertSheet('Daily Report', 0);
      }
      if (sheet.getLastRow() === 0) {
        applyHeaderStyles(sheet, DAILY_HEADERS);
      }

      var headerMap = buildHeaderMap(sheet);
      validateRequiredHeaders(headerMap, DAILY_HEADERS, sheet.getName());
      var fieldMap = buildDailyFieldMap(payload);
      var action = _upsertByHeader(sheet, headerMap, '_enquiryId', enquiryId, fieldMap);
      return { success: true, action: action, enquiryId: enquiryId };
    });
  }

  /**
   * WORKBOOK 1: Delete Daily Report Row (header-based, duplicate-safe)
   */
  function deleteDailyRow(payload) {
    payload = payload || {};
    var enquiryId = payload.id || payload.enquiryId;
    if (!enquiryId) throw new Error('Missing enquiryId for Daily Report delete');

    return _withLockAndOptionalIdempotency('deleteDailyRow', payload, function () {
      var ss = getSpreadsheet('DAILY_REPORT_SPREADSHEET_ID', payload.dailySpreadsheetId);
      var sheet = ss.getSheetByName('Daily Report');
      if (!sheet || sheet.getLastRow() <= 1) return { success: true, action: 'NOOP' };

      var headerMap = buildHeaderMap(sheet);
      validateRequiredHeaders(headerMap, ['_enquiryId'], sheet.getName());
      var action = _deleteByHeader(sheet, headerMap, '_enquiryId', enquiryId);
      return { success: true, action: action, enquiryId: enquiryId };
    });
  }

  /**
   * WORKBOOK 2: Ensure Client Sheet Exists
   */
  function ensureClientSheet(ss, clientName) {
    var sheetName = sanitizeSheetName(clientName);
    var sheet = ss.getSheetByName(sheetName);
    if (!sheet) {
      sheet = ss.insertSheet(sheetName);
      applyHeaderStyles(sheet, DAILY_HEADERS);
    } else if (sheet.getLastRow() === 0) {
      applyHeaderStyles(sheet, DAILY_HEADERS);
    }
    return sheet;
  }

  /**
   * WORKBOOK 2: Upsert Client-Wise Row (header-based, duplicate-safe)
   */
  function syncClientRow(payload) {
    payload = payload || {};
    var enquiryId = _assertValidReportEnquiryId(payload.id || payload.enquiryId);

    return _withLockAndOptionalIdempotency('syncClientRow', payload, function () {
      var ss = getSpreadsheet('COMPANY_REPORT_SPREADSHEET_ID', payload.companySpreadsheetId || payload.clientSpreadsheetId);
      var targetClientName = payload.clientName || 'General';
      var sheet = ensureClientSheet(ss, targetClientName);

      var headerMap = buildHeaderMap(sheet);
      validateRequiredHeaders(headerMap, DAILY_HEADERS, sheet.getName());

      if (payload.oldClientName && sanitizeSheetName(payload.oldClientName) !== sanitizeSheetName(targetClientName)) {
        var oldSheet = ss.getSheetByName(sanitizeSheetName(payload.oldClientName));
        if (oldSheet && oldSheet.getLastRow() > 1) {
          var oldHeaderMap = buildHeaderMap(oldSheet);
          if (oldHeaderMap.colByName['_enquiryId']) {
            _deleteByHeader(oldSheet, oldHeaderMap, '_enquiryId', enquiryId);
          }
        }
      }

      var fieldMap = buildDailyFieldMap(payload);
      var action = _upsertByHeader(sheet, headerMap, '_enquiryId', enquiryId, fieldMap);
      return {
        success: true,
        action: action,
        client: sanitizeSheetName(targetClientName),
        enquiryId: enquiryId
      };
    });
  }

  /**
   * WORKBOOK 2: Delete Client-Wise Row (header-based, duplicate-safe)
   */
  function deleteClientRow(payload) {
    payload = payload || {};
    var targetClientName = payload.clientName;
    var enquiryId = payload.id || payload.enquiryId;
    if (!enquiryId) throw new Error('Missing enquiryId for Client Report delete');

    return _withLockAndOptionalIdempotency('deleteClientRow', payload, function () {
      var ss = getSpreadsheet('COMPANY_REPORT_SPREADSHEET_ID', payload.companySpreadsheetId || payload.clientSpreadsheetId);
      var sheetsToSearch = [];
      if (targetClientName) {
        var s = ss.getSheetByName(sanitizeSheetName(targetClientName));
        if (s) sheetsToSearch.push(s);
      } else {
        sheetsToSearch = ss.getSheets();
      }

      for (var sIdx = 0; sIdx < sheetsToSearch.length; sIdx++) {
        var sh = sheetsToSearch[sIdx];
        if (sh.getLastRow() > 1) {
          var headerMap = buildHeaderMap(sh);
          if (!headerMap.colByName['_enquiryId']) continue;
          var action = _deleteByHeader(sh, headerMap, '_enquiryId', enquiryId);
          if (action === 'DELETED') {
            return { success: true, action: 'DELETED', client: sh.getName(), enquiryId: enquiryId };
          }
        }
      }
      return { success: true, action: 'NOT_FOUND' };
    });
  }

  /**
   * WORKBOOK 3: Upsert Processed Bill Row (header-based, _billId primary, duplicate-safe)
   */
  function syncBillRow(payload) {
    payload = payload || {};
    var billId = payload.id || payload.billId;
    var billNumber = payload.billNumber;
    if (!billId && !billNumber) throw new Error('Missing billId / billNumber for Processed Bills sync');

    return _withLockAndOptionalIdempotency('syncBillRow', payload, function () {
      var ss = getSpreadsheet('PROCESSED_BILLS_SPREADSHEET_ID', payload.processedBillsSpreadsheetId);
      var sheet = ss.getSheetByName('Processed Bills');
      if (!sheet) {
        sheet = ss.insertSheet('Processed Bills', 0);
      }
      if (sheet.getLastRow() === 0) {
        applyHeaderStyles(sheet, PROCESSED_BILLS_HEADERS);
      }

      var headerMap = buildHeaderMap(sheet);
      validateRequiredHeaders(headerMap, PROCESSED_BILLS_HEADERS, sheet.getName());
      var fieldMap = buildBillFieldMap(payload);

      var action;
      if (billId) {
        action = _upsertByHeader(sheet, headerMap, '_billId', billId, fieldMap);
      } else {
        action = _upsertByHeader(sheet, headerMap, 'Bill Number', billNumber, fieldMap);
      }

      return {
        success: true,
        action: action,
        billNumber: billNumber,
        billId: billId
      };
    });
  }

  /**
   * WORKBOOK 3: Delete Processed Bill Row (header-based, duplicate-safe)
   */
  function deleteBillRow(payload) {
    payload = payload || {};
    var billId = payload.id || payload.billId;
    var billNumber = payload.billNumber;
    if (!billId && !billNumber) throw new Error('Missing billId / billNumber for Processed Bills delete');

    return _withLockAndOptionalIdempotency('deleteBillRow', payload, function () {
      var ss = getSpreadsheet('PROCESSED_BILLS_SPREADSHEET_ID', payload.processedBillsSpreadsheetId);
      var sheet = ss.getSheetByName('Processed Bills');
      if (!sheet || sheet.getLastRow() <= 1) return { success: true, action: 'NOOP' };

      var headerMap = buildHeaderMap(sheet);
      validateRequiredHeaders(headerMap, ['_billId', 'Bill Number'], sheet.getName());

      var action = billId
        ? _deleteByHeader(sheet, headerMap, '_billId', billId)
        : _deleteByHeader(sheet, headerMap, 'Bill Number', billNumber);
      if (action === 'NOT_FOUND' && billId && billNumber) {
        action = _deleteByHeader(sheet, headerMap, 'Bill Number', billNumber);
      }
      return { success: true, action: action, billNumber: billNumber, billId: billId };
    });
  }

  function _inspectSingleSheet(sheet, idHeader) {
    var lastRow = sheet.getLastRow();
    var lastCol = sheet.getLastColumn();
    var headers = lastCol > 0 && lastRow > 0 ? sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h || '').trim(); }) : [];
    var dataRows = Math.max(0, lastRow - 1);
    var duplicateIds = [];
    var seen = {};
    var missingIdRows = 0;

    if (idHeader && dataRows > 0) {
      var colIdx = headers.indexOf(idHeader);
      if (colIdx !== -1) {
        var vals = sheet.getRange(2, colIdx + 1, dataRows, 1).getValues();
        for (var i = 0; i < vals.length; i++) {
          var v = String(vals[i][0] || '').trim();
          if (!v) {
            missingIdRows++;
          } else if (seen[v]) {
            if (duplicateIds.indexOf(v) === -1) duplicateIds.push(v);
          } else {
            seen[v] = true;
          }
        }
      }
    }

    return {
      sheetName: sheet.getName(),
      headers: headers,
      dataRowCount: dataRows,
      missingIdRows: missingIdRows,
      duplicateIds: duplicateIds
    };
  }

  /**
   * Read-only schema & duplicate inspection across all reporting workbooks and Master sequences.
   */
  function inspectSchemas(payload) {
    payload = payload || {};
    var dailySS = getSpreadsheet('DAILY_REPORT_SPREADSHEET_ID', payload.dailySpreadsheetId);
    var clientSS = getSpreadsheet('COMPANY_REPORT_SPREADSHEET_ID', payload.companySpreadsheetId || payload.clientSpreadsheetId);
    var billsSS = getSpreadsheet('PROCESSED_BILLS_SPREADSHEET_ID', payload.processedBillsSpreadsheetId);

    var dailySheets = dailySS.getSheets().map(function (sh) { return _inspectSingleSheet(sh, '_enquiryId'); });
    var clientSheets = clientSS.getSheets().map(function (sh) { return _inspectSingleSheet(sh, '_enquiryId'); });
    var billsSheets = billsSS.getSheets().map(function (sh) { return _inspectSingleSheet(sh, '_billId'); });

    var sequences = typeof SheetRepo !== 'undefined' ? SheetRepo.getAllRows('number_sequences', true) : [];
    var masterEnquiries = typeof SheetRepo !== 'undefined' ? SheetRepo.getAllRows('enquiries', true) : [];
    var masterBills = typeof SheetRepo !== 'undefined' ? SheetRepo.getAllRows('bills', true) : [];

    var enqSeen = {};
    var enqDupIds = [];
    var sampleEnquiryIds = [];
    for (var i = 0; i < masterEnquiries.length; i++) {
      var eid = String(masterEnquiries[i].id || '').trim();
      if (eid) {
        if (sampleEnquiryIds.length < 5) sampleEnquiryIds.push(eid);
        if (enqSeen[eid] && enqDupIds.indexOf(eid) === -1) enqDupIds.push(eid);
        enqSeen[eid] = true;
      }
    }

    var sampleBillNumbers = [];
    for (var j = 0; j < masterBills.length; j++) {
      if (masterBills[j].billNumber && sampleBillNumbers.length < 5) {
        sampleBillNumbers.push({ id: masterBills[j].id, billNumber: masterBills[j].billNumber });
      }
    }

    return {
      dailyReport: { id: dailySS.getId(), name: dailySS.getName(), sheets: dailySheets },
      clientReport: { id: clientSS.getId(), name: clientSS.getName(), sheetCount: clientSheets.length, sheets: clientSheets },
      processedBills: { id: billsSS.getId(), name: billsSS.getName(), sheets: billsSheets },
      masterSummary: {
        enquiriesCount: masterEnquiries.length,
        enquiriesDuplicateIds: enqDupIds,
        sampleEnquiryIds: sampleEnquiryIds,
        billsCount: masterBills.length,
        sampleBillNumbers: sampleBillNumbers,
        sequences: sequences.map(function (s) { return { sequenceKey: s.sequenceKey, financialYear: s.financialYear, currentValue: s.currentValue }; })
      }
    };
  }

  /**
   * INITIAL FULL SYNC
   * Reads all master data and populates all 3 workbooks
   */
  function initialFullSync(payload) {
    payload = payload || {};

    var enquiries = SheetRepo.getAllRows('enquiries').filter(function (e) { return !e.deletedAt; });
    var movements = SheetRepo.getAllRows('movements').filter(function (m) { return !m.deletedAt; });
    var companies = SheetRepo.getAllRows('companies').filter(function (c) { return !c.deletedAt; });
    var clients = SheetRepo.getAllRows('clients').filter(function (c) { return !c.deletedAt; });
    var vehicles = SheetRepo.getAllRows('vehicles');
    var drivers = SheetRepo.getAllRows('drivers');
    var containers = SheetRepo.getAllRows('containers');
    var bills = SheetRepo.getAllRows('bills').filter(function (b) { return !b.deletedAt; });

    var companyMap = {};
    companies.forEach(function (c) { companyMap[c.id] = c.name; });
    var clientMap = {};
    clients.forEach(function (c) { clientMap[c.id] = c.name; });
    var vehicleMap = {};
    vehicles.forEach(function (v) { vehicleMap[v.id] = v.vehicleNumber; });
    var driverMap = {};
    drivers.forEach(function (d) { driverMap[d.id] = d.phone || d.name; });
    var containerMap = {};
    containers.forEach(function (c) { containerMap[c.id] = c; });
    var movMap = {};
    movements.forEach(function (m) { movMap[m.enquiryId] = m; });
    var billMap = {};
    bills.forEach(function (b) { billMap[b.id] = b.billNumber; });

    var mappedEnquiries = enquiries.map(function (e) {
      var mov = movMap[e.id] || {};
      var con = containerMap[e.containerId] || {};
      return {
        id: e.id,
        creationDate: safeDateStr(e.createdAt || e.date),
        bookingDate: safeDateStr(e.bookingDate || e.date || e.createdAt),
        companyName: companyMap[e.companyId] || e.companyId || 'General',
        loadingType: e.loadingType || 'Import',
        clientName: clientMap[e.clientId] || e.clientId || 'General Client',
        billingNumber: billMap[e.billId] || e.billNumber || e.billId || '-',
        bookingNumber: e.bookingNumber || e.transactionNo || e.transactionNumber || e.id || '',
        feet: e.containerSize || con.containerType || '40 FT',
        containerNumber: con.containerNumber || e.containerNo || e.containerNumber || '',
        sealNumber: e.sealNumber || '-',
        vehicleNumber: vehicleMap[e.vehicleId] || e.vehicleNo || e.vehicleNumber || '',
        driverNumber: driverMap[e.driverId] || e.driverPhone || e.driverInfo || '-',
        diesel: _toSafeRupees(e.dieselAmount),
        advance: _toSafeRupees(e.advanceAmount),
        companyIn: mov.companyInTime || '',
        companyOut: mov.companyOutTime || '',
        printIn: mov.printInTime || '',
        printOut: mov.printOutTime || '',
        portIn: mov.portInTime || '',
        portOut: mov.portOutTime || '',
        movementStatus: mov.movementStatus || 'NOT_MOVED',
        shippingStatus: mov.shippingStatus || 'PENDING',
        comments: e.comments || e.remarks || ''
      };
    });

    var dailySS = getSpreadsheet('DAILY_REPORT_SPREADSHEET_ID', payload.dailySpreadsheetId);
    var dailySheet = dailySS.getSheetByName('Daily Report');
    if (!dailySheet) dailySheet = dailySS.insertSheet('Daily Report', 0);
    dailySheet.clear();
    applyHeaderStyles(dailySheet, DAILY_HEADERS);
    if (mappedEnquiries.length > 0) {
      var dailyRows = mappedEnquiries.map(formatRowData);
      dailySheet.getRange(2, 1, dailyRows.length, DAILY_HEADERS.length).setValues(dailyRows);
    }

    var clientSS = getSpreadsheet('COMPANY_REPORT_SPREADSHEET_ID', payload.companySpreadsheetId || payload.clientSpreadsheetId);
    var tempSheet = clientSS.getSheetByName('__temp_init__');
    if (!tempSheet) tempSheet = clientSS.insertSheet('__temp_init__');

    var existingSheets = clientSS.getSheets();
    for (var es = 0; es < existingSheets.length; es++) {
      if (existingSheets[es].getName() !== '__temp_init__') {
        try {
          clientSS.deleteSheet(existingSheets[es]);
        } catch (delErr) {
          console.warn('[ReportingSync] Could not delete existing client sheet "' + existingSheets[es].getName() + '":', delErr && delErr.message ? delErr.message : delErr);
        }
      }
    }

    var clientGroups = {};
    clients.forEach(function (c) {
      var sName = sanitizeSheetName(c.name);
      clientGroups[sName] = [];
    });
    mappedEnquiries.forEach(function (r) {
      var sName = sanitizeSheetName(r.clientName);
      if (!clientGroups[sName]) clientGroups[sName] = [];
      clientGroups[sName].push(r);
    });

    if (Object.keys(clientGroups).length === 0) {
      clientGroups['General Client'] = [];
    }

    var createdClientSheets = [];
    Object.keys(clientGroups).forEach(function (sName) {
      var clSheet = clientSS.insertSheet(sName);
      applyHeaderStyles(clSheet, DAILY_HEADERS);
      var recs = clientGroups[sName];
      if (recs && recs.length > 0) {
        var clRows = recs.map(formatRowData);
        clSheet.getRange(2, 1, clRows.length, DAILY_HEADERS.length).setValues(clRows);
      }
      createdClientSheets.push(sName);
    });

    try {
      clientSS.deleteSheet(tempSheet);
    } catch (e) {
      console.warn('[ReportingSync] Could not delete temporary "__temp_init__" sheet:', e && e.message ? e.message : e);
    }

    var billsSS = getSpreadsheet('PROCESSED_BILLS_SPREADSHEET_ID', payload.processedBillsSpreadsheetId);
    var billsSheet = billsSS.getSheetByName('Processed Bills');
    if (!billsSheet) billsSheet = billsSS.insertSheet('Processed Bills', 0);
    billsSheet.clear();
    applyHeaderStyles(billsSheet, PROCESSED_BILLS_HEADERS);

    var processedBills = bills.filter(function (b) {
      return (b.status || '').toUpperCase() === 'PROCESSED';
    });

    var mappedBills = processedBills.map(function (b) {
      var tot = _toSafeRupees(b.totalAmount);
      var paid = _toSafeRupees(b.paidAmount);
      var sub = _toSafeRupees(b.subtotal);
      if (sub === 0) sub = tot;
      var out = b.outstandingAmount !== undefined && b.outstandingAmount !== ''
        ? _toSafeRupees(b.outstandingAmount)
        : b.pendingAmount !== undefined && b.pendingAmount !== ''
        ? _toSafeRupees(b.pendingAmount)
        : Math.max(0, tot - paid);

      return {
        id: b.id,
        billNumber: b.billNumber || b.id,
        companyName: companyMap[b.companyId] || b.companyName || b.companyId || '',
        clientName: clientMap[b.clientId] || b.clientName || b.clientId || '',
        billingDate: safeDateStr(b.billingDate),
        financialYear: b.financialYear || '',
        subtotal: sub,
        taxAmount: _toSafeRupees(b.taxAmount),
        totalAmount: tot,
        paidAmount: paid,
        outstandingAmount: out,
        status: 'PROCESSED',
        processedAt: safeDateStr(b.processedAt || b.createdAt)
      };
    });

    if (mappedBills.length > 0) {
      var billRows = mappedBills.map(formatBillRowData);
      billsSheet.getRange(2, 1, billRows.length, PROCESSED_BILLS_HEADERS.length).setValues(billRows);
    }

    try {
      var defaultBillSheet = billsSS.getSheetByName('Sheet1');
      if (defaultBillSheet && billsSS.getSheets().length > 1) {
        billsSS.deleteSheet(defaultBillSheet);
      }
    } catch (e) {
      console.warn('[ReportingSync] Could not remove default "Sheet1" from Processed Bills workbook:', e && e.message ? e.message : e);
    }

    return {
      success: true,
      data: {
        dailyRecordsCount: mappedEnquiries.length,
        clientSheetsCount: createdClientSheets.length,
        clientSheets: createdClientSheets,
        processedBillsCount: mappedBills.length
      },
      message: 'Initial full sync completed successfully: Workbook 2 is now Client-Wise'
    };
  }

  /**
   * Read-only cross-workbook financial & relationship integrity checker (Phase 2A Workstream L).
   * Never modifies any sheet or record.
   */
  function reconcileIntegrity(payload) {
    payload = payload || {};
    var issues = [];
    var enquiries = SheetRepo.getAllRows('enquiries', true);
    var activeEnqIds = {};
    var allEnqIds = {};
    enquiries.forEach(function (e) {
      allEnqIds[String(e.id)] = e;
      if (!e.deletedAt) activeEnqIds[String(e.id)] = e;
    });

    // 1. Master movements & loading_expenses relationship check
    var movements = SheetRepo.getAllRows('movements', true);
    var seenMovIds = {};
    movements.forEach(function (m) {
      var mid = String(m.id || '');
      if (mid && seenMovIds[mid]) {
        issues.push({ severity: 'CRITICAL', type: 'DUPLICATE_MOVEMENT_ID', entityId: mid, detail: 'Duplicate movement ID in Master movements sheet' });
      }
      seenMovIds[mid] = true;
      if (!m.deletedAt && (!m.enquiryId || !activeEnqIds[String(m.enquiryId)])) {
        issues.push({
          severity: allEnqIds[String(m.enquiryId)] ? 'WARNING' : 'CRITICAL',
          type: 'ORPHAN_MOVEMENT',
          entityId: mid,
          enquiryId: String(m.enquiryId || ''),
          detail: allEnqIds[String(m.enquiryId)] ? 'Active movement references soft-deleted enquiry' : 'Movement references missing enquiry',
        });
      }
    });

    var loadingExps = SheetRepo.getAllRows('loading_expenses', true);
    loadingExps.forEach(function (le) {
      if (!le.deletedAt && le.enquiryId && !allEnqIds[String(le.enquiryId)]) {
        issues.push({ severity: 'WARNING', type: 'ORPHAN_LOADING_EXPENSE', entityId: String(le.id), enquiryId: String(le.enquiryId), detail: 'Loading expense references missing enquiry' });
      }
    });

    // 2. Master bills vs bill_items vs bill_payments financial invariant check
    var bills = SheetRepo.getAllRows('bills', false);
    var items = SheetRepo.getAllRows('bill_items', false);
    var payments = SheetRepo.getAllRows('bill_payments', false);
    var billMap = {};
    bills.forEach(function (b) {
      billMap[String(b.id)] = b;
      if (typeof FinanceUtils !== 'undefined' && typeof FinanceUtils.validateBillInvariants === 'function') {
        var bItems = items.filter(function (it) { return String(it.billId) === String(b.id); });
        var bPays = payments.filter(function (p) { return String(p.billId) === String(b.id); });
        var inv = FinanceUtils.validateBillInvariants(b, bItems, bPays);
        if (!inv.valid) {
          issues.push({
            severity: 'CRITICAL',
            type: 'BILL_INVARIANT_MISMATCH',
            entityId: String(b.id),
            billNumber: String(b.billNumber || ''),
            mismatches: inv.mismatches,
          });
        }
        if (b.status === 'PROCESSED' && (b.outstandingAmount === undefined || b.outstandingAmount === '')) {
          issues.push({
            severity: 'WARNING',
            type: 'BLANK_OUTSTANDING_AMOUNT',
            entityId: String(b.id),
            billNumber: String(b.billNumber || ''),
            expected: inv.expected.outstandingAmount,
          });
        }
      }
    });

    // 3. Optional cross-workbook checks (only if report spreadsheets accessible/configured)
    try {
      var dailySS = getSpreadsheet('DAILY_REPORT_SPREADSHEET_ID', payload.dailySpreadsheetId);
      var dailySh = dailySS.getSheetByName('Daily Report');
      if (dailySh && dailySh.getLastRow() > 1) {
        var dMap = buildHeaderMap(dailySh);
        if (dMap.colByName['_enquiryId']) {
          var dIds = dailySh.getRange(2, dMap.colByName['_enquiryId'], dailySh.getLastRow() - 1, 1).getValues();
          var seenDaily = {};
          for (var di = 0; di < dIds.length; di++) {
            var did = String(dIds[di][0] || '').trim();
            var rowNum = di + 2;
            if (/^MOV-/i.test(did)) {
              issues.push({ severity: 'CRITICAL', type: 'DAILY_ORPHAN_MOV_ROW', entityId: did, row: rowNum, detail: 'Daily Report row keyed by MOV-* instead of ENQ-* (F-17 pattern)' });
            } else if (did && !activeEnqIds[did]) {
              issues.push({ severity: 'WARNING', type: 'DAILY_STALE_OR_ORPHAN_ROW', entityId: did, row: rowNum, detail: 'Daily Report row not active in Master enquiries' });
            }
            if (did && seenDaily[did]) {
              issues.push({ severity: 'CRITICAL', type: 'DAILY_DUPLICATE_ROW', entityId: did, row: rowNum });
            }
            seenDaily[did] = true;
          }
        }
      }
    } catch (dailyErr) {
      issues.push({ severity: 'WARNING', type: 'DAILY_CHECK_SKIPPED', detail: dailyErr && dailyErr.message ? dailyErr.message : String(dailyErr) });
    }

    try {
      var billsSS = getSpreadsheet('PROCESSED_BILLS_SPREADSHEET_ID', payload.processedBillsSpreadsheetId);
      var pbSh = billsSS.getSheetByName('Processed Bills');
      if (pbSh && pbSh.getLastRow() > 1) {
        var pMap = buildHeaderMap(pbSh);
        var pVals = pbSh.getRange(2, 1, pbSh.getLastRow() - 1, pMap.totalCols).getValues();
        for (var pi = 0; pi < pVals.length; pi++) {
          var rowArr = pVals[pi];
          var pbId = pMap.colByName['_billId'] ? String(rowArr[pMap.colByName['_billId'] - 1] || '').trim() : '';
          var mBill = billMap[pbId];
          if (!mBill) {
            issues.push({ severity: 'WARNING', type: 'PB_ORPHAN_ROW', entityId: pbId, row: pi + 2 });
            continue;
          }
          var pbSub = _toSafeRupees(pMap.colByName['Subtotal'] ? rowArr[pMap.colByName['Subtotal'] - 1] : 0);
          var pbTax = _toSafeRupees(pMap.colByName['Tax Amount'] ? rowArr[pMap.colByName['Tax Amount'] - 1] : 0);
          var pbTot = _toSafeRupees(pMap.colByName['Total Amount'] ? rowArr[pMap.colByName['Total Amount'] - 1] : 0);
          var pbOut = _toSafeRupees(pMap.colByName['Outstanding Amount'] ? rowArr[pMap.colByName['Outstanding Amount'] - 1] : 0);
          var mTot = _toSafeRupees(mBill.totalAmount);
          var mPaid = _toSafeRupees(mBill.paidAmount);
          var expOut = Math.max(0, mTot - mPaid);
          if (Math.abs(pbTot - mTot) > 0.01) {
            issues.push({ severity: 'CRITICAL', type: 'PB_TOTAL_DRIFT', entityId: pbId, billNumber: mBill.billNumber, expected: mTot, actual: pbTot, taxAmount: pbTax });
          }
          if (pbSub === 0 && mTot > 0) {
            issues.push({ severity: 'WARNING', type: 'PB_ZERO_SUBTOTAL', entityId: pbId, billNumber: mBill.billNumber, expected: mTot, actual: pbSub });
          }
          if (Math.abs(pbOut - expOut) > 0.01) {
            issues.push({ severity: 'WARNING', type: 'PB_OUTSTANDING_DRIFT', entityId: pbId, billNumber: mBill.billNumber, expected: expOut, actual: pbOut });
          }
        }
      }
    } catch (pbErr) {
      issues.push({ severity: 'WARNING', type: 'PB_CHECK_SKIPPED', detail: pbErr && pbErr.message ? pbErr.message : String(pbErr) });
    }

    var criticalCount = issues.filter(function (x) { return x.severity === 'CRITICAL'; }).length;
    var warningCount = issues.filter(function (x) { return x.severity === 'WARNING'; }).length;
    return {
      ok: criticalCount === 0,
      checkedAt: new Date().toISOString(),
      criticalCount: criticalCount,
      warningCount: warningCount,
      totalIssues: issues.length,
      issues: issues,
    };
  }

  return {
    DAILY_HEADERS: DAILY_HEADERS,
    PROCESSED_BILLS_HEADERS: PROCESSED_BILLS_HEADERS,
    buildHeaderMap: buildHeaderMap,
    validateRequiredHeaders: validateRequiredHeaders,
    inspectSchemas: inspectSchemas,
    reconcileIntegrity: reconcileIntegrity,
    syncDailyRow: syncDailyRow,
    deleteDailyRow: deleteDailyRow,
    syncClientRow: syncClientRow,
    deleteClientRow: deleteClientRow,
    syncCompanyRow: syncClientRow,
    deleteCompanyRow: deleteClientRow,
    ensureClientSheet: function (payload) {
      var ss = getSpreadsheet('COMPANY_REPORT_SPREADSHEET_ID', payload.companySpreadsheetId || payload.clientSpreadsheetId);
      ensureClientSheet(ss, payload.clientName || payload.companyName);
      return { success: true, sheetName: sanitizeSheetName(payload.clientName || payload.companyName) };
    },
    ensureCompanySheet: function (payload) {
      var ss = getSpreadsheet('COMPANY_REPORT_SPREADSHEET_ID', payload.companySpreadsheetId || payload.clientSpreadsheetId);
      ensureClientSheet(ss, payload.clientName || payload.companyName);
      return { success: true, sheetName: sanitizeSheetName(payload.clientName || payload.companyName) };
    },
    syncBillRow: syncBillRow,
    deleteBillRow: deleteBillRow,
    initialFullSync: initialFullSync
  };
})();
