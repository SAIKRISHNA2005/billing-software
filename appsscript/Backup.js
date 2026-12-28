/**
 * Phase 7: Four-Workbook Automated Backup, Verification, Retention, and Isolated Restore.
 * Staging-only implementation; rejects any production workbook or script IDs.
 */
var BackupModule = (function() {
  var STAGING_SCRIPT_ID = '1UUBQRlwODsmvadCu5aEPBtkh_pwHFZlbNOELl-XGdCJDzU2Af8cIEGKM';
  var PRODUCTION_SCRIPT_ID = '1loTjhVuqP4DFJrChavoZWzfGj57sjZRneDGuzeLMBwo7BItcHV2bcBLs';
  var PRODUCTION_BACKUP_FOLDER_ID = '1PWa8XzQMOoEYzsn5yDcMk92rTHSlGvd9';
  var PRODUCTION_WORKBOOKS = {
    master: '11PvzwwPpFwHlZ-05WmJ4cMLMX3d4UEzhA8Z0Amx3ZM4',
    dailyReport: '1nNV4hNa6C9AV929jrWP3uT_0wXXH4Cl-ESJ1LpZ6Jio',
    clientReport: '1yTJ8wkzCP0zkYfwtBh0xChEfL7GKk5jOGzl2UmPYYHk',
    processedBills: '1ZhoTFFOARxJiTtnEKyuljFmgTmMWXdxTkVCkuBsH1Ug',
  };
  var EXPECTED_FOLDER_NAME = 'Backups';
  var EXPECTED_PRODUCTION_FOLDER_NAME = 'TMS_PRODUCTION_PRE_DEPLOY_BACKUP_2026-12-03';
  // Personal notification email removed; configure BACKUP_NOTIFICATION_EMAIL in Script Properties if email alerts are desired.
  var BACKUP_OWNER_EMAIL = '';
  var RETENTION_LIMIT = 30;
  var BACKUP_TIMEZONE = 'Asia/Kolkata';
  var BACKUP_SCHEDULE_HOUR = 2; // 02:00 AM - 03:00 AM window
  var MANIFEST_SCHEMA = 'tms-four-workbook-backup-v1';
  var IN_PROGRESS_PROP = 'BACKUP_IN_PROGRESS_STATE';
  var IN_PROGRESS_STALE_MS = 15 * 60 * 1000;

  var PRODUCTION_BLOCKLIST = [
    PRODUCTION_SCRIPT_ID,
    PRODUCTION_WORKBOOKS.master,
    PRODUCTION_WORKBOOKS.dailyReport,
    PRODUCTION_WORKBOOKS.clientReport,
    PRODUCTION_WORKBOOKS.processedBills,
    PRODUCTION_BACKUP_FOLDER_ID,
  ];

  var WORKBOOK_KEYS = ['master', 'dailyReport', 'clientReport', 'processedBills'];

  function _getEnv(deps) {
    deps = deps || {};
    return {
      driveApp: deps.driveApp || (typeof DriveApp !== 'undefined' ? DriveApp : null),
      spreadsheetApp: deps.spreadsheetApp || (typeof SpreadsheetApp !== 'undefined' ? SpreadsheetApp : null),
      lockService: deps.lockService || (typeof LockService !== 'undefined' ? LockService : null),
      propertiesService: deps.propertiesService || (typeof PropertiesService !== 'undefined' ? PropertiesService : null),
      scriptApp: deps.scriptApp || (typeof ScriptApp !== 'undefined' ? ScriptApp : null),
      mailApp: deps.mailApp || (typeof MailApp !== 'undefined' ? MailApp : null),
      utilities: deps.utilities || (typeof Utilities !== 'undefined' ? Utilities : null),
      sheetRepo: deps.sheetRepo || (typeof SheetRepo !== 'undefined' ? SheetRepo : null),
      nowFn: deps.nowFn || function() { return new Date(); },
    };
  }

  function _assertNotProductionId(id, label) {
    var trimmed = String(id || '').trim();
    if (!trimmed) {
      var missingErr = new Error('BACKUP_CONFIG_INVALID: Missing configuration for ' + label + '.');
      missingErr.code = 'BACKUP_CONFIG_INVALID';
      throw missingErr;
    }
    if (PRODUCTION_BLOCKLIST.indexOf(trimmed) !== -1) {
      var prodErr = new Error('BACKUP_DISABLED_FOR_THIS_PROJECT: Production resource is blocked for backup operations.');
      prodErr.code = 'BACKUP_DISABLED_FOR_THIS_PROJECT';
      throw prodErr;
    }
    return trimmed;
  }

  /**
   * Central environment-aware fail-closed guard for all backup.* actions and runners.
   * Permits ONLY verified staging (STAGING_SCRIPT_ID) or production (PRODUCTION_SCRIPT_ID)
   * runtime identities with strictly isolated Script Properties and zero cross-environment mixing.
   */
  function assertBackupAuthorized(opts, deps) {
    var env = _getEnv(deps);
    var runningScriptId = (deps && deps.scriptId !== undefined)
      ? String(deps.scriptId || '').trim()
      : (env.scriptApp && typeof env.scriptApp.getScriptId === 'function' ? String(env.scriptApp.getScriptId() || '').trim() : '');

    var environment = null;
    if (runningScriptId === STAGING_SCRIPT_ID) {
      environment = 'staging';
    } else if (runningScriptId === PRODUCTION_SCRIPT_ID) {
      environment = 'production';
    } else {
      var authErr = new Error('BACKUP_DISABLED_FOR_THIS_PROJECT: Backup functionality is permitted only in verified staging or production projects.');
      authErr.code = 'BACKUP_DISABLED_FOR_THIS_PROJECT';
      throw authErr;
    }

    var props = env.propertiesService ? env.propertiesService.getScriptProperties() : null;
    if (!props) {
      var propErr = new Error('BACKUP_CONFIG_INVALID: Script Properties unavailable.');
      propErr.code = 'BACKUP_CONFIG_INVALID';
      throw propErr;
    }

    var rawFolderId = String(props.getProperty('BACKUP_FOLDER_ID') || '').trim();
    var rawWorkbooks = {
      master: String(props.getProperty('SPREADSHEET_ID') || '').trim(),
      dailyReport: String(props.getProperty('DAILY_REPORT_SPREADSHEET_ID') || '').trim(),
      clientReport: String(props.getProperty('COMPANY_REPORT_SPREADSHEET_ID') || '').trim(),
      processedBills: String(props.getProperty('PROCESSED_BILLS_SPREADSHEET_ID') || '').trim(),
    };

    if (!rawFolderId) {
      var mFldErr = new Error('BACKUP_CONFIG_INVALID: Missing BACKUP_FOLDER_ID Script Property.');
      mFldErr.code = 'BACKUP_CONFIG_INVALID';
      throw mFldErr;
    }
    for (var kIdx = 0; kIdx < WORKBOOK_KEYS.length; kIdx++) {
      if (!rawWorkbooks[WORKBOOK_KEYS[kIdx]]) {
        var mWbErr = new Error('BACKUP_CONFIG_INVALID: Missing required workbook Script Property for ' + WORKBOOK_KEYS[kIdx] + '.');
        mWbErr.code = 'BACKUP_CONFIG_INVALID';
        throw mWbErr;
      }
    }

    var requestedFolderId = opts && opts.folderId ? String(opts.folderId).trim() : rawFolderId;
    var notificationEmail;
    var retentionLimit;
    var scheduleHour;

    if (environment === 'staging') {
      _assertNotProductionId(rawFolderId, 'BACKUP_FOLDER_ID');
      _assertNotProductionId(requestedFolderId, 'requested folderId');
      for (var sIdx = 0; sIdx < WORKBOOK_KEYS.length; sIdx++) {
        _assertNotProductionId(rawWorkbooks[WORKBOOK_KEYS[sIdx]], WORKBOOK_KEYS[sIdx]);
      }
      var rawEmailS = String(props.getProperty('BACKUP_NOTIFICATION_EMAIL') || '').trim();
      if (rawEmailS && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmailS)) {
        var emErrS = new Error('BACKUP_CONFIG_INVALID: Staging BACKUP_NOTIFICATION_EMAIL must be empty or a valid email address.');
        emErrS.code = 'BACKUP_CONFIG_INVALID';
        throw emErrS;
      }
      var rawRetS = props.getProperty('BACKUP_RETENTION_LIMIT');
      var rawHourS = props.getProperty('BACKUP_SCHEDULE_HOUR');
      notificationEmail = rawEmailS;
      retentionLimit = rawRetS ? parseInt(rawRetS, 10) : RETENTION_LIMIT;
      scheduleHour = rawHourS !== null && rawHourS !== undefined && String(rawHourS).trim() !== '' ? parseInt(rawHourS, 10) : BACKUP_SCHEDULE_HOUR;
    } else {
      // Production: strict exact match against verified production folder & 4 workbook IDs
      if (rawFolderId !== PRODUCTION_BACKUP_FOLDER_ID || requestedFolderId !== PRODUCTION_BACKUP_FOLDER_ID) {
        var pFldErr = new Error('BACKUP_ENVIRONMENT_MISMATCH: Production backup folder ID mismatch.');
        pFldErr.code = 'BACKUP_ENVIRONMENT_MISMATCH';
        throw pFldErr;
      }
      for (var pIdx = 0; pIdx < WORKBOOK_KEYS.length; pIdx++) {
        var pKey = WORKBOOK_KEYS[pIdx];
        if (rawWorkbooks[pKey] !== PRODUCTION_WORKBOOKS[pKey]) {
          var pWbErr = new Error('BACKUP_ENVIRONMENT_MISMATCH: Production workbook ID mismatch for ' + pKey + '.');
          pWbErr.code = 'BACKUP_ENVIRONMENT_MISMATCH';
          throw pWbErr;
        }
      }
      var rawEmailP = String(props.getProperty('BACKUP_NOTIFICATION_EMAIL') || '').trim();
      if (rawEmailP && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmailP)) {
        var emErr = new Error('BACKUP_CONFIG_INVALID: Production BACKUP_NOTIFICATION_EMAIL must be empty or a valid email address.');
        emErr.code = 'BACKUP_CONFIG_INVALID';
        throw emErr;
      }
      var rawRetP = String(props.getProperty('BACKUP_RETENTION_LIMIT') || '').trim();
      var parsedRetP = parseInt(rawRetP, 10);
      if (!rawRetP || isNaN(parsedRetP) || String(parsedRetP) !== rawRetP || parsedRetP < 1) {
        var retErr = new Error('BACKUP_CONFIG_INVALID: Production requires a positive integer BACKUP_RETENTION_LIMIT Script Property.');
        retErr.code = 'BACKUP_CONFIG_INVALID';
        throw retErr;
      }
      var rawHourP = String(props.getProperty('BACKUP_SCHEDULE_HOUR') || '').trim();
      var parsedHourP = parseInt(rawHourP, 10);
      if (rawHourP === '' || isNaN(parsedHourP) || String(parsedHourP) !== rawHourP || parsedHourP < 0 || parsedHourP > 23) {
        var hrErr = new Error('BACKUP_CONFIG_INVALID: Production requires BACKUP_SCHEDULE_HOUR (0-23) Script Property.');
        hrErr.code = 'BACKUP_CONFIG_INVALID';
        throw hrErr;
      }
      notificationEmail = rawEmailP;
      retentionLimit = parsedRetP;
      scheduleHour = parsedHourP;
    }

    var seen = {};
    for (var i = 0; i < WORKBOOK_KEYS.length; i++) {
      var k = WORKBOOK_KEYS[i];
      if (seen[rawWorkbooks[k]]) {
        var dupErr = new Error('BACKUP_CONFIG_INVALID: Duplicate workbook ID configured across backup properties.');
        dupErr.code = 'BACKUP_CONFIG_INVALID';
        throw dupErr;
      }
      seen[rawWorkbooks[k]] = true;
    }

    return {
      environment: environment,
      scriptId: runningScriptId,
      folderId: requestedFolderId,
      configuredFolderId: rawFolderId,
      workbooks: rawWorkbooks,
      notificationEmail: notificationEmail,
      retentionLimit: retentionLimit,
      scheduleHour: scheduleHour,
    };
  }

  function assertStagingBackupAuthorized(opts, deps) {
    return assertBackupAuthorized(opts, deps);
  }

  function getConfiguredStagingWorkbooks(deps) {
    return assertBackupAuthorized(null, deps).workbooks;
  }

  function _emailList(users) {
    if (!users || !users.length) return [];
    var out = [];
    for (var i = 0; i < users.length; i++) {
      try {
        out.push(users[i].getEmail ? users[i].getEmail() : String(users[i]));
      } catch (e) {
        out.push(String(users[i]));
      }
    }
    return out;
  }

  function verifyBackupFolder(opts, deps) {
    opts = opts || {};
    var guard = assertStagingBackupAuthorized(opts, deps);
    var env = _getEnv(deps);
    var folderId = guard.folderId;
    var folder = env.driveApp.getFolderById(folderId);
    if (!folder) {
      throw new Error('Backup folder not found: ' + folderId);
    }
    var name = folder.getName();
    var expectedName = guard.environment === 'production' ? EXPECTED_PRODUCTION_FOLDER_NAME : EXPECTED_FOLDER_NAME;
    if (name !== expectedName) {
      throw new Error('Backup folder name mismatch. Expected "' + expectedName + '", got "' + name + '"');
    }

    var ownerEmail = '';
    try {
      var owner = folder.getOwner();
      ownerEmail = owner && owner.getEmail ? owner.getEmail() : String(owner || '');
    } catch (e) {
      ownerEmail = 'unknown';
    }

    var sharingAccess = String(folder.getSharingAccess ? folder.getSharingAccess() : 'UNKNOWN');
    var sharingPermission = String(folder.getSharingPermission ? folder.getSharingPermission() : 'UNKNOWN');

    if (sharingAccess === 'ANYONE' || sharingAccess === 'ANYONE_WITH_LINK') {
      throw new Error('SECURITY VIOLATION: Backup folder has public sharing enabled (' + sharingAccess + ').');
    }

    var editors = _emailList(folder.getEditors ? folder.getEditors() : []);
    var viewers = _emailList(folder.getViewers ? folder.getViewers() : []);

    var writeVerified = false;
    if (opts.checkWrite) {
      var probe = folder.createFile('._tms_write_probe_' + env.nowFn().getTime() + '.tmp', 'ok', 'text/plain');
      probe.setTrashed(true);
      writeVerified = true;
    }

    return {
      verified: true,
      folderId: folderId,
      name: name,
      owner: ownerEmail,
      sharingAccess: sharingAccess,
      sharingPermission: sharingPermission,
      editors: editors,
      viewers: viewers,
      writeVerified: writeVerified,
    };
  }

  function verifyStagingSourceWorkbooks(deps) {
    var guard = assertStagingBackupAuthorized(null, deps);
    var env = _getEnv(deps);
    var workbooks = guard.workbooks;
    var details = {};
    for (var i = 0; i < WORKBOOK_KEYS.length; i++) {
      var key = WORKBOOK_KEYS[i];
      var id = workbooks[key];
      var ss = env.spreadsheetApp.openById(id);
      if (!ss) {
        throw new Error('Unable to open staging workbook ' + key + ' (' + id + ')');
      }
      var sheets = ss.getSheets();
      details[key] = {
        id: id,
        name: ss.getName(),
        sheetCount: sheets.length,
        sheetNames: sheets.map(function(s) { return s.getName(); }),
      };
    }
    return details;
  }

  function _normalizeCellValue(val) {
    if (val === null || val === undefined) return '';
    if (val instanceof Date) return 'DATE:' + val.getTime();
    if (typeof val === 'number' && isNaN(val)) return 'NaN';
    return String(val);
  }

  /**
   * Full structural, header, value, and formula verification between two spreadsheets.
   */
  function verifyWorkbookCopy(sourceSs, backupSs) {
    if (!sourceSs || !backupSs) {
      return { verified: false, error: 'Missing source or backup spreadsheet instance' };
    }
    var srcSheets = sourceSs.getSheets();
    var bkpSheets = backupSs.getSheets();
    if (srcSheets.length !== bkpSheets.length) {
      return {
        verified: false,
        error: 'Sheet count mismatch: source=' + srcSheets.length + ', backup=' + bkpSheets.length,
      };
    }

    var sheetSummaries = [];
    for (var i = 0; i < srcSheets.length; i++) {
      var sSheet = srcSheets[i];
      var bSheet = bkpSheets[i];
      var sName = sSheet.getName();
      var bName = bSheet.getName();
      if (sName !== bName) {
        return {
          verified: false,
          error: 'Sheet name mismatch at index ' + i + ': source="' + sName + '", backup="' + bName + '"',
        };
      }

      var sRows = sSheet.getLastRow();
      var sCols = sSheet.getLastColumn();
      var bRows = bSheet.getLastRow();
      var bCols = bSheet.getLastColumn();
      if (sRows !== bRows || sCols !== bCols) {
        return {
          verified: false,
          error: 'Dimension mismatch on sheet "' + sName + '": source=' + sRows + 'x' + sCols + ', backup=' + bRows + 'x' + bCols,
        };
      }

      var formulaCount = 0;
      var nonEmptyCells = 0;
      if (sRows > 0 && sCols > 0) {
        var sVals = sSheet.getRange(1, 1, sRows, sCols).getValues();
        var bVals = bSheet.getRange(1, 1, bRows, bCols).getValues();
        var sForms = sSheet.getRange(1, 1, sRows, sCols).getFormulas();
        var bForms = bSheet.getRange(1, 1, bRows, bCols).getFormulas();

        for (var r = 0; r < sRows; r++) {
          for (var c = 0; c < sCols; c++) {
            var sv = _normalizeCellValue(sVals[r][c]);
            var bv = _normalizeCellValue(bVals[r][c]);
            if (sv !== bv) {
              return {
                verified: false,
                error: 'Value mismatch on sheet "' + sName + '" at R' + (r + 1) + 'C' + (c + 1) + ': source="' + sv + '", backup="' + bv + '"',
              };
            }
            var sf = String((sForms[r] && sForms[r][c]) || '');
            var bf = String((bForms[r] && bForms[r][c]) || '');
            if (sf !== bf) {
              return {
                verified: false,
                error: 'Formula mismatch on sheet "' + sName + '" at R' + (r + 1) + 'C' + (c + 1) + ': source="' + sf + '", backup="' + bf + '"',
              };
            }
            if (sf) formulaCount++;
            if (sv !== '') nonEmptyCells++;
          }
        }
      }

      sheetSummaries.push({
        sheetName: sName,
        rows: sRows,
        cols: sCols,
        formulaCount: formulaCount,
        nonEmptyCells: nonEmptyCells,
      });
    }

    return {
      verified: true,
      sheetCount: srcSheets.length,
      sheets: sheetSummaries,
    };
  }

  function sendFailureNotification(subject, details, deps) {
    var guard = assertBackupAuthorized(null, deps);
    var env = _getEnv(deps);
    var recipient = guard.notificationEmail || '';
    var body = typeof details === 'string' ? details : JSON.stringify(details, null, 2);
    // Least-privilege OAuth: optional email notification is skipped cleanly when unconfigured
    // or when script.send_mail scope is intentionally omitted. Audit log + backup_runs always record failures.
    if (!recipient) {
      if (typeof Logger !== 'undefined' && Logger.log) {
        Logger.log('[BackupModule] Failure notification skipped (optional email disabled): ' + subject + ' | ' + body);
      }
      return { sent: false, skipped: true, reason: 'OPTIONAL_EMAIL_DISABLED', recipient: '' };
    }
    if (!env.mailApp || !env.mailApp.sendEmail) {
      return { sent: false, recipient: recipient, error: 'MailApp unavailable' };
    }
    try {
      env.mailApp.sendEmail({
        to: recipient,
        subject: subject,
        body: body,
      });
      return { sent: true, recipient: recipient };
    } catch (err) {
      return { sent: false, recipient: recipient, error: err && err.message ? err.message : String(err) };
    }
  }

  function _ensureBackupRunsSheet(deps) {
    var env = _getEnv(deps);
    if (!env.sheetRepo) return false;
    try {
      env.sheetRepo.getSheet('backup_runs');
      return true;
    } catch (e) {
      if (typeof createAllSheets === 'function') {
        createAllSheets();
        return true;
      }
      return false;
    }
  }

  function _safeAuditLog(action, actor, targetId, summaryObj, deps) {
    var env = _getEnv(deps);
    if (!env.sheetRepo) return;
    try {
      var runningEnv = (summaryObj && summaryObj.environment) ? summaryObj.environment : 'unknown';
      env.sheetRepo.insertRow('audit_logs', {
        id: env.utilities ? env.utilities.getUuid() : 'AUD-' + env.nowFn().getTime(),
        timestamp: env.nowFn().toISOString(),
        entity: 'backup_run',
        entityId: targetId,
        action: action,
        oldValue: '',
        newValue: JSON.stringify(summaryObj || {}),
        userId: actor || 'system',
        location: runningEnv,
        ipAddress: '',
      }, actor || 'system');
    } catch (e) {
      console.warn('[BackupModule] Audit log append failed:', e && e.message ? e.message : e);
    }
  }

  function _recordBackupRunRow(rowData, deps) {
    var env = _getEnv(deps);
    if (!env.sheetRepo) return;
    try {
      if (_ensureBackupRunsSheet(deps)) {
        env.sheetRepo.insertRow('backup_runs', rowData, rowData.initiatedBy || 'system');
      }
    } catch (e) {
      // Manifest in Drive remains authoritative if sheet write fails, but emit observable warning
      console.warn('[BackupModule] Failed to record backup_runs row:', e && e.message ? e.message : e);
    }
  }

  function _updateBackupRunRow(runId, updates, actor, deps) {
    var env = _getEnv(deps);
    if (!env.sheetRepo) return;
    try {
      var existing = env.sheetRepo.getRowById('backup_runs', runId);
      if (existing) {
        env.sheetRepo.updateRow('backup_runs', runId, updates, actor || 'system');
      }
    } catch (e) {
      console.warn('[BackupModule] Failed to update backup_runs row ' + runId + ':', e && e.message ? e.message : e);
    }
  }

  function _readManifestJson(file) {
    try {
      var raw = file.getBlob().getDataAsString();
      var parsed = JSON.parse(raw);
      if (parsed && parsed.schema === MANIFEST_SCHEMA && parsed.runId) {
        return parsed;
      }
    } catch (e) {
      return null;
    }
    return null;
  }

  /**
   * Lists verified backup runs in Drive folder by reading actual manifest JSON files
   * (never relying on filenames alone).
   */
  function listBackupManifests(opts, deps) {
    opts = opts || {};
    var guard = assertStagingBackupAuthorized(opts, deps);
    var env = _getEnv(deps);
    var folderId = guard.folderId;
    var folder = env.driveApp.getFolderById(folderId);
    var files = folder.getFiles();
    var manifests = [];
    while (files.hasNext()) {
      var f = files.next();
      if (f.isTrashed && f.isTrashed()) continue;
      var mime = f.getMimeType ? String(f.getMimeType()) : '';
      var fname = f.getName ? String(f.getName()) : '';
      if (mime !== 'application/json' && fname.indexOf('.json') === -1) continue;
      var parsed = _readManifestJson(f);
      if (!parsed) continue;
      parsed._manifestFileId = f.getId();
      manifests.push(parsed);
    }
    manifests.sort(function(a, b) {
      var ta = Date.parse(a.verifiedAt || a.snapshotStartedAt || 0) || 0;
      var tb = Date.parse(b.verifiedAt || b.snapshotStartedAt || 0) || 0;
      return tb - ta; // newest first
    });
    return manifests;
  }

  function _verifyManifestFilesIntact(manifest, deps) {
    var env = _getEnv(deps);
    if (!manifest || manifest.status !== 'VERIFIED' || !manifest.workbooks) return false;
    for (var i = 0; i < WORKBOOK_KEYS.length; i++) {
      var k = WORKBOOK_KEYS[i];
      var wb = manifest.workbooks[k];
      if (!wb || !wb.backupFileId) return false;
      try {
        var f = env.driveApp.getFileById(wb.backupFileId);
        if (!f || (f.isTrashed && f.isTrashed())) return false;
      } catch (e) {
        return false;
      }
    }
    return true;
  }

  /**
   * Enforces retention policy: retains the latest `retentionLimit` (default 30)
   * fully verified four-workbook backup runs.
   * Never prunes before a new backup is verified, never deletes the only verified backup,
   * never deletes partial/unverified runs, and never deletes backups marked restoreInProgress.
   */
  function pruneVerifiedBackups(opts, deps) {
    opts = opts || {};
    var guard = assertBackupAuthorized(opts, deps);
    var env = _getEnv(deps);
    var retentionLimit = typeof opts.retentionLimit === 'number' ? opts.retentionLimit : guard.retentionLimit;
    if (retentionLimit < 1) retentionLimit = 1;

    var manifests = listBackupManifests(opts, deps);
    var verifiedRuns = [];
    for (var i = 0; i < manifests.length; i++) {
      var m = manifests[i];
      if (m.status === 'VERIFIED' && _verifyManifestFilesIntact(m, deps)) {
        verifiedRuns.push(m);
      }
    }

    if (verifiedRuns.length <= retentionLimit || verifiedRuns.length <= 1) {
      return {
        prunedCount: 0,
        retainedCount: verifiedRuns.length,
        prunedRuns: [],
      };
    }

    var props = env.propertiesService ? env.propertiesService.getScriptProperties() : null;
    var activeRestoreRunId = props ? props.getProperty('BACKUP_ACTIVE_RESTORE_RUN_ID') : null;

    var toPrune = verifiedRuns.slice(retentionLimit);
    var prunedRuns = [];
    var retainedCount = retentionLimit;

    for (var j = 0; j < toPrune.length; j++) {
      var run = toPrune[j];
      if (run.restoreInProgress || (activeRestoreRunId && activeRestoreRunId === run.runId)) {
        retainedCount++;
        continue;
      }

      var trashedIds = [];
      for (var k = 0; k < WORKBOOK_KEYS.length; k++) {
        var wbKey = WORKBOOK_KEYS[k];
        var wbInfo = run.workbooks[wbKey];
        if (wbInfo && wbInfo.backupFileId) {
          var bFile = env.driveApp.getFileById(wbInfo.backupFileId);
          bFile.setTrashed(true);
          trashedIds.push(wbInfo.backupFileId);
        }
      }
      if (run._manifestFileId) {
        var mFile = env.driveApp.getFileById(run._manifestFileId);
        mFile.setTrashed(true);
        trashedIds.push(run._manifestFileId);
      }

      var prunedAt = env.nowFn().toISOString();
      _updateBackupRunRow(run.runId, {
        status: 'PRUNED',
        prunedAt: prunedAt,
        updatedAt: prunedAt,
      }, opts.initiatedBy || 'system', deps);

      _safeAuditLog('BACKUP_PRUNED', opts.initiatedBy || 'system', run.runId, {
        trashedFileIds: trashedIds,
        retentionLimit: retentionLimit,
      }, deps);

      prunedRuns.push({ runId: run.runId, trashedFileIds: trashedIds });
    }

    return {
      prunedCount: prunedRuns.length,
      retainedCount: retainedCount,
      prunedRuns: prunedRuns,
    };
  }

  function _acquireBackupOverlapGuard(runId, env) {
    var props = env.propertiesService ? env.propertiesService.getScriptProperties() : null;
    if (props) {
      var raw = props.getProperty(IN_PROGRESS_PROP);
      if (raw) {
        try {
          var parsed = JSON.parse(raw);
          var age = env.nowFn().getTime() - (parsed.startedMs || 0);
          if (age < IN_PROGRESS_STALE_MS) {
            throw new Error('BACKUP_ALREADY_RUNNING: Run ' + parsed.runId + ' is currently active.');
          }
        } catch (e) {
          if (e.message && e.message.indexOf('BACKUP_ALREADY_RUNNING') === 0) throw e;
        }
      }
      props.setProperty(IN_PROGRESS_PROP, JSON.stringify({
        runId: runId,
        startedMs: env.nowFn().getTime(),
      }));
    }
  }

  function _releaseBackupOverlapGuard(runId, env) {
    var props = env.propertiesService ? env.propertiesService.getScriptProperties() : null;
    if (props) {
      try {
        var raw = props.getProperty(IN_PROGRESS_PROP);
        if (raw) {
          var parsed = JSON.parse(raw);
          if (parsed.runId === runId) {
            props.deleteProperty(IN_PROGRESS_PROP);
          }
        }
      } catch (e) {
        props.deleteProperty(IN_PROGRESS_PROP);
      }
    }
  }

  /**
   * Executes a complete, verified four-workbook staging backup.
   */
  function runFourWorkbookBackup(opts, deps) {
    opts = opts || {};
    var guard = assertStagingBackupAuthorized(opts, deps);
    var env = _getEnv(deps);
    var now = env.nowFn();
    var pad = function(n) { return ('0' + n).slice(-2); };
    var stamp = now.getUTCFullYear() + pad(now.getUTCMonth() + 1) + pad(now.getUTCDate()) + '-' +
      pad(now.getUTCHours()) + pad(now.getUTCMinutes()) + pad(now.getUTCSeconds());
    var shortRand = env.utilities ? env.utilities.getUuid().slice(0, 8) : Math.random().toString(36).slice(2, 10);
    var runId = opts.runId || ('BK-' + stamp + '-' + shortRand);
    var initiatedBy = opts.initiatedBy || 'system';
    var triggerType = opts.triggerType || 'manual';

    var envLabel = guard.environment === 'production' ? 'Production' : 'Staging';
    var manifestPrefix = guard.environment === 'production' ? 'TMS_PRODUCTION_MANIFEST_' : 'TMS_STAGING_MANIFEST_';
    var failedManifestPrefix = guard.environment === 'production' ? 'TMS_PRODUCTION_FAILED_MANIFEST_' : 'TMS_STAGING_FAILED_MANIFEST_';

    var lock = env.lockService ? env.lockService.getScriptLock() : null;
    if (lock) {
      var acquired = lock.tryLock(10000);
      if (!acquired) {
        var lockErr = new Error('BACKUP_ALREADY_RUNNING: Could not acquire ScriptLock.');
        sendFailureNotification('[TMS ' + envLabel + ' Backup] Overlap/Lock Skipped: ' + runId, {
          runId: runId,
          environment: guard.environment,
          reason: lockErr.message,
        }, deps);
        throw lockErr;
      }
    }

    var createdFiles = [];
    var manifest = {
      schema: MANIFEST_SCHEMA,
      runId: runId,
      environment: guard.environment,
      status: 'IN_PROGRESS',
      triggerType: triggerType,
      initiatedBy: initiatedBy,
      folderId: guard.folderId,
      snapshotStartedAt: now.toISOString(),
      snapshotCompletedAt: null,
      verifiedAt: null,
      snapshotConsistencyNote: 'Sequential four-workbook Drive copy under ScriptLock; not an atomic cross-workbook ACID snapshot.',
      workbooks: {},
      errorMessage: null,
    };

    try {
      _acquireBackupOverlapGuard(runId, env);

      var folderInfo = verifyBackupFolder({ folderId: manifest.folderId, checkWrite: false }, deps);
      var folder = env.driveApp.getFolderById(folderInfo.folderId);
      var stagingIds = getConfiguredStagingWorkbooks(deps);

      // Prevent accidental overwrite of an existing backup manifest sharing the same runId
      var existingManifestName = manifestPrefix + runId + '.json';
      if (folder.getFilesByName) {
        var existingByName = folder.getFilesByName(existingManifestName);
        if (existingByName && existingByName.hasNext()) {
          var colErr = new Error('BACKUP_RUN_ID_EXISTS: Backup manifest already exists for runId ' + runId + '. Refusing to overwrite.');
          colErr.code = 'BACKUP_RUN_ID_EXISTS';
          throw colErr;
        }
      }

      // Copy and verify each of the 4 workbooks
      for (var i = 0; i < WORKBOOK_KEYS.length; i++) {
        var key = WORKBOOK_KEYS[i];
        var sourceId = stagingIds[key];
        var copyStartedAt = env.nowFn().toISOString();
        var sourceFile = env.driveApp.getFileById(sourceId);
        var backupFileName = (guard.environment === 'production' ? 'TMS_PRODUCTION_BACKUP_' : 'TMS_STAGING_BACKUP_') + runId + '_' + key;
        var backupFile = sourceFile.makeCopy(backupFileName, folder);
        var backupFileId = backupFile.getId();
        var copyCompletedAt = env.nowFn().toISOString();
        createdFiles.push({ key: key, fileId: backupFileId, fileName: backupFileName });

        var sourceSs = env.spreadsheetApp.openById(sourceId);
        var backupSs = env.spreadsheetApp.openById(backupFileId);
        var verification = verifyWorkbookCopy(sourceSs, backupSs);

        manifest.workbooks[key] = {
          sourceId: sourceId,
          sourceName: sourceSs.getName(),
          backupFileId: backupFileId,
          backupFileName: backupFileName,
          copyStartedAt: copyStartedAt,
          copyCompletedAt: copyCompletedAt,
          verification: verification,
        };

        if (!verification.verified) {
          throw new Error('Verification failed for ' + key + ': ' + verification.error);
        }
      }

      manifest.snapshotCompletedAt = env.nowFn().toISOString();
      manifest.verifiedAt = manifest.snapshotCompletedAt;
      manifest.status = 'VERIFIED';

      // Write JSON manifest into Drive backup folder
      var manifestFileName = manifestPrefix + runId + '.json';
      var manifestFile = folder.createFile(manifestFileName, JSON.stringify(manifest, null, 2), 'application/json');
      var manifestFileId = manifestFile.getId();

      // Persist manifest summary row in Master backup_runs sheet
      _recordBackupRunRow({
        id: runId,
        environment: guard.environment,
        status: 'VERIFIED',
        triggerType: triggerType,
        initiatedBy: initiatedBy,
        snapshotStartedAt: manifest.snapshotStartedAt,
        snapshotCompletedAt: manifest.snapshotCompletedAt,
        verifiedAt: manifest.verifiedAt,
        prunedAt: '',
        manifestFileId: manifestFileId,
        masterBackupId: manifest.workbooks.master.backupFileId,
        dailyBackupId: manifest.workbooks.dailyReport.backupFileId,
        clientBackupId: manifest.workbooks.clientReport.backupFileId,
        processedBillsBackupId: manifest.workbooks.processedBills.backupFileId,
        errorMessage: '',
        detailsJson: JSON.stringify({
          folderId: manifest.folderId,
          sheetCounts: {
            master: manifest.workbooks.master.verification.sheetCount,
            dailyReport: manifest.workbooks.dailyReport.verification.sheetCount,
            clientReport: manifest.workbooks.clientReport.verification.sheetCount,
            processedBills: manifest.workbooks.processedBills.verification.sheetCount,
          },
        }),
      }, deps);

      _safeAuditLog('BACKUP_COMPLETED', initiatedBy, runId, {
        manifestFileId: manifestFileId,
        triggerType: triggerType,
      }, deps);

      // Retention pruning runs ONLY AFTER full 4-workbook verification succeeds
      var pruneResult = opts.skipPrune ? { prunedCount: 0, retainedCount: null, prunedRuns: [] } :
        pruneVerifiedBackups({
          folderId: manifest.folderId,
          retentionLimit: opts.retentionLimit,
          initiatedBy: initiatedBy,
        }, deps);

      return {
        success: true,
        runId: runId,
        status: 'VERIFIED',
        manifestFileId: manifestFileId,
        manifest: manifest,
        pruneResult: pruneResult,
      };
    } catch (err) {
      var errMsg = err && err.message ? err.message : String(err);
      manifest.status = 'FAILED';
      manifest.errorMessage = errMsg;
      manifest.snapshotCompletedAt = env.nowFn().toISOString();

      // Persist failure manifest in Drive if folder is reachable (never marked VERIFIED)
      var failManifestId = '';
      try {
        var failFolder = env.driveApp.getFolderById(manifest.folderId);
        if (failFolder) {
          var mf = failFolder.createFile(
            failedManifestPrefix + runId + '.json',
            JSON.stringify(manifest, null, 2),
            'application/json'
          );
          failManifestId = mf.getId();
        }
      } catch (mfErr) {
        console.warn('[BackupModule] Failed to write failure manifest for ' + runId + ':', mfErr && mfErr.message ? mfErr.message : mfErr);
      }

      if (/permission|access denied|quota|storage|limit exceeded|insufficient/i.test(errMsg)) {
        err.code = err.code || 'BACKUP_STORAGE_OR_PERMISSION_ERROR';
      }

      _recordBackupRunRow({
        id: runId,
        environment: guard.environment,
        status: 'FAILED',
        triggerType: triggerType,
        initiatedBy: initiatedBy,
        snapshotStartedAt: manifest.snapshotStartedAt,
        snapshotCompletedAt: manifest.snapshotCompletedAt,
        verifiedAt: '',
        prunedAt: '',
        manifestFileId: failManifestId,
        masterBackupId: (manifest.workbooks.master && manifest.workbooks.master.backupFileId) || '',
        dailyBackupId: (manifest.workbooks.dailyReport && manifest.workbooks.dailyReport.backupFileId) || '',
        clientBackupId: (manifest.workbooks.clientReport && manifest.workbooks.clientReport.backupFileId) || '',
        processedBillsBackupId: (manifest.workbooks.processedBills && manifest.workbooks.processedBills.backupFileId) || '',
        errorMessage: errMsg,
        detailsJson: JSON.stringify({ partialFiles: createdFiles }),
      }, deps);

      _safeAuditLog('BACKUP_FAILED', initiatedBy, runId, {
        environment: guard.environment,
        errorMessage: errMsg,
        partialFiles: createdFiles,
      }, deps);

      var notifyResult = sendFailureNotification(
        '[TMS ' + envLabel + ' Backup FAILED] ' + runId,
        {
          runId: runId,
          environment: guard.environment,
          errorMessage: errMsg,
          partialFiles: createdFiles,
          failedAt: manifest.snapshotCompletedAt,
        },
        deps
      );

      err.backupRunId = runId;
      err.notification = notifyResult;
      err.partialFiles = createdFiles;
      throw err;
    } finally {
      _releaseBackupOverlapGuard(runId, env);
      if (lock) {
        try { lock.releaseLock(); } catch (e) { console.warn('[BackupModule] Lock release failed:', e && e.message ? e.message : e); }
      }
    }
  }

  /**
   * Idempotently installs the single daily 02:00 AM Asia/Kolkata backup trigger.
   * Cleans up any duplicate triggers for scheduledBackupRunner.
   */
  function installBackupTrigger(deps) {
    var guard = assertBackupAuthorized(null, deps);
    var env = _getEnv(deps);
    var scheduleHour = typeof guard.scheduleHour === 'number' ? guard.scheduleHour : BACKUP_SCHEDULE_HOUR;
    var existing = env.scriptApp.getProjectTriggers();
    var matching = [];
    for (var i = 0; i < existing.length; i++) {
      if (existing[i].getHandlerFunction() === 'scheduledBackupRunner') {
        matching.push(existing[i]);
      }
    }

    var removedDuplicates = 0;
    while (matching.length > 1) {
      var dup = matching.pop();
      env.scriptApp.deleteTrigger(dup);
      removedDuplicates++;
    }

    var created = false;
    if (matching.length === 0) {
      env.scriptApp.newTrigger('scheduledBackupRunner')
        .timeBased()
        .everyDays(1)
        .atHour(scheduleHour)
        .inTimezone(BACKUP_TIMEZONE)
        .create();
      created = true;
    }

    return {
      installed: true,
      environment: guard.environment,
      handlerFunction: 'scheduledBackupRunner',
      timezone: BACKUP_TIMEZONE,
      atHour: scheduleHour,
      created: created,
      alreadyExisted: matching.length === 1 && !created,
      removedDuplicates: removedDuplicates,
      triggerCount: 1,
    };
  }

  function _copySheetContent(srcSheet, dstSheet) {
    var rows = srcSheet.getLastRow();
    var cols = srcSheet.getLastColumn();
    dstSheet.clear();
    if (rows <= 0 || cols <= 0) return;

    var values = srcSheet.getRange(1, 1, rows, cols).getValues();
    var formulas = srcSheet.getRange(1, 1, rows, cols).getFormulas();
    var numberFormats = srcSheet.getRange(1, 1, rows, cols).getNumberFormats ?
      srcSheet.getRange(1, 1, rows, cols).getNumberFormats() : null;

    if (numberFormats) {
      for (var fr = 0; fr < rows; fr++) {
        for (var fc = 0; fc < cols; fc++) {
          var isFormula = formulas[fr] && formulas[fr][fc] && String(formulas[fr][fc]).charAt(0) === '=';
          if (!isFormula && typeof values[fr][fc] === 'string' && values[fr][fc] !== '') {
            numberFormats[fr][fc] = '@';
          }
        }
      }
      dstSheet.getRange(1, 1, rows, cols).setNumberFormats(numberFormats);
    }
    dstSheet.getRange(1, 1, rows, cols).setValues(values);
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        var f = formulas[r] && formulas[r][c];
        if (f && String(f).charAt(0) === '=') {
          dstSheet.getRange(r + 1, c + 1).setFormula(f);
        }
      }
    }
  }

  function _restoreSingleWorkbook(backupSs, targetSs) {
    var bSheets = backupSs.getSheets();
    var tempName = '__TMS_RESTORE_TMP_' + Date.now();
    var tempSheet = targetSs.insertSheet(tempName);

    // Delete all existing sheets except temp
    var existing = targetSs.getSheets();
    for (var i = 0; i < existing.length; i++) {
      if (existing[i].getName() !== tempName) {
        targetSs.deleteSheet(existing[i]);
      }
    }

    // Recreate sheets in exact backup order
    for (var j = 0; j < bSheets.length; j++) {
      var bSheet = bSheets[j];
      var newSheet = targetSs.insertSheet(bSheet.getName());
      _copySheetContent(bSheet, newSheet);
    }

    targetSs.deleteSheet(tempSheet);
  }

  /**
   * Restores a verified 4-workbook backup into isolated disposable target spreadsheets.
   * Strictly rejects production IDs and active staging source workbook IDs.
   */
  function restoreFourWorkbooksToIsolatedTargets(payload, deps) {
    payload = payload || {};
    var guard = assertBackupAuthorized(payload, deps);
    if (guard.environment === 'production') {
      var prodRestErr = new Error('BACKUP_RESTORE_DISABLED_IN_PRODUCTION: Production restore is not permitted through ordinary backup API.');
      prodRestErr.code = 'BACKUP_RESTORE_DISABLED_IN_PRODUCTION';
      throw prodRestErr;
    }
    var env = _getEnv(deps);
    var runId = payload.runId;
    var targetIds = payload.targetWorkbookIds;
    var initiatedBy = payload.initiatedBy || 'admin';

    if (!runId) throw new Error('runId is required for restore.');

    var createdDisposableIds = [];
    if (!targetIds && payload.createDisposableTargets) {
      targetIds = {};
      var folder = env.driveApp.getFolderById(guard.folderId);
      for (var d = 0; d < WORKBOOK_KEYS.length; d++) {
        var dk = WORKBOOK_KEYS[d];
        var tmpSs = env.spreadsheetApp.create('TMS_DISPOSABLE_RESTORE_' + runId + '_' + dk);
        var tmpId = tmpSs.getId();
        if (folder && env.driveApp.getFileById) {
          try {
            var tmpFile = env.driveApp.getFileById(tmpId);
            if (tmpFile.moveTo) tmpFile.moveTo(folder);
          } catch (mvErr) {
            console.warn('[BackupModule] Temp file move failed:', mvErr && mvErr.message ? mvErr.message : mvErr);
          }
        }
        targetIds[dk] = tmpId;
        createdDisposableIds.push(tmpId);
      }
    }

    if (!targetIds) throw new Error('targetWorkbookIds object is required.');

    var activeStagingIds = getConfiguredStagingWorkbooks(deps);
    var activeIdList = WORKBOOK_KEYS.map(function(k) { return activeStagingIds[k]; });

    for (var i = 0; i < WORKBOOK_KEYS.length; i++) {
      var key = WORKBOOK_KEYS[i];
      var tid = _assertNotProductionId(targetIds[key], 'restore target ' + key);
      if (activeIdList.indexOf(tid) !== -1) {
        throw new Error('SAFETY VIOLATION: Cannot overwrite active staging workbook (' + key + ': ' + tid + '). Use isolated restore targets.');
      }
    }

    var manifests = listBackupManifests({ folderId: guard.folderId }, deps);
    var manifest = null;
    for (var m = 0; m < manifests.length; m++) {
      if (manifests[m].runId === runId) {
        manifest = manifests[m];
        break;
      }
    }
    if (!manifest) {
      throw new Error('Verified backup manifest not found for runId: ' + runId);
    }
    if (manifest.status !== 'VERIFIED') {
      throw new Error('Cannot restore unverified backup run: ' + runId + ' (status=' + manifest.status + ')');
    }

    var props = env.propertiesService ? env.propertiesService.getScriptProperties() : null;
    if (props) props.setProperty('BACKUP_ACTIVE_RESTORE_RUN_ID', runId);

    try {
      var results = {};
      for (var k = 0; k < WORKBOOK_KEYS.length; k++) {
        var wbKey = WORKBOOK_KEYS[k];
        var wbManifest = manifest.workbooks[wbKey];
        if (!wbManifest || !wbManifest.backupFileId) {
          throw new Error('Manifest missing backupFileId for ' + wbKey);
        }
        var backupSs = env.spreadsheetApp.openById(wbManifest.backupFileId);
        var targetSs = env.spreadsheetApp.openById(targetIds[wbKey]);
        _restoreSingleWorkbook(backupSs, targetSs);

        var postVerify = verifyWorkbookCopy(backupSs, targetSs);
        if (!postVerify.verified) {
          throw new Error('Post-restore verification failed for ' + wbKey + ': ' + postVerify.error);
        }
        results[wbKey] = {
          targetId: targetIds[wbKey],
          backupFileId: wbManifest.backupFileId,
          verified: true,
          sheetCount: postVerify.sheetCount,
          sheets: postVerify.sheets,
        };
      }

      _safeAuditLog('BACKUP_RESTORE_DRILL', initiatedBy, runId, {
        targetWorkbookIds: targetIds,
        verified: true,
        cleanedUp: !!payload.cleanupTargets,
      }, deps);

      return {
        success: true,
        runId: runId,
        restoredAt: env.nowFn().toISOString(),
        cleanedUp: !!payload.cleanupTargets,
        results: results,
      };
    } finally {
      if (payload.cleanupTargets && createdDisposableIds.length > 0 && env.driveApp.getFileById) {
        for (var cl = 0; cl < createdDisposableIds.length; cl++) {
          try {
            env.driveApp.getFileById(createdDisposableIds[cl]).setTrashed(true);
          } catch (clErr) {
            console.warn('[BackupModule] Disposable restore cleanup failed:', clErr && clErr.message ? clErr.message : clErr);
          }
        }
      }
      if (props) {
        try { props.deleteProperty('BACKUP_ACTIVE_RESTORE_RUN_ID'); } catch (e) { console.warn('[BackupModule] Failed to clear active restore property:', e && e.message ? e.message : e); }
      }
    }
  }

  /**
   * Read-only inventory snapshot of Drive documents under DOCUMENT_ROOT_FOLDER_ID (no extra OAuth scopes).
   * Deterministic precedence: opts.documentsRootFolderId -> DOCUMENT_ROOT_FOLDER_ID (canonical) -> DOCUMENTS_ROOT_FOLDER_ID (legacy fallback).
   * Safe and capped to avoid Apps Script execution timeouts. Does not copy, move, or mutate any Drive file.
   */
  function snapshotDriveDocumentsInventory(opts, deps) {
    opts = opts || {};
    var env = _getEnv(deps);
    var props = env.propertiesService ? env.propertiesService.getScriptProperties() : null;
    var explicitId = String(opts.documentsRootFolderId !== undefined && opts.documentsRootFolderId !== null ? opts.documentsRootFolderId : '').trim();
    var singularId = String(props ? (props.getProperty('DOCUMENT_ROOT_FOLDER_ID') || '') : '').trim();
    var pluralId = String(props ? (props.getProperty('DOCUMENTS_ROOT_FOLDER_ID') || '') : '').trim();
    var rootFolderId = explicitId || singularId || pluralId;
    var configSource = explicitId ? 'option' : (singularId ? 'DOCUMENT_ROOT_FOLDER_ID' : (pluralId ? 'DOCUMENTS_ROOT_FOLDER_ID' : 'none'));
    if (!rootFolderId) {
      return {
        included: false,
        reason: 'DOCUMENT_ROOT_FOLDER_ID not configured',
        configSource: 'none',
        fileCount: 0,
        truncated: false,
        files: [],
      };
    }
    if (!/^[A-Za-z0-9_-]{3,}$/.test(rootFolderId)) {
      var fmtErr = new Error('BACKUP_CONFIG_INVALID: Invalid Drive documents root folder configuration (' + configSource + ').');
      fmtErr.code = 'BACKUP_CONFIG_INVALID';
      throw fmtErr;
    }

    var maxFiles = typeof opts.maxFiles === 'number' && opts.maxFiles > 0 ? opts.maxFiles : 2000;
    var rootFolder;
    try {
      rootFolder = env.driveApp.getFolderById(rootFolderId);
      if (!rootFolder) {
        throw new Error('Folder not found');
      }
    } catch (e) {
      var permErr = new Error('BACKUP_STORAGE_OR_PERMISSION_ERROR: Unable to read Drive documents root folder (' + configSource + ').');
      permErr.code = 'BACKUP_STORAGE_OR_PERMISSION_ERROR';
      throw permErr;
    }

    var files = [];
    var totalBytes = 0;
    var truncated = false;
    var stack = [{ folder: rootFolder, path: rootFolder.getName ? rootFolder.getName() : 'root' }];

    while (stack.length > 0 && !truncated) {
      var current = stack.pop();
      var fit = current.folder.getFiles();
      while (fit.hasNext()) {
        if (files.length >= maxFiles) {
          truncated = true;
          break;
        }
        var f = fit.next();
        if (f.isTrashed && f.isTrashed()) continue;
        var sz = f.getSize ? Number(f.getSize()) || 0 : 0;
        totalBytes += sz;
        files.push({
          id: f.getId(),
          name: f.getName ? String(f.getName()) : '',
          mimeType: f.getMimeType ? String(f.getMimeType()) : '',
          sizeBytes: sz,
          updatedAt: f.getLastUpdated ? f.getLastUpdated().toISOString() : '',
          parentPath: current.path,
        });
      }
      if (!truncated && current.folder.getFolders) {
        var subIt = current.folder.getFolders();
        while (subIt.hasNext()) {
          var sub = subIt.next();
          if (sub.isTrashed && sub.isTrashed()) continue;
          stack.push({ folder: sub, path: current.path + '/' + (sub.getName ? sub.getName() : '') });
        }
      }
    }

    return {
      included: true,
      capturedAt: env.nowFn().toISOString(),
      rootFolderId: rootFolderId,
      fileCount: files.length,
      totalBytes: totalBytes,
      truncated: truncated,
      files: files,
    };
  }

  return {
    assertBackupAuthorized: assertBackupAuthorized,
    assertStagingBackupAuthorized: assertStagingBackupAuthorized,
    BACKUP_OWNER_EMAIL: BACKUP_OWNER_EMAIL,
    RETENTION_LIMIT: RETENTION_LIMIT,
    BACKUP_TIMEZONE: BACKUP_TIMEZONE,
    BACKUP_SCHEDULE_HOUR: BACKUP_SCHEDULE_HOUR,
    MANIFEST_SCHEMA: MANIFEST_SCHEMA,
    PRODUCTION_BLOCKLIST: PRODUCTION_BLOCKLIST,
    getConfiguredStagingWorkbooks: getConfiguredStagingWorkbooks,
    verifyBackupFolder: verifyBackupFolder,
    verifyStagingSourceWorkbooks: verifyStagingSourceWorkbooks,
    verifyWorkbookCopy: verifyWorkbookCopy,
    sendFailureNotification: sendFailureNotification,
    listBackupManifests: listBackupManifests,
    pruneVerifiedBackups: pruneVerifiedBackups,
    runFourWorkbookBackup: runFourWorkbookBackup,
    installBackupTrigger: installBackupTrigger,
    restoreFourWorkbooksToIsolatedTargets: restoreFourWorkbooksToIsolatedTargets,
    snapshotDriveDocumentsInventory: snapshotDriveDocumentsInventory,
  };
})();

function scheduledBackupRunner() {
  return BackupModule.runFourWorkbookBackup({
    triggerType: 'scheduled',
    initiatedBy: 'system-scheduler',
  });
}

function installBackupTriggerRunner() {
  var res = BackupModule.installBackupTrigger();
  Logger.log('installBackupTriggerRunner: ' + JSON.stringify(res));
  return res;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = BackupModule;
}
