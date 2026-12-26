/**
 * Transport & Logistics Management System (TMS)
 * Session Validation & Lifecycle Module
 */

/**
 * Validates that an incoming sessionToken exists in the sessions sheet and is unexpired.
 * Throws an Error with code UNAUTHORIZED if invalid.
 * Updates lastActiveAt for active sessions.
 *
 * @param {string} sessionToken - The opaque session token
 * @returns {object} The validated session object
 */
function requireSession(sessionToken) {
  if (!sessionToken || typeof sessionToken !== 'string' || sessionToken.trim() === '') {
    const err = new Error('Authentication required: No session token provided.');
    err.code = 'UNAUTHORIZED';
    throw err;
  }

  const allSessions = SheetRepo.getAllRows('sessions', true);
  const session = allSessions.find((s) => s.token === sessionToken);

  if (!session) {
    const err = new Error('Session invalid: Session not found.');
    err.code = 'UNAUTHORIZED';
    throw err;
  }

  const now = new Date();
  const expiresAt = new Date(session.expiresAt);

  if (isNaN(expiresAt.getTime()) || now > expiresAt) {
    // Delete expired session
    try {
      deleteSessionByToken(sessionToken);
    } catch (e) {
      // Ignore cleanup error
    }
    const err = new Error('Session expired: Please log in again.');
    err.code = 'UNAUTHORIZED';
    throw err;
  }

  // Update lastActiveAt periodically (e.g. if older than 5 minutes)
  try {
    const lastActive = session.lastActiveAt ? new Date(session.lastActiveAt) : new Date(0);
    if (now.getTime() - lastActive.getTime() > 5 * 60 * 1000) {
      SheetRepo.updateRow('sessions', sessionToken, { lastActiveAt: now.toISOString() });
    }
  } catch (e) {
    // Non-critical, continue
  }

  // Populate session.role if not already resolved
  if (!session.role) {
    try {
      const user = SheetRepo.getRowById('users', session.userId);
      if (user) {
        if (user.role) {
          session.role = String(user.role).trim().toLowerCase();
        } else if (user.email === 'admin@tms.local' || user.id === 'USR-001') {
          // Legacy fallback until users.role column is populated across existing rows (F-25)
          console.warn('[SessionModule] Legacy admin fallback used for user ' + user.id + ' (populate users.role column).');
          session.role = 'admin';
        } else {
          session.role = 'operator';
        }
      }
    } catch (uErr) {
      // Non-critical fallback
    }
  }

  return session;
}

/**
 * Removes a session row by token.
 */
function deleteSessionByToken(token) {
  return SheetRepo.withScriptLock('deleteSessionByToken', function () {
    const sheet = SheetRepo.getSheet('sessions');
    const lastRow = sheet.getLastRow();
    const lastCol = sheet.getLastColumn();
    if (lastRow < 2 || lastCol < 1) return false;

    const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h || '').trim(); });
    const tokenColIdx = headers.indexOf('token');
    if (tokenColIdx === -1) {
      throw new Error('SCHEMA_ERROR: Missing "token" column in sessions sheet.');
    }

    const data = sheet.getRange(1, tokenColIdx + 1, lastRow, 1).getValues();
    for (let r = 1; r < data.length; r++) {
      if (String(data[r][0]) === String(token)) {
        sheet.deleteRow(r + 1);
        return true;
      }
    }
    return false;
  });
}

/**
 * Removes all sessions for a specific userId (e.g. on password change).
 */
function deleteAllSessionsForUser(userId) {
  return SheetRepo.withScriptLock('deleteAllSessionsForUser', function () {
    const sheet = SheetRepo.getSheet('sessions');
    const lastRow = sheet.getLastRow();
    const lastCol = sheet.getLastColumn();
    if (lastRow < 2 || lastCol < 1) return 0;

    const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h || '').trim(); });
    const userIdColIdx = headers.indexOf('userId');
    if (userIdColIdx === -1) {
      throw new Error('SCHEMA_ERROR: Missing "userId" column in sessions sheet.');
    }

    const data = sheet.getRange(1, userIdColIdx + 1, lastRow, 1).getValues();
    let deletedCount = 0;

    // Loop backwards to preserve row indices during deletion
    for (let r = data.length - 1; r >= 1; r--) {
      if (String(data[r][0]) === String(userId)) {
        sheet.deleteRow(r + 1);
        deletedCount++;
      }
    }
    return deletedCount;
  });
}

