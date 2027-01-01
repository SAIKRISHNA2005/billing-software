import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { NextRequest } from 'next/server';
import {
  sanitizeEnquiryUpdatePatch,
  syncBillingRateToFreight,
} from '../utils/enquiryPatchSanitizer';
import { generateBillHtml } from './pdf/billTemplate';

const REPO_ROOT = path.resolve(process.cwd(), '..');

describe('Post-Pull Live QA Evaluation Fixes (2026-12-31)', () => {
  describe('Enquiry patch sanitization vs Apps Script SHEET_SCHEMAS.enquiries', () => {
    it('strips all non-schema UI keys and keeps every sanitized key inside SHEET_SCHEMAS.enquiries', () => {
      const setupSrc = fs.readFileSync(path.join(REPO_ROOT, 'appsscript/Setup.js'), 'utf8');
      const schemaSandbox: Record<string, any> = {};
      vm.runInNewContext(setupSrc + '\nthis.__SHEET_SCHEMAS = SHEET_SCHEMAS;', schemaSandbox);
      const schemaCols = new Set<string>(schemaSandbox.__SHEET_SCHEMAS.enquiries);

      const dirtyPayload = {
        id: 'ENQ-10104',
        enquiryNumber: 104,
        transactionNumber: 'TXN/2026-27/00104',
        createdAt: '2026-12-30T10:00:00.000Z',
        updatedAt: '2026-12-30T10:00:00.000Z',
        companyId: 'CMP-1',
        clientId: 'CLI-1',
        loadingType: 'Import',
        freightAmount: 0,
        billAmount: 18500,
        paymentType: 'Cash',
        paymentMode: 'UPI',
        paidMode: 'Online',
        paymentDate: '31-12-2026',
        vendorDriverName: 'Ramesh',
        amountReceivedDate: '31-12-2026',
        clientAdd1: 'Line 1',
        clientAdd2: 'Line 2',
        clientAdd3: 'Line 3',
        clientPan: 'ABCDE1234F',
        clientGstin: '33AAAAA0000A1Z5',
        companyName: 'Test Company',
        clientName: 'Test Client',
        vendorName: 'Test Vendor',
        movementUpdatedAt: '2026-12-30T10:05:00.000Z',
        companyInTime: '31-12-2026 09:00 AM',
        portOutTime: '31-12-2026 05:00 PM',
        _rowNumber: 12,
      };

      const { patch, movementPatch, movementUpdatedAt } = sanitizeEnquiryUpdatePatch(
        dirtyPayload,
        '2026-12-30T10:00:00.000Z'
      );

      expect(patch.freightAmount).toBe(18500);
      expect(patch.expectedUpdatedAt).toBe('2026-12-30T10:00:00.000Z');
      expect(patch.billAmount).toBeUndefined();
      expect(patch.paymentType).toBeUndefined();
      expect(patch.paymentDate).toBeUndefined();
      expect(patch.vendorDriverName).toBeUndefined();
      expect(patch.clientAdd1).toBeUndefined();
      expect(patch.companyName).toBeUndefined();
      expect(patch.movementUpdatedAt).toBeUndefined();
      expect(patch.id).toBeUndefined();
      expect(patch._rowNumber).toBeUndefined();

      for (const k of Object.keys(patch)) {
        if (k === 'expectedUpdatedAt') continue;
        expect(schemaCols.has(k)).toBe(true);
      }

      expect(movementUpdatedAt).toBe('2026-12-30T10:05:00.000Z');
      expect(movementPatch).toEqual({
        companyInTime: '31-12-2026 09:00 AM',
        portOutTime: '31-12-2026 05:00 PM',
      });
    });

    it('keeps explicit positive freightAmount intact when syncing billing rate aliases', () => {
      const res = syncBillingRateToFreight({ billAmount: 5000, freightAmount: 12000 });
      expect(res.freightAmount).toBe(12000);
    });
  });

  describe('Apps Script Enquiry.js update() schema safety & customCharges count', () => {
    it('strips billAmount/paymentType/UI aliases and preserves customCharges array length before stringify', () => {
      const code = fs.readFileSync(path.join(REPO_ROOT, 'appsscript/Enquiry.js'), 'utf8');
      let capturedPatch: Record<string, any> | null = null;
      const sandbox: Record<string, any> = {
        console,
        Date,
        Math,
        JSON,
        Logger: { log: () => {} },
        requireSession: () => ({ userId: 'USR-1' }),
        writeAuditLog: () => {},
        computeVendorPayable: () => ({ totalPayable: 0, balance: 0 }),
        ExpensesModule: { syncEnquiryExpenses: () => {} },
        SheetRepo: {
          getRowById: () => ({ id: 'ENQ-1', vendorId: '', updatedAt: '2026-12-30T10:00:00.000Z' }),
          getAllRows: () => [],
          assertActiveReference: () => {},
          updateRow: (_sheet: string, _id: string, patch: Record<string, any>) => {
            capturedPatch = { ...patch };
            return { id: 'ENQ-1', ...patch };
          },
        },
      };
      vm.runInNewContext(code + '\nthis.__EnquiryModule = EnquiryModule;', sandbox);

      sandbox.__EnquiryModule.update(
        'ENQ-1',
        {
          freightAmount: 0,
          billAmount: 9500,
          paymentType: 'Cash',
          clientGstin: '33AAAAA0000A1Z5',
          expectedUpdatedAt: '2026-12-30T10:00:00.000Z',
          customCharges: [
            { name: 'Detention', amount: 1500 },
            { name: 'Weighbridge', amount: 500 },
          ],
        },
        'tok'
      );

      expect(capturedPatch).not.toBeNull();
      expect(capturedPatch!.freightAmount).toBe(9500);
      expect(capturedPatch!.billAmount).toBeUndefined();
      expect(capturedPatch!.paymentType).toBeUndefined();
      expect(capturedPatch!.clientGstin).toBeUndefined();
      expect(capturedPatch!.numCustomCharges).toBe(2);
      expect(typeof capturedPatch!.customCharges).toBe('string');
    });
  });

  describe('Apps Script Billing.js listPending VEH/CON resolution', () => {
    it('resolves vehicleId and containerId to human numbers instead of emitting VEH-*/CON-* IDs', () => {
      const finCode = fs.readFileSync(path.join(REPO_ROOT, 'appsscript/Finance.js'), 'utf8');
      const billingCode = fs.readFileSync(path.join(REPO_ROOT, 'appsscript/Billing.js'), 'utf8');
      const sandbox: Record<string, any> = {
        console,
        Date,
        Math,
        JSON,
        requireSession: () => ({ userId: 'USR-1' }),
        SheetRepoModule: {
          getAllRows: (sheet: string) => {
            if (sheet === 'enquiries') {
              return [
                {
                  id: 'ENQ-10',
                  companyId: 'CMP-1',
                  clientId: 'CLI-1',
                  vehicleId: 'VEH-003',
                  containerId: 'CON-005',
                  stage: 'COMPLETED',
                  billId: '',
                  freightAmount: 25000,
                },
              ];
            }
            if (sheet === 'companies') return [{ id: 'CMP-1', name: 'ACME TRANS' }];
            if (sheet === 'clients') return [{ id: 'CLI-1', name: 'GLOBAL CLIENT' }];
            if (sheet === 'vehicles') return [{ id: 'VEH-003', vehicleNumber: 'TN04CD5678' }];
            if (sheet === 'containers') return [{ id: 'CON-005', containerNumber: 'MSCU7654321' }];
            return [];
          },
        },
      };
      vm.runInNewContext(finCode + '\n' + billingCode + '\nthis.__BillingModule = BillingModule;', sandbox);

      const res = sandbox.__BillingModule.listPending({});
      expect(res.items).toHaveLength(1);
      expect(res.items[0].vehicleNo).toBe('TN04CD5678');
      expect(res.items[0].containerNo).toBe('MSCU7654321');
    });
  });

  describe('API Route Handlers (POST/PUT /enquiries, /billing/pending, /dashboard/summary)', () => {
    beforeEach(() => {
      vi.resetModules();
      vi.clearAllMocks();
    });

    it('PUT /api/enquiries/[id] strips billAmount/UI fields and forwards movement sync', async () => {
      const mockCall = vi.fn(async (action: string, _payload?: unknown, _token?: string) => {
        if (action === 'enquiry.update') {
          return {
            success: true,
            data: { id: 'ENQ-1', companyId: 'CMP-1', clientId: 'CLI-1', freightAmount: 15000 },
          };
        }
        return { success: true, data: {} };
      });
      vi.doMock('@/lib/server/appsScriptClient', () => ({
        callAppsScript: mockCall,
        getHttpStatusForApiResponse: () => 200,
      }));
      vi.doMock('@/lib/server/session', () => ({
        getSessionToken: async () => 'sess-tok',
      }));
      vi.doMock('@/lib/server/reportSyncService', () => ({
        syncEnquiryToReports: async () => {},
        deleteEnquiryFromReports: async () => {},
      }));

      const { PUT } = await import('@/app/api/enquiries/[id]/route');
      const req = new NextRequest('http://localhost/api/enquiries/ENQ-1', {
        method: 'PUT',
        body: JSON.stringify({
          freightAmount: 0,
          billAmount: 15000,
          paymentType: 'Cash',
          companyInTime: '31-12-2026 09:00 AM',
          movementUpdatedAt: '2026-12-30T10:00:00.000Z',
          expectedUpdatedAt: '2026-12-30T10:00:00.000Z',
        }),
      });
      const res = await PUT(req, { params: Promise.resolve({ id: 'ENQ-1' }) });
      expect(res.status).toBe(200);

      const updateCall = mockCall.mock.calls.find((c) => c[0] === 'enquiry.update');
      expect(updateCall).toBeTruthy();
      expect((updateCall![1] as any).patch.freightAmount).toBe(15000);
      expect((updateCall![1] as any).patch.billAmount).toBeUndefined();
      expect((updateCall![1] as any).patch.paymentType).toBeUndefined();

      const movCall = mockCall.mock.calls.find((c) => c[0] === 'enquiry.updateMovement');
      expect(movCall).toBeTruthy();
      expect((movCall![1] as any).expectedUpdatedAt).toBe('2026-12-30T10:00:00.000Z');
    });

    it('POST /api/enquiries preserves ENQUIRY_CREATED stage for incomplete enquiries without firing OCC-less update', async () => {
      const mockCall = vi.fn(async (action: string, _payload?: unknown, _token?: string) => {
        if (action === 'enquiry.create') {
          return {
            success: true,
            data: { id: 'ENQ-200', enquiryNumber: 200, stage: 'ENQUIRY_CREATED', movement: {} },
          };
        }
        return { success: true, data: {} };
      });
      vi.doMock('@/lib/server/appsScriptClient', () => ({
        callAppsScript: mockCall,
        getHttpStatusForApiResponse: () => 200,
      }));
      vi.doMock('@/lib/server/session', () => ({
        getSessionToken: async () => 'sess-tok',
      }));
      vi.doMock('@/lib/server/reportSyncService', () => ({
        syncEnquiryToReports: async () => {},
      }));

      const { POST } = await import('@/app/api/enquiries/route');
      const req = new NextRequest('http://localhost/api/enquiries', {
        method: 'POST',
        body: JSON.stringify({ companyId: 'CMP-1', clientId: 'CLI-1', loadingType: 'Import' }),
      });
      const res = await POST(req);
      const body = await res.json();
      expect(res.status).toBe(201);
      expect(body.data.stage).toBe('ENQUIRY_CREATED');
      expect(mockCall.mock.calls.some((c) => c[0] === 'enquiry.update')).toBe(false);
    });

    it('GET /api/billing/pending resolves raw VEH-* and CON-* identifiers from master data', async () => {
      const mockCall = vi.fn(async (action: string, _payload?: unknown, _token?: string) => {
        if (action === 'bill.pending') {
          return {
            success: true,
            data: {
              items: [
                {
                  enquiryId: 'ENQ-3',
                  enquiryNumber: 3,
                  vehicleNo: 'VEH-003',
                  containerNo: 'CON-005',
                  freightAmount: 10000,
                  haltingAmount: 0,
                },
              ],
            },
          };
        }
        if (action === 'enquiry.list') {
          return {
            success: true,
            data: { items: [{ id: 'ENQ-3', vehicleId: 'VEH-003', containerId: 'CON-005' }] },
          };
        }
        if (action === 'vehicles.list') {
          return { success: true, data: { items: [{ id: 'VEH-003', vehicleNumber: 'TN09EF4321' }] } };
        }
        if (action === 'containers.list') {
          return { success: true, data: { items: [{ id: 'CON-005', containerNumber: 'MSCU9998887' }] } };
        }
        return { success: true, data: {} };
      });
      vi.doMock('@/lib/server/appsScriptClient', () => ({
        callAppsScript: mockCall,
        getHttpStatusForApiResponse: () => 200,
      }));
      vi.doMock('@/lib/server/session', () => ({
        getSessionToken: async () => 'sess-tok',
      }));

      const { GET } = await import('@/app/api/billing/pending/route');
      const res = await GET(new NextRequest('http://localhost/api/billing/pending'));
      const json = await res.json();
      expect(json.data.items[0].vehicleNo).toBe('TN09EF4321');
      expect(json.data.items[0].containerNo).toBe('MSCU9998887');
    });

    it('GET /api/dashboard/summary enriches blank or VEH-* vehicleNumber in recentEnquiries', async () => {
      const mockCall = vi.fn(async (action: string, _payload?: unknown, _token?: string) => {
        if (action === 'dashboard.summary') {
          return {
            success: true,
            data: {
              recentEnquiries: [
                { id: 'ENQ-4', enquiryNumber: 4, vehicleNumber: 'VEH-009', loadingType: 'Import' },
                { id: 'ENQ-5', enquiryNumber: 5, vehicleNumber: '', loadingType: 'Export' },
              ],
              vehicleAlerts: [],
            },
          };
        }
        if (action === 'enquiry.list') {
          return {
            success: true,
            data: {
              items: [
                { id: 'ENQ-4', vehicleId: 'VEH-009' },
                { id: 'ENQ-5', vehicleId: 'VEH-010', vehicleNumber: 'TN22GH1122' },
              ],
            },
          };
        }
        if (action === 'vehicles.list') {
          return {
            success: true,
            data: { items: [{ id: 'VEH-009', vehicleNumber: 'TN04AB9999' }] },
          };
        }
        return { success: true, data: {} };
      });
      vi.doMock('@/lib/server/appsScriptClient', () => ({
        callAppsScript: mockCall,
        getHttpStatusForApiResponse: () => 200,
      }));
      vi.doMock('@/lib/server/session', () => ({
        getSessionToken: async () => 'sess-tok',
      }));

      const { GET } = await import('@/app/api/dashboard/summary/route');
      const res = await GET(new NextRequest('http://localhost/api/dashboard/summary'));
      const json = await res.json();
      expect(json.data.recentEnquiries[0].vehicleNumber).toBe('TN04AB9999');
      expect(json.data.recentEnquiries[1].vehicleNumber).toBe('TN22GH1122');
    });
  });

  describe('Company branding guard & Flatrack PDF checkbox', () => {
    it('matches both Flatrack and Flattrack in PDF checkbox and drops SPT truck monogram for non-Ponniamman companies', () => {
      for (const variant of ['Flattrack', 'Flatrack']) {
        const html = generateBillHtml({
          id: 'BIL-FLAT',
          billNumber: '42/2026-27',
          billDate: '31-12-2026',
          financialYear: '2026-27',
          status: 'PROCESSED',
          client: { name: 'TEST CLIENT', address: 'Chennai' },
          company: {
            name: 'DUMMY LOGISTICS',
            address: 'Chennai',
            gstin: '33AAAAA0000A1Z5',
            pan: 'AAAAA0000A',
          },
          loadType: variant,
          loadTypes: [variant],
          containerFrom: 'CFS',
          containerTo: 'PORT',
          routeText: 'CFS TO PORT',
          truckCount20: 0,
          truckCount40: 1,
          truckNumbers: ['TN01AB1234'],
          containerNumbers: ['MSCU1234567'],
          charges: [{ sNo: 1, description: 'Freight', freightCharges: 12000, amount: 12000 }],
          totals: { freightTotal: 12000, otherChargesTotal: 0, haltingTotal: 0, advanceTotal: 0, grandTotal: 12000 },
          totalInWords: 'Rupees Twelve Thousand Only',
        });

        expect(html).toContain('&#10003;');
        expect(html).toContain('FOR DUMMY LOGISTICS');
        expect(html).not.toContain('Sri Vinayagar Thunai');
        expect(html).toContain('>DL<');
      }
    });

    it('billDataMapper guards static Ponniamman assets when configured company differs', () => {
      const mapperSrc = fs.readFileSync(path.join(REPO_ROOT, 'web/lib/server/pdf/billDataMapper.ts'), 'utf8');
      expect(mapperSrc).toContain('isDefaultPonniammanBrand');
      expect(mapperSrc).toContain("normalizedCompanyName.includes('PONNIAMMAN')");
    });
  });

  describe('UI fixes across StageStepper, Dashboard, Pending Bills, Reports, Processed Detail, and Trashbin', () => {
    it('verifies StageStepper, Pending Bills /edit link, Draft Invoice header, INR formatting, and clean Trashbin tabs', () => {
      const stepper = fs.readFileSync(path.join(REPO_ROOT, 'web/components/enquiry/StageStepper.tsx'), 'utf8');
      expect(stepper).toContain('checkMissingPrerequisite');
      expect(stepper).toContain('setMissingReqModalOpen(true)');

      const pending = fs.readFileSync(path.join(REPO_ROOT, 'web/app/(app)/billing/pending/page.tsx'), 'utf8');
      expect(pending).toContain('/enquiries/${record.enquiryId}/edit');
      expect(pending).not.toContain("`Halting ${item.haltingDays");

      const detailBill = fs.readFileSync(path.join(REPO_ROOT, 'web/app/(app)/billing/processed/[id]/page.tsx'), 'utf8');
      expect(detailBill).toContain("'Draft Invoice'");
      expect(detailBill).not.toContain('formatter={(value)');

      const billingReport = fs.readFileSync(path.join(REPO_ROOT, 'web/app/(app)/reports/billing/page.tsx'), 'utf8');
      expect(billingReport).toContain("cnt === 1 ? 'Bill' : 'Bills'");
      expect(billingReport).toContain('formatCurrencyINR(ageingReport.summary.bucket_0_30 || 0)');

      const trashbin = fs.readFileSync(path.join(REPO_ROOT, 'web/app/(app)/trashbin/page.tsx'), 'utf8');
      expect(trashbin).not.toContain('-trashbin</code>');

      const dash = fs.readFileSync(path.join(REPO_ROOT, 'web/app/(app)/dashboard/page.tsx'), 'utf8');
      expect(dash).not.toContain('K DHARMARAJAN');
      expect(dash).not.toContain('16 Years & 7 months');
      expect(dash).toContain('computeVehicleAgeText');
    });
  });
});
