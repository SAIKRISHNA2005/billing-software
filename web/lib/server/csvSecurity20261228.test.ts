import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ExportModulePath = path.resolve(__dirname, '../../../appsscript/Export.js');

describe('Export.js CSV formula-injection neutralization', () => {
  let rowsBySheet: Record<string, Array<Record<string, unknown>>>;
  let ExportModule: {
    sanitizeCsvCell: (v: unknown) => string;
    exportReportCsv: (p?: { report?: string }) => { filename: string; contentType: string; csvData: string };
  };

  beforeEach(() => {
    rowsBySheet = { enquiries: [], bills: [] };
    (globalThis as Record<string, unknown>).SheetRepoModule = {
      getAllRows: (name: string) => rowsBySheet[name] || [],
    };
    (globalThis as Record<string, unknown>).AuditModule = {
      writeAuditLog: () => {},
    };
    delete require.cache[ExportModulePath];
    ExportModule = require(ExportModulePath);
  });

  it('neutralizes formula-triggering prefixes including leading whitespace, tabs, and CR', () => {
    expect(ExportModule.sanitizeCsvCell('=1+1')).toBe('"\'=1+1"');
    expect(ExportModule.sanitizeCsvCell('+CMD|"/C calc"!A0')).toBe('"\'+CMD|""/C calc""!A0"');
    expect(ExportModule.sanitizeCsvCell('@SUM(A1:A2)')).toBe('"\'@SUM(A1:A2)"');
    expect(ExportModule.sanitizeCsvCell('-1+2')).toBe('"\'-1+2"');
    expect(ExportModule.sanitizeCsvCell('  =HYPERLINK("http://evil")')).toBe('"\'  =HYPERLINK(""http://evil"")"');
    expect(ExportModule.sanitizeCsvCell('\t=1+1')).toBe('"\'\t=1+1"');
    expect(ExportModule.sanitizeCsvCell('\r=1+1')).toBe('"\'\r=1+1"');
  });

  it('preserves legitimate negative numbers, decimals, zero, empty values, quotes, newlines, and Unicode', () => {
    expect(ExportModule.sanitizeCsvCell(-1250.5)).toBe('"-1250.5"');
    expect(ExportModule.sanitizeCsvCell('-1250.50')).toBe('"-1250.50"');
    expect(ExportModule.sanitizeCsvCell(0)).toBe('"0"');
    expect(ExportModule.sanitizeCsvCell('')).toBe('""');
    expect(ExportModule.sanitizeCsvCell(null)).toBe('""');
    expect(ExportModule.sanitizeCsvCell(undefined)).toBe('""');
    expect(ExportModule.sanitizeCsvCell('ACME, "Logistics" ₹500')).toBe('"ACME, ""Logistics"" ₹500"');
    expect(ExportModule.sanitizeCsvCell('Line1\nLine2')).toBe('"Line1\nLine2"');
    expect(ExportModule.sanitizeCsvCell(Number.NaN)).toBe('""');
  });

  it('serializes actual enquiries and bills CSV rows safely end to end', () => {
    rowsBySheet.enquiries = [
      {
        id: 'ENQ-1',
        transactionNo: '=1+1',
        createdAt: '2026-12-28',
        companyId: '  +SUM(1,2)',
        clientId: 'CLI-1',
        loadingType: 'Export',
        vehicleNo: 'TN00TEST01',
        containerNo: '@BAD',
        driverPhone: '9000000000',
        stage: 'OPEN',
        freightAmount: -1250.5,
        haltingAmount: 0,
      },
    ];
    const enqCsv = ExportModule.exportReportCsv({ report: 'enquiries' }).csvData;
    expect(enqCsv).toContain('"\'=1+1"');
    expect(enqCsv).toContain('"\'  +SUM(1,2)"');
    expect(enqCsv).toContain('"\'@BAD"');
    expect(enqCsv).toContain('"-1250.5"');

    rowsBySheet.bills = [
      {
        id: 'BIL-1',
        billNumber: '=CMD|calc',
        billSeq: 1,
        financialYear: '2026-27',
        status: 'PROCESSED',
        billingDate: '2026-12-28',
        companyId: 'CMP-1',
        clientId: 'CLI-1',
        totalAmount: 25000,
        processedAt: '2026-12-28T00:00:00Z',
      },
    ];
    const billCsv = ExportModule.exportReportCsv({ report: 'bills' }).csvData;
    expect(billCsv).toContain('"\'=CMD|calc"');
    expect(billCsv).toContain('"25000"');
  });

  it('sanitizes reportType in fallback branch and filename', () => {
    const res = ExportModule.exportReportCsv({ report: '=EVIL(1)' });
    expect(res.filename).not.toContain('=');
    expect(res.csvData).toContain('"\'=EVIL(1)"');
  });
});
