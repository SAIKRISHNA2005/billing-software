/**
 * Transport & Logistics Management System (TMS)
 * Phase 11 — Settings & System Audit Module
 */

var SettingsModule = (function () {
  var SETTINGS_SHEET = 'app_settings';
  var AUDIT_SHEET = 'audit_logs';
  var NUMBER_SEQ_SHEET = 'number_sequences';
  var DRIVE_FOLDER_NAME = 'TMS Assets';

  /**
   * Default App Settings Object
   */
  function getDefaultSettings() {
    return {
      id: 'DEFAULT',
      companyName: 'SRI PONNIAMMAN TRANS',
      address: '',
      phone: '',
      email: '',
      gstin: '',
      pan: '',
      bankName: '',
      accountNumber: '',
      ifscCode: '',
      branch: '',
      sealFileId: '',
      sealViewUrl: '',
      signatureFileId: '',
      signatureViewUrl: '',
      enquiryStartNumber: 10001,
      billStartNumber: 1,
      updatedAt: new Date().toISOString()
    };
  }

  /**
   * Retrieves system settings (creates default row if missing)
   */
  function getSettings() {
    var rows = SheetRepoModule.getAllRows(SETTINGS_SHEET);
    if (!rows || rows.length === 0) {
      var defaultSettings = getDefaultSettings();
      SheetRepoModule.insertRow(SETTINGS_SHEET, defaultSettings);
      return defaultSettings;
    }
    var current = rows[0];
    return {
      id: current.id || 'DEFAULT',
      companyName: current.companyName || '',
      address: current.address || '',
      phone: current.phone || '',
      email: current.email || '',
      gstin: current.gstin || '',
      pan: current.pan || '',
      bankName: current.bankName || '',
      accountNumber: current.accountNumber !== undefined && current.accountNumber !== null ? String(current.accountNumber) : '',
      ifscCode: current.ifscCode || '',
      branch: current.branch || '',
      sealFileId: current.sealFileId || '',
      sealViewUrl: current.sealViewUrl || '',
      signatureFileId: current.signatureFileId || '',
      signatureViewUrl: current.signatureViewUrl || '',
      enquiryStartNumber: parseInt(current.enquiryStartNumber, 10) || 10001,
      billStartNumber: parseInt(current.billStartNumber, 10) || 1,
      updatedAt: current.updatedAt || new Date().toISOString()
    };
  }

  /**
   * Updates company profile & sequence start numbers
   */
  function updateSettings(payload) {
    if (!payload) throw new Error('Settings payload is required.');

    var current = getSettings();
    var oldValue = JSON.stringify(current);

    // Validate sequence numbers
    if (payload.enquiryStartNumber !== undefined) {
      var num = parseInt(payload.enquiryStartNumber, 10);
      if (isNaN(num) || num < 1) {
        throw new Error('Enquiry start number must be a positive integer.');
      }
      current.enquiryStartNumber = num;
    }

    if (payload.billStartNumber !== undefined) {
      var bNum = parseInt(payload.billStartNumber, 10);
      if (isNaN(bNum) || bNum < 1) {
        throw new Error('Bill start number must be a positive integer.');
      }
      current.billStartNumber = bNum;
    }

    if (payload.companyName !== undefined) {
      var trimmedName = String(payload.companyName).trim();
      if (!trimmedName) throw new Error('Company legal name cannot be empty.');
      current.companyName = trimmedName;
    }
    if (payload.address !== undefined) current.address = String(payload.address).trim();
    if (payload.phone !== undefined) current.phone = String(payload.phone).trim();
    if (payload.email !== undefined) current.email = String(payload.email).trim();
    if (payload.gstin !== undefined) {
      var gst = String(payload.gstin).trim().toUpperCase();
      if (gst && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(gst)) {
        throw new Error('Invalid GSTIN format (expected 15-character Indian GSTIN, e.g. 33AAAAA0000A1Z5).');
      }
      current.gstin = gst;
    }
    if (payload.pan !== undefined) {
      var panVal = String(payload.pan).trim().toUpperCase();
      if (panVal && !/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/.test(panVal)) {
        throw new Error('Invalid PAN format (expected 10-character PAN, e.g. AAAAA0000A).');
      }
      current.pan = panVal;
    }
    if (payload.bankName !== undefined) {
      var bName = String(payload.bankName).trim();
      if (bName.length > 120) throw new Error('Bank name cannot exceed 120 characters.');
      current.bankName = bName;
    }
    if (payload.accountNumber !== undefined) {
      // Preserve leading zeros by storing strictly as a trimmed string
      var acct = String(payload.accountNumber).trim();
      if (acct && !/^[A-Za-z0-9\- ]{4,34}$/.test(acct)) {
        throw new Error('Invalid bank account number format.');
      }
      current.accountNumber = acct;
    }
    if (payload.ifscCode !== undefined) {
      var ifsc = String(payload.ifscCode).trim().toUpperCase();
      if (ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) {
        throw new Error('Invalid IFSC code format (expected 11 characters, e.g. HDFC0001234).');
      }
      current.ifscCode = ifsc;
    }
    if (payload.branch !== undefined) {
      var br = String(payload.branch).trim();
      if (br.length > 120) throw new Error('Branch name cannot exceed 120 characters.');
      current.branch = br;
    }

    current.updatedAt = new Date().toISOString();

    if (typeof SheetRepoModule.ensureSchemaColumns === 'function') {
      SheetRepoModule.ensureSchemaColumns(SETTINGS_SHEET);
    }

    // Format accountNumber column as plain text ('@') so leading zeros are never stripped by Sheets
    try {
      var settingsSheet = SheetRepoModule.getSheet(SETTINGS_SHEET);
      var lastCol = settingsSheet.getLastColumn();
      if (lastCol >= 1) {
        var hdrs = settingsSheet.getRange(1, 1, 1, lastCol).getValues()[0];
        var acctColIdx = hdrs.indexOf('accountNumber');
        if (acctColIdx !== -1) {
          settingsSheet.getRange(2, acctColIdx + 1, Math.max(1, settingsSheet.getLastRow()), 1).setNumberFormat('@');
        }
      }
    } catch (fmtErr) {
      // Non-fatal formatting guard
    }

    SheetRepoModule.updateRow(SETTINGS_SHEET, current.id, current, undefined, {
      requireOcc: true,
      expectedUpdatedAt: payload.expectedUpdatedAt,
    });
    AuditModule.writeAuditLog('settings', current.id, 'UPDATE_SETTINGS', oldValue, JSON.stringify(current));

    return current;
  }

  /**
   * Gets or creates the Google Drive folder for TMS Assets
   */
  function getDriveAssetsFolder() {
    if (typeof DriveApp === 'undefined') return null;
    try {
      var folders = DriveApp.getFoldersByName(DRIVE_FOLDER_NAME);
      if (folders.hasNext()) return folders.next();
      return DriveApp.createFolder(DRIVE_FOLDER_NAME);
    } catch (e) {
      Logger.log('DriveApp notice: ' + e.message);
      return null;
    }
  }

  /**
   * Uploads base64 seal image
   */
  function uploadSeal(payload) {
    if (!payload || !payload.base64Data) {
      throw new Error('Image base64Data is required for seal upload.');
    }
    var current = getSettings();
    var fileId = 'SEAL_' + Date.now();
    var viewUrl = 'data:' + (payload.contentType || 'image/png') + ';base64,' + payload.base64Data;

    try {
      var folder = getDriveAssetsFolder();
      if (folder && typeof Utilities !== 'undefined') {
        var bytes = Utilities.base64Decode(payload.base64Data);
        var blob = Utilities.newBlob(bytes, payload.contentType || 'image/png', 'company_seal.png');
        var file = folder.createFile(blob);
        file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
        fileId = file.getId();
        viewUrl = 'https://drive.google.com/uc?export=view&id=' + fileId;
      }
    } catch (err) {
      Logger.log('Drive upload fallback for seal: ' + err.message);
    }

    current.sealFileId = fileId;
    current.sealViewUrl = viewUrl;
    current.updatedAt = new Date().toISOString();

    SheetRepoModule.updateRow(SETTINGS_SHEET, current.id, current);
    AuditModule.writeAuditLog('settings', current.id, 'UPLOAD_SEAL', '', fileId);

    return current;
  }

  /**
   * Removes company seal image
   */
  function removeSeal() {
    var current = getSettings();
    current.sealFileId = '';
    current.sealViewUrl = '';
    current.updatedAt = new Date().toISOString();

    SheetRepoModule.updateRow(SETTINGS_SHEET, current.id, current);
    AuditModule.writeAuditLog('settings', current.id, 'REMOVE_SEAL', '', '');

    return current;
  }

  /**
   * Uploads base64 authorized signature image
   */
  function uploadSignature(payload) {
    if (!payload || !payload.base64Data) {
      throw new Error('Image base64Data is required for signature upload.');
    }
    var current = getSettings();
    var fileId = 'SIG_' + Date.now();
    var viewUrl = 'data:' + (payload.contentType || 'image/png') + ';base64,' + payload.base64Data;

    try {
      var folder = getDriveAssetsFolder();
      if (folder && typeof Utilities !== 'undefined') {
        var bytes = Utilities.base64Decode(payload.base64Data);
        var blob = Utilities.newBlob(bytes, payload.contentType || 'image/png', 'authorized_signature.png');
        var file = folder.createFile(blob);
        file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
        fileId = file.getId();
        viewUrl = 'https://drive.google.com/uc?export=view&id=' + fileId;
      }
    } catch (err) {
      Logger.log('Drive upload fallback for signature: ' + err.message);
    }

    current.signatureFileId = fileId;
    current.signatureViewUrl = viewUrl;
    current.updatedAt = new Date().toISOString();

    SheetRepoModule.updateRow(SETTINGS_SHEET, current.id, current);
    AuditModule.writeAuditLog('settings', current.id, 'UPLOAD_SIGNATURE', '', fileId);

    return current;
  }

  /**
   * Removes authorized signature image
   */
  function removeSignature() {
    var current = getSettings();
    current.signatureFileId = '';
    current.signatureViewUrl = '';
    current.updatedAt = new Date().toISOString();

    SheetRepoModule.updateRow(SETTINGS_SHEET, current.id, current);
    AuditModule.writeAuditLog('settings', current.id, 'REMOVE_SIGNATURE', '', '');

    return current;
  }

  /**
   * Previews upcoming bill number for a financial year
   */
  function previewNextBillNumber(dateStr) {
    var fy = FinancialYearModule.getFinancialYear(dateStr || new Date());
    var settings = getSettings();

    var seqRows = SheetRepoModule.getAllRows(NUMBER_SEQ_SHEET);
    var seqKey = 'bill_' + fy;
    var currentSeq = 0;

    for (var i = 0; i < seqRows.length; i++) {
      if (seqRows[i].sequenceKey === seqKey) {
        currentSeq = parseInt(seqRows[i].currentValue, 10) || 0;
        break;
      }
    }

    var nextSeq = currentSeq > 0 ? currentSeq + 1 : (settings.billStartNumber || 1);
    var nextBillNumber = nextSeq + '/' + fy;

    return {
      financialYear: fy,
      nextSeq: nextSeq,
      nextBillNumber: nextBillNumber
    };
  }

  /**
   * Queries audit logs with pagination and filters
   */
  function listAuditLogs(params) {
    params = params || {};
    var rows = SheetRepoModule.getAllRows(AUDIT_SHEET);

    // Apply entity filter
    if (params.entity) {
      rows = rows.filter(function (r) {
        return (r.entity || '').toLowerCase() === String(params.entity).toLowerCase();
      });
    }

    // Apply search filter (action, entity, entityId, userId, location)
    if (params.search) {
      var query = String(params.search).toLowerCase();
      rows = rows.filter(function (r) {
        return (
          (r.action || '').toLowerCase().indexOf(query) !== -1 ||
          (r.entity || '').toLowerCase().indexOf(query) !== -1 ||
          (r.entityId || '').toLowerCase().indexOf(query) !== -1 ||
          (r.userId || '').toLowerCase().indexOf(query) !== -1 ||
          (r.location || '').toLowerCase().indexOf(query) !== -1
        );
      });
    }

    // Sort newest first
    rows.sort(function (a, b) {
      return (b.timestamp || '').localeCompare(a.timestamp || '');
    });

    // Pagination
    var page = parseInt(params.page, 10) || 1;
    var limit = parseInt(params.limit, 10) || 20;
    var total = rows.length;
    var startIndex = (page - 1) * limit;
    var paginated = rows.slice(startIndex, startIndex + limit);

    return {
      items: paginated,
      total: total,
      page: page,
      limit: limit,
      totalPages: Math.ceil(total / limit) || 1
    };
  }

  return {
    getSettings: getSettings,
    updateSettings: updateSettings,
    uploadSeal: uploadSeal,
    removeSeal: removeSeal,
    uploadSignature: uploadSignature,
    removeSignature: removeSignature,
    previewNextBillNumber: previewNextBillNumber,
    listAuditLogs: listAuditLogs
  };
})();

if (typeof module !== 'undefined') {
  module.exports = SettingsModule;
}
