/**
 * Transport & Logistics Management System (TMS) - Google Apps Script Backend
 * Phase 2 - Project Scaffolding & Health Check
 */

function runIdempotentAction(action, payload, sessionToken, targetSheet, isMultiStep, handlerFn, opts) {
  const session = SessionModule.requireSession(sessionToken);
  const rawKey = payload && payload.idempotencyKey;
  const cleanPayload = Object.assign({}, payload || {});
  delete cleanPayload.idempotencyKey;
  delete cleanPayload._preparedId;
  const extraOpts = opts || {};

  return IdempotencyModule.executeWithIdempotency({
    action: action,
    actorId: session.userId,
    idempotencyKey: rawKey,
    payload: cleanPayload,
    targetSheet: targetSheet,
    isMultiStep: isMultiStep,
    deriveTargetId: extraOpts.deriveTargetId,
    verifyTargetFn: extraOpts.verifyTargetFn,
    checkAmbiguousPartialFn: extraOpts.checkAmbiguousPartialFn,
    isRetryableFailureFn: extraOpts.isRetryableFailureFn,
    executeFn: function (operationId, targetRecordId, execCtx) {
      const execPayload = Object.assign({}, cleanPayload);
      if (targetRecordId) execPayload._preparedId = targetRecordId;
      return handlerFn(execPayload, operationId, execCtx);
    },
  });
}

