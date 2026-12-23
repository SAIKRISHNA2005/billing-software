import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const mockGetSessionToken = vi.fn();
const mockCallAppsScript = vi.fn();

vi.mock('@/lib/server/session', () => ({
  getSessionToken: () => mockGetSessionToken(),
}));

vi.mock('@/lib/server/appsScriptClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/server/appsScriptClient')>();
  return {
    ...actual,
    callAppsScript: (...args: unknown[]) => mockCallAppsScript(...args),
  };
});

import { GET } from './route';

describe('GET /api/settings/audit RBAC status mapping', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSessionToken.mockReturnValue('op-session');
  });

  it('returns 401 when session token is missing', async () => {
    mockGetSessionToken.mockReturnValue(null);
    const res = await GET(new NextRequest('http://localhost/api/settings/audit'));
    expect(res.status).toBe(401);
  });

  it('returns 403 when Apps Script returns FORBIDDEN for non-admin', async () => {
    mockCallAppsScript.mockResolvedValue({
      success: false,
      data: null,
      message: 'Forbidden: admin role required',
      errors: [{ code: 'FORBIDDEN', message: 'Forbidden: admin role required' }],
    });
    const res = await GET(new NextRequest('http://localhost/api/settings/audit'));
    expect(res.status).toBe(403);
  });

  it('returns 200 when Apps Script succeeds for admin', async () => {
    mockCallAppsScript.mockResolvedValue({
      success: true,
      data: { items: [], total: 0 },
      message: 'OK',
      errors: [],
    });
    const res = await GET(new NextRequest('http://localhost/api/settings/audit'));
    expect(res.status).toBe(200);
  });
});
