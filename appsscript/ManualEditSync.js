/**
 * Transport & Logistics Management System (TMS)
 * Phase 3 — Manual Google Sheets Edit Detection & Fingerprint Reconciliation
 */

var ManualEditSync = (function () {
  var PROTECTED_SHEETS = {
    companies: true,
    clients: true,
    vendors: true,
    vehicles: true,
    drivers: true,
    containers: true,
    enquiries: true,
    movements: true,
    loading_expenses: true,
    general_expenses: true,
    bills: true,
    bill_items: true,
    bill_payments: true,
    vendor_payments: true,
    app_settings: true,
    documents: true,
  };

  function isProtectedSheet(sheetName) {
    return Boolean(PROTECTED_SHEETS[sheetName]);
  }

  /**
   * Computes a deterministic SHA-256 fingerprint of all business columns
   * excluding updatedAt and internal _rowNumber metadata.
   */
  function computeRowFingerprint(headers, rowDataOrObj) {
    var parts = [];
    var isArray = Array.isArray(rowDataOrObj);
    for (var i = 0; i < headers.length; i++) {
      var h = headers[i];
      if (!h || h === 'updatedAt' || h === '_rowNumber') continue;
      var val = isArray ? rowDataOrObj[i] : rowDataOrObj[h];
      if (val instanceof Date) {
        val = val.toISOString();
      } else if (val === undefined || val === null) {
        val = '';
      } else {
        val = String(val);
      }
      parts.push(h + '=' + val);
    }
    var canonical = parts.join('|');
    var digest = Utilities.computeDigest(
      Utilities.DigestAlgorithm.SHA_256,
      canonical,
      Utilities.Charset.UTF_8
    );
    var hex = '';
    for (var j = 0; j < digest.length; j++) {
      hex += ('0' + (digest[j] & 0xff).toString(16)).slice(-2);
    }
    return hex;
  }

  function _fpKey(sheetName, recordId) {
    return 'fp_' + sheetName + '_' + String(recordId);
  }

  function _upsertDurableFingerprint(sheetName, recordId, hash, updatedAt) {
    try {
      var ss = SheetRepo.getSpreadsheet();
      var fpSheet = ss.getSheetByName('record_fingerprints');
      if (!fpSheet) {
        fpSheet = SheetRepo.getSheet('record_fingerprints');
      }
      var fpId = sheetName + ':' + String(recordId);
      var lastRow = fpSheet.getLastRow();
      if (lastRow >= 2) {
        var ids = fpSheet.getRange(2, 1, lastRow - 1, 1).getValues();
        for (var i = 0; i < ids.length; i++) {
          if (String(ids[i][0]) === fpId) {
            fpSheet.getRange(i + 2, 1, 1, 5).setValues([[fpId, sheetName, String(recordId), hash, String(updatedAt || '')]]);
            return;
          }
        }
      }
      fpSheet.getRange(lastRow + 1, 1, 1, 5).setValues([[fpId, sheetName, String(recordId), hash, String(updatedAt || '')]]);
    } catch (e) {
      // Non-fatal fallback
    }
  }

  function recordAppFingerprint(sheetName, recordId, headers, rowDataOrObj, updatedAt) {
    if (!isProtectedSheet(sheetName) || !recordId) return null;
    try {
      var hash = computeRowFingerprint(headers, rowDataOrObj);
      var ts = String(updatedAt || '');
      var cache = CacheService.getScriptCache();
      cache.put(
        _fpKey(sheetName, recordId),
        JSON.stringify({ hash: hash, updatedAt: ts }),
        21600 // L1 cache: 6 hours
      );
      _upsertDurableFingerprint(sheetName, recordId, hash, ts);
      return hash;
    } catch (e) {
      return null;
    }
  }

  function getRecordedFingerprint(sheetName, recordId) {
    if (!isProtectedSheet(sheetName) || !recordId) return null;
    try {
      var cache = CacheService.getScriptCache();
      var raw = cache.get(_fpKey(sheetName, recordId));
      if (raw) {
        return JSON.parse(raw);
      }
      // L2 durable fallback: read from record_fingerprints sheet when L1 cache expired or cold
      var ss = SheetRepo.getSpreadsheet();
      var fpSheet = ss.getSheetByName('record_fingerprints');
      if (!fpSheet || fpSheet.getLastRow() < 2) return null;
      var fpId = sheetName + ':' + String(recordId);
      var rows = fpSheet.getRange(2, 1, fpSheet.getLastRow() - 1, 5).getValues();
      for (var i = 0; i < rows.length; i++) {
        if (String(rows[i][0]) === fpId) {
          var found = { hash: String(rows[i][3] || ''), updatedAt: String(rows[i][4] || '') };
          cache.put(_fpKey(sheetName, recordId), JSON.stringify(found), 21600);
          return found;
        }
      }
      return null;
    } catch (e) {
      return null;
    }
  }

  function deleteAppFingerprint(sheetName, recordId) {
    if (!isProtectedSheet(sheetName) || !recordId) return;
    try {
      CacheService.getScriptCache().remove(_fpKey(sheetName, recordId));
      var ss = SheetRepo.getSpreadsheet();
      var fpSheet = ss.getSheetByName('record_fingerprints');
      if (!fpSheet || fpSheet.getLastRow() < 2) return;
      var fpId = sheetName + ':' + String(recordId);
      var ids = fpSheet.getRange(2, 1, fpSheet.getLastRow() - 1, 1).getValues();
      for (var i = ids.length - 1; i >= 0; i--) {
        if (String(ids[i][0]) === fpId) {
          fpSheet.deleteRow(i + 2);
        }
      }
    } catch (e) {
      // Non-fatal cleanup
    }
  }

  /**
   * Logs a non-sensitive change marker to the change_log sheet.
   */
  function logChange(workbook, sheetName, recordId, changeType, source, rowHash, customTimestamp) {
    try {
      var ts = customTimestamp || new Date().toISOString();
      var ss = SheetRepo.getSpreadsheet();
      var logSheet = ss.getSheetByName('change_log');
      if (!logSheet) {
        logSheet = SheetRepo.getSheet('change_log');
      }
      var headers = ['id', 'timestamp', 'workbook', 'sheetName', 'recordId', 'changeType', 'source', 'rowHash'];
      var entry = {
        id: 'CHG-' + Utilities.getUuid().slice(0, 8).toUpperCase(),
        timestamp: ts,
        workbook: workbook || 'MASTER',
        sheetName: sheetName || '',
        recordId: recordId ? String(recordId) : '',
        changeType: changeType || 'MANUAL_EDIT',
        source: source || 'UNKNOWN',
        rowHash: rowHash || '',
      };
      var rowValues = headers.map(function (h) {
        return entry[h] !== undefined ? entry[h] : '';
      });
      logSheet.getRange(logSheet.getLastRow() + 1, 1, 1, rowValues.length).setValues([rowValues]);
      return entry;
    } catch (e) {
      return null;
    }
  }

  /**
   * Checks if a row's content changed externally compared to its recorded fingerprint.
   * Returns { changed: boolean, currentHash: string }.
   */
  function detectExternalFingerprintChange(sheetName, recordId, headers, rowValues) {
    if (!isProtectedSheet(sheetName) || !recordId) {
      return { changed: false, currentHash: null };
    }
    var currentHash = computeRowFingerprint(headers, rowValues);
    var recorded = getRecordedFingerprint(sheetName, recordId);
    if (recorded && recorded.hash && recorded.hash !== currentHash) {
      return { changed: true, currentHash: currentHash, previousHash: recorded.hash };
    }
    return { changed: false, currentHash: currentHash };
  }

  /**
   * Handles manual edits from an installable onEdit trigger (single-cell or multi-row paste).
   */
  function handleManualEditEvent(e) {
    if (!e || !e.range) return { handled: false, reason: 'No range in event' };

    var sheet = e.range.getSheet();
    var sheetName = sheet.getName();
    if (!isProtectedSheet(sheetName)) {
      return { handled: false, reason: 'Non-protected sheet: ' + sheetName };
    }

    var startRow = e.range.getRow();
    var endRow = e.range.getLastRow();
    var startCol = e.range.getColumn();
    var endCol = e.range.getLastColumn();
    var lastCol = sheet.getLastColumn();
    if (lastCol < 1) return { handled: false, reason: 'Empty sheet' };

    var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
    if (startRow === 1) {
      logChange('MASTER', sheetName, 'HEADER_ROW', 'HEADER_EDIT_WARNING', 'INSTALLABLE_ON_EDIT', '');
    }

    var dataStartRow = Math.max(2, startRow);
    if (endRow < dataStartRow) {
      return { handled: true, rowsProcessed: 0 };
    }

    var idColIdx = headers.indexOf('id');
    var updatedAtColIdx = headers.indexOf('updatedAt');
    var nowIso = new Date().toISOString();
    var processed = [];

    var lock = LockService.getScriptLock();
    var acquired = false;
    try {
      lock.waitLock(10000);
      acquired = true;

      var numRows = endRow - dataStartRow + 1;
      var rowRange = sheet.getRange(dataStartRow, 1, numRows, lastCol);
      var rowsValues = rowRange.getValues();

      for (var i = 0; i < rowsValues.length; i++) {
        var physicalRow = dataStartRow + i;
        var rowVals = rowsValues[i];
        var recordId = idColIdx !== -1 ? String(rowVals[idColIdx] || '') : 'ROW-' + physicalRow;

        // Detect if primary key cell itself was edited
        var changeType = 'MANUAL_EDIT';
        if (idColIdx !== -1 && startCol <= idColIdx + 1 && endCol >= idColIdx + 1) {
          changeType = 'PRIMARY_KEY_EDIT_WARNING';
        }

        // Bump updatedAt authoritatively even if user edited updatedAt cell
        if (updatedAtColIdx !== -1) {
          sheet.getRange(physicalRow, updatedAtColIdx + 1).setValue(nowIso);
          rowVals[updatedAtColIdx] = nowIso;
        }

        var rowHash = computeRowFingerprint(headers, rowVals);
        if (recordId) {
          recordAppFingerprint(sheetName, recordId, headers, rowVals, nowIso);
        }
        logChange('MASTER', sheetName, recordId, changeType, 'INSTALLABLE_ON_EDIT', rowHash, nowIso);
        processed.push({ row: physicalRow, recordId: recordId, changeType: changeType, updatedAt: nowIso });
      }
    } finally {
      if (acquired) {
        lock.releaseLock();
      }
    }

    return { handled: true, sheetName: sheetName, rowsProcessed: processed.length, rows: processed };
  }

  /**
   * Handles structural changes from an installable onChange trigger.
   */
  function handleManualChangeEvent(e) {
    if (!e) return { handled: false };
    var ss = e.source || SheetRepo.getSpreadsheet();
    var activeSheet = ss && ss.getActiveSheet ? ss.getActiveSheet() : null;
    var sheetName = activeSheet ? activeSheet.getName() : 'UNKNOWN';
    var changeType = 'STRUCTURAL_' + (e.changeType || 'OTHER');
    if (isProtectedSheet(sheetName)) {
      logChange('MASTER', sheetName, '', changeType, 'INSTALLABLE_ON_CHANGE', '');
    }
    return { handled: true, sheetName: sheetName, changeType: changeType };
  }

  /**
   * Returns recent change_log entries after sinceIso (no sensitive cell data).
   */
  function getRecentChanges(sinceIso) {
    var serverTimestamp = new Date().toISOString();
    var ss = SheetRepo.getSpreadsheet();
    var logSheet = ss.getSheetByName('change_log');
    if (!logSheet || logSheet.getLastRow() < 2) {
      return { serverTimestamp: serverTimestamp, changes: [] };
    }
    var all = SheetRepo.getAllRows('change_log', true);
    var sinceMs = sinceIso ? new Date(sinceIso).getTime() : 0;
    var filtered = [];
    for (var i = 0; i < all.length; i++) {
      var row = all[i];
      var rowMs = row.timestamp ? new Date(row.timestamp).getTime() : 0;
      if (!sinceMs || rowMs > sinceMs) {
        filtered.push({
          id: row.id,
          timestamp: row.timestamp,
          workbook: row.workbook,
          sheetName: row.sheetName,
          recordId: row.recordId,
          changeType: row.changeType,
          source: row.source,
        });
      }
    }
    // Keep latest 100 entries
    if (filtered.length > 100) {
      filtered = filtered.slice(filtered.length - 100);
    }
    return { serverTimestamp: serverTimestamp, changes: filtered };
  }

  /**
   * Idempotently installs installable onEdit and onChange triggers without duplicates.
   */
  function installTriggers() {
    var ssId = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
    if (!ssId) throw new Error('SPREADSHEET_ID not configured.');

    var existing = ScriptApp.getProjectTriggers();
    var hasEdit = false;
    var hasChange = false;
    for (var i = 0; i < existing.length; i++) {
      var fn = existing[i].getHandlerFunction();
      if (fn === 'onStagingSheetEdit') hasEdit = true;
      if (fn === 'onStagingSheetChange') hasChange = true;
    }

    var created = [];
    if (!hasEdit) {
      ScriptApp.newTrigger('onStagingSheetEdit').forSpreadsheet(ssId).onEdit().create();
      created.push('onStagingSheetEdit');
    }
    if (!hasChange) {
      ScriptApp.newTrigger('onStagingSheetChange').forSpreadsheet(ssId).onChange().create();
      created.push('onStagingSheetChange');
    }

    return {
      installed: true,
      created: created,
      alreadyExisted: { onEdit: hasEdit, onChange: hasChange },
    };
  }

  return {
    isProtectedSheet: isProtectedSheet,
    computeRowFingerprint: computeRowFingerprint,
    recordAppFingerprint: recordAppFingerprint,
    getRecordedFingerprint: getRecordedFingerprint,
    deleteAppFingerprint: deleteAppFingerprint,
    detectExternalFingerprintChange: detectExternalFingerprintChange,
    logChange: logChange,
    handleManualEditEvent: handleManualEditEvent,
    handleManualChangeEvent: handleManualChangeEvent,
    getRecentChanges: getRecentChanges,
    installTriggers: installTriggers,
  };
})();

function onStagingSheetEdit(e) {
  return ManualEditSync.handleManualEditEvent(e);
}

function onStagingSheetChange(e) {
  return ManualEditSync.handleManualChangeEvent(e);
}

function installManualEditTriggersRunner() {
  var res = ManualEditSync.installTriggers();
  Logger.log('installManualEditTriggersRunner: ' + JSON.stringify(res));
  return res;
}
