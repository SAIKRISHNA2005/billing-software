import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const WEB_ROOT = path.resolve(__dirname, '../..');
const readPage = (rel: string) => fs.readFileSync(path.join(WEB_ROOT, rel), 'utf8');

describe('P103 — Accessibility (OBS-P101-A11Y-01) & Responsive /billing/processed (OBS-P99-03)', () => {
  it('renders semantic level={1} page headings on all remediated primary & secondary views', () => {
    const pages = [
      'app/(app)/dashboard/page.tsx',
      'app/(app)/enquiries/page.tsx',
      'app/(app)/enquiries/new/page.tsx',
      'app/(app)/enquiries/[id]/page.tsx',
      'app/(app)/enquiries/[id]/edit/page.tsx',
      'app/(app)/operations/pending/page.tsx',
      'app/(app)/operations/completed/page.tsx',
      'app/(app)/operations/movement/page.tsx',
      'app/(app)/billing/pending/page.tsx',
      'app/(app)/billing/create/page.tsx',
      'app/(app)/billing/preview/page.tsx',
      'app/(app)/billing/ageing/page.tsx',
      'app/(app)/billing/payments/page.tsx',
      'app/(app)/billing/processed/page.tsx',
      'app/(app)/billing/processed/[id]/page.tsx',
      'app/(app)/billing/processed/[id]/edit/page.tsx',
      'app/(app)/expenses/general/page.tsx',
      'app/(app)/expenses/loading/page.tsx',
      'app/(app)/vendors/page.tsx',
      'app/(app)/vendors/[id]/page.tsx',
      'app/(app)/vendors/payments/page.tsx',
      'app/(app)/reports/billing/page.tsx',
      'app/(app)/reports/daily/page.tsx',
      'app/(app)/reports/company/page.tsx',
      'app/(app)/reports/vendor/page.tsx',
      'app/(app)/settings/master/page.tsx',
      'app/(app)/settings/profile/page.tsx',
      'app/(app)/settings/audit/page.tsx',
      'app/(app)/trashbin/page.tsx',
      'app/(app)/exports/excel/page.tsx',
      'app/(app)/exports/pdf/page.tsx',
    ];
    for (const rel of pages) {
      const src = readPage(rel);
      expect(src, `${rel} must contain <Title level={1}`).toContain('<Title level={1}');
    }
    expect(readPage('app/(app)/vendors/report/page.tsx')).toContain("from '../../reports/vendor/page'");
  });

  it('adds descriptive aria-labels to icon-only action buttons across all 7 secondary table views', () => {
    expect(readPage('app/(app)/operations/pending/page.tsx')).toContain('aria-label={`View job ${rec.enquiryNumber || rec.id}`}');
    const opsComp = readPage('app/(app)/operations/completed/page.tsx');
    expect(opsComp).toContain('aria-label={`View enquiry ${rec.enquiryNumber || rec.id}`}');
    expect(opsComp).toContain('aria-label={`Create bill for job ${rec.enquiryNumber || rec.id}`}');
    const opsMov = readPage('app/(app)/operations/movement/page.tsx');
    expect(opsMov).toContain('aria-label={`Edit vehicle ${record.vehicleNumber || record.id}`}');
    expect(opsMov).toContain('aria-label={`Delete vehicle ${record.vehicleNumber || record.id}`}');
    const lexp = readPage('app/(app)/expenses/loading/page.tsx');
    expect(lexp).toContain('aria-label={`Edit loading expense ${record.id}`}');
    expect(lexp).toContain('aria-label={`Delete loading expense ${record.id}`}');
    const repBill = readPage('app/(app)/reports/billing/page.tsx');
    expect(repBill).toContain('aria-label={`Edit invoice ${record.billNumber || record.id}`}');
    expect(repBill).toContain('aria-label={`Delete payment ${record.id}`}');
    const repVnd = readPage('app/(app)/reports/vendor/page.tsx');
    expect(repVnd).toContain('aria-label={`Record payment for ${record.vendorName || record.vendorId}`}');
    expect(repVnd).toContain('aria-label={`Delete vendor payment ${record.id}`}');
    const vndPay = readPage('app/(app)/vendors/payments/page.tsx');
    expect(vndPay).toContain('aria-label={`Edit vendor payment ${record.id}`}');
    expect(vndPay).toContain('aria-label={`Delete vendor payment ${record.id}`}');
    const repDaily = readPage('app/(app)/reports/daily/page.tsx');
    expect(repDaily).toContain('aria-label={`View consignment ${record.bookingNumber || record.id}`}');
    expect(repDaily).toContain('aria-label={`Edit consignment ${record.bookingNumber || record.id}`}');
  });

  it('adds descriptive aria-labels to icon-only action buttons and key filter inputs', () => {
    const payments = readPage('app/(app)/billing/payments/page.tsx');
    expect(payments).toContain('aria-label={`Delete payment ${r.id}`}');
    expect(payments).toContain('aria-label="Filter payments by mode"');

    const processed = readPage('app/(app)/billing/processed/page.tsx');
    expect(processed).toContain('aria-label={`Download PDF for invoice ${record.billNumber || record.id}`}');
    expect(processed).toContain('aria-label={`Delete invoice ${record.billNumber || record.id}`}');
    expect(processed).toContain('aria-label="Search processed bills"');

    const gexp = readPage('app/(app)/expenses/general/page.tsx');
    expect(gexp).toContain('aria-label={`Edit expense ${record.id}`}');
    expect(gexp).toContain('aria-label={`Delete expense ${record.id}`}');
    expect(gexp).toContain('aria-label="Search general expenses"');
    expect(gexp).toContain('aria-label="Filter expenses by category"');

    const trash = readPage('app/(app)/trashbin/page.tsx');
    expect(trash).toContain('aria-label="Search deleted records"');
  });

  it('closes DEF-P102-01, DEF-P102-02, and OBS-P102-01 on /enquiries and 4 dynamic detail/edit routes', () => {
    const enq = readPage('app/(app)/enquiries/page.tsx');
    expect(enq).toContain('aria-label={`View enquiry ${record.id}`}');
    expect(enq).toContain('aria-label={`Edit enquiry ${record.id}`}');
    expect(enq).toContain('aria-label={`Delete enquiry ${record.id}`}');

    const enqDetail = readPage('app/(app)/enquiries/[id]/page.tsx');
    expect(enqDetail).toContain('aria-label="Back to enquiries"');
    expect(enqDetail).toContain('<Title level={1} style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>Enquiry Not Found</Title>');

    const billDetail = readPage('app/(app)/billing/processed/[id]/page.tsx');
    expect(billDetail).toContain('<Title level={1} style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>Bill Not Found</Title>');

    const billEdit = readPage('app/(app)/billing/processed/[id]/edit/page.tsx');
    expect(billEdit).toContain('<Title level={1} style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>Bill Not Found</Title>');
    expect(billEdit).toContain('aria-label={`Delete bill item ${record.description || record.id}`}');

    const vndDetail = readPage('app/(app)/vendors/[id]/page.tsx');
    expect(vndDetail).toContain('<Title level={1} style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>Vendor Not Found</Title>');
    expect(vndDetail).toContain('aria-label={`Edit vendor payment ${record.id}`}');
    expect(vndDetail).toContain('aria-label={`Delete vendor payment ${record.id}`}');
  });

  it('consolidates View, Edit, PDF, and Delete inside a single fixed Actions column on /billing/processed', () => {
    const processed = readPage('app/(app)/billing/processed/page.tsx');
    expect(processed).not.toContain("key: 'download'");
    expect(processed).not.toContain("key: 'delete'");
    expect(processed).toContain("key: 'actions'");
    expect(processed).toContain("fixed: 'right'");
    expect(processed).toContain('scroll={{ x: 960 }}');
    expect(processed).toContain('handleDownloadPdf(record)');
  });
});
