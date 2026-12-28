/**
 * Binary Google Drive Document Backup & Isolated Restore Module (DriveBackup.js)
 *
 * Unlike BackupModule.snapshotDriveDocumentsInventory() (metadata only), this module:
 * - Recursively copies actual binary file contents while preserving subfolder hierarchy.
 * - Preserves filenames (disambiguating duplicate names safely), MIME types, original file IDs,
 *   backup file IDs, file sizes, and updatedAt timestamps.
 * - Computes SHA-256 digests on BOTH source and copied blobs and verifies hash + size equality.
 * - Never overwrites existing backup snapshots and never deletes/modifies original files.
 * - Isolates permission errors and per-file failures into the audit manifest (`partial` / `failed`).
 * - Restores ONLY into a separate isolated target folder (refuses restoring into source root).
 * - Blocks Production document folder writes unless explicitly authorized in a Production runtime.
 */

var DriveBackupModule = (function () {
  var PRODUCTION_DOCS_ROOT_ID = '1go1ztg4vQiLz2JpzVJVajMnfBCyizxBi';
  var PRODUCTION_SCRIPT_ID = '1loTjhVuqP4DFJrChavoZWzfGj57sjZRneDGuzeLMBwo7BItcHV2bcBLs';
  var STAGING_SCRIPT_ID = '1UUBQRlwODsmvadCu5aEPBtkh_pwHFZlbNOELl-XGdCJDzU2Af8cIEGKM';
  var MANIFEST_SCHEMA = 'tms-drive-binary-backup-v1';
  var SUPPORTED_MIME_TYPES = {
    'application/pdf': true,
    'image/png': true,
    'image/jpeg': true,
    'image/webp': true,
    'image/gif': true,
    'text/plain': true,
    'text/csv': true,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': true,
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': true,
  };
  var DEFAULT_MAX_FILES = 500;
  var DEFAULT_MAX_FILE_BYTES = 50 * 1024 * 1024; // 50 MB per-file safety cap inside Apps Script

  function _getEnv(deps) {
    deps = deps || {};
    return {
      driveApp: deps.driveApp || (typeof DriveApp !== 'undefined' ? DriveApp : null),
      utilities: deps.utilities || (typeof Utilities !== 'undefined' ? Utilities : null),
      scriptApp: deps.scriptApp || (typeof ScriptApp !== 'undefined' ? ScriptApp : null),
      nowFn: deps.nowFn || function () { return new Date(); },
      sha256Fn: deps.sha256Fn || null,
    };
  }

  function _bytesToHex(byteArray) {
    var hex = '';
    for (var i = 0; i < byteArray.length; i++) {
      var b = byteArray[i] < 0 ? byteArray[i] + 256 : byteArray[i];
      hex += (b < 16 ? '0' : '') + b.toString(16);
    }
    return hex;
  }

  function _computeSha256(blob, env) {
    if (env.sha256Fn) {
      return String(env.sha256Fn(blob));
    }
    if (!env.utilities || !env.utilities.computeDigest || !env.utilities.DigestAlgorithm) {
      throw new Error('SHA256_UNAVAILABLE: Utilities.computeDigest is unavailable in this runtime.');
    }
    var bytes = blob.getBytes();
    var digest = env.utilities.computeDigest(env.utilities.DigestAlgorithm.SHA_256, bytes);
    return _bytesToHex(digest);
  }

  function _assertFolderAuthorized(sourceRootId, targetParentId, opts, env) {
    opts = opts || {};
    var runningScriptId = opts.runningScriptId
      ? String(opts.runningScriptId).trim()
      : (env.scriptApp && env.scriptApp.getScriptId ? String(env.scriptApp.getScriptId() || '').trim() : '');

    if (!sourceRootId || !String(sourceRootId).trim()) {
      throw new Error('DRIVE_BACKUP_CONFIG_INVALID: sourceRootId is required.');
    }
    if (!targetParentId || !String(targetParentId).trim()) {
      throw new Error('DRIVE_BACKUP_CONFIG_INVALID: targetParentId is required.');
    }
    if (String(sourceRootId).trim() === String(targetParentId).trim()) {
      throw new Error('DRIVE_BACKUP_CONFIG_INVALID: targetParentId cannot equal sourceRootId.');
    }
    if (String(sourceRootId).trim() === PRODUCTION_DOCS_ROOT_ID) {
      if (runningScriptId !== PRODUCTION_SCRIPT_ID || !opts.allowProductionRead) {
        throw new Error('DRIVE_BACKUP_PROD_BLOCKED: Production document root requires verified Production runtime and explicit allowProductionRead=true.');
      }
    }
    if (String(targetParentId).trim() === PRODUCTION_DOCS_ROOT_ID) {
      throw new Error('DRIVE_BACKUP_PROD_BLOCKED: Refusing to write backup output into Production document root.');
    }
    if (runningScriptId && runningScriptId !== STAGING_SCRIPT_ID && runningScriptId !== PRODUCTION_SCRIPT_ID) {
      throw new Error('DRIVE_BACKUP_UNAUTHORIZED_PROJECT: Running script is not verified Staging or Production.');
    }
  }

  function _disambiguateName(rawName, usedNamesMap) {
    var name = String(rawName || 'untitled').trim() || 'untitled';
    if (!usedNamesMap[name]) {
      usedNamesMap[name] = 1;
      return name;
    }
    var count = usedNamesMap[name]++;
    var dotIdx = name.lastIndexOf('.');
    if (dotIdx > 0) {
      return name.slice(0, dotIdx) + '__dup' + count + name.slice(dotIdx);
    }
    return name + '__dup' + count;
  }

  function _formatRunId(now) {
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    return (
      'DRVBKP-' +
      now.getUTCFullYear() +
      pad(now.getUTCMonth() + 1) +
      pad(now.getUTCDate()) +
      '-' +
      pad(now.getUTCHours()) +
      pad(now.getUTCMinutes()) +
      pad(now.getUTCSeconds()) +
      '-' +
      Math.floor(Math.random() * 9000 + 1000)
    );
  }

  function _ensureSubfolder(parentFolder, folderName, folderCache, relPath) {
    if (folderCache[relPath]) return folderCache[relPath];
    var sub = parentFolder.createFolder(folderName);
    folderCache[relPath] = sub;
    return sub;
  }

  /**
   * Executes a full binary Drive backup into a brand-new unique subfolder under targetParentId.
   * Never overwrites existing backups and never deletes/modifies original files.
   */
  function runBinaryDriveBackup(opts, deps) {
    opts = opts || {};
    var env = _getEnv(deps);
    if (!env.driveApp) {
      throw new Error('DRIVE_BACKUP_UNAVAILABLE: DriveApp is unavailable.');
    }
    var sourceRootId = String(opts.sourceRootId || '').trim();
    var targetParentId = String(opts.targetParentId || '').trim();
    _assertFolderAuthorized(sourceRootId, targetParentId, opts, env);

    var maxFiles = typeof opts.maxFiles === 'number' && opts.maxFiles > 0 ? opts.maxFiles : DEFAULT_MAX_FILES;
    var maxFileBytes = typeof opts.maxFileBytes === 'number' && opts.maxFileBytes > 0 ? opts.maxFileBytes : DEFAULT_MAX_FILE_BYTES;
    var now = env.nowFn();
    var runId = String(opts.runId || _formatRunId(now));

    var sourceRoot = env.driveApp.getFolderById(sourceRootId);
    var targetParent = env.driveApp.getFolderById(targetParentId);
    // Guarantee non-overwrite unique snapshot folder
    var snapshotFolderName = runId + '_' + String(sourceRoot.getName ? sourceRoot.getName() : 'documents');
    var snapshotFolder = targetParent.createFolder(snapshotFolderName);

    var folderCache = { '': snapshotFolder };
    var manifestFiles = [];
    var failures = [];
    var skipped = [];
    var totalBytes = 0;
    var truncated = false;

    var stack = [{ folder: sourceRoot, relPath: '' }];
    while (stack.length > 0 && !truncated) {
      var current = stack.pop();
      var usedNamesInFolder = {};

      var filesIt = current.folder.getFiles();
      while (filesIt.hasNext()) {
        if (manifestFiles.length + failures.length >= maxFiles) {
          truncated = true;
          break;
        }
        var f = filesIt.next();
        if (f.isTrashed && f.isTrashed()) continue;

        var origId = f.getId ? String(f.getId()) : '';
        var origName = f.getName ? String(f.getName()) : 'untitled';
        var mimeType = f.getMimeType ? String(f.getMimeType() || '') : '';
        var sizeBytes = f.getSize ? Number(f.getSize() || 0) : 0;
        var updatedAt = f.getLastUpdated ? f.getLastUpdated().toISOString() : '';

        if (!opts.includeAllMimeTypes && mimeType && !SUPPORTED_MIME_TYPES[mimeType]) {
          skipped.push({
            originalFileId: origId,
            fileName: origName,
            mimeType: mimeType,
            relativePath: current.relPath,
            reason: 'UNSUPPORTED_MIME_TYPE',
          });
          continue;
        }
        if (sizeBytes > maxFileBytes) {
          failures.push({
            originalFileId: origId,
            fileName: origName,
            mimeType: mimeType,
            relativePath: current.relPath,
            error: 'FILE_EXCEEDS_MAX_BYTES: ' + sizeBytes + ' > ' + maxFileBytes,
          });
          continue;
        }

        try {
          var backupName = _disambiguateName(origName, usedNamesInFolder);
          var destFolder = folderCache[current.relPath];
          var origBlob = f.getBlob();
          var origSha = _computeSha256(origBlob, env);

          var copiedFile = f.makeCopy(backupName, destFolder);
          var copiedBlob = copiedFile.getBlob();
          var copiedSha = _computeSha256(copiedBlob, env);
          var copiedSize = copiedFile.getSize ? Number(copiedFile.getSize() || 0) : 0;
          var afterUpdatedAt = f.getLastUpdated ? f.getLastUpdated().toISOString() : updatedAt;

          var sourceChanged = Boolean(updatedAt && afterUpdatedAt && updatedAt !== afterUpdatedAt);
          var hashMatched = Boolean(origSha && copiedSha && origSha === copiedSha);
          var sizeMatched = copiedSize === sizeBytes;
          if (!hashMatched || !sizeMatched || sourceChanged) {
            failures.push({
              originalFileId: origId,
              backupFileId: copiedFile.getId ? String(copiedFile.getId()) : '',
              fileName: origName,
              backupFileName: backupName,
              relativePath: current.relPath,
              expectedSha256: origSha,
              actualSha256: copiedSha,
              expectedBytes: sizeBytes,
              actualBytes: copiedSize,
              error: sourceChanged
                ? 'SOURCE_MODIFIED_DURING_BACKUP'
                : !hashMatched
                  ? 'SHA256_MISMATCH'
                  : 'SIZE_MISMATCH',
            });
            continue;
          }

          totalBytes += sizeBytes;
          manifestFiles.push({
            originalFileId: origId,
            backupFileId: copiedFile.getId ? String(copiedFile.getId()) : '',
            originalName: origName,
            backupName: backupName,
            relativePath: current.relPath,
            mimeType: mimeType,
            sizeBytes: sizeBytes,
            updatedAt: updatedAt,
            sha256: origSha,
            verified: true,
          });
        } catch (err) {
          failures.push({
            originalFileId: origId,
            fileName: origName,
            mimeType: mimeType,
            relativePath: current.relPath,
            error: err && err.message ? String(err.message) : String(err),
          });
        }
      }

      if (!truncated && current.folder.getFolders) {
        var subIt = current.folder.getFolders();
        while (subIt.hasNext()) {
          var sub = subIt.next();
          if (sub.isTrashed && sub.isTrashed()) continue;
          var subName = sub.getName ? String(sub.getName()) : 'subfolder';
          var subRel = current.relPath ? current.relPath + '/' + subName : subName;
          var parentDest = folderCache[current.relPath];
          _ensureSubfolder(parentDest, subName, folderCache, subRel);
          stack.push({ folder: sub, relPath: subRel });
        }
      }
    }

    var status = failures.length === 0 && !truncated
      ? 'VERIFIED'
      : manifestFiles.length > 0
        ? 'PARTIAL'
        : 'FAILED';

    var manifest = {
      schema: MANIFEST_SCHEMA,
      runId: runId,
      status: status,
      capturedAt: now.toISOString(),
      sourceRootId: sourceRootId,
      targetParentId: targetParentId,
      snapshotFolderId: snapshotFolder.getId ? String(snapshotFolder.getId()) : '',
      snapshotFolderName: snapshotFolderName,
      fileCount: manifestFiles.length,
      failedCount: failures.length,
      skippedCount: skipped.length,
      totalBytes: totalBytes,
      truncated: truncated,
      files: manifestFiles,
      failures: failures,
      skipped: skipped,
    };

    var manifestFile = snapshotFolder.createFile(
      runId + '_manifest.json',
      JSON.stringify(manifest, null, 2),
      'application/json'
    );
    manifest.manifestFileId = manifestFile.getId ? String(manifestFile.getId()) : '';
    return manifest;
  }

  /**
   * Restores a verified binary Drive backup manifest into a separate isolated target folder.
   * Refuses restoring into the original sourceRootId or into the Production document root.
   */
  function restoreDriveDocumentsToIsolatedFolder(manifest, isolatedTargetFolderId, opts, deps) {
    opts = opts || {};
    var env = _getEnv(deps);
    if (!env.driveApp) throw new Error('DRIVE_BACKUP_UNAVAILABLE: DriveApp is unavailable.');
    if (!manifest || manifest.schema !== MANIFEST_SCHEMA || !Array.isArray(manifest.files)) {
      throw new Error('DRIVE_RESTORE_INVALID_MANIFEST: Invalid or unsupported backup manifest.');
    }
    var targetId = String(isolatedTargetFolderId || '').trim();
    if (!targetId) throw new Error('DRIVE_RESTORE_INVALID_TARGET: isolatedTargetFolderId is required.');
    if (targetId === String(manifest.sourceRootId || '').trim()) {
      throw new Error('DRIVE_RESTORE_UNSAFE_TARGET: Refusing to restore over the original source root folder.');
    }
    if (targetId === PRODUCTION_DOCS_ROOT_ID) {
      throw new Error('DRIVE_RESTORE_UNSAFE_TARGET: Refusing to restore into the Production document root.');
    }

    var targetRoot = env.driveApp.getFolderById(targetId);
    var restoreFolderName = 'RESTORE_' + manifest.runId + '_' + env.nowFn().getTime();
    var restoreRoot = targetRoot.createFolder(restoreFolderName);
    var folderCache = { '': restoreRoot };

    var restored = [];
    var failures = [];

    for (var i = 0; i < manifest.files.length; i++) {
      var entry = manifest.files[i];
      try {
        var destFolder = folderCache[entry.relativePath || ''];
        if (!destFolder && entry.relativePath) {
          var parts = String(entry.relativePath).split('/');
          var acc = '';
          var parent = restoreRoot;
          for (var p = 0; p < parts.length; p++) {
            acc = acc ? acc + '/' + parts[p] : parts[p];
            parent = _ensureSubfolder(parent, parts[p], folderCache, acc);
          }
          destFolder = parent;
        }
        var backupFile = env.driveApp.getFileById(entry.backupFileId);
        var backupBlob = backupFile.getBlob();
        var backupSha = _computeSha256(backupBlob, env);
        if (entry.sha256 && backupSha !== entry.sha256) {
          throw new Error('RESTORE_SOURCE_SHA256_MISMATCH');
        }
        var restoredFile = backupFile.makeCopy(entry.originalName, destFolder);
        var restoredSha = _computeSha256(restoredFile.getBlob(), env);
        if (entry.sha256 && restoredSha !== entry.sha256) {
          throw new Error('RESTORE_COPY_SHA256_MISMATCH');
        }
        restored.push({
          originalFileId: entry.originalFileId,
          restoredFileId: restoredFile.getId ? String(restoredFile.getId()) : '',
          originalName: entry.originalName,
          relativePath: entry.relativePath || '',
          sha256: restoredSha,
          verified: true,
        });
      } catch (err) {
        failures.push({
          backupFileId: entry.backupFileId,
          originalName: entry.originalName,
          error: err && err.message ? String(err.message) : String(err),
        });
      }
    }

    return {
      status: failures.length === 0 ? 'VERIFIED' : restored.length > 0 ? 'PARTIAL' : 'FAILED',
      restoreRootId: restoreRoot.getId ? String(restoreRoot.getId()) : '',
      restoreFolderName: restoreFolderName,
      restoredCount: restored.length,
      failedCount: failures.length,
      restored: restored,
      failures: failures,
    };
  }

  var DRIVE_BACKUP_TIMEZONE = 'Asia/Kolkata';
  var DRIVE_BACKUP_SCHEDULE_HOUR = 3; // Staggered 03:00-04:00 IST after Sheets backup (02:00-03:00 IST)

  /**
   * Installs or deduplicates a single daily time-driven trigger for scheduledDriveBackupRunner().
   * Uses the existing script.scriptapp scope (zero new OAuth scopes required).
   */
  function installDriveBackupTrigger(deps) {
    var env = _getEnv(deps);
    if (!env.scriptApp || typeof env.scriptApp.getProjectTriggers !== 'function') {
      throw new Error('DRIVE_TRIGGER_UNAVAILABLE: ScriptApp trigger API is unavailable.');
    }
    var existing = env.scriptApp.getProjectTriggers();
    var matching = [];
    for (var i = 0; i < existing.length; i++) {
      if (existing[i].getHandlerFunction() === 'scheduledDriveBackupRunner') {
        matching.push(existing[i]);
      }
    }
    var removedDuplicates = 0;
    while (matching.length > 1) {
      env.scriptApp.deleteTrigger(matching.pop());
      removedDuplicates++;
    }
    var created = false;
    if (matching.length === 0) {
      env.scriptApp.newTrigger('scheduledDriveBackupRunner')
        .timeBased()
        .everyDays(1)
        .atHour(DRIVE_BACKUP_SCHEDULE_HOUR)
        .inTimezone(DRIVE_BACKUP_TIMEZONE)
        .create();
      created = true;
    }
    return {
      installed: true,
      handlerFunction: 'scheduledDriveBackupRunner',
      timezone: DRIVE_BACKUP_TIMEZONE,
      atHour: DRIVE_BACKUP_SCHEDULE_HOUR,
      created: created,
      alreadyExisted: matching.length === 1 && !created,
      removedDuplicates: removedDuplicates,
      triggerCount: 1,
    };
  }

  /**
   * Scheduled runner entrypoint for daily copy-only binary Drive backup.
   * Reads source & destination IDs from Script Properties and refuses cross-environment writes.
   */
  function runScheduledDriveBackup(deps) {
    var env = _getEnv(deps);
    var props = (deps && deps.propertiesService)
      ? deps.propertiesService.getScriptProperties()
      : (typeof PropertiesService !== 'undefined' ? PropertiesService.getScriptProperties() : null);
    if (!props) throw new Error('DRIVE_BACKUP_CONFIG_INVALID: Script Properties unavailable.');
    var sourceRootId = String(props.getProperty('DOCUMENT_ROOT_FOLDER_ID') || '').trim();
    var targetParentId = String(props.getProperty('BACKUP_FOLDER_ID') || '').trim();
    if (!sourceRootId || !targetParentId) {
      throw new Error('DRIVE_BACKUP_CONFIG_INVALID: Missing DOCUMENT_ROOT_FOLDER_ID or BACKUP_FOLDER_ID.');
    }
    var runningScriptId = (deps && deps.scriptId !== undefined)
      ? String(deps.scriptId || '').trim()
      : (env.scriptApp && typeof env.scriptApp.getScriptId === 'function' ? String(env.scriptApp.getScriptId() || '').trim() : '');
    var allowProd = runningScriptId === PRODUCTION_SCRIPT_ID;
    var lock = (deps && deps.lockService)
      ? deps.lockService.getScriptLock()
      : (typeof LockService !== 'undefined' ? LockService.getScriptLock() : null);
    if (lock && !lock.tryLock(5000)) {
      return { status: 'SKIPPED_LOCK_BUSY', runId: '', fileCount: 0, failedCount: 0 };
    }
    try {
      return runBinaryDriveBackup({
        sourceRootId: sourceRootId,
        targetParentId: targetParentId,
        runningScriptId: runningScriptId,
        allowProductionRead: allowProd,
      }, deps);
    } finally {
      if (lock) {
        try { lock.releaseLock(); } catch (e) { /* ignore lock release warning */ }
      }
    }
  }

  return {
    MANIFEST_SCHEMA: MANIFEST_SCHEMA,
    PRODUCTION_DOCS_ROOT_ID: PRODUCTION_DOCS_ROOT_ID,
    SUPPORTED_MIME_TYPES: SUPPORTED_MIME_TYPES,
    DRIVE_BACKUP_SCHEDULE_HOUR: DRIVE_BACKUP_SCHEDULE_HOUR,
    DRIVE_BACKUP_TIMEZONE: DRIVE_BACKUP_TIMEZONE,
    runBinaryDriveBackup: runBinaryDriveBackup,
    restoreDriveDocumentsToIsolatedFolder: restoreDriveDocumentsToIsolatedFolder,
    installDriveBackupTrigger: installDriveBackupTrigger,
    runScheduledDriveBackup: runScheduledDriveBackup,
  };
})();

function scheduledDriveBackupRunner() {
  return DriveBackupModule.runScheduledDriveBackup();
}

function installDriveBackupTriggerRunner() {
  return DriveBackupModule.installDriveBackupTrigger();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = DriveBackupModule;
}
