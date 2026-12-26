import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { describe, it, expect, vi } from 'vitest';

const SESSION_JS = fs.readFileSync(path.resolve(__dirname, '../../../appsscript/Session.js'), 'utf8');

function makeSheet(headers: string[], dataRows: unknown[][]) {
  const grid = [headers.slice(), ...dataRows.map((r) => r.slice())];
  const writes: Array<{ row: number; col: number; val: unknown }> = [];
  return {
    getLastRow: () => grid.length,
    getLastColumn: () => grid.reduce((m, r) => Math.max(m, r.length), 0),
    getRange: (r: number, c: number, nr = 1, nc = 1) => ({
      getValues: () => {
        const out: unknown[][] = [];
        for (let i = 0; i < nr; i++) {
          const row: unknown[] = [];
          for (let j = 0; j < nc; j++) {
            row.push(grid[r - 1 + i]?.[c - 1 + j] ?? '');
          }
          out.push(row);
        }
        return out;
      },
      setValue: (val: unknown) => {
        while (grid.length < r) grid.push([]);
        grid[r - 1][c - 1] = val;
        writes.push({ row: r, col: c, val });
      },
    }),
    _grid: grid,
    _writes: writes,
  };
}

function loadSession(
  usersHeaders: string[],
  usersRows: unknown[][],
  opts: {
    onAuditInsert?: (sheetName: string, record: Record<string, unknown>) => void;
    omitInsertRow?: boolean;
  } = {}
) {
  const usersSheet = makeSheet(usersHeaders, usersRows);
  const auditLogs: Array<Record<string, unknown>> = [];
  const lockCalls: string[] = [];

  const toObjects = () =>
    usersSheet._grid.slice(1).map((r) => {
      const o: Record<string, unknown> = {};
      usersSheet._grid[0].forEach((h, i) => {
        o[String(h)] = r[i] ?? '';
      });
      return o;
    });

  const sessions = [
    { token: 'tok-u1', userId: 'USR-001', expiresAt: '2099-01-01T00:00:00.000Z' },
    { token: 'tok-u2', userId: 'USR-002', expiresAt: '2099-01-01T00:00:00.000Z' },
    { token: 'tok-u3', userId: 'USR-003', expiresAt: '2099-01-01T00:00:00.000Z' },
  ];

  const sheetRepo: Record<string, unknown> = {
    getSheet: (name: string) => {
      if (name === 'users') return usersSheet;
      throw new Error('Unexpected sheet ' + name);
    },
    getAllRows: (name: string) => {
      if (name === 'sessions') return sessions.map((s) => ({ ...s }));
      if (name === 'users') return toObjects();
      return [];
    },
    getRowById: (name: string, id: string) => {
      if (name === 'users') return toObjects().find((u) => u.id === id) || null;
      return null;
    },
    updateRow: () => {},
    withScriptLock: (name: string, fn: () => unknown) => {
      lockCalls.push(name);
      return fn();
    },
  };

  if (!opts.omitInsertRow) {
    let seq = 0;
    sheetRepo.insertRow = (sheetName: string, record: Record<string, unknown>) => {
      if (opts.onAuditInsert) opts.onAuditInsert(sheetName, record);
      auditLogs.push({ ...record });
      return { ...record, id: record.id || `aud-${++seq}` };
    };
  }

  let uuidSeq = 0;
  const sandbox: Record<string, unknown> = {
    console: { warn: () => {}, log: () => {}, error: () => {} },
    Date,
    String,
    Array,
    Object,
    Error,
    JSON,
    isNaN,
    Utilities: { getUuid: () => `uuid-${++uuidSeq}` },
    SheetRepo: sheetRepo,
    module: { exports: {} },
  };
  vm.createContext(sandbox);
  vm.runInContext(SESSION_JS + '\nmodule.exports = SessionModule;', sandbox);
  return {
    mod: (sandbox.module as { exports: any }).exports,
    sheet: usersSheet,
    auditLogs,
    lockCalls,
  };
}

