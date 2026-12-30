import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const REPO_ROOT = path.resolve(process.cwd(), '..');

function loadFinanceAndPayments(bills: any[], payments: any[], clients: any[] = []) {
  const finSrc = fs.readFileSync(path.join(REPO_ROOT, 'appsscript/Finance.js'), 'utf8');
  const paySrc = fs.readFileSync(path.join(REPO_ROOT, 'appsscript/Payments.js'), 'utf8');
  const sandbox: Record<string, any> = {
    console: { warn: vi.fn(), error: vi.fn(), log: vi.fn() },
    Date, Math, JSON, String, Number, Array, Object, RegExp, Error, isNaN, isFinite, parseInt, parseFloat,
    SheetRepo: {
      getAllRows: (name: string) => {
        if (name === 'bills') return bills;
        if (name === 'bill_payments') return payments;
        if (name === 'clients') return clients;
        return [];
      },
      getRowById: (name: string, id: string) => (name === 'bills' ? bills.find((b) => b.id === id) : null),
      updateRow: vi.fn(),
      insertRow: vi.fn(),
      deleteRow: vi.fn(),
      withScriptLock: (_k: string, fn: () => any) => fn(),
    },
    SessionModule: { requireSession: vi.fn() },
    AuditModule: { writeAuditLog: vi.fn() },
  };
  vm.createContext(sandbox);
  vm.runInContext(finSrc + '\n' + paySrc + '\n;__fin=FinanceUtils;__pay=PaymentsModule;', sandbox);
  return { FinanceUtils: sandbox.__fin, PaymentsModule: sandbox.__pay };
}

