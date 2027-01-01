/**
 * Transport & Logistics Management System (TMS)
 * Phase 6 - Enquiry Logic Module (Enquiry.js)
 * STRICT RULES: R7 (Session), R13 (LockService on numbering), R14 (Batch reads/writes), D1, D2, D7, D8, D12, D13.
 */

const EnquiryModule = {
  STAGES: [
    'ENQUIRY_CREATED',
    'VEHICLE_ASSIGNED',
    'CONTAINER_MOVEMENT',
    'PORT_MOVEMENT',
    'COMPLETED',
    'BILLING',
    'PROCESSED',
  ],

  /**
   * Generates next Enquiry ID (sequential integer) and Transaction Number (TXN/YYYY-YY/00001)
   * under LockService to prevent race conditions.
   */
  _getNextNumbers() {
    const lock = LockService.getScriptLock();
    let acquiredHere = false;
    if (!lock.hasLock()) {
      lock.waitLock(30000); // 30s timeout
      acquiredHere = true;
    }

    try {
      const now = new Date().toISOString();
      const currentFy = getFinancialYear();
      const allSequences = SheetRepo.getAllRows('number_sequences', true);

      // 1. Resolve Enquiry Sequential Number
      let enquirySeqRow = allSequences.find((s) => s.sequenceKey === 'enquiry');
      let nextEnquiryNum;

      if (enquirySeqRow) {
        nextEnquiryNum = parseInt(enquirySeqRow.currentValue, 10) + 1;
        SheetRepo.updateRow('number_sequences', 'enquiry', {
          currentValue: nextEnquiryNum,
          updatedAt: now,
        });
      } else {
        // Check app_settings for initial start number
        const settings = SheetRepo.getRowById('app_settings', 'DEFAULT');
        const startNumber = settings && settings.enquiryStartNumber ? parseInt(settings.enquiryStartNumber, 10) : 10001;
        nextEnquiryNum = startNumber;
        SheetRepo.insertRow('number_sequences', {
          sequenceKey: 'enquiry',
          financialYear: 'ALL',
          currentValue: nextEnquiryNum,
          updatedAt: now,
        });
      }

      // 2. Resolve Transaction Number for current FY
      const txnKey = 'txn_' + currentFy;
      let txnSeqRow = allSequences.find((s) => s.sequenceKey === txnKey);
      let nextTxnNum;

      if (txnSeqRow) {
        nextTxnNum = parseInt(txnSeqRow.currentValue, 10) + 1;
        SheetRepo.updateRow('number_sequences', txnKey, {
          currentValue: nextTxnNum,
          updatedAt: now,
        });
      } else {
        nextTxnNum = 1;
        SheetRepo.insertRow('number_sequences', {
          sequenceKey: txnKey,
          financialYear: currentFy,
          currentValue: nextTxnNum,
          updatedAt: now,
        });
      }

      const paddedTxn = ('00000' + nextTxnNum).slice(-5);
      const transactionNumber = 'TXN/' + currentFy + '/' + paddedTxn;

      // 3. Resolve Invoice Sequential Number for current Year (Format: INV-YYYY-001)
      const currentYear = new Date().getFullYear();
      const invoiceKey = 'invoice_' + currentYear;
      let invSeqRow = allSequences.find((s) => s.sequenceKey === invoiceKey);
      let nextInvNum;

      if (invSeqRow) {
        nextInvNum = parseInt(invSeqRow.currentValue, 10) + 1;
        SheetRepo.updateRow('number_sequences', invoiceKey, {
          currentValue: nextInvNum,
          updatedAt: now,
        });
      } else {
        // Fallback scan: check existing enquiries in case sequences was reset
        let maxExisting = 0;
        try {
          const enqRows = SheetRepo.getAllRows('enquiries', false);
          const prefix = 'INV-' + currentYear + '-';
          enqRows.forEach((r) => {
            if (r.invoiceNumber && String(r.invoiceNumber).startsWith(prefix)) {
              const numPart = parseInt(String(r.invoiceNumber).replace(prefix, ''), 10);
              if (!isNaN(numPart) && numPart > maxExisting) {
                maxExisting = numPart;
              }
            }
          });
        } catch (e) {
          // ignore scan error
        }
        nextInvNum = maxExisting + 1;
        SheetRepo.insertRow('number_sequences', {
          sequenceKey: invoiceKey,
          financialYear: String(currentYear),
          currentValue: nextInvNum,
          updatedAt: now,
        });
      }

      const paddedInv = ('000' + nextInvNum).slice(-3);
      const invoiceNumber = 'INV-' + currentYear + '-' + paddedInv;

      return {
        enquiryNumber: nextEnquiryNum,
        transactionNumber,
        invoiceNumber,
      };
    } finally {
      if (acquiredHere) {
        lock.releaseLock();
      }
    }
  },

  /**
   * Find-or-create Vehicle (D12: Uppercase alphanumeric)
   */
  _resolveVehicle(input, vendorId, sessionUserId) {
    if (!input || !String(input).trim()) return null;
    const str = String(input).trim();

    // Check if ID
    const byId = SheetRepo.getRowById('vehicles', str);
    if (byId) {
      if (!SheetRepo.isRowActive(byId)) {
        const err = new Error('Referenced vehicle ID "' + byId.id + '" is inactive/deactivated.');
        err.code = 'INACTIVE_REFERENCE';
        throw err;
      }
      return byId;
    }

    // Clean format
    const cleaned = str.replace(/[\s-]/g, '').toUpperCase();
    const regex = /^[A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{4}$/;
    if (!regex.test(cleaned)) {
      throw new Error('Invalid vehicle number format: "' + str + '". Expected standard uppercase format like TN04AB1234.');
    }

    const allVehicles = SheetRepo.getAllRows('vehicles', false);
    const existing = allVehicles.find((v) => v.vehicleNumber === cleaned);
    if (existing) {
      if (!SheetRepo.isRowActive(existing)) {
        const err = new Error('Referenced vehicle "' + existing.vehicleNumber + '" is inactive/deactivated.');
        err.code = 'INACTIVE_REFERENCE';
        throw err;
      }
      return existing;
    }

    // Auto-create new vehicle
    const newVehicle = {
      id: 'VEH-' + Utilities.getUuid().slice(0, 8).toUpperCase(),
      vehicleNumber: cleaned,
      vehicleType: '40ft Flatbed Trailer',
      vendorId: vendorId || '',
      active: true,
    };
    const created = SheetRepo.insertRow('vehicles', newVehicle, sessionUserId);
    writeAuditLog('vehicles', created.id, 'CREATE', null, created, sessionUserId);
    return created;
  },

  /**
   * Find-or-create Driver (D12: 10-digit mobile starting with 6-9)
   */
  _resolveDriver(input, phoneInput, sessionUserId) {
    if (!input || !String(input).trim()) return null;
    const str = String(input).trim();

    // Check if ID
    const byId = SheetRepo.getRowById('drivers', str);
    if (byId) {
      if (!SheetRepo.isRowActive(byId)) {
        const err = new Error('Referenced driver ID "' + byId.id + '" is inactive/deactivated.');
        err.code = 'INACTIVE_REFERENCE';
        throw err;
      }
      return byId;
    }

    const phoneStr = phoneInput ? String(phoneInput).replace(/[\s-]/g, '') : str.replace(/[\s-]/g, '');
    const phoneRegex = /^[6-9]\d{9}$/;

    const allDrivers = SheetRepo.getAllRows('drivers', false);
    const existing = allDrivers.find((d) => d.phone === phoneStr || d.name.toLowerCase() === str.toLowerCase());
    if (existing) {
      if (!SheetRepo.isRowActive(existing)) {
        const err = new Error('Referenced driver "' + existing.name + '" is inactive/deactivated.');
        err.code = 'INACTIVE_REFERENCE';
        throw err;
      }
      return existing;
    }

    if (!phoneRegex.test(phoneStr)) {
      throw new Error('Invalid driver phone number: "' + phoneStr + '". Must be a valid 10-digit Indian mobile number.');
    }

    // Auto-create driver
    const newDriver = {
      id: 'DRV-' + Utilities.getUuid().slice(0, 8).toUpperCase(),
      name: str.length > 10 && isNaN(Number(str)) ? str : 'Driver ' + phoneStr.slice(-4),
      phone: phoneStr,
      licenseNumber: '',
      active: true,
    };
    const created = SheetRepo.insertRow('drivers', newDriver, sessionUserId);
    writeAuditLog('drivers', created.id, 'CREATE', null, created, sessionUserId);
    return created;
  },

  /**
   * Find-or-create Container (D12: 4 uppercase letters + 7 digits)
   */
  _resolveContainer(input, containerType, sessionUserId) {
    if (!input || !String(input).trim()) return null;
    const str = String(input).trim();

    // Check if ID
    const byId = SheetRepo.getRowById('containers', str);
    if (byId) return byId;

    const cleaned = str.replace(/[\s-]/g, '').toUpperCase();
    const regex = /^[A-Z]{4}[0-9]{7}$/;
    if (!regex.test(cleaned)) {
      throw new Error('Invalid container number format: "' + str + '". Expected 4 uppercase letters followed by 7 digits (e.g. MSCU1234567).');
    }

    const allContainers = SheetRepo.getAllRows('containers', false);
    const existing = allContainers.find((c) => c.containerNumber === cleaned);
    if (existing) return existing;

    // Auto-create container
    const newContainer = {
      id: 'CON-' + Utilities.getUuid().slice(0, 8).toUpperCase(),
      containerNumber: cleaned,
      containerType: containerType || '40ft Standard',
    };
    const created = SheetRepo.insertRow('containers', newContainer, sessionUserId);
    writeAuditLog('containers', created.id, 'CREATE', null, created, sessionUserId);
    return created;
  },

  /**
   * Parses various timestamp formats into milliseconds epoch for validation
   */
  _parseTime(val) {
    if (!val) return null;
    if (val instanceof Date) return val.getTime();

    const str = String(val).trim();
    // Try DD-MM-YYYY hh:mm A or DD-MM-YYYY HH:mm
    const customMatch = str.match(/^(\d{2})[-/](\d{2})[-/](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?)?$/i);
    if (customMatch) {
      const d = parseInt(customMatch[1], 10);
      const m = parseInt(customMatch[2], 10) - 1;
      const y = parseInt(customMatch[3], 10);
      let hh = customMatch[4] ? parseInt(customMatch[4], 10) : 0;
      const mm = customMatch[5] ? parseInt(customMatch[5], 10) : 0;
      const ss = customMatch[6] ? parseInt(customMatch[6], 10) : 0;
      const ampm = customMatch[7] ? customMatch[7].toUpperCase() : null;

      if (ampm === 'PM' && hh < 12) hh += 12;
      if (ampm === 'AM' && hh === 12) hh = 0;

      return new Date(y, m, d, hh, mm, ss).getTime();
    }

    const parsed = Date.parse(str);
    return isNaN(parsed) ? null : parsed;
  },

  /**
   * Action: "enquiry.create"
   * Atomic dual-sheet write (enquiries + movements) with compensatory rollback.
   */
  create(data, sessionToken) {
    const session = requireSession(sessionToken);
    if (!data) throw new Error('Enquiry payload is required.');

    // 1. Validation of required basic fields
    if (!data.companyId) throw new Error('Company is required.');
    if (!data.clientId) throw new Error('Client is required.');
    if (!data.loadingType || !['Import', 'Export', 'Empty', 'Offload', 'Flattrack'].includes(data.loadingType)) {
      throw new Error('Loading Type must be one of: "Import", "Export", "Empty", "Offload", "Flattrack".');
    }

    // Verify authoritative active company, client, and optional vendor references before any writes
    const company = SheetRepo.assertActiveReference('companies', data.companyId, 'company');
    const client = SheetRepo.assertActiveReference('clients', data.clientId, 'client');
    if (data.vendorId) {
      SheetRepo.assertActiveReference('vendors', data.vendorId, 'vendor');
    }

    // 2. Resolve assets (find-or-create)
    const vehicleObj = this._resolveVehicle(data.vehicleNumber || data.vehicleId, data.vendorId, session.userId);
    const driverObj = this._resolveDriver(data.driverName || data.driverId, data.driverPhone, session.userId);
    const containerObj = this._resolveContainer(data.containerNumber || data.containerId, data.containerType, session.userId);

    // 3. Acquire lock and generate sequential numbers
    const { enquiryNumber, transactionNumber, invoiceNumber } = this._getNextNumbers();
    const enquiryId = data._preparedId ? String(data._preparedId) : ('ENQ-' + enquiryNumber);

    const now = new Date();
    const dateFormatted = Utilities.formatDate(now, 'Asia/Kolkata', 'dd-MM-yyyy');

    // Auto-assign invoiceNumber if blank
    const resolvedInvoiceNumber = (data.invoiceNumber && String(data.invoiceNumber).trim() !== '')
      ? String(data.invoiceNumber).trim()
      : invoiceNumber;

    // 4. Construct Enquiry Record
    const enquiryRecord = {
      id: enquiryId,
      enquiryNumber: enquiryNumber,
      transactionNumber: transactionNumber,
      date: data.date || dateFormatted,
      companyId: data.companyId,
      clientId: data.clientId,
      loadingType: data.loadingType,
      vehicleId: vehicleObj ? vehicleObj.id : '',
      driverId: driverObj ? driverObj.id : '',
      containerId: containerObj ? containerObj.id : '',
      sealNumber: data.sealNumber || '',
      stage: data.stage || 'COMPLETED',
      vendorId: data.vendorId || (vehicleObj && vehicleObj.vendorId ? vehicleObj.vendorId : ''),
      freightAmount: parseFloat(data.freightAmount) || 0,
      dieselAmount: parseFloat(data.dieselAmount) || 0,
      advanceAmount: parseFloat(data.advanceAmount) || 0,
      extraAdvance: parseFloat(data.extraAdvance) || 0,
      haltingDays: parseInt(data.haltingDays, 10) || 0,
      haltingAmount: parseFloat(data.haltingAmount) || 0,
      bonus: parseFloat(data.bonus) || 0,
      bookingNumber: data.bookingNumber || '',
      bookingDate: data.bookingDate || '',
      containerSize: data.containerSize || '',
      noOfContainers: data.noOfContainers || 1,
      weight: data.weight || '',
      clientAddress: data.clientAddress || '',
      comments: data.comments || '',
      containers: Array.isArray(data.containers) ? JSON.stringify(data.containers) : (data.containers || ''),
      otherCharges: parseFloat(data.otherCharges) || 0,
      customCharges: Array.isArray(data.customCharges) ? JSON.stringify(data.customCharges) : (data.customCharges || ''),
      numCustomCharges: Array.isArray(data.customCharges) ? data.customCharges.length : (parseInt(data.numCustomCharges, 10) || 0),
      shipmentDate: data.shipmentDate || '',
      containerFrom: data.containerFrom || '',
      containerTo: data.containerTo || '',
      invoiceNumber: resolvedInvoiceNumber,
      invoiceDate: data.invoiceDate || dateFormatted,
      truckCount20: parseInt(data.truckCount20, 10) || 0,
      truckCount40: parseInt(data.truckCount40, 10) || 0,
      billId: '',
      completedAt: String(data.stage || 'COMPLETED').toUpperCase() === 'COMPLETED' ? new Date().toISOString() : '',
      active: true,
    };

    // 5. Dual-Sheet Atomic Insert with Rollback
    let insertedEnquiry;
    try {
      insertedEnquiry = SheetRepo.insertRow('enquiries', enquiryRecord, session.userId);
    } catch (err) {
      throw new Error('Failed to create enquiry row: ' + err.message);
    }

    let insertedMovement;
    try {
      const movementRecord = {
        id: 'MOV-' + enquiryNumber,
        enquiryId: enquiryId,
        companyInTime: data.companyInTime || '',
        companyOutTime: data.companyOutTime || '',
        printInTime: data.printInTime || '',
        printOutTime: data.printOutTime || '',
        portInTime: data.portInTime || '',
        portOutTime: data.portOutTime || '',
        movementStatus: data.movementStatus || 'MOVED',
        shippingStatus: data.shippingStatus || 'COMPLETED',
      };
      insertedMovement = SheetRepo.insertRow('movements', movementRecord, session.userId);
    } catch (err) {
      // Compensatory Rollback: Delete the enquiry row just created under ScriptLock
      try {
        SheetRepo.hardDeleteRow('enquiries', enquiryId);
      } catch (rollbackErr) {
        Logger.log('Critical: Compensatory rollback failed: ' + rollbackErr.message);
      }
      throw new Error('Failed to create linked movement row (enquiry rolled back): ' + err.message);
    }

    // 6. Record Initial Stage History
    SheetRepo.insertRow('stage_history', {
      id: 'STG-' + Utilities.getUuid().slice(0, 8).toUpperCase(),
      enquiryId: enquiryId,
      fromStage: '',
      toStage: enquiryRecord.stage || 'COMPLETED',
      direction: 'FORWARD',
      remarks: 'Initial enquiry creation - ' + (enquiryRecord.stage === 'COMPLETED' ? 'Port operations finished' : enquiryRecord.stage),
      timestamp: now.toISOString(),
    }, session.userId);

    // 7. Audit Log
    writeAuditLog('enquiries', enquiryId, 'CREATE', null, insertedEnquiry, session.userId);

    // 8. Auto-Sync Enquiry Expenses (Rule D8)
    if (typeof ExpensesModule !== 'undefined' && ExpensesModule.syncEnquiryExpenses) {
      ExpensesModule.syncEnquiryExpenses(insertedEnquiry, session.userId);
    }

    return {
      enquiry: insertedEnquiry,
      movement: insertedMovement,
      vendorFinance: computeVendorPayable(insertedEnquiry),
    };
  },

  /**
   * Helpers for deterministic cursor pagination in enquiry.list
   */
  _getSortKey(record, sortField) {
    if (sortField === 'enquiryNumber') {
      return parseInt(String(record.enquiryNumber || record.id || '').replace(/\D/g, ''), 10) || 0;
    }
    if (sortField === 'freightAmount') {
      return Number(record.freightAmount) || 0;
    }
    if (sortField === 'date' || sortField === 'createdAt' || sortField === 'updatedAt') {
      return this._parseTime(record[sortField]) || 0;
    }
    return String(record[sortField] !== undefined && record[sortField] !== null ? record[sortField] : '');
  },

  _compareForSort(a, b, sortField, sortOrderDir) {
    const keyA = this._getSortKey(a, sortField);
    const keyB = this._getSortKey(b, sortField);
    let cmp = 0;
    if (typeof keyA === 'number' && typeof keyB === 'number') {
      cmp = keyA - keyB;
    } else {
      cmp = String(keyA).localeCompare(String(keyB));
    }
    if (cmp !== 0) return cmp * sortOrderDir;
    // Mandatory stable tie-breaker on unique enquiry ID
    return String(a.id || '').localeCompare(String(b.id || ''));
  },

  _encodeCursor(obj) {
    const json = JSON.stringify(obj);
    if (typeof Utilities !== 'undefined' && Utilities.base64EncodeWebSafe) {
      return Utilities.base64EncodeWebSafe(json).replace(/=+$/, '');
    }
    return Buffer.from(json, 'utf8').toString('base64url');
  },

  _computeFilterHash(filters, search) {
    const canonical = JSON.stringify({
      search: search || '',
      companyId: filters.companyId || '',
      clientId: filters.clientId || '',
      stage: filters.stage || '',
      stages: Array.isArray(filters.stages) ? filters.stages : [],
      vendorId: filters.vendorId || '',
      loadingType: filters.loadingType || '',
      movementStatus: filters.movementStatus || '',
      shippingStatus: filters.shippingStatus || '',
      dateFromMs: filters.dateFromMs || 0,
      dateToMs: filters.dateToMs || 0,
    });
    let h = 2166136261;
    for (let i = 0; i < canonical.length; i++) {
      h ^= canonical.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
  },

  _decodeAndValidateCursor(cursorStr, sortField, sortOrder, expectedFilterHash) {
    if (typeof cursorStr !== 'string' || cursorStr.trim() === '' || cursorStr.length > 512) {
      const err = new Error('INVALID_CURSOR: Pagination cursor must be a valid non-empty token.');
      err.code = 'INVALID_CURSOR';
      throw err;
    }
    let decoded;
    try {
      let jsonStr;
      if (typeof Utilities !== 'undefined' && Utilities.base64DecodeWebSafe) {
        const padded = cursorStr + '==='.slice((cursorStr.length + 3) % 4);
        const bytes = Utilities.base64DecodeWebSafe(padded);
        jsonStr = Utilities.newBlob(bytes).getDataAsString('UTF-8');
      } else {
        jsonStr = Buffer.from(cursorStr, 'base64url').toString('utf8');
      }
      decoded = JSON.parse(jsonStr);
    } catch (e) {
      const err = new Error('INVALID_CURSOR: Malformed pagination cursor.');
      err.code = 'INVALID_CURSOR';
      throw err;
    }
    if (
      !decoded ||
      decoded.v !== 1 ||
      decoded.sortField !== sortField ||
      decoded.sortOrder !== sortOrder ||
      decoded.filterHash !== expectedFilterHash ||
      typeof decoded.lastId !== 'string' ||
      decoded.lastId.trim() === '' ||
      decoded.lastSortValue === undefined
    ) {
      const err = new Error('INVALID_CURSOR: Cursor parameters do not match active sort or filter configuration.');
      err.code = 'INVALID_CURSOR';
      throw err;
    }
    return decoded;
  },

  _isStrictlyAfterCursor(record, cursorObj, sortField, sortOrderDir) {
    const key = this._getSortKey(record, sortField);
    const cursorVal = cursorObj.lastSortValue;
    let cmp = 0;
    if (typeof key === 'number' && typeof cursorVal === 'number') {
      cmp = key - cursorVal;
    } else {
      cmp = String(key).localeCompare(String(cursorVal));
    }
    if (cmp !== 0) return (cmp * sortOrderDir) > 0;
    return String(record.id || '').localeCompare(cursorObj.lastId) > 0;
  },

  _matchesEnquiryFilters(e, filters, movMap) {
    if (filters.companyId && e.companyId !== filters.companyId) return false;
    if (filters.clientId && e.clientId !== filters.clientId) return false;
    if (filters.stage && e.stage !== filters.stage) return false;
    if (filters.stages && Array.isArray(filters.stages) && !filters.stages.includes(e.stage)) return false;
    if (filters.vendorId && e.vendorId !== filters.vendorId) return false;
    if (filters.loadingType && e.loadingType !== filters.loadingType) return false;

    if (filters.movementStatus || filters.shippingStatus) {
      const mov = movMap ? movMap.get(e.id) : null;
      if (filters.movementStatus && (!mov || mov.movementStatus !== filters.movementStatus)) return false;
      if (filters.shippingStatus && (!mov || mov.shippingStatus !== filters.shippingStatus)) return false;
    }

    if (filters.dateFromMs) {
      const enqDateMs = this._parseTime(e.date || e.createdAt);
      if (enqDateMs && enqDateMs < filters.dateFromMs) return false;
    }
    if (filters.dateToMs) {
      const enqDateMs = this._parseTime(e.date || e.createdAt);
      if (enqDateMs && enqDateMs > (filters.dateToMs + 86399999)) return false;
    }
    return true;
  },

  /**
   * Physical-order-independent selective-column scan across the full enquiries sheet.
   * Reads only required key/filter/sort columns across all rows (no unsafe bottom-only early stop),
   * then re-resolves full row details by stable ID for the selected page only.
   */
  _scanEnquiriesSelectiveColumns(sortField, filters, search) {
    if (typeof SheetRepo.getSheet !== 'function') return null;
    const sheet = SheetRepo.getSheet('enquiries');
    const lastRow = sheet.getLastRow();
    const lastCol = sheet.getLastColumn();
    if (lastRow < 2 || lastCol < 1) {
      return {
        sheet: null,
        headers: [],
        records: [],
        rowsRead: 0,
        totalSheetRows: 0,
        cellsRead: 0,
        totalCellsInSheet: 0,
        columnsRead: 0,
        totalColumns: lastCol,
      };
    }

    const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
    const colIndex = {};
    for (let c = 0; c < headers.length; c++) {
      if (headers[c]) colIndex[String(headers[c])] = c + 1; // 1-based sheet column
    }

    const requiredCols = ['id', 'deletedAt', sortField];
    if (sortField === 'enquiryNumber') requiredCols.push('enquiryNumber');
    if (filters.companyId) requiredCols.push('companyId');
    if (filters.clientId) requiredCols.push('clientId');
    if (filters.stage || filters.stages) requiredCols.push('stage');
    if (filters.vendorId) requiredCols.push('vendorId');
    if (filters.loadingType) requiredCols.push('loadingType');
    if (filters.dateFromMs || filters.dateToMs) {
      requiredCols.push('date', 'createdAt');
    }
    if (search) {
      requiredCols.push('enquiryNumber', 'transactionNumber', 'bookingNumber', 'sealNumber', 'vehicleId', 'driverId', 'containerId', 'companyId', 'clientId');
    }

    const colSet = new Set();
    for (let i = 0; i < requiredCols.length; i++) {
      const idx = colIndex[requiredCols[i]];
      if (idx) colSet.add(idx);
    }
    const sortedCols = Array.from(colSet).sort((a, b) => a - b);
    if (sortedCols.length === 0) {
      for (let c = 1; c <= lastCol; c++) sortedCols.push(c);
    }

    // Group adjacent required columns into minimal contiguous column spans
    const spans = [];
    for (let i = 0; i < sortedCols.length; i++) {
      const col = sortedCols[i];
      if (spans.length === 0 || col !== spans[spans.length - 1].end + 1) {
        spans.push({ start: col, end: col });
      } else {
        spans[spans.length - 1].end = col;
      }
    }

    const numRows = lastRow - 1;
    const records = new Array(numRows);
    for (let r = 0; r < numRows; r++) {
      records[r] = { _scanRowNumber: r + 2 };
    }

    let columnsRead = 0;
    for (let s = 0; s < spans.length; s++) {
      const sp = spans[s];
      const width = sp.end - sp.start + 1;
      columnsRead += width;
      const values = sheet.getRange(2, sp.start, numRows, width).getValues();
      const spanHeaders = headers.slice(sp.start - 1, sp.end);
      for (let r = 0; r < numRows; r++) {
        const rowData = values[r];
        for (let c = 0; c < spanHeaders.length; c++) {
          if (spanHeaders[c]) records[r][spanHeaders[c]] = rowData[c];
        }
      }
    }

    const activeRecords = [];
    for (let r = 0; r < numRows; r++) {
      if (!records[r].deletedAt) {
        activeRecords.push(records[r]);
      }
    }

    return {
      sheet,
      headers,
      records: activeRecords,
      rowsRead: numRows,
      totalSheetRows: numRows,
      cellsRead: numRows * columnsRead,
      totalCellsInSheet: numRows * lastCol,
      columnsRead,
      totalColumns: lastCol,
    };
  },

  _resolveFullPageByStableIds(scanResult, selectedKeyItems) {
    if (!selectedKeyItems || selectedKeyItems.length === 0) return { items: [], staleDetected: false };
    const sheet = scanResult.sheet;
    const headers = scanResult.headers;
    const lastCol = scanResult.totalColumns;
    const idIdx = headers.indexOf('id');
    const delIdx = headers.indexOf('deletedAt');
    const fullItems = [];
    let staleDetected = false;

    for (let i = 0; i < selectedKeyItems.length; i++) {
      const expected = selectedKeyItems[i];
      const rowNum = expected._scanRowNumber;
      const rowVals = sheet.getRange(rowNum, 1, 1, lastCol).getValues()[0];
      if (!rowVals || (idIdx !== -1 && String(rowVals[idIdx]) !== String(expected.id)) || (delIdx !== -1 && rowVals[delIdx])) {
        staleDetected = true;
        break;
      }
      const fullRec = { _rowNumber: rowNum };
      for (let c = 0; c < headers.length; c++) {
        if (headers[c]) fullRec[headers[c]] = rowVals[c];
      }
      fullItems.push(fullRec);
    }

    return { items: fullItems, staleDetected };
  },

  /**
   * Action: "enquiry.list"
   * Physical-order-independent deterministic cursor pagination with selective-column scan.
   */
  list(params, sessionToken) {
    requireSession(sessionToken);
    const t0 = Date.now();

    const search = String(params?.search || '').trim().toLowerCase();
    const companyId = params?.companyId;
    const clientId = params?.clientId;
    const stage = params?.stage;
    const stages = params?.stages;
    const vendorId = params?.vendorId;
    const loadingType = params?.loadingType;
    const movementStatus = params?.movementStatus;
    const shippingStatus = params?.shippingStatus;
    const isExportAll = params?.exportAll === true || params?.exportAll === 'true';
    const maxLimit = isExportAll ? 3000 : 100;
    const page = Math.max(1, parseInt(params?.page || '1', 10));
    const limit = Math.min(maxLimit, Math.max(1, parseInt(params?.limit || '20', 10)));

    const ALLOWED_SORT_FIELDS = ['enquiryNumber', 'id', 'date', 'createdAt', 'updatedAt', 'freightAmount', 'stage', 'loadingType', 'companyId', 'clientId'];
    const sortField = params?.sortField || 'enquiryNumber';
    if (!ALLOWED_SORT_FIELDS.includes(sortField)) {
      throw new Error('Invalid sortField: "' + sortField + '"');
    }
    const sortOrderStr = params?.sortOrder === 'asc' ? 'asc' : 'desc';
    const sortOrderDir = sortOrderStr === 'asc' ? 1 : -1;

    const dateFromMs = params?.dateFrom ? this._parseTime(params.dateFrom) : null;
    const dateToMs = params?.dateTo ? this._parseTime(params.dateTo) : null;
    const filters = {
      companyId, clientId, stage, stages, vendorId, loadingType,
      movementStatus, shippingStatus, dateFromMs, dateToMs,
    };
    const filterHash = this._computeFilterHash(filters, search);

    let cursorObj = null;
    if (params?.cursor !== undefined && params?.cursor !== null && String(params.cursor).trim() !== '') {
      cursorObj = this._decodeAndValidateCursor(String(params.cursor).trim(), sortField, sortOrderStr, filterHash);
    }

    let enquiriesRowsRead = 0;
    let totalSheetRows = 0;
    let cellsRead = 0;
    let totalCellsInSheet = 0;
    let columnsRead = 0;
    let totalColumns = 0;
    let total = 0;
    let hasMore = false;
    let pageRawItems = [];

    let movMap = null;
    let vehMap = null;
    let drvMap = null;
    let conMap = null;
    let cmpMap = null;
    let cliMap = null;

    const loadLookupMaps = () => {
      if (movMap) return;
      const movements = SheetRepo.getAllRows('movements', false);
      const vehicles = SheetRepo.getAllRows('vehicles', true);
      const drivers = SheetRepo.getAllRows('drivers', true);
      const containers = SheetRepo.getAllRows('containers', true);
      const companies = SheetRepo.getAllRows('companies', true);
      const clients = SheetRepo.getAllRows('clients', true);

      movMap = new Map();
      movements.forEach((m) => movMap.set(m.enquiryId, m));
      vehMap = new Map();
      vehicles.forEach((v) => vehMap.set(v.id, v.vehicleNumber));
      drvMap = new Map();
      drivers.forEach((d) => drvMap.set(d.id, d.name + ' (' + d.phone + ')'));
      conMap = new Map();
      containers.forEach((c) => conMap.set(c.id, c.containerNumber));
      cmpMap = new Map();
      companies.forEach((c) => cmpMap.set(c.id, c.name));
      cliMap = new Map();
      clients.forEach((c) => cliMap.set(c.id, c.name));
    };

    const filterAndSort = (allActiveRows) => {
      if (search || movementStatus || shippingStatus) {
        loadLookupMaps();
      }
      const filtered = allActiveRows.filter((e) => {
        if (!this._matchesEnquiryFilters(e, filters, movMap)) return false;
        if (search) {
          const vehNum = (vehMap.get(e.vehicleId) || '').toLowerCase();
          const drvName = (drvMap.get(e.driverId) || '').toLowerCase();
          const conNum = (conMap.get(e.containerId) || '').toLowerCase();
          const cmpName = (cmpMap.get(e.companyId) || '').toLowerCase();
          const cliName = (cliMap.get(e.clientId) || '').toLowerCase();

          const match =
            String(e.id || '').toLowerCase().includes(search) ||
            String(e.enquiryNumber || '').toLowerCase().includes(search) ||
            String(e.transactionNumber || '').toLowerCase().includes(search) ||
            String(e.bookingNumber || '').toLowerCase().includes(search) ||
            String(e.sealNumber || '').toLowerCase().includes(search) ||
            vehNum.includes(search) ||
            drvName.includes(search) ||
            conNum.includes(search) ||
            cmpName.includes(search) ||
            cliName.includes(search);

          if (!match) return false;
        }
        return true;
      });
      filtered.sort((a, b) => this._compareForSort(a, b, sortField, sortOrderDir));
      return filtered;
    };

    const MAX_RETRIES = 1;
    let selectiveScanUsed = false;

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      const scanRes = this._scanEnquiriesSelectiveColumns(sortField, filters, search);
      if (scanRes && !isExportAll) {
        selectiveScanUsed = true;
        enquiriesRowsRead = scanRes.rowsRead;
        totalSheetRows = scanRes.totalSheetRows;
        cellsRead = scanRes.cellsRead;
        totalCellsInSheet = scanRes.totalCellsInSheet;
        columnsRead = scanRes.columnsRead;
        totalColumns = scanRes.totalColumns;

        const sorted = filterAndSort(scanRes.records);
        total = sorted.length;

        let selectedKeys;
        if (cursorObj) {
          const afterCursor = sorted.filter((e) => this._isStrictlyAfterCursor(e, cursorObj, sortField, sortOrderDir));
          hasMore = afterCursor.length > limit;
          selectedKeys = afterCursor.slice(0, limit);
        } else {
          const startIndex = (page - 1) * limit;
          hasMore = startIndex + limit < sorted.length;
          selectedKeys = sorted.slice(startIndex, startIndex + limit);
        }

        if (selectedKeys.length === 0 || !scanRes.sheet) {
          pageRawItems = [];
          break;
        }

        const resolved = this._resolveFullPageByStableIds(scanRes, selectedKeys);
        if (!resolved.staleDetected) {
          pageRawItems = resolved.items;
          break;
        }
        // Bounded 1-retry fallback if a row shifted/changed between selective scan & full-row fetch
        if (attempt === MAX_RETRIES) {
          const fallbackRows = SheetRepo.getAllRows('enquiries', false);
          enquiriesRowsRead = fallbackRows.length;
          const fallbackSorted = filterAndSort(fallbackRows);
          total = fallbackSorted.length;
          if (cursorObj) {
            const after = fallbackSorted.filter((e) => this._isStrictlyAfterCursor(e, cursorObj, sortField, sortOrderDir));
            hasMore = after.length > limit;
            pageRawItems = after.slice(0, limit);
          } else {
            const sIdx = (page - 1) * limit;
            hasMore = sIdx + limit < fallbackSorted.length;
            pageRawItems = fallbackSorted.slice(sIdx, sIdx + limit);
          }
          break;
        }
      } else {
        const enquiries = SheetRepo.getAllRows('enquiries', false);
        enquiriesRowsRead = enquiries.length;
        totalSheetRows = enquiries.length;
        const sorted = filterAndSort(enquiries);
        total = sorted.length;
        if (cursorObj) {
          const afterCursor = sorted.filter((e) => this._isStrictlyAfterCursor(e, cursorObj, sortField, sortOrderDir));
          hasMore = afterCursor.length > limit;
          pageRawItems = afterCursor.slice(0, limit);
        } else {
          const startIndex = (page - 1) * limit;
          hasMore = startIndex + limit < sorted.length;
          pageRawItems = sorted.slice(startIndex, startIndex + limit);
        }
        break;
      }
    }

    if (pageRawItems.length > 0) {
      loadLookupMaps();
    }

    const pageItems = pageRawItems.map((e) => {
      const mov = movMap.get(e.id) || null;
      let parsedCustomCharges = [];
      if (Array.isArray(e.customCharges)) {
        parsedCustomCharges = e.customCharges;
      } else if (typeof e.customCharges === 'string' && e.customCharges.trim().startsWith('[')) {
        try { parsedCustomCharges = JSON.parse(e.customCharges); } catch (err) { console.warn('[EnquiryModule] Invalid customCharges JSON on enquiry ' + e.id + ':', err && err.message ? err.message : err); }
      }
      return {
        ...e,
        customCharges: parsedCustomCharges,
        movement: mov,
        companyName: cmpMap.get(e.companyId) || e.companyId,
        clientName: cliMap.get(e.clientId) || e.clientId,
        vehicleNumber: vehMap.get(e.vehicleId) || '',
        driverInfo: drvMap.get(e.driverId) || '',
        containerNumber: conMap.get(e.containerId) || '',
        vendorFinance: computeVendorPayable(e),
      };
    });

    let nextCursor = null;
    if (hasMore && pageItems.length > 0) {
      const lastItem = pageItems[pageItems.length - 1];
      nextCursor = this._encodeCursor({
        v: 1,
        sortField,
        sortOrder: sortOrderStr,
        filterHash,
        lastSortValue: this._getSortKey(lastItem, sortField),
        lastId: String(lastItem.id),
      });
    }

    return {
      items: pageItems,
      total,
      page,
      limit,
      nextCursor,
      hasMore,
      sortField,
      sortOrder: sortOrderStr,
      _perf: {
        enquiriesRowsRead,
        totalSheetRows,
        cellsRead,
        totalCellsInSheet,
        columnsRead,
        totalColumns,
        selectiveScanUsed,
        boundedRead: false,
        durationMs: Date.now() - t0,
      },
    };
  },

  /**
   * Action: "operations.movements"
   * Active movements (VEHICLE_ASSIGNED to PORT_MOVEMENT)
   */
  operationsMovements(params, sessionToken) {
    const enriched = Object.assign({}, params || {}, {
      stages: ['VEHICLE_ASSIGNED', 'CONTAINER_MOVEMENT', 'PORT_MOVEMENT'],
    });
    return this.list(enriched, sessionToken);
  },

  /**
   * Action: "operations.pending"
   * Uncompleted jobs (before COMPLETED stage)
   */
  operationsPending(params, sessionToken) {
    const enriched = Object.assign({}, params || {}, {
      stages: ['ENQUIRY_CREATED', 'VEHICLE_ASSIGNED', 'CONTAINER_MOVEMENT', 'PORT_MOVEMENT'],
    });
    return this.list(enriched, sessionToken);
  },

  /**
   * Action: "operations.completed"
   * Completed jobs (COMPLETED or later)
   */
  operationsCompleted(params, sessionToken) {
    const enriched = Object.assign({}, params || {}, {
      stages: ['COMPLETED', 'BILLING', 'PROCESSED'],
    });
    return this.list(enriched, sessionToken);
  },

  /**
   * Action: "enquiry.get"
   * Returns full enquiry details, movement row, stage history, and vendor payable.
   */
  get(id, sessionToken) {
    requireSession(sessionToken);
    if (!id) throw new Error('Enquiry ID is required.');

    const enquiry = SheetRepo.getRowById('enquiries', id);
    if (!enquiry) throw new Error('Enquiry not found with ID: "' + id + '"');

    const movements = SheetRepo.getAllRows('movements', true);
    const movement = movements.find((m) => m.enquiryId === id) || null;

    const allHistory = SheetRepo.getAllRows('stage_history', true);
    const stageHistory = allHistory
      .filter((s) => s.enquiryId === id)
      .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

    const company = SheetRepo.getRowById('companies', enquiry.companyId);
    const client = SheetRepo.getRowById('clients', enquiry.clientId);
    const vendor = enquiry.vendorId ? SheetRepo.getRowById('vendors', enquiry.vendorId) : null;
    const vehicle = enquiry.vehicleId ? SheetRepo.getRowById('vehicles', enquiry.vehicleId) : null;
    const driver = enquiry.driverId ? SheetRepo.getRowById('drivers', enquiry.driverId) : null;
    const container = enquiry.containerId ? SheetRepo.getRowById('containers', enquiry.containerId) : null;

    let parsedCustomCharges = [];
    if (Array.isArray(enquiry.customCharges)) {
      parsedCustomCharges = enquiry.customCharges;
    } else if (typeof enquiry.customCharges === 'string' && enquiry.customCharges.trim().startsWith('[')) {
      try { parsedCustomCharges = JSON.parse(enquiry.customCharges); } catch (err) { console.warn('[EnquiryModule] Invalid customCharges JSON on enquiry ' + enquiry.id + ':', err && err.message ? err.message : err); }
    }
    let parsedContainers = [];
    if (Array.isArray(enquiry.containers)) {
      parsedContainers = enquiry.containers;
    } else if (typeof enquiry.containers === 'string' && enquiry.containers.trim().startsWith('[')) {
      try { parsedContainers = JSON.parse(enquiry.containers); } catch (err) { console.warn('[EnquiryModule] Invalid containers JSON on enquiry ' + enquiry.id + ':', err && err.message ? err.message : err); }
    } else if (typeof enquiry.comments === 'string') {
      const match = enquiry.comments.match(/<!--CONTAINERS:([\s\S]*?)-->/) ||
                    enquiry.comments.match(/\[CONTAINERS\]:\s*(\[[\s\S]*?\])/);
      if (match && match[1]) {
        try { parsedContainers = JSON.parse(match[1]); } catch (err) { console.warn('[EnquiryModule] Invalid container comment metadata on enquiry ' + enquiry.id + ':', err && err.message ? err.message : err); }
      }
    }
    const resolvedEnquiry = Object.assign({}, enquiry, {
      customCharges: parsedCustomCharges,
      containers: parsedContainers,
    });

    return {
      enquiry: resolvedEnquiry,
      movement,
      stageHistory,
      vendorFinance: computeVendorPayable(enquiry),
      company,
      client,
      vendor,
      vehicle,
      driver,
      container,
    };
  },

  /**
   * Action: "enquiry.update"
   */
  update(id, patch, sessionToken) {
    const session = requireSession(sessionToken);
    if (!id) throw new Error('Enquiry ID is required.');
    if (!patch) throw new Error('Patch data is required.');

    const oldRecord = SheetRepo.getRowById('enquiries', id);
    if (!oldRecord) throw new Error('Enquiry not found with ID: "' + id + '"');

    if (patch.billAmount !== undefined && patch.billAmount !== null && patch.billAmount !== '') {
      const parsedBillAmt = parseFloat(patch.billAmount);
      if ((!patch.freightAmount || parseFloat(patch.freightAmount) === 0) && !isNaN(parsedBillAmt) && parsedBillAmt > 0) {
        patch.freightAmount = parsedBillAmt;
      }
    }

    // Immutable & UI-only fields not present in SHEET_SCHEMAS.enquiries
    const nonSchemaOrImmutable = [
      'id',
      'enquiryNumber',
      'transactionNumber',
      'createdAt',
      'updatedAt',
      'deletedAt',
      '_rowNumber',
      'billAmount',
      'paymentType',
      'paymentMode',
      'paidMode',
      'paymentDate',
      'vendorDriverName',
      'amountReceivedDate',
      'clientAdd1',
      'clientAdd2',
      'clientAdd3',
      'clientPan',
      'clientGstin',
      'movementUpdatedAt',
      'companyName',
      'clientName',
      'vendorName',
      'driverInfo',
      'vendorFinance',
      'stageHistory',
      'company',
      'client',
      'vendor',
      'vehicle',
      'driver',
      'container',
      'idempotencyKey',
      'oldCompanyName',
    ];
    for (let i = 0; i < nonSchemaOrImmutable.length; i++) {
      delete patch[nonSchemaOrImmutable[i]];
    }

    if (patch.customCharges !== undefined) {
      const origCustomCharges = patch.customCharges;
      patch.customCharges = Array.isArray(origCustomCharges) ? JSON.stringify(origCustomCharges) : (origCustomCharges || '');
      patch.numCustomCharges = Array.isArray(origCustomCharges) ? origCustomCharges.length : (parseInt(patch.numCustomCharges, 10) || 0);
    }

    if (patch.containers !== undefined) {
      patch.containers = Array.isArray(patch.containers) ? JSON.stringify(patch.containers) : (patch.containers || '');
    }

    // Validate authoritative active master references before resolving/updating assets
    if (patch.companyId) SheetRepo.assertActiveReference('companies', patch.companyId, 'company');
    if (patch.clientId) SheetRepo.assertActiveReference('clients', patch.clientId, 'client');
    if (patch.vendorId) SheetRepo.assertActiveReference('vendors', patch.vendorId, 'vendor');

    // Resolve assets if changed
    if (patch.vehicleNumber) {
      const v = this._resolveVehicle(patch.vehicleNumber, patch.vendorId || oldRecord.vendorId, session.userId);
      if (v) patch.vehicleId = v.id;
    }
    if (patch.driverPhone || patch.driverName) {
      const d = this._resolveDriver(patch.driverName || oldRecord.driverId, patch.driverPhone, session.userId);
      if (d) patch.driverId = d.id;
    }
    if (patch.containerNumber) {
      const c = this._resolveContainer(patch.containerNumber, patch.containerType, session.userId);
      if (c) patch.containerId = c.id;
    }

    const updated = SheetRepo.updateRow('enquiries', id, patch, session.userId, { requireOcc: true });
    writeAuditLog('enquiries', id, 'UPDATE', oldRecord, updated, session.userId);

    // Sync gate-time / movement fields from enquiry update to linked MOV-* record (DEF-5)
    const movementFields = ['companyInTime', 'companyOutTime', 'printInTime', 'printOutTime', 'portInTime', 'portOutTime', 'movementStatus', 'shippingStatus'];
    const movPatch = {};
    let hasMovField = false;
    movementFields.forEach((f) => {
      if (Object.prototype.hasOwnProperty.call(patch, f)) {
        movPatch[f] = patch[f];
        hasMovField = true;
      }
    });
    if (hasMovField) {
      try {
        const allMovs = SheetRepo.getAllRows('movements', true) || [];
        const linkedMov = allMovs.find((m) => String(m.enquiryId) === String(id));
        if (linkedMov && linkedMov.id) {
          const updatedMov = SheetRepo.updateRow('movements', linkedMov.id, movPatch, session.userId);
          writeAuditLog('movements', linkedMov.id, 'SYNC_FROM_ENQUIRY', linkedMov, updatedMov, session.userId);
        }
      } catch (movErr) {
        Logger.log('Warning: failed to sync movement fields for enquiry ' + id + ': ' + (movErr && movErr.message ? movErr.message : movErr));
      }
    }

    // Auto-Sync Enquiry Expenses (Rule D8)
    if (typeof ExpensesModule !== 'undefined' && ExpensesModule.syncEnquiryExpenses) {
      ExpensesModule.syncEnquiryExpenses(updated, session.userId);
    }

    return updated;
  },

  /**
   * Action: "enquiry.delete"
   * Soft delete; blocked if enquiry is attached to a processed bill.
   */
  delete(id, sessionToken, opts) {
    const session = requireSession(sessionToken);
    if (!id) throw new Error('Enquiry ID is required.');

    const enquiry = SheetRepo.getRowById('enquiries', id);
    if (!enquiry || enquiry.deletedAt) {
      throw new Error('Enquiry not found with ID: "' + id + '"');
    }

    if (enquiry.billId) {
      const err = new Error('DEPENDENCY_CONFLICT: Cannot delete enquiry "' + id + '" because it is linked to bill "' + enquiry.billId + '".');
      err.code = 'DEPENDENCY_CONFLICT';
      throw err;
    }

    // Ignore orphan bill_items whose parent DRAFT bill is already soft-deleted in `bills`
    // or moved to `billing-trashbin` by Trashbin.recordDeletion (which hard-deletes from `bills`).
    // Active bills, PROCESSED bills (active or trashed), and unknown missing parents remain fail-closed. (DEF-20261227-07)
    const allBillsById = {};
    const allBillRows = SheetRepo.getAllRows('bills', true) || [];
    for (let bi = 0; bi < allBillRows.length; bi++) {
      allBillsById[String(allBillRows[bi].id)] = allBillRows[bi];
    }
    const trashedBillsById = {};
    try {
      const trashedBillRows = SheetRepo.getAllRows('billing-trashbin', true) || [];
      for (let ti = 0; ti < trashedBillRows.length; ti++) {
        trashedBillsById[String(trashedBillRows[ti].id)] = trashedBillRows[ti];
      }
    } catch (e) {
      // If trashbin sheet does not exist yet, remain fail-closed.
    }
    const billItems = SheetRepo.getAllRows('bill_items', false).filter((it) => {
      if (it.enquiryId !== id || it.deletedAt) return false;
      const bid = String(it.billId || '');
      const parentBill = allBillsById[bid];
      if (parentBill && String(parentBill.status || '').toUpperCase() === 'DRAFT' && Boolean(parentBill.deletedAt)) {
        return false;
      }
      if (!parentBill) {
        const trashedBill = trashedBillsById[bid];
        if (trashedBill && String(trashedBill.status || '').toUpperCase() === 'DRAFT') {
          return false;
        }
      }
      return true;
    });
    if (billItems.length > 0) {
      const err = new Error('DEPENDENCY_CONFLICT: Cannot delete enquiry "' + id + '" because it has linked bill items.');
      err.code = 'DEPENDENCY_CONFLICT';
      throw err;
    }

    const expectedUpdatedAt = opts && opts.expectedUpdatedAt !== undefined ? opts.expectedUpdatedAt : undefined;
    if (expectedUpdatedAt !== undefined) {
      SheetRepo.updateRow('enquiries', id, { deletedAt: new Date().toISOString() }, session.userId, {
        requireOcc: true,
        expectedUpdatedAt: expectedUpdatedAt,
      });
    } else {
      SheetRepo.softDeleteRow('enquiries', id, session.userId);
    }

    if (typeof TrashbinModule !== 'undefined' && TrashbinModule.recordDeletion) {
      TrashbinModule.recordDeletion('daily-report', Object.assign({}, enquiry, { deletedAt: new Date().toISOString() }), session.userId);
    }

    writeAuditLog('enquiries', id, 'DELETE', enquiry, { deletedAt: new Date().toISOString() }, session.userId);

    // Clean up linked auto-synced expenses only (Rule D8: never deletes MANUAL expenses)
    if (typeof ExpensesModule !== 'undefined' && ExpensesModule.deleteEnquiryExpenses) {
      ExpensesModule.deleteEnquiryExpenses(id, session.userId);
    }

    return {
      success: true,
      message: 'Enquiry ' + id + ' deleted successfully.',
    };
  },

  /**
   * Action: "enquiry.updateMovement"
   * Updates gate times and validates chronological time order (D13).
   */
  updateMovement(enquiryId, movementData, sessionToken) {
    const session = requireSession(sessionToken);
    if (!enquiryId) throw new Error('Enquiry ID is required.');
    if (!movementData) throw new Error('Movement data is required.');

    // Validate parent enquiry exists and is active (F-17 relationship protection)
    const parentEnquiry = SheetRepo.getRowById('enquiries', enquiryId);
    if (!parentEnquiry || parentEnquiry.deletedAt) {
      throw new Error('Cannot update movement: Parent enquiry "' + enquiryId + '" does not exist or is deleted.');
    }

    const allMovements = SheetRepo.getAllRows('movements', true);
    const currentMov = allMovements.find((m) => m.enquiryId === enquiryId);
    if (!currentMov) throw new Error('Movement record not found for enquiry: "' + enquiryId + '"');

    const merged = { ...currentMov, ...movementData };

    // Chronological validations (D13)
    const compIn = this._parseTime(merged.companyInTime);
    const compOut = this._parseTime(merged.companyOutTime);
    if (compIn && compOut && compOut < compIn) {
      throw new Error('Invalid Movement Times: Factory Gate-Out time cannot be earlier than Factory Gate-In time.');
    }

    const printIn = this._parseTime(merged.printInTime);
    const printOut = this._parseTime(merged.printOutTime);
    if (printIn && printOut && printOut < printIn) {
      throw new Error('Invalid Movement Times: Print Gate-Out time cannot be earlier than Print Gate-In time.');
    }

    const portIn = this._parseTime(merged.portInTime);
    const portOut = this._parseTime(merged.portOutTime);
    if (portIn && portOut && portOut < portIn) {
      throw new Error('Invalid Movement Times: Port Gate-Out time cannot be earlier than Port Gate-In time.');
    }

    // Determine auto statuses if gate times recorded
    if (merged.portOutTime) {
      merged.movementStatus = 'MOVED';
      merged.shippingStatus = 'COMPLETED';
    } else if (merged.companyOutTime || merged.printInTime || merged.portInTime) {
      merged.movementStatus = 'MOVED';
      merged.shippingStatus = 'IN_PROGRESS';
    }

    const updated = SheetRepo.updateRow('movements', currentMov.id, merged, session.userId, {
      requireOcc: true,
      expectedUpdatedAt: movementData.expectedUpdatedAt,
    });
    writeAuditLog('movements', currentMov.id, 'UPDATE_MOVEMENT', currentMov, updated, session.userId);

    return updated;
  },

  /**
   * Action: "enquiry.moveStage"
   * Moves stage with strict prerequisite validation, records to stage_history.
   */
  moveStage(enquiryId, toStage, remarks, sessionToken) {
    const session = requireSession(sessionToken);
    if (!enquiryId) throw new Error('Enquiry ID is required.');
    if (!toStage) throw new Error('Target stage (toStage) is required.');

    if (!this.STAGES.includes(toStage)) {
      throw new Error('Invalid target stage: "' + toStage + '"');
    }

    const enquiry = SheetRepo.getRowById('enquiries', enquiryId);
    if (!enquiry) throw new Error('Enquiry not found: "' + enquiryId + '"');

    const fromStage = enquiry.stage || 'ENQUIRY_CREATED';
    if (fromStage === toStage) {
      return { enquiry, message: 'Enquiry is already at stage ' + toStage };
    }

    // Billing & Processed stages are strictly controlled by the billing module
    if (toStage === 'BILLING' || toStage === 'PROCESSED') {
      throw new Error('Stages "BILLING" and "PROCESSED" can only be assigned through the Billing module.');
    }
    if (fromStage === 'BILLING' || fromStage === 'PROCESSED') {
      throw new Error('Enquiry cannot be transitioned out of "' + fromStage + '" stage.');
    }

    const fromIndex = this.STAGES.indexOf(fromStage);
    const toIndex = this.STAGES.indexOf(toStage);
    const direction = toIndex > fromIndex ? 'FORWARD' : 'BACKWARD';

    const allMovements = SheetRepo.getAllRows('movements', true);
    const movement = allMovements.find((m) => m.enquiryId === enquiryId);

    // Forward Prerequisite Validations
    if (direction === 'FORWARD') {
      // Must move one step at a time
      if (toIndex !== fromIndex + 1) {
        throw new Error('Stage skipping is not allowed. Next valid stage is "' + this.STAGES[fromIndex + 1] + '".');
      }

      if (toStage === 'VEHICLE_ASSIGNED') {
        if (!enquiry.vehicleId || !enquiry.driverId) {
          throw new Error('Prerequisite Error: Cannot move to VEHICLE_ASSIGNED without both vehicle and driver assigned.');
        }
      }

      if (toStage === 'CONTAINER_MOVEMENT') {
        if (!enquiry.containerId) {
          throw new Error('Prerequisite Error: Cannot move to CONTAINER_MOVEMENT without container assigned.');
        }
      }

      if (toStage === 'PORT_MOVEMENT') {
        if (!movement || !movement.companyOutTime) {
          throw new Error('Prerequisite Error: Cannot move to PORT_MOVEMENT without Factory Gate-Out time (companyOutTime).');
        }
      }

      if (toStage === 'COMPLETED') {
        if (!movement || !movement.portOutTime) {
          throw new Error('Prerequisite Error: Cannot complete enquiry without Port Gate-Out time (portOutTime).');
        }
      }
    }

    // Apply stage update
    const enquiryPatch = { stage: toStage };
    const now = new Date();

    if (toStage === 'COMPLETED') {
      enquiryPatch.completedAt = now.toISOString();

      // Automatically set movement statuses
      if (movement) {
        SheetRepo.updateRow('movements', movement.id, {
          shippingStatus: 'COMPLETED',
          movementStatus: 'MOVED',
        }, session.userId);
      }

      // Auto-sync expenses (D8)
      if (typeof ExpensesModule !== 'undefined' && ExpensesModule.syncEnquiryExpenses) {
        ExpensesModule.syncEnquiryExpenses(enquiry, session.userId);
      }
    }

    const updatedEnquiry = SheetRepo.updateRow('enquiries', enquiryId, enquiryPatch, session.userId);

    // Record stage history
    SheetRepo.insertRow('stage_history', {
      id: 'STG-' + Utilities.getUuid().slice(0, 8).toUpperCase(),
      enquiryId: enquiryId,
      fromStage: fromStage,
      toStage: toStage,
      direction: direction,
      remarks: remarks || '',
      timestamp: now.toISOString(),
    }, session.userId);

    // Audit log
    writeAuditLog('enquiries', enquiryId, 'MOVE_STAGE', { stage: fromStage }, { stage: toStage, remarks }, session.userId);

    return {
      enquiry: updatedEnquiry,
      movement: SheetRepo.getRowById('movements', movement ? movement.id : ''),
      message: 'Enquiry transitioned from ' + fromStage + ' to ' + toStage + ' (' + direction + ').',
    };
  },

  /**
   * Synchronizes Diesel and Halting amounts from enquiry to loading_expenses (D8)
   */
  _syncEnquiryExpenses(enquiry, sessionUserId) {
    if (typeof ExpensesModule !== 'undefined' && ExpensesModule.syncEnquiryExpenses) {
      ExpensesModule.syncEnquiryExpenses(enquiry, sessionUserId);
    }
  },

  /**
   * Action: "enquiry.getNextNumbers"
   * Preview next sequential numbers (invoice, year, etc.) without incrementing.
   */
  getNextNumbers(sessionToken) {
    requireSession(sessionToken);
    const currentYear = new Date().getFullYear();
    const currentFy = getFinancialYear();
    const invoiceKey = 'invoice_' + currentYear;
    const allSequences = SheetRepo.getAllRows('number_sequences', true);

    let invSeqRow = allSequences.find((s) => s.sequenceKey === invoiceKey);
    let nextInvNum;

    if (invSeqRow) {
      nextInvNum = parseInt(invSeqRow.currentValue, 10) + 1;
    } else {
      let maxExisting = 0;
      try {
        const enqRows = SheetRepo.getAllRows('enquiries', false);
        const prefix = 'INV-' + currentYear + '-';
        enqRows.forEach((r) => {
          if (r.invoiceNumber && String(r.invoiceNumber).startsWith(prefix)) {
            const numPart = parseInt(String(r.invoiceNumber).replace(prefix, ''), 10);
            if (!isNaN(numPart) && numPart > maxExisting) {
              maxExisting = numPart;
            }
          }
        });
      } catch (e) { console.warn('[EnquiryModule] Fallback scanning existing invoice numbers failed:', e && e.message ? e.message : e); }
      nextInvNum = maxExisting + 1;
    }

    const paddedInv = ('000' + nextInvNum).slice(-3);
    const nextInvoiceNumber = 'INV-' + currentYear + '-' + paddedInv;

    return {
      nextInvoiceNumber,
      year: currentYear,
      financialYear: currentFy,
    };
  },
};
