import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const RC = path.resolve(process.cwd(), '..');

function loadGasFile(relPath: string, globals: Record<string, any> = {}, exportExpr?: string) {
  const src = fs.readFileSync(path.join(RC, relPath), 'utf8');
  const sandbox: Record<string, any> = {
    console: { warn: vi.fn(), error: vi.fn(), log: vi.fn() },
    Date,
    Math,
    JSON,
    String,
    Number,
    Array,
    Object,
    RegExp,
    Error,
    isNaN,
    parseInt,
    parseFloat,
    module: { exports: {} },
    exports: {},
    ...globals,
  };
  vm.createContext(sandbox);
  const code = exportExpr ? `${src}\n;__exported = (${exportExpr});` : src;
  vm.runInContext(code, sandbox, { filename: relPath });
  return exportExpr ? sandbox.__exported : sandbox;
}

function createFakeSheet(headers: string[], initialRows: any[][]) {
  const data = [headers.slice(), ...initialRows.map((r) => r.slice())];
  return {
    _data: data,
    getLastRow: () => data.length,
    getLastColumn: () => (data[0] ? data[0].length : 0),
    getRange: (row: number, col: number, numRows = 1, numCols = 1) => ({
      getValues: () =>
        Array.from({ length: numRows }, (_, rIdx) =>
          Array.from({ length: numCols }, (_, cIdx) => {
            const r = data[row - 1 + rIdx];
            return r ? r[col - 1 + cIdx] : '';
          })
        ),
      setValue: (val: any) => {
        if (!data[row - 1]) data[row - 1] = [];
        data[row - 1][col - 1] = val;
      },
    }),
    deleteRow: (rowNum: number) => {
      data.splice(rowNum - 1, 1);
    },
  };
}

describe('Final Remediation — Option B Advance Accounting Semantics', () => {
  it('preserves VendorFinance D7 payable calculation (advanceAmount + extraAdvance + diesel + halting + bonus)', () => {
    const fin = loadGasFile('appsscript/Finance.js');
    const vf = loadGasFile('appsscript/VendorFinance.js', {
      FinanceUtils: fin.FinanceUtils,
    }, 'VendorFinance');
    const payable = vf.computeVendorPayable({
      advanceAmount: 5000,
      extraAdvance: 1500,
      dieselAmount: 3000,
      haltingAmount: 1000,
      bonus: 500,
    });
    expect(payable.totalPayable).toBe(11000);
    expect(payable.balance).toBe(11000);
  });

  it('preserves Billing.js auto-draft customer deduction wording and adds Option B UI disclosures', () => {
    const billingSrc = fs.readFileSync(path.join(RC, 'appsscript/Billing.js'), 'utf8');
    expect(billingSrc).toContain('Less: Advance Received');

    const enqFormSrc = fs.readFileSync(path.join(RC, 'web/components/enquiry/EnquiryForm.tsx'), 'utf8');
    expect(enqFormSrc).toContain('Option B');
    expect(enqFormSrc).toContain('Advance (Vendor / Bill Draft)');

    const billCreateSrc = fs.readFileSync(path.join(RC, 'web/app/(app)/billing/create/page.tsx'), 'utf8');
    expect(billCreateSrc).toContain('Option B accounting semantics');
  });
});

