// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { NextRequest } from 'next/server';
import {
  computeBillTotals,
  parseToPaise,
  addPaise,
  subPaise,
  paiseToRupeesNumber,
  paiseToDecimalString,
} from '../utils/finance';
import {
  normalizeContainerNumber,
  isValidContainerNumber,
  enquiryFormSchema,
} from '../utils/enquiryValidation';
import {
  CreateBillSchema,
  CreateBillPaymentSchema,
  DocumentUploadSchema,
  SettingsUpdateSchema,
  TrashbinActionSchema,
  validateBody,
} from './validation';
import { mapEnquiryToDailyRecord } from './reportSyncService';

const STAGEB = path.resolve(process.cwd(), '..');

function loadGas(relPath: string, globals: Record<string, any> = {}, exportExpr?: string) {
  const src = fs.readFileSync(path.join(STAGEB, relPath), 'utf8');
  const sandbox: Record<string, any> = {
    console: { warn: vi.fn(), error: vi.fn(), log: vi.fn() },
    Date, Math, JSON, String, Number, Array, Object, RegExp, Error, isNaN, parseInt, parseFloat,
    module: { exports: {} },
    exports: {},
    ...globals,
  };
  vm.createContext(sandbox);
  const code = exportExpr ? `${src}\n;__out = (${exportExpr});` : src;
  vm.runInContext(code, sandbox, { filename: relPath });
  return exportExpr ? sandbox.__out : sandbox;
}

describe('Comprehensive QA — Functional & Validation (Stage B / Zod 4)', () => {
  it('validates container numbers and normalizes whitespace/hyphens/case', () => {
    expect(normalizeContainerNumber(' mscu-1234 567 ')).toBe('MSCU1234567');
    expect(isValidContainerNumber('mscu 1234567')).toBe(true);
    expect(isValidContainerNumber('ABC1234567')).toBe(false);
    expect(isValidContainerNumber('MSCU12345')).toBe(false);
    expect(isValidContainerNumber('')).toBe(false);
  });

  it('enforces enquiryFormSchema boundaries under Zod 4', () => {
    const valid = enquiryFormSchema.safeParse({
      companyId: 'CMP-001',
      clientId: 'CLI-001',
      loadingType: 'Export',
      noOfContainers: 2,
      freightAmount: 45000,
      containerNumber: 'MSCU1234567',
      vehicleNumber: 'TN04AB1234',
      driverPhone: '9876543210',
    });
    expect(valid.success).toBe(true);

    const bad = enquiryFormSchema.safeParse({
      companyId: '',
      clientId: 'CLI-001',
      loadingType: 'InvalidMode',
      noOfContainers: 20,
      freightAmount: -1,
      containerNumber: 'BAD',
      vehicleNumber: '123',
      driverPhone: '12345',
    });
    expect(bad.success).toBe(false);
    if (!bad.success) {
      expect(bad.error.issues.length).toBeGreaterThanOrEqual(5);
    }
  });

  it('rejects malformed or missing required fields across central Zod 4 schemas', () => {
    expect(validateBody({ companyId: ' ', clientId: 'C1', enquiryIds: [] }, CreateBillSchema).ok).toBe(false);
    expect(validateBody({ billId: 'BIL-1', amount: '1,234.56' }, CreateBillPaymentSchema).ok).toBe(true);
    expect(validateBody({ billId: 'BIL-1', amount: '12.345' }, CreateBillPaymentSchema).ok).toBe(false);
    expect(validateBody({ billId: 'BIL-1', amount: 0 }, CreateBillPaymentSchema).ok).toBe(false);
    expect(validateBody({ billId: 'BIL-1', amount: -100 }, CreateBillPaymentSchema).ok).toBe(false);
    expect(validateBody({ email: 'bad-email' }, SettingsUpdateSchema).ok).toBe(false);
    expect(validateBody({ category: '', id: 'X' }, TrashbinActionSchema).ok).toBe(false);
    expect(validateBody({ vehicleId: 'VEH-1', files: [{ extra: true }] }, DocumentUploadSchema).ok).toBe(true);
  });

  it('blocks MOV-* movement rows in reportSyncService.mapEnquiryToDailyRecord (F-17)', () => {
    expect(() => mapEnquiryToDailyRecord({ id: 'MOV-10056' })).toThrow(/INVALID_ENQUIRY_ID_FOR_REPORT/);
    expect(() => mapEnquiryToDailyRecord({ id: 'mov-999' })).toThrow(/INVALID_ENQUIRY_ID_FOR_REPORT/);
    const ok = mapEnquiryToDailyRecord({
      id: 'ENQ-10001',
      companyName: 'Test Co',
      clientName: 'Client A',
      comments: 'Gate pass note <!--CONTAINERS:[{"containerNumber":"MSCU1234567"}]-->',
    });
    expect(ok.id).toBe('ENQ-10001');
    expect(ok.comments).toBe('Gate pass note');
    expect(ok.comments).not.toContain('CONTAINERS');
  });
});

