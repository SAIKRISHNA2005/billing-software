/**
 * Transport & Logistics Management System (TMS)
 * Phase 5 - Master Data Backend Module
 * Covers: Companies, Clients, Vendors, Vehicles, Drivers (and Containers lookup)
 * STRICT RULES: R7 (Session required), R14 (Batch reads/writes, no loops), D12 (Format validation).
 */

const MasterDataModule = {
  VALID_ENTITIES: ['companies', 'clients', 'vendors', 'vehicles', 'drivers'],

  /**
   * Helper: Validate entity name
   */
  _assertEntity(entity) {
    if (!this.VALID_ENTITIES.includes(entity) && entity !== 'containers') {
      throw new Error('Invalid master data entity: "' + entity + '"');
    }
  },

  /**
   * Helper: Normalize string for comparison
   */
  _norm(str) {
    return String(str || '').trim().toLowerCase();
  },

  /**
   * Helper: Format and validate Vehicle Number (e.g., TN04AB1234)
   * Strips spaces, hyphens, and converts to uppercase.
   */
  _formatVehicleNumber(val) {
    if (!val) throw new Error('Vehicle number is required.');
    const cleaned = String(val).replace(/[\s-]/g, '').toUpperCase();
    // Indian vehicle registration regex (e.g. TN04AB1234, DL1A1234, KA011234)
    const regex = /^[A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{4}$/;
    if (!regex.test(cleaned)) {
      throw new Error('Invalid vehicle number format. Expected format like TN04AB1234 (uppercase alphanumeric).');
    }
    return cleaned;
  },

  /**
   * Helper: Validate Driver Mobile (10 digits starting with 6-9)
   */
  _validateDriverPhone(val) {
    if (!val) throw new Error('Driver phone number is required.');
    const cleaned = String(val).replace(/[\s-]/g, '');
    const regex = /^[6-9]\d{9}$/;
    if (!regex.test(cleaned)) {
      throw new Error('Invalid driver phone number. Must be a valid 10-digit Indian mobile number starting with 6-9.');
    }
    return cleaned;
  },

  /**
   * List records with search, filter, pagination, and sorting
   */
  list(entity, params, sessionToken) {
    requireSession(sessionToken);
    this._assertEntity(entity);

    const search = this._norm(params?.search);
    const activeFilter = params?.active; // 'true', 'false', or undefined/'all'
    const page = Math.max(1, parseInt(params?.page || '1', 10));
    const limit = Math.min(100, Math.max(1, parseInt(params?.limit || '20', 10)));
    const sortField = params?.sortField || 'name';
    const sortOrder = params?.sortOrder === 'desc' ? -1 : 1;

    // Batched single read of sheet
    let rows = SheetRepo.getAllRows(entity, false);

    // Apply active filter (tolerate legacy containers sheets that lack an active column)
    if (activeFilter !== undefined && activeFilter !== 'all') {
      const isTargetActive = String(activeFilter) === 'true';
      rows = rows.filter((r) => {
        if (entity === 'containers' && (r.active === undefined || r.active === null || String(r.active).trim() === '')) {
          return isTargetActive === true;
        }
        return Boolean(r.active) === isTargetActive;
      });
    }

    // Apply search across primary fields
    if (search) {
      rows = rows.filter((r) => {
        if (entity === 'vehicles') {
          return (
            this._norm(r.vehicleNumber).includes(search) ||
            this._norm(r.vehicleType).includes(search)
          );
        }
        if (entity === 'drivers') {
          return (
            this._norm(r.name).includes(search) ||
            this._norm(r.phone).includes(search) ||
            this._norm(r.licenseNumber).includes(search)
          );
        }
        return (
          this._norm(r.name).includes(search) ||
          this._norm(r.phone).includes(search) ||
          this._norm(r.email).includes(search) ||
          this._norm(r.contactPerson).includes(search)
        );
      });
    }

    // Sort rows
    rows.sort((a, b) => {
      const valA = a[sortField] || '';
      const valB = b[sortField] || '';
      if (typeof valA === 'string') {
        return valA.localeCompare(String(valB)) * sortOrder;
      }
      return (valA > valB ? 1 : valA < valB ? -1 : 0) * sortOrder;
    });

    const total = rows.length;
    const startIndex = (page - 1) * limit;
    const items = rows.slice(startIndex, startIndex + limit);

    return {
      items,
      total,
      page,
      limit,
    };
  },

  /**
   * Get single record by ID
   */
  get(entity, id, sessionToken) {
    requireSession(sessionToken);
    this._assertEntity(entity);
    if (!id) throw new Error('ID is required.');

    const record = SheetRepo.getRowById(entity, id);
    if (!record) {
      throw new Error('Record not found with ID "' + id + '" in ' + entity);
    }
    return record;
  },

  /**
   * Create new master record
   */
  create(entity, data, sessionToken) {
    const session = requireSession(sessionToken);
    this._assertEntity(entity);
    if (!data) throw new Error('Payload data is required.');
    // Strip client-generated idempotencyKey before strict SheetRepo schema validation (DEF-20261227-08)
    data = Object.assign({}, data);
    delete data.idempotencyKey;
    SheetRepo.assertNoProtectedFields(data);

    const allRows = SheetRepo.getAllRows(entity, false);

    // Format & Validate Specific Entity Fields
    if (entity === 'vehicles') {
      data.vehicleNumber = this._formatVehicleNumber(data.vehicleNumber);
      data.vehicleType = data.vehicleType || data.vehicleClass || 'Commercial Vehicle';

      // Check uniqueness of vehicleNumber
      const dup = allRows.find(
        (r) => this._norm(r.vehicleNumber) === this._norm(data.vehicleNumber)
      );
      if (dup) {
        throw new Error('A vehicle with number "' + data.vehicleNumber + '" already exists.');
      }
    } else if (entity === 'containers') {
      if (!data.containerNumber || !String(data.containerNumber).trim()) {
        throw new Error('Container number is required.');
      }
      data.containerNumber = String(data.containerNumber).trim().toUpperCase();
      const dup = allRows.find(
        (r) => this._norm(r.containerNumber) === this._norm(data.containerNumber)
      );
      if (dup) {
        throw new Error('A Container with number "' + data.containerNumber + '" already exists.');
      }
    } else if (entity === 'drivers') {
      if (!data.name || !String(data.name).trim()) throw new Error('Driver name is required.');
      data.phone = this._validateDriverPhone(data.phone);

      // Check uniqueness of driver phone
      const dup = allRows.find((r) => this._norm(r.phone) === this._norm(data.phone));
      if (dup) {
        throw new Error('A driver with phone number "' + data.phone + '" already exists (' + dup.name + ').');
      }
    } else {
      // Companies, Clients, Vendors require unique name
      const entityLabel = ({ companies: 'Company', clients: 'Client', vendors: 'Vendor', drivers: 'Driver', vehicles: 'Vehicle', containers: 'Container' }[entity] || entity.slice(0, -1));
      if (!data.name || !String(data.name).trim()) {
        throw new Error(entityLabel + ' name is required.');
      }
      data.name = String(data.name).trim();

      const dup = allRows.find((r) => this._norm(r.name) === this._norm(data.name));
      if (dup) {
        throw new Error(
          'A ' + entityLabel + ' with name "' + data.name + '" already exists.'
        );
      }
    }

    // Additional validations
    if (entity === 'clients' && data.companyId) {
      SheetRepo.assertActiveReference('companies', data.companyId, 'company');
    }

    if (entity === 'vehicles' && data.vendorId) {
      SheetRepo.assertActiveReference('vendors', data.vendorId, 'vendor');
    }

    // Prepare new object with auto-generated ID
    const prefixMap = {
      companies: 'CMP',
      clients: 'CLI',
      vendors: 'VND',
      vehicles: 'VEH',
      drivers: 'DRV',
    };
    const prefix = prefixMap[entity] || 'MST';
    const newId = prefix + '-' + Utilities.getUuid().slice(0, 8).toUpperCase();

    const newRecord = {
      ...data,
      id: newId,
      active: true,
    };

    const inserted = SheetRepo.insertRow(entity, newRecord, session.userId);

    // Audit log
    writeAuditLog(entity, newId, 'CREATE', null, inserted, session.userId);

    return inserted;
  },

  /**
   * Update existing record
   */
  update(entity, id, patch, sessionToken) {
    const session = requireSession(sessionToken);
    this._assertEntity(entity);
    if (!id) throw new Error('ID is required.');
    if (!patch) throw new Error('Patch data is required.');
    // Strip client-generated idempotencyKey before strict SheetRepo schema validation (DEF-20261227-08)
    patch = Object.assign({}, patch);
    delete patch.idempotencyKey;
    SheetRepo.assertNoProtectedFields(patch);

    const oldRecord = SheetRepo.getRowById(entity, id);
    if (!oldRecord) {
      throw new Error('Record not found with ID "' + id + '" in ' + entity);
    }

    const allRows = SheetRepo.getAllRows(entity, false);

    // Format & Validate Specific Entity Fields
    if (entity === 'vehicles' && patch.vehicleNumber) {
      patch.vehicleNumber = this._formatVehicleNumber(patch.vehicleNumber);
      const dup = allRows.find(
        (r) => String(r.id) !== String(id) && this._norm(r.vehicleNumber) === this._norm(patch.vehicleNumber)
      );
      if (dup) {
        throw new Error('Another vehicle with number "' + patch.vehicleNumber + '" already exists.');
      }
    } else if (entity === 'containers' && patch.containerNumber) {
      patch.containerNumber = String(patch.containerNumber).trim().toUpperCase();
      const dup = allRows.find(
        (r) => String(r.id) !== String(id) && this._norm(r.containerNumber) === this._norm(patch.containerNumber)
      );
      if (dup) {
        throw new Error('Another Container with number "' + patch.containerNumber + '" already exists.');
      }
    } else if (entity === 'drivers') {
      if (patch.phone) {
        patch.phone = this._validateDriverPhone(patch.phone);
        const dup = allRows.find(
          (r) => String(r.id) !== String(id) && this._norm(r.phone) === this._norm(patch.phone)
        );
        if (dup) {
          throw new Error('Another driver with phone number "' + patch.phone + '" already exists.');
        }
      }
    } else if (patch.name) {
      patch.name = String(patch.name).trim();
      const dup = allRows.find(
        (r) => String(r.id) !== String(id) && this._norm(r.name) === this._norm(patch.name)
      );
      if (dup) {
        throw new Error(
          'Another ' + ({ companies: 'Company', clients: 'Client', vendors: 'Vendor', drivers: 'Driver', vehicles: 'Vehicle', containers: 'Container' }[entity] || entity.slice(0, -1)) + ' with name "' + patch.name + '" already exists.'
        );
      }
    }

    // Validate authoritative active parent references on update
    if (entity === 'clients' && patch.companyId) {
      SheetRepo.assertActiveReference('companies', patch.companyId, 'company');
    }
    if (entity === 'vehicles' && patch.vendorId) {
      SheetRepo.assertActiveReference('vendors', patch.vendorId, 'vendor');
    }

    const updated = SheetRepo.updateRow(entity, id, patch, session.userId, { requireOcc: true });

    // Audit log
    writeAuditLog(entity, id, 'UPDATE', oldRecord, updated, session.userId);

    return updated;
  },

  /**
   * Soft deactivation
   * Never hard-deletes; sets active = false.
   * Excluded from future lookups, but historical references remain intact.
   */
  deactivate(entity, id, sessionToken) {
    const session = requireSession(sessionToken);
    this._assertEntity(entity);
    if (!id) throw new Error('ID is required.');

    const oldRecord = SheetRepo.getRowById(entity, id);
    if (!oldRecord) {
      throw new Error('Record not found with ID "' + id + '" in ' + entity);
    }

    // Prevent repeated deactivation from overwriting the original deletedAt timestamp
    const alreadyInactive =
      !SheetRepo.isRowActive(oldRecord) &&
      (entity === 'vehicles' || Boolean(oldRecord.deletedAt));
    if (alreadyInactive) {
      const dupDeactErr = new Error('CONCURRENCY_CONFLICT: Record "' + id + '" in ' + entity + ' is already inactive.');
      dupDeactErr.code = 'CONCURRENCY_CONFLICT';
      throw dupDeactErr;
    }

    // Phase 6: Deactivation keeps the record in master (active = false) and preserves all history.
    // Vehicles must NOT be marked deletedAt or moved to vehicle-trashbin on deactivation.
    const patch = { active: false };
    if (entity === 'vehicles') {
      patch.vehicleStatus = 'INACTIVE';
    } else {
      patch.deletedAt = new Date().toISOString();
    }
    const updated = SheetRepo.updateRow(entity, id, patch, session.userId);

    if (entity !== 'vehicles' && typeof TrashbinModule !== 'undefined' && TrashbinModule.recordDeletion) {
      var trashCategory = entity === 'vendors' ? 'vendor' :
                          entity === 'drivers' ? 'driver' :
                          entity === 'containers' ? 'container' : entity;
      TrashbinModule.recordDeletion(trashCategory, Object.assign({}, oldRecord, patch), session.userId);
    }

    // Audit log
    writeAuditLog(entity, id, 'DEACTIVATE', oldRecord, patch, session.userId);

    return {
      success: true,
      message: ({ companies: 'Company', clients: 'Client', vendors: 'Vendor', drivers: 'Driver', vehicles: 'Vehicle', containers: 'Container' }[entity] || entity.slice(0, -1)) + ' deactivated successfully.',
      record: updated,
    };
  },

  /**
   * Phase 6: Dependency-safe vehicle deletion (distinct from deactivation).
   * Blocks deletion when dependent enquiries or loading_expenses exist.
   */
  deleteVehicle(id, sessionToken) {
    const session = requireSession(sessionToken);
    if (!id) throw new Error('Vehicle ID is required.');

    const existing = SheetRepo.getRowById('vehicles', id);
    if (!existing) {
      throw new Error('Vehicle not found with ID "' + id + '".');
    }

    const activeEnquiries = SheetRepo.getAllRows('enquiries', false).filter((e) => e.vehicleId === id);
    if (activeEnquiries.length > 0) {
      const err = new Error('DEPENDENCY_CONFLICT: Cannot delete vehicle "' + id + '" because it is referenced by ' + activeEnquiries.length + ' enquiry record(s). Deactivate it instead.');
      err.code = 'DEPENDENCY_CONFLICT';
      throw err;
    }

    const activeExpenses = SheetRepo.getAllRows('loading_expenses', false).filter((ex) => ex.vehicleId === id);
    if (activeExpenses.length > 0) {
      const err = new Error('DEPENDENCY_CONFLICT: Cannot delete vehicle "' + id + '" because it is referenced by ' + activeExpenses.length + ' loading expense record(s). Deactivate it instead.');
      err.code = 'DEPENDENCY_CONFLICT';
      throw err;
    }

    const now = new Date().toISOString();
    const patch = { active: false, deletedAt: now, vehicleStatus: 'INACTIVE' };
    SheetRepo.updateRow('vehicles', id, patch, session.userId);

    if (typeof TrashbinModule !== 'undefined' && TrashbinModule.recordDeletion) {
      TrashbinModule.recordDeletion('vehicle', Object.assign({}, existing, patch), session.userId);
    }

    writeAuditLog('vehicles', id, 'DELETE', existing, patch, session.userId);

    return {
      success: true,
      id: id,
      message: 'Vehicle deleted and moved to trashbin.',
    };
  },

  /**
   * Reactivate an inactive or soft-deleted entity (including trashbin-moved vendors, drivers, containers, vehicles)
   */
  reactivate(entity, id, sessionToken, options) {
    const session = requireSession(sessionToken);
    this._assertEntity(entity);
    const cleanId = String(id || '').trim();
    if (!cleanId) throw new Error('ID is required.');

    const labelMap = {
      companies: 'Company',
      clients: 'Client',
      vendors: 'Vendor',
      drivers: 'Driver',
      vehicles: 'Vehicle',
      containers: 'Container',
    };
    const trashSheetMap = {
      vendors: 'vendor-trashbin',
      drivers: 'driver-trashbin',
      containers: 'container-trashbin',
      vehicles: 'vehicle-trashbin',
    };

    const trashSheet = trashSheetMap[entity] || null;
    const expectedUpdatedAt =
      options && options.expectedUpdatedAt !== undefined
        ? options.expectedUpdatedAt
        : undefined;
    const occOpts = expectedUpdatedAt !== undefined
      ? { requireOcc: true, expectedUpdatedAt: expectedUpdatedAt }
      : undefined;

    const schemaCols =
      typeof SHEET_SCHEMAS !== 'undefined' && Array.isArray(SHEET_SCHEMAS[entity])
        ? SHEET_SCHEMAS[entity]
        : null;
    const hasStatusCol = schemaCols ? schemaCols.indexOf('status') !== -1 : false;

    const isRecordActive = (rec) => {
      if (!rec) return false;
      if (rec.deletedAt) return false;
      if (!SheetRepo.isRowActive(rec)) return false;
      if (entity === 'vehicles' && String(rec.vehicleStatus || '').toUpperCase() === 'INACTIVE') {
        return false;
      }
      return true;
    };

    const invalidateCaches = () => {
      if (typeof SpreadsheetApp !== 'undefined' && SpreadsheetApp.flush) {
        SpreadsheetApp.flush();
      }
      try {
        if (typeof CacheService !== 'undefined') {
          const c = CacheService.getScriptCache();
          c.remove('TMS_DASHBOARD_SUMMARY');
          c.remove('TRASHBIN_HISTORICAL_SYNCED');
        }
      } catch (ce) {
        console.warn('[MasterData] Cache invalidation skipped after reactivate:', ce && ce.message ? ce.message : ce);
      }
    };

    const activeRow = SheetRepo.getRowById(entity, cleanId);
    const trashRow = trashSheet ? SheetRepo.getRowById(trashSheet, cleanId) : null;

    // Case 1: Record exists in trashbin (standard path for deactivated vendors/drivers/containers and deleted vehicles)
    if (trashRow && String(trashRow.id) === cleanId) {
      if (activeRow && isRecordActive(activeRow)) {
        const dupErr = new Error('CONCURRENCY_CONFLICT: Record "' + cleanId + '" in ' + entity + ' is already active.');
        dupErr.code = 'CONCURRENCY_CONFLICT';
        throw dupErr;
      }

      let rawSource = null;
      if (trashRow.detailsJson) {
        try {
          rawSource = JSON.parse(trashRow.detailsJson);
        } catch (parseErr) {
          rawSource = null;
        }
      }
      if (!rawSource || typeof rawSource !== 'object' || Array.isArray(rawSource)) {
        rawSource = Object.assign({}, trashRow);
      }

      if (rawSource.id !== undefined && String(rawSource.id) !== cleanId) {
        const mismatchErr = new Error('INTEGRITY_ERROR: Trashbin record ID mismatch for "' + cleanId + '".');
        mismatchErr.code = 'INTEGRITY_ERROR';
        throw mismatchErr;
      }

      if (expectedUpdatedAt !== undefined) {
        const expectedMs = SheetRepo.validateExpectedUpdatedAt(expectedUpdatedAt);
        const storedSourceTs = rawSource.updatedAt || trashRow.deletedAt;
        const storedMs = SheetRepo.validateStoredUpdatedAt(storedSourceTs, trashSheet, cleanId);
        if (expectedMs !== storedMs) {
          const occErr = new Error('CONCURRENCY_CONFLICT: Record "' + cleanId + '" in ' + entity + ' was modified by another operation. Please refresh and retry.');
          occErr.code = 'CONCURRENCY_CONFLICT';
          throw occErr;
        }
      }

      const restored = {};
      if (schemaCols) {
        for (let i = 0; i < schemaCols.length; i++) {
          const col = schemaCols[i];
          if (Object.prototype.hasOwnProperty.call(rawSource, col) && rawSource[col] !== undefined) {
            restored[col] = rawSource[col];
          }
        }
      } else {
        Object.assign(restored, rawSource);
        delete restored._rowNumber;
        delete restored.detailsJson;
        delete restored.deletedBy;
      }

      restored.id = cleanId;
      restored.active = true;
      restored.deletedAt = '';
      restored.updatedAt = new Date().toISOString();
      if (hasStatusCol) {
        restored.status = 'ACTIVE';
      }
      if (entity === 'vehicles') {
        restored.vehicleStatus = 'ACTIVE';
      }

      let updated;
      if (activeRow) {
        const patchExisting = Object.assign({}, restored);
        delete patchExisting.id;
        delete patchExisting.createdAt;
        delete patchExisting.updatedAt;
        updated = SheetRepo.updateRow(entity, cleanId, patchExisting, session.userId, occOpts);
      } else {
        updated = SheetRepo.insertRow(entity, restored, session.userId);
      }

      // Only remove trashbin entry after active row restoration succeeded
      SheetRepo.hardDeleteRow(trashSheet, cleanId);
      invalidateCaches();

      writeAuditLog(entity, cleanId, 'REACTIVATE', trashRow, updated, session.userId);

      return {
        success: true,
        message: (labelMap[entity] || entity.slice(0, -1)) + ' reactivated successfully.',
        record: updated,
      };
    }

    // Case 2: Record exists in active sheet (companies, clients, in-place deactivated vehicles, or legacy soft-deleted rows)
    if (!activeRow || String(activeRow.id) !== cleanId) {
      throw new Error('Record not found with ID "' + cleanId + '" in ' + entity);
    }

    if (isRecordActive(activeRow)) {
      const alreadyActiveErr = new Error('CONCURRENCY_CONFLICT: Record "' + cleanId + '" in ' + entity + ' is already active.');
      alreadyActiveErr.code = 'CONCURRENCY_CONFLICT';
      throw alreadyActiveErr;
    }

    const patch = { active: true, deletedAt: '' };
    if (hasStatusCol) {
      patch.status = 'ACTIVE';
    }
    if (entity === 'vehicles') {
      patch.vehicleStatus = 'ACTIVE';
    }
    const updated = SheetRepo.updateRow(entity, cleanId, patch, session.userId, occOpts);

    if (trashSheet) {
      try {
        SheetRepo.hardDeleteRow(trashSheet, cleanId);
      } catch (e) {
        console.warn('[MasterData] Trashbin cleanup skipped for ' + cleanId + ':', e && e.message ? e.message : e);
      }
    }
    invalidateCaches();

    writeAuditLog(entity, cleanId, 'REACTIVATE', activeRow, patch, session.userId);

    return {
      success: true,
      message: (labelMap[entity] || entity.slice(0, -1)) + ' reactivated successfully.',
      record: updated,
    };
  },

  /**
   * Lightweight lookup for dropdowns (id + label, max 20, active only)
   * Supports: companies, clients, vendors, vehicles, drivers, containers
   */
  lookup(entity, query, sessionToken) {
    requireSession(sessionToken);
    if (!this.VALID_ENTITIES.includes(entity) && entity !== 'containers') {
      throw new Error('Invalid lookup entity: "' + entity + '"');
    }

    const search = this._norm(query?.search);
    const companyId = query?.companyId; // for client filtering
    const vendorId = query?.vendorId; // for vehicle filtering
    const limit = Math.min(50, Math.max(1, parseInt(query?.limit || '20', 10)));

    let rows = SheetRepo.getAllRows(entity, false);

    // Filter active only (containers don't have an active flag)
    if (entity !== 'containers') {
      rows = rows.filter((r) => Boolean(r.active) === true);
    }

    // Contextual filtering
    if (entity === 'clients' && companyId) {
      rows = rows.filter((r) => String(r.companyId) === String(companyId));
    }
    if (entity === 'vehicles' && vendorId) {
      rows = rows.filter((r) => String(r.vendorId) === String(vendorId));
    }

    // Search filter
    if (search) {
      rows = rows.filter((r) => {
        if (entity === 'vehicles') {
          return this._norm(r.vehicleNumber).includes(search);
        }
        if (entity === 'drivers') {
          return this._norm(r.name).includes(search) || this._norm(r.phone).includes(search);
        }
        if (entity === 'containers') {
          return this._norm(r.containerNumber).includes(search);
        }
        return this._norm(r.name).includes(search);
      });
    }

    // Format into lightweight { id, label, ...extra }
    const results = rows.slice(0, limit).map((r) => {
      if (entity === 'vehicles') {
        return {
          id: r.id,
          label: r.vehicleNumber + (r.vehicleType ? ' (' + r.vehicleType + ')' : ''),
          vehicleNumber: r.vehicleNumber,
          vehicleType: r.vehicleType,
          vendorId: r.vendorId,
        };
      }
      if (entity === 'drivers') {
        return {
          id: r.id,
          label: r.name + (r.phone ? ' - ' + r.phone : ''),
          name: r.name,
          phone: r.phone,
          licenseNumber: r.licenseNumber,
        };
      }
      if (entity === 'containers') {
        return {
          id: r.id,
          label: r.containerNumber + (r.containerType ? ' (' + r.containerType + ')' : ''),
          containerNumber: r.containerNumber,
          containerType: r.containerType,
        };
      }
      if (entity === 'clients') {
        return {
          id: r.id,
          label: r.name,
          companyId: r.companyId,
          gstin: r.gstin,
        };
      }
      // Companies, Vendors
      return {
        id: r.id,
        label: r.name,
        gstin: r.gstin,
        pan: r.pan,
      };
    });

    return results;
  },

  getVehicleExpiryAlerts: function() {
    const vehicles = SheetRepo.getAllRows('vehicles', true).filter(function (v) { return !v.deletedAt; });
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const alerts = [];

    const validityFields = [
      { key: 'fitnessValidUpTo', label: 'Fitness' },
      { key: 'taxValidUpTo', label: 'Tax' },
      { key: 'insuranceValidUpTo', label: 'Insurance' },
      { key: 'puccValidUpTo', label: 'PUCC' },
      { key: 'permitValidUpTo', label: 'Permit' },
      { key: 'nationalPermitValidUpTo', label: 'National Permit' },
    ];

    vehicles.forEach(function (v) {
      validityFields.forEach(function (f) {
        const val = v[f.key];
        if (val) {
          const dateObj = new Date(val);
          if (!isNaN(dateObj.getTime())) {
            const expDate = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate());
            const diffTime = expDate.getTime() - today.getTime();
            const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
            // Alert if expiring in <= 3 days or already expired
            if (diffDays <= 3) {
              alerts.push({
                vehicleId: v.id,
                vehicleNumber: v.vehicleNumber,
                ownerName: v.ownerName || '',
                documentKey: f.key,
                documentLabel: f.label,
                expiryDate: val,
                daysRemaining: diffDays,
                isExpired: diffDays < 0,
              });
            }
          }
        }
      });
    });

    return alerts;
  },
};