describe('Final Remediation — users.role Non-Destructive Migration Preparation', () => {
  it('defaults to dry-run, preserves explicit roles, and never assumes admin privileges', () => {
    const sheet = createFakeSheet(
      ['name', 'role', 'id', 'email', 'updatedAt'],
      [
        ['Alice', '', 'USR-001', 'admin@tms.local', ''],
        ['Bob', '', 'USR-002', 'bob@tms.local', ''],
        ['Carol', 'admin', 'USR-003', 'carol@tms.local', ''],
        ['Dave', 'operator', 'USR-004', 'dave@tms.local', ''],
      ]
    );
    const sessionMod = loadGasFile('appsscript/Session.js', {
      SheetRepo: {
        getSheet: () => sheet,
        insertRow: () => ({ id: 'aud-1' }),
        withScriptLock: (_name: string, fn: () => any) => fn(),
      },
    }, 'SessionModule');

    // Without explicit adminUserIds, USR-001 (even with admin@tms.local!) is NOT escalated to admin
    const dryPlan = sessionMod.applyUsersRoleBackfill({});
    expect(dryPlan.dryRun).toBe(true);
    expect(dryPlan.alreadySetCount).toBe(2);
    expect(dryPlan.wouldUpdateCount).toBe(2);
    expect(dryPlan.updates.find((u: any) => u.userId === 'USR-001')?.proposedRole).toBe('operator');
    expect(sheet._data[1][1]).toBe(''); // untouched in dry-run

    // Explicit adminUserIds grants admin only to listed ID and preserves Carol/Dave
    const applied = sessionMod.applyUsersRoleBackfill({
      dryRun: false,
      adminUserIds: ['USR-001'],
      actorUserId: 'USR-ADMIN',
    });
    expect(applied.dryRun).toBe(false);
    expect(applied.updatedCount).toBe(2);
    expect(sheet._data[1][1]).toBe('admin');
    expect(sheet._data[2][1]).toBe('operator');
    expect(sheet._data[3][1]).toBe('admin');
    expect(sheet._data[4][1]).toBe('operator');

    // Consistent second run is idempotent (0 updates)
    const second = sessionMod.applyUsersRoleBackfill({
      dryRun: false,
      adminUserIds: ['USR-001'],
      actorUserId: 'USR-ADMIN',
    });
    expect(second.updatedCount).toBe(0);
    // Conflicting privilege request fails closed
    expect(() =>
      sessionMod.applyUsersRoleBackfill({
        dryRun: false,
        adminUserIds: ['USR-002'],
        actorUserId: 'USR-ADMIN',
      })
    ).toThrow(/VALIDATION_ERROR: Conflicting role assignments/);
    expect(sheet._data[2][1]).toBe('operator');
  });

  it('throws SCHEMA_ERROR when role column is missing', () => {
    const sheet = createFakeSheet(['id', 'email'], [['USR-001', 'a@b.com']]);
    const sessionMod = loadGasFile('appsscript/Session.js', {
      SheetRepo: {
        getSheet: () => sheet,
        withScriptLock: (_n: string, fn: () => any) => fn(),
      },
    }, 'SessionModule');
    expect(() => sessionMod.planUsersRoleBackfill({})).toThrow(/SCHEMA_ERROR/);
  });
});

describe('Final Remediation — Session Pruning & Admin Wiring', () => {
  it('prunes only expired sessions using header-resolved column order and is idempotent', () => {
    const now = Date.now();
    const past = new Date(now - 60_000).toISOString();
    const future = new Date(now + 600_000).toISOString();
    const sheet = createFakeSheet(
      ['userId', 'expiresAt', 'token'],
      [
        ['U1', past, 'T-EXP-1'],
        ['U2', future, 'T-LIVE'],
        ['U3', past, 'T-EXP-2'],
        ['U4', 'not-a-date', 'T-INVALID'],
      ]
    );
    const sessionMod = loadGasFile('appsscript/Session.js', {
      SheetRepo: {
        getSheet: () => sheet,
        withScriptLock: (_n: string, fn: () => any) => fn(),
      },
    }, 'SessionModule');

    const first = sessionMod.pruneExpiredSessions();
    expect(first.prunedCount).toBe(2);
    expect(sheet._data.slice(1).map((r) => r[2])).toEqual(['T-LIVE', 'T-INVALID']);

    const second = sessionMod.pruneExpiredSessions();
    expect(second.prunedCount).toBe(0);
  });

  it('wires sessions.pruneExpired and users.roleBackfill as admin-only in Code.js', () => {
    const codeSrc = fs.readFileSync(path.join(RC, 'appsscript/Code.js'), 'utf8');
    expect(codeSrc).toMatch(/'sessions\.pruneExpired'[\s\S]{0,120}requireRole\(sessionToken, 'admin'\)/);
    expect(codeSrc).toMatch(/'users\.roleBackfill'[\s\S]{0,120}requireRole\(sessionToken, 'admin'\)/);
    expect(codeSrc).toContain('dryRun: true');
  });
});