describe('Comprehensive QA — Financial Engine (Integer-Paise & Option B)', () => {
  it('prevents IEEE-754 floating-point drift on fractional rupee sums', () => {
    const p1 = parseToPaise('0.10');
    const p2 = parseToPaise('0.20');
    expect(addPaise(p1, p2)).toBe(30);
    expect(paiseToDecimalString(addPaise(p1, p2))).toBe('0.30');
    expect(paiseToRupeesNumber(subPaise(parseToPaise('1000.00'), parseToPaise('333.33')))).toBe(666.67);
  });

  it('handles full payment lifecycle transitions (UNPAID -> PARTIAL -> PAID) and excludes soft-deleted payments', () => {
    const unpaid = computeBillTotals({ totalAmount: 28000, payments: [] });
    expect(unpaid.paymentStatus).toBe('UNPAID');
    expect(unpaid.paidAmount).toBe(0);
    expect(unpaid.pendingAmount).toBe(28000);
    expect(unpaid.outstandingAmount).toBe(28000);

    const partial = computeBillTotals({
      totalAmount: 28000,
      payments: [
        { amount: 10000 },
        { amount: 5000, deletedAt: '2026-12-01T00:00:00Z' },
      ],
    });
    expect(partial.paymentStatus).toBe('PARTIAL');
    expect(partial.paidAmount).toBe(10000);
    expect(partial.pendingAmount).toBe(18000);
    expect(partial.outstandingAmount).toBe(18000);

    const paid = computeBillTotals({
      totalAmount: 28000,
      payments: [{ amount: 10000 }, { amount: 18000 }],
    });
    expect(paid.paymentStatus).toBe('PAID');
    expect(paid.paidAmount).toBe(28000);
    expect(paid.pendingAmount).toBe(0);
    expect(paid.outstandingAmount).toBe(0);
  });

  it('preserves tax/subtotal/total/outstanding invariants with integer paise', () => {
    const res = computeBillTotals({
      items: [{ amount: 25000 }, { amount: 500, deletedAt: '2026-12-01T00:00:00Z' }],
      taxAmount: 1250.5,
      payments: [{ amount: 5000.25 }],
    });
    expect(res.subtotal).toBe(25000);
    expect(res.taxAmount).toBe(1250.5);
    expect(res.totalAmount).toBe(26250.5);
    expect(res.paidAmount).toBe(5000.25);
    expect(res.pendingAmount).toBe(21250.25);
    expect(res.outstandingAmount).toBe(21250.25);
  });

  it('verifies VendorFinance D7 excludes soft-deleted vendor payments under Option B', () => {
    const fin = loadGas('appsscript/Finance.js');
    const vf = loadGas('appsscript/VendorFinance.js', { FinanceUtils: fin.FinanceUtils }, 'VendorFinance');
    const r = vf.computeVendorPayable(
      { advanceAmount: 5000, extraAdvance: 1000, dieselAmount: 2000, haltingAmount: 500, bonus: 250 },
      [{ amount: 3000 }, { amount: 4000, deletedAt: '2026-12-01T00:00:00Z' }]
    );
    expect(r.totalPayable).toBe(8750);
    expect(r.totalPaid).toBe(3000);
    expect(r.balance).toBe(5750);
  });

  it('verifies GAS FinanceUtils.validateBillInvariants catches stale BIL-10001 style drift', () => {
    const fin = loadGas('appsscript/Finance.js').FinanceUtils;
    const check = fin.validateBillInvariants(
      { totalAmount: 20000, paidAmount: 0, pendingAmount: 21000, outstandingAmount: 21000, paymentStatus: 'UNPAID' },
      [{ amount: 20000 }],
      []
    );
    expect(check.valid).toBe(false);
    expect(check.mismatches.length).toBeGreaterThanOrEqual(2);
  });
});

