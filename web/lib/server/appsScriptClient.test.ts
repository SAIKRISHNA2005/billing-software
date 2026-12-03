import { describe, expect, it } from 'vitest';
import { getHttpStatusForApiResponse } from './appsScriptClient';

describe('getHttpStatusForApiResponse', () => {
  it('returns 200 when success is true', () => {
    expect(
      getHttpStatusForApiResponse({ success: true, data: { ok: true }, message: 'OK' })
    ).toBe(200);
  });

  it('maps UNAUTHORIZED and session errors to HTTP 401', () => {
    expect(
      getHttpStatusForApiResponse({
        success: false,
        data: null,
        message: 'Session expired: Please log in again.',
        errors: [{ code: 'UNAUTHORIZED', message: 'Session expired' }],
      })
    ).toBe(401);

    expect(
      getHttpStatusForApiResponse({
        success: false,
        data: null,
        message: 'Authentication required: No session token provided.',
      })
    ).toBe(401);
  });

  it('maps FORBIDDEN and insufficient privileges to HTTP 403', () => {
    expect(
      getHttpStatusForApiResponse({
        success: false,
        data: null,
        message: 'Forbidden: Insufficient privileges. Required role: admin',
        errors: [{ code: 'FORBIDDEN', message: 'Forbidden' }],
      })
    ).toBe(403);
  });

  it('maps CONCURRENCY_CONFLICT and CORRUPT_VERSION_STATE to HTTP 409', () => {
    expect(
      getHttpStatusForApiResponse({
        success: false,
        data: { latestRecord: { id: 'CMP-1', updatedAt: '2026-11-30T10:00:00.000Z' } },
        message: 'CONCURRENCY_CONFLICT: Record modified',
        errors: [{ code: 'CONCURRENCY_CONFLICT', message: 'Record modified' }],
      })
    ).toBe(409);

    expect(
      getHttpStatusForApiResponse({
        success: false,
        data: null,
        message: 'CORRUPT_VERSION_STATE: missing updatedAt',
        errors: [{ code: 'CORRUPT_VERSION_STATE', message: 'missing updatedAt' }],
      })
    ).toBe(409);
  });

  it('maps IDEMPOTENCY_KEY_REUSE to HTTP 422 and fencing/ledger codes to 409/500', () => {
    expect(
      getHttpStatusForApiResponse({
        success: false,
        data: null,
        message: 'IDEMPOTENCY_KEY_REUSE: different payload',
        errors: [{ code: 'IDEMPOTENCY_KEY_REUSE', message: 'different payload' }],
      })
    ).toBe(422);

    expect(
      getHttpStatusForApiResponse({
        success: false,
        data: null,
        message: 'FENCING_VIOLATION',
        errors: [{ code: 'FENCING_VIOLATION', message: 'lease lost' }],
      })
    ).toBe(409);

    expect(
      getHttpStatusForApiResponse({
        success: false,
        data: null,
        message: 'LEDGER_UNAVAILABLE',
        errors: [{ code: 'LEDGER_UNAVAILABLE', message: 'ledger error' }],
      })
    ).toBe(500);
  });

  it('maps VALIDATION_ERROR and domain validation errors to HTTP 400', () => {
    expect(
      getHttpStatusForApiResponse({
        success: false,
        data: null,
        message: 'Vehicle number is required.',
        errors: [{ code: 'VALIDATION_ERROR', message: 'Vehicle number is required.' }],
      })
    ).toBe(400);
  });

  it('maps INTERNAL_ERROR and backend connection/misconfiguration errors to HTTP 500', () => {
    expect(
      getHttpStatusForApiResponse({
        success: false,
        data: null,
        message: 'An unexpected server error occurred',
        errors: [{ code: 'INTERNAL_ERROR', message: 'An unexpected server error occurred' }],
      })
    ).toBe(500);

    expect(
      getHttpStatusForApiResponse({
        success: false,
        data: null,
        message: 'Failed to communicate with Google Apps Script backend: timeout',
        errors: [{ code: 'BACKEND_CONNECTION_ERROR', message: 'timeout' }],
      })
    ).toBe(500);
  });
});