/**
 * Validates that an incoming sessionToken exists, is unexpired, and has the required role.
 * Throws an Error with code FORBIDDEN if role does not match.
 *
 * @param {string} sessionToken - The opaque session token
 * @param {string} requiredRole - e.g. 'admin'
 * @returns {object} The validated session object
 */
function requireRole(sessionToken, requiredRole) {
  const session = requireSession(sessionToken);
  if (session.role !== requiredRole && session.role !== 'admin') {
    const err = new Error('Forbidden: Insufficient privileges. Required role: ' + requiredRole);
    err.code = 'FORBIDDEN';
    throw err;
  }
  return session;
}

/**
 * Deletes expired sessions using header-resolved expiresAt column (safe under column reorder).
 */
function pruneExpiredSessions() {
  return SheetRepo.withScriptLock('pruneExpiredSessions', function () {
    const sheet = SheetRepo.getSheet('sessions');
    const lastRow = sheet.getLastRow();
    const lastCol = sheet.getLastColumn();
    if (lastRow < 2 || lastCol < 1) return { prunedCount: 0 };

    const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h || '').trim(); });
    const expColIdx = headers.indexOf('expiresAt');
    if (expColIdx === -1) {
      throw new Error('SCHEMA_ERROR: Missing "expiresAt" column in sessions sheet.');
    }

    const nowMs = new Date().getTime();
    const data = sheet.getRange(1, expColIdx + 1, lastRow, 1).getValues();
    let prunedCount = 0;

    for (let r = data.length - 1; r >= 1; r--) {
      const expMs = new Date(data[r][0]).getTime();
      if (!isNaN(expMs) && nowMs > expMs) {
        sheet.deleteRow(r + 1);
        prunedCount++;
      }
    }
    return { prunedCount: prunedCount };
  });
}

/**
 * Plans an idempotent, non-destructive users.role backfill (read-only).
 * Never assumes admin privileges from email/id patterns: admins must be passed explicitly
 * via options.adminUserIds. Validates all supplied IDs (rejects blank, non-string, duplicate,
 * unknown IDs, duplicate sheet user IDs, and conflicting role assignments).
 * Existing non-blank roles are always preserved untouched.
 */