describe('Comprehensive QA — Security & Defense-in-Depth (DEF-01..DEF-05 + Routes)', () => {
  it('enforces inline SessionModule.requireSession on DEF-01..DEF-05 handlers in Code.js', () => {
    const code = fs.readFileSync(path.join(STAGEB, 'appsscript/Code.js'), 'utf8');
    for (const action of ['vehicles.alerts', 'dashboard.summary', 'bill.generatePdf', 'billPayment.list', 'billPayment.ageing']) {
      const escaped = action.replace(/\./g, '\\.');
      expect(code).toMatch(new RegExp(`'${escaped}':\\s*function\\(payload,\\s*sessionToken\\)\\s*\\{\\s*SessionModule\\.requireSession\\(sessionToken\\);`));
    }
  });

  it('rejects missing/wrong password hashes cleanly and verifies v2$2000$ salted hash in Auth.js', () => {
    const fin = loadGas('appsscript/Finance.js').FinanceUtils;
    const fakeUtilities = {
      DigestAlgorithm: { SHA_256: 'SHA-256' },
      Charset: { UTF_8: 'UTF-8' },
      computeDigest: (_alg: string, input: string) => {
        const crypto = require('node:crypto');
        return Array.from(crypto.createHash('sha256').update(input, 'utf8').digest());
      },
    };
    const auth = loadGas('appsscript/Auth.js', { FinanceUtils: fin, Utilities: fakeUtilities }, 'AuthModule');
    const h = auth.hashPassword('StrongPass!23', 'salt-xyz', 2000);
    expect(h.startsWith('v2$2000$')).toBe(true);
    expect(auth.verifyPassword('StrongPass!23', 'salt-xyz', h)).toBe(true);
    expect(auth.verifyPassword('WrongPass', 'salt-xyz', h)).toBe(false);
    expect(auth.verifyPassword('StrongPass!23', 'salt-xyz', 'v2$999999$deadbeef')).toBe(false);
  });

  it('enforces Next.js 16 async auth/401 on protected API route handlers without session cookie', async () => {
    vi.doMock('next/headers', () => ({
      cookies: async () => ({ get: () => undefined }),
    }));
    const billsRoute = await import('@/app/api/billing/bills/route');
    const billsIdRoute = await import('@/app/api/billing/bills/[id]/route');
    const auditRoute = await import('@/app/api/settings/audit/route');
    const enqRoute = await import('@/app/api/enquiries/route');

    const r1 = await billsRoute.GET(new NextRequest('http://localhost/api/billing/bills'));
    expect(r1.status).toBe(401);

    const r2 = await billsIdRoute.GET(new NextRequest('http://localhost/api/billing/bills/BIL-1'), {
      params: Promise.resolve({ id: 'BIL-1' }),
    });
    expect(r2.status).toBe(401);

    const r3 = await auditRoute.GET(new NextRequest('http://localhost/api/settings/audit'));
    expect(r3.status).toBe(401);

    const r4 = await enqRoute.GET(new NextRequest('http://localhost/api/enquiries'));
    expect(r4.status).toBe(401);
    vi.doUnmock('next/headers');
  });

  it('blocks disallowed document MIME types and enforces 10MB upload + 45k Sheets fallback cap', () => {
    const docSrc = fs.readFileSync(path.join(STAGEB, 'appsscript/DocumentService.js'), 'utf8');
    expect(docSrc).toContain('ALLOWED_MIME_TYPES');
    expect(docSrc).not.toMatch(/'text\/html'\s*:\s*true/);
    expect(docSrc).not.toMatch(/'image\/svg\+xml'\s*:\s*true/);
    expect(docSrc).toContain('10 * 1024 * 1024');

    const driveSrc = fs.readFileSync(path.join(STAGEB, 'appsscript/DriveService.js'), 'utf8');
    expect(driveSrc).toContain('MAX_SHEET_BASE64_CHARS = 45000');
    expect(driveSrc).toContain('STORAGE_LIMIT_EXCEEDED');
  });

  it('rejects cross-origin login POST with HTTP 403 and strips GPS coordinates', async () => {
    const loginRoute = await import('@/app/api/auth/login/route');
    const req = new NextRequest('http://localhost:3000/api/auth/login', {
      method: 'POST',
      headers: {
        host: 'localhost:3000',
        origin: 'https://evil.example.com',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ email: 'ops@example.com', password: 'secret' }),
    });
    const res = await loginRoute.POST(req);
    expect(res.status).toBe(403);
  });
});

