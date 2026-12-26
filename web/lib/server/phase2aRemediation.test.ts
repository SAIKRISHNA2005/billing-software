import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { computeBillTotals } from '../utils/finance';
import { mapEnquiryToDailyRecord } from './reportSyncService';

const require = createRequire(import.meta.url);
const RC = path.resolve(process.cwd(), '..');
const GAS_DIR = path.join(RC, 'appsscript');
const FinanceUtils = require(path.join(GAS_DIR, 'Finance.js'));

describe('Phase 2A — Authoritative Integer-Paise Financial Calculation Engine', () => {
  it('reconstructs BIL-640620 (7/2026-27) from Master items & payment with zero fabricated tax', () => {
    const res = computeBillTotals({
      items: [
        { amount: 25000 }, // Freight
        { amount: 3000 },  // Halting
      ],
      payments: [{ amount: 10000 }], // BPAY-0001
    });
    expect(res.subtotal).toBe(28000);
    expect(res.taxAmount).toBe(0);
    expect(res.totalAmount).toBe(28000);
    expect(res.paidAmount).toBe(10000);
    expect(res.pendingAmount).toBe(18000);
    expect(res.outstandingAmount).toBe(18000);
    expect(res.paymentStatus).toBe('PARTIAL');

    // GAS FinanceUtils must produce identical values
    const gasRes = FinanceUtils.computeBillTotals({
      items: [{ amount: 25000 }, { amount: 3000 }],
      payments: [{ amount: 10000 }],
    });
    expect(gasRes.totalAmount).toBe(res.totalAmount);
    expect(gasRes.outstandingAmount).toBe(res.outstandingAmount);
    expect(gasRes.paymentStatus).toBe(res.paymentStatus);
  });

  it('supports explicit tax when actually provided (no double-taxation)', () => {
    const res = computeBillTotals({
      items: [{ amount: 25000 }, { amount: 3000 }],
      taxAmount: 1400,
      payments: [{ amount: 10000 }],
    });
    expect(res.subtotal).toBe(28000);
    expect(res.taxAmount).toBe(1400);
    expect(res.totalAmount).toBe(29400);
    expect(res.outstandingAmount).toBe(19400);
    expect(res.paymentStatus).toBe('PARTIAL');
  });

  it('fixes BIL-470990 pattern: derives subtotal and outstanding when omitted from bill payload', () => {
    const res = computeBillTotals({ totalAmount: 33500, paidAmount: 0 });
    expect(res.subtotal).toBe(33500);
    expect(res.taxAmount).toBe(0);
    expect(res.totalAmount).toBe(33500);
    expect(res.outstandingAmount).toBe(33500);
    expect(res.paymentStatus).toBe('UNPAID');
  });

  it('handles negative advance deduction line items, soft-deleted rows, and exact paise rounding', () => {
    const res = computeBillTotals({
      items: [
        { amount: '10000.10' },
        { amount: '2500.20' },
        { amount: '500.05' },
        { amount: '999.99', deletedAt: '2026-12-01T00:00:00Z' },
        { amount: '-3000.00' }, // Less: Advance Received
      ],
      payments: [
        { amount: '4000.15' },
        { amount: '1000.00', deletedAt: '2026-12-02T00:00:00Z' },
        { amount: '2000.10' },
      ],
    });
    expect(res.subtotal).toBe(10000.35);
    expect(res.totalAmount).toBe(10000.35);
    expect(res.paidAmount).toBe(6000.25);
    expect(res.outstandingAmount).toBe(4000.1);
    expect(res.paymentStatus).toBe('PARTIAL');
  });

  it('handles full payment and overpayment cleanly without negative outstanding', () => {
    const paid = computeBillTotals({ totalAmount: 20000, payments: [{ amount: 20000 }] });
    expect(paid.outstandingAmount).toBe(0);
    expect(paid.paymentStatus).toBe('PAID');

    const over = computeBillTotals({ totalAmount: 20000, payments: [{ amount: 20000.5 }] });
    expect(over.outstandingAmount).toBe(0);
    expect(over.overpaidAmount).toBe(0.5);
    expect(over.paymentStatus).toBe('PAID');
  });

  it('detects BIL-10001 stale balance mismatch via validateBillInvariants', () => {
    const inv = FinanceUtils.validateBillInvariants(
      { id: 'BIL-10001', totalAmount: 20000, paidAmount: 0, pendingAmount: 21000, outstandingAmount: 21000 },
      [{ amount: 20000 }, { amount: 0 }],
      []
    );
    expect(inv.valid).toBe(false);
    expect(inv.mismatches.map((m: { field: string }) => m.field)).toEqual(['pendingAmount', 'outstandingAmount']);
  });
});

