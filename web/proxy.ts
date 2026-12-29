import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { getSafeRedirectPath, validateCsrfHeaders } from '@/lib/server/requestSecurity';

const SESSION_COOKIE_NAME = process.env.SESSION_COOKIE_NAME || 'tms_session';
const PUBLIC_API_ROUTES = new Set(['/api/health', '/api/auth/login']);
const PUBLIC_PAGE_ROUTES = new Set(['/login']);

export function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  const sessionToken = req.cookies.get(SESSION_COOKIE_NAME)?.value?.trim() || '';

  // 1. API protection: consistent CSRF enforcement + optimistic unauthenticated 401 JSON guard
  if (pathname.startsWith('/api/')) {
    const csrf = validateCsrfHeaders(req.method, req.headers);
    if (!csrf.ok) {
      return NextResponse.json(
        {
          success: false,
          data: null,
          message: csrf.message,
          errors: [{ code: csrf.code, message: csrf.message }],
        },
        { status: csrf.status }
      );
    }

    if (!PUBLIC_API_ROUTES.has(pathname) && !sessionToken) {
      return NextResponse.json(
        {
          success: false,
          data: null,
          message: 'Unauthorized session',
          errors: [{ code: 'UNAUTHORIZED', message: 'Authentication required' }],
        },
        { status: 401 }
      );
    }

    return NextResponse.next();
  }

  // 2. Root index: server-side redirect to avoid unauthenticated app-shell flashes
  if (pathname === '/') {
    const target = sessionToken ? '/dashboard' : '/login';
    return NextResponse.redirect(new URL(target, req.url));
  }

  // 3. Public login page remains accessible without session
  if (PUBLIC_PAGE_ROUTES.has(pathname)) {
    return NextResponse.next();
  }

  // 4. All other application routes require a session cookie (authoritative validation still runs server-side in API/GAS)
  if (!sessionToken) {
    const safeNext = getSafeRedirectPath(pathname + search, '/dashboard');
    const loginUrl = new URL('/login', req.url);
    if (safeNext !== '/dashboard') {
      loginUrl.searchParams.set('next', safeNext);
    }
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg|robots.txt|sitemap.xml|manifest.webmanifest|.*\\.(?:png|jpg|jpeg|gif|webp|svg|ico|css|js|map|woff|woff2)$).*)'],
};
