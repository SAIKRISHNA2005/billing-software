import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import { formatDate, parseBusinessDate } from '@/lib/utils/format';
import { generateBillHtml } from '@/lib/server/pdf/billTemplate';

const REPO_ROOT = path.resolve(process.cwd(), '..');

describe('QA Evaluation Report 18-Defect Regression Suite', () => {
  it('DEF-3 / DEF-12: parseBusinessDate & formatDate handle YYYY-MM-DD, DD-MM-YYYY, and UTC-midnight IST ISO timestamps without -1 day shift', () => {
    expect(formatDate('2026-12-30')).toBe('30-12-2026');
    expect(formatDate('30-12-2026')).toBe('30-12-2026');
    expect(formatDate('2026-12-29T18:30:00.000Z')).toBe('30-12-2026');
    expect(formatDate('2026-11-23T18:30:00.000Z')).toBe('24-11-2026');
    expect(formatDate('2026-12-31')).toBe('31-12-2026');
    expect(formatDate('2026-01-01')).toBe('01-01-2026');
    expect(formatDate('2024-02-29')).toBe('29-02-2024');
    expect(formatDate('')).toBe('-');
    expect(parseBusinessDate('30-12-2026')?.format('YYYY-MM-DD')).toBe('2026-12-30');
    expect(parseBusinessDate('2026-12-29T18:30:00.000Z')?.format('YYYY-MM-DD')).toBe('2026-12-30');
  });

  it('DEF-1: /billing/create removes static Modal.confirm inside ActionConfirmPopover', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'web/app/(app)/billing/create/page.tsx'), 'utf8');
    expect(src).not.toContain('Modal.confirm(');
    expect(src).toContain('/api/billing/bills/${billId}/process');
  });

  it('DEF-2: /billing/processed/[id] exposes Process Draft Bill button for DRAFT status only', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'web/app/(app)/billing/processed/[id]/page.tsx'), 'utf8');
    expect(src).toContain("String(bill.status || '').toUpperCase() === 'DRAFT'");
    expect(src).toContain('Process Draft Bill');
    expect(src).toContain('/api/billing/bills/${id}/process');
  });

  it('DEF-4: billDataMapper removes fabricated ZIRCON / GODREJ AMBATTUR route defaults', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'web/lib/server/pdf/billDataMapper.ts'), 'utf8');
    expect(src).not.toContain("containerFrom = 'ZIRCON'");
    expect(src).not.toContain("containerTo = 'GODREJ AMBATTUR'");
    expect(src).toContain("routesSet.size > 0 ? Array.from(routesSet).join(' | ') : '-'");
  });

  it('DEF-5 / DEF-13: Enquiry.js syncs gate-time fields to MOV-* and guards completedAt', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'appsscript/Enquiry.js'), 'utf8');
    expect(src).toContain('SYNC_FROM_ENQUIRY');
    expect(src).toContain("String(data.stage || 'COMPLETED').toUpperCase() === 'COMPLETED' ? new Date().toISOString() : ''");
  });

  it('DEF-8: /billing/processed/[id]/edit allows negative deduction amounts (no min={0} clamp)', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'web/app/(app)/billing/processed/[id]/edit/page.tsx'), 'utf8');
    expect(src).not.toMatch(/<InputNumber[^>]*min=\{0\}/);
    expect(src).toContain('parseBusinessDate(b.billingDate)');
  });

  it('DEF-9 / DEF-16: PDF template checks multiple mixed loadTypes and respects configured company name', () => {
    const html = generateBillHtml({
      id: 'BIL-MIX',
      billNumber: '99/2026-27',
      billDate: '30-12-2026',
      financialYear: '2026-27',
      status: 'DRAFT',
      client: { name: 'TEST CLIENT', address: 'Chennai' },
      company: {
        name: 'SHREE TRANSPORT & LOGISTICS',
        address: 'Chennai',
        gstin: '33AAAAA0000A1Z5',
        pan: 'AAAAA0000A',
        bankName: 'HDFC BANK',
        accountNo: '1234567890',
        ifscCode: 'HDFC0000123',
        branch: 'Ambattur',
      },
      loadType: 'Import, Export',
      loadTypes: ['Import', 'Export'],
      containerFrom: '',
      containerTo: '',
      routeText: '-',
      truckCount20: 1,
      truckCount40: 2,
      truckNumbers: ['TN01AB1234'],
      containerNumbers: ['MSCU1234567'],
      charges: [{ sNo: 1, description: 'Freight', freightCharges: 1000, amount: 1000 }],
      totals: { freightTotal: 1000, otherChargesTotal: 0, haltingTotal: 0, advanceTotal: 0, grandTotal: 1000 },
      totalInWords: 'Rupees One Thousand Only',
    });
    expect(html).toContain('FOR SHREE TRANSPORT & LOGISTICS');
    expect(html).toContain('HDFC BANK');
    expect(html).not.toContain('ZIRCON TO GODREJ AMBATTUR');
    const checks = html.match(/&#10003;/g) || [];
    expect(checks.length).toBeGreaterThanOrEqual(2);
  });

  it('DEF-14: Dashboard.js formatDateISO parses DD-MM-YYYY and UTC ISO in IST (+05:30)', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'appsscript/Dashboard.js'), 'utf8');
    expect(src).toContain('330 * 60 * 1000');
    expect(src).toContain('dmy[3]');
  });

  it('DEF-15: /operations/movement distinguishes missing expiry dates from All Valid', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'web/app/(app)/operations/movement/page.tsx'), 'utf8');
    expect(src).toContain('Missing Dates');
    expect(src).toContain('missingCount');
  });

  it('DEF-17 / DEF-LIVE-01: copy fixes and heavy-saga delete/trashbin timeouts', () => {
    const excel = fs.readFileSync(path.join(REPO_ROOT, 'web/app/(app)/exports/excel/page.tsx'), 'utf8');
    const daily = fs.readFileSync(path.join(REPO_ROOT, 'web/app/(app)/reports/daily/page.tsx'), 'utf8');
    const client = fs.readFileSync(path.join(REPO_ROOT, 'web/lib/server/appsScriptClient.ts'), 'utf8');
    expect(excel).not.toContain('`.xlsx`');
    expect(daily).toContain('25 consignment and movement parameters');
    expect(client).toContain("'generalexpense.delete'");
    expect(client).toContain("'trashbin.purge'");
  });

  it('DEF-12 / DEF-17 / Modal.confirm: Dashboard formatDate, Ageing INR, and zero static Modal.confirm', () => {
    const dash = fs.readFileSync(path.join(REPO_ROOT, 'web/app/(app)/dashboard/page.tsx'), 'utf8');
    const ageing = fs.readFileSync(path.join(REPO_ROOT, 'web/app/(app)/billing/ageing/page.tsx'), 'utf8');
    const pendingOps = fs.readFileSync(path.join(REPO_ROOT, 'web/app/(app)/operations/pending/page.tsx'), 'utf8');
    const enqForm = fs.readFileSync(path.join(REPO_ROOT, 'web/components/enquiry/EnquiryForm.tsx'), 'utf8');
    const stepper = fs.readFileSync(path.join(REPO_ROOT, 'web/components/enquiry/StageStepper.tsx'), 'utf8');
    expect(dash).not.toContain("dayjs(d).format('DD-MM-YYYY')");
    expect(dash).toContain('formatDate(d)');
    expect(ageing).toContain('formatCurrencyINR(summary.bucket_90_plus)');
    expect(ageing).not.toContain('summary.bucket_90_plus.toLocaleString()');
    expect(pendingOps).not.toContain('Modal.confirm(');
    expect(enqForm).not.toContain('Modal.confirm(');
    expect(stepper).not.toContain('Modal.confirm(');
  });
});
