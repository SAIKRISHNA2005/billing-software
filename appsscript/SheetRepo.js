/**
 * Transport & Logistics Management System (TMS)
 * Phase 3 - Generic Sheet Data Access Layer
 * STRICT RULES: R13 (LockService for number_sequences), R14 (Batch getValues/setValues, no cell-by-cell loops).
 */

var _cachedSpreadsheetInstance = null;
var _cachedSheetsMap = {};

var DASHBOARD_CACHE_KEY = 'tms_dashboard_summary_v1';
var DASHBOARD_CACHE_SHEETS = {
  enquiries: true,
  bills: true,
  loading_expenses: true,
  general_expenses: true,
  vendors: true,
  vendor_payments: true,
  companies: true,
  clients: true,
  vehicles: true,
  bill_payments: true,
};

var SheetRepo = {
  invalidateDashboardCache(sheetName) {
    if (sheetName && !DASHBOARD_CACHE_SHEETS[sheetName]) return;
    try {
      if (typeof CacheService !== 'undefined' && CacheService.getScriptCache) {
        CacheService.getScriptCache().remove(DASHBOARD_CACHE_KEY);
      }
    } catch (_e) {
      // Non-fatal: cache TTL (45s) guarantees eventual refresh even if CacheService errors
    }
  },
  /**
   * Helper to get or reuse the open Spreadsheet instance
   */
  getSpreadsheet() {
    if (!_cachedSpreadsheetInstance) {
      const spreadsheetId = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
      if (!spreadsheetId) {
        throw new Error('SPREADSHEET_ID is not configured in Script Properties.');
      }
      _cachedSpreadsheetInstance = SpreadsheetApp.openById(spreadsheetId);
    }
    return _cachedSpreadsheetInstance;
  },

  /**
   * Helper to get Google Sheet by tab name (reuses open instance)
   */
  getSheet(sheetName) {
    if (_cachedSheetsMap[sheetName]) {
      return _cachedSheetsMap[sheetName];
    }
    const ss = this.getSpreadsheet();
    let sheet = ss.getSheetByName(sheetName);
    if (!sheet) {
      if (typeof SHEET_SCHEMAS !== 'undefined' && Object.prototype.hasOwnProperty.call(SHEET_SCHEMAS, sheetName)) {
        sheet = ss.insertSheet(sheetName);
        var schemaHeaders = SHEET_SCHEMAS[sheetName];
        sheet.getRange(1, 1, 1, schemaHeaders.length).setValues([schemaHeaders]);
        sheet.setFrozenRows(1);
        sheet.getRange(1, 1, 1, schemaHeaders.length).setFontWeight('bold').setBackground('#f3f4f6');
        _cachedSheetsMap[sheetName] = sheet;
        return sheet;
      }
      throw new Error('Sheet not found: "' + sheetName + '". Please run createAllSheets() first.');
    }
    _cachedSheetsMap[sheetName] = sheet;
    return sheet;
  },

  /**
   * Appends any additive columns defined in SHEET_SCHEMAS[sheetName] that are missing from Row 1.
   * Preserves all existing columns, order, and historical rows.
   */
  ensureSchemaColumns(sheetName) {
    if (typeof SHEET_SCHEMAS === 'undefined' || !Object.prototype.hasOwnProperty.call(SHEET_SCHEMAS, sheetName)) {
      return [];
    }
    const sheet = this.getSheet(sheetName);
    const schema = SHEET_SCHEMAS[sheetName];
    const lastCol = Math.max(1, sheet.getLastColumn());
    const currentHeaders = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) {
      return String(h || '').trim();
    });
    const missing = schema.filter(function (col) {
      return currentHeaders.indexOf(col) === -1;
    });
    if (missing.length > 0) {
      const startCol = lastCol + 1;
      sheet.getRange(1, startCol, 1, missing.length).setValues([missing]);
      sheet.getRange(1, startCol, 1, missing.length).setFontWeight('bold').setBackground('#f3f4f6');
    }
    return missing;
  },

  /**
   * Validates a payload against SHEET_SCHEMAS[sheetName] without mutating the caller's object.
   * Rejects unknown schemas, prototype/inherited properties, and unexpected fields.
   * Strips internal non-persisted read metadata (_rowNumber) cleanly.
   */
  validateAndSanitizePayload(sheetName, payload) {
    if (typeof SHEET_SCHEMAS === 'undefined' || !Object.prototype.hasOwnProperty.call(SHEET_SCHEMAS, sheetName)) {
      const err = new Error('Unknown sheet schema: "' + sheetName + '". Operation rejected.');
      err.code = 'VALIDATION_ERROR';
      throw err;
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      const err = new Error('Invalid payload for "' + sheetName + '": Expected a plain object.');
      err.code = 'VALIDATION_ERROR';
      throw err;
    }

    // Reject inherited enumerable properties (prototype-chain tampering)
    for (const prop in payload) {
      if (!Object.prototype.hasOwnProperty.call(payload, prop)) {
        const err = new Error('Schema validation failed for "' + sheetName + '": Inherited property "' + prop + '" is not permitted.');
        err.code = 'VALIDATION_ERROR';
        throw err;
      }
    }

    const allowedFields = SHEET_SCHEMAS[sheetName];
    const allowedMap = Object.create(null);
    for (let i = 0; i < allowedFields.length; i++) {
      allowedMap[allowedFields[i]] = true;
    }

    const ownKeys = Object.getOwnPropertyNames(payload);
    const unexpectedKeys = [];
    const sanitized = {};

    for (let i = 0; i < ownKeys.length; i++) {
      const key = ownKeys[i];
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        unexpectedKeys.push(key);
        continue;
      }
      if (key === '_rowNumber') {
        // Internal read-metadata from SheetRepo.getAllRows; never persisted as a column
        continue;
      }
      if (!allowedMap[key]) {
        unexpectedKeys.push(key);
        continue;
      }
      sanitized[key] = payload[key];
    }

    if (unexpectedKeys.length > 0) {
      const err = new Error(
        'Schema validation failed for "' + sheetName + '": Unexpected field(s): ' + unexpectedKeys.join(', ')
      );
      err.code = 'VALIDATION_ERROR';
      throw err;
    }

    return sanitized;
  },

  /**
   * Coordinates structural and write operations under Apps Script ScriptLock.
   * Records non-sensitive lock wait and hold durations.
   */
  withScriptLock(operationName, fn) {
    const waitStart = Date.now();
    let lock = null;
    let acquiredHere = false;
    if (typeof LockService !== 'undefined') {
      lock = LockService.getScriptLock();
      if (!lock.hasLock()) {
        lock.waitLock(30000);
        acquiredHere = true;
      }
    }
    const lockAcquiredAt = Date.now();
    try {
      return fn();
    } finally {
      const holdMs = Date.now() - lockAcquiredAt;
      this._lastLockMetrics = {
        operation: operationName,
        waitMs: lockAcquiredAt - waitStart,
        holdMs: holdMs,
      };
      if (lock && acquiredHere) {
        lock.releaseLock();
      }
    }
  },

  /**
   * Parses and validates a client-supplied expectedUpdatedAt timestamp.
   */
  validateExpectedUpdatedAt(expectedUpdatedAt) {
    if (expectedUpdatedAt === undefined || expectedUpdatedAt === null || String(expectedUpdatedAt).trim() === '') {
      const err = new Error('Concurrency check failed: expectedUpdatedAt is required.');
      err.code = 'OCC_VALIDATION_FAILED';
      throw err;
    }
    const parsed = new Date(expectedUpdatedAt);
    if (isNaN(parsed.getTime())) {
      const err = new Error('Concurrency check failed: expectedUpdatedAt is malformed.');
      err.code = 'OCC_VALIDATION_FAILED';
      throw err;
    }
    return parsed.getTime();
  },

  /**
   * Parses and validates the authoritative stored updatedAt timestamp on a row.
   */
  validateStoredUpdatedAt(storedUpdatedAt, sheetName, id) {
    if (storedUpdatedAt === undefined || storedUpdatedAt === null || String(storedUpdatedAt).trim() === '') {
      const err = new Error(
        'CORRUPT_VERSION_STATE: Record "' + id + '" in "' + sheetName + '" has missing or empty updatedAt. Reconciliation required.'
      );
      err.code = 'CORRUPT_VERSION_STATE';
      throw err;
    }
    const parsed = new Date(storedUpdatedAt);
    if (isNaN(parsed.getTime())) {
      const err = new Error(
        'CORRUPT_VERSION_STATE: Record "' + id + '" in "' + sheetName + '" has invalid updatedAt. Reconciliation required.'
      );
      err.code = 'CORRUPT_VERSION_STATE';
      throw err;
    }
    return parsed.getTime();
  },

  /**
   * Rejects untrusted frontend payloads attempting to set or override protected backend-controlled fields.
   */
  assertNoProtectedFields(payload, extraProtected) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return;
    }
    const protectedList = ['id', 'createdAt', 'updatedAt', 'deletedAt', 'createdBy', 'updatedBy', 'deletedBy'];
    if (Array.isArray(extraProtected)) {
      for (let i = 0; i < extraProtected.length; i++) {
        protectedList.push(extraProtected[i]);
      }
    }
    const violations = [];
    for (let i = 0; i < protectedList.length; i++) {
      const field = protectedList[i];
      if (Object.prototype.hasOwnProperty.call(payload, field) && payload[field] !== undefined) {
        violations.push(field);
      }
    }
    if (violations.length > 0) {
      const err = new Error(
        'Protected backend-controlled field(s) cannot be supplied by client: ' + violations.join(', ')
      );
      err.code = 'VALIDATION_ERROR';
      throw err;
    }
  },

  /**
   * Reads all rows from a sheet as an array of objects keyed by header names.
   * Performs ONE single batched getValues() call.
   */
  getAllRows(sheetName, includeDeleted) {
    const sheet = this.getSheet(sheetName);
    const lastRow = sheet.getLastRow();
    const lastCol = sheet.getLastColumn();

    if (lastRow < 2 || lastCol < 1) {
      return [];
    }

    const data = sheet.getRange(1, 1, lastRow, lastCol).getValues();
    const headers = data[0];
    const rows = [];

    for (let r = 1; r < data.length; r++) {
      const rowData = data[r];
      const record = { _rowNumber: r + 1 };

      for (let c = 0; c < headers.length; c++) {
        const header = headers[c];
        if (header) {
          record[header] = rowData[c];
        }
      }

      // Filter soft deleted rows unless includeDeleted is explicitly true
      if (!includeDeleted && record.deletedAt) {
        continue;
      }

      rows.push(record);
    }

    return rows;
  },

  _getPkName(sheetName) {
    if (sheetName === 'number_sequences') return 'sequenceKey';
    if (sheetName === 'idempotency_ledger') return 'idempotencyKey';
    if (sheetName === 'operation_registry' || sheetName === 'operation_journal') return 'operationId';
    return 'id';
  },

  /**
   * Finds a single record by its ID.
   */
  getRowById(sheetName, id) {
    const all = this.getAllRows(sheetName, true);
    const idKey = this._getPkName(sheetName);
    return all.find((item) => String(item[idKey]) === String(id)) || null;
  },

  isRowActive(row) {
    if (!row) return false;
    if (row.active === false) return false;
    if (typeof row.active === 'string' && row.active.trim().toLowerCase() === 'false') return false;
    return true;
  },

  assertActiveReference(sheetName, id, label) {
    let row = this.getRowById(sheetName, id);
    const name = label || sheetName;
    if (!row && (sheetName === 'vendors' || sheetName === 'drivers')) {
      const trashSheet = sheetName === 'vendors' ? 'vendor-trashbin' : 'driver-trashbin';
      const trashed = this.getRowById(trashSheet, id);
      if (trashed) {
        const err = new Error('Referenced ' + name + ' ID "' + id + '" is inactive/deactivated.');
        err.code = 'INACTIVE_REFERENCE';
        throw err;
      }
    }
    if (!row) {
      const err = new Error('Referenced ' + name + ' ID "' + id + '" does not exist.');
      err.code = 'INVALID_REFERENCE';
      throw err;
    }
    if (!this.isRowActive(row)) {
      const err = new Error('Referenced ' + name + ' ID "' + id + '" is inactive/deactivated.');
      err.code = 'INACTIVE_REFERENCE';
      throw err;
    }
    return row;
  },

  /**
   * Inserts a new record into a sheet.
   * Uses LockService if touching number_sequences.
   * Performs batch write.
   */
  insertRow(sheetName, obj, createdBy) {
    // Validate and clone payload strictly BEFORE acquiring lock or touching the spreadsheet
    const record = this.validateAndSanitizePayload(sheetName, obj);

    return this.withScriptLock('insert:' + sheetName, () => {
      const sheet = this.getSheet(sheetName);
      const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];

      // Auto-assign ID if missing and not number_sequences
      if (sheetName !== 'number_sequences' && !record.id) {
        record.id = Utilities.getUuid();
      }

      const now = new Date().toISOString();
      if (!record.createdAt && headers.includes('createdAt')) {
        record.createdAt = now;
      }
      if (!record.updatedAt && headers.includes('updatedAt')) {
        record.updatedAt = now;
      }
      if (createdBy && headers.includes('createdBy') && !record.createdBy) {
        record.createdBy = createdBy;
      }

      const rowValues = headers.map((header) => {
        return Object.prototype.hasOwnProperty.call(record, header) && record[header] !== undefined
          ? record[header]
          : '';
      });

      const newRowNum = sheet.getLastRow() + 1;
      const insertRange = sheet.getRange(newRowNum, 1, 1, rowValues.length);
      insertRange.setValues([rowValues]);

      if (typeof ManualEditSync !== 'undefined' && ManualEditSync.isProtectedSheet(sheetName)) {
        if (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.flush) SpreadsheetApp.flush();
        const persisted = insertRange.getValues();
        const fpValues = (persisted && persisted[0]) ? persisted[0] : rowValues;
        const pk = sheetName === 'number_sequences' ? record.sequenceKey : record.id;
        ManualEditSync.recordAppFingerprint(sheetName, pk, headers, fpValues, record.updatedAt || now);
      }

      this.invalidateDashboardCache(sheetName);
      return record;
    });
  },

  /**
   * Updates an existing record by ID or sequenceKey with a partial patch.
   * Coordinates under ScriptLock, enforces OCC when requireOcc/expectedUpdatedAt is provided,
   * and fails safely on duplicate primary keys or external fingerprint mismatches.
   */
  updateRow(sheetName, id, patch, updatedBy, options) {
    // Extract expectedUpdatedAt without mutating caller's patch object
    let expectedUpdatedAt = options && options.expectedUpdatedAt !== undefined
      ? options.expectedUpdatedAt
      : undefined;
    let patchForValidation = patch;
    if (patch && typeof patch === 'object' && !Array.isArray(patch) && Object.prototype.hasOwnProperty.call(patch, 'expectedUpdatedAt')) {
      if (expectedUpdatedAt === undefined) {
        expectedUpdatedAt = patch.expectedUpdatedAt;
      }
      patchForValidation = Object.assign({}, patch);
      delete patchForValidation.expectedUpdatedAt;
    }

    const requireOcc = Boolean(options && options.requireOcc) || expectedUpdatedAt !== undefined;
    let expectedMs = null;
    if (requireOcc) {
      expectedMs = this.validateExpectedUpdatedAt(expectedUpdatedAt);
    }

    // Validate and clone patch strictly BEFORE acquiring lock or touching the spreadsheet
    const sanitizedPatch = this.validateAndSanitizePayload(sheetName, patchForValidation);

    return this.withScriptLock('update:' + sheetName, () => {
      const sheet = this.getSheet(sheetName);
      const lastRow = sheet.getLastRow();
      const lastCol = sheet.getLastColumn();

      if (lastRow < 2) {
        throw new Error('Cannot update: Sheet ' + sheetName + ' is empty.');
      }

      const data = sheet.getRange(1, 1, lastRow, lastCol).getValues();
      const headers = data[0];
      const idKey = this._getPkName(sheetName);
      const idColIdx = headers.indexOf(idKey);

      if (idColIdx === -1) {
        throw new Error('Primary key "' + idKey + '" not found in sheet ' + sheetName);
      }

      const matchIndices = [];
      for (let r = 1; r < data.length; r++) {
        if (String(data[r][idColIdx]) === String(id)) {
          matchIndices.push(r);
        }
      }

      if (matchIndices.length === 0) {
        throw new Error('Record not found with ID "' + id + '" in sheet ' + sheetName);
      }
      if (matchIndices.length > 1) {
        const err = new Error(
          'Data Integrity Error: Duplicate primary key "' + id + '" found in sheet "' + sheetName +
          '" at rows ' + matchIndices.map((idx) => idx + 1).join(', ') + '. Update aborted.'
        );
        err.code = 'DUPLICATE_PRIMARY_KEY';
        throw err;
      }

      const targetRowIdx = matchIndices[0];
      const currentRow = data[targetRowIdx];
      const currentRecordObj = {};
      for (let c = 0; c < headers.length; c++) {
        if (headers[c]) {
          currentRecordObj[headers[c]] = currentRow[c];
        }
      }

      // Enforce OCC + External Fingerprint Reconciliation inside critical section
      if (requireOcc) {
        const storedMs = this.validateStoredUpdatedAt(currentRecordObj.updatedAt, sheetName, id);

        if (typeof ManualEditSync !== 'undefined' && ManualEditSync.isProtectedSheet(sheetName)) {
          const fpCheck = ManualEditSync.detectExternalFingerprintChange(sheetName, id, headers, currentRow);
          if (fpCheck.changed) {
            const reconciledIso = new Date().toISOString();
            const updatedAtColIdx = headers.indexOf('updatedAt');
            if (updatedAtColIdx !== -1) {
              sheet.getRange(targetRowIdx + 1, updatedAtColIdx + 1).setValue(reconciledIso);
              currentRecordObj.updatedAt = reconciledIso;
              currentRow[updatedAtColIdx] = reconciledIso;
            }
            ManualEditSync.recordAppFingerprint(sheetName, id, headers, currentRow, reconciledIso);
            ManualEditSync.logChange('MASTER', sheetName, id, 'MANUAL_EDIT_RECONCILED', 'FINGERPRINT_FALLBACK', fpCheck.currentHash, reconciledIso);

            const fpErr = new Error(
              'CONCURRENCY_CONFLICT: External spreadsheet edit detected for "' + id + '" in "' + sheetName + '". Please refresh and retry.'
            );
            fpErr.code = 'CONCURRENCY_CONFLICT';
            fpErr.latestRecord = currentRecordObj;
            throw fpErr;
          }
        }

        if (expectedMs !== storedMs) {
          const conflictErr = new Error(
            'CONCURRENCY_CONFLICT: Record "' + id + '" in "' + sheetName + '" was modified by another user or spreadsheet edit.'
          );
          conflictErr.code = 'CONCURRENCY_CONFLICT';
          conflictErr.latestRecord = currentRecordObj;
          throw conflictErr;
        }
      }

      const updatedObj = Object.assign({}, currentRecordObj);

      // Apply sanitized patch (partial update: unspecified fields remain preserved)
      for (const key in sanitizedPatch) {
        if (Object.prototype.hasOwnProperty.call(sanitizedPatch, key) && headers.includes(key)) {
          updatedObj[key] = sanitizedPatch[key];
        }
      }

      const newUpdatedAt = new Date().toISOString();
      if (headers.includes('updatedAt')) {
        updatedObj.updatedAt = newUpdatedAt;
      }
      if (updatedBy && headers.includes('updatedBy')) {
        updatedObj.updatedBy = updatedBy;
      }

      const updatedRowValues = headers.map((header) => {
        return Object.prototype.hasOwnProperty.call(updatedObj, header) && updatedObj[header] !== undefined
          ? updatedObj[header]
          : '';
      });

      // Batch write the updated row
      const updateRange = sheet.getRange(targetRowIdx + 1, 1, 1, updatedRowValues.length);
      updateRange.setValues([updatedRowValues]);

      if (typeof ManualEditSync !== 'undefined' && ManualEditSync.isProtectedSheet(sheetName)) {
        if (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.flush) SpreadsheetApp.flush();
        const persisted = updateRange.getValues();
        const fpValues = (persisted && persisted[0]) ? persisted[0] : updatedRowValues;
        const hash = ManualEditSync.recordAppFingerprint(sheetName, id, headers, fpValues, newUpdatedAt);
        ManualEditSync.logChange('MASTER', sheetName, id, 'APP_UPDATE', 'APPS_SCRIPT', hash || '', newUpdatedAt);
      }

      this.invalidateDashboardCache(sheetName);
      return updatedObj;
    });
  },

  /**
   * Soft deletes a record by setting deletedAt timestamp.
   */
  softDeleteRow(sheetName, id, deletedBy) {
    const patch = { deletedAt: new Date().toISOString() };
    return this.updateRow(sheetName, id, patch, deletedBy);
  },

  /**
   * Clears all content from row 2 downwards, preserving header row 1.
   */
  clearSheetData(sheetName) {
    const sheet = this.getSheet(sheetName);
    const lastRow = sheet.getLastRow();
    const lastCol = sheet.getLastColumn();
    if (lastRow > 1 && lastCol > 0) {
      sheet.getRange(2, 1, lastRow - 1, lastCol).clearContent();
    }
    this.invalidateDashboardCache(sheetName);
  },

  /**
   * Alias for softDeleteRow (matches soft deletion standard)
   */
  deleteRow(sheetName, id, deletedBy) {
    return this.softDeleteRow(sheetName, id, deletedBy);
  },

  /**
   * Hard deletes a record by removing the entire row from the sheet.
   * Used when permanently deleting or restoring from trashbin sheets.
   */
  hardDeleteRow(sheetName, id) {
    return this.withScriptLock('hardDelete:' + sheetName, () => {
      const sheet = this.getSheet(sheetName);
      const lastRow = sheet.getLastRow();
      const lastCol = sheet.getLastColumn();
      if (lastRow < 2 || lastCol < 1) return false;

      const data = sheet.getRange(1, 1, lastRow, lastCol).getValues();
      const headers = data[0];
      const idKey = this._getPkName(sheetName);
      const idColIdx = headers.indexOf(idKey);
      if (idColIdx === -1) return false;

      const matchIndices = [];
      for (let r = 1; r < data.length; r++) {
        if (String(data[r][idColIdx]) === String(id)) {
          matchIndices.push(r);
        }
      }

      if (matchIndices.length === 0) return false;
      if (matchIndices.length > 1) {
        const err = new Error(
          'Data Integrity Error: Duplicate primary key "' + id + '" found in sheet "' + sheetName +
          '" at rows ' + matchIndices.map((idx) => idx + 1).join(', ') + '. Hard delete aborted.'
        );
        err.code = 'DUPLICATE_PRIMARY_KEY';
        throw err;
      }

      sheet.deleteRow(matchIndices[0] + 1);
      SpreadsheetApp.flush();
      if (typeof ManualEditSync !== 'undefined' && ManualEditSync.deleteAppFingerprint) {
        ManualEditSync.deleteAppFingerprint(sheetName, id);
      }
      this.invalidateDashboardCache(sheetName);
      return true;
    });
  },

  /**
   * Restores a soft-deleted row by clearing deletedAt.
   */
  restoreRow(sheetName, id, restoredBy) {
    const patch = { deletedAt: '' };
    if (sheetName === 'vehicles') {
      patch.active = true;
      patch.vehicleStatus = 'ACTIVE';
    }
    return this.updateRow(sheetName, id, patch, restoredBy);
  },
};

var SheetRepoModule = SheetRepo;

