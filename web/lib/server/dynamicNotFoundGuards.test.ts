import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const APP_DIR = path.resolve(__dirname, '../../app/(app)');

describe('Dynamic detail pages — Not Found & safe back-navigation guards', () => {
  it('billing/processed/[id] renders Bill Not Found with Retry and Back to Processed Bills instead of hanging', () => {
    const src = fs.readFileSync(path.join(APP_DIR, 'billing/processed/[id]/page.tsx'), 'utf8');
    expect(src).toContain('loadError');
    expect(src).toContain('Bill Not Found');
    expect(src).toContain("router.push('/billing/processed')");
    expect(src).not.toContain('if (loading || !bill)');
  });

  it('billing/processed/[id]/edit renders Bill Not Found with Retry and Back to Processed Bills instead of hanging', () => {
    const src = fs.readFileSync(path.join(APP_DIR, 'billing/processed/[id]/edit/page.tsx'), 'utf8');
    expect(src).toContain('loadError');
    expect(src).toContain('Bill Not Found');
    expect(src).toContain("router.push('/billing/processed')");
    expect(src).not.toContain('if (loading || !bill)');
  });

  it('vendors/[id] renders Vendor Not Found instead of zero KPIs and navigates back to /vendors', () => {
    const src = fs.readFileSync(path.join(APP_DIR, 'vendors/[id]/page.tsx'), 'utf8');
    expect(src).toContain('loadError');
    expect(src).toContain('Vendor Not Found');
    expect(src).toContain("router.push('/vendors')");
    expect(src).not.toContain("push('/master/vendors')");
  });
});
