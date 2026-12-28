// @vitest-environment node
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import {
  assertNotProductionForSyntheticWrite,
  isSyntheticPayload,
  PRODUCTION_MASTER_DB_ID,
  PRODUCTION_SCRIPT_ID,
} from './envGuard';

function loadGasModule(filename: string, extraGlobals: Record<string, any> = {}) {
  const fullPath = path.resolve(process.cwd(), '..', 'appsscript', filename);
  const code = fs.readFileSync(fullPath, 'utf8');
  const ctx = vm.createContext({
    console,
    Date,
    Math,
    JSON,
    Number,
    String,
    Array,
    Object,
    RegExp,
    Error,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    module: { exports: {} },
    exports: {},
    ...extraGlobals,
  });
  vm.runInContext(code, ctx, { filename });
  return ctx.module.exports;
}

describe('Phase C: Production Synthetic Write Guard', () => {
  it('detects synthetic UAT markers reliably', () => {
    expect(isSyntheticPayload({ comments: 'UAT-PROD-20261227-R1-E1' })).toBe(true);
    expect(isSyntheticPayload({ id: 'UAT_123' })).toBe(true);
    expect(isSyntheticPayload({ name: 'VALEO INDIA PVT LTD' })).toBe(false);
  });

  it('blocks synthetic writes targeting Production DB, Script ID, or host', () => {
    expect(() =>
      assertNotProductionForSyntheticWrite({
        targetSpreadsheetId: PRODUCTION_MASTER_DB_ID,
        payload: { comments: 'UAT-PROD-20261228-X' },
      })
    ).toThrow(/PROD_SYNTHETIC_WRITE_BLOCKED/);

    expect(() =>
      assertNotProductionForSyntheticWrite({
        targetScriptId: PRODUCTION_SCRIPT_ID,
        payload: { id: 'TEST-123' },
      })
    ).toThrow(/PROD_SYNTHETIC_WRITE_BLOCKED/);

    expect(() =>
      assertNotProductionForSyntheticWrite({
        targetUrl: 'https://billingsoft-sage.vercel.app/api/enquiries',
        payload: { vehicleNumber: 'UAT-V1' },
      })
    ).toThrow(/PROD_SYNTHETIC_WRITE_BLOCKED/);
  });

  it('allows synthetic writes against Staging DB and normal business writes against Production', () => {
    expect(() =>
      assertNotProductionForSyntheticWrite({
        targetSpreadsheetId: '1vlq3NRnUa2EMl3Sy7gBcMUgOcBqigNpR_tY2cS-LRZA',
        payload: { comments: 'UAT-STG-20261228-1' },
      })
    ).not.toThrow();

    expect(() =>
      assertNotProductionForSyntheticWrite({
        targetSpreadsheetId: PRODUCTION_MASTER_DB_ID,
        payload: { companyName: 'VALEO INDIA PVT LTD', containerNumber: 'MSKU1234567' },
      })
    ).not.toThrow();
  });
});