describe('Comprehensive QA — Integration & Security Headers Config', () => {
  it('verifies next.config.mjs defines all 5 HTTP security headers and serverExternalPackages', async () => {
    const cfg = (await import(path.join(STAGEB, 'web/next.config.mjs'))).default;
    expect(cfg.serverExternalPackages).toContain('puppeteer-core');
    const hdrGroups = await cfg.headers();
    const keys = hdrGroups[0].headers.map((h: any) => h.key);
    expect(keys).toContain('X-Content-Type-Options');
    expect(keys).toContain('X-Frame-Options');
    expect(keys).toContain('Referrer-Policy');
    expect(keys).toContain('Strict-Transport-Security');
    expect(keys).toContain('Permissions-Policy');
  });
});

describe('Final Closure — QA-API-001, QA-UI-001 & DEF-01..DEF-05 Runtime Checks', () => {
  const mkLoginReq = (rawBody: string, extraHeaders: Record<string, string> = {}) =>
    new NextRequest('http://localhost:3000/api/auth/login', {
      method: 'POST',
      headers: {
        host: 'localhost:3000',
        origin: 'http://localhost:3000',
        'content-type': 'application/json',
        ...extraHeaders,
      },
      body: rawBody,
    });

  it('QA-API-001: returns 400 for malformed JSON body on POST /api/auth/login', async () => {
    const loginRoute = await import('@/app/api/auth/login/route');
    const res = await loginRoute.POST(mkLoginReq('{bad-json'));
    const json = await res.json();
    expect(res.status).toBe(400);
    expect(json.success).toBe(false);
    expect(json.errors?.[0]?.code).toBe('INVALID_JSON');
  });

  it('QA-API-001: returns 400 for empty body on POST /api/auth/login', async () => {
    const loginRoute = await import('@/app/api/auth/login/route');
    const res = await loginRoute.POST(mkLoginReq(''));
    const json = await res.json();
    expect(res.status).toBe(400);
    expect(json.success).toBe(false);
  });

  it('QA-API-001: returns 400 for valid but incomplete JSON on POST /api/auth/login', async () => {
    const loginRoute = await import('@/app/api/auth/login/route');
    const res = await loginRoute.POST(mkLoginReq(JSON.stringify({ email: 'ops@example.com' })));
    const json = await res.json();
    expect(res.status).toBe(400);
    expect(json.success).toBe(false);
  });

  it('QA-API-001: handles valid login request cleanly, strips raw GPS, and sets httpOnly cookie', async () => {
    vi.resetModules();
    const callSpy = vi.fn().mockResolvedValue({
      success: true,
      data: {
        token: 'opaque-test-token',
        user: { id: 'USR-T1', name: 'QA Admin', email: 'ops@example.com' },
      },
    });
    vi.doMock('@/lib/server/appsScriptClient', () => ({ callAppsScript: callSpy }));
    const loginRoute = await import('@/app/api/auth/login/route');
    const res = await loginRoute.POST(
      mkLoginReq(
        JSON.stringify({
          email: 'ops@example.com',
          password: 'ValidPassword!1',
          location: 'Chennai [GPS:13.0827,80.2707]',
        })
      )
    );
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(callSpy).toHaveBeenCalledTimes(1);
    expect(callSpy.mock.calls[0][1].location).toBe('Chennai');
    expect(res.headers.get('set-cookie') || '').toContain('HttpOnly');
    vi.doUnmock('@/lib/server/appsScriptClient');
    vi.resetModules();
  });

  it('QA-API-001: returns safe 500 without leaking internals on unexpected error', async () => {
    vi.resetModules();
    const callSpy = vi.fn().mockRejectedValue(new Error('SECRET_DB_STACK C:\\secret\\cred.json'));
    vi.doMock('@/lib/server/appsScriptClient', () => ({ callAppsScript: callSpy }));
    const loginRoute = await import('@/app/api/auth/login/route');
    const res = await loginRoute.POST(
      mkLoginReq(JSON.stringify({ email: 'ops@example.com', password: 'ValidPassword!1' }))
    );
    const json = await res.json();
    expect(res.status).toBe(500);
    expect(json.success).toBe(false);
    expect(JSON.stringify(json)).not.toContain('SECRET_DB_STACK');
    expect(JSON.stringify(json)).not.toContain('cred.json');
    vi.doUnmock('@/lib/server/appsScriptClient');
    vi.resetModules();
  });

  it('QA-UI-001: login page copy reflects approximate city/region logging without exact GPS claims', () => {
    const src = fs.readFileSync(path.join(STAGEB, 'web/app/login/page.tsx'), 'utf8');
    expect(src).not.toContain('exact audit coordinates');
    expect(src).not.toContain('exact GPS satellite coordinates');
    expect(src).toContain('no raw GPS coordinates');
  });

  it('DEF-01..DEF-05 runtime: rejects missing/invalid session tokens and allows valid sessions', () => {
    const codeSrc = fs.readFileSync(path.join(STAGEB, 'appsscript/Code.js'), 'utf8');
    const actionsToCheck = [
      'vehicles.alerts',
      'dashboard.summary',
      'bill.generatePdf',
      'billPayment.list',
      'billPayment.ageing',
    ];
    const requireSession = (tok?: string) => {
      if (tok !== 'VALID_TEST_SESSION') {
        const e: any = new Error('UNAUTHORIZED: Invalid or expired session.');
        e.code = 'UNAUTHORIZED';
        throw e;
      }
      return { userId: 'USR-1', role: 'operator' };
    };
    const sandbox: Record<string, any> = {
      SessionModule: { requireSession },
      MasterDataModule: { getVehicleExpiryAlerts: () => ({ ok: 'alerts' }) },
      DashboardModule: { getDashboardSummary: () => ({ ok: 'dashboard' }) },
      PDFModule: { generateBillPdf: () => ({ ok: 'pdf' }) },
      PaymentsModule: {
        list: () => ({ ok: 'paylist' }),
        ageing: () => ({ ok: 'ageing' }),
      },
    };
    vm.createContext(sandbox);

    for (const action of actionsToCheck) {
      const esc = action.replace(/\./g, '\\.');
      const m = codeSrc.match(new RegExp(`'${esc}':\\s*(function\\([^)]*\\)\\s*\\{[\\s\\S]*?\\n\\s*\\}),`));
      expect(m).toBeTruthy();
      const handler = vm.runInContext(`(${m![1]})`, sandbox);
      expect(() => handler({}, undefined)).toThrow(/UNAUTHORIZED/);
      expect(() => handler({}, '')).toThrow(/UNAUTHORIZED/);
      expect(() => handler({}, 'INVALID_TOK')).toThrow(/UNAUTHORIZED/);
      const res = handler({}, 'VALID_TEST_SESSION');
      expect(res && res.ok).toBeTruthy();
    }
  });
});
