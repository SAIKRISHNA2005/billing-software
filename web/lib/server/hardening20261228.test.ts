import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
  assertNotProductionForSyntheticWrite,
  isSyntheticPayload,
  PRODUCTION_MASTER_DB_ID,
  PRODUCTION_SCRIPT_ID,
  PRODUCTION_FRONTEND_HOST,
} from './envGuard';

const REPO_ROOT = path.resolve(process.cwd(), '..');

describe('2026-12-28 Security & Personal-Account Dependency Hardening', () => {
  it('removes hardcoded personal Gmail fallback from appsscript/Backup.js and defaults Staging email to empty', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'appsscript/Backup.js'), 'utf8');
    expect(src).not.toMatch(/@gmail\.com/i);

    const sandbox: Record<string, any> = {
      console: { warn: () => {}, error: () => {}, log: () => {} },
      Date, Math, JSON, String, Number, Array, Object, RegExp, Error, isNaN, parseInt, parseFloat,
      module: { exports: {} }, exports: {},
    };
    vm.createContext(sandbox);
    vm.runInContext(src, sandbox, { filename: 'appsscript/Backup.js' });
    const BackupModule = sandbox.BackupModule;

    expect(BackupModule.BACKUP_OWNER_EMAIL).toBe('');

    const propMap: Record<string, string> = {
      BACKUP_FOLDER_ID: 'STG_FOLDER_TEST',
      SPREADSHEET_ID: 'STG_MASTER_TEST',
      DAILY_REPORT_SPREADSHEET_ID: 'STG_DAILY_TEST',
      COMPANY_REPORT_SPREADSHEET_ID: 'STG_CLIENT_TEST',
      PROCESSED_BILLS_SPREADSHEET_ID: 'STG_BILLS_TEST',
    };
    const deps = {
      scriptId: '1UUBQRlwODsmvadCu5aEPBtkh_pwHFZlbNOELl-XGdCJDzU2Af8cIEGKM',
      propertiesService: {
        getScriptProperties: () => ({ getProperty: (k: string) => propMap[k] || null }),
      },
    };
    const auth = BackupModule.assertBackupAuthorized({}, deps);
    expect(auth.environment).toBe('staging');
    expect(auth.notificationEmail).toBe('');

    propMap.BACKUP_NOTIFICATION_EMAIL = 'not-an-email';
    expect(() => BackupModule.assertBackupAuthorized({}, deps)).toThrow(/BACKUP_CONFIG_INVALID/);

    // Fails closed for any unknown/future client script ID
    expect(() =>
      BackupModule.assertBackupAuthorized({}, { ...deps, scriptId: 'UNKNOWN_FUTURE_CLIENT_SCRIPT' })
    ).toThrow(/BACKUP_DISABLED_FOR_THIS_PROJECT/);
  });

  it('removes fabricated Chennai fallback coordinates from web/app/login/page.tsx and keeps Nominatim optional', () => {
    const loginSrc = fs.readFileSync(path.join(REPO_ROOT, 'web/app/login/page.tsx'), 'utf8');
    expect(loginSrc).not.toContain('Chennai, Tamil Nadu, India');
    expect(loginSrc).not.toContain('13.0827');
    expect(loginSrc).not.toContain('80.2707');
    expect(loginSrc).toContain('AbortController');
    expect(loginSrc).toContain('resolve(null)');
  });

  it('ensures tracked docs contain zero exposed 32-char hex APPS_SCRIPT_SHARED_SECRET tokens', () => {
    const docs = [
      'docs/README.md',
      'docs/PERFORMANCE_BOTTLENECKS_AND_SOLUTIONS.md',
      'docs/COMPLETE_TESTING_REPORT.md',
    ];
    for (const rel of docs) {
      const txt = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
      expect(txt, `${rel} must not contain raw hex APPS_SCRIPT_SHARED_SECRET`).not.toMatch(
        /APPS_SCRIPT_SHARED_SECRET\s*=\s*"?[0-9a-f]{28,}"?/i
      );
      expect(txt, `${rel} must not contain raw Apps Script deployment IDs`).not.toMatch(
        /AKfycb[A-Za-z0-9_-]{30,}/
      );
    }
  });

  it('preserves strict envGuard protections against synthetic writes to Production', () => {
    expect(isSyntheticPayload({ ref: 'UAT-PROD-20261228-01' })).toBe(true);
    expect(isSyntheticPayload({ ref: 'INV-20/2026-27' })).toBe(false);
    expect(() =>
      assertNotProductionForSyntheticWrite({
        targetSpreadsheetId: PRODUCTION_MASTER_DB_ID,
        payload: { name: 'TEST_CUSTOMER' },
      })
    ).toThrow(/PROD_SYNTHETIC_WRITE_BLOCKED/);
    expect(() =>
      assertNotProductionForSyntheticWrite({
        targetScriptId: PRODUCTION_SCRIPT_ID,
        payload: { note: 'SYNTH-001' },
      })
    ).toThrow(/PROD_SYNTHETIC_WRITE_BLOCKED/);
    expect(() =>
      assertNotProductionForSyntheticWrite({
        targetUrl: `https://${PRODUCTION_FRONTEND_HOST}/api/enquiries`,
        payload: { ref: 'UAT-001' },
      })
    ).toThrow(/PROD_SYNTHETIC_WRITE_BLOCKED/);
  });
});