describe('Phase D: Vendor.js Date Filter Matrix (Asia/Kolkata & Exact Paise)', () => {
  const sampleVendors = [{ id: 'V1', name: 'Alpha Fleets', isActive: true }];
  const sampleEnquiries = [
    { id: 'E1', vendorId: 'V1', date: '2026-01-01', advance: 100.1, diesel: 200.2, halting: 0, extraAdvance: 0, bonus: 0 },
    { id: 'E2', vendorId: 'V1', date: '2026-02-28', advance: 50, diesel: 0, halting: 0, extraAdvance: 0, bonus: 0 },
    { id: 'E3', vendorId: 'V1', date: '2026-03-31', advance: 75, diesel: 0, halting: 0, extraAdvance: 0, bonus: 0 },
    { id: 'E4', vendorId: 'V1', date: '2026-04-01', advance: 100, diesel: 0, halting: 0, extraAdvance: 0, bonus: 0 },
    { id: 'E5', vendorId: 'V1', date: '2024-02-29', advance: 25, diesel: 0, halting: 0, extraAdvance: 0, bonus: 0 },
    // Midnight IST boundary: 2026-12-27T18:30:00Z === 2026-12-28 00:00:00 IST!
    { id: 'E6', vendorId: 'V1', date: '2026-12-27T18:30:00.000Z', advance: 300, diesel: 0, halting: 0, extraAdvance: 0, bonus: 0 },
    { id: 'E_DEL', vendorId: 'V1', date: '2026-06-15', deletedAt: '2026-06-16T00:00:00Z', advance: 9999 },
  ];
  const samplePayments = [
    { id: 'P1', vendorId: 'V1', paymentDate: '01-01-2026', amount: 50.05 },
    { id: 'P2', vendorId: 'V1', paymentDate: '2026-12-27T19:00:00.000Z', amount: 100 }, // 2026-12-28 IST!
    { id: 'P_DEL', vendorId: 'V1', paymentDate: '01-01-2026', deletedAt: '2026-01-02', amount: 5000 },
  ];

  function createVendor() {
    const code = fs.readFileSync(path.resolve(process.cwd(), '..', 'appsscript', 'Vendor.js'), 'utf8');
    const ctx = vm.createContext({
      console, Date, Math, JSON, Number, String, Array, Object, RegExp, Error, Set, parseInt, parseFloat, isNaN, isFinite,
      requireSession: () => ({ userId: 'USR-001' }),
      SheetRepo: {
        getAllRows: (s: string) => (s === 'vendors' ? sampleVendors : s === 'enquiries' ? sampleEnquiries : s === 'vendor_payments' ? samplePayments : []),
        isRowActive: (r: any) => !r.deletedAt,
      },
      VendorFinance: {
        computeVendorPayable: (e: any) => {
          const adv = Number(e.advance) || 0;
          const dsl = Number(e.diesel) || 0;
          const halt = Number(e.halting) || 0;
          const ext = Number(e.extraAdvance) || 0;
          const bon = Number(e.bonus) || 0;
          const total = Math.round((adv + dsl + halt + ext + bon) * 100) / 100;
          return { advance: adv, diesel: dsl, halting: halt, extraAdvance: ext, bonus: bon, totalPayable: total };
        },
      },
      module: { exports: {} },
    });
    vm.runInContext(code + '\nmodule.exports = VendorModule;', ctx);
    return ctx.module.exports;
  }

  it('supports ISO YYYY-MM-DD and DD-MM-YYYY identically without 1906 bug', () => {
    const VM = createVendor();
    const iso = VM.getVendorReport({ fromDate: '2026-01-01', toDate: '2026-12-31' }, 'tok');
    const dmy = VM.getVendorReport({ fromDate: '01-01-2026', toDate: '31-12-2026' }, 'tok');
    expect(iso.rows.length).toBe(1);
    expect(iso.rows[0].tripCount).toBe(5); // E1, E2, E3, E4, E6 (excludes E5 2024 & E_DEL)
    expect(iso.rows[0].totalAmount).toBe(825.3); // 300.3 + 50 + 75 + 100 + 300
    expect(iso.rows[0].paid).toBe(150.05); // P1 + P2 (excludes P_DEL)
    expect(dmy.rows[0]).toEqual(iso.rows[0]);
  });

  it('handles start-only, end-only, same-day, no filters, and empty result', () => {
    const VM = createVendor();
    expect(VM.getVendorReport({}, 'tok').rows[0].tripCount).toBe(6);
    expect(VM.getVendorReport({ fromDate: '2026-04-01' }, 'tok').rows[0].tripCount).toBe(2); // E4, E6
    expect(VM.getVendorReport({ toDate: '2026-02-28' }, 'tok').rows[0].tripCount).toBe(3); // E5, E1, E2
    expect(VM.getVendorReport({ fromDate: '2026-03-31', toDate: '2026-03-31' }, 'tok').rows[0].tripCount).toBe(1);
    expect(VM.getVendorReport({ fromDate: '2027-01-01', toDate: '2027-01-02' }, 'tok').rows.length).toBe(0);
  });

  it('handles FY boundary, leap day, and Asia/Kolkata midnight boundary accurately', () => {
    const VM = createVendor();
    expect(VM.getVendorReport({ fromDate: '2026-04-01', toDate: '2027-03-31' }, 'tok').rows[0].tripCount).toBe(2);
    expect(VM.getVendorReport({ fromDate: '2024-02-29', toDate: '2024-02-29' }, 'tok').rows[0].tripCount).toBe(1);
    // E6 (2026-12-27T18:30:00Z) and P2 (2026-12-27T19:00:00Z) must land on 2026-12-28 IST, NOT 2026-12-27!
    const dec28 = VM.getVendorReport({ fromDate: '2026-12-28', toDate: '2026-12-28' }, 'tok');
    expect(dec28.rows[0].tripCount).toBe(1);
    expect(dec28.rows[0].paid).toBe(100);
    const dec27 = VM.getVendorReport({ fromDate: '2026-12-27', toDate: '2026-12-27' }, 'tok');
    expect(dec27.rows.length).toBe(0);
  });

  it('rejects invalid dates and reversed ranges with VALIDATION_ERROR', () => {
    const VM = createVendor();
    expect(() => VM.getVendorReport({ fromDate: '31-02-2026' }, 'tok')).toThrow(/VALIDATION_ERROR/);
    expect(() => VM.getVendorReport({ toDate: 'not-a-date' }, 'tok')).toThrow(/VALIDATION_ERROR/);
    expect(() => VM.getVendorReport({ fromDate: '2026-05-01', toDate: '2026-04-01' }, 'tok')).toThrow(/VALIDATION_ERROR/);
  });
});

