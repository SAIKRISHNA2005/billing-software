import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const RC = path.resolve(process.cwd(), '..');

function makeFakeSheet(headers: string[], rows: unknown[][]) {
  const data = [headers, ...rows];
  return {
    getLastRow: () => data.length,
    getLastColumn: () => headers.length,
    getRange: (r: number, c: number, nr: number, nc: number) => ({
      getValues: () =>
        Array.from({ length: nr }, (_, ri) =>
          Array.from({ length: nc }, (_, ci) => data[r - 1 + ri]?.[c - 1 + ci] ?? '')
        ),
    }),
  };
}

function loadDashboardWithCache(sheetsMap: Record<string, ReturnType<typeof makeFakeSheet>>) {
  const store = new Map<string, string>();
  const cacheSpy = {
    get: vi.fn((k: string) => store.get(k) ?? null),
    put: vi.fn((k: string, v: string) => {
      store.set(k, v);
    }),
    remove: vi.fn((k: string) => {
      store.delete(k);
    }),
  };
  const getSheetSpy = vi.fn((name: string) => sheetsMap[name] || makeFakeSheet(['id'], []));
  const src = fs.readFileSync(path.join(RC, 'appsscript/Dashboard.js'), 'utf8');
  const finSrc = fs.readFileSync(path.join(RC, 'appsscript/Finance.js'), 'utf8');
  const sandbox: Record<string, unknown> = {
    Date,
    Math,
    JSON,
    String,
    Number,
    Array,
    Object,
    RegExp,
    Error,
    parseInt,
    parseFloat,
    isNaN,
    console: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
    module: { exports: {} },
    CacheService: { getScriptCache: () => cacheSpy },
    SheetRepoModule: { getSheet: getSheetSpy },
    FinancialYearModule: { getFinancialYear: () => '2026-27' },
    MasterDataModule: { getVehicleExpiryAlerts: () => [] },
  };
  vm.createContext(sandbox);
  vm.runInContext(`${finSrc}\n${src}\n;__dash = DashboardModule;`, sandbox);
  return { dash: sandbox.__dash as any, cacheSpy, getSheetSpy, store };
}

describe('DashboardModule — Short-TTL Cache & Consistency Guard (DEF-P102-03)', () => {
  it('serves repeated calls from CacheService with 0 sheet reads, and recomputes after invalidation or bypassCache', () => {
    const sheets = {
      enquiries: makeFakeSheet(['id', 'companyId', 'clientId', 'stage', 'freightAmount', 'haltingAmount', 'createdAt', 'date'], [['ENQ-1', 'C1', 'CL1', 'COMPLETED', 1000, 200, '2026-12-30T01:00:00Z', '2026-12-30']]),
      bills: makeFakeSheet(['id', 'billNumber', 'companyId', 'clientId', 'status', 'totalAmount', 'billingDate', 'processedAt'], [['BIL-1', '1/2026-27', 'C1', 'CL1', 'PROCESSED', 5000, '2026-12-30', '2026-12-30']]),
      loading_expenses: makeFakeSheet(['amount', 'expenseDate'], [[500, '2026-12-30']]),
      general_expenses: makeFakeSheet(['amount', 'expenseDate'], [[250, '2026-12-30']]),
      vendors: makeFakeSheet(['id'], [['VND-1']]),
      vendor_payments: makeFakeSheet(['vendorId', 'amount'], []),
      companies: makeFakeSheet(['id', 'name'], [['C1', 'Alpha']]),
      clients: makeFakeSheet(['id', 'name'], [['CL1', 'Beta']]),
    };

    const { dash, cacheSpy, getSheetSpy, store } = loadDashboardWithCache(sheets);

    // 1. Cold call computes live and writes cache
    const cold = dash.getDashboardSummary({ includeMetrics: true });
    expect(cold._perf.cacheHit).toBe(false);
    expect(cold._perf.sheetsRead).toBe(8);
    expect(cold.pendingBillsAmount).toBe(1200);
    expect(cacheSpy.put).toHaveBeenCalledTimes(1);
    const coldCalls = getSheetSpy.mock.calls.length;

    // 2. Warm call hits cache with zero Sheet reads and identical KPIs
    const warm = dash.getDashboardSummary({ includeMetrics: true });
    expect(warm._perf.cacheHit).toBe(true);
    expect(warm._perf.sheetsRead).toBe(0);
    expect(warm.pendingBillsAmount).toBe(1200);
    expect(getSheetSpy.mock.calls.length).toBe(coldCalls);

    // 3. Invalidating cache forces recomputation on next call
    dash.invalidateSummaryCache();
    expect(cacheSpy.remove).toHaveBeenCalledWith('tms_dashboard_summary_v1');
    const afterInv = dash.getDashboardSummary({ includeMetrics: true });
    expect(afterInv._perf.cacheHit).toBe(false);
    expect(afterInv._perf.sheetsRead).toBe(8);

    // 4. Stale date entry in cache is rejected (midnight rollover safety)
    store.set('tms_dashboard_summary_v1', JSON.stringify({ computedDate: '1999-01-01', summary: { pendingBillsAmount: 999999 } }));
    const rollover = dash.getDashboardSummary({ includeMetrics: true });
    expect(rollover._perf.cacheHit).toBe(false);
    expect(rollover.pendingBillsAmount).toBe(1200);

    // 5. bypassCache always reads live
    const bypassed = dash.getDashboardSummary({ includeMetrics: true, bypassCache: true });
    expect(bypassed._perf.cacheHit).toBe(false);
  });

  it('wires SheetRepo write paths to invalidateDashboardCache', () => {
    const repoSrc = fs.readFileSync(path.join(RC, 'appsscript/SheetRepo.js'), 'utf8');
    expect(repoSrc).toContain('invalidateDashboardCache');
    expect(repoSrc).toContain("var DASHBOARD_CACHE_KEY = 'tms_dashboard_summary_v1'");
    expect((repoSrc.match(/this\.invalidateDashboardCache\(sheetName\)/g) || []).length).toBeGreaterThanOrEqual(4);
  });
});
