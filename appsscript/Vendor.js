/**
 * Transport & Logistics Management System (TMS)
 * Phase 10 - Vendor Management, Payments, Settlements & Report
 * STRICT RULES: R7 (Session required), R13 (LockService for sequential numbering), R14 (Batch reads/writes), D7.
 */

const VendorModule = {
  PAYMENT_MODES: ['Cash', 'Bank Transfer', 'Cheque', 'UPI', 'Other'],

  /**
   * Helper: Normalize any supported date input into an Asia/Kolkata 'YYYY-MM-DD' calendar key.
   * Accepts 'YYYY-MM-DD', 'DD-MM-YYYY', 'DD/MM/YYYY', Date objects, or ISO timestamps.
   * Strictly rejects invalid calendar dates (e.g. 31-02-2026) and returns '' when invalid.
   */
  _toIstDateKey(value) {
    if (value === null || value === undefined || value === '') return '';
    if (value instanceof Date) {
      if (isNaN(value.getTime())) return '';
      if (typeof Utilities !== 'undefined' && typeof Utilities.formatDate === 'function') {
        return Utilities.formatDate(value, 'Asia/Kolkata', 'yyyy-MM-dd');
      }
      const istMs = value.getTime() + 330 * 60 * 1000;
      const d = new Date(istMs);
      const y = d.getUTCFullYear();
      const m = String(d.getUTCMonth() + 1).padStart(2, '0');
      const day = String(d.getUTCDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    }
    const raw = String(value).trim();
    if (!raw) return '';

    const isValidYmd = (y, m, d) => {
      if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
      if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return false;
      const chk = new Date(Date.UTC(y, m - 1, d));
      return chk.getUTCFullYear() === y && chk.getUTCMonth() === m - 1 && chk.getUTCDate() === d;
    };

    const ymdMatch = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (ymdMatch) {
      const y = parseInt(ymdMatch[1], 10);
      const m = parseInt(ymdMatch[2], 10);
      const d = parseInt(ymdMatch[3], 10);
      return isValidYmd(y, m, d) ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : '';
    }

    const dmyMatch = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (dmyMatch) {
      const d = parseInt(dmyMatch[1], 10);
      const m = parseInt(dmyMatch[2], 10);
      const y = parseInt(dmyMatch[3], 10);
      return isValidYmd(y, m, d) ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : '';
    }

    // ISO timestamp with time/zone -> convert instant to Asia/Kolkata calendar date
    if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(raw)) {
      const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T');
      const hasZone = /Z$|[+-]\d{2}:?\d{2}$/i.test(normalized);
      const instant = new Date(hasZone ? normalized : `${normalized}+05:30`);
      if (isNaN(instant.getTime())) return '';
      if (typeof Utilities !== 'undefined' && typeof Utilities.formatDate === 'function') {
        return Utilities.formatDate(instant, 'Asia/Kolkata', 'yyyy-MM-dd');
      }
      const istMs = instant.getTime() + 330 * 60 * 1000;
      const d = new Date(istMs);
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    }

    return '';
  },

  /**
   * Helper: Parse 'DD-MM-YYYY', 'YYYY-MM-DD', or ISO timestamp into an IST-anchored Date object
   */
  _parseDate(dateStr) {
    const key = this._toIstDateKey(dateStr);
    if (!key) return null;
    const parts = key.split('-');
    return new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
  },

  /**
   * Helper: Convert numeric rupees amount safely into integer paise
   */
  _toPaise(val) {
    if (typeof FinanceUtils !== 'undefined' && typeof FinanceUtils.parseOptionalStoredToPaise === 'function') {
      return FinanceUtils.parseOptionalStoredToPaise(val, { allowNegative: false });
    }
    const n = Number(val);
    if (!isFinite(n) || n < 0) return 0;
    return Math.round(n * 100);
  },

  _paiseToRupees(paise) {
    if (typeof FinanceUtils !== 'undefined' && typeof FinanceUtils.paiseToRupeesNumber === 'function') {
      return FinanceUtils.paiseToRupeesNumber(paise);
    }
    return Math.round(paise) / 100;
  },

  /**
   * Helper: Format Date object to 'DD-MM-YYYY'
   */
  _formatDate(date) {
    if (!date) return Utilities.formatDate(new Date(), 'Asia/Kolkata', 'dd-MM-yyyy');
    return Utilities.formatDate(new Date(date), 'Asia/Kolkata', 'dd-MM-yyyy');
  },

  /**
   * Generates sequential ID under LockService
   */
  _getNextId(prefix, sequenceKey, defaultStart) {
    const lock = LockService.getScriptLock();
    lock.waitLock(30000);

    try {
      const now = new Date().toISOString();
      const allSequences = SheetRepo.getAllRows('number_sequences', true);
      let seqRow = allSequences.find((s) => s.sequenceKey === sequenceKey);
      let nextNum;

      if (seqRow) {
        nextNum = parseInt(seqRow.currentValue, 10) + 1;
        SheetRepo.updateRow('number_sequences', sequenceKey, {
          currentValue: nextNum,
          updatedAt: now,
        });
      } else {
        nextNum = defaultStart;
        SheetRepo.insertRow('number_sequences', {
          sequenceKey: sequenceKey,
          financialYear: getFinancialYear(),
          currentValue: nextNum,
          updatedAt: now,
        });
      }

      return prefix + '-' + nextNum;
    } finally {
      lock.releaseLock();
    }
  },

  // ==========================================
  // VENDOR PAYMENTS CRUD
  // ==========================================

  /**
   * List vendor payments with filters, search, pagination, and totals
   */
  listPayments(params, sessionToken) {
    requireSession(sessionToken);
    params = params || {};

    const allPayments = SheetRepo.getAllRows('vendor_payments', true);
    const allVendors = SheetRepo.getAllRows('vendors', true);
    const allEnquiries = SheetRepo.getAllRows('enquiries', true);

    const vendorMap = {};
    allVendors.forEach((v) => {
      vendorMap[v.id] = v;
    });

    const enquiryMap = {};
    allEnquiries.forEach((e) => {
      enquiryMap[e.id] = e;
    });

    // 1. Filter
    let filtered = allPayments.filter((p) => {
      if (params.vendorId && p.vendorId !== params.vendorId) return false;
      if (params.enquiryId && p.enquiryId !== params.enquiryId) return false;
      if (params.mode && p.mode !== params.mode) return false;

      // Date range filter
      if (params.fromDate || params.toDate) {
        const payDate = this._parseDate(p.paymentDate);
        if (payDate) {
          if (params.fromDate) {
            const fDate = this._parseDate(params.fromDate);
            if (fDate && payDate < fDate) return false;
          }
          if (params.toDate) {
            const tDate = this._parseDate(params.toDate);
            if (tDate) {
              tDate.setHours(23, 59, 59, 999);
              if (payDate > tDate) return false;
            }
          }
        }
      }

      // Text search
      if (params.search) {
        const term = String(params.search).toLowerCase();
        const v = vendorMap[p.vendorId];
        const enq = enquiryMap[p.enquiryId];
        const match =
          String(p.id || '').toLowerCase().includes(term) ||
          String(p.reference || '').toLowerCase().includes(term) ||
          String(p.notes || '').toLowerCase().includes(term) ||
          String(p.mode || '').toLowerCase().includes(term) ||
          (v && String(v.name || '').toLowerCase().includes(term)) ||
          (enq && String(enq.enquiryNumber || '').toLowerCase().includes(term));
        if (!match) return false;
      }

      return true;
    });

    // 2. Summary totals before pagination (integer paise to prevent float drift)
    let totalAmountPaise = 0;
    filtered.forEach((p) => {
      const pVal = (typeof FinanceUtils !== 'undefined' && typeof FinanceUtils.parseOptionalStoredToPaise === 'function')
        ? FinanceUtils.parseOptionalStoredToPaise(p.amount, { allowNegative: false })
        : Math.max(0, Math.round((Number(p.amount) || 0) * 100));
      totalAmountPaise += pVal;
    });
    const totalAmount = (typeof FinanceUtils !== 'undefined' && typeof FinanceUtils.paiseToRupeesNumber === 'function')
      ? FinanceUtils.paiseToRupeesNumber(totalAmountPaise)
      : Math.round(totalAmountPaise) / 100;

    // 3. Sort
    const sortField = params.sortField || 'paymentDate';
    const sortOrder = (params.sortOrder || 'desc').toLowerCase();

    filtered.sort((a, b) => {
      let valA = a[sortField];
      let valB = b[sortField];

      if (sortField === 'paymentDate') {
        const dateA = this._parseDate(valA) || new Date(0);
        const dateB = this._parseDate(valB) || new Date(0);
        return sortOrder === 'asc' ? dateA - dateB : dateB - dateA;
      }

      if (sortField === 'amount') {
        valA = parseFloat(valA) || 0;
        valB = parseFloat(valB) || 0;
        return sortOrder === 'asc' ? valA - valB : valB - valA;
      }

      valA = String(valA || '').toLowerCase();
      valB = String(valB || '').toLowerCase();
      if (valA < valB) return sortOrder === 'asc' ? -1 : 1;
      if (valA > valB) return sortOrder === 'asc' ? 1 : -1;
      return 0;
    });

    // 4. Enrich records
    const enriched = filtered.map((p) => {
      const v = vendorMap[p.vendorId] || null;
      const enq = enquiryMap[p.enquiryId] || null;
      return {
        ...p,
        amount: parseFloat(p.amount) || 0,
        vendorName: v ? v.name : 'Unknown Vendor',
        enquiryNumber: enq ? enq.enquiryNumber : null,
      };
    });

    // 5. Paginate
    const page = parseInt(params.page, 10) || 1;
    const limit = parseInt(params.limit, 10) || 20;
    const startIndex = (page - 1) * limit;
    const paginated = enriched.slice(startIndex, startIndex + limit);

    return {
      items: paginated,
      total: enriched.length,
      page,
      limit,
      totalPages: Math.ceil(enriched.length / limit) || 1,
      totals: {
        totalAmount: Math.round(totalAmount * 100) / 100,
        count: enriched.length,
      },
    };
  },

  /**
   * Get single vendor payment by ID
   */
  getPayment(id, sessionToken) {
    requireSession(sessionToken);
    if (!id) throw new Error('Payment ID is required.');

    const p = SheetRepo.getRowById('vendor_payments', id);
    if (!p) throw new Error('Vendor payment not found: ' + id);

    const v = p.vendorId ? SheetRepo.getRowById('vendors', p.vendorId) : null;
    const enq = p.enquiryId ? SheetRepo.getRowById('enquiries', p.enquiryId) : null;

    return {
      ...p,
      amount: parseFloat(p.amount) || 0,
      vendorName: v ? v.name : null,
      enquiryNumber: enq ? enq.enquiryNumber : null,
    };
  },

  /**
   * Create vendor payment with overpayment warning check (does not block)
   */
  createPayment(payload, sessionToken) {
    const session = requireSession(sessionToken);
    payload = payload || {};

    if (!payload.vendorId) {
      throw new Error('Vendor is required.');
    }

    let vendor = SheetRepo.getRowById('vendors', payload.vendorId);
    let isVendorActive = false;
    if (vendor) {
      isVendorActive = SheetRepo.isRowActive(vendor);
    } else {
      const trashedVendor = SheetRepo.getRowById('vendor-trashbin', payload.vendorId);
      if (!trashedVendor) {
        const err = new Error('Referenced vendor ID "' + payload.vendorId + '" does not exist.');
        err.code = 'INVALID_REFERENCE';
        throw err;
      }
      vendor = trashedVendor;
      isVendorActive = false;
    }

    const amountPaise = FinanceUtils.parseToPaise(payload.amount, { allowZero: false, allowNegative: false });
    const amount = FinanceUtils.paiseToRupeesNumber(amountPaise);

    if (!payload.mode || !this.PAYMENT_MODES.includes(payload.mode)) {
      throw new Error('Invalid payment mode. Allowed modes: ' + this.PAYMENT_MODES.join(', '));
    }

    const dateStr = payload.paymentDate
      ? this._formatDate(this._parseDate(payload.paymentDate))
      : this._formatDate(new Date());

    // Check Overpayment Warning (active vendors: warn only; inactive vendors: settle existing balance only, reject excess or zero-balance)
    let warning = false;
    let warningMessage = null;

    const allPayments = SheetRepo.getAllRows('vendor_payments', true);
    const vendorPayments = allPayments.filter((p) => p.vendorId === payload.vendorId);

    if (payload.enquiryId) {
      const enquiry = SheetRepo.getRowById('enquiries', payload.enquiryId);
      if (!isVendorActive && (!enquiry || String(enquiry.vendorId) !== String(payload.vendorId))) {
        const err = new Error('Referenced vendor ID "' + payload.vendorId + '" is inactive/deactivated and does not own an existing payable for enquiry "' + payload.enquiryId + '".');
        err.code = 'INACTIVE_REFERENCE';
        throw err;
      }
      if (enquiry) {
        const enqPayments = vendorPayments.filter((p) => p.enquiryId === payload.enquiryId);
        const payable = VendorFinance.computeVendorPayable(enquiry, enqPayments);
        const balancePaise = FinanceUtils.parseOptionalStoredToPaise(payable.balance, { allowNegative: true });
        if (!isVendorActive) {
          if (balancePaise <= 0) {
            const err = new Error('Referenced vendor ID "' + payload.vendorId + '" is inactive/deactivated and has no outstanding payable balance for enquiry "' + payload.enquiryId + '".');
            err.code = 'INACTIVE_REFERENCE';
            throw err;
          }
          if (amountPaise > balancePaise) {
            throw new Error(
              'Payment amount (₹' + amount.toFixed(2) + ') exceeds the authoritative outstanding balance (₹' +
              FinanceUtils.paiseToRupeesNumber(balancePaise).toFixed(2) + ') for inactive vendor "' + payload.vendorId + '".'
            );
          }
        } else if (amountPaise > balancePaise) {
          warning = true;
          warningMessage =
            'Payment amount (₹' +
            amount.toFixed(2) +
            ') exceeds the pending balance (₹' +
            FinanceUtils.paiseToRupeesNumber(balancePaise).toFixed(2) +
            ') for enquiry ' +
            (enquiry.enquiryNumber || enquiry.id) +
            '.';
        }
      }
    } else {
      // General payment to vendor: compare against net vendor pending balance in integer paise
      const allEnquiries = SheetRepo.getAllRows('enquiries', true);
      const vendorEnquiries = allEnquiries.filter((e) => e.vendorId === payload.vendorId);

      let totalPayablePaise = 0;
      vendorEnquiries.forEach((enq) => {
        const vp = VendorFinance.computeVendorPayable(enq, []);
        totalPayablePaise += FinanceUtils.parseOptionalStoredToPaise(vp.totalPayable, { allowNegative: true });
      });

      let totalPaidPaise = 0;
      vendorPayments.forEach((p) => {
        totalPaidPaise += FinanceUtils.parseOptionalStoredToPaise(p.amount, { allowNegative: false });
      });

      const netPendingPaise = totalPayablePaise - totalPaidPaise;
      if (!isVendorActive) {
        if (vendorEnquiries.length === 0 || netPendingPaise <= 0) {
          const err = new Error('Referenced vendor ID "' + payload.vendorId + '" is inactive/deactivated and has no existing outstanding payable balance.');
          err.code = 'INACTIVE_REFERENCE';
          throw err;
        }
        if (amountPaise > netPendingPaise) {
          throw new Error(
            'Payment amount (₹' + amount.toFixed(2) + ') exceeds the authoritative outstanding balance (₹' +
            FinanceUtils.paiseToRupeesNumber(netPendingPaise).toFixed(2) + ') for inactive vendor "' + payload.vendorId + '".'
          );
        }
      } else if (amountPaise > netPendingPaise) {
        warning = true;
        warningMessage =
          'Payment amount (₹' +
          amount.toFixed(2) +
          ') exceeds the total outstanding balance (₹' +
          FinanceUtils.paiseToRupeesNumber(netPendingPaise).toFixed(2) +
          ') for ' +
          vendor.name +
          '.';
      }
    }

    const newId = payload._preparedId ? String(payload._preparedId) : this._getNextId('VPAY', 'vendor_payment', 901);
    const now = new Date().toISOString();

    const record = {
      id: newId,
      vendorId: payload.vendorId,
      enquiryId: payload.enquiryId || '',
      paymentDate: dateStr,
      amount: Math.round(amount * 100) / 100,
      mode: payload.mode,
      reference: String(payload.reference || '').trim(),
      notes: String(payload.notes || '').trim(),
      createdAt: now,
      updatedAt: now,
    };

    SheetRepo.insertRow('vendor_payments', record, session.userId);

    writeAuditLog('vendor_payments', newId, 'CREATE', null, record, session.userId);

    return {
      payment: record,
      warning,
      warningMessage,
    };
  },

  /**
   * Update vendor payment
   */
  updatePayment(id, patch, sessionToken) {
    const session = requireSession(sessionToken);
    if (!id) throw new Error('Payment ID is required.');
    patch = patch || {};

    const existing = SheetRepo.getRowById('vendor_payments', id);
    if (!existing) throw new Error('Payment record not found: ' + id);

    const updates = {};

    if (patch.vendorId !== undefined) {
      SheetRepo.assertActiveReference('vendors', patch.vendorId, 'vendor');
      updates.vendorId = patch.vendorId;
    }

    if (patch.enquiryId !== undefined) {
      updates.enquiryId = patch.enquiryId || '';
    }

    if (patch.paymentDate !== undefined) {
      updates.paymentDate = this._formatDate(this._parseDate(patch.paymentDate));
    }

    if (patch.amount !== undefined) {
      const amount = parseFloat(patch.amount);
      if (isNaN(amount) || amount <= 0) {
        throw new Error('Payment amount must be greater than 0.');
      }
      updates.amount = Math.round(amount * 100) / 100;
    }

    if (patch.mode !== undefined) {
      if (!this.PAYMENT_MODES.includes(patch.mode)) {
        throw new Error('Invalid payment mode. Allowed modes: ' + this.PAYMENT_MODES.join(', '));
      }
      updates.mode = patch.mode;
    }

    if (patch.reference !== undefined) {
      updates.reference = String(patch.reference).trim();
    }

    if (patch.notes !== undefined) {
      updates.notes = String(patch.notes).trim();
    }

    updates.updatedAt = new Date().toISOString();

    const updated = SheetRepo.updateRow('vendor_payments', id, updates, session.userId, {
      requireOcc: true,
      expectedUpdatedAt: patch.expectedUpdatedAt,
    });

    writeAuditLog('vendor_payments', id, 'UPDATE', existing, updated, session.userId);

    return updated;
  },

  /**
   * Delete vendor payment (soft delete)
   */
  deletePayment(id, sessionToken) {
    const session = requireSession(sessionToken);
    if (!id) throw new Error('Payment ID is required.');

    const existing = SheetRepo.getRowById('vendor_payments', id);
    if (!existing) throw new Error('Payment record not found: ' + id);

    SheetRepo.deleteRow('vendor_payments', id, session.userId);

    writeAuditLog('vendor_payments', id, 'DELETE', existing, { deletedAt: new Date().toISOString() }, session.userId);

    return { id, deleted: true };
  },

  // ==========================================
  // VENDOR TRIPS LEDGER (Action: "vendor.trips")
  // ==========================================

  /**
   * Returns trips and payments breakdown for a specific vendor using computeVendorPayable (D7)
   */
  getVendorTrips(vendorId, sessionToken) {
    requireSession(sessionToken);
    if (!vendorId) throw new Error('Vendor ID is required.');

    let vendor = SheetRepo.getRowById('vendors', vendorId);
    if (!vendor) {
      vendor = SheetRepo.getRowById('vendor-trashbin', vendorId);
    }
    if (!vendor) throw new Error('Vendor not found: ' + vendorId);

    const allEnquiries = SheetRepo.getAllRows('enquiries', true);
    const allPayments = SheetRepo.getAllRows('vendor_payments', true);
    const allVehicles = SheetRepo.getAllRows('vehicles', true);
    const allContainers = SheetRepo.getAllRows('containers', true);

    const vehicleMap = {};
    allVehicles.forEach((v) => {
      vehicleMap[v.id] = v;
    });

    const containerMap = {};
    allContainers.forEach((c) => {
      containerMap[c.id] = c;
    });

    // 1. Get vendor enquiries
    const vendorEnquiries = allEnquiries.filter((e) => e.vendorId === vendorId);

    // 2. Get vendor payments
    const vendorPayments = allPayments.filter((p) => p.vendorId === vendorId);

    // Group payments by enquiryId
    const paymentsByEnquiry = {};
    const unallocatedPayments = [];

    const activeEnquiryIds = new Set(vendorEnquiries.map((e) => e.id));

    vendorPayments.forEach((p) => {
      if (p.enquiryId && activeEnquiryIds.has(p.enquiryId)) {
        if (!paymentsByEnquiry[p.enquiryId]) {
          paymentsByEnquiry[p.enquiryId] = [];
        }
        paymentsByEnquiry[p.enquiryId].push(p);
      } else {
        unallocatedPayments.push({
          ...p,
          amount: parseFloat(p.amount) || 0,
        });
      }
    });

    // 3. Process each trip using unified formula computeVendorPayable (D7)
    let totalPayable = 0;
    let allocatedPaid = 0;

    const trips = vendorEnquiries.map((enq) => {
      const enqPayments = paymentsByEnquiry[enq.id] || [];
      const calc = VendorFinance.computeVendorPayable(enq, enqPayments);

      totalPayable += calc.totalPayable;
      allocatedPaid += calc.totalPaid;

      const veh = vehicleMap[enq.vehicleId];
      const cont = containerMap[enq.containerId];

      return {
        id: enq.id,
        enquiryId: enq.id,
        enquiryNumber: enq.enquiryNumber,
        transactionNumber: enq.transactionNumber,
        transactionNo: enq.transactionNumber,
        date: enq.date,
        loadingType: enq.loadingType,
        vehicleNumber: veh ? veh.vehicleNumber : (enq.vehicleNumber || '-'),
        containerNumber: cont ? cont.containerNumber : (enq.containerNumber || '-'),
        advance: calc.advance,
        extraAdvance: calc.extraAdvance,
        diesel: calc.diesel,
        halting: calc.halting,
        bonus: calc.bonus,
        totalPayable: calc.totalPayable,
        paid: calc.totalPaid,
        pending: calc.balance,
        payments: enqPayments.map((p) => ({
          ...p,
          amount: parseFloat(p.amount) || 0,
        })),
      };
    });

    // Sort trips newest first
    trips.sort((a, b) => {
      const dateA = this._parseDate(a.date) || new Date(0);
      const dateB = this._parseDate(b.date) || new Date(0);
      return dateB - dateA;
    });

    let unallocatedPaid = 0;
    unallocatedPayments.forEach((p) => {
      unallocatedPaid += p.amount || 0;
    });

    const totalPaid = allocatedPaid + unallocatedPaid;
    const netBalance = totalPayable - totalPaid;

    return {
      vendor,
      trips,
      payments: vendorPayments.map((p) => {
        const enq = allEnquiries.find((e) => e.id === p.enquiryId);
        return {
          ...p,
          amount: parseFloat(p.amount) || 0,
          enquiryTransactionNo: enq ? enq.transactionNumber : undefined,
        };
      }),
      unallocatedPayments,
      summary: {
        totalTrips: trips.length,
        totalPayable: Math.round(totalPayable * 100) / 100,
        allocatedPaid: Math.round(allocatedPaid * 100) / 100,
        unallocatedPaid: Math.round(unallocatedPaid * 100) / 100,
        totalPaid: Math.round(totalPaid * 100) / 100,
        netBalance: Math.round(netBalance * 100) / 100,
        netPending: Math.round(netBalance * 100) / 100,
      },
      totals: {
        totalPayable: Math.round(totalPayable * 100) / 100,
        totalPaid: Math.round(totalPaid * 100) / 100,
        netPending: Math.round(netBalance * 100) / 100,
        unallocatedPaid: Math.round(unallocatedPaid * 100) / 100,
      },
    };
  },

  // ==========================================
  // VENDOR REPORT (Action: "vendor.report")
  // ==========================================

  /**
   * Consolidated report of all vendors in a single batched pass
   */
  getVendorReport(filters, sessionToken) {
    requireSession(sessionToken);
    filters = filters || {};

    const allVendors = SheetRepo.getAllRows('vendors', false).filter((v) => SheetRepo.isRowActive(v));
    const allEnquiries = SheetRepo.getAllRows('enquiries', false);
    const allPayments = SheetRepo.getAllRows('vendor_payments', false);
    const allVehicles = SheetRepo.getAllRows('vehicles', true);

    const vehicleMap = {};
    allVehicles.forEach((v) => {
      vehicleMap[v.id] = v;
    });

    // Validate optional date filters strictly (Asia/Kolkata calendar keys)
    let fromKey = '';
    let toKey = '';
    if (filters.fromDate !== undefined && filters.fromDate !== null && String(filters.fromDate).trim() !== '') {
      fromKey = this._toIstDateKey(filters.fromDate);
      if (!fromKey) {
        const err = new Error('VALIDATION_ERROR: Invalid fromDate "' + filters.fromDate + '". Expected DD-MM-YYYY or YYYY-MM-DD.');
        err.code = 'VALIDATION_ERROR';
        throw err;
      }
    }
    if (filters.toDate !== undefined && filters.toDate !== null && String(filters.toDate).trim() !== '') {
      toKey = this._toIstDateKey(filters.toDate);
      if (!toKey) {
        const err = new Error('VALIDATION_ERROR: Invalid toDate "' + filters.toDate + '". Expected DD-MM-YYYY or YYYY-MM-DD.');
        err.code = 'VALIDATION_ERROR';
        throw err;
      }
    }
    if (fromKey && toKey && fromKey > toKey) {
      const err = new Error('VALIDATION_ERROR: fromDate cannot be after toDate.');
      err.code = 'VALIDATION_ERROR';
      throw err;
    }

    const hasDateFilter = Boolean(fromKey || toKey);

    // Filter enquiries by criteria (strictly active rows only, inclusive IST date boundaries)
    const filteredEnquiries = allEnquiries.filter((e) => {
      if (!e || e.deletedAt) return false;
      if (filters.vendorId && e.vendorId !== filters.vendorId) return false;
      if (filters.companyId && e.companyId !== filters.companyId) return false;
      if (filters.clientId && e.clientId !== filters.clientId) return false;
      if (filters.loadingType && e.loadingType !== filters.loadingType) return false;

      if (hasDateFilter) {
        const enqKey = this._toIstDateKey(e.date || e.bookingDate || e.createdAt);
        if (!enqKey) return false;
        if (fromKey && enqKey < fromKey) return false;
        if (toKey && enqKey > toKey) return false;
      }

      return true;
    });

    // Filter payments by date if provided (strictly active rows only, inclusive IST date boundaries)
    const filteredPayments = allPayments.filter((p) => {
      if (!p || p.deletedAt) return false;
      if (filters.vendorId && p.vendorId !== filters.vendorId) return false;

      if (hasDateFilter) {
        const payKey = this._toIstDateKey(p.paymentDate || p.createdAt);
        if (!payKey) return false;
        if (fromKey && payKey < fromKey) return false;
        if (toKey && payKey > toKey) return false;
      }

      return true;
    });

    // Map enquiries and payments by vendor (exact integer paise)
    const enquiriesByVendor = {};
    const paymentsByVendorPaise = {};
    const vehiclesByVendor = {};

    filteredEnquiries.forEach((e) => {
      const vId = e.vendorId || 'NO_VENDOR';
      if (!enquiriesByVendor[vId]) enquiriesByVendor[vId] = [];
      enquiriesByVendor[vId].push(e);

      if (!vehiclesByVendor[vId]) vehiclesByVendor[vId] = new Set();
      const veh = vehicleMap[e.vehicleId];
      const vehNumber = veh ? veh.vehicleNumber : e.vehicleNumber;
      if (vehNumber) vehiclesByVendor[vId].add(vehNumber);
    });

    filteredPayments.forEach((p) => {
      const vId = p.vendorId || 'NO_VENDOR';
      paymentsByVendorPaise[vId] = (paymentsByVendorPaise[vId] || 0) + this._toPaise(p.amount);
    });

    // Build report rows (exact integer paise)
    const rows = [];
    const grandPaise = {
      vehicleCount: 0,
      tripCount: 0,
      advance: 0,
      diesel: 0,
      halting: 0,
      extraAdvance: 0,
      bonus: 0,
      totalAmount: 0,
      paid: 0,
      pending: 0,
      grossPending: 0,
      overpaidCredit: 0,
    };

    const targetVendors = filters.vendorId
      ? allVendors.filter((v) => v.id === filters.vendorId)
      : allVendors;

    targetVendors.forEach((vendor) => {
      const enqs = enquiriesByVendor[vendor.id] || [];
      const paidPaise = paymentsByVendorPaise[vendor.id] || 0;
      const vehiclesSet = vehiclesByVendor[vendor.id] || new Set();

      let advancePaise = 0;
      let dieselPaise = 0;
      let haltingPaise = 0;
      let extraAdvancePaise = 0;
      let bonusPaise = 0;
      let totalAmountPaise = 0;

      enqs.forEach((enq) => {
        const vp = VendorFinance.computeVendorPayable(enq, []);
        advancePaise += this._toPaise(vp.advance);
        dieselPaise += this._toPaise(vp.diesel);
        haltingPaise += this._toPaise(vp.halting);
        extraAdvancePaise += this._toPaise(vp.extraAdvance);
        bonusPaise += this._toPaise(vp.bonus);
        totalAmountPaise += this._toPaise(vp.totalPayable);
      });

      const pendingPaise = totalAmountPaise - paidPaise;

      if (enqs.length > 0 || paidPaise > 0 || filters.vendorId) {
        const row = {
          vendorId: vendor.id,
          vendorName: vendor.name,
          contactPerson: vendor.contactPerson || '-',
          phone: vendor.phone || '-',
          vehicleCount: vehiclesSet.size,
          tripCount: enqs.length,
          advance: this._paiseToRupees(advancePaise),
          diesel: this._paiseToRupees(dieselPaise),
          halting: this._paiseToRupees(haltingPaise),
          extraAdvance: this._paiseToRupees(extraAdvancePaise),
          bonus: this._paiseToRupees(bonusPaise),
          totalAmount: this._paiseToRupees(totalAmountPaise),
          paid: this._paiseToRupees(paidPaise),
          pending: this._paiseToRupees(pendingPaise),
        };

        rows.push(row);

        grandPaise.vehicleCount += row.vehicleCount;
        grandPaise.tripCount += row.tripCount;
        grandPaise.advance += advancePaise;
        grandPaise.diesel += dieselPaise;
        grandPaise.halting += haltingPaise;
        grandPaise.extraAdvance += extraAdvancePaise;
        grandPaise.bonus += bonusPaise;
        grandPaise.totalAmount += totalAmountPaise;
        grandPaise.paid += paidPaise;
        grandPaise.pending += pendingPaise;
        if (pendingPaise > 0) {
          grandPaise.grossPending += pendingPaise;
        } else if (pendingPaise < 0) {
          grandPaise.overpaidCredit += pendingPaise;
        }
      }
    });

    const grandTotal = {
      vehicleCount: grandPaise.vehicleCount,
      tripCount: grandPaise.tripCount,
      advance: this._paiseToRupees(grandPaise.advance),
      diesel: this._paiseToRupees(grandPaise.diesel),
      halting: this._paiseToRupees(grandPaise.halting),
      extraAdvance: this._paiseToRupees(grandPaise.extraAdvance),
      bonus: this._paiseToRupees(grandPaise.bonus),
      totalAmount: this._paiseToRupees(grandPaise.totalAmount),
      paid: this._paiseToRupees(grandPaise.paid),
      pending: this._paiseToRupees(grandPaise.pending),
      grossPending: this._paiseToRupees(grandPaise.grossPending),
      overpaidCredit: this._paiseToRupees(grandPaise.overpaidCredit),
    };

    return {
      rows,
      grandTotal,
      vendorCount: rows.length,
      dateFilter: {
        fromDate: fromKey || null,
        toDate: toKey || null,
        timezone: 'Asia/Kolkata',
      },
    };
  },
};