describe('Phase D: Reports.js Daily Report Date Filter & IST Boundary Matrix', () => {
  const enquiries = [
    { id: 'E1', createdAt: '2026-12-27T18:30:00.000Z', bookingDate: '2026-12-28', companyId: 'C1', clientId: 'CL1', stage: 'COMPLETED', completedAt: '2026-12-28T09:00:00.000Z', freightAmount: 1000 },
    { id: 'E2', createdAt: '2026-12-27T10:00:00.000Z', bookingDate: '2026-12-27', companyId: 'C1', clientId: 'CL1', stage: 'ENQUIRY_CREATED', freightAmount: 500 },
  ];
  const bills = [
    { id: 'B1', billNumber: '1/2026-27', status: 'PROCESSED', processedAt: '2026-12-27T19:00:00.000Z', billingDate: '2026-12-28', totalAmount: 1000 },
  ];
  const R = loadGasModule('Reports.js', {
    SheetRepoModule: {
      getAllRows: (s: string) => {
        if (s === 'enquiries') return enquiries;
        if (s === 'bills') return bills;
        if (s === 'companies') return [{ id: 'C1', name: 'Co1' }];
        if (s === 'clients') return [{ id: 'CL1', name: 'Cl1' }];
        return [];
      },
    },
  });

  it('places UTC 18:30Z on the next IST day and does NOT silently fall back to all records on empty date', () => {
    const dec28 = R.getDailyReport({ date: '2026-12-28' });
    expect(dec28.totalEnquiries).toBe(1);
    expect(dec28.billsGenerated).toBe(1);
    expect(dec28.totalBilling).toBe(1000);
    expect(dec28.isShowingAll).toBe(false);

    const empty = R.getDailyReport({ date: '2026-12-20' });
    expect(empty.totalEnquiries).toBe(0);
    expect(empty.billsGenerated).toBe(0);
    expect(empty.totalBilling).toBe(0);
    expect(empty.isShowingAll).toBe(false);
  });

  it('supports inclusive fromDate/toDate range, all=true, and rejects invalid/reversed ranges', () => {
    const range = R.getDailyReport({ fromDate: '27-12-2026', toDate: '28-12-2026' });
    expect(range.totalEnquiries).toBe(2);
    expect(range.billsGenerated).toBe(1);

    const all = R.getDailyReport({ all: 'true' });
    expect(all.isShowingAll).toBe(true);
    expect(all.totalEnquiries).toBe(2);

    expect(() => R.getDailyReport({ date: '31-02-2026' })).toThrow(/VALIDATION_ERROR/);
    expect(() => R.getDailyReport({ fromDate: '2026-12-30', toDate: '2026-12-20' })).toThrow(/VALIDATION_ERROR/);
  });
});