// Action Handler Registry
const ACTION_HANDLERS = {
  health: handleHealthCheck,
  setup: function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    return createAllSheets();
  },
  seedDev: function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    return seedDevData();
  },
  runTests: function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    return runAllTests();
  },
  runVendorTests: function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    TestHarness.reset();
    testVendorSuite();
    const passed = TestHarness.results.filter((r) => r.passed).length;
    const total = TestHarness.results.length;
    return {
      success: passed === total,
      total,
      passed,
      failed: total - passed,
      results: TestHarness.results,
    };
  },
  // Auth Module Actions
  'auth.login': function(payload) {
    return AuthModule.login(payload);
  },
  'auth.logout': function(payload, sessionToken) {
    return AuthModule.logout(sessionToken);
  },
  'auth.me': function(payload, sessionToken) {
    return AuthModule.me(sessionToken);
  },
  'auth.changePassword': function(payload, sessionToken) {
    return AuthModule.changePassword(payload, sessionToken);
  },

  // Master Data Generic Actions: Companies
  'companies.list': function(payload, sessionToken) { return MasterDataModule.list('companies', payload, sessionToken); },
  'companies.get': function(payload, sessionToken) { return MasterDataModule.get('companies', payload.id, sessionToken); },
  'companies.create': function(payload, sessionToken) { return MasterDataModule.create('companies', payload, sessionToken); },
  'companies.update': function(payload, sessionToken) { return MasterDataModule.update('companies', payload.id, payload.patch || payload, sessionToken); },
  'companies.deactivate': function(payload, sessionToken) { return MasterDataModule.deactivate('companies', payload.id, sessionToken); },
  'companies.reactivate': function(payload, sessionToken) { return MasterDataModule.reactivate('companies', payload.id, sessionToken, payload && payload.expectedUpdatedAt !== undefined ? { expectedUpdatedAt: payload.expectedUpdatedAt } : undefined); },
  'companies.lookup': function(payload, sessionToken) { return MasterDataModule.lookup('companies', payload, sessionToken); },

  // Master Data Generic Actions: Clients
  'clients.list': function(payload, sessionToken) { return MasterDataModule.list('clients', payload, sessionToken); },
  'clients.get': function(payload, sessionToken) { return MasterDataModule.get('clients', payload.id, sessionToken); },
  'clients.create': function(payload, sessionToken) { return MasterDataModule.create('clients', payload, sessionToken); },
  'clients.update': function(payload, sessionToken) { return MasterDataModule.update('clients', payload.id, payload.patch || payload, sessionToken); },
  'clients.deactivate': function(payload, sessionToken) { return MasterDataModule.deactivate('clients', payload.id, sessionToken); },
  'clients.reactivate': function(payload, sessionToken) { return MasterDataModule.reactivate('clients', payload.id, sessionToken, payload && payload.expectedUpdatedAt !== undefined ? { expectedUpdatedAt: payload.expectedUpdatedAt } : undefined); },
  'clients.lookup': function(payload, sessionToken) { return MasterDataModule.lookup('clients', payload, sessionToken); },

  // Master Data Generic Actions: Vendors
  'vendors.list': function(payload, sessionToken) { return MasterDataModule.list('vendors', payload, sessionToken); },
  'vendors.get': function(payload, sessionToken) { return MasterDataModule.get('vendors', payload.id, sessionToken); },
  'vendors.create': function(payload, sessionToken) { return MasterDataModule.create('vendors', payload, sessionToken); },
  'vendors.update': function(payload, sessionToken) { return MasterDataModule.update('vendors', payload.id, payload.patch || payload, sessionToken); },
  'vendors.deactivate': function(payload, sessionToken) { return MasterDataModule.deactivate('vendors', payload.id, sessionToken); },
  'vendors.reactivate': function(payload, sessionToken) { return MasterDataModule.reactivate('vendors', payload.id, sessionToken, payload && payload.expectedUpdatedAt !== undefined ? { expectedUpdatedAt: payload.expectedUpdatedAt } : undefined); },
  'vendors.lookup': function(payload, sessionToken) { return MasterDataModule.lookup('vendors', payload, sessionToken); },

  // Master Data Generic Actions: Vehicles
  'vehicles.list': function(payload, sessionToken) { return MasterDataModule.list('vehicles', payload, sessionToken); },
  'vehicles.get': function(payload, sessionToken) { return MasterDataModule.get('vehicles', payload.id, sessionToken); },
  'vehicles.create': function(payload, sessionToken) { return MasterDataModule.create('vehicles', payload, sessionToken); },
  'vehicles.update': function(payload, sessionToken) { return MasterDataModule.update('vehicles', payload.id, payload.patch || payload, sessionToken); },
  'vehicles.deactivate': function(payload, sessionToken) { return MasterDataModule.deactivate('vehicles', payload.id, sessionToken); },
  'vehicles.delete': function(payload, sessionToken) { return MasterDataModule.deleteVehicle(payload.id, sessionToken); },
  'vehicles.reactivate': function(payload, sessionToken) { return MasterDataModule.reactivate('vehicles', payload.id, sessionToken, payload && payload.expectedUpdatedAt !== undefined ? { expectedUpdatedAt: payload.expectedUpdatedAt } : undefined); },
  'vehicles.lookup': function(payload, sessionToken) { return MasterDataModule.lookup('vehicles', payload, sessionToken); },
  'vehicles.alerts': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return MasterDataModule.getVehicleExpiryAlerts();
  },

  // Master Data Generic Actions: Drivers
  'drivers.list': function(payload, sessionToken) { return MasterDataModule.list('drivers', payload, sessionToken); },
  'drivers.get': function(payload, sessionToken) { return MasterDataModule.get('drivers', payload.id, sessionToken); },
  'drivers.create': function(payload, sessionToken) { return MasterDataModule.create('drivers', payload, sessionToken); },
  'drivers.update': function(payload, sessionToken) { return MasterDataModule.update('drivers', payload.id, payload.patch || payload, sessionToken); },
  'drivers.deactivate': function(payload, sessionToken) { return MasterDataModule.deactivate('drivers', payload.id, sessionToken); },
  'drivers.reactivate': function(payload, sessionToken) { return MasterDataModule.reactivate('drivers', payload.id, sessionToken, payload && payload.expectedUpdatedAt !== undefined ? { expectedUpdatedAt: payload.expectedUpdatedAt } : undefined); },
  'drivers.lookup': function(payload, sessionToken) { return MasterDataModule.lookup('drivers', payload, sessionToken); },

  // Containers Actions
  'containers.list': function(payload, sessionToken) { return MasterDataModule.list('containers', payload, sessionToken); },
  'containers.get': function(payload, sessionToken) { return MasterDataModule.get('containers', payload.id, sessionToken); },
  'containers.create': function(payload, sessionToken) { return MasterDataModule.create('containers', payload, sessionToken); },
  'containers.update': function(payload, sessionToken) { return MasterDataModule.update('containers', payload.id, payload.patch || payload, sessionToken); },
  'containers.deactivate': function(payload, sessionToken) { return MasterDataModule.deactivate('containers', payload.id, sessionToken); },
  'containers.reactivate': function(payload, sessionToken) { return MasterDataModule.reactivate('containers', payload.id, sessionToken, payload && payload.expectedUpdatedAt !== undefined ? { expectedUpdatedAt: payload.expectedUpdatedAt } : undefined); },
  'containers.lookup': function(payload, sessionToken) { return MasterDataModule.lookup('containers', payload, sessionToken); },


  // Enquiry Module Actions
  'enquiry.create': function(payload, sessionToken) {
    return runIdempotentAction('enquiry.create', payload, sessionToken, 'enquiries', true, function(clean) {
      return EnquiryModule.create(clean, sessionToken);
    }, {
      deriveTargetId: function(opId) { return 'ENQ-' + opId; },
      checkAmbiguousPartialFn: function(enqId) {
        var hasMov = SheetRepo.getAllRows('movements', true).some(function(m) { return m.enquiryId === enqId; });
        var hasStg = SheetRepo.getAllRows('stage_history', true).some(function(s) { return s.enquiryId === enqId; });
        var hasExp = SheetRepo.getAllRows('loading_expenses', true).some(function(e) { return e.enquiryId === enqId; });
        return hasMov || hasStg || hasExp;
      },
      verifyTargetFn: function(enq, params) {
        var mov = SheetRepo.getAllRows('movements', true).find(function(m) { return m.enquiryId === enq.id; });
        var stg = SheetRepo.getAllRows('stage_history', true).find(function(s) { return s.enquiryId === enq.id; });
        if (!mov || !stg) return { state: 'AMBIGUOUS' };
        var p = params.payload || {};
        var exps = SheetRepo.getAllRows('loading_expenses', true).filter(function(e) {
          return e.enquiryId === enq.id && e.source === 'ENQUIRY';
        });
        if ((parseFloat(p.dieselAmount) || 0) > 0 && !exps.some(function(e) { return e.category === 'Diesel'; })) {
          return { state: 'AMBIGUOUS' };
        }
        if ((parseFloat(p.haltingAmount) || 0) > 0 && !exps.some(function(e) { return e.category === 'Halting'; })) {
          return { state: 'AMBIGUOUS' };
        }
        return {
          state: 'VALID',
          response: {
            enquiry: enq,
            movement: mov,
            vendorFinance: typeof VendorFinance !== 'undefined' ? VendorFinance.computeVendorPayable(enq) : undefined,
          },
        };
      },
    });
  },
  'enquiry.list': function(payload, sessionToken) { return EnquiryModule.list(payload, sessionToken); },
  'enquiries.bootstrap': function(payload, sessionToken) {
    return {
      enquiries: EnquiryModule.list(payload, sessionToken),
      companies: MasterDataModule.lookup('companies', { limit: 100 }, sessionToken),
      clients: MasterDataModule.lookup('clients', { limit: 100 }, sessionToken),
      vendors: MasterDataModule.lookup('vendors', { limit: 100 }, sessionToken),
    };
  },
  'enquiry.get': function(payload, sessionToken) { return EnquiryModule.get(payload.id, sessionToken); },
  'enquiry.update': function(payload, sessionToken) { return EnquiryModule.update(payload.id, payload.patch || payload, sessionToken); },
  'enquiry.delete': function(payload, sessionToken) { return EnquiryModule.delete(payload.id, sessionToken, { expectedUpdatedAt: payload.expectedUpdatedAt }); },
  'enquiry.updateMovement': function(payload, sessionToken) { return EnquiryModule.updateMovement(payload.id || payload.enquiryId, payload.movement || payload, sessionToken); },
  'enquiry.moveStage': function(payload, sessionToken) { return EnquiryModule.moveStage(payload.id || payload.enquiryId, payload.toStage, payload.remarks, sessionToken); },
  'enquiry.getNextNumbers': function(payload, sessionToken) { return EnquiryModule.getNextNumbers(sessionToken); },

  // Operations Control Actions (Phase 8)
  'operations.movements': function(payload, sessionToken) { return EnquiryModule.operationsMovements(payload, sessionToken); },
  'operations.pending': function(payload, sessionToken) { return EnquiryModule.operationsPending(payload, sessionToken); },
  'operations.completed': function(payload, sessionToken) { return EnquiryModule.operationsCompleted(payload, sessionToken); },

  // Expenses Module Actions (Phase 9)
  'loadingExpense.list': function(payload, sessionToken) { return ExpensesModule.listLoading(payload, sessionToken); },
  'loadingExpense.get': function(payload, sessionToken) { return ExpensesModule.getLoading(payload.id, sessionToken); },
  'loadingExpense.create': function(payload, sessionToken) {
    return runIdempotentAction('loadingExpense.create', payload, sessionToken, 'loading_expenses', false, function(clean) {
      return ExpensesModule.createLoading(clean, sessionToken);
    }, { deriveTargetId: function(opId) { return 'LEXP-' + opId; } });
  },
  'loadingExpense.update': function(payload, sessionToken) { return ExpensesModule.updateLoading(payload.id, payload.patch || payload, sessionToken); },
  'loadingExpense.delete': function(payload, sessionToken) { return ExpensesModule.deleteLoading(payload.id, sessionToken); },

  'generalExpense.list': function(payload, sessionToken) { return ExpensesModule.listGeneral(payload, sessionToken); },
  'generalExpense.get': function(payload, sessionToken) { return ExpensesModule.getGeneral(payload.id, sessionToken); },
  'generalExpense.create': function(payload, sessionToken) {
    return runIdempotentAction('generalExpense.create', payload, sessionToken, 'general_expenses', false, function(clean) {
      return ExpensesModule.createGeneral(clean, sessionToken);
    }, { deriveTargetId: function(opId) { return 'GEXP-' + opId; } });
  },
  'generalExpense.update': function(payload, sessionToken) { return ExpensesModule.updateGeneral(payload.id, payload.patch || payload, sessionToken); },
  'generalExpense.delete': function(payload, sessionToken) { return ExpensesModule.deleteGeneral(payload.id, sessionToken); },

  // Vendor Management Actions (Phase 10)
  'vendorPayment.list': function(payload, sessionToken) { return VendorModule.listPayments(payload, sessionToken); },
  'vendorPayment.get': function(payload, sessionToken) { return VendorModule.getPayment(payload.id, sessionToken); },
  'vendorPayment.create': function(payload, sessionToken) {
    return runIdempotentAction('vendorPayment.create', payload, sessionToken, 'vendor_payments', false, function(clean) {
      return VendorModule.createPayment(clean, sessionToken);
    }, { deriveTargetId: function(opId) { return 'VPAY-' + opId; } });
  },
  'vendorPayment.update': function(payload, sessionToken) { return VendorModule.updatePayment(payload.id, payload.patch || payload, sessionToken); },
  'vendorPayment.delete': function(payload, sessionToken) { return VendorModule.deletePayment(payload.id, sessionToken); },
  'vendor.trips': function(payload, sessionToken) { return VendorModule.getVendorTrips(payload.vendorId || payload.id, sessionToken); },
  'vendor.report': function(payload, sessionToken) { return VendorModule.getVendorReport(payload, sessionToken); },

  // Settings & System Audit Actions (Phase 11)
  'settings.get': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return SettingsModule.getSettings();
  },
  'settings.update': function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    return SettingsModule.updateSettings(payload);
  },
  'settings.uploadSeal': function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    return SettingsModule.uploadSeal(payload);
  },
  'settings.removeSeal': function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    return SettingsModule.removeSeal();
  },
  'settings.uploadSignature': function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    return SettingsModule.uploadSignature(payload);
  },
  'settings.removeSignature': function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    return SettingsModule.removeSignature();
  },
  'settings.previewNextBillNumber': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return SettingsModule.previewNextBillNumber(payload.dateStr);
  },
  'audit.list': function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    return SettingsModule.listAuditLogs(payload);
  },
  'audit.ensureLocations': function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    return AuditModule.ensureAuditLocations();
  },

  // Document Management Actions (Strictly Vehicle Documents)
  'documents.upload': function(payload, sessionToken) { return DocumentServiceModule.uploadVehicleDocuments(payload, sessionToken); },
  'documents.list': function(payload, sessionToken) { return DocumentServiceModule.getVehicleDocuments(payload.vehicleId || payload.entityId, sessionToken); },
  'documents.get': function(payload, sessionToken) { return DocumentServiceModule.getDocument(payload.id || payload.documentId, sessionToken); },
  'documents.content': function(payload, sessionToken) { return DocumentServiceModule.getDocumentContent(payload.id || payload.documentId, sessionToken); },
  'documents.delete': function(payload, sessionToken) { return DocumentServiceModule.deleteDocument(payload.id || payload.documentId, sessionToken); },
  'documents.rename': function(payload, sessionToken) { return DocumentServiceModule.renameDocument(payload.id || payload.documentId, payload.fileName || payload.newName, sessionToken); },
  'documents.folder': function(payload, sessionToken) { return DocumentServiceModule.getVehicleFolderUrl(payload.vehicleId || payload.entityId, sessionToken); },
  'documents.ensureFolder': function(payload, sessionToken) { return DocumentServiceModule.ensureVehicleFolder(payload.vehicleId || payload.entityId, sessionToken); },
  'documents.auth': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return { authorized: DriveServiceModule.isDriveAuthorized() };
  },
  'documents.sync': function(payload, sessionToken) { return DocumentServiceModule.syncPendingDocuments(sessionToken); },

  // Dashboard Module Actions (Phase 18)
  'dashboard.summary': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return DashboardModule.getDashboardSummary(payload);
  },

  // Trashbin Actions (single canonical registrations below — duplicates removed per F-24)
  'trashbin.purge': function(payload, sessionToken) { return TrashbinModule.purge(payload.category, payload.id, sessionToken); },
  'trashbin.ensure': function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    return TrashbinModule.ensureTrashbinSheets();
  },

  // Expense Aliases
  'expenses.general.list': function(payload, sessionToken) { return ExpensesModule.listGeneral(payload, sessionToken); },
  'expenses.loading.list': function(payload, sessionToken) { return ExpensesModule.listLoading(payload, sessionToken); },

  // Master Data Aliases
  'master.customers': function(payload, sessionToken) { return MasterDataModule.list('clients', payload, sessionToken); },
  'master.clients': function(payload, sessionToken) { return MasterDataModule.list('clients', payload, sessionToken); },
  'master.companies': function(payload, sessionToken) { return MasterDataModule.list('companies', payload, sessionToken); },
  'master.vendors': function(payload, sessionToken) { return MasterDataModule.list('vendors', payload, sessionToken); },
  'master.vehicles': function(payload, sessionToken) { return MasterDataModule.list('vehicles', payload, sessionToken); },
  'master.drivers': function(payload, sessionToken) { return MasterDataModule.list('drivers', payload, sessionToken); },
  'master.containers': function(payload, sessionToken) { return MasterDataModule.list('containers', payload, sessionToken); },

  // Billing Module Actions (Phase 12 — F-22 session auth enforced)
  'bill.pending': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return BillingModule.listPending(payload);
  },
  'bill.pending.bootstrap': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return {
      pending: BillingModule.listPending(payload),
      companies: MasterDataModule.lookup('companies', { limit: 100 }, sessionToken),
      clients: MasterDataModule.lookup('clients', { limit: 100 }, sessionToken),
    };
  },
  'bill.create': function(payload, sessionToken) {
    return runIdempotentAction('bill.create', payload, sessionToken, 'bills', true, function(clean, operationId, execCtx) {
      return BillingModule.createBill(clean, {
        operationId: operationId,
        idempotencyKey: execCtx && execCtx.scopedKey,
        requestHash: execCtx && execCtx.requestHash,
        ownerToken: execCtx && execCtx.ownerToken,
      });
    }, {
      deriveTargetId: function(opId) { return 'BIL-' + opId; },
      checkAmbiguousPartialFn: function(billId, opId) {
        if (typeof OperationJournalModule !== 'undefined') {
          var jEntry = OperationJournalModule.getEntry(opId);
          if (jEntry && (jEntry.status === 'RESERVED' || jEntry.status === 'IN_PROGRESS')) {
            return false; // Resumable by saga
          }
          if (jEntry && (jEntry.status === 'RECONCILIATION_REQUIRED' || jEntry.status === 'COMPENSATED')) {
            return true;
          }
        }
        return SheetRepo.getAllRows('bill_items', true).some(function(it) { return it.billId === billId; });
      },
      verifyTargetFn: function(bill, params) {
        var items = SheetRepo.getAllRows('bill_items', true).filter(function(it) { return it.billId === bill.id; });
        var p = params.payload || {};
        var isComplete = items && items.length > 0 &&
          (!Array.isArray(p.items) || p.items.length === 0 || items.length === p.items.length) &&
          Math.abs(items.reduce(function(acc, it) { return acc + (parseFloat(it.amount) || 0); }, 0) - (parseFloat(bill.totalAmount) || 0)) <= 0.05;
        if (isComplete && Array.isArray(p.enquiryIds) && p.enquiryIds.length > 0) {
          var enquiries = SheetRepo.getAllRows('enquiries', true);
          isComplete = p.enquiryIds.every(function(eid) {
            var e = enquiries.find(function(row) { return row.id === eid; });
            return e && e.billId === bill.id && e.stage === 'BILLING';
          });
        }
        if (isComplete) {
          return {
            state: 'VALID',
            response: typeof BillingModule !== 'undefined' && BillingModule.getBill ? BillingModule.getBill(bill.id) : bill,
          };
        }
        if (typeof OperationJournalModule !== 'undefined' && params.operationId) {
          var jEntry = OperationJournalModule.getEntry(params.operationId);
          if (jEntry && (jEntry.status === 'RESERVED' || jEntry.status === 'IN_PROGRESS')) {
            return { state: 'NOT_APPLIED' }; // Safely resume incomplete saga
          }
        }
        return { state: 'AMBIGUOUS' };
      },
    });
  },
  'bill.deleteDraft': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return BillingModule.deleteDraft(payload.id);
  },
  'bill.archiveSynthetic': function(payload, sessionToken) {
    return BillingModule.archiveSyntheticBill(payload, sessionToken);
  },
  'bill.process': function(payload, sessionToken) {
    return runIdempotentAction('bill.process', payload, sessionToken, 'bills', true, function(clean) {
      return BillingModule.processBill(clean);
    }, {
      deriveTargetId: function(_opId, clean) { return clean && clean.id ? String(clean.id) : null; },
    });
  },
  'bill.updateProcessed': function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'operator');
    return runIdempotentAction('bill.updateProcessed', payload, sessionToken, 'bills', true, function(clean, operationId, execCtx) {
      return BillingModule.updateProcessed(clean, {
        operationId: operationId,
        idempotencyKey: payload && payload.idempotencyKey,
        requestHash: execCtx && execCtx.requestHash,
        ownerToken: execCtx && execCtx.ownerToken,
      });
    }, {
      deriveTargetId: function(_opId, clean) { return clean && clean.id ? String(clean.id) : null; },
      verifyTargetFn: function(recoveredTarget, params) {
        if (!recoveredTarget || !params || !params.operationId) return { state: 'NOT_APPLIED' };
        if (typeof OperationJournalModule !== 'undefined') {
          var entry = OperationJournalModule.getEntry(params.operationId);
          if (entry) {
            if (entry.status === 'COMPLETED') {
              return { state: 'VALID', response: BillingModule.getBill(recoveredTarget.id) };
            }
            if (entry.status === 'RECONCILIATION_REQUIRED') {
              return { state: 'AMBIGUOUS' };
            }
          }
        }
        return { state: 'NOT_APPLIED' };
      },
      isRetryableFailureFn: function(_err, operationId) {
        if (typeof OperationJournalModule === 'undefined' || !operationId) return true;
        var entry = OperationJournalModule.getEntry(operationId);
        if (!entry) return true;
        return entry.status === 'RESERVED' || entry.status === 'COMPENSATED';
      },
    });
  },
  'bill.get': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return BillingModule.getBill(payload.id);
  },
  'bill.list': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return BillingModule.listBills(payload);
  },
  'bill.processed.bootstrap': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return {
      bills: BillingModule.listBills(payload),
      companies: MasterDataModule.lookup('companies', { limit: 100 }, sessionToken),
      clients: MasterDataModule.lookup('clients', { limit: 100 }, sessionToken),
    };
  },

  // Reports Module Actions (Phase 16)
  'reports.daily': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return ReportsModule.getDailyReport(payload);
  },
  'reports.company': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return ReportsModule.getCompanyReport(payload);
  },
  'reports.billing': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return ReportsModule.getBillingReport(payload);
  },

  // Excel & Export Module Actions (Phase 17)
  'export.masterXlsx': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return ExportModule.exportMasterXlsx();
  },
  'export.reportCsv': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return ExportModule.exportReportCsv(payload);
  },

  // PDF Module Action (Phase 14)
  'bill.generatePdf': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return PDFModule.generateBillPdf(payload, sessionToken);
  },

  // Client Payments Module Actions (Phase 15)
  'billPayment.list': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return PaymentsModule.list(payload, sessionToken);
  },
  'billPayment.create': function(payload, sessionToken) {
    return runIdempotentAction('billPayment.create', payload, sessionToken, 'bill_payments', true, function(clean) {
      return PaymentsModule.create(clean, sessionToken);
    }, { deriveTargetId: function(opId) { return 'BPAY-' + opId; } });
  },
  'billPayment.update': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return PaymentsModule.update(payload, sessionToken);
  },
  'billPayment.delete': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return PaymentsModule.delete(payload, sessionToken);
  },
  'billPayment.ageing': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return PaymentsModule.ageing(payload, sessionToken);
  },

  // Live Reporting Workbooks Synchronization Actions
  'reporting.syncDailyRow': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return ReportingSyncModule.syncDailyRow(payload);
  },
  'reporting.deleteDailyRow': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return ReportingSyncModule.deleteDailyRow(payload);
  },
  'reporting.syncClientRow': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return ReportingSyncModule.syncClientRow(payload);
  },
  'reporting.deleteClientRow': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return ReportingSyncModule.deleteClientRow(payload);
  },
  'reporting.ensureClientSheet': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return ReportingSyncModule.ensureClientSheet(payload);
  },
  'reporting.syncCompanyRow': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return ReportingSyncModule.syncCompanyRow(payload);
  },
  'reporting.deleteCompanyRow': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return ReportingSyncModule.deleteCompanyRow(payload);
  },
  'reporting.ensureCompanySheet': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return ReportingSyncModule.ensureCompanySheet(payload);
  },
  'reporting.syncBillRow': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return ReportingSyncModule.syncBillRow(payload);
  },
  'reporting.deleteBillRow': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return ReportingSyncModule.deleteBillRow(payload);
  },
  'reporting.initialFullSync': function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    return ReportingSyncModule.initialFullSync(payload);
  },
  'reporting.inspectSchemas': function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    return ReportingSyncModule.inspectSchemas(payload || {});
  },

  // System Seeding & Reset Actions (Admin only)
  'system.resetAndSeedEdgeCases': function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    return seedRealEdgeCaseData(payload);
  },

  // Trashbin & Data Recovery Vault Actions
  'trashbin.list': function(payload, sessionToken) { return TrashbinModule.listTrash(payload, sessionToken); },
  'trashbin.restore': function(payload, sessionToken) { return TrashbinModule.restore(payload.category, payload.id, sessionToken); },

  // Phase 3: Manual Edit Sync & Change Log Actions
  'sync.changes': function(payload, sessionToken) {
    SessionModule.requireSession(sessionToken);
    return ManualEditSync.getRecentChanges(payload && payload.since);
  },
  'sync.installTriggers': function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    return ManualEditSync.installTriggers();
  },

  'integrity.reconcile': function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    return ReportingSync.reconcileIntegrity(payload || {});
  },
  'sessions.pruneExpired': function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    return SessionModule.pruneExpiredSessions();
  },
  'users.roleBackfill': function(payload, sessionToken) {
    var session = SessionModule.requireRole(sessionToken, 'admin');
    var opts = Object.assign({ dryRun: true }, payload || {}, { actorUserId: session.userId });
    return SessionModule.applyUsersRoleBackfill(opts);
  },

  // Phase 7: Four-Workbook Automated Backup & Restore (Admin only + Staging-only fail-closed guard)
  'backup.verifyFolder': function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    BackupModule.assertStagingBackupAuthorized(payload || {});
    return BackupModule.verifyBackupFolder(payload || {});
  },
  'backup.verifyWorkbooks': function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    BackupModule.assertStagingBackupAuthorized();
    return BackupModule.verifyStagingSourceWorkbooks();
  },
  'backup.run': function(payload, sessionToken) {
    var session = SessionModule.requireRole(sessionToken, 'admin');
    var opts = payload || {};
    BackupModule.assertStagingBackupAuthorized(opts);
    opts.initiatedBy = opts.initiatedBy || session.username || session.userId || 'admin';
    return BackupModule.runFourWorkbookBackup(opts);
  },
  'backup.list': function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    BackupModule.assertStagingBackupAuthorized(payload || {});
    return BackupModule.listBackupManifests(payload || {});
  },
  'backup.prune': function(payload, sessionToken) {
    var session = SessionModule.requireRole(sessionToken, 'admin');
    var opts = payload || {};
    BackupModule.assertStagingBackupAuthorized(opts);
    opts.initiatedBy = opts.initiatedBy || session.username || session.userId || 'admin';
    return BackupModule.pruneVerifiedBackups(opts);
  },
  'backup.installTrigger': function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    BackupModule.assertStagingBackupAuthorized();
    return BackupModule.installBackupTrigger();
  },
  'backup.restoreIsolated': function(payload, sessionToken) {
    var session = SessionModule.requireRole(sessionToken, 'admin');
    var opts = payload || {};
    BackupModule.assertStagingBackupAuthorized(opts);
    opts.initiatedBy = opts.initiatedBy || session.username || session.userId || 'admin';
    return BackupModule.restoreFourWorkbooksToIsolatedTargets(opts);
  },
  'backup.testFailureNotification': function(payload, sessionToken) {
    var session = SessionModule.requireRole(sessionToken, 'admin');
    var guard = BackupModule.assertBackupAuthorized();
    var executionId = 'NOTIFY-TEST-' + Utilities.getUuid().slice(0, 8);
    var testedAt = new Date().toISOString();
    var envLabel = guard.environment === 'production' ? 'Production' : 'Staging';
    var subject = '[TMS ' + envLabel + ' Backup FAILED] CONTROLLED FAILURE-NOTIFICATION TEST (' + executionId + ')';
    var res = BackupModule.sendFailureNotification(subject, {
      testType: 'CONTROLLED_FAILURE_NOTIFICATION_TEST',
      executionId: executionId,
      environment: guard.environment,
      initiatedBy: session.username || session.userId || 'admin',
      reason: 'Simulated backup failure notification test (no backup run, no Drive/Sheet/Trigger changes)',
      testedAt: testedAt,
    });
    return {
      executionId: executionId,
      testedAt: testedAt,
      subject: subject,
      sent: res.sent,
      recipient: res.recipient,
      error: res.error || null,
    };
  },

  // Binary Google Drive Document Backup & Isolated Restore (Admin only)
  'driveBackup.run': function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    var opts = payload || {};
    opts.runningScriptId = ScriptApp.getScriptId();
    return DriveBackupModule.runBinaryDriveBackup(opts);
  },
  'driveBackup.restoreIsolated': function(payload, sessionToken) {
    SessionModule.requireRole(sessionToken, 'admin');
    var p = payload || {};
    return DriveBackupModule.restoreDriveDocumentsToIsolatedFolder(
      p.manifest,
      p.isolatedTargetFolderId,
      p.opts || {}
    );
  },
};




