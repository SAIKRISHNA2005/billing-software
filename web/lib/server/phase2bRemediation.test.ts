import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  CreateBillSchema,
  CreateBillPaymentSchema,
  MoveStageSchema,
  TrashbinActionSchema,
  VehicleStatusSchema,
  SettingsUpdateSchema,
  validateBody,
} from './validation';

const RC = path.resolve(process.cwd(), '..');

describe('Phase 2B — F-31 Central Zod Validation Schemas', () => {
  it('accepts valid CreateBill payload and rejects blank/empty required fields', () => {
    expect(
      validateBody(
        {
          companyId: 'CMP-001',
          clientId: 'CLI-001',
          enquiryIds: ['ENQ-10001'],
          items: [{ description: 'Freight', amount: 25000 }],
        },
        CreateBillSchema
      ).ok
    ).toBe(true);

    expect(
      validateBody({ companyId: '', clientId: 'CLI-001', enquiryIds: [] }, CreateBillSchema).ok
    ).toBe(false);
  });

  it('rejects zero, negative, and malformed payment amounts', () => {
    expect(validateBody({ billId: 'BIL-1', amount: 10000 }, CreateBillPaymentSchema).ok).toBe(true);
    expect(validateBody({ billId: 'BIL-1', amount: '1,500.50' }, CreateBillPaymentSchema).ok).toBe(true);
    expect(validateBody({ billId: 'BIL-1', amount: 0 }, CreateBillPaymentSchema).ok).toBe(false);
    expect(validateBody({ billId: 'BIL-1', amount: -50 }, CreateBillPaymentSchema).ok).toBe(false);
    expect(validateBody({ billId: 'BIL-1', amount: 'abc' }, CreateBillPaymentSchema).ok).toBe(false);
  });

  it('validates stage, trashbin, vehicle status, and settings payloads', () => {
    expect(validateBody({ toStage: 'COMPLETED' }, MoveStageSchema).ok).toBe(true);
    expect(validateBody({ toStage: '' }, MoveStageSchema).ok).toBe(false);

    expect(validateBody({ category: 'enquiries', id: 'ENQ-1' }, TrashbinActionSchema).ok).toBe(true);
    expect(validateBody({ category: '', id: 'ENQ-1' }, TrashbinActionSchema).ok).toBe(false);

    expect(validateBody({ vehicleId: 'VEH-1', sentForWork: true }, VehicleStatusSchema).ok).toBe(true);
    expect(validateBody({ sentForWork: true }, VehicleStatusSchema).ok).toBe(false);

    expect(validateBody({ email: 'ops@example.com' }, SettingsUpdateSchema).ok).toBe(true);
    expect(validateBody({ email: 'not-an-email' }, SettingsUpdateSchema).ok).toBe(false);
  });
});

describe('Phase 2B — F-13 Favicon, F-28 beforeunload, F-30 Zero Empty Catches', () => {
  it('provides app/icon.svg for Next.js App Router favicon metadata', () => {
    const iconPath = path.join(RC, 'web/app/icon.svg');
    expect(fs.existsSync(iconPath)).toBe(true);
    expect(fs.readFileSync(iconPath, 'utf8')).toContain('<svg');
  });

  it('adds beforeunload protection inside shared useAutoSaveDraft hook', () => {
    const hookSrc = fs.readFileSync(path.join(RC, 'web/hooks/useAutoSaveDraft.ts'), 'utf8');
    expect(hookSrc).toContain("window.addEventListener('beforeunload', handleBeforeUnload)");
    expect(hookSrc).toContain("window.removeEventListener('beforeunload', handleBeforeUnload)");
  });

  it('contains zero true empty catch blocks across RC appsscript and non-test web source', () => {
    const walk = (dir: string): string[] => {
      let out: string[] = [];
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (['node_modules', '.next', '.git'].includes(e.name)) continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) out = out.concat(walk(p));
        else out.push(p);
      }
      return out;
    };
    const files = walk(path.join(RC, 'appsscript'))
      .filter((f) => f.endsWith('.js'))
      .concat(walk(path.join(RC, 'web')).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\./.test(f)));

    const empties: string[] = [];
    for (const f of files) {
      const s = fs.readFileSync(f, 'utf8');
      if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(s)) {
        empties.push(path.relative(RC, f).replace(/\\/g, '/'));
      }
    }
    expect(empties).toEqual([]);
  });
});
