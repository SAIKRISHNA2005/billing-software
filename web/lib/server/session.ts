import { cookies } from 'next/headers';

export const SESSION_COOKIE_NAME = process.env.SESSION_COOKIE_NAME || 'tms_session';

/**
 * Gets the current session token from httpOnly cookie.
 */
export async function getSessionToken(): Promise<string | null> {
  const cookieStore = await cookies();
  const sessionCookie = cookieStore.get(SESSION_COOKIE_NAME);
  return sessionCookie?.value || null;
}
