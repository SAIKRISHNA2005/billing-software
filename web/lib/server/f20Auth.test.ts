import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import vm from 'vm';

const RC_APPSSCRIPT = path.resolve(__dirname, '../../../appsscript');

function loadF20Handlers() {
  const code = fs.readFileSync(path.join(RC_APPSSCRIPT, 'Code.js'), 'utf8');

  const spies = {
    getBill: vi.fn((id: string) => ({ id, status: 'PROCESSED' })),
    listBills: vi.fn((p: unknown) => ({ items: [], filter: p })),
    getDailyReport: vi.fn((p: unknown) => ({ totalEnquiries: 0, filter: p })),
    getCompanyReport: vi.fn((p: unknown) => ({ companies: [], filter: p })),
    getBillingReport: vi.fn((p: unknown) => ({ items: [], totals: {}, filter: p })),
    exportMasterXlsx: vi.fn(() => ({ fileName: 'master.xlsx' })),
    exportReportCsv: vi.fn((p: unknown) => ({ csv: 'a,b', filter: p })),
  };

  const sandbox: Record<string, any> = {
    BillingModule: {
      getBill: spies.getBill,
      listBills: spies.listBills,
    },
    ReportsModule: {
      getDailyReport: spies.getDailyReport,
      getCompanyReport: spies.getCompanyReport,
      getBillingReport: spies.getBillingReport,
    },
    ExportModule: {
      exportMasterXlsx: spies.exportMasterXlsx,
      exportReportCsv: spies.exportReportCsv,
    },
    SessionModule: {
      requireSession: (tok: unknown) => {
        if (!tok || typeof tok !== 'string' || tok.trim() === '') {
          const err: any = new Error('Authentication required: No session token provided.');
          err.code = 'UNAUTHORIZED';
          throw err;
        }
        if (tok === 'expired-tok' || tok === 'invalid-tok') {
          const err: any = new Error('Session invalid or expired.');
          err.code = 'UNAUTHORIZED';
          throw err;
        }
        return { userId: tok === 'admin-tok' ? 'USR-ADMIN' : 'USR-OP', role: tok === 'admin-tok' ? 'admin' : 'operator' };
      },
    },
  };

  const startMarker = "'bill.get':";
  const endMarker = '// PDF Module Action (Phase 14)';
  const startIdx = code.indexOf(startMarker);
  const endIdx = code.indexOf(endMarker);
  expect(startIdx).toBeGreaterThan(-1);
  expect(endIdx).toBeGreaterThan(startIdx);

  const block = code.slice(startIdx, endIdx);
  // Extract the 7 target handlers from the real Code.js source
  const billBlockMatch = block.match(/'bill\.get':[\s\S]*?'bill\.list':[\s\S]*?\},/);
  const reportsExportMatch = block.match(/'reports\.daily':[\s\S]*?'export\.reportCsv':[\s\S]*?\},/);
  expect(billBlockMatch).toBeTruthy();
  expect(reportsExportMatch).toBeTruthy();

  const snippet = `const H = {\n${billBlockMatch![0]}\n${reportsExportMatch![0]}\n}; this.__H = H;`;
  vm.runInNewContext(snippet, sandbox);

  return { handlers: sandbox.__H as Record<string, (p: any, t: any) => any>, spies, code };
}

describe('F-20 Apps Script Defense-in-Depth Session Authorization', () => {
  const cases: Array<{
    action: string;
    spyKey: keyof ReturnType<typeof loadF20Handlers>['spies'];
    payload: Record<string, unknown>;
    expected: Record<string, unknown>;
  }> = [
    { action: 'bill.get', spyKey: 'getBill', payload: { id: 'BIL-1' }, expected: { id: 'BIL-1', status: 'PROCESSED' } },
    { action: 'bill.list', spyKey: 'listBills', payload: { limit: 10 }, expected: { items: [], filter: { limit: 10 } } },
    { action: 'reports.daily', spyKey: 'getDailyReport', payload: { all: true }, expected: { totalEnquiries: 0, filter: { all: true } } },
    { action: 'reports.company', spyKey: 'getCompanyReport', payload: { companyId: 'CMP-1' }, expected: { companies: [], filter: { companyId: 'CMP-1' } } },
    { action: 'reports.billing', spyKey: 'getBillingReport', payload: { status: 'PROCESSED' }, expected: { items: [], totals: {}, filter: { status: 'PROCESSED' } } },
    { action: 'export.masterXlsx', spyKey: 'exportMasterXlsx', payload: {}, expected: { fileName: 'master.xlsx' } },
    { action: 'export.reportCsv', spyKey: 'exportReportCsv', payload: { report: 'daily' }, expected: { csv: 'a,b', filter: { report: 'daily' } } },
  ];

  it('keeps shared-secret verification in doPost before invoking ACTION_HANDLERS', () => {
    const code = fs.readFileSync(path.join(RC_APPSSCRIPT, 'Code.js'), 'utf8');
    const secretIdx = code.indexOf('if (!incomingSecret || !secretMatch)');
    const dispatchIdx = code.indexOf('const result = handler(payload, sessionToken);');
    expect(code).toContain('FinanceUtils.constantTimeEqual');
    expect(secretIdx).toBeGreaterThan(-1);
    expect(dispatchIdx).toBeGreaterThan(secretIdx);
  });

  for (const tc of cases) {
    it(`${tc.action}: rejects missing/blank/invalid/expired session tokens with UNAUTHORIZED and zero module calls`, () => {
      const { handlers, spies } = loadF20Handlers();
      for (const badToken of [null, undefined, '', '   ', 'invalid-tok', 'expired-tok']) {
        let caught: any = null;
        try {
          handlers[tc.action](tc.payload, badToken);
        } catch (e) {
          caught = e;
        }
        expect(caught).toBeTruthy();
        expect(caught.code).toBe('UNAUTHORIZED');
      }
      expect(spies[tc.spyKey]).not.toHaveBeenCalled();
    });

    it(`${tc.action}: allows authenticated operator and admin sessions and preserves response shape`, () => {
      const { handlers, spies } = loadF20Handlers();
      expect(handlers[tc.action](tc.payload, 'operator-tok')).toEqual(tc.expected);
      expect(handlers[tc.action](tc.payload, 'admin-tok')).toEqual(tc.expected);
      expect(spies[tc.spyKey]).toHaveBeenCalledTimes(2);
    });
  }
});
