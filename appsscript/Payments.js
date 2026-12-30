/**
 * Transport & Logistics Management System (TMS)
 * Phase 15 - Client Payment Tracking & Ageing Analysis Module
 */

const PaymentsModule = (function () {
  /**
   * Helper to recalculate and update bill payment totals & status
   */
  function syncBillPaymentState(billId) {
    const bill = SheetRepo.getRowById('bills', billId);
    if (!bill) return;

    const allPayments = SheetRepo.getAllRows('bill_payments');
    const billPayments = allPayments.filter(function (p) {
      return String(p.billId) === String(billId) && !p.deletedAt;
    });

    const totals = FinanceUtils.computeBillTotals({
      totalAmount: bill.totalAmount,
      taxAmount: bill.taxAmount,
      subtotal: bill.subtotal,
      payments: billPayments,
    });

    SheetRepo.updateRow('bills', billId, {
      paidAmount: totals.paidAmount,
      pendingAmount: totals.pendingAmount,
      outstandingAmount: totals.outstandingAmount,
      paymentStatus: totals.paymentStatus,
      updatedAt: new Date().toISOString(),
    });

    return {
      totalPaid: totals.paidAmount,
      pendingAmount: totals.pendingAmount,
      outstandingAmount: totals.outstandingAmount,
      status: totals.paymentStatus,
    };
  }

  /**
   * List client payments with optional filters
   */
  function listPayments(payload, sessionToken) {
    if (sessionToken) {
      SessionModule.requireSession(sessionToken);
    }

    let payments = SheetRepo.getAllRows('bill_payments');
    const allClients = SheetRepo.getAllRows('clients', true) || [];
    const clientNameMap = {};
    allClients.forEach(function (c) {
      if (c && c.id && c.name) clientNameMap[String(c.id)] = String(c.name);
    });
    const allBills = SheetRepo.getAllRows('bills', true) || [];
    const billClientMap = {};
    allBills.forEach(function (b) {
      if (b && b.id) {
        billClientMap[String(b.id)] = {
          clientId: b.clientId || '',
          clientName: b.clientName || clientNameMap[String(b.clientId)] || '',
          billNumber: b.billNumber ? String(b.billNumber).trim() : '',
        };
      }
    });

    payments = payments.map(function (p) {
      const existingName = p.clientName ? String(p.clientName).trim() : '';
      const existingBillNum = p.billNumber ? String(p.billNumber).trim() : '';
      if (existingName && existingBillNum) return p;
      const bMeta = p.billId ? billClientMap[String(p.billId)] : null;
      const resolvedId = p.clientId || (bMeta ? bMeta.clientId : '');
      const resolvedName = existingName || clientNameMap[String(resolvedId)] || (bMeta ? bMeta.clientName : '') || '';
      const resolvedBillNum = existingBillNum || (bMeta ? bMeta.billNumber : '') || '';
      return Object.assign({}, p, {
        clientId: resolvedId,
        clientName: resolvedName,
        billNumber: resolvedBillNum,
      });
    });

    if (payload) {
      if (payload.billId) {
        payments = payments.filter(function (p) { return String(p.billId) === String(payload.billId); });
      }
      if (payload.clientId) {
        payments = payments.filter(function (p) { return String(p.clientId) === String(payload.clientId); });
      }
      if (payload.paymentMode) {
        payments = payments.filter(function (p) { return p.paymentMode === payload.paymentMode; });
      }
    }

    // Sort descending by paymentDate
    payments.sort(function (a, b) {
      return new Date(b.paymentDate || 0).getTime() - new Date(a.paymentDate || 0).getTime();
    });

    return payments;
  }

  /**
   * Record a new client payment against a processed bill
   */
  function createPayment(payload, sessionToken) {
    let userId = 'SYSTEM';
    if (sessionToken) {
      const session = SessionModule.requireSession(sessionToken);
      userId = session.userId;
    }

    if (!payload || !payload.billId) throw new Error('billId is required');
    const newAmountPaise = FinanceUtils.parseToPaise(payload.amount, { allowNegative: false, allowZero: false });
    const newAmount = FinanceUtils.paiseToRupeesNumber(newAmountPaise);

    const bill = SheetRepo.getRowById('bills', payload.billId);
    if (!bill) throw new Error('Processed bill not found for ID: ' + payload.billId);

    return SheetRepo.withScriptLock('payment:create', function () {
      if (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.flush) {
        SpreadsheetApp.flush();
      }
      const freshBill = SheetRepo.getRowById('bills', payload.billId) || bill;

      // Check current paid total in integer paise
      const allPayments = SheetRepo.getAllRows('bill_payments');
      const existingPaidPaise = allPayments
        .filter(function (p) { return String(p.billId) === String(payload.billId); })
        .reduce(function (sum, p) {
          return FinanceUtils.addPaise(sum, FinanceUtils.parseOptionalStoredToPaise(p.amount, { allowNegative: false }));
        }, 0);

      const billTotalPaise = FinanceUtils.parseOptionalStoredToPaise(freshBill.totalAmount, { allowNegative: false });
      const remainingPaise = FinanceUtils.subPaise(billTotalPaise, existingPaidPaise);

      if (newAmountPaise > remainingPaise) {
        throw new Error(
          'Payment amount (₹' + FinanceUtils.paiseToDecimalString(newAmountPaise) +
          ') exceeds remaining bill balance (₹' + FinanceUtils.paiseToDecimalString(Math.max(0, remainingPaise)) + ')'
        );
      }

      const now = new Date().toISOString();
      let paymentId;
      if (payload._preparedId) {
        paymentId = String(payload._preparedId);
      } else {
        const allSequences = SheetRepo.getAllRows('number_sequences', true);
        let seqRow = allSequences.find(function (s) { return s.sequenceKey === 'bill_payments'; });
        let nextSeq = 1;
        if (seqRow) {
          nextSeq = parseInt(seqRow.currentValue, 10) + 1;
          SheetRepo.updateRow('number_sequences', 'bill_payments', { currentValue: nextSeq, updatedAt: now });
        } else {
          SheetRepo.insertRow('number_sequences', { sequenceKey: 'bill_payments', financialYear: 'ALL', currentValue: nextSeq, updatedAt: now });
        }
        paymentId = 'BPAY-' + String(nextSeq).padStart(4, '0');
      }

      let resolvedClientName = bill.clientName || payload.clientName || '';
      if (!resolvedClientName && (bill.clientId || payload.clientId)) {
        const clientRow = SheetRepo.getRowById('clients', bill.clientId || payload.clientId);
        if (clientRow && clientRow.name) {
          resolvedClientName = String(clientRow.name);
        }
      }
      const paymentRow = {
        id: paymentId,
        billId: payload.billId,
        billNumber: bill.billNumber || '',
        clientId: bill.clientId || payload.clientId || '',
        clientName: resolvedClientName,
        paymentDate: payload.paymentDate || now.split('T')[0],
        amount: newAmount,
        paymentMode: payload.paymentMode || 'BANK_TRANSFER',
        referenceNo: payload.referenceNo || '',
        notes: payload.notes || '',
        createdAt: now,
        createdBy: userId,
      };

      const insertedPayment = SheetRepo.insertRow('bill_payments', paymentRow);

      // Synchronize state on processed bill
      syncBillPaymentState(payload.billId);

      // Audit Log
      AuditModule.writeAuditLog('bill_payments', paymentId, 'CREATE', null, insertedPayment, sessionToken);

      return insertedPayment;
    });
  }

  /**
   * Update existing client payment
   */
  function updatePayment(payload, sessionToken) {
    if (sessionToken) {
      SessionModule.requireSession(sessionToken);
    }

    if (!payload || !payload.id) throw new Error('Payment ID is required');

    return SheetRepo.withScriptLock('payment:update:' + payload.id, function () {
      const payment = SheetRepo.getRowById('bill_payments', payload.id);
      if (!payment) throw new Error('Payment record not found for ID: ' + payload.id);

      const bill = SheetRepo.getRowById('bills', payment.billId);
      if (!bill) throw new Error('Associated bill not found');

      const patch = payload.patch || payload;
      const newAmountPaise = patch.amount !== undefined
        ? FinanceUtils.parseToPaise(patch.amount, { allowNegative: false, allowZero: false })
        : FinanceUtils.parseToPaise(payment.amount, { allowNegative: false, allowZero: false });
      const newAmount = FinanceUtils.paiseToRupeesNumber(newAmountPaise);

      // Validate balance overflow in integer paise
      const allPayments = SheetRepo.getAllRows('bill_payments');
      const otherPaidPaise = allPayments
        .filter(function (p) { return String(p.billId) === String(payment.billId) && p.id !== payment.id; })
        .reduce(function (sum, p) {
          return FinanceUtils.addPaise(sum, FinanceUtils.parseOptionalStoredToPaise(p.amount, { allowNegative: false }));
        }, 0);

      const billTotalPaise = FinanceUtils.parseOptionalStoredToPaise(bill.totalAmount, { allowNegative: false });
      const remainingPaise = FinanceUtils.subPaise(billTotalPaise, otherPaidPaise);

      if (newAmountPaise > remainingPaise) {
        throw new Error(
          'Updated amount (₹' + FinanceUtils.paiseToDecimalString(newAmountPaise) +
          ') exceeds remaining bill balance (₹' + FinanceUtils.paiseToDecimalString(Math.max(0, remainingPaise)) + ')'
        );
      }

      const expectedUpdatedAt = patch.expectedUpdatedAt !== undefined ? patch.expectedUpdatedAt : payload.expectedUpdatedAt;
      const updatedRow = SheetRepo.updateRow('bill_payments', payment.id, {
        amount: newAmount,
        paymentDate: patch.paymentDate || payment.paymentDate,
        paymentMode: patch.paymentMode || payment.paymentMode,
        referenceNo: patch.referenceNo !== undefined ? patch.referenceNo : payment.referenceNo,
        notes: patch.notes !== undefined ? patch.notes : payment.notes,
        updatedAt: new Date().toISOString(),
      }, sessionToken, {
        requireOcc: true,
        expectedUpdatedAt: expectedUpdatedAt,
      });

      syncBillPaymentState(payment.billId);

      AuditModule.writeAuditLog('bill_payments', payment.id, 'UPDATE', payment, updatedRow, sessionToken);

      return updatedRow;
    });
  }

  /**
   * Delete client payment
   */
  function deletePayment(payload, sessionToken) {
    if (sessionToken) {
      SessionModule.requireSession(sessionToken);
    }

    const paymentId = payload && (payload.id || payload.paymentId);
    if (!paymentId) throw new Error('Payment ID is required for deletion');

    return SheetRepo.withScriptLock('payment:delete:' + paymentId, function () {
      const payment = SheetRepo.getRowById('bill_payments', paymentId);
      if (!payment) throw new Error('Payment record not found for ID: ' + paymentId);

      const billId = payment.billId;

      SheetRepo.deleteRow('bill_payments', paymentId);

      syncBillPaymentState(billId);

      AuditModule.writeAuditLog('bill_payments', paymentId, 'DELETE', payment, null, sessionToken);

      return { success: true, deletedId: paymentId, billId: billId };
    });
  }

  /**
   * Generates Client Payment Ageing Analysis Report
   */
  function getAgeingReport(payload, sessionToken) {
    if (sessionToken) {
      SessionModule.requireSession(sessionToken);
    }

    const bills = SheetRepo.getAllRows('bills');
    const allBillPayments = SheetRepo.getAllRows('bill_payments') || [];
    const paymentsByBillId = {};
    allBillPayments.forEach(function (p) {
      if (!p || p.deletedAt || !p.billId) return;
      const key = String(p.billId);
      if (!paymentsByBillId[key]) paymentsByBillId[key] = [];
      paymentsByBillId[key].push(p);
    });
    const today = new Date();

    const summary = {
      bucket_0_30: 0,
      bucket_31_60: 0,
      bucket_61_90: 0,
      bucket_90_plus: 0,
      totalPending: 0,
      totalOverdueBills: 0,
    };

    const clientsMap = {};

    const allClients = SheetRepo.getAllRows('clients', true);
    const clientLookup = {};
    allClients.forEach(function (c) { clientLookup[c.id] = c.name; });

    bills.forEach(function (b) {
      if (!b || b.deletedAt) return;
      // Only PROCESSED bills represent finalized accounts receivable eligible for payment/ageing.
      if (String(b.status || '').toUpperCase() !== 'PROCESSED') return;
      // Derive authoritative outstanding in integer paise from verified bill total and payment ledger
      // (never coerce blank outstandingAmount to 0 and never blindly trust stale conflicting cached cells).
      const billPayments = paymentsByBillId[String(b.id)] || [];
      const hasCachedPaid = b.paidAmount !== undefined && b.paidAmount !== null && b.paidAmount !== '';
      const computedTotals = FinanceUtils.computeBillTotals({
        totalAmount: b.totalAmount,
        taxAmount: b.taxAmount,
        subtotal: b.subtotal,
        payments: billPayments.length > 0 ? billPayments : (hasCachedPaid ? undefined : []),
        paidAmount: billPayments.length === 0 && hasCachedPaid ? b.paidAmount : undefined,
      });
      const pendingPaise = computedTotals.pendingPaise;
      if (pendingPaise <= 0) return; // Only process unpaid/partial bills

      const rawDate = b.billingDate || b.billDate;
      const billDate = rawDate ? new Date(rawDate) : today;
      const diffTime = Math.abs(today - billDate);
      const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

      summary._totalPendingPaise = FinanceUtils.addPaise(summary._totalPendingPaise || 0, pendingPaise);
      summary.totalOverdueBills += 1;

      const clientId = b.clientId || 'UNKNOWN';
      const clientName = b.clientName || clientLookup[b.clientId] || b.clientId || 'Unknown Client';

      if (!clientsMap[clientId]) {
        clientsMap[clientId] = {
          clientId: clientId,
          clientName: clientName,
          _b0: 0,
          _b31: 0,
          _b61: 0,
          _b90: 0,
          _total: 0,
          billsCount: 0,
        };
      }

      clientsMap[clientId]._total = FinanceUtils.addPaise(clientsMap[clientId]._total, pendingPaise);
      clientsMap[clientId].billsCount += 1;

      if (diffDays <= 30) {
        summary._b0 = FinanceUtils.addPaise(summary._b0 || 0, pendingPaise);
        clientsMap[clientId]._b0 = FinanceUtils.addPaise(clientsMap[clientId]._b0, pendingPaise);
      } else if (diffDays <= 60) {
        summary._b31 = FinanceUtils.addPaise(summary._b31 || 0, pendingPaise);
        clientsMap[clientId]._b31 = FinanceUtils.addPaise(clientsMap[clientId]._b31, pendingPaise);
      } else if (diffDays <= 90) {
        summary._b61 = FinanceUtils.addPaise(summary._b61 || 0, pendingPaise);
        clientsMap[clientId]._b61 = FinanceUtils.addPaise(clientsMap[clientId]._b61, pendingPaise);
      } else {
        summary._b90 = FinanceUtils.addPaise(summary._b90 || 0, pendingPaise);
        clientsMap[clientId]._b90 = FinanceUtils.addPaise(clientsMap[clientId]._b90, pendingPaise);
      }
    });

    summary.bucket_0_30 = FinanceUtils.paiseToRupeesNumber(summary._b0 || 0);
    summary.bucket_31_60 = FinanceUtils.paiseToRupeesNumber(summary._b31 || 0);
    summary.bucket_61_90 = FinanceUtils.paiseToRupeesNumber(summary._b61 || 0);
    summary.bucket_90_plus = FinanceUtils.paiseToRupeesNumber(summary._b90 || 0);
    summary.totalPending = FinanceUtils.paiseToRupeesNumber(summary._totalPendingPaise || 0);
    delete summary._b0; delete summary._b31; delete summary._b61; delete summary._b90; delete summary._totalPendingPaise;

    const clientsList = Object.keys(clientsMap).map(function (k) {
      var c = clientsMap[k];
      return {
        clientId: c.clientId,
        clientName: c.clientName,
        bucket_0_30: FinanceUtils.paiseToRupeesNumber(c._b0),
        bucket_31_60: FinanceUtils.paiseToRupeesNumber(c._b31),
        bucket_61_90: FinanceUtils.paiseToRupeesNumber(c._b61),
        bucket_90_plus: FinanceUtils.paiseToRupeesNumber(c._b90),
        totalPending: FinanceUtils.paiseToRupeesNumber(c._total),
        billsCount: c.billsCount,
      };
    });
    clientsList.sort(function (a, b) { return b.totalPending - a.totalPending; });

    return {
      summary: summary,
      clients: clientsList,
    };
  }

  return {
    list: listPayments,
    create: createPayment,
    update: updatePayment,
    delete: deletePayment,
    ageing: getAgeingReport,
  };
})();
