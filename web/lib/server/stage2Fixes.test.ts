import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { NextRequest } from 'next/server';
import { isRetryableAppsScriptCall, callAppsScript } from './appsScriptClient';

const RC_ROOT = path.resolve(process.cwd(), '..');
const APPSCRIPT_DIR = path.join(RC_ROOT, 'appsscript');

describe('Stage 2 Regression Tests (F-01, F-03..F-10)', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  // F-03: Retry safety & timeout cap
  it('F-03: allows retries only for read-only actions or payloads with idempotencyKey', () => {
    expect(isRetryableAppsScriptCall('health')).toBe(true);
    expect(isRetryableAppsScriptCall('enquiry.list')).toBe(true);
    expect(isRetryableAppsScriptCall('bill.get')).toBe(true);
    expect(isRetryableAppsScriptCall('dashboard.summary')).toBe(true);
    expect(isRetryableAppsScriptCall('auth.me')).toBe(true);

    expect(isRetryableAppsScriptCall('enquiry.create')).toBe(false);
    expect(isRetryableAppsScriptCall('billPayment.create')).toBe(false);
    expect(isRetryableAppsScriptCall('billPayment.update')).toBe(false);
    expect(isRetryableAppsScriptCall('billPayment.delete')).toBe(false);
    expect(isRetryableAppsScriptCall('reporting.initialFullSync')).toBe(false);

    // Safe to retry when caller explicitly sends idempotencyKey
    expect(isRetryableAppsScriptCall('billPayment.create', { idempotencyKey: 'idem-12345678' })).toBe(true);
    expect(isRetryableAppsScriptCall('billPayment.create', { idempotencyKey: 'short' })).toBe(false);
  });

  it('F-03: caps fetch timeout below Vercel maxDuration (60s) and does not retry non-idempotent POST', async () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'lib/server/appsScriptClient.ts'), 'utf8');
    expect(src).toContain('TOTAL_DEADLINE_MS = 52000');
    expect(src).toContain('PER_ATTEMPT_TIMEOUT_MS = isHeavySagaAction ? 35000 : 20000');
    expect(src).not.toContain('timeout(120000)');

    process.env.APPS_SCRIPT_EXEC_URL = 'https://script.google.com/macros/s/TEST/exec';
    const fetchMock = vi.fn().mockRejectedValue(new Error('network reset'));
    vi.stubGlobal('fetch', fetchMock);

    const res = await callAppsScript('billPayment.update', { id: 'PAY-1', patch: { amount: 100 } }, 'tok');
    expect(res.success).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  // F-07: Remove NEXT_PUBLIC_APPS_SCRIPT_EXEC_URL fallback
  it('F-07: ignores NEXT_PUBLIC_APPS_SCRIPT_EXEC_URL as a server backend URL fallback', async () => {
    delete process.env.APPS_SCRIPT_EXEC_URL;
    delete process.env.APPSCRIPT_EXEC_URL;
    delete process.env.APPS_SCRIPT_URL;
    delete process.env.APPSCRIPT_URL;
    process.env.NEXT_PUBLIC_APPS_SCRIPT_EXEC_URL = 'https://should-never-be-used.example/exec';

    const res = await callAppsScript('health');
    expect(res.success).toBe(false);
    expect(res.message).toContain('APPS_SCRIPT_EXEC_URL is not configured');
  });

  // F-07: Login CSRF Origin check & no hardcoded Chennai default
  it('F-07: login route rejects cross-origin POST with 403 and removes hardcoded Chennai default', async () => {
    const { POST } = await import('@/app/api/auth/login/route');
    const req = new NextRequest('https://billingsoft-sage.vercel.app/api/auth/login', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://evil.example.com',
        host: 'billingsoft-sage.vercel.app',
      },
      body: JSON.stringify({ email: 'a@b.com', password: 'x' }),
    });
    const res = await POST(req);
    expect(res.status).toBe(403);

    const loginSrc = fs.readFileSync(path.join(process.cwd(), 'app/api/auth/login/route.ts'), 'utf8');
    expect(loginSrc).not.toContain('Chennai, Tamil Nadu, India');
    expect(loginSrc).toContain('Unknown location');
  });

  // F-04: Status mapping on reports/sync/initial and across patched routes
  it('F-04: maps Apps Script FORBIDDEN/UNAUTHORIZED errors via getHttpStatusForApiResponse across API routes', () => {
    const mustUseHelper = [
      'app/api/reports/sync/initial/route.ts',
      'app/api/auth/change-password/route.ts',
      'app/api/documents/route.ts',
      'app/api/documents/folder/route.ts',
      'app/api/reports/daily/route.ts',
      'app/api/reports/billing/route.ts',
      'app/api/enquiries/[id]/stage/route.ts',
      'app/api/expenses/general/[id]/route.ts',
      'app/api/expenses/loading/[id]/route.ts',
      'app/api/vendors/payments/[id]/route.ts',
    ];
    for (const rel of mustUseHelper) {
      const src = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
      expect(src, `${rel} should use getHttpStatusForApiResponse`).toContain('getHttpStatusForApiResponse');
    }
  });

  // F-08: Error boundaries exist
  it('F-08: provides Next.js root, global, and app-section error boundaries', () => {
    expect(fs.existsSync(path.join(process.cwd(), 'app/error.tsx'))).toBe(true);
    expect(fs.existsSync(path.join(process.cwd(), 'app/global-error.tsx'))).toBe(true);
    expect(fs.existsSync(path.join(process.cwd(), 'app/(app)/error.tsx'))).toBe(true);
  });

  // F-09: Zod validation on billPayment.update + expectedUpdatedAt preserved on vendorPayment.update & enquiry.delete
  it('F-09: enforces Zod validation and OCC/idempotency forwarding on payment & enquiry routes', () => {
    const bpSrc = fs.readFileSync(path.join(process.cwd(), 'app/api/billing/payments/[id]/route.ts'), 'utf8');
    expect(bpSrc).toContain('UpdateBillPaymentSchema');
    expect(bpSrc).toContain('idempotencyKey');

    const vpSrc = fs.readFileSync(path.join(process.cwd(), 'app/api/vendors/payments/[id]/route.ts'), 'utf8');
    expect(vpSrc).toContain('expectedUpdatedAt');
    expect(vpSrc).toContain('idempotencyKey');

    const enqSrc = fs.readFileSync(path.join(process.cwd(), 'app/api/enquiries/[id]/route.ts'), 'utf8');
    expect(enqSrc).toContain('expectedUpdatedAt');
  });

  // F-01 & F-06: ReportingSync fail-closed outside Production + zero empty catch blocks
  it('F-01 & F-06: ReportingSync fails closed outside Production and has no empty catch blocks', () => {
    const src = fs.readFileSync(path.join(APPSCRIPT_DIR, 'ReportingSync.js'), 'utf8');
    expect(src).toContain('REPORTING_CONFIG_MISSING');
    expect(src).toContain('runningScriptId === PRODUCTION_SCRIPT_ID');
    expect(/catch\s*\([^)]*\)\s*\{\s*\}/.test(src)).toBe(false);
  });

  // F-05: VendorFinance integer-paise arithmetic prevents IEEE-754 drift
  it('F-05: VendorFinance.computeVendorPayable computes exact integer-paise totals without float drift', () => {
    const financeCode = fs.readFileSync(path.join(APPSCRIPT_DIR, 'Finance.js'), 'utf8');
    const vfCode = fs.readFileSync(path.join(APPSCRIPT_DIR, 'VendorFinance.js'), 'utf8');
    const sandbox = vm.createContext({ console });
    vm.runInContext(financeCode + '\n' + vfCode + '\nthis.compute = VendorFinance.computeVendorPayable;', sandbox);

    const out = sandbox.compute(
      { advanceAmount: 0.1, extraAdvance: 0.2, dieselAmount: 100.1, haltingAmount: 50.2, bonus: 10.3 },
      [{ amount: 0.1 }, { amount: 0.2 }, { amount: 999, deletedAt: '2026-01-01' }]
    );
    expect(out.totalPayable).toBe(160.9);
    expect(out.totalPaid).toBe(0.3);
    expect(out.balance).toBe(160.6);
  });

  // F-10: Backup.js environment-aware naming
  it('F-10: Backup.js uses environment-aware manifest filenames, email subjects, and audit location', () => {
    const src = fs.readFileSync(path.join(APPSCRIPT_DIR, 'Backup.js'), 'utf8');
    expect(src).toContain("'TMS_PRODUCTION_MANIFEST_'");
    expect(src).toContain("'TMS_PRODUCTION_FAILED_MANIFEST_'");
    expect(src).toContain("'[TMS ' + envLabel + ' Backup FAILED] '");
    expect(src).not.toContain("location: 'staging'");
  });
});
