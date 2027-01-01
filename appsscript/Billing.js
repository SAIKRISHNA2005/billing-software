/**
 * Transport & Logistics Management System (TMS)
 * Phase 12 — Billing Backend Module
 */

var BillingModule = (function () {
  var BILLS_SHEET = 'bills';
  var BILL_ITEMS_SHEET = 'bill_items';
  var ENQUIRIES_SHEET = 'enquiries';
  var NUMBER_SEQ_SHEET = 'number_sequences';

  /**
   * Lists enquiries at stage COMPLETED ready for billing
   */
  function listPending(params) {
    params = params || {};
    var enquiries = SheetRepoModule.getAllRows(ENQUIRIES_SHEET);
    var companies = SheetRepoModule.getAllRows('companies');
    var clients = SheetRepoModule.getAllRows('clients');
    var vehicles = SheetRepoModule.getAllRows('vehicles') || [];
    var containers = SheetRepoModule.getAllRows('containers') || [];

    var companyMap = {};
    companies.forEach(function (c) { companyMap[c.id] = c.name; });
    var clientMap = {};
    clients.forEach(function (c) { clientMap[c.id] = c.name; });
    var vehicleMap = {};
    vehicles.forEach(function (v) { if (v.id && v.vehicleNumber) vehicleMap[v.id] = v.vehicleNumber; });
    var containerMap = {};
    containers.forEach(function (c) { if (c.id && c.containerNumber) containerMap[c.id] = c.containerNumber; });

    // Filter unbilled completed enquiries
    var pending = enquiries.filter(function (e) {
      if (e.deletedAt) return false;
      var stage = (e.stage || '').toUpperCase();
      var isCompletedStage = (stage === 'COMPLETED');
      var isUnbilled = (!e.billId || e.billId === '');
      return isCompletedStage && isUnbilled;
    });

    // Apply company filter
    if (params.companyId) {
      pending = pending.filter(function (e) { return e.companyId === params.companyId; });
    }

    // Apply client filter
    if (params.clientId) {
      pending = pending.filter(function (e) { return e.clientId === params.clientId; });
    }

    // Apply search filter (enquiryId, transactionNo, vehicleNo, containerNo)
    if (params.search) {
      var q = String(params.search).toLowerCase();
      pending = pending.filter(function (e) {
        return (
          (e.id || '').toLowerCase().indexOf(q) !== -1 ||
          (e.transactionNo || '').toLowerCase().indexOf(q) !== -1 ||
          (e.vehicleNo || '').toLowerCase().indexOf(q) !== -1 ||
          (e.containerNo || '').toLowerCase().indexOf(q) !== -1
        );
      });
    }
    // Apply date range filters
    if (params.dateFrom) {
      pending = pending.filter(function (e) {
        var dStr = String(e.date || e.createdAt || '').trim();
        var m = dStr.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})/);
        var ymd = m ? (m[3] + '-' + (m[2].length === 1 ? '0' + m[2] : m[2]) + '-' + (m[1].length === 1 ? '0' + m[1] : m[1])) : dStr.split('T')[0];
        return ymd >= String(params.dateFrom).split('T')[0];
      });
    }
    if (params.dateTo) {
      pending = pending.filter(function (e) {
        var dStr = String(e.date || e.createdAt || '').trim();
        var m = dStr.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})/);
        var ymd = m ? (m[3] + '-' + (m[2].length === 1 ? '0' + m[2] : m[2]) + '-' + (m[1].length === 1 ? '0' + m[1] : m[1])) : dStr.split('T')[0];
        return ymd <= String(params.dateTo).split('T')[0];
      });
    }

    // Format output items with suggested amount (integer paise)
    var items = pending.map(function (e) {
      var freightPaise = FinanceUtils.parseOptionalStoredToPaise(e.freightAmount, { allowNegative: false });
      var haltingPaise = FinanceUtils.parseOptionalStoredToPaise(e.haltingAmount, { allowNegative: false });
      var otherPaise = FinanceUtils.parseOptionalStoredToPaise(e.otherCharges, { allowNegative: false });
      var advancePaise = FinanceUtils.parseOptionalStoredToPaise(e.advanceAmount, { allowNegative: false });
      var extraAdvancePaise = FinanceUtils.parseOptionalStoredToPaise(e.extraAdvance, { allowNegative: false });
      var totalAdvancePaise = FinanceUtils.addPaise(advancePaise, extraAdvancePaise);

      var customCharges = [];
      try {
        if (typeof e.customCharges === 'string' && e.customCharges.trim().indexOf('[') === 0) {
          customCharges = JSON.parse(e.customCharges);
        } else if (Array.isArray(e.customCharges)) {
          customCharges = e.customCharges;
        }
      } catch (err) {
        customCharges = [];
      }
      var customTotalPaise = 0;
      if (Array.isArray(customCharges)) {
        customCharges.forEach(function (cc) {
          customTotalPaise = FinanceUtils.addPaise(
            customTotalPaise,
            FinanceUtils.parseOptionalStoredToPaise(cc.amount !== undefined ? cc.amount : cc.chargeAmount, { allowNegative: false })
          );
        });
      }

      var grossPaise = FinanceUtils.sumPaise([freightPaise, haltingPaise, otherPaise, customTotalPaise]);
      var suggestedPaise = Math.max(0, FinanceUtils.subPaise(grossPaise, totalAdvancePaise));
      var freight = FinanceUtils.paiseToRupeesNumber(freightPaise);
      var halting = FinanceUtils.paiseToRupeesNumber(haltingPaise);
      var otherCharges = FinanceUtils.paiseToRupeesNumber(otherPaise);
      var advanceAmount = FinanceUtils.paiseToRupeesNumber(advancePaise);
      var extraAdvance = FinanceUtils.paiseToRupeesNumber(extraAdvancePaise);
      var totalAdvance = FinanceUtils.paiseToRupeesNumber(totalAdvancePaise);
      var suggestedAmount = FinanceUtils.paiseToRupeesNumber(suggestedPaise);

      return {
        enquiryId: e.id,
        transactionNo: e.transactionNo || e.transactionNumber || '',
        companyId: e.companyId || '',
        companyName: companyMap[e.companyId] || e.companyId || '',
        clientId: e.clientId || '',
        clientName: clientMap[e.clientId] || e.clientId || '',
        vehicleNo: e.vehicleNo || e.vehicleNumber || vehicleMap[e.vehicleId] || e.vehicleId || '',
        containerNo: e.containerNo || e.containerNumber || containerMap[e.containerId] || e.containerId || '',
        loadingType: e.loadingType || 'Import',
        freightAmount: freight,
        haltingAmount: halting,
        otherCharges: otherCharges,
        advanceAmount: advanceAmount,
        extraAdvance: extraAdvance,
        totalAdvance: totalAdvance,
        customCharges: customCharges,
        suggestedAmount: suggestedAmount,
        weight: e.weight || '-',
        haltingDays: parseInt(e.haltingDays, 10) || 0,
        containerSize: e.containerSize || '40 FT',
        createdAt: e.createdAt || e.date || '',
        enquiryNumber: e.enquiryNumber || e.id || '',
        completedAt: e.completedAt || e.updatedAt || e.createdAt
      };
    });

    // Sort items by creation date / enquiry number descending (newest first)
    items.sort(function (a, b) {
      var numA = parseInt(String(a.enquiryNumber || a.enquiryId || '').replace(/\D/g, ''), 10) || 0;
      var numB = parseInt(String(b.enquiryNumber || b.enquiryId || '').replace(/\D/g, ''), 10) || 0;
      if (numA !== numB) return numB - numA;
      var timeA = new Date(a.createdAt || a.completedAt || a.date || 0).getTime();
      var timeB = new Date(b.createdAt || b.completedAt || b.date || 0).getTime();
      return timeB - timeA;
    });

    return {
      items: items,
      total: items.length,
      companies: companies.filter(function (c) { return !c.deletedAt && c.status !== 'INACTIVE'; }).map(function (c) { return { id: c.id, name: c.name }; }),
      clients: clients.filter(function (c) { return !c.deletedAt && c.status !== 'INACTIVE'; }).map(function (c) { return { id: c.id, name: c.name }; })
    };
  }

  /**
   * Creates a DRAFT bill from selected enquiries
   */
  function batchInsertBillItems(itemsToInsert) {
    if (!itemsToInsert || itemsToInsert.length === 0) return;
    var sheet = SheetRepoModule.getSheet(BILL_ITEMS_SHEET);
    var headers = SHEET_SCHEMAS[BILL_ITEMS_SHEET];
    var now = new Date().toISOString();
    var rows = itemsToInsert.map(function (item) {
      var rec = Object.assign({}, item, { createdAt: item.createdAt || now, updatedAt: item.updatedAt || now });
      return headers.map(function (h) {
        return Object.prototype.hasOwnProperty.call(rec, h) && rec[h] !== undefined ? rec[h] : '';
      });
    });
    var startRow = sheet.getLastRow() + 1;
    sheet.getRange(startRow, 1, rows.length, headers.length).setValues(rows);
    if (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.flush) SpreadsheetApp.flush();
  }

  function compensateBillSaga(operationId, reason) {
    var hasJournal = typeof OperationJournalModule !== 'undefined';
    var entry = hasJournal && operationId ? OperationJournalModule.getEntry(operationId) : null;
    if (!entry) {
      return { compensated: false, reason: 'No journal entry found' };
    }
    var billId = entry.billId;
    var snapshots = {};
    try { snapshots = JSON.parse(entry.enquirySnapshotsJson || '{}'); } catch (e) { console.warn('[BillingModule] Invalid enquirySnapshotsJson in journal:', e && e.message ? e.message : e); }
    var enquiryIds = [];
    try { enquiryIds = JSON.parse(entry.enquiryIdsJson || '[]'); } catch (e) { console.warn('[BillingModule] Invalid enquiryIdsJson in journal:', e && e.message ? e.message : e); }

    // 1. Selectively revert ONLY enquiries demonstrably owned by this billId and untouched by others
    for (var i = 0; i < enquiryIds.length; i++) {
      var eId = enquiryIds[i];
      var currentEnq = SheetRepoModule.getRowById(ENQUIRIES_SHEET, eId);
      if (!currentEnq) continue;
      if (currentEnq.billId === billId && currentEnq.stage === 'BILLING') {
        var snap = snapshots[eId] || { originalStage: 'COMPLETED', originalBillId: '' };
        try {
          SheetRepoModule.updateRow(ENQUIRIES_SHEET, eId, {
            stage: snap.originalStage || 'COMPLETED',
            billId: snap.originalBillId || '',
          }, undefined, {
            requireOcc: true,
            expectedUpdatedAt: currentEnq.updatedAt,
          });
        } catch (occErr) {
          if (hasJournal) OperationJournalModule.markReconciliationRequired(operationId, 'Compensation OCC conflict on enquiry ' + eId);
          throw occErr;
        }
      } else if (currentEnq.billId && currentEnq.billId !== billId) {
        // Legitimate concurrent change by another operation -> do NOT overwrite!
        if (hasJournal) OperationJournalModule.markReconciliationRequired(operationId, 'Enquiry ' + eId + ' modified by another operation during compensation');
        return { compensated: false, reconciliationRequired: true };
      }
    }

    // 2. Soft-delete ONLY draft bill_items & draft bill owned by this billId (preserving audit trail)
    var existingBill = SheetRepoModule.getRowById(BILLS_SHEET, billId);
    if (existingBill && existingBill.status === 'PROCESSED') {
      if (hasJournal) OperationJournalModule.markReconciliationRequired(operationId, 'Cannot compensate PROCESSED bill ' + billId);
      return { compensated: false, reconciliationRequired: true };
    }

    var allItems = SheetRepoModule.getAllRows(BILL_ITEMS_SHEET);
    for (var j = 0; j < allItems.length; j++) {
      if (allItems[j].billId === billId && !allItems[j].deletedAt) {
        SheetRepoModule.deleteRow(BILL_ITEMS_SHEET, allItems[j].id);
      }
    }
    if (existingBill && !existingBill.deletedAt) {
      SheetRepoModule.deleteRow(BILLS_SHEET, billId);
    }

    if (hasJournal) {
      OperationJournalModule.markCompensated(operationId, reason || 'Selective saga compensation completed');
    }
    return { compensated: true, billId: billId };
  }

  function createBill(payload, sagaOpts) {
    sagaOpts = sagaOpts || {};
    if (!payload || !payload.companyId || !payload.clientId || !payload.enquiryIds || payload.enquiryIds.length === 0) {
      throw new Error('companyId, clientId, and non-empty enquiryIds array are required to create a bill.');
    }

    // Historical billing rule: company and client records must exist, and their IDs must match
    // the already-COMPLETED unbilled enquiries below (allowing billing after master deactivation).
    var company = SheetRepoModule.getRowById('companies', payload.companyId);
    if (!company || company.deletedAt) {
      var cmpErr = new Error('Referenced company ID "' + payload.companyId + '" does not exist or is deleted.');
      cmpErr.code = 'INVALID_REFERENCE';
      throw cmpErr;
    }
    var client = SheetRepoModule.getRowById('clients', payload.clientId);
    if (!client || client.deletedAt) {
      var cliErr = new Error('Referenced client ID "' + payload.clientId + '" does not exist or is deleted.');
      cliErr.code = 'INVALID_REFERENCE';
      throw cliErr;
    }

    // Reject duplicate enquiryIds in bulk/single bill creation
    var seenEnqIds = {};
    for (var ei = 0; ei < payload.enquiryIds.length; ei++) {
      var rawEnqId = String(payload.enquiryIds[ei] || '').trim();
      if (!rawEnqId) {
        throw new Error('Blank enquiry ID is not permitted in bill creation.');
      }
      if (seenEnqIds[rawEnqId]) {
        throw new Error('Duplicate enquiry ID "' + rawEnqId + '" is not permitted in a single bill.');
      }
      seenEnqIds[rawEnqId] = true;
    }

    var hasJournal = typeof OperationJournalModule !== 'undefined' && Boolean(sagaOpts.operationId);
    var opId = sagaOpts.operationId || '';
    var existingJournal = hasJournal ? OperationJournalModule.getEntry(opId) : null;
    if (existingJournal && (existingJournal.status === 'RECONCILIATION_REQUIRED' || existingJournal.status === 'COMPENSATED')) {
      var blockedErr = new Error('RECONCILIATION_REQUIRED: Bill saga ' + opId + ' is in terminal state ' + existingJournal.status);
      blockedErr.code = 'RECONCILIATION_REQUIRED';
      throw blockedErr;
    }

    var billId = payload._preparedId ? String(payload._preparedId) : ('BIL-' + (opId || (Date.now() % 1000000)));

    var enquiries = SheetRepoModule.getAllRows(ENQUIRIES_SHEET);
    var targetEnquiries = enquiries.filter(function (e) {
      return payload.enquiryIds.indexOf(e.id) !== -1 && !e.deletedAt;
    });

    if (targetEnquiries.length !== payload.enquiryIds.length) {
      throw new Error('One or more selected enquiries do not exist.');
    }

    // Validate all enquiries belong to same company & client and are eligible (or owned by this resuming saga)
    targetEnquiries.forEach(function (e) {
      if (e.companyId !== payload.companyId || e.clientId !== payload.clientId) {
        throw new Error('All enquiries in a bill must belong to the same Company and Client.');
      }
      var ownedByThisSaga = existingJournal && e.billId === billId && (e.stage || '').toUpperCase() === 'BILLING';
      if (!ownedByThisSaga && ((e.stage || '').toUpperCase() !== 'COMPLETED' || (e.billId && e.billId !== ''))) {
        if (hasJournal && existingJournal) {
          OperationJournalModule.markReconciliationRequired(opId, 'Enquiry ' + e.id + ' changed by another operation.');
        }
        var conflictErr = new Error('CONCURRENCY_CONFLICT: Enquiry ' + e.id + ' is not unbilled or not in COMPLETED stage.');
        conflictErr.code = 'CONCURRENCY_CONFLICT';
        throw conflictErr;
      }
    });

    if (hasJournal) {
      var resCheck = OperationJournalModule.hasIncompatibleReservationForEnquiries(payload.enquiryIds, opId);
      if (resCheck.conflict) {
        var resErr = new Error('CONCURRENCY_CONFLICT: Enquiry ' + resCheck.enquiryId + ' is reserved by active operation ' + resCheck.conflictingOperationId);
        resErr.code = 'CONCURRENCY_CONFLICT';
        throw resErr;
      }
    }

    var now = new Date().toISOString();
    var billingDate = payload.billingDate || new Date().toISOString().substring(0, 10);

    // Build line items if not explicitly provided
    var lineItems = payload.items;
    if (!lineItems || lineItems.length === 0) {
      lineItems = [];
      targetEnquiries.forEach(function (e) {
        var freightPaise = FinanceUtils.parseOptionalStoredToPaise(e.freightAmount, { allowNegative: false });
        var haltingPaise = FinanceUtils.parseOptionalStoredToPaise(e.haltingAmount, { allowNegative: false });
        var otherPaise = FinanceUtils.parseOptionalStoredToPaise(e.otherCharges, { allowNegative: false });
        var enqLabel = e.enquiryNumber || e.id;

        if (freightPaise > 0) {
          lineItems.push({
            description: 'Transportation Charges (Enquiry ' + enqLabel + ')',
            amount: FinanceUtils.paiseToRupeesNumber(freightPaise),
            enquiryId: e.id
          });
        }

        if (haltingPaise > 0) {
          var haltingDays = parseInt(e.haltingDays, 10) || 0;
          var haltingDesc = haltingDays > 0 ? ('Halting Charges (' + haltingDays + ' Days) (Enquiry ' + enqLabel + ')') : ('Halting Charges (Enquiry ' + enqLabel + ')');
          lineItems.push({
            description: haltingDesc,
            amount: FinanceUtils.paiseToRupeesNumber(haltingPaise),
            enquiryId: e.id
          });
        }

        if (otherPaise > 0) {
          lineItems.push({
            description: 'Other Charges (Enquiry ' + enqLabel + ')',
            amount: FinanceUtils.paiseToRupeesNumber(otherPaise),
            enquiryId: e.id
          });
        }

        // Add custom charges from enquiry
        var customList = [];
        if (Array.isArray(e.customCharges)) {
          customList = e.customCharges;
        } else if (typeof e.customCharges === 'string' && e.customCharges.trim().indexOf('[') === 0) {
          try { customList = JSON.parse(e.customCharges); } catch (err) { console.warn('[BillingModule] Invalid customCharges JSON on enquiry ' + e.id + ':', err && err.message ? err.message : err); }
        }
        if (Array.isArray(customList)) {
          customList.forEach(function (cc) {
            var ccPaise = FinanceUtils.parseOptionalStoredToPaise(cc.amount !== undefined ? cc.amount : cc.chargeAmount, { allowNegative: false });
            if (ccPaise > 0) {
              lineItems.push({
                description: (cc.name || 'Custom Charge') + ' (Enquiry ' + enqLabel + ')',
                amount: FinanceUtils.paiseToRupeesNumber(ccPaise),
                enquiryId: e.id
              });
            }
          });
        }

        // Deduct advance and extra advance
        var advPaise = FinanceUtils.addPaise(
          FinanceUtils.parseOptionalStoredToPaise(e.advanceAmount, { allowNegative: false }),
          FinanceUtils.parseOptionalStoredToPaise(e.extraAdvance, { allowNegative: false })
        );
        if (advPaise > 0) {
          lineItems.push({
            description: 'Less: Advance Received (Enquiry ' + enqLabel + ')',
            amount: FinanceUtils.paiseToRupeesNumber(-advPaise),
            enquiryId: e.id
          });
        }
      });
    }

    var totalPaise = 0;
    lineItems.forEach(function (item) {
      var itemPaise = FinanceUtils.parseToPaise(item.amount, { allowNegative: true, allowZero: true });
      totalPaise = FinanceUtils.addPaise(totalPaise, itemPaise);
    });
    var totalAmount = FinanceUtils.paiseToRupeesNumber(totalPaise);

    var expectedItemIds = lineItems.map(function (_item, idx) {
      return 'BIT-' + (opId || billId) + '-' + (idx + 1);
    });

    var enquirySnapshots = {};
    if (existingJournal && existingJournal.enquirySnapshotsJson) {
      try { enquirySnapshots = JSON.parse(existingJournal.enquirySnapshotsJson); } catch (e) { console.warn('[BillingModule] Invalid enquirySnapshotsJson in existing journal:', e && e.message ? e.message : e); }
    } else {
      targetEnquiries.forEach(function (e) {
        enquirySnapshots[e.id] = {
          originalStage: e.stage || 'COMPLETED',
          originalBillId: e.billId || '',
          expectedUpdatedAt: e.updatedAt || '',
        };
      });
    }

    // Step 5: Record operation journal entry BEFORE business side effects
    if (hasJournal) {
      OperationJournalModule.reserveEntry({
        operationId: opId,
        operationType: 'bill.create',
        idempotencyKey: sagaOpts.idempotencyKey || '',
        requestHash: sagaOpts.requestHash || '',
        enquiryIds: payload.enquiryIds,
        billId: billId,
        expectedItemIds: expectedItemIds,
        enquirySnapshots: enquirySnapshots,
        ownerToken: sagaOpts.ownerToken || '',
      });
      if (typeof sagaOpts.onAfterJournalReserve === 'function') sagaOpts.onAfterJournalReserve(billId, opId);
    }

    var companySnapshotJson = '';
    try {
      if (typeof SettingsModule !== 'undefined' && typeof SettingsModule.getSettings === 'function') {
        var prof = SettingsModule.getSettings();
        companySnapshotJson = JSON.stringify({
          companyId: payload.companyId,
          companyName: company.name || prof.companyName || '',
          address: prof.address || '',
          phone: prof.phone || '',
          email: prof.email || '',
          gstin: prof.gstin || '',
          pan: prof.pan || '',
          bankName: prof.bankName || '',
          accountNumber: prof.accountNumber !== undefined && prof.accountNumber !== null ? String(prof.accountNumber) : '',
          ifscCode: prof.ifscCode || '',
          branch: prof.branch || '',
          capturedAt: now,
        });
      }
    } catch (snapErr) {
      // Non-fatal fallback
    }

    // Ensure additive schema columns (e.g. companySnapshotJson) exist before writing
    if (typeof SheetRepoModule.ensureSchemaColumns === 'function') {
      SheetRepoModule.ensureSchemaColumns(BILLS_SHEET);
    }

    // Step 6: Create draft bill header (idempotent if resuming)
    var existingHeader = SheetRepoModule.getRowById(BILLS_SHEET, billId);
    if (!existingHeader) {
      var billRecord = {
        id: billId,
        billNumber: '',
        billSeq: 0,
        financialYear: '',
        status: 'DRAFT',
        billingDate: billingDate,
        companyId: payload.companyId,
        clientId: payload.clientId,
        totalAmount: totalAmount,
        remarks: payload.remarks || '',
        companySnapshotJson: companySnapshotJson,
        processedAt: '',
        createdAt: now,
        updatedAt: now,
        deletedAt: ''
      };
      SheetRepoModule.insertRow(BILLS_SHEET, billRecord);
    }
    var verifiedHeader = SheetRepoModule.getRowById(BILLS_SHEET, billId);
    if (!verifiedHeader) {
      if (hasJournal) OperationJournalModule.markReconciliationRequired(opId, 'Bill header verification failed');
      throw new Error('RECONCILIATION_REQUIRED: Bill header verification failed for ' + billId);
    }
    if (hasJournal) {
      OperationJournalModule.advanceStep(opId, 'HEADER_CREATED', 'IN_PROGRESS', 'Draft bill header persisted');
      if (typeof sagaOpts.onAfterHeaderCreate === 'function') sagaOpts.onAfterHeaderCreate(billId, opId);
    }

    // Step 7: Batch-insert missing bill items with deterministic IDs
    var existingBillItems = SheetRepoModule.getAllRows(BILL_ITEMS_SHEET).filter(function (it) {
      return it.billId === billId && !it.deletedAt;
    });
    var existingItemIdSet = {};
    existingBillItems.forEach(function (it) { existingItemIdSet[it.id] = true; });

    var missingItems = [];
    lineItems.forEach(function (item, index) {
      var detItemId = expectedItemIds[index];
      if (!existingItemIdSet[detItemId]) {
        missingItems.push({
          id: detItemId,
          billId: billId,
          enquiryId: item.enquiryId || '',
          description: item.description || 'Line Item',
          amount: FinanceUtils.paiseToRupeesNumber(FinanceUtils.parseToPaise(item.amount, { allowNegative: true, allowZero: true })),
          sortOrder: index + 1,
          createdAt: now,
          updatedAt: now,
          deletedAt: ''
        });
      }
    });
    batchInsertBillItems(missingItems);
    if (hasJournal) {
      OperationJournalModule.advanceStep(opId, 'ITEMS_INSERTED', 'IN_PROGRESS', 'Bill items batch verified (' + expectedItemIds.length + ')');
      if (typeof sagaOpts.onAfterItemsInsert === 'function') sagaOpts.onAfterItemsInsert(billId, opId);
    }

    // Step 8: Conditionally update linked enquiries with OCC
    for (var i = 0; i < payload.enquiryIds.length; i++) {
      var eId = payload.enquiryIds[i];
      var currentEnq = SheetRepoModule.getRowById(ENQUIRIES_SHEET, eId);
      if (currentEnq && currentEnq.billId === billId && (currentEnq.stage || '').toUpperCase() === 'BILLING') {
        continue; // Already linked by this saga
      }
      var snap = enquirySnapshots[eId] || {};
      try {
        SheetRepoModule.updateRow(ENQUIRIES_SHEET, eId, {
          stage: 'BILLING',
          billId: billId,
        }, undefined, {
          requireOcc: true,
          expectedUpdatedAt: snap.expectedUpdatedAt,
        });
        AuditModule.writeAuditLog('enquiries', eId, 'MOVE_STAGE_BILLING', snap.originalStage || 'COMPLETED', 'BILLING');
      } catch (enqErr) {
        if (hasJournal && !sagaOpts.skipAutoCompensate) {
          compensateBillSaga(opId, 'Enquiry update conflict/failure on ' + eId + ': ' + enqErr.message);
        } else if (hasJournal) {
          OperationJournalModule.markReconciliationRequired(opId, 'Enquiry update failed on ' + eId + ': ' + enqErr.message);
        }
        throw enqErr;
      }
      if (typeof sagaOpts.onAfterSingleEnquiryUpdate === 'function') sagaOpts.onAfterSingleEnquiryUpdate(eId, i);
    }
    if (hasJournal) {
      OperationJournalModule.advanceStep(opId, 'ENQUIRIES_LINKED', 'IN_PROGRESS', 'All selected enquiries linked');
      if (typeof sagaOpts.onAfterEnquiriesLink === 'function') sagaOpts.onAfterEnquiriesLink(billId, opId);
    }

    // Step 9: Authoritative verification of bill, items, and enquiries
    var authBill = SheetRepoModule.getRowById(BILLS_SHEET, billId);
    var authItems = SheetRepoModule.getAllRows(BILL_ITEMS_SHEET).filter(function (it) {
      return it.billId === billId && !it.deletedAt;
    });
    var authEnquiries = payload.enquiryIds.map(function (eid) { return SheetRepoModule.getRowById(ENQUIRIES_SHEET, eid); });
    var allVerified = Boolean(authBill) &&
      authItems.length === expectedItemIds.length &&
      authEnquiries.every(function (e) { return e && e.billId === billId && (e.stage || '').toUpperCase() === 'BILLING'; });

    if (!allVerified) {
      if (hasJournal) OperationJournalModule.markReconciliationRequired(opId, 'Post-execution authoritative verification failed');
      var verErr = new Error('RECONCILIATION_REQUIRED: Authoritative verification failed for bill ' + billId);
      verErr.code = 'RECONCILIATION_REQUIRED';
      throw verErr;
    }

    // Step 10: Mark operation completed only after all steps confirmed
    if (hasJournal) {
      OperationJournalModule.markCompleted(opId, 'Bill saga completed and verified');
    }

    AuditModule.writeAuditLog('bills', billId, 'CREATE_DRAFT_BILL', '', JSON.stringify(authBill));

    return getBill(billId);
  }

  /**
   * Deletes a draft bill and reverts linked enquiries to COMPLETED stage
   */
  function deleteDraft(billId) {
    var bill = getBillRecord(billId);
    if (!bill) throw new Error('Bill not found.');
    if (bill.status !== 'DRAFT') throw new Error('Only DRAFT bills can be deleted.');

    var now = new Date().toISOString();
    SheetRepoModule.updateRow(BILLS_SHEET, billId, { deletedAt: now });

    // Soft-delete active bill_items belonging to this draft bill (mirrors compensateBillSaga)
    // so reverted COMPLETED enquiries are not permanently blocked by DEPENDENCY_CONFLICT (DEF-20261227-07).
    var draftItems = SheetRepoModule.getAllRows(BILL_ITEMS_SHEET);
    for (var di = 0; di < draftItems.length; di++) {
      if (draftItems[di].billId === billId && !draftItems[di].deletedAt) {
        SheetRepoModule.updateRow(BILL_ITEMS_SHEET, draftItems[di].id, {
          deletedAt: now,
          updatedAt: now,
        });
      }
    }

    if (typeof TrashbinModule !== 'undefined' && TrashbinModule.recordDeletion) {
      TrashbinModule.recordDeletion('billing', Object.assign({}, bill, { deletedAt: now }));
    }

    // Revert enquiries back to COMPLETED
    var enquiries = SheetRepoModule.getAllRows(ENQUIRIES_SHEET);
    enquiries.forEach(function (e) {
      if (e.billId === billId) {
        SheetRepoModule.updateRow(ENQUIRIES_SHEET, e.id, {
          stage: 'COMPLETED',
          billId: '',
          updatedAt: now
        });
        AuditModule.writeAuditLog('enquiries', e.id, 'REVERT_STAGE_COMPLETED', 'BILLING', 'COMPLETED');
      }
    });

    AuditModule.writeAuditLog('bills', billId, 'DELETE_DRAFT_BILL', JSON.stringify(bill), '');
    return { success: true, message: 'Draft bill deleted successfully.' };
  }

  var VERIFIED_SYNTHETIC_BILL_IDS = {
    'BIL-OP-A10F332E8210CF49': true,
    'BIL-OP-CC25B5D18AA11A7A': true,
    'BIL-OP-79E70BC00048B261': true,
    'BIL-OP-93D98A21E1E543A5': true,
    'BIL-OP-D0C58D67BB864D9B': true,
    'BIL-OP-BE2B4B8E5504AD27': true,
    'BIL-OP-D0545C00CB946EE6': true,
  };

  /**
   * Admin-only, narrowly scoped soft-archive for the 7 verified synthetic PROCESSED test bills.
   * Preserves the physical row, bill_items, bill_payments, and audit trail; excludes from active lists via deletedAt.
   */
  function archiveSyntheticBill(payload, sessionToken) {
    var session = SessionModule.requireRole(sessionToken, 'admin');
    if (!payload || !payload.id) throw new Error('Bill ID is required.');
    var billId = String(payload.id);
    if (!VERIFIED_SYNTHETIC_BILL_IDS[billId]) {
      var allowErr = new Error('FORBIDDEN: Only the 7 verified synthetic test bills may be archived via this endpoint.');
      allowErr.code = 'FORBIDDEN';
      throw allowErr;
    }

    var runArchive = function () {
      var bill = getBillRecord(billId);
      if (!bill) throw new Error('Bill not found or already archived: ' + billId);

      SheetRepoModule.validateExpectedUpdatedAt(payload.expectedUpdatedAt);

      var activePayments = (SheetRepoModule.getAllRows('bill_payments') || []).filter(function (p) {
        return String(p.billId) === billId && !p.deletedAt;
      });
      if (activePayments.length > 0) {
        var depErr = new Error('DEPENDENCY_CONFLICT: Cannot archive bill "' + billId + '" while active payments exist.');
        depErr.code = 'DEPENDENCY_CONFLICT';
        throw depErr;
      }

      var now = new Date().toISOString();
      var updated = SheetRepoModule.updateRow(BILLS_SHEET, billId, {
        deletedAt: now,
        updatedAt: now,
      }, session.userId, {
        requireOcc: true,
        expectedUpdatedAt: payload.expectedUpdatedAt,
      });

      AuditModule.writeAuditLog('bills', billId, 'ARCHIVE_SYNTHETIC_TEST_BILL', JSON.stringify(bill), JSON.stringify(updated), session.userId);
      return { success: true, id: billId, archived: true, deletedAt: now };
    };

    if (typeof SheetRepoModule !== 'undefined' && typeof SheetRepoModule.withScriptLock === 'function') {
      return SheetRepoModule.withScriptLock('bill_archiveSynthetic:' + billId, runArchive);
    }
    return runArchive();
  }

  /**
   * Atomically processes a bill allocating FY bill number <seq>/<FY>
   */
  function processBill(payload) {
    if (!payload || !payload.id) throw new Error('Bill ID is required to process bill.');

    var lock = LockService.getScriptLock();
    try {
      lock.waitLock(10000);
    } catch (e) {
      throw new Error('System busy during bill processing. Please try again.');
    }

    try {
      var bill = getBillRecord(payload.id);
      if (!bill) throw new Error('Bill not found.');
      if (bill.status === 'PROCESSED') throw new Error('Bill is already processed with number ' + bill.billNumber);

      var items = SheetRepoModule.getAllRows(BILL_ITEMS_SHEET).filter(function (it) {
        return it.billId === payload.id && !it.deletedAt;
      });

      if (!items || items.length === 0) {
        throw new Error('Cannot process a bill without line items.');
      }

      var totalPaise = 0;
      items.forEach(function (it) {
        totalPaise = FinanceUtils.addPaise(totalPaise, FinanceUtils.parseToPaise(it.amount, { allowNegative: true, allowZero: true }));
      });
      var totalAmount = FinanceUtils.paiseToRupeesNumber(totalPaise);
      if (totalPaise <= 0) {
        throw new Error('Cannot process a bill with total amount of zero.');
      }

      var billingDate = payload.billingDate || bill.billingDate || new Date().toISOString().substring(0, 10);
      var fy = FinancialYearModule.getFinancialYear(billingDate);
      var settings = SettingsModule.getSettings();

      // Read and increment sequence in number_sequences
      var seqRows = SheetRepoModule.getAllRows(NUMBER_SEQ_SHEET);
      var seqKey = 'bill_' + fy;
      var existingSeqRow = null;

      for (var i = 0; i < seqRows.length; i++) {
        if (seqRows[i].sequenceKey === seqKey) {
          existingSeqRow = seqRows[i];
          break;
        }
      }

      var nextSeq = 0;
      if (existingSeqRow) {
        nextSeq = (parseInt(existingSeqRow.currentValue, 10) || 0) + 1;
        SheetRepoModule.updateRow(NUMBER_SEQ_SHEET, existingSeqRow.id || seqKey, {
          currentValue: nextSeq,
          updatedAt: new Date().toISOString()
        });
      } else {
        nextSeq = settings.billStartNumber || 1;
        SheetRepoModule.insertRow(NUMBER_SEQ_SHEET, {
          id: seqKey,
          sequenceKey: seqKey,
          financialYear: fy,
          currentValue: nextSeq,
          updatedAt: new Date().toISOString()
        });
      }

      var billNumber = nextSeq + '/' + fy;
      var now = new Date().toISOString();

      var snapshotJson = bill.companySnapshotJson || '';
      if (!snapshotJson) {
        try {
          if (typeof SettingsModule !== 'undefined' && typeof SettingsModule.getSettings === 'function') {
            var pSet = SettingsModule.getSettings();
            var pComp = SheetRepoModule.getRowById('companies', bill.companyId);
            snapshotJson = JSON.stringify({
              companyId: bill.companyId,
              companyName: (pComp && pComp.name) || pSet.companyName || '',
              address: pSet.address || '',
              phone: pSet.phone || '',
              email: pSet.email || '',
              gstin: pSet.gstin || '',
              pan: pSet.pan || '',
              bankName: pSet.bankName || '',
              accountNumber: pSet.accountNumber !== undefined && pSet.accountNumber !== null ? String(pSet.accountNumber) : '',
              ifscCode: pSet.ifscCode || '',
              branch: pSet.branch || '',
              capturedAt: now,
            });
          }
        } catch (sErr) {
          console.warn('[BillingModule] Unable to capture companySnapshotJson during processBill:', sErr && sErr.message ? sErr.message : sErr);
        }
      }

      if (typeof SheetRepoModule.ensureSchemaColumns === 'function') {
        SheetRepoModule.ensureSchemaColumns(BILLS_SHEET);
      }

      var procPayments = (SheetRepoModule.getAllRows('bill_payments') || []).filter(function (p) {
        return String(p.billId) === String(bill.id) && !p.deletedAt;
      });
      var procTotals = FinanceUtils.computeBillTotals({
        items: items,
        payments: procPayments,
        totalAmount: totalAmount,
      });

      var updatedFields = {
        billNumber: billNumber,
        billSeq: nextSeq,
        financialYear: fy,
        status: 'PROCESSED',
        billingDate: billingDate,
        totalAmount: procTotals.totalAmount,
        paidAmount: procTotals.paidAmount,
        pendingAmount: procTotals.pendingAmount,
        outstandingAmount: procTotals.outstandingAmount,
        paymentStatus: procTotals.paymentStatus,
        remarks: payload.remarks !== undefined ? payload.remarks : bill.remarks,
        companySnapshotJson: snapshotJson,
        processedAt: now,
        updatedAt: now
      };

      SheetRepoModule.updateRow(BILLS_SHEET, bill.id, updatedFields);

      // Advance enquiries stage to PROCESSED
      var enquiries = SheetRepoModule.getAllRows(ENQUIRIES_SHEET);
      enquiries.forEach(function (e) {
        if (e.billId === bill.id) {
          SheetRepoModule.updateRow(ENQUIRIES_SHEET, e.id, {
            stage: 'PROCESSED',
            updatedAt: now
          });
          AuditModule.writeAuditLog('enquiries', e.id, 'MOVE_STAGE_PROCESSED', e.stage, 'PROCESSED');
        }
      });

      AuditModule.writeAuditLog('bills', bill.id, 'PROCESS_BILL', JSON.stringify(bill), JSON.stringify(updatedFields));

      return getBill(bill.id);
    } finally {
      lock.releaseLock();
    }
  }

  /**
   * Updates a processed bill (line items / remarks / billing date) preserving bill number.
   * Pre-validates OCC and all line-item amounts before any write, and recalculates
   * totalAmount, paidAmount, pendingAmount, outstandingAmount, and paymentStatus in integer paise.
   */
  function updateProcessed(payload, sagaOpts) {
    sagaOpts = sagaOpts || {};
    if (!payload || !payload.id) throw new Error('Bill ID is required to update processed bill.');

    var hasJournal = typeof OperationJournalModule !== 'undefined' && Boolean(sagaOpts.operationId);
    var opId = sagaOpts.operationId || '';

    var runUpdate = function () {
      var existingJournal = hasJournal ? OperationJournalModule.getEntry(opId) : null;
      if (existingJournal) {
        if (existingJournal.status === 'RECONCILIATION_REQUIRED') {
          var recErr = new Error('RECONCILIATION_REQUIRED: Operation ' + opId + ' requires manual reconciliation.');
          recErr.code = 'RECONCILIATION_REQUIRED';
          throw recErr;
        }
        if (existingJournal.status === 'COMPENSATED') {
          var compErr = new Error('OPERATION_COMPENSATED: Operation ' + opId + ' was previously compensated.');
          compErr.code = 'OPERATION_COMPENSATED';
          throw compErr;
        }
        if (existingJournal.status === 'COMPLETED') {
          return getBill(payload.id);
        }
      }

      var bill = getBillRecord(payload.id);
      if (!bill) throw new Error('Bill not found.');
      if (bill.status !== 'PROCESSED') throw new Error('Only PROCESSED bills can use updateProcessed.');

      var isResumingPastOcc = existingJournal &&
        (existingJournal.currentStep === 'OLD_ITEMS_DELETED' ||
         existingJournal.currentStep === 'NEW_ITEMS_INSERTED' ||
         existingJournal.currentStep === 'HEADER_UPDATED');

      // 1. Validate OCC strictly BEFORE any bill_items delete/insert writes
      var expectedMs = SheetRepoModule.validateExpectedUpdatedAt(payload.expectedUpdatedAt);
      if (!isResumingPastOcc) {
        var currentUpdatedMs = bill.updatedAt ? new Date(bill.updatedAt).getTime() : NaN;
        if (isNaN(currentUpdatedMs) || Math.abs(currentUpdatedMs - expectedMs) > 1000) {
          var occErr = new Error('CONCURRENCY_CONFLICT: Bill "' + bill.id + '" was modified by another user. Please refresh and retry.');
          occErr.code = 'CONCURRENCY_CONFLICT';
          throw occErr;
        }
      }

      // 2. Validate billing date FY consistency
      var newDate = payload.billingDate || bill.billingDate;
      var newFy = FinancialYearModule.getFinancialYear(newDate);
      if (newFy !== bill.financialYear) {
        throw new Error('Cannot change billing date to a different financial year (' + newFy + '). Original FY is ' + bill.financialYear);
      }

      // 3. Pre-validate all proposed line items strictly BEFORE deleting existing items
      var validatedItems = null;
      var newTotalPaise = FinanceUtils.parseOptionalStoredToPaise(bill.totalAmount, { allowNegative: false });
      var idPrefix = opId ? ('BIT-' + opId + '-') : ('BIT-' + bill.id + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6) + '-');
      if (payload.items !== undefined) {
        if (!Array.isArray(payload.items) || payload.items.length === 0) {
          throw new Error('Processed bill must contain at least one valid line item.');
        }
        newTotalPaise = 0;
        validatedItems = payload.items.map(function (item, index) {
          if (!item || typeof item !== 'object') {
            throw new Error('Invalid bill item at index ' + index + '.');
          }
          var amtPaise = FinanceUtils.parseToPaise(item.amount, { allowNegative: true, allowZero: true });
          newTotalPaise = FinanceUtils.addPaise(newTotalPaise, amtPaise);
          return {
            id: idPrefix + (index + 1),
            enquiryId: item.enquiryId || '',
            description: item.description || 'Line Item',
            amount: FinanceUtils.paiseToRupeesNumber(amtPaise),
            sortOrder: index + 1,
          };
        });
        if (newTotalPaise < 0) {
          throw new Error('Bill total amount cannot be negative.');
        }
      }

      var allItemsBefore = SheetRepoModule.getAllRows(BILL_ITEMS_SHEET) || [];
      var existingBillItems = allItemsBefore.filter(function (it) {
        return it.billId === bill.id && !it.deletedAt;
      });

      // Reserve operation journal BEFORE any destructive write
      if (hasJournal && !existingJournal) {
        existingJournal = OperationJournalModule.reserveEntry({
          operationId: opId,
          operationType: 'bill.updateProcessed',
          idempotencyKey: sagaOpts.idempotencyKey || '',
          requestHash: sagaOpts.requestHash || '',
          billId: bill.id,
          expectedItemIds: validatedItems ? validatedItems.map(function (it) { return it.id; }) : [],
          enquirySnapshots: {
            beforeBill: Object.assign({}, bill),
            beforeItems: existingBillItems.map(function (it) { return Object.assign({}, it); }),
          },
          ownerToken: sagaOpts.ownerToken || '',
        });
      }

      var oldValue = JSON.stringify(bill);
      var now = new Date().toISOString();

      // 4. Replace bill items only after OCC, item validations, and journal reservation pass
      if (validatedItems) {
        if (!existingJournal || existingJournal.currentStep === 'JOURNAL_RESERVED') {
          existingBillItems.forEach(function (it) {
            if (String(it.id).indexOf(idPrefix) !== 0) {
              SheetRepoModule.deleteRow(BILL_ITEMS_SHEET, it.id);
            }
          });
          if (hasJournal) {
            existingJournal = OperationJournalModule.advanceStep(opId, 'OLD_ITEMS_DELETED', 'IN_PROGRESS', 'Deleted ' + existingBillItems.length + ' old bill_items');
          }
        }

        if (!existingJournal || existingJournal.currentStep === 'OLD_ITEMS_DELETED') {
          var currentItems = SheetRepoModule.getAllRows(BILL_ITEMS_SHEET) || [];
          var existingIdsMap = {};
          currentItems.forEach(function (it) {
            if (!it.deletedAt && it.billId === bill.id) existingIdsMap[String(it.id)] = true;
          });

          validatedItems.forEach(function (vItem) {
            if (!existingIdsMap[String(vItem.id)]) {
              SheetRepoModule.insertRow(BILL_ITEMS_SHEET, {
                id: vItem.id,
                billId: bill.id,
                enquiryId: vItem.enquiryId,
                description: vItem.description,
                amount: vItem.amount,
                sortOrder: vItem.sortOrder,
                createdAt: now,
                updatedAt: now
              });
            }
          });
          if (hasJournal) {
            existingJournal = OperationJournalModule.advanceStep(opId, 'NEW_ITEMS_INSERTED', 'IN_PROGRESS', 'Inserted ' + validatedItems.length + ' replacement bill_items');
          }
        }

        bill.totalAmount = FinanceUtils.paiseToRupeesNumber(newTotalPaise);
      }

      // 5. Recompute authoritative paidAmount, pendingAmount, and paymentStatus in integer paise
      var allPayments = SheetRepoModule.getAllRows('bill_payments') || [];
      var billPayments = allPayments.filter(function (p) {
        return String(p.billId) === String(bill.id) && !p.deletedAt;
      });
      var totalPaidPaise = billPayments.reduce(function (sum, p) {
        return FinanceUtils.addPaise(sum, FinanceUtils.parseOptionalStoredToPaise(p.amount, { allowNegative: false }));
      }, 0);
      var pendingPaise = Math.max(0, FinanceUtils.subPaise(newTotalPaise, totalPaidPaise));
      var paymentStatus = 'UNPAID';
      if (totalPaidPaise >= newTotalPaise && newTotalPaise > 0) {
        paymentStatus = 'PAID';
      } else if (totalPaidPaise > 0) {
        paymentStatus = 'PARTIAL';
      }

      var upTotals = FinanceUtils.computeBillTotals({
        totalAmount: FinanceUtils.paiseToRupeesNumber(newTotalPaise),
        payments: billPayments,
      });

      bill.paidAmount = upTotals.paidAmount;
      bill.pendingAmount = upTotals.pendingAmount;
      bill.outstandingAmount = upTotals.outstandingAmount;
      bill.paymentStatus = upTotals.paymentStatus;
      if (payload.remarks !== undefined) bill.remarks = payload.remarks;
      bill.billingDate = newDate;
      bill.updatedAt = now;

      if (!existingJournal || existingJournal.currentStep !== 'HEADER_UPDATED') {
        SheetRepoModule.updateRow(BILLS_SHEET, bill.id, bill, undefined, {
          requireOcc: !isResumingPastOcc,
          expectedUpdatedAt: payload.expectedUpdatedAt,
        });

        // Verify authoritative bill header and item totals before marking HEADER_UPDATED
        var verifiedBill = getBillRecord(bill.id);
        var verifiedItems = (SheetRepoModule.getAllRows(BILL_ITEMS_SHEET) || []).filter(function (it) {
          return it.billId === bill.id && !it.deletedAt;
        });
        var verifiedItemsPaise = verifiedItems.reduce(function (sum, it) {
          return FinanceUtils.addPaise(sum, FinanceUtils.parseToPaise(it.amount, { allowNegative: true, allowZero: true }));
        }, 0);
        var verifiedHeaderPaise = verifiedBill ? FinanceUtils.parseOptionalStoredToPaise(verifiedBill.totalAmount, { allowNegative: false }) : -1;
        if (!verifiedBill || verifiedHeaderPaise !== newTotalPaise || (validatedItems && verifiedItemsPaise !== newTotalPaise)) {
          if (hasJournal) {
            OperationJournalModule.markReconciliationRequired(opId, 'Header/items total verification failed after header update');
          }
          var verErr = new Error('RECONCILIATION_REQUIRED: Processed bill total verification failed.');
          verErr.code = 'RECONCILIATION_REQUIRED';
          throw verErr;
        }
        if (hasJournal) {
          existingJournal = OperationJournalModule.advanceStep(opId, 'HEADER_UPDATED', 'IN_PROGRESS', 'Bills header updated and verified');
        }
      }

      try {
        AuditModule.writeAuditLog('bills', bill.id, 'UPDATE_PROCESSED_BILL', oldValue, JSON.stringify(bill));
      } catch (auditErr) {
        if (hasJournal) {
          OperationJournalModule.markReconciliationRequired(opId, 'Audit log write failed after header update: ' + (auditErr && auditErr.message ? auditErr.message : ''));
        }
        throw auditErr;
      }

      if (hasJournal) {
        OperationJournalModule.markCompleted(opId, 'Processed bill update and audit verified');
      }

      return getBill(bill.id);
    };

    if (typeof SheetRepoModule !== 'undefined' && typeof SheetRepoModule.withScriptLock === 'function') {
      return SheetRepoModule.withScriptLock('bill_updateProcessed:' + payload.id, runUpdate);
    }
    return runUpdate();
  }

  function recoverUpdateProcessed(operationId) {
    if (typeof OperationJournalModule === 'undefined' || !operationId) {
      return { recovered: false, reason: 'Operation journal unavailable' };
    }
    var entry = OperationJournalModule.getEntry(operationId);
    if (!entry) return { recovered: false, reason: 'No journal entry found' };
    if (entry.status === 'COMPLETED' || entry.status === 'COMPENSATED') {
      return { recovered: true, status: entry.status, billId: entry.billId };
    }

    var runRecover = function () {
      var freshEntry = OperationJournalModule.getEntry(operationId);
      if (!freshEntry) return { recovered: false, reason: 'No journal entry found' };
      if (freshEntry.status === 'COMPLETED' || freshEntry.status === 'COMPENSATED') {
        return { recovered: true, status: freshEntry.status, billId: freshEntry.billId };
      }

      var snap = {};
      try { snap = JSON.parse(freshEntry.enquirySnapshotsJson || '{}'); } catch (e) { console.warn('[BillingModule] Invalid enquirySnapshotsJson during recovery:', e && e.message ? e.message : e); }
      var beforeBill = snap.beforeBill || null;
      var beforeItems = Array.isArray(snap.beforeItems) ? snap.beforeItems : [];
      var currentBill = getBillRecord(freshEntry.billId);

      if (!currentBill || !beforeBill) {
        OperationJournalModule.markReconciliationRequired(operationId, 'Missing bill or before-snapshot during recovery');
        return { recovered: false, reconciliationRequired: true };
      }

      if (freshEntry.currentStep === 'HEADER_UPDATED') {
        var hdrItems = (SheetRepoModule.getAllRows(BILL_ITEMS_SHEET) || []).filter(function (it) {
          return it.billId === currentBill.id && !it.deletedAt;
        });
        var hdrItemsPaise = hdrItems.reduce(function (sum, it) {
          return FinanceUtils.addPaise(sum, FinanceUtils.parseToPaise(it.amount, { allowNegative: true, allowZero: true }));
        }, 0);
        var hdrTotalPaise = FinanceUtils.parseOptionalStoredToPaise(currentBill.totalAmount, { allowNegative: false });
        if (hdrItemsPaise === hdrTotalPaise) {
          AuditModule.writeAuditLog('bills', currentBill.id, 'UPDATE_PROCESSED_BILL_RECOVERED', JSON.stringify(beforeBill), JSON.stringify(currentBill));
          OperationJournalModule.markCompleted(operationId, 'Completed audit and finalized HEADER_UPDATED operation');
          return { recovered: true, status: 'COMPLETED', billId: currentBill.id };
        }
        OperationJournalModule.markReconciliationRequired(operationId, 'Header/items mismatch on HEADER_UPDATED recovery');
        return { recovered: false, reconciliationRequired: true };
      }

      // Check ownership: if bill.updatedAt changed externally, do NOT blindly compensate
      if (String(currentBill.updatedAt) !== String(beforeBill.updatedAt)) {
        OperationJournalModule.markReconciliationRequired(operationId, 'Bill modified by another operation during recovery');
        return { recovered: false, reconciliationRequired: true };
      }

      // Safe compensation for JOURNAL_RESERVED / OLD_ITEMS_DELETED / NEW_ITEMS_INSERTED:
      // 1. Delete partial replacement items owned by this operation
      var idPrefix = 'BIT-' + operationId + '-';
      var allItems = SheetRepoModule.getAllRows(BILL_ITEMS_SHEET) || [];
      allItems.forEach(function (it) {
        if (it.billId === currentBill.id && !it.deletedAt && String(it.id).indexOf(idPrefix) === 0) {
          SheetRepoModule.deleteRow(BILL_ITEMS_SHEET, it.id);
        }
      });

      // 2. Restore missing beforeItems
      var afterDelItems = SheetRepoModule.getAllRows(BILL_ITEMS_SHEET) || [];
      var activeIds = {};
      afterDelItems.forEach(function (it) {
        if (!it.deletedAt) activeIds[String(it.id)] = true;
      });
      var now = new Date().toISOString();
      beforeItems.forEach(function (orig) {
        if (!activeIds[String(orig.id)]) {
          SheetRepoModule.insertRow(BILL_ITEMS_SHEET, {
            id: orig.id,
            billId: currentBill.id,
            enquiryId: orig.enquiryId || '',
            description: orig.description || 'Line Item',
            amount: orig.amount,
            sortOrder: orig.sortOrder || 1,
            createdAt: orig.createdAt || now,
            updatedAt: now
          });
        }
      });

      // 3. Verify restored items match beforeBill.totalAmount
      var restoredItems = (SheetRepoModule.getAllRows(BILL_ITEMS_SHEET) || []).filter(function (it) {
        return it.billId === currentBill.id && !it.deletedAt;
      });
      var restoredPaise = restoredItems.reduce(function (sum, it) {
        return FinanceUtils.addPaise(sum, FinanceUtils.parseToPaise(it.amount, { allowNegative: true, allowZero: true }));
      }, 0);
      var origTotalPaise = FinanceUtils.parseOptionalStoredToPaise(beforeBill.totalAmount, { allowNegative: false });
      if (restoredPaise !== origTotalPaise) {
        OperationJournalModule.markReconciliationRequired(operationId, 'Restored items sum mismatch during compensation');
        return { recovered: false, reconciliationRequired: true };
      }

      OperationJournalModule.markCompensated(operationId, 'Restored original bill_items after interrupted updateProcessed');
      return { recovered: true, status: 'COMPENSATED', billId: currentBill.id };
    };

    if (typeof SheetRepoModule !== 'undefined' && typeof SheetRepoModule.withScriptLock === 'function') {
      return SheetRepoModule.withScriptLock('bill_updateProcessed:' + entry.billId, runRecover);
    }
    return runRecover();
  }

  /**
   * Helper to retrieve raw bill row
   */
  function getBillRecord(id) {
    var rows = SheetRepoModule.getAllRows(BILLS_SHEET);
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].id === id && !rows[i].deletedAt) return rows[i];
    }
    return null;
  }

  /**
   * Retrieves full bill details (bill, line items, linked enquiries)
   */
  function getBill(id) {
    var bill = getBillRecord(id);
    if (!bill) throw new Error('Bill not found: ' + id);

    var items = SheetRepoModule.getAllRows(BILL_ITEMS_SHEET).filter(function (it) {
      return it.billId === id && !it.deletedAt;
    });

    var billPayments = (SheetRepoModule.getAllRows('bill_payments') || []).filter(function (p) {
      return String(p.billId) === String(id) && !p.deletedAt;
    });
    var authTotals = FinanceUtils.computeBillTotals({
      totalAmount: bill.totalAmount,
      taxAmount: bill.taxAmount,
      subtotal: bill.subtotal,
      payments: billPayments.length > 0 ? billPayments : undefined,
      paidAmount: billPayments.length > 0 ? undefined : bill.paidAmount,
    });

    var enquiries = SheetRepoModule.getAllRows(ENQUIRIES_SHEET).filter(function (e) {
      return e.billId === id && !e.deletedAt;
    });

    var companies = SheetRepoModule.getAllRows('companies');
    var clients = SheetRepoModule.getAllRows('clients');

    var companyName = (companies.find(function (c) { return c.id === bill.companyId; }) || {}).name || bill.companyId;
    var clientName = (clients.find(function (c) { return c.id === bill.clientId; }) || {}).name || bill.clientId;

    return {
      id: bill.id,
      billNumber: bill.billNumber || '',
      billSeq: parseInt(bill.billSeq, 10) || 0,
      financialYear: bill.financialYear || '',
      status: bill.status || 'DRAFT',
      billingDate: bill.billingDate || '',
      companyId: bill.companyId || '',
      companyName: companyName,
      clientId: bill.clientId || '',
      clientName: clientName,
      subtotal: authTotals.subtotal,
      taxAmount: authTotals.taxAmount,
      totalAmount: authTotals.totalAmount,
      paidAmount: authTotals.paidAmount,
      pendingAmount: authTotals.pendingAmount,
      outstandingAmount: authTotals.outstandingAmount,
      paymentStatus: authTotals.paymentStatus,
      remarks: bill.remarks || '',
      companySnapshotJson: bill.companySnapshotJson || '',
      processedAt: bill.processedAt || '',
      createdAt: bill.createdAt || '',
      updatedAt: bill.updatedAt || '',
      items: items,
      enquiries: enquiries
    };
  }

  /**
   * Lists bills with search, pagination, and multi-filters
   */
  function listBills(params) {
    params = params || {};
    var bills = SheetRepoModule.getAllRows(BILLS_SHEET).filter(function (b) { return !b.deletedAt; });
    var companies = SheetRepoModule.getAllRows('companies');
    var clients = SheetRepoModule.getAllRows('clients');

    var companyMap = {};
    companies.forEach(function (c) { companyMap[c.id] = c.name; });
    var clientMap = {};
    clients.forEach(function (c) { clientMap[c.id] = c.name; });

    // Filters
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
    if (params.search) {
      var q = String(params.search).toLowerCase();
      bills = bills.filter(function (b) {
        return (
          (b.billNumber || '').toLowerCase().indexOf(q) !== -1 ||
          (b.id || '').toLowerCase().indexOf(q) !== -1 ||
          (companyMap[b.companyId] || '').toLowerCase().indexOf(q) !== -1 ||
          (clientMap[b.clientId] || '').toLowerCase().indexOf(q) !== -1
        );
      });
    }
    if (params.dateFrom) {
      bills = bills.filter(function (b) {
        var dStr = String(b.billingDate || b.createdAt || '').trim();
        var m = dStr.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})/);
        var ymd = m ? (m[3] + '-' + (m[2].length === 1 ? '0' + m[2] : m[2]) + '-' + (m[1].length === 1 ? '0' + m[1] : m[1])) : dStr.split('T')[0];
        return ymd >= String(params.dateFrom).split('T')[0];
      });
    }
    if (params.dateTo) {
      bills = bills.filter(function (b) {
        var dStr = String(b.billingDate || b.createdAt || '').trim();
        var m = dStr.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})/);
        var ymd = m ? (m[3] + '-' + (m[2].length === 1 ? '0' + m[2] : m[2]) + '-' + (m[1].length === 1 ? '0' + m[1] : m[1])) : dStr.split('T')[0];
        return ymd <= String(params.dateTo).split('T')[0];
      });
    }

    // Sort newest first by sequence number and timestamp
    bills.sort(function (a, b) {
      var seqA = parseInt(a.billSeq, 10) || 0;
      var seqB = parseInt(b.billSeq, 10) || 0;
      if (seqA !== seqB) return seqB - seqA;
      var timeA = new Date(a.createdAt || a.billingDate || 0).getTime();
      var timeB = new Date(b.createdAt || b.billingDate || 0).getTime();
      return timeB - timeA;
    });

    // Aggregate totals in integer paise
    var grandTotalPaise = 0;
    bills.forEach(function (b) {
      grandTotalPaise = FinanceUtils.addPaise(grandTotalPaise, FinanceUtils.parseOptionalStoredToPaise(b.totalAmount, { allowNegative: false }));
    });
    var grandTotal = FinanceUtils.paiseToRupeesNumber(grandTotalPaise);

    // Pagination
    var page = parseInt(params.page, 10) || 1;
    var limit = parseInt(params.limit, 10) || 20;
    var total = bills.length;
    var startIndex = (page - 1) * limit;
    var paginated = bills.slice(startIndex, startIndex + limit);

    var allPaymentsForList = SheetRepoModule.getAllRows('bill_payments') || [];
    var items = paginated.map(function (b) {
      var bPays = allPaymentsForList.filter(function (p) {
        return String(p.billId) === String(b.id) && !p.deletedAt;
      });
      var ct = FinanceUtils.computeBillTotals({
        totalAmount: b.totalAmount,
        taxAmount: b.taxAmount,
        subtotal: b.subtotal,
        payments: bPays.length > 0 ? bPays : undefined,
        paidAmount: bPays.length > 0 ? undefined : b.paidAmount,
      });
      return {
        id: b.id,
        billNumber: b.billNumber || 'DRAFT',
        billSeq: parseInt(b.billSeq, 10) || 0,
        financialYear: b.financialYear || '',
        status: b.status || 'DRAFT',
        billingDate: b.billingDate || '',
        companyId: b.companyId || '',
        companyName: companyMap[b.companyId] || b.companyId || '',
        clientId: b.clientId || '',
        clientName: clientMap[b.clientId] || b.clientId || '',
        subtotal: ct.subtotal,
        taxAmount: ct.taxAmount,
        totalAmount: ct.totalAmount,
        paidAmount: ct.paidAmount,
        pendingAmount: ct.pendingAmount,
        outstandingAmount: ct.outstandingAmount,
        paymentStatus: ct.paymentStatus,
        remarks: b.remarks || '',
        companySnapshotJson: b.companySnapshotJson || '',
        processedAt: b.processedAt || '',
        createdAt: b.createdAt || ''
      };
    });

    return {
      items: items,
      total: total,
      grandTotal: grandTotal,
      page: page,
      limit: limit,
      totalPages: Math.ceil(total / limit) || 1,
      companies: companies.filter(function (c) { return !c.deletedAt && c.status !== 'INACTIVE'; }).map(function (c) { return { id: c.id, name: c.name }; }),
      clients: clients.filter(function (c) { return !c.deletedAt && c.status !== 'INACTIVE'; }).map(function (c) { return { id: c.id, name: c.name }; })
    };
  }

  return {
    listPending: listPending,
    createBill: createBill,
    compensateBillSaga: compensateBillSaga,
    deleteDraft: deleteDraft,
    archiveSyntheticBill: archiveSyntheticBill,
    processBill: processBill,
    updateProcessed: updateProcessed,
    recoverUpdateProcessed: recoverUpdateProcessed,
    getBill: getBill,
    listBills: listBills
  };
})();

if (typeof module !== 'undefined') {
  module.exports = BillingModule;
}
