import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const mockGetSessionToken = vi.fn();
const mockMapBillData = vi.fn();
const mockGenerateBillHtml = vi.fn();
const mockGenerateBillPdfBuffer = vi.fn();
const mockGenerateBillPdfBase64 = vi.fn();

vi.mock('@/lib/server/session', () => ({
  getSessionToken: () => mockGetSessionToken(),
}));

vi.mock('@/lib/server/pdf/billDataMapper', async () => {
  class InvalidBillIdentifierError extends Error {
    constructor(msg = 'A valid bill identifier (ID or Bill Number) is required.') {
      super(msg);
      this.name = 'InvalidBillIdentifierError';
    }
  }
  class BillNotFoundError extends Error {
    constructor(id: string) {
      super(`Bill or Invoice "${id}" could not be found.`);
      this.name = 'BillNotFoundError';
    }
  }
  return {
    InvalidBillIdentifierError,
    BillNotFoundError,
    mapBillData: (...args: unknown[]) => mockMapBillData(...args),
  };
});

vi.mock('@/lib/server/pdf/billTemplate', () => ({
  generateBillHtml: (...args: unknown[]) => mockGenerateBillHtml(...args),
}));

vi.mock('@/lib/server/pdf/billPdfGenerator', () => ({
  generateBillPdfBuffer: (...args: unknown[]) => mockGenerateBillPdfBuffer(...args),
  generateBillPdfBase64: (...args: unknown[]) => mockGenerateBillPdfBase64(...args),
}));

import { GET } from './route';
import { BillNotFoundError, InvalidBillIdentifierError } from '@/lib/server/pdf/billDataMapper';

describe('GET /api/billing/pdf/[id] error classification', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSessionToken.mockResolvedValue('valid-session');
  });

  it('returns 401 when session is missing', async () => {
    mockGetSessionToken.mockResolvedValue(null);
    const req = new NextRequest('http://localhost/api/billing/pdf/BIL-1');
    const res = await GET(req, { params: Promise.resolve({ id: 'BIL-1' }) });
    expect(res.status).toBe(401);
  });

  it('returns 400 when bill identifier is blank', async () => {
    const req = new NextRequest('http://localhost/api/billing/pdf/%20');
    const res = await GET(req, { params: Promise.resolve({ id: '   ' }) });
    expect(res.status).toBe(400);
  });

  it('returns 400 when mapBillData throws InvalidBillIdentifierError', async () => {
    mockMapBillData.mockRejectedValue(new InvalidBillIdentifierError());
    const req = new NextRequest('http://localhost/api/billing/pdf/BAD');
    const res = await GET(req, { params: Promise.resolve({ id: 'BAD' }) });
    expect(res.status).toBe(400);
  });

  it('returns 404 when bill is not found', async () => {
    mockMapBillData.mockRejectedValue(new BillNotFoundError('MISSING-1'));
    const req = new NextRequest('http://localhost/api/billing/pdf/MISSING-1');
    const res = await GET(req, { params: Promise.resolve({ id: 'MISSING-1' }) });
    expect(res.status).toBe(404);
  });

  it('returns 500 with safe message on internal rendering error without leaking internals', async () => {
    mockMapBillData.mockResolvedValue({
      id: 'BIL-1',
      billNumber: '1/2026-27',
      totalInWords: 'One Hundred',
      client: { name: 'Client A' },
      totals: { grandTotal: 100 },
    });
    mockGenerateBillHtml.mockImplementation(() => {
      throw new Error('SECRET_INTERNAL_PATH C:\\secret\\file.ts stack trace');
    });
    const req = new NextRequest('http://localhost/api/billing/pdf/BIL-1');
    const res = await GET(req, { params: Promise.resolve({ id: 'BIL-1' }) });
    const body = await res.json();
    expect(res.status).toBe(500);
    expect(body.message).toBe('Failed to generate bill PDF');
    expect(JSON.stringify(body)).not.toContain('SECRET_INTERNAL_PATH');
  });

  it('returns 200 JSON with HTML fallback when Puppeteer is unavailable', async () => {
    mockMapBillData.mockResolvedValue({
      id: 'BIL-1',
      billNumber: '1/2026-27',
      totalInWords: 'One Hundred',
      client: { name: 'Client A' },
      totals: { grandTotal: 100 },
    });
    mockGenerateBillHtml.mockReturnValue('<html><body>Invoice</body></html>');
    mockGenerateBillPdfBase64.mockRejectedValue(new Error('No Chrome'));
    const req = new NextRequest('http://localhost/api/billing/pdf/BIL-1');
    const res = await GET(req, { params: Promise.resolve({ id: 'BIL-1' }) });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.pdfBase64).toBeNull();
    expect(body.data.html).toContain('Invoice');
  });
});
