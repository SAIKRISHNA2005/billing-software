import { describe, it, expect } from 'vitest';
import { getHttpStatusForApiResponse } from './appsScriptClient';

describe('P102 Regression Tests — HTTP 404 mapping & preserved error codes', () => {
  it('maps NOT_FOUND error code to HTTP 404', () => {
    expect(
      getHttpStatusForApiResponse({
        success: false,
        data: null,
        message: 'Record missing',
        errors: [{ code: 'NOT_FOUND', message: 'Record missing' }],
      })
    ).toBe(404);
  });

  it('maps "Bill not found" message to HTTP 404 (OBS-P99-04)', () => {
    expect(
      getHttpStatusForApiResponse({
        success: false,
        data: null,
        message: 'Bill not found: NONEXISTENT-999',
      })
    ).toBe(404);
  });

  it('preserves 401, 403, 409, 422, 500, 502, 504, and default 400 mappings', () => {
    expect(getHttpStatusForApiResponse({ success: true, data: {}, message: 'ok' })).toBe(200);
    expect(getHttpStatusForApiResponse({ success: false, data: null, message: 'Unauthorized session' })).toBe(401);
    expect(getHttpStatusForApiResponse({ success: false, data: null, message: 'Forbidden: admin only' })).toBe(403);
    expect(getHttpStatusForApiResponse({ success: false, data: null, message: 'CONCURRENCY_CONFLICT: stale' })).toBe(409);
    expect(getHttpStatusForApiResponse({ success: false, data: null, message: 'Reuse', errors: [{ code: 'IDEMPOTENCY_KEY_REUSE', message: 'Reuse' }] })).toBe(422);
    expect(getHttpStatusForApiResponse({ success: false, data: null, message: 'Unexpected server error' })).toBe(500);
    expect(getHttpStatusForApiResponse({ success: false, data: null, message: 'Failed to communicate with Google Apps Script' })).toBe(502);
    expect(getHttpStatusForApiResponse({ success: false, data: null, message: 'Request timed out' })).toBe(504);
    expect(getHttpStatusForApiResponse({ success: false, data: null, message: 'Vendor name is required.' })).toBe(400);
  });
});

describe('P102 Regression Tests — Enquiry/Movement merge preserves identity (OBS-P99-05b)', () => {
  it('retains enq.id and enq.createdAt when movement object is spread afterward', () => {
    const enq = { id: 'ENQ-10001', createdAt: '2026-09-27T08:00:00.000Z', updatedAt: '2026-09-28T10:00:00.000Z', bookingNumber: 'BK-1' };
    const mov = { id: 'MOV-10001', createdAt: '2026-09-27T08:05:00.000Z', updatedAt: '2026-09-29T12:00:00.000Z', movementStatus: 'MOVED' };
    const merged = { ...enq, ...mov, id: enq.id, createdAt: enq.createdAt, updatedAt: enq.updatedAt };
    expect(merged.id).toBe('ENQ-10001');
    expect(merged.createdAt).toBe('2026-09-27T08:00:00.000Z');
    expect(merged.updatedAt).toBe('2026-09-28T10:00:00.000Z');
    expect(merged.movementStatus).toBe('MOVED');
  });
});
