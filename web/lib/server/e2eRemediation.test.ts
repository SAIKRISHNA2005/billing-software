// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { NextRequest } from 'next/server';
import { normalizeVendorReportResponse } from '@/lib/utils/vendorReport';
import {
  fetchAllBillsPages,
  sumPendingReceivablesINR,
  enrichPaymentClientNames,
} from '@/lib/utils/billingPayments';
import { parseJsonObject } from '@/lib/server/validation';

const APPS_DIR = path.resolve(process.cwd(), '..', 'appsscript');
const WEB_DIR = process.cwd();

function loadGas(fileName: string, sandbox: Record<string, unknown>, exportExpr: string) {
  const code = fs.readFileSync(path.join(APPS_DIR, fileName), 'utf8');
  const ctx = vm.createContext({ console, Math, Date, Number, String, Array, Object, Set, JSON, RegExp, Error, parseInt, parseFloat, isFinite, isNaN, ...sandbox });
  return vm.runInContext(`${code}\n;(${exportExpr});`, ctx, { filename: fileName });
}

// ---------------------------------------------------------------------------
// QA-E2E-006: Vendor Report singular/plural contract normalization
// ---------------------------------------------------------------------------
describe('QA-E2E-006: normalizeVendorReportResponse', () => {
  it('maps canonical singular backend keys (grandTotal, vehicleCount, tripCount)', () => {
    const res = normalizeVendorReportResponse({
      rows: [
        { vendorId: 'V1', vendorName: 'Alpha', vehicleCount: 3, tripCount: 7, advance: 1000, diesel: 2000, halting: 500, extraAdvance: 200, bonus: 100, totalAmount: 3800, paid: 1800, pending: 2000 },
        { vendorId: 'V2', vendorName: 'Beta', vehicleCount: 1, tripCount: 2, advance: 500, diesel: 0, halting: 0, extraAdvance: 0, bonus: 0, totalAmount: 500, paid: 1500, pending: -1000 },
      ],
      grandTotal: {
        vehicleCount: 4, tripCount: 9, advance: 1500, diesel: 2000, halting: 500, extraAdvance: 200, bonus: 100,
        totalAmount: 4300, paid: 3300, pending: 1000, grossPending: 2000, overpaidCredit: -1000,
      },
    });
    expect(res.rows[0].vehicleCount).toBe(3);
    expect(res.rows[0].tripCount).toBe(7);
    expect(res.grandTotal?.totalAmount).toBe(4300);
    expect(res.grandTotal?.paid).toBe(3300);
    expect(res.grandTotal?.pending).toBe(1000);
    expect(res.grandTotal?.grossPending).toBe(2000);
    expect(res.grandTotal?.overpaidCredit).toBe(-1000);
    expect(res.grandTotal?.vehicleCount).toBe(4);
    expect(res.grandTotal?.tripCount).toBe(9);
  });

  it('handles empty and null responses safely', () => {
    expect(normalizeVendorReportResponse(null)).toEqual({ rows: [], grandTotal: null });
    expect(normalizeVendorReportResponse({ rows: [], grandTotal: { vehicleCount: 0, tripCount: 0, totalAmount: 0, paid: 0, pending: 0 } }).rows).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// QA-E2E-004 & QA-E2E-005: Multi-page bills + exact paise + clientName enrich
// ---------------------------------------------------------------------------
describe('QA-E2E-004 & QA-E2E-005: billingPayments helpers', () => {
  it('fetches bills across multiple pages (beyond page 1) and deduplicates', async () => {
    const page1 = Array.from({ length: 20 }, (_, i) => ({ id: `B-${i + 1}`, billNumber: `${i + 1}/2026-27`, status: 'PROCESSED', clientId: 'C1', clientName: 'Client One', pendingAmount: 100 }));
    const page2 = Array.from({ length: 20 }, (_, i) => ({ id: `B-${i + 21}`, billNumber: `${i + 21}/2026-27`, status: 'PROCESSED', clientId: 'C2', clientName: 'Client Two', pendingAmount: 200 }));
    const page3 = [{ id: 'B-41', billNumber: '41/2026-27', status: 'PROCESSED', clientId: 'C2', clientName: 'Client Two', pendingAmount: 300.55 }, { id: 'B-1', billNumber: '1/2026-27', status: 'PROCESSED', clientId: 'C1', clientName: 'Client One', pendingAmount: 100 }];

    const fetcher = vi.fn(async (page: number) => ({
      success: true,
      data: {
        items: page === 1 ? page1 : page === 2 ? page2 : page3,
        total: 41,
        page,
        limit: 20,
        totalPages: 3,
        clients: [{ id: 'C1', name: 'Client One' }, { id: 'C2', name: 'Client Two' }],
      },
    }));

    const out = await fetchAllBillsPages(fetcher, 20);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(out.bills).toHaveLength(41);
    expect(sumPendingReceivablesINR(out.bills)).toBe(6300.55);
  });

  it('ignores negative overpayments, excludes DRAFT bills, and avoids floating-point drift', () => {
    expect(sumPendingReceivablesINR([
      { id: '1', status: 'PROCESSED', pendingAmount: 0.1 },
      { id: '2', status: 'PROCESSED', pendingAmount: 0.2 },
      { id: '3', status: 'PROCESSED', pendingAmount: -10.2 },
      { id: '4', status: 'DRAFT', pendingAmount: 18400 },
    ])).toBe(0.3);
  });

  it('enriches blank clientName from billId, billNumber, or clientId and falls back cleanly', () => {
    const out = enrichPaymentClientNames(
      [
        { id: 'P1', billId: 'B1', clientName: '' },
        { id: 'P2', billNumber: '2/2026-27', clientName: '   ' },
        { id: 'P3', clientId: 'C3' },
        { id: 'P4', clientName: 'Already Set' },
        { id: 'P5' },
      ],
      [
        { id: 'B1', billNumber: '1/2026-27', clientName: 'Blue Dart' },
        { id: 'B2', billNumber: '2/2026-27', clientId: 'C2' },
      ],
      [
        { id: 'C2', name: 'TVS Logistics' },
        { id: 'C3', name: 'Kuehne Nagel' },
      ]
    );
    expect(out.map((p) => p.clientName)).toEqual(['Blue Dart', 'TVS Logistics', 'Kuehne Nagel', 'Already Set', '-']);
  });
});

// ---------------------------------------------------------------------------
// QA-E2E-001: /api/operations/completed default sortField
// ---------------------------------------------------------------------------
vi.mock('@/lib/server/session', () => ({ getSessionToken: vi.fn(async () => 'VALID_TOKEN') }));
vi.mock('@/lib/server/appsScriptClient', () => ({
  callAppsScript: vi.fn(async () => ({ success: true, data: { items: [] } })),
  getHttpStatusForApiResponse: () => 200,
}));

describe('QA-E2E-001: GET /api/operations/completed default sortField', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('defaults sortField to updatedAt (not rejected completedAt)', async () => {
    const { callAppsScript } = await import('@/lib/server/appsScriptClient');
    const { GET } = await import('@/app/api/operations/completed/route');
    const res = await GET(new NextRequest('http://127.0.0.1:3000/api/operations/completed'));
    expect(res.status).toBe(200);
    expect(callAppsScript).toHaveBeenCalledWith(
      'operations.completed',
      expect.objectContaining({ sortField: 'updatedAt', sortOrder: 'desc' }),
      'VALID_TOKEN'
    );
  });

  it('preserves explicit sortField query parameter', async () => {
    const { callAppsScript } = await import('@/lib/server/appsScriptClient');
    const { GET } = await import('@/app/api/operations/completed/route');
    await GET(new NextRequest('http://127.0.0.1:3000/api/operations/completed?sortField=freightAmount&sortOrder=asc'));
    expect(callAppsScript).toHaveBeenCalledWith(
      'operations.completed',
      expect.objectContaining({ sortField: 'freightAmount', sortOrder: 'asc' }),
      'VALID_TOKEN'
    );
  });
});

// ---------------------------------------------------------------------------
// VAL-02 / VAL-03: parseJsonObject helper
// ---------------------------------------------------------------------------
describe('VAL-02/VAL-03: parseJsonObject', () => {
  it('returns 400 INVALID_JSON on malformed, empty, null, or array bodies', async () => {
    for (const raw of ['{bad', '', 'null', '[1,2]', '"str"']) {
      const req = new Request('http://127.0.0.1:3000/api/test', { method: 'POST', body: raw });
      const res = await parseJsonObject(req);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.status).toBe(400);
        expect(res.body.errors[0].code).toBe('INVALID_JSON');
      }
    }
  });

  it('returns ok=true for valid JSON objects', async () => {
    const req = new Request('http://127.0.0.1:3000/api/test', { method: 'POST', body: '{"name":"QA"}' });
    const res = await parseJsonObject(req);
    expect(res).toEqual({ ok: true, data: { name: 'QA' } });
  });
});

// ---------------------------------------------------------------------------
// QA-E2E-002 / 003 / 005 / QA-UI-009 / VAL-04: GAS runtime VM tests
// ---------------------------------------------------------------------------
describe('GAS runtime regression tests (Vendor, Dashboard, Payments, Reports, MasterData)', () => {
  const financeMod = loadGas('Finance.js', {}, 'FinanceUtils');
  const vendorFinance = loadGas('VendorFinance.js', { FinanceUtils: financeMod }, 'VendorFinance');

  const sampleVendors = [
    { id: 'V-POS', name: 'Positive Vendor', active: true },
    { id: 'V-NEG', name: 'Overpaid Vendor', active: true },
    { id: 'V-INACT', name: 'Inactive Vendor', active: false },
    { id: 'V-DEL', name: 'Deleted Vendor', active: true, deletedAt: '2026-12-01T00:00:00Z' },
  ];
  const sampleEnquiries = [
    { id: 'E1', vendorId: 'V-POS', advanceAmount: 5000, extraAdvance: 0, dieselAmount: 2000, haltingAmount: 0, bonus: 0, date: '2026-12-01', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', stage: 'COMPLETED', freightAmount: 10000, companyId: 'C1' },
    { id: 'E2', vendorId: 'V-NEG', advanceAmount: 2000, extraAdvance: 0, dieselAmount: 0, haltingAmount: 0, bonus: 0, date: '2026-12-01', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', stage: 'COMPLETED', freightAmount: 5000, companyId: 'C1' },
    { id: 'E3', vendorId: 'V-INACT', advanceAmount: 9000, extraAdvance: 0, dieselAmount: 0, haltingAmount: 0, bonus: 0, date: '2026-12-01', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', stage: 'COMPLETED', freightAmount: 9000, companyId: 'C1' },
    { id: 'E4', vendorId: 'V-DEL', advanceAmount: 8000, extraAdvance: 0, dieselAmount: 0, haltingAmount: 0, bonus: 0, date: '2026-12-01', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', stage: 'COMPLETED', freightAmount: 8000, companyId: 'C1' },
    // Soft-deleted enquiry on V-POS MUST NOT be counted!
    { id: 'E-DELETED', vendorId: 'V-POS', advanceAmount: 99000, extraAdvance: 0, dieselAmount: 0, haltingAmount: 0, bonus: 0, deletedAt: '2026-12-02T00:00:00Z' },
  ];
  const sampleVendorPayments = [
    { id: 'VP1', vendorId: 'V-POS', amount: 2000, paymentDate: '2026-12-02' },
    { id: 'VP2', vendorId: 'V-NEG', amount: 3000, paymentDate: '2026-12-02' }, // overpaid by 1000
    // Soft-deleted payment on V-POS MUST NOT be subtracted!
    { id: 'VP-DELETED', vendorId: 'V-POS', amount: 5000, paymentDate: '2026-12-02', deletedAt: '2026-12-03T00:00:00Z' },
  ];

  const makeSheetMock = (rowsByName: Record<string, Array<Record<string, unknown>>>) => ({
    getSheet: (name: string) => {
      const rows = rowsByName[name] || [];
      const headers = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
      if (!headers.includes('deletedAt')) headers.push('deletedAt');
      if (!headers.includes('active')) headers.push('active');
      const data = [headers, ...rows.map((r) => headers.map((h) => (r[h] === undefined ? '' : r[h])))];
      return {
        getLastRow: () => data.length,
        getLastColumn: () => headers.length,
        getRange: (r: number, c: number, nr: number, nc: number) => ({
          getValues: () => data.slice(r - 1, r - 1 + nr).map((row) => row.slice(c - 1, c - 1 + nc)),
        }),
      };
    },
    getAllRows: (name: string, includeDeleted?: boolean) => {
      const rows = rowsByName[name] || [];
      return includeDeleted ? rows : rows.filter((r) => !r.deletedAt);
    },
    isRowActive: (row: Record<string, unknown>) => !(row?.active === false || String(row?.active || '').toLowerCase() === 'false'),
    getRowById: (name: string, id: string) => (rowsByName[name] || []).find((r) => r.id === id) || null,
    assertNoProtectedFields: () => {},
  });

  it('QA-E2E-002: Dashboard and Vendor Report agree on grossPending, overpaidCredit, netPending, excluding inactive/deleted', () => {
    const tables: Record<string, Array<Record<string, unknown>>> = {
      vendors: sampleVendors,
      enquiries: sampleEnquiries,
      vendor_payments: sampleVendorPayments,
      vehicles: [],
      bills: [],
      loading_expenses: [],
      general_expenses: [],
      companies: [{ id: 'C1', name: 'Comp One' }],
      clients: [],
    };
    const repo = makeSheetMock(tables);
    const sessionMod = { requireSession: () => ({ userId: 'U1', role: 'admin' }) };
    const fyMod = { getFinancialYear: () => '2026-27' };

    const VendorModule = loadGas('Vendor.js', {
      SheetRepo: repo,
      SessionModule: sessionMod,
      VendorFinance: vendorFinance,
      FinanceUtils: financeMod,
      requireSession: sessionMod.requireSession,
    }, 'VendorModule');

    const DashboardModule = loadGas('Dashboard.js', {
      SheetRepoModule: repo,
      FinanceUtils: financeMod,
      FinancialYearModule: fyMod,
      MasterDataModule: { getVehicleExpiryAlerts: () => [] },
    }, 'DashboardModule');

    const vRep = VendorModule.getVendorReport({}, 'TOK');
    const dash = DashboardModule.getDashboardSummary({});

    // V-POS: 7000 - 2000 = +5000; V-NEG: 2000 - 3000 = -1000; V-INACT & V-DEL excluded; E-DELETED & VP-DELETED excluded!
    expect(vRep.grandTotal.grossPending).toBe(5000);
    expect(vRep.grandTotal.overpaidCredit).toBe(-1000);
    expect(vRep.grandTotal.pending).toBe(4000);
    expect(dash.pendingVendorPayments).toBe(vRep.grandTotal.grossPending);
    expect(dash.vendorOverpaidCredit).toBe(vRep.grandTotal.overpaidCredit);
    expect(dash.netVendorBalance).toBe(vRep.grandTotal.pending);
  });

  it('QA-E2E-003 & QA-UI-009: Reports.js uses integer paise for company totalBilling and totalEnquiries on viewAll', () => {
    const todayIso = new Date().toISOString().split('T')[0];
    const tables: Record<string, Array<Record<string, unknown>>> = {
      enquiries: [
        { id: 'E1', companyId: 'C1', clientId: 'CL1', date: todayIso, createdAt: todayIso, stage: 'COMPLETED' },
        { id: 'E2', companyId: 'C1', clientId: 'CL1', date: '2026-01-01', createdAt: '2026-01-01', stage: 'ENQUIRY_CREATED' },
        { id: 'E3', companyId: 'C2', clientId: 'CL1', date: '2026-01-02', createdAt: '2026-01-02', stage: 'COMPLETED' },
      ],
      bills: [
        { id: 'B1', companyId: 'C1', clientId: 'CL1', status: 'PROCESSED', totalAmount: 0.1, billingDate: '2026-01-01' },
        { id: 'B2', companyId: 'C2', clientId: 'CL1', status: 'PROCESSED', totalAmount: 0.2, billingDate: todayIso },
      ],
      companies: [{ id: 'C1', name: 'Co1' }, { id: 'C2', name: 'Co2' }],
      clients: [{ id: 'CL1', name: 'Cli1' }],
      vehicles: [],
      drivers: [],
      containers: [],
      loading_expenses: [],
      general_expenses: [],
    };
    const ReportsModule = loadGas('Reports.js', { SheetRepoModule: makeSheetMock(tables), FinanceUtils: financeMod }, 'ReportsModule');

    const compRep = ReportsModule.getCompanyReport({});
    expect(compRep.totals.totalBilling).toBe(0.3);

    const dailyAll = ReportsModule.getDailyReport({ all: 'true' });
    expect(dailyAll.totalEnquiries).toBe(3);
    expect(dailyAll.billsGenerated).toBe(2);
    expect(dailyAll.totalBilling).toBe(0.3);
  });

  it('QA-E2E-005: Payments.list enriches blank clientName via clients/bills lookup', () => {
    const tables: Record<string, Array<Record<string, unknown>>> = {
      bill_payments: [
        { id: 'BP1', billId: 'B1', clientId: 'CL1', clientName: '', amount: 500, paymentDate: '2026-12-01' },
      ],
      bills: [{ id: 'B1', clientId: 'CL1', billNumber: '1/2026-27' }],
      clients: [{ id: 'CL1', name: 'Blue Dart Express' }],
    };
    const PaymentsModule = loadGas('Payments.js', {
      SheetRepo: makeSheetMock(tables),
      SessionModule: { requireSession: () => ({ userId: 'U1' }) },
      FinanceUtils: financeMod,
    }, 'PaymentsModule');
    const list = PaymentsModule.list({}, 'TOK');
    expect(list[0].clientName).toBe('Blue Dart Express');
  });

  it('VAL-04: MasterData.js throws "Company name is required." (no "companie" typo)', () => {
    const MasterDataModule = loadGas('MasterData.js', {
      SheetRepo: makeSheetMock({ companies: [] }),
      SessionModule: { requireSession: () => ({ userId: 'U1' }) },
      requireSession: () => ({ userId: 'U1' }),
    }, 'MasterDataModule');
    expect(() => MasterDataModule.create('companies', { name: '' }, 'TOK')).toThrow('Company name is required.');
  });
});

// ---------------------------------------------------------------------------
// QA-UI-006 / QA-UI-007 / QA-UI-010 / QA-UI-011 static contract checks
// ---------------------------------------------------------------------------
describe('UI regression contracts', () => {
  it('AppShell collapses sidebar below 1024px, prevents header wrapping, and avoids wrong ops highlight', () => {
    const src = fs.readFileSync(path.join(WEB_DIR, 'components', 'layout', 'AppShell.tsx'), 'utf8');
    expect(src).toContain('window.innerWidth < 1024');
    expect(src).toContain("whiteSpace: 'nowrap'");
    expect(src).toContain("if (pathname.startsWith('/operations/movement')) return ['/operations/movement'];");
    expect(src).toContain("if (pathname.startsWith('/operations')) return [];");
  });

  it('billing/ageing handles singular 1 Bill and trashbin uses environment-neutral copy + 2 decimals', () => {
    const ageing = fs.readFileSync(path.join(WEB_DIR, 'app', '(app)', 'billing', 'ageing', 'page.tsx'), 'utf8');
    expect(ageing).toContain("cnt === 1 ? 'Bill' : 'Bills'");
    const trash = fs.readFileSync(path.join(WEB_DIR, 'app', '(app)', 'trashbin', 'page.tsx'), 'utf8');
    expect(trash.toLowerCase()).not.toContain('production excel');
    expect(trash).toContain('maximumFractionDigits: 2');
  });
});