/**
 * Direct Toolbar Runner Functions
 * These appear in the top toolbar function dropdown regardless of which file is selected.
 */
function createAllSheetsRunner() {
  const res = createAllSheets();
  Logger.log('createAllSheets: ' + JSON.stringify(res));
  return res;
}

function seedDevDataRunner() {
  const res = seedDevData();
  Logger.log('seedDevData: ' + JSON.stringify(res));
  return res;
}

function runAllTestsRunner() {
  const res = runAllTests();
  Logger.log('runAllTests: ' + JSON.stringify(res));
  return res;
}

/**
 * Main Web App POST Entrypoint
 */
function doPost(e) {
  try {
    // 1. Verify Post Data exists
    if (!e || !e.postData || !e.postData.contents) {
      return createJsonResponse({
        success: false,
        data: null,
        message: "Bad Request: Missing request body",
        errors: [{ message: "Missing request body" }],
      });
    }

    // 2. Parse request payload
    let body;
    try {
      body = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      return createJsonResponse({
        success: false,
        data: null,
        message: "Bad Request: Malformed JSON payload",
        errors: [{ message: parseErr.message }],
      });
    }

    const action = body.action;
    const payload = body.payload || {};
    const sessionToken = body.sessionToken || null;

    // 3. Verify Shared Secret
    const scriptProperties = PropertiesService.getScriptProperties();
    const configuredSecret = scriptProperties.getProperty("SHARED_SECRET");

    if (!configuredSecret || configuredSecret.trim().length < 16) {
      return createJsonResponse({
        success: false,
        data: null,
        message: "Server Security Fault: SHARED_SECRET is not configured or insecure on backend.",
        errors: [{ code: "SECURITY_MISCONFIGURATION", message: "Server misconfigured" }],
      });
    }

    // Next.js sends secret strictly inside the parsed JSON body (body.secret)
    const incomingSecret = body && body.secret;
    const secretMatch = (typeof FinanceUtils !== 'undefined' && typeof FinanceUtils.constantTimeEqual === 'function')
      ? FinanceUtils.constantTimeEqual(String(incomingSecret || ''), String(configuredSecret))
      : (incomingSecret === configuredSecret);
    if (!incomingSecret || !secretMatch) {
      return createJsonResponse({
        success: false,
        data: null,
        message: "Forbidden: Invalid or missing proxy secret",
        errors: [{ code: "FORBIDDEN", message: "Unauthorized proxy caller" }],
      });
    }

    // 4. Validate Action
    if (!action) {
      return createJsonResponse({
        success: false,
        data: null,
        message: "Bad Request: Action parameter is required",
        errors: [{ message: "Missing action" }],
      });
    }

    const handler = ACTION_HANDLERS[action];
    if (typeof handler !== "function") {
      return createJsonResponse({
        success: false,
        data: null,
        message: "Action not supported: " + action,
        errors: [{ code: "ACTION_NOT_FOUND", message: "Unknown action: " + action }],
      });
    }

    // 5. Execute Action Handler
    const result = handler(payload, sessionToken);

    return createJsonResponse({
      success: true,
      data: result,
      message: "Operation completed successfully",
      errors: [],
    });
  } catch (error) {
    // Catch-all to prevent raw stack trace leakage
    var isRuntimeFault =
      error instanceof TypeError ||
      error instanceof ReferenceError ||
      error instanceof SyntaxError ||
      error instanceof RangeError;
    var rawMessage = error && error.message ? String(error.message) : '';
    var isInfraError =
      isRuntimeFault ||
      rawMessage.indexOf('Configuration Error:') === 0 ||
      rawMessage.indexOf('Failed to connect to Google Sheet') === 0 ||
      rawMessage.indexOf('Exception:') === 0;

    var errorCode =
      error && error.code
        ? String(error.code)
        : isInfraError
        ? 'INTERNAL_ERROR'
        : 'VALIDATION_ERROR';

    var safeMessage = isRuntimeFault
      ? 'An unexpected server error occurred'
      : rawMessage || 'An unexpected server error occurred';

    var latestRecord = (error && error.latestRecord && typeof error.latestRecord === 'object')
      ? error.latestRecord
      : null;

    return createJsonResponse({
      success: false,
      data: latestRecord ? { latestRecord: latestRecord } : null,
      message: safeMessage,
      errors: [{ code: errorCode, message: safeMessage }],
    });
  }
}