describe('Final Remediation — Backup Hardening, Drive Inventory & PDF Privacy', () => {
  it('refuses accidental manifest overwrite when runId already exists and classifies permission errors', () => {
    const backup = loadGasFile('appsscript/Backup.js').BackupModule;
    const stagingScriptId = '1UUBQRlwODsmvadCu5aEPBtkh_pwHFZlbNOELl-XGdCJDzU2Af8cIEGKM';
    const propMap: Record<string, string> = {
      BACKUP_FOLDER_ID: 'STG_FOLDER_1',
      SPREADSHEET_ID: 'STG_WB_MASTER',
      DAILY_REPORT_SPREADSHEET_ID: 'STG_WB_DAILY',
      COMPANY_REPORT_SPREADSHEET_ID: 'STG_WB_COMPANY',
      PROCESSED_BILLS_SPREADSHEET_ID: 'STG_WB_BILLS',
      BACKUP_NOTIFICATION_EMAIL: 'ops-alerts@example.com',
    };
    const fakeFolder = {
      getName: () => 'Backups',
      getOwner: () => ({ getEmail: () => 'owner@example.com' }),
      getSharingAccess: () => 'PRIVATE',
      getSharingPermission: () => 'NONE',
      getEditors: () => [],
      getViewers: () => [],
      getFilesByName: (name: string) => ({
        hasNext: () => name === 'TMS_STAGING_MANIFEST_BK-COLLIDE.json',
      }),
      createFile: vi.fn(() => ({ getId: () => 'FAIL_MF_1' })),
    };

    const deps = {
      scriptId: stagingScriptId,
      propertiesService: {
        getScriptProperties: () => ({
          getProperty: (k: string) => propMap[k] || null,
          setProperty: (k: string, v: string) => { propMap[k] = v; },
          deleteProperty: (k: string) => { delete propMap[k]; },
        }),
      },
      lockService: {
        getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }),
      },
      driveApp: {
        getFolderById: () => fakeFolder,
      },
      mailApp: null,
      utilities: { getUuid: () => '12345678-abcd' },
    };

    expect(() =>
      backup.runFourWorkbookBackup({ runId: 'BK-COLLIDE' }, deps)
    ).toThrow(/BACKUP_RUN_ID_EXISTS/);

    // Verify MailApp-unavailable failure notification degrades gracefully
    const notify = backup.sendFailureNotification('Test', 'Body', deps);
    expect(notify.sent).toBe(false);
    expect(notify.error).toContain('MailApp unavailable');

    // Verify Production IDs remain blocked on staging backup guard
    expect(() =>
      backup.assertBackupAuthorized({ folderId: '1PWa8XzQMOoEYzsn5yDcMk92rTHSlGvd9' }, deps)
    ).toThrow(/BACKUP_DISABLED_FOR_THIS_PROJECT/);
  });

  it('snapshots Drive documents inventory read-only with cap/truncation and handles missing config', () => {
    const backup = loadGasFile('appsscript/Backup.js').BackupModule;
    const unconf = backup.snapshotDriveDocumentsInventory({}, {
      propertiesService: { getScriptProperties: () => ({ getProperty: () => null }) },
    });
    expect(unconf.included).toBe(false);

    const makeFile = (id: string, name: string, size: number, trashed = false) => ({
      getId: () => id,
      getName: () => name,
      getMimeType: () => 'application/pdf',
      getSize: () => size,
      getLastUpdated: () => new Date('2026-12-24T00:00:00Z'),
      isTrashed: () => trashed,
    });
    const list = [
      makeFile('F1', 'inv1.pdf', 100),
      makeFile('F2', 'trash.pdf', 999, true),
      makeFile('F3', 'inv2.pdf', 200),
      makeFile('F4', 'inv3.pdf', 300),
    ];
    let idx = 0;
    const inv = backup.snapshotDriveDocumentsInventory(
      { documentsRootFolderId: 'ROOT_1', maxFiles: 2 },
      {
        driveApp: {
          getFolderById: () => ({
            getName: () => 'Docs',
            getFiles: () => ({
              hasNext: () => idx < list.length,
              next: () => list[idx++],
            }),
            getFolders: () => ({ hasNext: () => false }),
          }),
        },
      }
    );
    expect(inv.included).toBe(true);
    expect(inv.fileCount).toBe(2);
    expect(inv.totalBytes).toBe(300);
    expect(inv.truncated).toBe(true);
    expect(inv.files.some((f: any) => f.id === 'F2')).toBe(false);
  });

  it('keeps legacy Apps Script PDF.js generated files PRIVATE / NONE', () => {
    const pdfSrc = fs.readFileSync(path.join(RC, 'appsscript/PDF.js'), 'utf8');
    expect(pdfSrc).toContain('DriveApp.Access.PRIVATE, DriveApp.Permission.NONE');
    expect(pdfSrc).not.toContain('DriveApp.Access.ANYONE_WITH_LINK');
  });

  it('resolves DOCUMENT_ROOT_FOLDER_ID canonically with DOCUMENTS_ROOT_FOLDER_ID fallback and deterministic validation', () => {
    const backup = loadGasFile('appsscript/Backup.js').BackupModule;
    const makeDeps = (propsMap: Record<string, string>, getFolderImpl?: (id: string) => unknown) => {
      const seenIds: string[] = [];
      return {
        seenIds,
        deps: {
          propertiesService: {
            getScriptProperties: () => ({
              getProperty: (k: string) => propsMap[k] ?? null,
            }),
          },
          driveApp: {
            getFolderById: (id: string) => {
              seenIds.push(id);
              if (getFolderImpl) return getFolderImpl(id);
              return {
                getName: () => 'DocsRoot',
                getFiles: () => ({ hasNext: () => false }),
                getFolders: () => ({ hasNext: () => false }),
              };
            },
          },
        },
      };
    };

    // 1. Singular key only (canonical)
    const c1 = makeDeps({ DOCUMENT_ROOT_FOLDER_ID: 'SINGULAR_ROOT_123' });
    const r1 = backup.snapshotDriveDocumentsInventory({}, c1.deps);
    expect(r1.included).toBe(true);
    expect(c1.seenIds).toEqual(['SINGULAR_ROOT_123']);

    // 2. Plural key only (legacy fallback)
    const c2 = makeDeps({ DOCUMENTS_ROOT_FOLDER_ID: 'PLURAL_ROOT_456' });
    const r2 = backup.snapshotDriveDocumentsInventory({}, c2.deps);
    expect(r2.included).toBe(true);
    expect(c2.seenIds).toEqual(['PLURAL_ROOT_456']);

    // 3. Both keys present -> deterministic canonical singular precedence
    const c3 = makeDeps({
      DOCUMENT_ROOT_FOLDER_ID: 'SINGULAR_WINS_1',
      DOCUMENTS_ROOT_FOLDER_ID: 'PLURAL_FALLBACK_2',
    });
    const r3 = backup.snapshotDriveDocumentsInventory({}, c3.deps);
    expect(r3.included).toBe(true);
    expect(c3.seenIds).toEqual(['SINGULAR_WINS_1']);

    // 4. Neither key present -> included: false cleanly
    const c4 = makeDeps({});
    const r4 = backup.snapshotDriveDocumentsInventory({}, c4.deps);
    expect(r4.included).toBe(false);
    expect(r4.reason).toContain('DOCUMENT_ROOT_FOLDER_ID');
    expect(c4.seenIds).toEqual([]);

    // 5. Invalid folder ID format -> fails closed without leaking the raw value
    const c5 = makeDeps({ DOCUMENT_ROOT_FOLDER_ID: 'https://bad/id with spaces' });
    expect(() => backup.snapshotDriveDocumentsInventory({}, c5.deps)).toThrow(/BACKUP_CONFIG_INVALID/);
    try {
      backup.snapshotDriveDocumentsInventory({}, c5.deps);
    } catch (e) {
      expect(String((e as Error).message)).not.toContain('https://bad/id');
    }

    // 6. Drive access failure / null folder -> BACKUP_STORAGE_OR_PERMISSION_ERROR without leaking raw ID or message
    const c6 = makeDeps({ DOCUMENT_ROOT_FOLDER_ID: 'SECRET_FOLDER_999' }, () => {
      throw new Error('denied for SECRET_FOLDER_999');
    });
    try {
      backup.snapshotDriveDocumentsInventory({}, c6.deps);
      throw new Error('expected throw');
    } catch (e) {
      const msg = String((e as Error).message);
      expect(msg).toContain('BACKUP_STORAGE_OR_PERMISSION_ERROR');
      expect(msg).not.toContain('SECRET_FOLDER_999');
    }

    const c6b = makeDeps({ DOCUMENT_ROOT_FOLDER_ID: 'MISSING_FOLDER_999' }, () => null);
    expect(() => backup.snapshotDriveDocumentsInventory({}, c6b.deps)).toThrow(/BACKUP_STORAGE_OR_PERMISSION_ERROR/);
  });

  it('handles notification failure gracefully when MailApp.sendEmail throws without leaking errors', () => {
    const backup = loadGasFile('appsscript/Backup.js').BackupModule;
    const stagingScriptId = '1UUBQRlwODsmvadCu5aEPBtkh_pwHFZlbNOELl-XGdCJDzU2Af8cIEGKM';
    const propMap: Record<string, string> = {
      BACKUP_FOLDER_ID: 'STG_FOLDER_1',
      SPREADSHEET_ID: 'STG_WB_MASTER',
      DAILY_REPORT_SPREADSHEET_ID: 'STG_WB_DAILY',
      COMPANY_REPORT_SPREADSHEET_ID: 'STG_WB_COMPANY',
      PROCESSED_BILLS_SPREADSHEET_ID: 'STG_WB_BILLS',
      BACKUP_NOTIFICATION_EMAIL: 'ops-alerts@example.com',
    };
    const deps = {
      scriptId: stagingScriptId,
      propertiesService: { getScriptProperties: () => ({ getProperty: (k: string) => propMap[k] || null }) },
      mailApp: { sendEmail: () => { throw new Error('missing send_mail scope'); } },
    };
    const res = backup.sendFailureNotification('Subj', { ok: false }, deps);
    expect(res.sent).toBe(false);
    expect(res.error).toContain('missing send_mail scope');
  });
});