describe('2026-12-28 Financial Reconciliation & Ledger-Derived Outstanding Rules', () => {
  it('computes integer-paise totals accurately for partial, full, multiple, and overpayments', () => {
    const { FinanceUtils } = loadFinanceAndPayments([], []);

    // Partial payment
    const partial = FinanceUtils.computeBillTotals({
      totalAmount: 28000,
      payments: [{ amount: 10000 }],
    });
    expect(partial.pendingAmount).toBe(18000);
    expect(partial.outstandingAmount).toBe(18000);
    expect(partial.paymentStatus).toBe('PARTIAL');

    // Multiple payments -> full payment with decimal/paise precision (0.1 + 0.2 === 0.3)
    const full = FinanceUtils.computeBillTotals({
      totalAmount: 0.3,
      payments: [{ amount: 0.1 }, { amount: 0.2 }],
    });
    expect(full.paidPaise).toBe(30);
    expect(full.pendingPaise).toBe(0);
    expect(full.paymentStatus).toBe('PAID');

    // Overpayment clamped safely to 0 pending + tracked overpaidPaise
    const over = FinanceUtils.computeBillTotals({
      totalAmount: 1000,
      payments: [{ amount: 1250.5 }],
    });
    expect(over.pendingAmount).toBe(0);
    expect(over.overpaidAmount).toBe(250.5);
    expect(over.paymentStatus).toBe('PAID');

    // Soft-deleted payment (reversal) excluded from paid sum
    const reversed = FinanceUtils.computeBillTotals({
      totalAmount: 5000,
      payments: [
        { amount: 2000 },
        { amount: 3000, deletedAt: '2026-12-28T00:00:00Z' },
      ],
    });
    expect(reversed.paidAmount).toBe(2000);
    expect(reversed.pendingAmount).toBe(3000);
    expect(reversed.paymentStatus).toBe('PARTIAL');

    // Soft-deleted UAT / orphan bill_items excluded from active bill totals
    const withDeletedItems = FinanceUtils.computeBillTotals({
      items: [
        { id: 'BIT-LIVE-1', amount: 25000 },
        { id: 'BIT-OP-4F386FDB6E3E3A2A-1', amount: 99999, deletedAt: '2026-12-27T10:00:00Z' },
      ],
      payments: [],
    });
    expect(withDeletedItems.totalAmount).toBe(25000);
    expect(withDeletedItems.pendingAmount).toBe(25000);
  });

  it('rejects invalid totals cleanly and handles missing payment ledger without coercing blank outstanding to 0', () => {
    const { FinanceUtils, PaymentsModule } = loadFinanceAndPayments(
      [
        {
          id: 'BIL-BLANK-1',
          billNumber: '2/2026-27',
          status: 'PROCESSED',
          clientId: 'CLI-1',
          billingDate: '2026-12-01',
          totalAmount: 30000,
          paidAmount: '',
          pendingAmount: '',
          outstandingAmount: '',
        },
        {
          id: 'BIL-10001',
          billNumber: '1/2026-27',
          status: 'PROCESSED',
          clientId: 'CLI-1',
          billingDate: '2026-11-01',
          totalAmount: 20000,
          paidAmount: 0,
          pendingAmount: 21000,
          outstandingAmount: 21000,
        },
      ],
      [],
      [{ id: 'CLI-1', name: 'Test Client' }]
    );

    expect(() =>
      FinanceUtils.computeBillTotals({ totalAmount: 'INVALID_NUM', payments: [] })
    ).toThrow();

    // Ageing report MUST NOT coerce blank outstanding to 0 AND MUST NOT trust conflicting cached 21000!
    const ageing = PaymentsModule.ageing({}, undefined);
    expect(ageing.summary.totalOverdueBills).toBe(2);
    expect(ageing.summary.totalPending).toBe(50000); // 30000 + 20000 (NOT 0 + 21000!)

    // validateBillInvariants flags BIL-10001 conflict
    const check = FinanceUtils.validateBillInvariants(
      { totalAmount: 20000, paidAmount: 0, pendingAmount: 21000, outstandingAmount: 21000 },
      [],
      []
    );
    expect(check.valid).toBe(false);
    expect(check.mismatches.map((m: any) => m.field)).toContain('outstandingAmount');
  });

  it('excludes soft-deleted bills and applies ledger payments over stale cached paidAmount in ageing report', () => {
    const { PaymentsModule } = loadFinanceAndPayments(
      [
        {
          id: 'BIL-LIVE',
          billNumber: '5/2026-27',
          status: 'PROCESSED',
          clientId: 'CLI-1',
          billingDate: '2026-12-10',
          totalAmount: 10000,
          paidAmount: 0, // stale cache
          outstandingAmount: 10000, // stale cache
        },
        {
          id: 'BIL-DRAFT',
          billNumber: '',
          status: 'DRAFT',
          clientId: 'CLI-1',
          billingDate: '2026-12-10',
          totalAmount: 25000,
        },
        {
          id: 'BIL-DEL',
          billNumber: '6/2026-27',
          status: 'PROCESSED',
          clientId: 'CLI-1',
          billingDate: '2026-12-10',
          totalAmount: 50000,
          deletedAt: '2026-12-11T00:00:00Z',
        },
      ],
      [
        { id: 'PAY-1', billId: 'BIL-LIVE', amount: 4000 },
        { id: 'PAY-REV', billId: 'BIL-LIVE', amount: 6000, deletedAt: '2026-12-12T00:00:00Z' },
      ],
      [{ id: 'CLI-1', name: 'Test Client' }]
    );

    const ageing = PaymentsModule.ageing({}, undefined);
    expect(ageing.summary.totalOverdueBills).toBe(1);
    expect(ageing.summary.totalPending).toBe(6000); // 10000 - 4000 active payment
  });

  it('flags balanceReconciliationConflict in billDataMapper without altering authoritative total', () => {
    const mapperSrc = fs.readFileSync(path.join(REPO_ROOT, 'web/lib/server/pdf/billDataMapper.ts'), 'utf8');
    expect(mapperSrc).toContain('computedOutstandingPaise = Math.max(0, finalGrandTotalPaise - paidPaise)');
    expect(mapperSrc).toContain('balanceReconciliationConflict');
    expect(mapperSrc).toContain('storedOutstandingAmount');
  });
});