/**
 * Health Check Action Handler
 * Verifies connectivity to the configured Google Spreadsheet.
 */
function handleHealthCheck(payload, sessionToken) {
  const scriptProperties = PropertiesService.getScriptProperties();
  const spreadsheetId = scriptProperties.getProperty("SPREADSHEET_ID");

  if (!spreadsheetId) {
    throw new Error("Configuration Error: SPREADSHEET_ID is not set in Script Properties.");
  }

  try {
    const spreadsheet = SpreadsheetApp.openById(spreadsheetId);
    const result = {
      ok: true,
      sheetConnected: true,
      spreadsheetName: spreadsheet.getName(),
      spreadsheetId: spreadsheetId,
      timestamp: new Date().toISOString(),
    };

    if (payload && payload.diagnostic) {
      const sheets = spreadsheet.getSheets();
      const sheetStats = [];
      let totalRows = 0;
      let emptyUpdatedAtCount = 0;

      for (let i = 0; i < sheets.length; i++) {
        const sh = sheets[i];
        const name = sh.getName();
        const lastRow = sh.getLastRow();
        const lastCol = sh.getLastColumn();
        const headers = lastRow > 0 && lastCol > 0 ? sh.getRange(1, 1, 1, lastCol).getValues()[0] : [];
        const dataRows = Math.max(0, lastRow - 1);
        totalRows += dataRows;

        // Check empty updatedAt if column exists
        let emptyUpdatedAtInSheet = 0;
        const updatedAtIdx = headers.indexOf('updatedAt');
        if (updatedAtIdx !== -1 && dataRows > 0) {
          const vals = sh.getRange(2, updatedAtIdx + 1, dataRows, 1).getValues();
          for (let r = 0; r < vals.length; r++) {
            if (!vals[r][0] || String(vals[r][0]).trim() === '') {
              emptyUpdatedAtInSheet++;
            }
          }
        }
        emptyUpdatedAtCount += emptyUpdatedAtInSheet;

        sheetStats.push({
          name: name,
          rowCount: dataRows,
          totalRowsWithHeader: lastRow,
          columnCount: lastCol,
          headers: headers,
          emptyUpdatedAtCount: emptyUpdatedAtInSheet,
        });
      }

      // Check orphaned bill_items
      let orphanedBillItemsCount = 0;
      const billItemsSheet = spreadsheet.getSheetByName('bill_items');
      const billsSheet = spreadsheet.getSheetByName('bills');
      if (billItemsSheet && billsSheet && billItemsSheet.getLastRow() > 1) {
        const billRows = SheetRepo.getAllRows('bills', false);
        const billIds = new Set(billRows.map(function(b) { return b.id; }));
        const itemRows = SheetRepo.getAllRows('bill_items', false);
        for (let j = 0; j < itemRows.length; j++) {
          if (!billIds.has(itemRows[j].billId)) {
            orphanedBillItemsCount++;
          }
        }
      }

      // Check enquiries in BILLING status
      let enquiriesInBillingCount = 0;
      const enquiriesSheet = spreadsheet.getSheetByName('enquiries');
      if (enquiriesSheet && enquiriesSheet.getLastRow() > 1) {
        const enquiryRows = SheetRepo.getAllRows('enquiries', false);
        for (let k = 0; k < enquiryRows.length; k++) {
          if (enquiryRows[k].stage === 'BILLING' || enquiryRows[k].status === 'BILLING') {
            enquiriesInBillingCount++;
          }
        }
      }

      result.diagnostic = {
        sheetCount: sheets.length,
        totalDataRows: totalRows,
        emptyUpdatedAtTotal: emptyUpdatedAtCount,
        orphanedBillItemsTotal: orphanedBillItemsCount,
        enquiriesInBillingTotal: enquiriesInBillingCount,
        sheets: sheetStats,
      };
    }

    return result;
  } catch (err) {
    throw new Error("Failed to connect to Google Sheet with ID '" + spreadsheetId + "': " + err.message);
  }
}

