const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function isMutatingMethod(method: string): boolean {
  return MUTATING_METHODS.has(String(method || '').toUpperCase());
}

/**
 * Validates that a post-login redirect target is strictly an internal relative path.
 * Blocks protocol-relative URLs (//evil.com), backslash variants (/\evil.com),
 * absolute URLs (https://...), control chars, and /login loops.
 */
export function getSafeRedirectPath(rawNext: string | null | undefined, fallback = '/dashboard'): string {
  if (!rawNext || typeof rawNext !== 'string') return fallback;
  const trimmed = rawNext.trim();
  if (!trimmed.startsWith('/')) return fallback;
  if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return fallback;
  if (/[\u0000-\u001f\u007f\\]/.test(trimmed)) return fallback;
  if (trimmed === '/login' || trimmed.startsWith('/login?') || trimmed.startsWith('/login/')) {
    return fallback;
  }
  try {
    const parsed = new URL(trimmed, 'http://localhost');
    if (parsed.origin !== 'http://localhost') return fallback;
    const normalized = parsed.pathname + parsed.search + parsed.hash;
    if (!normalized.startsWith('/') || normalized.startsWith('//')) return fallback;
    if (parsed.pathname === '/login') return fallback;
    return normalized;
  } catch {
    return fallback;
  }
}

export type CsrfCheckResult =
  | { ok: true }
  | { ok: false; status: 403; code: 'CSRF_FORBIDDEN'; message: string };

/**
 * Validates cross-origin safety for state-changing API requests.
 * - Rejects malformed Origin headers or Origin="null".
 * - Rejects Origin host mismatches against x-forwarded-host / host.
 * - Rejects browser requests with Sec-Fetch-Site: cross-site when Origin is absent.
 * - Allows same-origin browser calls and non-browser clients sending neither header.
 */
export function validateCsrfHeaders(
  method: string,
  headers: { get(name: string): string | null }
): CsrfCheckResult {
  if (!isMutatingMethod(method)) {
    return { ok: true };
  }

  const originHeader = headers.get('origin');
  const forwardedHost = headers.get('x-forwarded-host');
  const hostHeader = (forwardedHost ? forwardedHost.split(',')[0] : headers.get('host'))?.trim() || '';

  if (originHeader !== null && originHeader.trim() !== '') {
    const originTrimmed = originHeader.trim();
    if (originTrimmed.toLowerCase() === 'null') {
      return {
        ok: false,
        status: 403,
        code: 'CSRF_FORBIDDEN',
        message: 'Forbidden: Cross-origin request rejected',
      };
    }
    try {
      const originHost = new URL(originTrimmed).host.toLowerCase();
      if (!hostHeader || originHost !== hostHeader.toLowerCase()) {
        return {
          ok: false,
          status: 403,
          code: 'CSRF_FORBIDDEN',
          message: 'Forbidden: Cross-origin request rejected',
        };
      }
      return { ok: true };
    } catch {
      return {
        ok: false,
        status: 403,
        code: 'CSRF_FORBIDDEN',
        message: 'Forbidden: Invalid Origin header',
      };
    }
  }

  const secFetchSite = headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    return {
      ok: false,
      status: 403,
      code: 'CSRF_FORBIDDEN',
      message: 'Forbidden: Cross-site request rejected',
    };
  }

  return { ok: true };
}
