/**
 * Phase 5: Persistent Operation Journal for Multi-Sheet Bill Creation Saga.
 * Uses strict schema whitelisting and fail-closed verification.
 */
var OperationJournalModule = (function () {
  var JOURNAL_SHEET = 'operation_journal';

  function getSpreadsheet() {
    var ssId = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
    if (!ssId) {
      var err = new Error('JOURNAL_UNAVAILABLE: SPREADSHEET_ID is not configured.');
      err.code = 'JOURNAL_UNAVAILABLE';
      throw err;
    }
    return SpreadsheetApp.openById(ssId);
  }

  function ensureAndVerifyJournal() {
    var expected = SHEET_SCHEMAS[JOURNAL_SHEET];
    if (!expected) {
      var schemaErr = new Error('JOURNAL_CORRUPT: Missing schema for operation_journal.');
      schemaErr.code = 'JOURNAL_CORRUPT';
      throw schemaErr;
    }

    var ss = getSpreadsheet();
    var sheet = ss.getSheetByName(JOURNAL_SHEET);
    if (!sheet) {
      sheet = ss.insertSheet(JOURNAL_SHEET);
      sheet.getRange(1, 1, 1, expected.length).setValues([expected]);
      sheet.setFrozenRows(1);
      sheet.getRange(1, 1, 1, expected.length).setFontWeight('bold').setBackground('#f3f4f6');
      SpreadsheetApp.flush();
    } else if (sheet.getLastRow() === 0) {
      sheet.getRange(1, 1, 1, expected.length).setValues([expected]);
      sheet.setFrozenRows(1);
      SpreadsheetApp.flush();
    }

    var lastCol = sheet.getLastColumn();
    if (lastCol < expected.length) {
      var colErr = new Error('JOURNAL_CORRUPT: operation_journal header count mismatch.');
      colErr.code = 'JOURNAL_CORRUPT';
      throw colErr;
    }

    var actual = sheet.getRange(1, 1, 1, expected.length).getValues()[0];
    for (var i = 0; i < expected.length; i++) {
      if (String(actual[i] || '').trim() !== expected[i]) {
        var hdrErr = new Error('JOURNAL_CORRUPT: operation_journal header mismatch at col ' + (i + 1));
        hdrErr.code = 'JOURNAL_CORRUPT';
        throw hdrErr;
      }
    }

    return { sheet: sheet, headers: expected };
  }

  function findByOperationId(sheet, headers, operationId) {
    var lastRow = sheet.getLastRow();
    if (lastRow < 2) return null;
    var pkIdx = headers.indexOf('operationId');
    var values = sheet.getRange(1, 1, lastRow, headers.length).getValues();
    for (var r = 1; r < values.length; r++) {
      if (String(values[r][pkIdx]) === String(operationId)) {
        var obj = { _rowNumber: r + 1 };
        for (var c = 0; c < headers.length; c++) {
          obj[headers[c]] = values[r][c];
        }
        return obj;
      }
    }
    return null;
  }

  function writeJournalRow(sheet, headers, rowNum, record) {
    var rowValues = headers.map(function (h) {
      return Object.prototype.hasOwnProperty.call(record, h) && record[h] !== undefined ? record[h] : '';
    });
    sheet.getRange(rowNum, 1, 1, rowValues.length).setValues([rowValues]);
    if (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.flush) {
      SpreadsheetApp.flush();
    }
  }

  function appendHistory(existingHistoryJson, step, status, detail) {
    var hist = [];
    if (existingHistoryJson) {
      try {
        var parsed = JSON.parse(existingHistoryJson);
        if (Array.isArray(parsed)) hist = parsed;
      } catch (e) {
        console.warn('[OperationJournal] Failed to parse transition history JSON:', e && e.message ? e.message : e);
      }
    }
    hist.push({
      step: step,
      status: status,
      detail: detail || '',
      at: new Date().toISOString(),
    });
    return JSON.stringify(hist);
  }

  function getEntry(operationId) {
    var j = ensureAndVerifyJournal();
    return findByOperationId(j.sheet, j.headers, operationId);
  }

  function getAllEntries() {
    var j = ensureAndVerifyJournal();
    var lastRow = j.sheet.getLastRow();
    if (lastRow < 2) return [];
    var values = j.sheet.getRange(2, 1, lastRow - 1, j.headers.length).getValues();
    return values.map(function (row, idx) {
      var obj = { _rowNumber: idx + 2 };
      for (var c = 0; c < j.headers.length; c++) {
        obj[j.headers[c]] = row[c];
      }
      return obj;
    });
  }

  function hasIncompatibleReservationForEnquiries(enquiryIds, currentOperationId) {
    var entries = getAllEntries();
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      if (String(entry.operationId) === String(currentOperationId)) continue;
      if (entry.status !== 'RESERVED' && entry.status !== 'IN_PROGRESS') continue;
      var ids = [];
      try {
        ids = JSON.parse(entry.enquiryIdsJson || '[]');
      } catch (e) {
        console.warn('[OperationJournal] Failed to parse enquiryIdsJson:', e && e.message ? e.message : e);
      }
      for (var k = 0; k < enquiryIds.length; k++) {
        if (ids.indexOf(enquiryIds[k]) !== -1) {
          return { conflict: true, conflictingOperationId: entry.operationId, enquiryId: enquiryIds[k] };
        }
      }
    }
    return { conflict: false };
  }

  function reserveEntry(params) {
    var j = ensureAndVerifyJournal();
    var existing = findByOperationId(j.sheet, j.headers, params.operationId);
    var now = new Date().toISOString();

    if (existing) {
      if (String(existing.requestHash) !== String(params.requestHash)) {
        var hashErr = new Error('IDEMPOTENCY_KEY_REUSE: Operation journal hash mismatch.');
        hashErr.code = 'IDEMPOTENCY_KEY_REUSE';
        throw hashErr;
      }
      // Update ownerToken on legitimate takeover if not terminal
      if (existing.status === 'RESERVED' || existing.status === 'IN_PROGRESS') {
        existing.ownerToken = params.ownerToken || existing.ownerToken;
        existing.updatedAt = now;
        existing.historyJson = appendHistory(existing.historyJson, existing.currentStep, existing.status, 'Ownership resumed');
        writeJournalRow(j.sheet, j.headers, existing._rowNumber, existing);
      }
      return existing;
    }

    var record = {
      operationId: params.operationId,
      operationType: params.operationType || 'bill.create',
      idempotencyKey: params.idempotencyKey || '',
      requestHash: params.requestHash || '',
      status: 'RESERVED',
      currentStep: 'JOURNAL_RESERVED',
      enquiryIdsJson: JSON.stringify(params.enquiryIds || []),
      billId: params.billId || '',
      expectedItemIdsJson: JSON.stringify(params.expectedItemIds || []),
      enquirySnapshotsJson: JSON.stringify(params.enquirySnapshots || {}),
      ownerToken: params.ownerToken || '',
      createdAt: now,
      updatedAt: now,
      completedAt: '',
      errorMessage: '',
      reconciliationStatus: '',
      reconciliationReason: '',
      historyJson: appendHistory('', 'JOURNAL_RESERVED', 'RESERVED', 'Saga journal reserved'),
    };

    var rowNum = j.sheet.getLastRow() + 1;
    writeJournalRow(j.sheet, j.headers, rowNum, record);

    var verified = findByOperationId(j.sheet, j.headers, params.operationId);
    if (!verified || String(verified.billId) !== String(record.billId)) {
      var verErr = new Error('JOURNAL_UNAVAILABLE: Failed to verify operation_journal reservation.');
      verErr.code = 'JOURNAL_UNAVAILABLE';
      throw verErr;
    }
    return verified;
  }

  function advanceStep(operationId, step, status, detail) {
    var j = ensureAndVerifyJournal();
    var existing = findByOperationId(j.sheet, j.headers, operationId);
    if (!existing) {
      var notFoundErr = new Error('JOURNAL_UNAVAILABLE: Journal entry not found for ' + operationId);
      notFoundErr.code = 'JOURNAL_UNAVAILABLE';
      throw notFoundErr;
    }
    var now = new Date().toISOString();
    existing.currentStep = step;
    if (status) existing.status = status;
    existing.updatedAt = now;
    existing.historyJson = appendHistory(existing.historyJson, step, existing.status, detail);
    writeJournalRow(j.sheet, j.headers, existing._rowNumber, existing);
    return existing;
  }

  function markCompleted(operationId, detail) {
    var j = ensureAndVerifyJournal();
    var existing = findByOperationId(j.sheet, j.headers, operationId);
    if (!existing) return null;
    var now = new Date().toISOString();
    existing.status = 'COMPLETED';
    existing.currentStep = 'COMPLETED';
    existing.completedAt = now;
    existing.updatedAt = now;
    existing.reconciliationStatus = 'NONE';
    existing.historyJson = appendHistory(existing.historyJson, 'COMPLETED', 'COMPLETED', detail || 'All saga steps verified');
    writeJournalRow(j.sheet, j.headers, existing._rowNumber, existing);
    return existing;
  }

  function markCompensated(operationId, reason) {
    var j = ensureAndVerifyJournal();
    var existing = findByOperationId(j.sheet, j.headers, operationId);
    if (!existing) return null;
    var now = new Date().toISOString();
    existing.status = 'COMPENSATED';
    existing.currentStep = 'COMPENSATED';
    existing.updatedAt = now;
    existing.errorMessage = String(reason || '').slice(0, 300);
    existing.reconciliationStatus = 'COMPENSATED';
    existing.reconciliationReason = String(reason || '').slice(0, 300);
    existing.historyJson = appendHistory(existing.historyJson, 'COMPENSATED', 'COMPENSATED', reason);
    writeJournalRow(j.sheet, j.headers, existing._rowNumber, existing);
    return existing;
  }

  function markReconciliationRequired(operationId, reason) {
    var j = ensureAndVerifyJournal();
    var existing = findByOperationId(j.sheet, j.headers, operationId);
    if (!existing) return null;
    var now = new Date().toISOString();
    existing.status = 'RECONCILIATION_REQUIRED';
    existing.updatedAt = now;
    existing.errorMessage = String(reason || '').slice(0, 300);
    existing.reconciliationStatus = 'REQUIRED';
    existing.reconciliationReason = String(reason || '').slice(0, 300);
    existing.historyJson = appendHistory(existing.historyJson, existing.currentStep, 'RECONCILIATION_REQUIRED', reason);
    writeJournalRow(j.sheet, j.headers, existing._rowNumber, existing);
    return existing;
  }

  return {
    ensureAndVerifyJournal: ensureAndVerifyJournal,
    getEntry: getEntry,
    getAllEntries: getAllEntries,
    hasIncompatibleReservationForEnquiries: hasIncompatibleReservationForEnquiries,
    reserveEntry: reserveEntry,
    advanceStep: advanceStep,
    markCompleted: markCompleted,
    markCompensated: markCompensated,
    markReconciliationRequired: markReconciliationRequired,
  };
})();