const CANON_HEADERS = ['id', 'name', 'email', 'passwordHash', 'salt', 'createdAt', 'updatedAt', 'role'];
const SYNTHETIC_ROWS = () => [
  ['USR-T1', 'Test One', 't1@example.test', 'hash-t1', 'salt-t1', '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z', ''],
  ['USR-T2', 'Test Two', 't2@example.test', 'hash-t2', 'salt-t2', '2026-01-01T00:00:00Z', '2026-01-03T00:00:00Z', ''],
  ['USR-T3', 'Test Three', 't3@example.test', 'hash-t3', 'salt-t3', '2026-01-01T00:00:00Z', '2026-01-04T00:00:00Z', ''],
];

describe('OBS-SCHEMA-USERS-ROLE-01 & REL-05 hardened role backfill safety', () => {
  it('legacy 7-col schema: resolves USR-001 as admin via fallback, USR-002/003 as operator, refuses backfill', () => {
    const { mod } = loadSession(
      ['id', 'name', 'email', 'passwordHash', 'salt', 'createdAt', 'updatedAt'],
      [
        ['USR-001', 'Admin', 'admin@tms.local', 'h1', 's1', 't0', 't0'],
        ['USR-002', 'Staff', 'staff@tms.local', 'h2', 's2', 't0', 't0'],
        ['USR-003', 'Accounts', 'accounts@tms.local', 'h3', 's3', 't0', 't0'],
      ]
    );

    expect(mod.requireSession('tok-u1').role).toBe('admin');
    expect(mod.requireSession('tok-u2').role).toBe('operator');
    expect(mod.requireSession('tok-u3').role).toBe('operator');
    expect(() => mod.requireRole('tok-u2', 'admin')).toThrow(/Forbidden/);
    expect(() => mod.planUsersRoleBackfill({})).toThrow(/SCHEMA_ERROR: Missing "role" column/);
  });

  it('defaults to dry-run with zero writes, least privilege operator on empty adminUserIds, and preserves blank rows', () => {
    const { mod, sheet, auditLogs, lockCalls } = loadSession(CANON_HEADERS, [
      ...SYNTHETIC_ROWS(),
      ['', '', '', '', '', '', '', ''],
    ]);

    const dry = mod.applyUsersRoleBackfill({});
    expect(dry.dryRun).toBe(true);
    expect(dry.updateUpdatedAt).toBe(false);
    expect(dry.totalUsers).toBe(3);
    expect(dry.alreadySetCount).toBe(0);
    expect(dry.wouldUpdateCount).toBe(3);
    expect(dry.updates.every((u: any) => u.proposedRole === 'operator')).toBe(true);
    expect(sheet._writes).toHaveLength(0);
    expect(auditLogs).toHaveLength(0);
    expect(lockCalls).toHaveLength(0);
  });

  it('rejects unknown, duplicate, blank, and non-array adminUserIds fail-closed', () => {
    const { mod, sheet } = loadSession(CANON_HEADERS, SYNTHETIC_ROWS());
    expect(() => mod.planUsersRoleBackfill({ adminUserIds: ['USR-NOPE'] })).toThrow(/VALIDATION_ERROR: Unknown user IDs/);
    expect(() => mod.planUsersRoleBackfill({ adminUserIds: ['USR-T1', 'USR-T1'] })).toThrow(/VALIDATION_ERROR: Duplicate adminUserIds/);
    expect(() => mod.planUsersRoleBackfill({ adminUserIds: ['  '] })).toThrow(/VALIDATION_ERROR: Invalid or blank/);
    expect(() => mod.planUsersRoleBackfill({ adminUserIds: [123] })).toThrow(/VALIDATION_ERROR: Invalid or blank/);
    expect(() => mod.planUsersRoleBackfill({ adminUserIds: 'USR-T1' })).toThrow(/VALIDATION_ERROR: adminUserIds must be an array/);
    expect(sheet._writes).toHaveLength(0);
  });

  it('rejects duplicate user IDs inside the users sheet', () => {
    const { mod } = loadSession(CANON_HEADERS, [
      ['USR-T1', 'One', 'a@test', 'h1', 's1', 't0', 't0', ''],
      ['USR-T1', 'Dup', 'b@test', 'h2', 's2', 't0', 't0', ''],
    ]);
    expect(() => mod.planUsersRoleBackfill({ adminUserIds: ['USR-T1'] })).toThrow(/VALIDATION_ERROR: Duplicate user IDs/);
  });

  it('rejects conflicting assignments against existing non-blank roles and roleAssignments map', () => {
    const rows = SYNTHETIC_ROWS();
    rows[1][7] = 'operator';
    const { mod, sheet } = loadSession(CANON_HEADERS, rows);

    expect(() => mod.planUsersRoleBackfill({ adminUserIds: ['USR-T2'] })).toThrow(/VALIDATION_ERROR: Conflicting role assignments/);
    expect(() =>
      mod.planUsersRoleBackfill({
        adminUserIds: ['USR-T1'],
        roleAssignments: { 'USR-T1': 'operator' },
      })
    ).toThrow(/VALIDATION_ERROR: Conflicting role assignments/);
    expect(() =>
      mod.planUsersRoleBackfill({
        roleAssignments: { 'USR-T3': 'superadmin' },
      })
    ).toThrow(/VALIDATION_ERROR: Conflicting role assignments/);
    expect(sheet._writes).toHaveLength(0);
  });

  it('rejects dryRun:false execution without explicit actorUserId (unauthorized)', () => {
    const { mod, sheet, auditLogs } = loadSession(CANON_HEADERS, SYNTHETIC_ROWS());
    expect(() => mod.applyUsersRoleBackfill({ dryRun: false, adminUserIds: ['USR-T1'] })).toThrow(/UNAUTHORIZED: Explicit actorUserId/);
    expect(() => mod.applyUsersRoleBackfill({ dryRun: false, adminUserIds: ['USR-T1'], actorUserId: '   ' })).toThrow(/UNAUTHORIZED: Explicit actorUserId/);
    expect(sheet._writes).toHaveLength(0);
    expect(auditLogs).toHaveLength(0);
  });

  it('applies strict Column H-only writes, preserves A:G (incl. updatedAt), uses ScriptLock, writes non-sensitive audit logs, and is idempotent', () => {
    const { mod, sheet, auditLogs, lockCalls } = loadSession(CANON_HEADERS, SYNTHETIC_ROWS());

    const res = mod.applyUsersRoleBackfill({
      dryRun: false,
      adminUserIds: ['USR-T1'],
      actorUserId: 'USR-ACTOR',
    });

    expect(lockCalls).toEqual(['applyUsersRoleBackfill']);
    expect(res.dryRun).toBe(false);
    expect(res.updateUpdatedAt).toBe(false);
    expect(res.updatedCount).toBe(3);
    expect(res.auditCount).toBe(3);

    // Every single cell write touched ONLY column 8 (H)!
    expect(sheet._writes.length).toBe(3);
    expect(sheet._writes.every((w) => w.col === 8)).toBe(true);

    // Roles assigned strictly by explicit list + least-privilege default
    expect(sheet._grid[1][7]).toBe('admin');
    expect(sheet._grid[2][7]).toBe('operator');
    expect(sheet._grid[3][7]).toBe('operator');

    // A:G completely unchanged including updatedAt (col index 6)!
    expect(sheet._grid[1].slice(0, 7)).toEqual(['USR-T1', 'Test One', 't1@example.test', 'hash-t1', 'salt-t1', '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z']);
    expect(sheet._grid[2][6]).toBe('2026-01-03T00:00:00Z');
    expect(sheet._grid[3][6]).toBe('2026-01-04T00:00:00Z');

    // Non-sensitive audit logs recorded for each user
    expect(auditLogs).toHaveLength(3);
    for (const log of auditLogs) {
      expect(log.entity).toBe('users');
      expect(log.action).toBe('ROLE_BACKFILL');
      expect(log.userId).toBe('USR-ACTOR');
      const serialized = JSON.stringify(log);
      expect(serialized).not.toContain('hash-t');
      expect(serialized).not.toContain('salt-t');
      expect(serialized).not.toContain('@example.test');
      expect(serialized).not.toContain('Test One');
    }

    // Consistent re-run is strictly idempotent: 0 writes, 0 new audit logs
    const second = mod.applyUsersRoleBackfill({
      dryRun: false,
      adminUserIds: ['USR-T1'],
      actorUserId: 'USR-ACTOR',
    });
    expect(second.updatedCount).toBe(0);
    expect(second.auditCount).toBe(0);
    expect(sheet._writes.length).toBe(3);
    expect(auditLogs).toHaveLength(3);
  });

  it('reverts the written cell and throws AUDIT_LOG_FAILED when audit insertion fails', () => {
    const onAuditInsert = vi.fn(() => {
      throw new Error('AUDIT_SHEET_UNAVAILABLE');
    });
    const { mod, sheet } = loadSession(CANON_HEADERS, SYNTHETIC_ROWS(), { onAuditInsert });

    let caught: any = null;
    try {
      mod.applyUsersRoleBackfill({
        dryRun: false,
        adminUserIds: ['USR-T1'],
        actorUserId: 'USR-ACTOR',
      });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeTruthy();
    expect(String(caught.message)).toContain('AUDIT_LOG_FAILED');
    expect(caught.details.targetUserId).toBe('USR-T1');
    expect(caught.details.attemptedRole).toBe('admin');
    expect(caught.details.reverted).toBe(true);
    // Role cell reverted back to blank — no silent un-audited assignment!
    expect(sheet._grid[1][7]).toBe('');
    expect(sheet._grid[2][7]).toBe('');
    expect(sheet._grid[3][7]).toBe('');
  });

  it('fails closed when SheetRepo.insertRow is unavailable', () => {
    const { mod, sheet } = loadSession(CANON_HEADERS, SYNTHETIC_ROWS(), { omitInsertRow: true });
    expect(() =>
      mod.applyUsersRoleBackfill({
        dryRun: false,
        adminUserIds: ['USR-T1'],
        actorUserId: 'USR-ACTOR',
      })
    ).toThrow(/AUDIT_LOG_UNAVAILABLE/);
    expect(sheet._writes).toHaveLength(0);
  });

  it('enforces admin RBAC and derives actorUserId from authenticated session in Code.js', () => {
    const codeSrc = fs.readFileSync(path.resolve(__dirname, '../../../appsscript/Code.js'), 'utf8');
    expect(codeSrc).toMatch(/'users\.roleBackfill'[\s\S]{0,220}var session = SessionModule\.requireRole\(sessionToken, 'admin'\)/);
    expect(codeSrc).toMatch(/actorUserId:\s*session\.userId/);
  });

  it('normalizes trimmed roleAssignments keys, rejects array roleAssignments, and blocks prototype keys', () => {
    const { mod } = loadSession(CANON_HEADERS, SYNTHETIC_ROWS());
    const plan = mod.planUsersRoleBackfill({ roleAssignments: { ' USR-T1 ': 'admin' } });
    expect(plan.updates.find((u: any) => u.userId === 'USR-T1')?.proposedRole).toBe('admin');
    expect(plan.updates.find((u: any) => u.userId === 'USR-T1')?.source).toBe('explicit-roleAssignments');
    expect(() => mod.planUsersRoleBackfill({ roleAssignments: ['USR-T1'] })).toThrow(/VALIDATION_ERROR: roleAssignments must be a plain object/);
    expect(() => mod.planUsersRoleBackfill({ roleAssignments: { toString: 'admin' } })).toThrow(/VALIDATION_ERROR: Unknown user IDs/);
  });
});