describe('Final Remediation — Historical Financial & Orphan Prevention Consistency', () => {
  it('unifies Billing.js listBills onto FinanceUtils.computeBillTotals and keeps deleted payments excluded', () => {
    const billingSrc = fs.readFileSync(path.join(RC, 'appsscript/Billing.js'), 'utf8');
    const listSlice = billingSrc.slice(billingSrc.indexOf('var allPaymentsForList'));
    expect(listSlice).toContain('FinanceUtils.computeBillTotals');
    expect(listSlice).toContain('!p.deletedAt');
    expect(listSlice).toContain('outstandingAmount: ct.outstandingAmount');
  });

  it('fixes /api/vehicles/status to call canonical enquiry.updateMovement and propagate backend errors', async () => {
    const routeSrc = fs.readFileSync(path.join(RC, 'web/app/api/vehicles/status/route.ts'), 'utf8');
    expect(routeSrc).toContain("'enquiry.updateMovement'");
    expect(routeSrc).not.toContain("'enquiries.updateMovement'");
    expect(routeSrc).toContain('getHttpStatusForApiResponse');
    expect(routeSrc).toContain('movRes.success === false');
    expect(routeSrc).toContain('vehRes.success === false');

    // Runtime unit check: propagate failure instead of false 200 success
    vi.resetModules();
    vi.doMock('@/lib/server/session', () => ({ getSessionToken: vi.fn(async () => 'tok-valid') }));
    const callSpy = vi.fn<(action: string, payload?: any, token?: string | null) => Promise<any>>(async (action: string) => {
      if (action === 'enquiry.get') {
        return { success: true, data: { id: 'ENQ-MISSING', movement: { updatedAt: '2026-12-26T00:00:00.000Z' } } };
      }
      if (action === 'enquiry.updateMovement') {
        return { success: false, data: null, message: 'Not found', errors: [{ code: 'NOT_FOUND', message: 'Not found' }] };
      }
      return { success: true, data: { updatedAt: '2026-12-26T00:00:00.000Z' } };
    });
    vi.doMock('@/lib/server/appsScriptClient', async () => {
      const actual = await vi.importActual<typeof import('./appsScriptClient')>('./appsScriptClient');
      return { ...actual, callAppsScript: callSpy };
    });
    const { POST } = await import('@/app/api/vehicles/status/route');
    const req = new Request('http://localhost/api/vehicles/status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vehicleId: 'VEH-1', enquiryId: 'ENQ-MISSING', vehicleNumber: 'TN04AB1234', sentForWork: true }),
    });
    const res = await POST(req as any);
    expect(callSpy).toHaveBeenCalledWith('enquiry.get', { id: 'ENQ-MISSING' }, 'tok-valid');
    expect(callSpy).toHaveBeenCalledWith(
      'enquiry.updateMovement',
      expect.objectContaining({
        id: 'ENQ-MISSING',
        movement: expect.objectContaining({ expectedUpdatedAt: '2026-12-26T00:00:00.000Z' }),
      }),
      'tok-valid'
    );
    expect(res.status).toBe(400); // getHttpStatusForApiResponse defaults unmapped codes (incl. NOT_FOUND) to 400
    const body = await res.json();
    expect(body.success).toBe(false);

    // Runtime happy-path check: resolves and forwards expectedUpdatedAt to BOTH enquiry.updateMovement & vehicles.update
    callSpy.mockClear();
    callSpy.mockImplementation(async (action: string) => {
      if (action === 'enquiry.get') return { success: true, data: { id: 'ENQ-1', movement: { updatedAt: '2026-12-26T01:00:00.000Z' } } };
      if (action === 'vehicles.get') return { success: true, data: { id: 'VEH-1', updatedAt: '2026-12-26T02:00:00.000Z' } };
      return { success: true, data: {} };
    });
    const okReq = new Request('http://localhost/api/vehicles/status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vehicleId: 'VEH-1', enquiryId: 'ENQ-1', vehicleNumber: 'TN04AB1234', sentForWork: true }),
    });
    const okRes = await POST(okReq as any);
    expect(okRes.status).toBe(200);
    expect(callSpy).toHaveBeenCalledWith(
      'enquiry.updateMovement',
      expect.objectContaining({ id: 'ENQ-1', movement: expect.objectContaining({ expectedUpdatedAt: '2026-12-26T01:00:00.000Z' }) }),
      'tok-valid'
    );
    expect(callSpy).toHaveBeenCalledWith(
      'vehicles.update',
      expect.objectContaining({ id: 'VEH-1', patch: expect.objectContaining({ expectedUpdatedAt: '2026-12-26T02:00:00.000Z' }) }),
      'tok-valid'
    );
    vi.doUnmock('@/lib/server/appsScriptClient');
    vi.doUnmock('@/lib/server/session');
  });

  it('accepts Daily Report enquiryId-only POST /api/vehicles/status and propagates 409 on movement OCC conflict', async () => {
    vi.resetModules();
    vi.doMock('@/lib/server/session', () => ({ getSessionToken: vi.fn(async () => 'tok-valid') }));
    const callSpy = vi.fn<(action: string, payload?: any, token?: string | null) => Promise<any>>(async (action: string) => {
      if (action === 'enquiry.get') {
        return { success: true, data: { id: 'ENQ-DAILY-1', movement: { updatedAt: '2026-12-27T01:00:00.000Z' } } };
      }
      if (action === 'enquiry.updateMovement') {
        return { success: true, data: { movementStatus: 'IN_TRANSIT' } };
      }
      return { success: true, data: {} };
    });
    vi.doMock('@/lib/server/appsScriptClient', async () => {
      const actual = await vi.importActual<typeof import('./appsScriptClient')>('./appsScriptClient');
      return { ...actual, callAppsScript: callSpy };
    });

    const { POST } = await import('@/app/api/vehicles/status/route');
    const dailyReq = new Request('http://localhost/api/vehicles/status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vehicleNumber: 'TN04AB1234', sentForWork: true, enquiryId: 'ENQ-DAILY-1' }),
    });
    const dailyRes = await POST(dailyReq as any);
    expect(dailyRes.status).toBe(200);
    expect(callSpy).toHaveBeenCalledWith(
      'enquiry.updateMovement',
      expect.objectContaining({
        id: 'ENQ-DAILY-1',
        movement: { movementStatus: 'IN_TRANSIT', expectedUpdatedAt: '2026-12-27T01:00:00.000Z' },
      }),
      'tok-valid'
    );

    // Confirm PATCH /api/enquiries/[id]/movement returns 409 on CONCURRENCY_CONFLICT instead of 400
    callSpy.mockReset();
    callSpy.mockResolvedValue({
      success: false,
      data: null,
      message: 'Concurrency conflict',
      errors: [{ code: 'CONCURRENCY_CONFLICT', message: 'Record modified by another user' }],
    });
    const { PATCH } = await import('@/app/api/enquiries/[id]/movement/route');
    const conflictReq = new Request('http://localhost/api/enquiries/ENQ-DAILY-1/movement', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ movementStatus: 'MOVED', expectedUpdatedAt: '2020-01-01T00:00:00.000Z' }),
    });
    const conflictRes = await PATCH(conflictReq as any, { params: Promise.resolve({ id: 'ENQ-DAILY-1' }) });
    expect(conflictRes.status).toBe(409);

    vi.doUnmock('@/lib/server/appsScriptClient');
    vi.doUnmock('@/lib/server/session');
  });

  it('prevents false-success UI updates and rolls back localStorage on /api/vehicles/status failure', () => {
    const toggleSrc = fs.readFileSync(path.join(RC, 'web/components/common/VehicleStatusToggle.tsx'), 'utf8');
    expect(toggleSrc).toContain('const ok = await syncedToggle(nextState);');
    expect(toggleSrc).toContain('if (!ok)');
    expect(toggleSrc).toContain('message.error(');

    const syncSrc = fs.readFileSync(path.join(RC, 'web/lib/utils/vehicleStatusSync.ts'), 'utf8');
    expect(syncSrc).toContain('rollbackLocal()');
    expect(syncSrc).toContain('res.data.success === false');

    for (const rel of [
      'web/app/(app)/enquiries/page.tsx',
      'web/app/(app)/operations/pending/page.tsx',
      'web/app/(app)/reports/daily/page.tsx',
    ]) {
      const src = fs.readFileSync(path.join(RC, rel), 'utf8');
      expect(src).toContain('expectedUpdatedAt');
      // Zero swallowed mutation catches
      expect(src).not.toMatch(/axios\.(patch|put|post|delete)\([\s\S]{0,200}\.catch\(\(\) => null\)/);
    }
  });

  it('clarifies Daily Report draft vs processed bill labels, removes Vendor Report zero flash, and enables CSP Report-Only', () => {
    const dailySrc = fs.readFileSync(path.join(RC, 'web/app/(app)/reports/daily/page.tsx'), 'utf8');
    expect(dailySrc).toContain('Total Bills');
    expect(dailySrc).toContain('Total Billing (Incl. Drafts)');
    expect(dailySrc).toContain('processed ·');
    expect(dailySrc).not.toContain('>Bills Processed</span>');

    const vendorSrc = fs.readFileSync(path.join(RC, 'web/app/(app)/reports/vendor/page.tsx'), 'utf8');
    expect(vendorSrc).toContain('useState(true)');
    expect(vendorSrc).toContain('reportError');
    expect(vendorSrc).toContain('Unable to load vendor report totals');
    expect(vendorSrc).toContain('loading={reportLoading || (!grandTotals && !reportError)}');
    expect(vendorSrc).toContain("grandTotals ? formatCurrencyINR(grandTotals.totalAmount) : '—'");

    const nextCfg = fs.readFileSync(path.join(RC, 'web/next.config.mjs'), 'utf8');
    expect(nextCfg).toContain('Content-Security-Policy-Report-Only');
  });
});


