/**
 * Transport & Logistics Management System (TMS)
 * Phase 4 — Durable Idempotency Ledger, Execution Fencing & Operation Registry
 */

var IdempotencyModule = (function () {
  var LEDGER_SHEET = 'idempotency_ledger';
  var REGISTRY_SHEET = 'operation_registry';
  var CANONICAL_VERSION = 'v1';
  var DEFAULT_LEASE_MS = 60000; // 60s execution lease

  function _getPkName(sheetName) {
    if (sheetName === LEDGER_SHEET) return 'idempotencyKey';
    if (sheetName === REGISTRY_SHEET) return 'operationId';
    return 'id';
  }

  /**
   * Validates idempotencyKey format (8..128 chars, safe token characters).
   */
  function validateIdempotencyKey(rawKey) {
    if (rawKey === undefined || rawKey === null || typeof rawKey !== 'string') {
      var err = new Error('Idempotency key is required for this operation.');
      err.code = 'IDEMPOTENCY_KEY_REQUIRED';
      throw err;
    }
    var trimmed = rawKey.trim();
    if (trimmed.length < 8 || trimmed.length > 128 || !/^[A-Za-z0-9:_\-\.]+$/.test(trimmed)) {
      var fmtErr = new Error('Invalid idempotency key format. Must be 8-128 alphanumeric/[:_-.] characters.');
      fmtErr.code = 'IDEMPOTENCY_KEY_REQUIRED';
      throw fmtErr;
    }
    return trimmed;
  }

  /**
   * Canonicalizes any JSON-compatible value with sorted object keys,
   * preserving exact numbers and strings while stripping volatile transport keys.
   */
  function canonicalizeValue(val) {
    if (val === null || val === undefined) return null;
    if (typeof val !== 'object') return val;
    if (val instanceof Date) return val.toISOString();
    if (Array.isArray(val)) {
      var arr = [];
      for (var i = 0; i < val.length; i++) {
        arr.push(canonicalizeValue(val[i]));
      }
      return arr;
    }
    var keys = Object.keys(val).sort();
    var out = {};
    for (var j = 0; j < keys.length; j++) {
      var k = keys[j];
      if (
        k === 'idempotencyKey' ||
        k === 'secret' ||
        k === 'sessionToken' ||
        k === 'traceId' ||
        k === '_rowNumber'
      ) {
        continue;
      }
      if (val[k] !== undefined) {
        out[k] = canonicalizeValue(val[k]);
      }
    }
    return out;
  }

  /**
   * Computes SHA-256 hex digest of a string.
   */
  function sha256Hex(str) {
    var digest = Utilities.computeDigest(
      Utilities.DigestAlgorithm.SHA_256,
      str,
      Utilities.Charset.UTF_8
    );
    var hex = '';
    for (var i = 0; i < digest.length; i++) {
      hex += ('0' + (digest[i] & 0xff).toString(16)).slice(-2);
    }
    return hex;
  }

  /**
   * Computes canonical request hash (v1) including action, actorId, and payload.
   */
  function computeRequestHash(action, actorId, payload) {
    var canonicalPayload = JSON.stringify(canonicalizeValue(payload || {}));
    return sha256Hex(CANONICAL_VERSION + '|' + String(action) + '|' + String(actorId || 'SYSTEM') + '|' + canonicalPayload);
  }

  /**
   * Computes deterministic operation ID from scoped key, action, and request hash.
   */
  function computeOperationId(scopedKey, action, requestHash) {
    return 'OP-' + sha256Hex(String(scopedKey) + '|' + String(action) + '|' + String(requestHash)).slice(0, 16).toUpperCase();
  }

  /**
   * Verifies that a sheet's Row 1 headers exactly match SHEET_SCHEMAS[sheetName].
   * Fails closed if malformed or incompatible; never silently repairs an incompatible ledger.
   */
  function ensureAndVerifySheet(sheetName) {
    var expected = (typeof SHEET_SCHEMAS !== 'undefined' && SHEET_SCHEMAS[sheetName]) ? SHEET_SCHEMAS[sheetName] : null;
    if (!expected) {
      var sErr = new Error('LEDGER_UNAVAILABLE: Schema not defined for "' + sheetName + '".');
      sErr.code = 'LEDGER_UNAVAILABLE';
      throw sErr;
    }

    var ss = SheetRepo.getSpreadsheet();
    var sheet = ss.getSheetByName(sheetName);
    if (!sheet) {
      sheet = ss.insertSheet(sheetName);
      sheet.getRange(1, 1, 1, expected.length).setValues([expected]);
      sheet.setFrozenRows(1);
      sheet.getRange(1, 1, 1, expected.length).setFontWeight('bold').setBackground('#f3f4f6');
      SpreadsheetApp.flush();
    }

    var lastCol = sheet.getLastColumn();
    if (lastCol < expected.length) {
      var colErr = new Error('LEDGER_CORRUPT: "' + sheetName + '" header count mismatch. Fail closed.');
      colErr.code = 'LEDGER_CORRUPT';
      throw colErr;
    }

    var actualHeaders = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
    for (var i = 0; i < expected.length; i++) {
      if (String(actualHeaders[i]) !== String(expected[i])) {
        var hdrErr = new Error(
          'LEDGER_CORRUPT: "' + sheetName + '" header mismatch at column ' + (i + 1) +
          '. Expected "' + expected[i] + '", got "' + actualHeaders[i] + '".'
        );
        hdrErr.code = 'LEDGER_CORRUPT';
        throw hdrErr;
      }
    }
    return { sheet: sheet, headers: actualHeaders };
  }

  /**
   * Finds a single row by primary key, failing closed on duplicate keys.
   */
  function findRowByPk(sheet, headers, pkName, pkValue) {
    var lastRow = sheet.getLastRow();
    if (lastRow < 2) return null;
    var pkIdx = headers.indexOf(pkName);
    if (pkIdx === -1) {
      var err = new Error('LEDGER_CORRUPT: Primary key "' + pkName + '" missing in headers.');
      err.code = 'LEDGER_CORRUPT';
      throw err;
    }
    var data = sheet.getRange(1, 1, lastRow, headers.length).getValues();
    var matches = [];
    for (var r = 1; r < data.length; r++) {
      if (String(data[r][pkIdx]) === String(pkValue)) {
        matches.push(r);
      }
    }
    if (matches.length > 1) {
      var dupErr = new Error('LEDGER_CORRUPT: Duplicate key "' + pkValue + '" detected.');
      dupErr.code = 'LEDGER_CORRUPT';
      throw dupErr;
    }
    if (matches.length === 0) return null;

    var rowIdx = matches[0];
    var obj = { _rowNumber: rowIdx + 1 };
    for (var c = 0; c < headers.length; c++) {
      obj[headers[c]] = data[rowIdx][c];
    }
    return obj;
  }

  function writeRow(sheet, headers, rowNum, record) {
    var rowValues = headers.map(function (h) {
      return Object.prototype.hasOwnProperty.call(record, h) && record[h] !== undefined ? record[h] : '';
    });
    sheet.getRange(rowNum, 1, 1, rowValues.length).setValues([rowValues]);
    SpreadsheetApp.flush();
  }

  function prepareOperationRegistry(operationId, scopedKey, action, requestHash, targetSheet, targetRecordId) {
    var reg = ensureAndVerifySheet(REGISTRY_SHEET);
    var now = new Date().toISOString();
    var existing = findRowByPk(reg.sheet, reg.headers, 'operationId', operationId);
    if (existing) {
      if (
        String(existing.requestHash) !== String(requestHash) ||
        String(existing.action) !== String(action) ||
        String(existing.targetRecordId) !== String(targetRecordId)
      ) {
        var mismatchErr = new Error('LEDGER_CORRUPT: Existing operation_registry entry mismatches prepared operation.');
        mismatchErr.code = 'LEDGER_CORRUPT';
        throw mismatchErr;
      }
      return existing;
    }

    var entry = {
      operationId: operationId,
      idempotencyKey: scopedKey,
      action: action,
      requestHash: requestHash,
      targetSheet: targetSheet,
      targetRecordId: String(targetRecordId),
      status: 'PREPARED',
      createdAt: now,
      updatedAt: now,
    };
    writeRow(reg.sheet, reg.headers, reg.sheet.getLastRow() + 1, entry);

    var verified = findRowByPk(reg.sheet, reg.headers, 'operationId', operationId);
    if (!verified || String(verified.targetRecordId) !== String(targetRecordId) || String(verified.requestHash) !== String(requestHash)) {
      var regErr = new Error('LEDGER_UNAVAILABLE: Failed to verify operation_registry intent.');
      regErr.code = 'LEDGER_UNAVAILABLE';
      throw regErr;
    }
    return verified;
  }

  function updateOperationRegistryStatus(operationId, status) {
    var reg = ensureAndVerifySheet(REGISTRY_SHEET);
    var existing = findRowByPk(reg.sheet, reg.headers, 'operationId', operationId);
    if (!existing) return null;
    existing.status = status;
    existing.updatedAt = new Date().toISOString();
    writeRow(reg.sheet, reg.headers, existing._rowNumber, existing);
    return existing;
  }

  function lookupOperationRegistry(operationId) {
    var reg = ensureAndVerifySheet(REGISTRY_SHEET);
    return findRowByPk(reg.sheet, reg.headers, 'operationId', operationId);
  }

  function evaluateRecoveredTarget(action, recoveredTarget, params) {
    if (!recoveredTarget) return { state: 'MISSING' };
    if (typeof params.verifyTargetFn === 'function') {
      return params.verifyTargetFn(recoveredTarget, params);
    }
    if (action === 'bill.process') {
      if (recoveredTarget.status === 'PROCESSED' && recoveredTarget.billNumber) {
        return { state: 'VALID', response: recoveredTarget };
      }
      if (recoveredTarget.status === 'DRAFT') {
        return { state: 'NOT_APPLIED' };
      }
      return { state: 'AMBIGUOUS' };
    }
    return { state: 'VALID', response: recoveredTarget };
  }

  /**
   * Executes a protected non-idempotent operation with:
   * - Durable idempotency_ledger reservation
   * - Canonical request hashing & HTTP 422 reuse detection
   * - Prepare/Write/Complete operation_registry protocol (persisted & verified BEFORE business write)
   * - ScriptLock execution fencing (ownerToken revalidation before write)
   * - Deterministic operationId + targetRecordId duplicate-side-effect recovery
   */
  function executeWithIdempotency(params) {
    var action = params.action;
    var actorId = params.actorId || 'SYSTEM';
    var rawKey = validateIdempotencyKey(params.idempotencyKey);
    var payload = params.payload || {};
    var targetSheet = params.targetSheet;
    var executeFn = params.executeFn;
    var leaseMs = params.leaseMs || DEFAULT_LEASE_MS;
    var nowMs = typeof params.nowMsFn === 'function' ? params.nowMsFn() : Date.now();

    var scopedKey = String(action) + ':' + String(actorId) + ':' + rawKey;
    var requestHash = computeRequestHash(action, actorId, payload);
    var operationId = computeOperationId(scopedKey, action, requestHash);
    params = Object.assign({}, params, { operationId: operationId });
    var targetRecordId =
      typeof params.deriveTargetId === 'function'
        ? params.deriveTargetId(operationId, payload)
        : (payload && payload.id ? String(payload.id) : null);
    var ownerToken = Utilities.getUuid();

    // Phase A: Reserve / Replay / Takeover under ScriptLock
    var phaseAResult = SheetRepo.withScriptLock('idemp_reserve:' + action, function () {
      var ledger = ensureAndVerifySheet(LEDGER_SHEET);
      ensureAndVerifySheet(REGISTRY_SHEET);

      var existing = findRowByPk(ledger.sheet, ledger.headers, 'idempotencyKey', scopedKey);
      var nowIso = new Date(nowMs).toISOString();

      if (existing) {
        if (String(existing.requestHash) !== requestHash) {
          var reuseErr = new Error('IDEMPOTENCY_KEY_REUSE: Idempotency key reused with a different request payload.');
          reuseErr.code = 'IDEMPOTENCY_KEY_REUSE';
          throw reuseErr;
        }
        if (existing.status === 'COMPLETED') {
          var cachedResp = existing.responsePayload ? JSON.parse(existing.responsePayload) : null;
          return { done: true, replayed: true, response: cachedResp, operationId: existing.operationId };
        }
        if (existing.status === 'RECONCILIATION_REQUIRED') {
          var recErr = new Error('RECONCILIATION_REQUIRED: Prior execution outcome is ambiguous and requires reconciliation.');
          recErr.code = 'RECONCILIATION_REQUIRED';
          throw recErr;
        }
        if (existing.status === 'IN_PROGRESS') {
          var leaseExpMs = existing.leaseExpiresAt ? new Date(existing.leaseExpiresAt).getTime() : 0;
          if (!isNaN(leaseExpMs) && nowMs < leaseExpMs) {
            var inProgErr = new Error('IDEMPOTENCY_IN_PROGRESS: Operation is currently in progress.');
            inProgErr.code = 'IDEMPOTENCY_IN_PROGRESS';
            throw inProgErr;
          }

          // Lease expired -> check operation_registry for safe recovery before takeover
          var regEntry = lookupOperationRegistry(operationId);
          if (regEntry && regEntry.targetSheet && regEntry.targetRecordId) {
            var recoveredTarget = SheetRepo.getRowById(regEntry.targetSheet, regEntry.targetRecordId);
            var evalRes = evaluateRecoveredTarget(action, recoveredTarget, params);
            if (evalRes.state === 'AMBIGUOUS') {
              updateOperationRegistryStatus(operationId, 'RECONCILIATION_REQUIRED');
              existing.status = 'RECONCILIATION_REQUIRED';
              existing.errorMessage = 'Recovered target record is ambiguous or ownership could not be verified.';
              existing.updatedAt = nowIso;
              writeRow(ledger.sheet, ledger.headers, existing._rowNumber, existing);
              var ambErr = new Error('RECONCILIATION_REQUIRED: Target record is ambiguous and requires reconciliation.');
              ambErr.code = 'RECONCILIATION_REQUIRED';
              throw ambErr;
            }
            if (evalRes.state === 'VALID') {
              var finalResp = evalRes.response || recoveredTarget;
              updateOperationRegistryStatus(operationId, 'COMPLETED');
              existing.status = 'COMPLETED';
              existing.ownerToken = ownerToken;
              existing.responsePayload = JSON.stringify(finalResp);
              existing.updatedAt = nowIso;
              writeRow(ledger.sheet, ledger.headers, existing._rowNumber, existing);
              return { done: true, recovered: true, response: finalResp, operationId: operationId };
            }
            if (evalRes.state === 'MISSING' && typeof params.checkAmbiguousPartialFn === 'function' && params.checkAmbiguousPartialFn(targetRecordId, operationId)) {
              updateOperationRegistryStatus(operationId, 'RECONCILIATION_REQUIRED');
              existing.status = 'RECONCILIATION_REQUIRED';
              existing.errorMessage = 'Partial multi-sheet state detected without primary target record.';
              existing.updatedAt = nowIso;
              writeRow(ledger.sheet, ledger.headers, existing._rowNumber, existing);
              var partErr = new Error('RECONCILIATION_REQUIRED: Partial multi-sheet state detected.');
              partErr.code = 'RECONCILIATION_REQUIRED';
              throw partErr;
            }
          }

          // Takeover expired lease with new ownerToken
          existing.ownerToken = ownerToken;
          existing.leaseExpiresAt = new Date(nowMs + leaseMs).toISOString();
          existing.updatedAt = nowIso;
          writeRow(ledger.sheet, ledger.headers, existing._rowNumber, existing);
          var verifyTakeover = findRowByPk(ledger.sheet, ledger.headers, 'idempotencyKey', scopedKey);
          if (!verifyTakeover || verifyTakeover.ownerToken !== ownerToken) {
            var verErr = new Error('LEDGER_UNAVAILABLE: Failed to verify lease takeover in ledger.');
            verErr.code = 'LEDGER_UNAVAILABLE';
            throw verErr;
          }
          return { done: false, rowNumber: existing._rowNumber, takenOver: true };
        }
        if (existing.status === 'FAILED') {
          existing.status = 'IN_PROGRESS';
          existing.ownerToken = ownerToken;
          existing.leaseExpiresAt = new Date(nowMs + leaseMs).toISOString();
          existing.errorMessage = '';
          existing.updatedAt = nowIso;
          writeRow(ledger.sheet, ledger.headers, existing._rowNumber, existing);
          return { done: false, rowNumber: existing._rowNumber, takenOver: false };
        }
      }

      // First request: reserve IN_PROGRESS row
      var newRow = {
        idempotencyKey: scopedKey,
        action: action,
        actorId: actorId,
        requestHash: requestHash,
        operationId: operationId,
        status: 'IN_PROGRESS',
        ownerToken: ownerToken,
        leaseExpiresAt: new Date(nowMs + leaseMs).toISOString(),
        responsePayload: '',
        errorMessage: '',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      var insertRowNum = ledger.sheet.getLastRow() + 1;
      writeRow(ledger.sheet, ledger.headers, insertRowNum, newRow);

      // Fail closed if read-back verification fails
      var verifyInsert = findRowByPk(ledger.sheet, ledger.headers, 'idempotencyKey', scopedKey);
      if (!verifyInsert || verifyInsert.ownerToken !== ownerToken) {
        var insErr = new Error('LEDGER_UNAVAILABLE: Failed to verify idempotency reservation.');
        insErr.code = 'LEDGER_UNAVAILABLE';
        throw insErr;
      }
      return { done: false, rowNumber: insertRowNum, takenOver: false };
    });

    if (phaseAResult.done) {
      return phaseAResult.response;
    }

    // Optional deterministic test hook (e.g. pause after reservation to test A/B takeover)
    if (typeof params.onAfterReserve === 'function') {
      params.onAfterReserve({ scopedKey: scopedKey, ownerToken: ownerToken, operationId: operationId });
    }

    // Phase B1: Reacquire ScriptLock, revalidate ownership, persist & verify operation_registry PREPARED intent
    var phaseB1Result = SheetRepo.withScriptLock('idemp_prepare:' + action, function () {
      var prepNowMs = typeof params.nowMsFn === 'function' ? params.nowMsFn() : Date.now();
      var prepNowIso = new Date(prepNowMs).toISOString();
      var ledger = ensureAndVerifySheet(LEDGER_SHEET);
      var current = findRowByPk(ledger.sheet, ledger.headers, 'idempotencyKey', scopedKey);

      if (
        !current ||
        current.status !== 'IN_PROGRESS' ||
        current.ownerToken !== ownerToken ||
        current.requestHash !== requestHash ||
        current.operationId !== operationId
      ) {
        var fenceErr = new Error('FENCING_VIOLATION: Execution ownership lost or taken over before prepare.');
        fenceErr.code = 'FENCING_VIOLATION';
        throw fenceErr;
      }

      var currentExpMs = current.leaseExpiresAt ? new Date(current.leaseExpiresAt).getTime() : 0;
      if (isNaN(currentExpMs) || prepNowMs > currentExpMs) {
        var expErr = new Error('FENCING_VIOLATION: Execution lease expired before prepare.');
        expErr.code = 'FENCING_VIOLATION';
        throw expErr;
      }

      if (targetSheet && targetRecordId) {
        prepareOperationRegistry(operationId, scopedKey, action, requestHash, targetSheet, targetRecordId);
        var existingTarget = SheetRepo.getRowById(targetSheet, targetRecordId);
        var evalBefore = evaluateRecoveredTarget(action, existingTarget, params);
        if (evalBefore.state === 'AMBIGUOUS') {
          updateOperationRegistryStatus(operationId, 'RECONCILIATION_REQUIRED');
          current.status = 'RECONCILIATION_REQUIRED';
          current.errorMessage = 'Ambiguous pre-existing target record detected before execution.';
          current.updatedAt = prepNowIso;
          writeRow(ledger.sheet, ledger.headers, current._rowNumber, current);
          var ambBeforeErr = new Error('RECONCILIATION_REQUIRED: Ambiguous target record detected.');
          ambBeforeErr.code = 'RECONCILIATION_REQUIRED';
          throw ambBeforeErr;
        }
        if (evalBefore.state === 'VALID') {
          var recResp = evalBefore.response || existingTarget;
          updateOperationRegistryStatus(operationId, 'COMPLETED');
          var preCompleteCheck = findRowByPk(ledger.sheet, ledger.headers, 'idempotencyKey', scopedKey);
      if (!preCompleteCheck || preCompleteCheck.ownerToken !== ownerToken || preCompleteCheck.status !== 'IN_PROGRESS') {
        var fenceBeforeComplete = new Error('FENCING_VIOLATION: Ownership lost before ledger completion.');
        fenceBeforeComplete.code = 'FENCING_VIOLATION';
        throw fenceBeforeComplete;
      }

      current.status = 'COMPLETED';
          current.responsePayload = JSON.stringify(recResp);
          current.updatedAt = prepNowIso;
          writeRow(ledger.sheet, ledger.headers, current._rowNumber, current);
          return { done: true, response: recResp };
        }
      }
      return { done: false };
    });

    if (phaseB1Result.done) {
      return phaseB1Result.response;
    }

    if (typeof params.onAfterPrepare === 'function') {
      params.onAfterPrepare({ scopedKey: scopedKey, ownerToken: ownerToken, operationId: operationId, targetRecordId: targetRecordId });
    }

    // Phase B2: Reacquire ScriptLock, revalidate fencing ownership, execute write, verify & commit
    return SheetRepo.withScriptLock('idemp_exec:' + action, function () {
      var execNowMs = typeof params.nowMsFn === 'function' ? params.nowMsFn() : Date.now();
      var execNowIso = new Date(execNowMs).toISOString();
      var ledger = ensureAndVerifySheet(LEDGER_SHEET);
      var current = findRowByPk(ledger.sheet, ledger.headers, 'idempotencyKey', scopedKey);

      if (
        !current ||
        current.status !== 'IN_PROGRESS' ||
        current.ownerToken !== ownerToken ||
        current.requestHash !== requestHash ||
        current.operationId !== operationId
      ) {
        var fenceErr = new Error('FENCING_VIOLATION: Execution ownership lost or taken over. Write aborted.');
        fenceErr.code = 'FENCING_VIOLATION';
        throw fenceErr;
      }

      var currentExpMs = current.leaseExpiresAt ? new Date(current.leaseExpiresAt).getTime() : 0;
      if (isNaN(currentExpMs) || execNowMs > currentExpMs) {
        var expErr = new Error('FENCING_VIOLATION: Execution lease expired before write.');
        expErr.code = 'FENCING_VIOLATION';
        throw expErr;
      }

      // Double-check target sheet inside critical section before executing
      if (targetSheet && targetRecordId) {
        var existingBeforeWrite = SheetRepo.getRowById(targetSheet, targetRecordId);
        var evalExec = evaluateRecoveredTarget(action, existingBeforeWrite, params);
        if (evalExec.state === 'VALID') {
          var recResp2 = evalExec.response || existingBeforeWrite;
          updateOperationRegistryStatus(operationId, 'COMPLETED');
          var preCompleteCheck = findRowByPk(ledger.sheet, ledger.headers, 'idempotencyKey', scopedKey);
      if (!preCompleteCheck || preCompleteCheck.ownerToken !== ownerToken || preCompleteCheck.status !== 'IN_PROGRESS') {
        var fenceBeforeComplete = new Error('FENCING_VIOLATION: Ownership lost before ledger completion.');
        fenceBeforeComplete.code = 'FENCING_VIOLATION';
        throw fenceBeforeComplete;
      }

      current.status = 'COMPLETED';
          current.responsePayload = JSON.stringify(recResp2);
          current.updatedAt = execNowIso;
          writeRow(ledger.sheet, ledger.headers, current._rowNumber, current);
          return recResp2;
        }
      }

      var result;
      try {
        result = executeFn(operationId, targetRecordId, {
          scopedKey: scopedKey,
          requestHash: requestHash,
          ownerToken: ownerToken,
        });
      } catch (execErr) {
        var preWriteOrCompensated =
          (execErr && (
            execErr.code === 'CONCURRENCY_CONFLICT' ||
            execErr.code === 'OCC_VALIDATION_FAILED' ||
            execErr.code === 'FINANCIAL_VALIDATION_ERROR' ||
            execErr.code === 'VALIDATION_ERROR' ||
            execErr.code === 'FORBIDDEN' ||
            execErr.code === 'UNAUTHORIZED'
          )) ||
          (typeof params.isRetryableFailureFn === 'function' && params.isRetryableFailureFn(execErr, operationId));
        var failStatus = (params.isMultiStep && !preWriteOrCompensated) ? 'RECONCILIATION_REQUIRED' : 'FAILED';
        if (targetSheet && targetRecordId) {
          try { updateOperationRegistryStatus(operationId, failStatus); } catch (regFailErr) {
            console.warn('[IdempotencyModule] Failed to update operation_registry status for ' + operationId + ':', regFailErr && regFailErr.message ? regFailErr.message : regFailErr);
          }
        }
        current.status = failStatus;
        current.errorMessage = execErr && execErr.message ? String(execErr.message).slice(0, 300) : 'Execution failed';
        current.updatedAt = new Date().toISOString();
        writeRow(ledger.sheet, ledger.headers, current._rowNumber, current);
        throw execErr;
      }

      if (typeof params.onAfterBusinessWrite === 'function') {
        params.onAfterBusinessWrite({ scopedKey: scopedKey, ownerToken: ownerToken, operationId: operationId, targetRecordId: targetRecordId, result: result });
        var checkAfterWrite = findRowByPk(ledger.sheet, ledger.headers, 'idempotencyKey', scopedKey);
        if (!checkAfterWrite || checkAfterWrite.ownerToken !== ownerToken || checkAfterWrite.status !== 'IN_PROGRESS') {
          var fenceAfterWrite = new Error('FENCING_VIOLATION: Ownership lost after business write.');
          fenceAfterWrite.code = 'FENCING_VIOLATION';
          throw fenceAfterWrite;
        }
      }

      // Verify authoritative business record exists using deterministic targetRecordId
      var verifyId = targetRecordId || (result && (result.id || (result.record && result.record.id) || (result.bill && result.bill.id) || (result.enquiry && result.enquiry.id)));
      if (targetSheet && verifyId) {
        var verified = SheetRepo.getRowById(targetSheet, verifyId);
        if (!verified) {
          updateOperationRegistryStatus(operationId, 'RECONCILIATION_REQUIRED');
          current.status = 'RECONCILIATION_REQUIRED';
          current.errorMessage = 'Target record verification failed after execution.';
          current.updatedAt = new Date().toISOString();
          writeRow(ledger.sheet, ledger.headers, current._rowNumber, current);
          var verTargetErr = new Error('RECONCILIATION_REQUIRED: Authoritative target record could not be verified.');
          verTargetErr.code = 'RECONCILIATION_REQUIRED';
          throw verTargetErr;
        }
        if (!targetRecordId) {
          prepareOperationRegistry(operationId, scopedKey, action, requestHash, targetSheet, verifyId);
        }
        updateOperationRegistryStatus(operationId, 'COMPLETED');
      }

      if (typeof params.onAfterRegistryComplete === 'function') {
        params.onAfterRegistryComplete({ scopedKey: scopedKey, ownerToken: ownerToken, operationId: operationId, targetRecordId: targetRecordId, result: result });
        var checkAfterReg = findRowByPk(ledger.sheet, ledger.headers, 'idempotencyKey', scopedKey);
        if (!checkAfterReg || checkAfterReg.ownerToken !== ownerToken || checkAfterReg.status !== 'IN_PROGRESS') {
          var fenceAfterReg = new Error('FENCING_VIOLATION: Ownership lost after registry completion.');
          fenceAfterReg.code = 'FENCING_VIOLATION';
          throw fenceAfterReg;
        }
      }

      var preCompleteCheck = findRowByPk(ledger.sheet, ledger.headers, 'idempotencyKey', scopedKey);
      if (!preCompleteCheck || preCompleteCheck.ownerToken !== ownerToken || preCompleteCheck.status !== 'IN_PROGRESS') {
        var fenceBeforeComplete = new Error('FENCING_VIOLATION: Ownership lost before ledger completion.');
        fenceBeforeComplete.code = 'FENCING_VIOLATION';
        throw fenceBeforeComplete;
      }

      current.status = 'COMPLETED';
      current.responsePayload = JSON.stringify(result);
      current.updatedAt = new Date().toISOString();
      writeRow(ledger.sheet, ledger.headers, current._rowNumber, current);

      return result;
    });
  }

  return {
    validateIdempotencyKey: validateIdempotencyKey,
    canonicalizeValue: canonicalizeValue,
    computeRequestHash: computeRequestHash,
    computeOperationId: computeOperationId,
    ensureAndVerifySheet: ensureAndVerifySheet,
    lookupOperationRegistry: lookupOperationRegistry,
    executeWithIdempotency: executeWithIdempotency,
  };
})();
