import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const WEB_ROOT = path.resolve(__dirname, '../..');
const readPage = (rel: string) => fs.readFileSync(path.join(WEB_ROOT, rel), 'utf8');

describe('P103 — Accessibility (OBS-P101-A11Y-01) & Responsive /billing/processed (OBS-P99-03)', () => {
  it('renders semantic level={1} page headings on all remediated primary & secondary views', () => {
    const pages = [
      'app/(app)/dashboard/page.tsx',
      'app/(app)/enquiries/new/page.tsx',
      'app/(app)/enquiries/[id]/edit/page.tsx',
      'app/(app)/settings/master/page.tsx',
      'app/(app)/billing/ageing/page.tsx',
      'app/(app)/billing/payments/page.tsx',
      'app/(app)/billing/processed/page.tsx',
      'app/(app)/expenses/general/page.tsx',
      'app/(app)/trashbin/page.tsx',
    ];
    for (const rel of pages) {
      const src = readPage(rel);
      expect(src, `${rel} must contain <Title level={1}`).toContain('<Title level={1}');
    }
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
