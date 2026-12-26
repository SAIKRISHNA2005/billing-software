import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const callAppsScriptMock = vi.fn();
const getSessionTokenMock = vi.fn();

vi.mock('@/lib/server/appsScriptClient', () => ({
  callAppsScript: (...args: unknown[]) => callAppsScriptMock(...args),
  getHttpStatusForApiResponse: (res: { success?: boolean; errors?: Array<{ code?: string }>; message?: string }) => {
    if (res?.success) return 200;
    const code = res?.errors?.[0]?.code || '';
    if (code === 'CONCURRENCY_CONFLICT' || /CONCURRENCY_CONFLICT/i.test(res?.message || '')) return 409;
    if (code === 'VALIDATION_ERROR') return 400;
    if (code === 'NOT_FOUND') return 404;
    return 400;
  },
}));

vi.mock('@/lib/server/session', () => ({
  getSessionToken: () => getSessionTokenMock(),
}));

import { PUT } from './route';

function makeReq(body: unknown) {
  return new NextRequest('http://127.0.0.1:3000/api/expenses/general/GEXP-1', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const ctx = { params: Promise.resolve({ id: 'GEXP-1' }) };

describe('OBS-OCC-GEXP-01: PUT /api/expenses/general/[id] OCC validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSessionTokenMock.mockResolvedValue('tok-valid');
  });

  it('1 & 5: preserves valid expectedUpdatedAt and updates successfully', async () => {
    const ts = '2026-12-25T08:00:00.000Z';
    callAppsScriptMock.mockResolvedValue({ success: true, data: { id: 'GEXP-1', amount: 550, updatedAt: '2026-12-25T08:05:00.000Z' } });

    const res = await PUT(makeReq({ category: 'Internet', amount: 550, description: 'Updated', expectedUpdatedAt: ts }), ctx);
    expect(res.status).toBe(200);
    expect(callAppsScriptMock).toHaveBeenCalledWith(
      'generalExpense.update',
      { id: 'GEXP-1', patch: { category: 'Internet', amount: 550, description: 'Updated', expectedUpdatedAt: ts } },
      'tok-valid'
    );
  });

  it('2: fails closed with HTTP 400 when expectedUpdatedAt is missing', async () => {
    const res = await PUT(makeReq({ amount: 550 }), ctx);
    expect(res.status).toBe(400);
    expect(callAppsScriptMock).not.toHaveBeenCalled();
  });

  it('3: rejects invalid (non-date) expectedUpdatedAt with HTTP 400', async () => {
    const res = await PUT(makeReq({ amount: 550, expectedUpdatedAt: 'not-a-timestamp' }), ctx);
    expect(res.status).toBe(400);
    expect(callAppsScriptMock).not.toHaveBeenCalled();
  });

  it('4: returns HTTP 409 when backend detects a stale version conflict', async () => {
    callAppsScriptMock.mockResolvedValue({
      success: false,
      data: null,
      message: 'CONCURRENCY_CONFLICT: Record modified by another user',
      errors: [{ code: 'CONCURRENCY_CONFLICT', message: 'Stale version' }],
    });

    const res = await PUT(makeReq({ amount: 550, expectedUpdatedAt: '2026-12-25T07:00:00.000Z' }), ctx);
    expect(res.status).toBe(409);
  });

  it('6: rejects unrelated unexpected payload fields (strict schema, no passthrough bypass)', async () => {
    const res = await PUT(makeReq({ amount: 550, expectedUpdatedAt: '2026-12-25T08:00:00.000Z', role: 'admin' }), ctx);
    expect(res.status).toBe(400);
    expect(callAppsScriptMock).not.toHaveBeenCalled();
  });

  it('7: rejects unauthenticated requests with HTTP 401', async () => {
    getSessionTokenMock.mockResolvedValue(null);
    const res = await PUT(makeReq({ amount: 550, expectedUpdatedAt: '2026-12-25T08:00:00.000Z' }), ctx);
    expect(res.status).toBe(401);
    expect(callAppsScriptMock).not.toHaveBeenCalled();
  });

  it('preserves existing business validation (negative amount rejected with 400)', async () => {
    const res = await PUT(makeReq({ amount: -10, expectedUpdatedAt: '2026-12-25T08:00:00.000Z' }), ctx);
    expect(res.status).toBe(400);
    expect(callAppsScriptMock).not.toHaveBeenCalled();
  });
});
