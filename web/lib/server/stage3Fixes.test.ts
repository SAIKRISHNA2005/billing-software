import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const RC_ROOT = path.resolve(process.cwd(), '..');
const APPSCRIPT_DIR = path.join(RC_ROOT, 'appsscript');

describe('Stage 3 Regression Tests (F-16 & F-18)', () => {
  it('F-16: VehicleDocumentVault uses dynamic driveAuthUrl with zero hardcoded Apps Script URLs', () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), 'components/documents/VehicleDocumentVault.tsx'),
      'utf8'
    );
    expect(src).not.toContain('1loTjhVuqP4DFJrChavoZWzfGj57sjZRneDGuzeLMBwo7BItcHV2bcBLs');
    expect(src).not.toContain('1UUBQRlwODsmvadCu5aEPBtkh_pwHFZlbNOELl-XGdCJDzU2Af8cIEGKM');
    expect(src).toContain('driveAuthUrl');
    expect(src).toContain("startsWith('https://script.google.com/')");
    expect(src).toContain('{driveAuthUrl && (');
  });

  it('F-16: DocumentService builds driveAuthUrl dynamically from ScriptApp.getScriptId() for both environments', () => {
    const src = fs.readFileSync(path.join(APPSCRIPT_DIR, 'DocumentService.js'), 'utf8');
    expect(src).not.toContain('1loTjhVuqP4DFJrChavoZWzfGj57sjZRneDGuzeLMBwo7BItcHV2bcBLs');
    expect(src).toContain('ScriptApp.getScriptId()');
  });

  it('F-18: eliminates silent empty catch blocks in Backup, Idempotency, OperationJournal, ReportingSync, and billing/pending API', () => {
    const files = [
      path.join(APPSCRIPT_DIR, 'Backup.js'),
      path.join(APPSCRIPT_DIR, 'Idempotency.js'),
      path.join(APPSCRIPT_DIR, 'operation_journal.js'),
      path.join(APPSCRIPT_DIR, 'ReportingSync.js'),
      path.join(process.cwd(), 'app/api/billing/pending/route.ts'),
    ];
    for (const f of files) {
      const src = fs.readFileSync(f, 'utf8');
      expect(/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(src), `${path.basename(f)} still has empty catch`).toBe(false);
    }
  });
});