describe('Final Defect Closure — DEF-20261227-01/02/03/05 & TC-BILL-03 Guards', () => {
  it('applies responsive clamp padding to Daily Report KPI cards (DEF-20261227-01)', () => {
    const src = fs.readFileSync(path.join(RC, 'web/app/(app)/reports/daily/page.tsx'), 'utf8');
    expect(src).toContain('xl={4}');
    expect(src).toContain("clamp(14px, 1.15vw, 19px)");
    expect(src).toContain("whiteSpace: 'nowrap'");
  });

  it('uses vertical wrapping layout and forwards expectedUpdatedAt in StageStepper (DEF-20261227-02)', () => {
    const src = fs.readFileSync(path.join(RC, 'web/components/enquiry/StageStepper.tsx'), 'utf8');
    expect(src).toContain('labelPlacement="vertical"');
    expect(src).toContain("overflowWrap: 'break-word'");
    expect(src).toContain('expectedUpdatedAt: enquiry.updatedAt');
  });

  it('wraps Operational Expenses Breakdown heading cleanly on mobile Dashboard (DEF-20261227-03)', () => {
    const src = fs.readFileSync(path.join(RC, 'web/app/(app)/dashboard/page.tsx'), 'utf8');
    expect(src).toContain('Operational Expenses Breakdown (Loading vs General)');
    expect(src).toContain('wrap size={6}');
    expect(src).toContain("flexWrap: 'wrap'");
  });

  it('standardizes timeout (504) and backend (502) statuses and removes unsafe stage fallback write (DEF-20261227-05)', () => {
    const clientSrc = fs.readFileSync(path.join(RC, 'web/lib/server/appsScriptClient.ts'), 'utf8');
    expect(clientSrc).toContain("APPS_SCRIPT_TIMEOUT");
    expect(clientSrc).toContain('return 504;');
    expect(clientSrc).toContain('return 502;');

    const loginSrc = fs.readFileSync(path.join(RC, 'web/app/api/auth/login/route.ts'), 'utf8');
    expect(loginSrc).toContain('getHttpStatusForApiResponse(result)');

    const stageSrc = fs.readFileSync(path.join(RC, 'web/app/api/enquiries/[id]/stage/route.ts'), 'utf8');
    expect(stageSrc).toContain('expectedUpdatedAt: body.expectedUpdatedAt');
    expect(stageSrc).not.toContain("callAppsScript(\n        'enquiry.update'");
    expect(stageSrc).not.toContain("'enquiry.update'");
  });

  it('guards Create Bill Save Draft and Process Bill against double submissions (TC-BILL-03)', () => {
    const createSrc = fs.readFileSync(path.join(RC, 'web/app/(app)/billing/create/page.tsx'), 'utf8');
    const guards = createSrc.match(/if \(submitting\) return;/g) || [];
    expect(guards.length).toBeGreaterThanOrEqual(2);
  });
});