describe('Phase 2A — F-17 Orphan Movement Prevention & Reporting Guards', () => {
  it('refuses to map MOV-* IDs as Daily Report enquiry rows', () => {
    expect(() =>
      mapEnquiryToDailyRecord({ id: 'MOV-10056', movementStatus: 'MOVED', shippingStatus: 'IN_PROGRESS' })
    ).toThrow(/INVALID_ENQUIRY_ID_FOR_REPORT/);
  });

  it('maps valid ENQ-* rows cleanly with sanitized comments', () => {
    const rec = mapEnquiryToDailyRecord({
      id: 'ENQ-10054',
      transactionNumber: 'TXN/2026-27/00054',
      comments: 'OK\n<!--CONTAINERS:[{"containerNumber":"MSKU1234567"}]-->',
    });
    expect(rec.id).toBe('ENQ-10054');
    expect(rec.comments).toBe('OK');
  });

  it('enforces parent enquiry lookup in movement/route.ts and MOV-* rejection in ReportingSync.js', () => {
    const routeSrc = fs.readFileSync(
      path.join(RC, 'web/app/api/enquiries/[id]/movement/route.ts'),
      'utf8'
    );
    expect(routeSrc).toContain("callAppsScript('enquiry.get'");
    expect(routeSrc).toContain("startsWith('MOV-')");

    const rsSrc = fs.readFileSync(path.join(GAS_DIR, 'ReportingSync.js'), 'utf8');
    expect(rsSrc).toContain('_assertValidReportEnquiryId');
    expect(rsSrc).toContain('reconcileIntegrity');

    const enqSrc = fs.readFileSync(path.join(GAS_DIR, 'Enquiry.js'), 'utf8');
    expect(enqSrc).toContain('Cannot update movement: Parent enquiry');
  });
});

describe('Phase 2A — Security Hardening (F-22, F-24, F-25, F-26, F-27)', () => {
  it('constantTimeEqual compares secrets accurately', () => {
    expect(FinanceUtils.constantTimeEqual('abc123', 'abc123')).toBe(true);
    expect(FinanceUtils.constantTimeEqual('abc123', 'abc124')).toBe(false);
    expect(FinanceUtils.constantTimeEqual('abc', 'abcd')).toBe(false);
    expect(FinanceUtils.constantTimeEqual('', '')).toBe(true);
  });

  it('removes all duplicate shadowed keys in Code.js and enforces F-22 session checks', () => {
    const codeSrc = fs.readFileSync(path.join(GAS_DIR, 'Code.js'), 'utf8');
    const start = codeSrc.indexOf('const ACTION_HANDLERS = {');
    const end = codeSrc.indexOf('\n};', start);
    const block = codeSrc.slice(start, end);
    const keys = Array.from(block.matchAll(/^\s*'([a-zA-Z0-9_.]+)'\s*:\s*function/gm)).map((m) => m[1]);
    const counts: Record<string, number> = {};
    for (const k of keys) counts[k] = (counts[k] || 0) + 1;
    const dups = Object.entries(counts).filter(([, c]) => c > 1);
    expect(dups).toEqual([]);

    for (const h of [
      "'bill.pending':",
      "'bill.pending.bootstrap':",
      "'bill.processed.bootstrap':",
      "'documents.auth':",
      "'trashbin.ensure':",
      "'integrity.reconcile':",
    ]) {
      const idx = block.indexOf(h);
      expect(idx).toBeGreaterThan(-1);
      const snippet = block.slice(idx, idx + 220);
      expect(snippet).toMatch(/SessionModule\.require(Session|Role)\(sessionToken/);
    }
    expect(codeSrc).toContain('FinanceUtils.constantTimeEqual');
  });

  it('hardens Auth.js, Session.js, DocumentService.js, DriveService.js, and next.config.mjs', () => {
    const authSrc = fs.readFileSync(path.join(GAS_DIR, 'Auth.js'), 'utf8');
    expect(authSrc).toContain("return 'v2$' + iters + '$' + current");
    expect(authSrc).toContain('deleteAllSessionsForUser(user.id)');
    expect(authSrc).toContain('FinanceUtils.constantTimeEqual');

    const sessSrc = fs.readFileSync(path.join(GAS_DIR, 'Session.js'), 'utf8');
    expect(sessSrc).toContain("headers.indexOf('token')");
    expect(sessSrc).toContain("headers.indexOf('userId')");

    const docSrc = fs.readFileSync(path.join(GAS_DIR, 'DocumentService.js'), 'utf8');
    expect(docSrc).toContain('ALLOWED_MIME_TYPES');
    expect(docSrc).toContain('MAX_UPLOAD_BYTES');

    const drvSrc = fs.readFileSync(path.join(GAS_DIR, 'DriveService.js'), 'utf8');
    expect(drvSrc).toContain('MAX_SHEET_BASE64_CHARS');
    expect(drvSrc).toContain('STORAGE_LIMIT_EXCEEDED');

    const nextCfg = fs.readFileSync(path.join(RC, 'web/next.config.mjs'), 'utf8');
    expect(nextCfg).toContain('X-Content-Type-Options');
    expect(nextCfg).toContain('Strict-Transport-Security');
    expect(nextCfg).toContain('X-Frame-Options');
  });
});
