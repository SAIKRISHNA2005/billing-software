/**
 * Frontend Idempotency Key & Uncertain Network Detection Utilities
 * Matches backend IdempotencyModule contract: 8..128 chars matching /^[A-Za-z0-9:_\-\.]+$/
 */

export function createIdempotencyKey(prefix = 'tms'): string {
  const safePrefix = String(prefix || 'tms')
    .replace(/[^A-Za-z0-9_-]/g, '')
    .slice(0, 24) || 'tms';

  let randomPart = '';
  if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    randomPart = globalThis.crypto.randomUUID().replace(/-/g, '');
  } else {
    randomPart =
      Date.now().toString(36) +
      Math.random().toString(36).slice(2, 10) +
      Math.random().toString(36).slice(2, 10);
  }

  return `${safePrefix}_${Date.now().toString(36)}_${randomPart}`.slice(0, 96);
}

/**
 * Returns true if an Axios/fetch error represents a network drop, timeout,
 * or 5xx/gateway failure where the server may already have processed the mutation.
 * In these cases, the exact same idempotencyKey MUST be reused on retry.
 */
export function isUncertainNetworkError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as {
    code?: string;
    message?: string;
    response?: { status?: number };
    request?: unknown;
  };
  if (e.code === 'ECONNABORTED' || e.code === 'ERR_NETWORK' || e.code === 'ETIMEDOUT') {
    return true;
  }
  if (!e.response && e.request) {
    return true;
  }
  const status = e.response?.status;
  if (typeof status === 'number' && status >= 500) {
    return true;
  }
  if (typeof e.message === 'string' && /network|timeout|aborted|offline|failed to fetch/i.test(e.message)) {
    return true;
  }
  return false;
}