describe('DEF-20261227-07 — deleteDraft soft-deletes linked bill_items', () => {
  it('soft-deletes active bill_items for the deleted draft bill without affecting other bills', () => {
    const bills = [{ id: 'BIL-DRAFT-1', status: 'DRAFT', deletedAt: '' }];
    const items = [
      { id: 'BIT-1', billId: 'BIL-DRAFT-1', enquiryId: 'ENQ-1', deletedAt: '' },
      { id: 'BIT-2', billId: 'BIL-DRAFT-1', enquiryId: 'ENQ-2', deletedAt: '' },
      { id: 'BIT-3', billId: 'BIL-OTHER', enquiryId: 'ENQ-3', deletedAt: '' },
    ];
    const enquiries = [
      { id: 'ENQ-1', stage: 'BILLING', billId: 'BIL-DRAFT-1' },
      { id: 'ENQ-2', stage: 'BILLING', billId: 'BIL-DRAFT-1' },
    ];
    const updates: Array<{ sheet: string; id: string; patch: any }> = [];
    const repo = {
      getAllRows: (s: string) => (s === 'bills' ? bills : s === 'bill_items' ? items : s === 'enquiries' ? enquiries : []),
      getRowById: (s: string, id: string) => (s === 'bills' ? bills.find((b) => b.id === id) || null : null),
      updateRow: (s: string, id: string, patch: any) => {
        updates.push({ sheet: s, id, patch });
        const target = repo.getAllRows(s).find((r: any) => r.id === id);
        if (target) Object.assign(target, patch);
      },
    };
    const billingMod = loadGasFile('appsscript/Billing.js', {
      SheetRepoModule: repo,
      AuditModule: { writeAuditLog: vi.fn() },
      TrashbinModule: { recordDeletion: vi.fn() },
      FinanceUtils: {},
    }, 'BillingModule');

    const res = billingMod.deleteDraft('BIL-DRAFT-1');
    expect(res.success).toBe(true);
    expect(items[0].deletedAt).not.toBe('');
    expect(items[1].deletedAt).not.toBe('');
    expect(items[2].deletedAt).toBe(''); // unrelated bill untouched!
    expect(enquiries[0].stage).toBe('COMPLETED');
    expect(enquiries[0].billId).toBe('');
    expect(enquiries[1].stage).toBe('COMPLETED');
    expect(enquiries[1].billId).toBe('');
  });

  it('Enquiry.delete ignores orphan bill_items from soft-deleted or trashed DRAFT bills while protecting active/PROCESSED bills', () => {
    const enqSrc = fs.readFileSync(path.join(RC, 'appsscript/Enquiry.js'), 'utf8');
    expect(enqSrc).toContain('allBillsById[bid]');
    expect(enqSrc).toContain("SheetRepo.getAllRows('billing-trashbin', true)");
    expect(enqSrc).toContain("String(parentBill.status || '').toUpperCase() === 'DRAFT' && Boolean(parentBill.deletedAt)");
    expect(enqSrc).toContain("trashedBill && String(trashedBill.status || '').toUpperCase() === 'DRAFT'");
  });
});

describe('DEF-20261227-08 — MasterData strips idempotencyKey before strict schema validation', () => {
  it('strips idempotencyKey in both MasterData.create and MasterData.update', () => {
    const src = fs.readFileSync(path.join(RC, 'appsscript/MasterData.js'), 'utf8');
    const matches = src.match(/delete (data|patch)\.idempotencyKey;/g) || [];
    expect(matches).toEqual(['delete data.idempotencyKey;', 'delete patch.idempotencyKey;']);
  });
});
