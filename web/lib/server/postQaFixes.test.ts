import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { cleanEnquiryComments, embedContainersInComments, extractContainersFromEnquiry } from '../utils/enquiryContainers';
import { mapEnquiryToDailyRecord } from './reportSyncService';

const RC_APPSSCRIPT = path.resolve(__dirname, '../../../appsscript');

describe('Post-QA Remediation Regression Tests', () => {
  describe('Daily Report & Comments metadata sanitization', () => {
    it('strips embedded <!--CONTAINERS:...--> metadata while preserving user text', () => {
      const embedded = embedContainersInComments('Urgent cargo delivery', [
        { containerNumber: 'MSKU1234567', vehicleNumber: 'TN04AB1234', sealNumber: 'QASEAL2026' },
      ]);
      expect(cleanEnquiryComments(embedded)).toBe('Urgent cargo delivery');
      expect(extractContainersFromEnquiry({ comments: embedded })).toHaveLength(1);
    });

    it('returns empty string when comment contains only embedded metadata', () => {
      const onlyMeta = '<!--CONTAINERS:[{"containerNumber":"MSKU1234567","vehicleNumber":"TN04AB1234"}]-->';
      expect(cleanEnquiryComments(onlyMeta)).toBe('');
      const mapped = mapEnquiryToDailyRecord({ id: 'ENQ-TEST', comments: onlyMeta });
      expect(mapped.comments).toBe('');
    });
  });

  describe('Apps Script Enquiry.js bookingNumber search', () => {
    function loadEnquiryModule() {
      const rows = [
        {
          id: 'ENQ-1',
          enquiryNumber: 101,
          transactionNumber: 'TXN/2026-27/00101',
          bookingNumber: 'QA-UI-20261223-1802',
          sealNumber: 'QASEAL2026',
          vehicleId: 'VEH-1',
          driverId: 'DRV-1',
          containerId: 'CON-1',
          companyId: 'CMP-1',
          clientId: 'CLI-1',
          stage: 'COMPLETED',
          deletedAt: '',
        },
        {
          id: 'ENQ-2',
          enquiryNumber: 102,
          transactionNumber: 'TXN/2026-27/00102',
          bookingNumber: 'BK-OTHER-999',
          sealNumber: 'SEAL2',
          vehicleId: 'VEH-2',
          driverId: 'DRV-2',
          containerId: 'CON-2',
          companyId: 'CMP-2',
          clientId: 'CLI-2',
          stage: 'COMPLETED',
          deletedAt: '',
        },
      ];
      const headers = Object.keys(rows[0]);
      const dataValues = [headers, ...rows.map((r) => headers.map((h) => (r as any)[h]))];

      const mockSheet = {
        getLastRow: () => dataValues.length,
        getLastColumn: () => headers.length,
        getRange: (r: number, c: number, numR: number, numC: number) => ({
          getValues: () =>
            Array.from({ length: numR }, (_, ri) =>
              Array.from({ length: numC }, (_, ci) => dataValues[r - 1 + ri]?.[c - 1 + ci] ?? '')
            ),
        }),
      };

      const sandbox: Record<string, any> = {
        console,
        Date,
        Math,
        JSON,
        Map,
        Set,
        Utilities: { base64EncodeWebSafe: (s: string) => s, base64DecodeWebSafe: (s: string) => s },
        requireSession: () => ({ userId: 'USR-1', role: 'admin' }),
        computeVendorPayable: () => ({ totalPayable: 0, balance: 0 }),
        SheetRepo: {
          getSheet: () => mockSheet,
          getAllRows: (sheetName: string) => {
            if (sheetName === 'enquiries') return rows.map((r, i) => ({ ...r, _rowNumber: i + 2 }));
            if (sheetName === 'vehicles') return [{ id: 'VEH-1', vehicleNumber: 'TN04AB1234' }, { id: 'VEH-2', vehicleNumber: 'TN09XY9999' }];
            if (sheetName === 'drivers') return [{ id: 'DRV-1', name: 'M. Suresh', phone: '9841011111' }];
            if (sheetName === 'containers') return [{ id: 'CON-1', containerNumber: 'MSKU1234567' }];
            if (sheetName === 'companies') return [{ id: 'CMP-1', name: 'FIRST SOLAR' }];
            if (sheetName === 'clients') return [{ id: 'CLI-1', name: 'BLUE DART EXPRESS' }];
            return [];
          },
        },
      };
      const code = fs.readFileSync(path.join(RC_APPSSCRIPT, 'Enquiry.js'), 'utf8');
      vm.runInNewContext(code + '\nthis.__EnquiryModule = EnquiryModule;', sandbox);
      return sandbox.__EnquiryModule;
    }

    it('matches exact, case-insensitive, trimmed, and partial bookingNumber and keeps other fields working', () => {
      const EnquiryModule = loadEnquiryModule();
      expect(EnquiryModule.list({ search: 'QA-UI-20261223-1802' }, 'tok').items.map((x: any) => x.id)).toEqual(['ENQ-1']);
      expect(EnquiryModule.list({ search: '  qa-ui-20261223-1802  ' }, 'tok').items.map((x: any) => x.id)).toEqual(['ENQ-1']);
      expect(EnquiryModule.list({ search: '20261223-1802' }, 'tok').items.map((x: any) => x.id)).toEqual(['ENQ-1']);
      expect(EnquiryModule.list({ search: 'NO-SUCH-BOOKING' }, 'tok').items).toEqual([]);
      // Existing search fields preserved
      expect(EnquiryModule.list({ search: 'TXN/2026-27/00102' }, 'tok').items.map((x: any) => x.id)).toEqual(['ENQ-2']);
      expect(EnquiryModule.list({ search: 'tn04ab1234' }, 'tok').items.map((x: any) => x.id)).toEqual(['ENQ-1']);
      expect(EnquiryModule.list({ search: 'blue dart' }, 'tok').items.map((x: any) => x.id)).toEqual(['ENQ-1']);
    });
  });

  describe('Apps Script Code.js runTests / runVendorTests admin authorization', () => {
    it('enforces SessionModule.requireRole(sessionToken, "admin") on both test handlers', () => {
      const code = fs.readFileSync(path.join(RC_APPSSCRIPT, 'Code.js'), 'utf8');
      expect(code).toMatch(/runTests:\s*function\(payload,\s*sessionToken\)\s*\{\s*SessionModule\.requireRole\(sessionToken,\s*'admin'\);/);
      expect(code).toMatch(/runVendorTests:\s*function\(payload,\s*sessionToken\)\s*\{\s*SessionModule\.requireRole\(sessionToken,\s*'admin'\);/);

      let lastRoleCheck: { tok: unknown; role: unknown } | null = null;
      const sandbox: Record<string, any> = {
        console,
        handleHealthCheck: () => ({ ok: true }),
        runAllTests: () => ({ ok: true }),
        testVendorSuite: () => {},
        TestHarness: { reset: () => {}, results: [{ passed: true }] },
        SessionModule: {
          requireRole: (tok: unknown, role: unknown) => {
            lastRoleCheck = { tok, role };
            if (!tok) {
              const e: any = new Error('UNAUTHORIZED');
              e.code = 'UNAUTHORIZED';
              throw e;
            }
            if (tok !== 'admin-tok') {
              const e: any = new Error('FORBIDDEN');
              e.code = 'FORBIDDEN';
              throw e;
            }
          },
        },
      };
      // Extract only ACTION_HANDLERS.runTests / runVendorTests block cleanly
      const m = code.match(/runTests:[\s\S]*?runVendorTests:[\s\S]*?\},\s*\r?\n\s*\/\/ Auth Module Actions/);
      expect(m).toBeTruthy();
      const snippet = `const H = { ${m![0].replace(/\/\/ Auth Module Actions$/, '')} }; this.__H = H;`;
      vm.runInNewContext(snippet, sandbox);

      expect(() => sandbox.__H.runTests({}, null)).toThrow('UNAUTHORIZED');
      expect(() => sandbox.__H.runTests({}, 'staff-tok')).toThrow('FORBIDDEN');
      expect(sandbox.__H.runTests({}, 'admin-tok')).toEqual({ ok: true });
      expect(lastRoleCheck).toEqual({ tok: 'admin-tok', role: 'admin' });

      expect(() => sandbox.__H.runVendorTests({}, null)).toThrow('UNAUTHORIZED');
      expect(() => sandbox.__H.runVendorTests({}, 'staff-tok')).toThrow('FORBIDDEN');
      expect(sandbox.__H.runVendorTests({}, 'admin-tok')).toMatchObject({ success: true, total: 1, passed: 1, failed: 0 });
    });
  });

  describe('Enquiries search debounce & detail Basic tab fields', () => {
    it('wires 300ms debounce, keepPreviousData, and AbortSignal in enquiries/page.tsx', () => {
      const src = fs.readFileSync(path.resolve(__dirname, '../../app/(app)/enquiries/page.tsx'), 'utf8');
      expect(src).toContain('keepPreviousData');
      expect(src).toContain('debouncedSearch');
      expect(src).toContain('300');
      expect(src).toContain('placeholderData: keepPreviousData');
      expect(src).toContain('{ signal }');
    });

    it('renders Booking No and Invoice No with empty-state fallback on Enquiry Detail Basic tab', () => {
      const src = fs.readFileSync(path.resolve(__dirname, '../../app/(app)/enquiries/[id]/page.tsx'), 'utf8');
      expect(src).toContain('label="Booking No"');
      expect(src).toContain('enquiry.bookingNumber');
      expect(src).toContain('label="Invoice No"');
      expect(src).toContain('enquiry.invoiceNumber');
    });
  });
});
