import { describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { getSafeRedirectPath, validateCsrfHeaders } from './requestSecurity';
import { proxy } from '../../proxy';

const COOKIE_NAME = process.env.SESSION_COOKIE_NAME || 'tms_session';
const BASE_URL = 'https://billingsoft-sage.vercel.app';

const ALL_PROTECTED_PAGE_ROUTES = [
  '/dashboard',
  '/enquiries',
  '/enquiries/new',
  '/enquiries/ENQ-10001',
  '/enquiries/ENQ-10001/edit',
  '/operations/pending',
  '/operations/movement',
  '/operations/completed',
  '/billing/pending',
  '/billing/create',
  '/billing/preview',
  '/billing/ageing',
  '/billing/payments',
  '/billing/processed',
  '/billing/processed/BIL-10001',
  '/billing/processed/BIL-10001/edit',
  '/vendors',
  '/vendors/VND-001',
  '/vendors/payments',
  '/vendors/report',
  '/expenses/general',
  '/expenses/loading',
  '/reports/daily',
  '/reports/billing',
  '/reports/company',
  '/reports/vendor',
  '/exports/excel',
  '/exports/pdf',
  '/settings/master',
  '/settings/profile',
  '/settings/audit',
  '/trashbin',
];

function makeReq(pathAndQuery: string, init: { method?: string; headers?: Record<string, string>; cookie?: string } = {}) {
  const headers = new Headers(init.headers || {});
  if (!headers.has('host')) headers.set('host', 'billingsoft-sage.vercel.app');
  if (init.cookie) headers.set('cookie', init.cookie);
  return new NextRequest(new URL(pathAndQuery, BASE_URL), {
    method: init.method || 'GET',
    headers,
  });
}

describe('getSafeRedirectPath (open-redirect & loop prevention)', () => {
  it('allows valid internal relative paths with query strings', () => {
    expect(getSafeRedirectPath('/billing/processed')).toBe('/billing/processed');
    expect(getSafeRedirectPath('/enquiries?stage=PENDING')).toBe('/enquiries?stage=PENDING');
    expect(getSafeRedirectPath('/vendors/VND-001')).toBe('/vendors/VND-001');
  });

  it('rejects external, protocol-relative, backslash, control-char, and /login loop targets', () => {
    expect(getSafeRedirectPath('https://evil.example.com/phish')).toBe('/dashboard');
    expect(getSafeRedirectPath('//evil.example.com')).toBe('/dashboard');
    expect(getSafeRedirectPath('/\\evil.example.com')).toBe('/dashboard');
    expect(getSafeRedirectPath('javascript:alert(1)')).toBe('/dashboard');
    expect(getSafeRedirectPath('/login')).toBe('/dashboard');
    expect(getSafeRedirectPath('/login?next=/dashboard')).toBe('/dashboard');
    expect(getSafeRedirectPath('/dashboard\r\nSet-Cookie: a=1')).toBe('/dashboard');
    expect(getSafeRedirectPath(null)).toBe('/dashboard');
  });
});

describe('validateCsrfHeaders', () => {
  it('allows GET requests regardless of Origin', () => {
    const res = validateCsrfHeaders('GET', new Headers({ origin: 'https://evil.example.com', host: 'billingsoft-sage.vercel.app' }));
    expect(res.ok).toBe(true);
  });

  it('allows same-origin mutating requests including x-forwarded-host', () => {
    const h = new Headers({
      origin: 'https://billingsoft-sage.vercel.app',
      'x-forwarded-host': 'billingsoft-sage.vercel.app, proxy.internal',
    });
    expect(validateCsrfHeaders('POST', h).ok).toBe(true);
    expect(validateCsrfHeaders('PUT', h).ok).toBe(true);
    expect(validateCsrfHeaders('PATCH', h).ok).toBe(true);
    expect(validateCsrfHeaders('DELETE', h).ok).toBe(true);
  });

  it('rejects cross-origin, null, and malformed Origin headers on mutating requests', () => {
    for (const badOrigin of ['https://evil.example.com', 'null', 'not-a-url']) {
      const res = validateCsrfHeaders('POST', new Headers({ origin: badOrigin, host: 'billingsoft-sage.vercel.app' }));
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.status).toBe(403);
        expect(res.code).toBe('CSRF_FORBIDDEN');
      }
    }
  });

  it('rejects Sec-Fetch-Site: cross-site when Origin is omitted', () => {
    const res = validateCsrfHeaders('POST', new Headers({ 'sec-fetch-site': 'cross-site', host: 'billingsoft-sage.vercel.app' }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.status).toBe(403);
  });

  it('allows non-browser API clients omitting both Origin and Sec-Fetch-Site', () => {
    const res = validateCsrfHeaders('POST', new Headers({ host: 'billingsoft-sage.vercel.app' }));
    expect(res.ok).toBe(true);
  });
});

