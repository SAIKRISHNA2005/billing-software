import { NextResponse } from 'next/server';
import { callAppsScript } from '@/lib/server/appsScriptClient';
import { getSessionToken, SESSION_COOKIE_NAME } from '@/lib/server/session';
import { serverCache } from '@/lib/server/cache';

export async function POST() {
  const token = await getSessionToken();

  if (token) {
    serverCache.invalidatePattern('user_session_' + token);
    try {
      // Invalidate session on Google Apps Script backend
      await callAppsScript('auth.logout', {}, token);
    } catch {
      // Continue clearing cookie even if backend fails
    }
  }

  const response = NextResponse.json({
    success: true,
    data: null,
    message: 'Logged out successfully',
  });

  // Explicitly clear session cookie with matching attributes
  response.cookies.set(SESSION_COOKIE_NAME, '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });

  return response;
}
