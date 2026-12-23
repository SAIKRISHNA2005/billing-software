import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function loadReportsModule(tables: Record<string, any[]>) {
  const financeCode = fs.readFileSync(
    path.resolve(process.cwd(), '../appsscript/Finance.js'),
    'utf8'
  );
  const reportsCode = fs.readFileSync(
    path.resolve(process.cwd(), '../appsscript/Reports.js'),
    'utf8'
  );
  const sandbox: any = {
    module: { exports: {} },
    SheetRepoModule: {
      getAllRows: (name: string) => tables[name] || [],
    },
    Utilities: {
      formatDate: (d: Date) => d.toISOString().slice(0, 10),
    },
    Session: {
      getScriptTimeZone: () => 'Asia/Kolkata',
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(financeCode, sandbox);
  sandbox.FinanceUtils = sandbox.module.exports;
  sandbox.module = { exports: {} };
  vm.runInContext(reportsCode, sandbox);
  return sandbox.module.exports;
}

describe('ReportsModule.getBillingReport integer-paise payment reconciliation', () => {
  const tables = {
    companies: [
      { id: 'CMP-1', name: 'Alpha Co' },
      { id: 'CMP-2', name: 'Beta Co' },
    ],
    clients: [
      { id: 'CLI-1', name: 'Client One' },
      { id: 'CLI-2', name: 'Client Two' },
    ],
    bills: [
      { id: 'B1', billNumber: '1/2026-27', financialYear: '2026-27', billingDate: '2026-12-01', companyId: 'CMP-1', clientId: 'CLI-1', status: 'PROCESSED', totalAmount: 100.1 },
      { id: 'B2', billNumber: '2/2026-27', financialYear: '2026-27', billingDate: '2026-12-02', companyId: 'CMP-1', clientId: 'CLI-1', status: 'PROCESSED', totalAmount: 200.2 },
      { id: 'B3', billNumber: '3/2026-27', financialYear: '2026-27', billingDate: '2026-12-03', companyId: 'CMP-2', clientId: 'CLI-2', status: 'PROCESSED', totalAmount: 300.0 },
      { id: 'B4', billNumber: '4/2026-27', financialYear: '2026-27', billingDate: '2026-12-04', companyId: 'CMP-2', clientId: 'CLI-2', status: 'PROCESSED', totalAmount: 150.0, deletedAt: '2026-12-04T00:00:00Z' },
    ],
    bill_payments: [
      // B1: unpaid (only a deleted payment)
      { id: 'P0', billId: 'B1', amount: 50, deletedAt: '2026-12-02T00:00:00Z' },
      // B2: multiple partial payments
      { id: 'P1', billId: 'B2', amount: 50.1 },
      { id: 'P2', billId: 'B2', amount: 50.1 },
      // B3: fully paid
      { id: 'P3', billId: 'B3', amount: 300.0 },
    ],
  };

  it('aggregates active payments, excludes deleted payments, and avoids float drift', () => {
    const Reports = loadReportsModule(tables);
    const res = Reports.getBillingReport({});
    expect(res.totals.totalBills).toBe(3);
    expect(res.totals.totalBilled).toBe(600.3);
    expect(res.totals.totalPaid).toBe(400.2);
    expect(res.totals.totalBalance).toBe(200.1);

    const b1 = res.items.find((x: any) => x.id === 'B1');
    const b2 = res.items.find((x: any) => x.id === 'B2');
    const b3 = res.items.find((x: any) => x.id === 'B3');
    expect(b1.paidAmount).toBe(0);
    expect(b1.balanceAmount).toBe(100.1);
    expect(b2.paidAmount).toBe(100.2);
    expect(b2.balanceAmount).toBe(100);
    expect(b3.paidAmount).toBe(300);
    expect(b3.balanceAmount).toBe(0);
  });

  it('respects companyId and date filters for totals', () => {
    const Reports = loadReportsModule(tables);
    const res = Reports.getBillingReport({ companyId: 'CMP-1', dateFrom: '2026-12-02', dateTo: '2026-12-02' });
    expect(res.totals.totalBills).toBe(1);
    expect(res.totals.totalBilled).toBe(200.2);
    expect(res.totals.totalPaid).toBe(100.2);
    expect(res.totals.totalBalance).toBe(100);
  });
});
