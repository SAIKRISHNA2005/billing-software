import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const callAppsScriptMock = vi.fn();
const getSessionTokenMock = vi.fn();

vi.mock('@/lib/server/appsScriptClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/server/appsScriptClient')>();
  return {
    ...actual,
    callAppsScript: (...args: unknown[]) => callAppsScriptMock(...args),
  };
});

vi.mock('@/lib/server/session', () => ({
  getSessionToken: () => getSessionTokenMock(),
}));

import { PATCH as masterPatch } from '@/app/api/master/[entity]/[id]/route';
import { POST as documentsPost } from '@/app/api/documents/route';

const REPO_ROOT = path.resolve(process.cwd(), '..');

describe('Final Exception Closure Regression Tests (2026-12-27)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSessionTokenMock.mockResolvedValue('tok-test');
    callAppsScriptMock.mockResolvedValue({ success: true, data: { id: 'CMP-1' }, message: 'OK' });
  });

  describe('DEF-20261227-10 — Master Entity PATCH explicit action contract', () => {
    const makeReq = (body: unknown) =>
      new NextRequest('http://localhost/api/master/companies/CMP-1', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    it('rejects PATCH with missing action (never silently deactivates)', async () => {
      const res = await masterPatch(makeReq({ contactPerson: 'Alice' }), {
        params: Promise.resolve({ entity: 'companies', id: 'CMP-1' }),
      });
      expect(res.status).toBe(400);
      expect(callAppsScriptMock).not.toHaveBeenCalled();
    });

    it('rejects PATCH with invalid action', async () => {
      const res = await masterPatch(makeReq({ action: 'delete_forever' }), {
        params: Promise.resolve({ entity: 'companies', id: 'CMP-1' }),
      });
      expect(res.status).toBe(400);
      expect(callAppsScriptMock).not.toHaveBeenCalled();
    });

    it('allows explicit deactivate and explicit reactivate', async () => {
      const r1 = await masterPatch(makeReq({ action: 'deactivate' }), {
        params: Promise.resolve({ entity: 'companies', id: 'CMP-1' }),
      });
      expect(r1.status).toBe(200);
      expect(callAppsScriptMock).toHaveBeenCalledWith('companies.deactivate', { id: 'CMP-1' }, 'tok-test');

      const r2 = await masterPatch(makeReq({ action: 'reactivate' }), {
        params: Promise.resolve({ entity: 'companies', id: 'CMP-1' }),
      });
      expect(r2.status).toBe(200);
      expect(callAppsScriptMock).toHaveBeenCalledWith('companies.reactivate', { id: 'CMP-1' }, 'tok-test');
    });

    it('supports containers entity and rejects invalid entity', async () => {
      const rOk = await masterPatch(makeReq({ action: 'deactivate' }), {
        params: Promise.resolve({ entity: 'containers', id: 'CNT-1' }),
      });
      expect(rOk.status).toBe(200);
      expect(callAppsScriptMock).toHaveBeenCalledWith('containers.deactivate', { id: 'CNT-1' }, 'tok-test');

      const rBad = await masterPatch(makeReq({ action: 'deactivate' }), {
        params: Promise.resolve({ entity: 'bogus', id: 'X-1' }),
      });
      expect(rBad.status).toBe(400);
    });
  });

  describe('DEF-20261227-11 — Containers schema validation in MasterData.js', () => {
    it('validates containerNumber instead of name in create and update', () => {
      const src = fs.readFileSync(path.join(REPO_ROOT, 'appsscript/MasterData.js'), 'utf8');
      expect(src).toContain("} else if (entity === 'containers') {");
      expect(src).toContain("throw new Error('Container number is required.');");
      expect(src).toContain("} else if (entity === 'containers' && patch.containerNumber) {");
    });
  });

  describe('enquiry.delete heavy timeout & uncertain-outcome UI handling', () => {
    it('includes enquiry.delete in isHeavySagaAction (35s per attempt) and handles 504 safely in UI', () => {
      const clientSrc = fs.readFileSync(path.join(process.cwd(), 'lib/server/appsScriptClient.ts'), 'utf8');
      expect(clientSrc).toContain("actLower === 'enquiry.delete'");
      const enqUi = fs.readFileSync(path.join(process.cwd(), 'app/(app)/enquiries/page.tsx'), 'utf8');
      expect(enqUi).toContain('Deletion timed out before confirmation');
      expect(enqUi).toContain('duration: 8');
      expect(enqUi).toContain('deleteTimeoutWarning');
      expect(enqUi).toContain('expectedUpdatedAt=');
    });

    it('enforces permanent F-17 MOV-* rejection in reportSyncService and ReportingSync.js', () => {
      const reportSync = fs.readFileSync(path.join(process.cwd(), 'lib/server/reportSyncService.ts'), 'utf8');
      expect(reportSync).toContain('INVALID_ENQUIRY_ID_FOR_REPORT');
      const movRoute = fs.readFileSync(path.join(process.cwd(), 'app/api/enquiries/[id]/movement/route.ts'), 'utf8');
      expect(movRoute).toContain("callAppsScript('enquiry.get'");
      const gasReporting = fs.readFileSync(path.join(process.cwd(), '../appsscript/ReportingSync.js'), 'utf8');
      expect(gasReporting).toContain('DAILY_ORPHAN_MOV_ROW');
      expect(gasReporting).toContain('cannot be written as _enquiryId in report workbooks');
    });
  });

  describe('Web upload 3 MB limit alignment (UI + API route)', () => {
    it('rejects a >3 MB single file server-side with HTTP 413 before forwarding to Apps Script', async () => {
      const oversizedBase64 = 'A'.repeat(4 * 1024 * 1024 + 400); // ~3.0 MB+ decoded
      const req = new NextRequest('http://localhost/api/documents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vehicleId: 'VEH-1',
          files: [{ fileName: 'big.pdf', mimeType: 'application/pdf', base64Data: oversizedBase64 }],
        }),
      });
      const res = await documentsPost(req);
      expect(res.status).toBe(413);
      expect(callAppsScriptMock).not.toHaveBeenCalled();
    });

    it('aligns DocumentUploadModal.tsx to 3 MB limit', () => {
      const modalSrc = fs.readFileSync(
        path.join(process.cwd(), 'components/documents/DocumentUploadModal.tsx'),
        'utf8'
      );
      expect(modalSrc).toContain('const MAX_WEB_UPLOAD_BYTES = 3 * 1024 * 1024');
      expect(modalSrc).not.toContain('25 * 1024 * 1024');
    });
  });

  describe('Cosmetic fixes', () => {
    it('removes duplicate arrow on Dashboard Manage Fleet button and stacks DraftRecoveryBanner actions', () => {
      const dash = fs.readFileSync(path.join(process.cwd(), 'app/(app)/dashboard/page.tsx'), 'utf8');
      expect(dash).not.toContain('Manage Fleet ➔');
      const banner = fs.readFileSync(path.join(process.cwd(), 'components/common/DraftRecoveryBanner.tsx'), 'utf8');
      expect(banner).toContain('<Space wrap size={8}');
    });
  });
});