describe('Next.js 16 proxy.ts server-side route & API protection', () => {
  it('redirects unauthenticated direct access for all 32 protected page routes to /login', () => {
    expect(ALL_PROTECTED_PAGE_ROUTES.length).toBe(32);
    for (const route of ALL_PROTECTED_PAGE_ROUTES) {
      const res = proxy(makeReq(route));
      expect(res.status, `Route ${route} should redirect`).toBe(307);
      const loc = new URL(res.headers.get('location') || '');
      expect(loc.pathname).toBe('/login');
      if (route !== '/dashboard') {
        expect(loc.searchParams.get('next')).toBe(route);
      }
    }
  });

  it('redirects root / server-side based on session cookie presence', () => {
    const unauth = proxy(makeReq('/'));
    expect(unauth.status).toBe(307);
    expect(new URL(unauth.headers.get('location') || '').pathname).toBe('/login');

    const authed = proxy(makeReq('/', { cookie: `${COOKIE_NAME}=opaque-token` }));
    expect(authed.status).toBe(307);
    expect(new URL(authed.headers.get('location') || '').pathname).toBe('/dashboard');
  });

  it('keeps /login accessible without redirect loops even with a stale cookie', () => {
    expect(proxy(makeReq('/login')).status).toBe(200);
    expect(proxy(makeReq('/login', { cookie: `${COOKIE_NAME}=stale-token` })).status).toBe(200);
  });

  it('allows protected pages through when session cookie exists (authoritative validation happens in API/GAS)', () => {
    const res = proxy(makeReq('/settings/audit', { cookie: `${COOKIE_NAME}=opaque-token` }));
    expect(res.status).toBe(200);
  });

  it('enforces public vs protected API boundaries returning JSON 401 (never HTML)', async () => {
    expect(proxy(makeReq('/api/health')).status).toBe(200);
    expect(proxy(makeReq('/api/auth/login', { method: 'POST', headers: { origin: BASE_URL } })).status).toBe(200);

    for (const apiPath of [
      '/api/auth/me',
      '/api/auth/logout',
      '/api/enquiries',
      '/api/billing/bills',
      '/api/settings/audit',
      '/api/trashbin/purge',
      '/api/exports/report-csv?report=enquiries',
    ]) {
      const method = apiPath === '/api/auth/logout' || apiPath === '/api/trashbin/purge' ? 'POST' : 'GET';
      const res = proxy(makeReq(apiPath, { method, headers: { origin: BASE_URL } }));
      expect(res.status, `API ${apiPath} should return 401`).toBe(401);
      expect(res.headers.get('content-type') || '').toContain('application/json');
    }
  });

  it('rejects cross-origin POST /api/auth/logout and other mutating APIs with 403 JSON', async () => {
    for (const apiPath of [
      '/api/auth/login',
      '/api/auth/logout',
      '/api/auth/change-password',
      '/api/billing/bills',
      '/api/billing/payments',
      '/api/settings',
      '/api/trashbin/purge',
    ]) {
      const res = proxy(
        makeReq(apiPath, {
          method: 'POST',
          headers: { origin: 'https://attacker.example.com' },
          cookie: `${COOKIE_NAME}=opaque-token`,
        })
      );
      expect(res.status, `Cross-origin ${apiPath} should return 403`).toBe(403);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.errors?.[0]?.code).toBe('CSRF_FORBIDDEN');
    }
  });

  it('allows same-origin authenticated POST /api/auth/logout', () => {
    const res = proxy(
      makeReq('/api/auth/logout', {
        method: 'POST',
        headers: { origin: BASE_URL },
        cookie: `${COOKIE_NAME}=opaque-token`,
      })
    );
    expect(res.status).toBe(200);
  });
});