function planUsersRoleBackfill(options) {
  options = options || {};

  if (options.adminUserIds !== undefined && !Array.isArray(options.adminUserIds)) {
    const err = new Error('VALIDATION_ERROR: adminUserIds must be an array of user IDs.');
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  const adminIdsRaw = Array.isArray(options.adminUserIds) ? options.adminUserIds : [];
  const adminIdSet = {};
  const duplicateAdminIds = [];
  const invalidAdminEntries = [];

  for (let a = 0; a < adminIdsRaw.length; a++) {
    const raw = adminIdsRaw[a];
    if (typeof raw !== 'string') {
      invalidAdminEntries.push(String(raw));
      continue;
    }
    const cleaned = raw.trim();
    if (!cleaned) {
      invalidAdminEntries.push('(blank)');
      continue;
    }
    if (adminIdSet[cleaned]) {
      if (duplicateAdminIds.indexOf(cleaned) === -1) duplicateAdminIds.push(cleaned);
      continue;
    }
    adminIdSet[cleaned] = true;
  }

  if (invalidAdminEntries.length > 0) {
    const err = new Error('VALIDATION_ERROR: Invalid or blank adminUserIds entries: ' + invalidAdminEntries.join(', '));
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  if (duplicateAdminIds.length > 0) {
    const err = new Error('VALIDATION_ERROR: Duplicate adminUserIds supplied: ' + duplicateAdminIds.join(', '));
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  const sheet = SheetRepo.getSheet('users');
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) {
    const requestedAdmins = Object.keys(adminIdSet);
    if (requestedAdmins.length > 0) {
      const err = new Error('VALIDATION_ERROR: Unknown adminUserIds (no user rows found): ' + requestedAdmins.join(', '));
      err.code = 'VALIDATION_ERROR';
      throw err;
    }
    return {
      dryRun: true,
      updateUpdatedAt: options.updateUpdatedAt === true,
      totalUsers: 0,
      alreadySetCount: 0,
      wouldUpdateCount: 0,
      unknownAdminIds: [],
      duplicateAdminIds: [],
      duplicateUserIds: [],
      conflictingAssignments: [],
      updates: [],
      idempotent: true,
      note: 'No user rows found.',
    };
  }

  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) {
    return String(h || '').trim();
  });
  const idColIdx = headers.indexOf('id');
  const roleColIdx = headers.indexOf('role');
  if (idColIdx === -1) {
    throw new Error('SCHEMA_ERROR: Missing "id" column in users sheet.');
  }
  if (roleColIdx === -1) {
    throw new Error('SCHEMA_ERROR: Missing "role" column in users sheet. Add header via Setup before backfill.');
  }

  const rows = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();
  const seenSheetIds = {};
  const duplicateUserIds = [];
  const existingRoleById = {};
  const allUserRows = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const uid = String(row[idColIdx] || '').trim();
    if (!uid) continue;
    if (seenSheetIds[uid]) {
      if (duplicateUserIds.indexOf(uid) === -1) duplicateUserIds.push(uid);
    }
    seenSheetIds[uid] = true;
    const currentRole = String(row[roleColIdx] || '').trim().toLowerCase();
    existingRoleById[uid] = currentRole;
    allUserRows.push({ rowNumber: i + 2, userId: uid, currentRole: currentRole });
  }

  if (duplicateUserIds.length > 0) {
    const err = new Error('VALIDATION_ERROR: Duplicate user IDs detected in users sheet: ' + duplicateUserIds.join(', '));
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  // Validate every supplied adminUserId exists and does not conflict with an existing non-blank role
  const unknownAdminIds = [];
  const conflictingAssignments = [];
  const requestedAdminList = Object.keys(adminIdSet);

  for (let k = 0; k < requestedAdminList.length; k++) {
    const aid = requestedAdminList[k];
    if (!seenSheetIds[aid]) {
      unknownAdminIds.push(aid);
    } else if (existingRoleById[aid] && existingRoleById[aid] !== 'admin') {
      conflictingAssignments.push({
        userId: aid,
        existingRole: existingRoleById[aid],
        requestedRole: 'admin',
      });
    }
  }

  // Optional explicit roleAssignments map conflict check (never silently override)
  const normalizedRoleMap = {};
  const explicitRoleMap = (options.roleAssignments !== undefined && options.roleAssignments !== null)
    ? options.roleAssignments
    : null;
  if (explicitRoleMap !== null && (typeof explicitRoleMap !== 'object' || Array.isArray(explicitRoleMap))) {
    const err = new Error('VALIDATION_ERROR: roleAssignments must be a plain object mapping userId to role.');
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  if (explicitRoleMap) {
    const mapKeys = Object.keys(explicitRoleMap);
    for (let m = 0; m < mapKeys.length; m++) {
      const mid = String(mapKeys[m] || '').trim();
      const mRole = String(explicitRoleMap[mapKeys[m]] || '').trim().toLowerCase();
      if (!mid || !Object.prototype.hasOwnProperty.call(seenSheetIds, mid)) {
        if (unknownAdminIds.indexOf(mid || '(blank)') === -1) unknownAdminIds.push(mid || '(blank)');
      } else if (Object.prototype.hasOwnProperty.call(normalizedRoleMap, mid)) {
        conflictingAssignments.push({ userId: mid, existingRole: normalizedRoleMap[mid], requestedRole: mRole });
      } else if (mRole !== 'admin' && mRole !== 'operator') {
        conflictingAssignments.push({ userId: mid, existingRole: existingRoleById[mid] || '', requestedRole: mRole || '(blank)' });
      } else if (Object.prototype.hasOwnProperty.call(adminIdSet, mid) && mRole !== 'admin') {
        conflictingAssignments.push({ userId: mid, existingRole: 'adminUserIds', requestedRole: mRole });
      } else if (existingRoleById[mid] && existingRoleById[mid] !== mRole) {
        conflictingAssignments.push({ userId: mid, existingRole: existingRoleById[mid], requestedRole: mRole });
      } else {
        normalizedRoleMap[mid] = mRole;
      }
    }
  }

  if (unknownAdminIds.length > 0) {
    const err = new Error('VALIDATION_ERROR: Unknown user IDs supplied: ' + unknownAdminIds.join(', '));
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  if (conflictingAssignments.length > 0) {
    const err = new Error('VALIDATION_ERROR: Conflicting role assignments detected: ' + JSON.stringify(conflictingAssignments));
    err.code = 'VALIDATION_ERROR';
    throw err;
  }

  let alreadySetCount = 0;
  const updates = [];

  for (let r = 0; r < allUserRows.length; r++) {
    const item = allUserRows[r];
    if (item.currentRole) {
      alreadySetCount++;
      continue;
    }
    const hasExplicit = Object.prototype.hasOwnProperty.call(normalizedRoleMap, item.userId);
    const targetRole = hasExplicit
      ? normalizedRoleMap[item.userId]
      : (Object.prototype.hasOwnProperty.call(adminIdSet, item.userId) ? 'admin' : 'operator');
    updates.push({
      rowNumber: item.rowNumber,
      userId: item.userId,
      previousRole: '',
      proposedRole: targetRole,
      source: hasExplicit
        ? 'explicit-roleAssignments'
        : (Object.prototype.hasOwnProperty.call(adminIdSet, item.userId) ? 'explicit-adminUserIds' : 'default-least-privilege-operator'),
    });
  }

  return {
    dryRun: true,
    updateUpdatedAt: options.updateUpdatedAt === true,
    totalUsers: alreadySetCount + updates.length,
    alreadySetCount: alreadySetCount,
    wouldUpdateCount: updates.length,
    unknownAdminIds: [],
    duplicateAdminIds: [],
    duplicateUserIds: [],
    conflictingAssignments: [],
    updates: updates,
    idempotent: true,
  };
}

/**
 * Executes or previews an idempotent, non-destructive users.role backfill.
 * - Defaults to dryRun: true. Only writes when options.dryRun === false explicitly.
 * - Requires a non-empty options.actorUserId when executing writes (fail closed).
 * - Strict Column H-only write by default: Column G (updatedAt) is untouched unless
 *   options.updateUpdatedAt === true is explicitly passed.
 * - Records a non-sensitive audit_logs entry per updated user directly via SheetRepo.insertRow;
 *   if audit insertion fails, best-effort reverts the written cell and throws AUDIT_LOG_FAILED.
 * - Never overwrites an existing non-blank role and never guesses admin privileges.
 */
function applyUsersRoleBackfill(options) {
  options = options || {};
  const dryRun = options.dryRun !== false;
  if (dryRun) {
    return planUsersRoleBackfill(options);
  }

  const actorUserId = typeof options.actorUserId === 'string' ? options.actorUserId.trim() : '';
  if (!actorUserId) {
    const err = new Error('UNAUTHORIZED: Explicit actorUserId is required to execute users.role backfill.');
    err.code = 'UNAUTHORIZED';
    throw err;
  }

  const updateUpdatedAt = options.updateUpdatedAt === true;

  return SheetRepo.withScriptLock('applyUsersRoleBackfill', function () {
    const plan = planUsersRoleBackfill(options);
    if (plan.updates.length === 0) {
      return {
        dryRun: false,
        updateUpdatedAt: updateUpdatedAt,
        totalUsers: plan.totalUsers,
        alreadySetCount: plan.alreadySetCount,
        updatedCount: 0,
        auditCount: 0,
        updates: [],
      };
    }

    if (typeof SheetRepo.insertRow !== 'function') {
      const err = new Error('AUDIT_LOG_UNAVAILABLE: SheetRepo.insertRow is required for audited role backfill.');
      err.code = 'AUDIT_LOG_UNAVAILABLE';
      throw err;
    }

    const sheet = SheetRepo.getSheet('users');
    const lastCol = sheet.getLastColumn();
    const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) {
      return String(h || '').trim();
    });
    const roleColIdx = headers.indexOf('role');
    const updatedAtColIdx = headers.indexOf('updatedAt');
    const nowIso = new Date().toISOString();
    let auditCount = 0;

    for (let i = 0; i < plan.updates.length; i++) {
      const u = plan.updates[i];
      const roleCell = sheet.getRange(u.rowNumber, roleColIdx + 1);
      const prevUpdatedAt = (updateUpdatedAt && updatedAtColIdx !== -1)
        ? sheet.getRange(u.rowNumber, updatedAtColIdx + 1).getValues()[0][0]
        : null;

      roleCell.setValue(u.proposedRole);
      if (updateUpdatedAt && updatedAtColIdx !== -1) {
        sheet.getRange(u.rowNumber, updatedAtColIdx + 1).setValue(nowIso);
      }

      try {
        SheetRepo.insertRow('audit_logs', {
          id: (typeof Utilities !== 'undefined' && Utilities.getUuid) ? Utilities.getUuid() : ('role-bf-' + nowIso + '-' + u.userId),
          timestamp: nowIso,
          entity: 'users',
          entityId: u.userId,
          action: 'ROLE_BACKFILL',
          oldValue: JSON.stringify({ role: '' }),
          newValue: JSON.stringify({
            role: u.proposedRole,
            source: u.source,
            updateUpdatedAt: updateUpdatedAt,
            outcome: 'SUCCESS',
          }),
          userId: actorUserId,
          location: 'Backend Role Backfill',
          ipAddress: 'internal',
        });
        auditCount++;
      } catch (auditErr) {
        let reverted = false;
        try {
          roleCell.setValue('');
          if (updateUpdatedAt && updatedAtColIdx !== -1) {
            sheet.getRange(u.rowNumber, updatedAtColIdx + 1).setValue(prevUpdatedAt);
          }
          reverted = true;
        } catch (revErr) {
          reverted = false;
        }
        const err = new Error(
          'AUDIT_LOG_FAILED: Audit write failed for ' + u.userId +
          ' (attemptedRole=' + u.proposedRole + ', reverted=' + reverted + '): ' +
          (auditErr && auditErr.message ? auditErr.message : String(auditErr))
        );
        err.code = 'AUDIT_LOG_FAILED';
        err.details = {
          targetUserId: u.userId,
          previousRole: '',
          attemptedRole: u.proposedRole,
          reverted: reverted,
          completedBeforeFailure: i,
        };
        throw err;
      }
    }

    return {
      dryRun: false,
      updateUpdatedAt: updateUpdatedAt,
      totalUsers: plan.totalUsers,
      alreadySetCount: plan.alreadySetCount,
      updatedCount: plan.updates.length,
      auditCount: auditCount,
      updates: plan.updates,
    };
  });
}

const SessionModule = {
  requireSession: requireSession,
  requireRole: requireRole,
  deleteSessionByToken: deleteSessionByToken,
  deleteAllSessionsForUser: deleteAllSessionsForUser,
  pruneExpiredSessions: pruneExpiredSessions,
  planUsersRoleBackfill: planUsersRoleBackfill,
  applyUsersRoleBackfill: applyUsersRoleBackfill,
};