/**
 * Web App GET Entrypoint (Convenience / Ping)
 * Action execution is disabled on GET to prevent secret leakage and unauthorized state access.
 */
function doGet(e) {
  return createJsonResponse({
    success: true,
    data: {
      service: "Transport Logistics Management System (TMS) API",
      status: "online",
      runtime: "Apps Script V8",
      timestamp: new Date().toISOString(),
    },
    message: "TMS Apps Script Web App is active and operational.",
    errors: [],
  });
}

/**
 * Helper to construct JSON response
 */
function createJsonResponse(responseObject) {
  return ContentService.createTextOutput(JSON.stringify(responseObject))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * Direct authorization helper function.
 * Script owner can run this function directly in Apps Script editor to grant full Drive write permissions.
 * NOTE: DriveApp.createFolder is called directly WITHOUT try/catch so Google Apps Script
 * intercepts it and displays the "Authorization required" permission dialog for full write access!
 */
function authorizeDriveAccess() {
  // 1. Direct createFolder call to trigger full Drive write permission dialog (https://www.googleapis.com/auth/drive)
  var authTestFolder = DriveApp.createFolder('__auth_test_drive__');
  authTestFolder.setTrashed(true);

  // 2. Resolve root folder and sync all pending vehicle documents
  var root = DriveApp.getRootFolder();
  var appFolder = DriveServiceModule.getRootFolder();
  var syncResult = DriveServiceModule.syncPendingDocumentsToDrive();
  Logger.log('SUCCESS: Google Drive full write access authorized! Root: ' + (appFolder ? appFolder.getName() : root.getName()) + '. ' + syncResult.message);
  return {
    success: true,
    message: 'Google Drive authorization is ACTIVE and operational. ' + syncResult.message,
    rootName: root ? root.getName() : '',
    appFolderName: appFolder ? appFolder.getName() : '',
    syncedDocuments: syncResult.count || 0
  };
}
