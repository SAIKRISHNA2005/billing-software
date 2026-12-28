// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mapBillData } from './billDataMapper';
import { generateBillHtml } from './billTemplate';
import * as appsScriptClient from '@/lib/server/appsScriptClient';

function mockBillAndEnquiry(bill: Record<string, any>, enquiry?: Record<string, any>) {
  vi.spyOn(appsScriptClient, 'callAppsScript').mockImplementation(async (action: string, payload: any) => {
    if (action === 'bill.get' && payload?.id === bill.id) {
      return { success: true, data: bill, message: 'ok' } as any;
    }
    if (action === 'enquiry.list' && enquiry) {
      return { success: true, data: { items: [enquiry] }, message: 'ok' } as any;
    }
    if (action === 'enquiry.get' && enquiry && payload?.id === enquiry.id) {
      return { success: true, data: enquiry, message: 'ok' } as any;
    }
    if (action === 'settings.get') {
      return { success: true, data: { companyName: 'SRI PONNIAMMAN TRANS', gstin: '33ASLPD2964M1ZH', pan: 'ASLPD2964M' }, message: 'ok' } as any;
    }
    return { success: false, data: null, message: 'Not found' } as any;
  });
}

describe('Phase B: Processed Bill PDF Snapshot Integrity (F-14 defect fix)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('1. freight-only processed bill uses persisted bill_items snapshot', async () => {
    mockBillAndEnquiry({
      id: 'BIL-T1',
      billNumber: '1/2026-27',
      status: 'PROCESSED',
      clientName: 'ACME',
      totalAmount: 25000,
      subtotal: 25000,
      taxAmount: 0,
      items: [{ enquiryId: 'ENQ-1', description: 'Freight Charges', amount: 25000 }],
      enquiries: [{ id: 'ENQ-1', freightAmount: 99999 }], // mutated!
    });
    const data = await mapBillData('BIL-T1', null);
    expect(data.snapshotSource).toBe('PERSISTED_BILL_ITEMS');
    expect(data.totals.freightTotal).toBe(25000);
    expect(data.totals.grandTotal).toBe(25000);
  });

  it('2. freight + halting processed bill ignores later enquiry edits', async () => {
    mockBillAndEnquiry({
      id: 'BIL-T2',
      billNumber: '2/2026-27',
      status: 'PROCESSED',
      clientName: 'ACME',
      totalAmount: 28000,
      items: [
        { description: 'Freight Charges', amount: 25000 },
        { description: 'Halting Charges', amount: 3000 },
      ],
      enquiries: [{ id: 'ENQ-2', freightAmount: 40000, haltingAmount: 8000 }],
    });
    const data = await mapBillData('BIL-T2', null);
    expect(data.totals.freightTotal).toBe(25000);
    expect(data.totals.haltingTotal).toBe(3000);
    expect(data.totals.grandTotal).toBe(28000);
  });

  it('3. freight + other charges processed bill preserves exact totals', async () => {
    mockBillAndEnquiry({
      id: 'BIL-T3',
      billNumber: '3/2026-27',
      status: 'PROCESSED',
      clientName: 'ACME',
      totalAmount: 26500,
      items: [
        { description: 'Freight Charges', amount: 25000 },
        { description: 'Other Charges - Escort', amount: 1500 },
      ],
      enquiries: [{ id: 'ENQ-3', freightAmount: 10000, otherCharges: 9999 }],
    });
    const data = await mapBillData('BIL-T3', null);
    expect(data.totals.freightTotal).toBe(25000);
    expect(data.totals.otherChargesTotal).toBe(1500);
    expect(data.totals.grandTotal).toBe(26500);
  });

  it('4. freight + advance deduction processed bill uses persisted negative/advance item', async () => {
    mockBillAndEnquiry({
      id: 'BIL-T4',
      billNumber: '4/2026-27',
      status: 'PROCESSED',
      clientName: 'ACME',
      totalAmount: 22000,
      items: [
        { description: 'Transportation Charges', amount: 25000 },
        { description: 'Advance Paid', amount: -3000 },
      ],
      enquiries: [{ id: 'ENQ-4', freightAmount: 25000, advanceAmount: 9000 }],
    });
    const data = await mapBillData('BIL-T4', null);
    expect(data.totals.freightTotal).toBe(25000);
    expect(data.totals.advanceTotal).toBe(3000);
    expect(data.totals.grandTotal).toBe(22000);
  });

  it('5. taxable processed bill exposes taxAmount and grandTotal accurately in HTML', async () => {
    mockBillAndEnquiry({
      id: 'BIL-T5',
      billNumber: '5/2026-27',
      status: 'PROCESSED',
      clientName: 'ACME',
      subtotal: 28000,
      taxAmount: 1400,
      totalAmount: 29400,
      paidAmount: 0,
      outstandingAmount: 29400,
      items: [{ description: 'Freight Charges', amount: 28000 }],
    });
    const data = await mapBillData('BIL-T5', null);
    const html = generateBillHtml(data);
    expect(data.totals.taxAmount).toBe(1400);
    expect(data.totals.grandTotal).toBe(29400);
    expect(html).toContain('Tax:');
    expect(html).toContain('1,400.00');
    expect(html).toContain('29,400.00');
  });

  it('6. zero-tax processed bill omits Tax line in HTML', async () => {
    mockBillAndEnquiry({
      id: 'BIL-T6',
      billNumber: '6/2026-27',
      status: 'PROCESSED',
      clientName: 'ACME',
      subtotal: 28000,
      taxAmount: 0,
      totalAmount: 28000,
      items: [{ description: 'Freight Charges', amount: 28000 }],
    });
    const data = await mapBillData('BIL-T6', null);
    const html = generateBillHtml(data);
    expect(data.totals.taxAmount).toBe(0);
    expect(html).not.toContain('<strong>Tax:</strong>');
  });

  it('7. partial payment processed bill displays Paid and Balance Due cleanly', async () => {
    mockBillAndEnquiry({
      id: 'BIL-T7',
      billNumber: '7/2026-27',
      status: 'PROCESSED',
      clientName: 'TVS SUPPLY CHAIN SOLUTIONS',
      subtotal: 28000,
      taxAmount: 0,
      totalAmount: 28000,
      paidAmount: 10000,
      outstandingAmount: 18000,
      paymentStatus: 'PARTIAL',
      items: [], // simulates historical F-14 missing bill_items!
      enquiries: [{ id: 'ENQ-10005', freightAmount: 25000, haltingAmount: 3000, otherCharges: 1500, advanceAmount: 3000 }],
    });
    const data = await mapBillData('BIL-T7', null);
    const html = generateBillHtml(data);
    expect(data.snapshotSource).toBe('PERSISTED_BILL_HEADER_FALLBACK');
    expect(data.snapshotWarning).toContain('line-item snapshot unavailable');
    expect(data.totals.grandTotal).toBe(28000); // NOT 26500 from ENQ-10005!
    expect(data.totals.paidAmount).toBe(10000);
    expect(data.totals.outstandingAmount).toBe(18000);
    expect(html).toContain('28,000.00');
    expect(html).toContain('10,000.00');
    expect(html).toContain('18,000.00');
    expect(html).toContain('line-item snapshot unavailable');
  });

  it('8. fully paid bill reports outstandingAmount = 0', async () => {
    mockBillAndEnquiry({
      id: 'BIL-T8',
      billNumber: '8/2026-27',
      status: 'PROCESSED',
      clientName: 'ACME',
      totalAmount: 15000,
      paidAmount: 15000,
      outstandingAmount: 0,
      items: [{ description: 'Freight Charges', amount: 15000 }],
    });
    const data = await mapBillData('BIL-T8', null);
    expect(data.totals.paidAmount).toBe(15000);
    expect(data.totals.outstandingAmount).toBe(0);
    expect(data.totals.grandTotal).toBe(15000);
  });

  it('9. multiple payments already aggregated in bill remain consistent on repeated PDF generation', async () => {
    mockBillAndEnquiry({
      id: 'BIL-T9',
      billNumber: '9/2026-27',
      status: 'PROCESSED',
      clientName: 'ACME',
      totalAmount: 50000,
      paidAmount: 35000.50,
      outstandingAmount: 14999.50,
      items: [{ description: 'Freight Charges', amount: 50000 }],
    });
    const first = await mapBillData('BIL-T9', null);
    const second = await mapBillData('BIL-T9', null);
    expect(first.totals).toEqual(second.totals);
    expect(first.totalInWords).toBe(second.totalInWords);
  });

  it('10. editing linked enquiry after billing does NOT alter processed bill PDF', async () => {
    const enq = { id: 'ENQ-MUT', freightAmount: 10000, haltingAmount: 0, otherCharges: 0, advanceAmount: 0 };
    mockBillAndEnquiry({
      id: 'BIL-T10',
      billNumber: '10/2026-27',
      status: 'PROCESSED',
      clientName: 'ACME',
      totalAmount: 10000,
      items: [{ enquiryId: 'ENQ-MUT', description: 'Freight Charges', amount: 10000 }],
      enquiries: [enq],
    });
    const before = await mapBillData('BIL-T10', null);
    enq.freightAmount = 77777;
    enq.haltingAmount = 5555;
    const after = await mapBillData('BIL-T10', null);
    expect(after.totals.grandTotal).toBe(before.totals.grandTotal);
    expect(after.totals.freightTotal).toBe(10000);
  });

  it('11. draft bills continue recalculating from enquiry fields', async () => {
    mockBillAndEnquiry({
      id: 'BIL-DRAFT',
      billNumber: 'DRAFT',
      status: 'DRAFT',
      clientName: 'ACME',
      totalAmount: 10000,
      items: [],
      enquiries: [{ id: 'ENQ-D', freightAmount: 12000, haltingAmount: 500, otherCharges: 0, advanceAmount: 1000 }],
    });
    const data = await mapBillData('BIL-DRAFT', null);
    expect(data.snapshotSource).toBe('DRAFT_DERIVED_FROM_ENQUIRY');
    expect(data.totals.grandTotal).toBe(11500);
  });

  it('12. exact integer paise precision eliminates float drift (0.1 + 0.2)', async () => {
    mockBillAndEnquiry({
      id: 'BIL-PAISE',
      billNumber: '12/2026-27',
      status: 'PROCESSED',
      clientName: 'ACME',
      totalAmount: 0.3,
      items: [
        { description: 'Freight A', amount: 0.1 },
        { description: 'Freight B', amount: 0.2 },
      ],
    });
    const data = await mapBillData('BIL-PAISE', null);
    expect(data.totals.freightTotal).toBe(0.3);
    expect(data.totals.grandTotal).toBe(0.3);
  });

  it('13. malformed/NaN bill_items are filtered cleanly without poisoning totals', async () => {
    mockBillAndEnquiry({
      id: 'BIL-MALFORMED',
      billNumber: '13/2026-27',
      status: 'PROCESSED',
      clientName: 'ACME',
      totalAmount: 20000,
      items: [
        null,
        { description: 'Corrupt', amount: 'not-a-number' },
        { description: 'Freight Charges', amount: 20000 },
      ],
    });
    const data = await mapBillData('BIL-MALFORMED', null);
    expect(data.totals.freightTotal).toBe(20000);
    expect(data.totals.grandTotal).toBe(20000);
  });

  it('14. empty bill_items with missing enquiry still returns clean persisted-header fallback', async () => {
    mockBillAndEnquiry({
      id: 'BIL-EMPTY',
      billNumber: '14/2026-27',
      status: 'PROCESSED',
      clientName: 'ACME',
      totalAmount: 9500,
      items: [],
      enquiries: [],
    });
    const data = await mapBillData('BIL-EMPTY', null);
    expect(data.snapshotSource).toBe('PERSISTED_BILL_HEADER_FALLBACK');
    expect(data.totals.grandTotal).toBe(9500);
    expect(data.charges.length).toBe(1);
  });

  it('15. bill with invalid identifier throws InvalidBillIdentifierError', async () => {
    await expect(mapBillData('   ', null)).rejects.toThrow('A valid bill identifier');
  });

  it('16. historical F-14 reproduction yields ₹28,000 (never ENQ-10005 ₹26,500)', async () => {
    mockBillAndEnquiry({
      id: 'BIL-640620',
      billNumber: '7/2026-27',
      status: 'PROCESSED',
      companyName: 'VALEO INDIA PVT LTD',
      clientName: 'TVS SUPPLY CHAIN SOLUTIONS',
      subtotal: 28000,
      taxAmount: 0,
      totalAmount: 28000,
      paidAmount: 10000,
      outstandingAmount: 18000,
      items: [],
      enquiries: [
        {
          id: 'ENQ-10005',
          containerFrom: 'Valeo Oragadam',
          containerTo: 'Ennore Port CFS',
          freightAmount: 25000,
          haltingAmount: 3000,
          otherCharges: 1500,
          advanceAmount: 3000,
        },
      ],
    });
    const data = await mapBillData('BIL-640620', null);
    expect(data.totals.grandTotal).toBe(28000);
    expect(data.totals.paidAmount).toBe(10000);
    expect(data.totals.outstandingAmount).toBe(18000);
    expect(data.routeText).toBe('Valeo Oragadam TO Ennore Port CFS');
  });
});
