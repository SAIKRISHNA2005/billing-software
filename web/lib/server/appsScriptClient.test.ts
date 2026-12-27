import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callAppsScript, getHttpStatusForApiResponse } from './appsScriptClient';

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

  it('maps INTERNAL_ERROR to 500, BACKEND_CONNECTION_ERROR/INVALID_JSON_RESPONSE/APPS_SCRIPT_404 to 502, and APPS_SCRIPT_TIMEOUT to 504', () => {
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
        message: 'Apps Script request timed out after 20000ms',
        errors: [{ code: 'APPS_SCRIPT_TIMEOUT', message: 'Apps Script request timed out after 20000ms' }],
      })
    ).toBe(504);

    expect(
      getHttpStatusForApiResponse({
        success: false,
        data: null,
        message: 'Failed to communicate with Google Apps Script backend: timeout',
        errors: [{ code: 'BACKEND_CONNECTION_ERROR', message: 'timeout' }],
      })
    ).toBe(504);

    expect(
      getHttpStatusForApiResponse({
        success: false,
        data: null,
        message: 'Failed to communicate with Google Apps Script backend: ECONNRESET',
        errors: [{ code: 'BACKEND_CONNECTION_ERROR', message: 'ECONNRESET' }],
      })
    ).toBe(502);

    expect(
      getHttpStatusForApiResponse({
        success: false,
        data: null,
        message: 'Received invalid response from Google Apps Script backend.',
        errors: [{ code: 'INVALID_JSON_RESPONSE', message: 'bad html' }],
      })
    ).toBe(502);
  });
});

describe('F-21 cache: no-store and 52s wall-clock deadline enforcement', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.APPS_SCRIPT_EXEC_URL = 'https://script.google.com/macros/s/STAGING_TEST/exec';
    process.env.APPS_SCRIPT_SHARED_SECRET = 'test-secret-0123456789';
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('passes cache: "no-store" on both initial POST and manual redirect GET calls', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: 'https://script.googleusercontent.com/macros/echo?user_content_key=abc' },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, data: { ok: true }, message: 'OK', errors: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    vi.stubGlobal('fetch', fetchMock);

    const res = await callAppsScript('health');
    expect(res.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1]?.cache).toBe('no-store');
    expect(fetchMock.mock.calls[0][1]?.method).toBe('POST');
    expect(fetchMock.mock.calls[1][1]?.cache).toBe('no-store');
    expect(fetchMock.mock.calls[1][1]?.method).toBe('GET');
  });

  it('retries a retryable read-only call after a transient failure and succeeds', async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('transient socket hang up'))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, data: { ok: true }, message: 'OK', errors: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
    vi.stubGlobal('fetch', fetchMock);

    const promise = callAppsScript('auth.me', {}, 'sess-tok');
    await vi.runAllTimersAsync();
    const res = await promise;

    expect(res.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('aborts an individual slow attempt at 20s and respects the 52s total deadline', async () => {
    vi.useFakeTimers();
    const seenSignals: AbortSignal[] = [];
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      const sig = init?.signal as AbortSignal;
      seenSignals.push(sig);
      return new Promise<Response>((_resolve, reject) => {
        sig.addEventListener('abort', () => reject(sig.reason || new Error('aborted')));
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const start = Date.now();
    const promise = callAppsScript('auth.me', {}, 'sess-tok');
    await vi.runAllTimersAsync();
    const res = await promise;
    const elapsed = Date.now() - start;

    expect(res.success).toBe(false);
    expect(res.errors?.[0]?.code).toBe('APPS_SCRIPT_TIMEOUT');
    // Attempt 1 (20s) + backoff (1.5s) + Attempt 2 (20s) + backoff (3s) + Attempt 3 (7.5s remaining >= 5s) = 52s cap!
    expect(elapsed).toBeLessThanOrEqual(52000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(seenSignals.every((s) => s.aborted)).toBe(true);
  });

  it('stops retrying when fewer than 5 seconds remain in the 52s deadline', async () => {
    vi.useFakeTimers();
    let calls = 0;
    let resolvedAt = 0;
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      calls++;
      const sig = init?.signal as AbortSignal;
      return new Promise<Response>((_resolve, reject) => {
        const inner = setTimeout(() => reject(new Error(`slow error ${calls}`)), 26500);
        sig.addEventListener('abort', () => {
          clearTimeout(inner);
          reject(sig.reason || new Error(`timeout ${calls}`));
        });
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const start = Date.now();
    const promise = callAppsScript('health').then((r) => {
      resolvedAt = Date.now() - start;
      return r;
    });
    await vi.runAllTimersAsync();
    const res = await promise;

    expect(res.success).toBe(false);
    expect(res.errors?.[0]?.code).toBe('APPS_SCRIPT_TIMEOUT');
    expect(resolvedAt).toBeLessThanOrEqual(52000);
  });

  it('skips retry immediately when remaining deadline is below 5000ms', async () => {
    const nowSpy = vi.spyOn(Date, 'now');
    // t=0 at deadline init; t=48000 right after first fetch rejects (only 4000ms left < 5000ms)
    nowSpy
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(0)
      .mockReturnValue(48000);

    const fetchMock = vi.fn().mockRejectedValueOnce(new Error('slow transient failure'));
    vi.stubGlobal('fetch', fetchMock);

    const res = await callAppsScript('health');
    expect(res.success).toBe(false);
    expect(res.errors?.[0]?.code).toBe('BACKEND_CONNECTION_ERROR');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('gives heavy bill.create sagas up to 35s per attempt so 23s live writes do not spuriously abort at 20s (TC-BILL-03)', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      const sig = init?.signal as AbortSignal;
      return new Promise<Response>((resolve, reject) => {
        const done = setTimeout(() => {
          resolve(
            new Response(JSON.stringify({ success: true, data: { id: 'BIL-OK' }, message: 'OK', errors: [] }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
          );
        }, 23500);
        sig.addEventListener('abort', () => {
          clearTimeout(done);
          reject(sig.reason || new Error('aborted'));
        });
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const promise = callAppsScript('bill.create', { idempotencyKey: 'TEST-BILL-KEY-1234' }, 'sess-tok');
    await vi.runAllTimersAsync();
    const res = await promise;

    expect(res.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
