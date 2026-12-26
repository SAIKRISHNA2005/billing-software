import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import axios from 'axios';
import AuditLogPage from './page';

vi.mock('axios', async () => {
  const actual = await vi.importActual<typeof import('axios')>('axios');
  return {
    default: {
      ...actual.default,
      get: vi.fn(),
      isAxiosError: (e: unknown) => Boolean((e as { isAxiosError?: boolean })?.isAxiosError),
    },
  };
});

vi.mock('@/components/providers/ThemeContext', () => ({
  useTheme: () => ({ themeMode: 'light', isDark: false, toggleTheme: vi.fn() }),
}));

const mockedGet = axios.get as unknown as ReturnType<typeof vi.fn>;

describe('OBS-RBAC-UI-01: /settings/audit authorization & error states', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    if (!window.matchMedia) {
      window.matchMedia = vi.fn().mockImplementation((q: string) => ({
        matches: false,
        media: q,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }));
    }
  });

  it('1 & 5: Operator receiving HTTP 403 sees Access Denied, not "No data" or protected info', async () => {
    mockedGet.mockRejectedValue({
      isAxiosError: true,
      response: { status: 403, data: { success: false, message: 'Forbidden: Insufficient privileges. Required role: admin' } },
    });

    render(<AuditLogPage />);
    await waitFor(() => {
      expect(screen.getByTestId('audit-access-denied')).toBeTruthy();
      expect(screen.getByText('Access Denied')).toBeTruthy();
      expect(screen.getByText(/Administrator privileges are required/i)).toBeTruthy();
    });
    expect(screen.queryByText('No data')).toBeNull();
    expect(screen.queryByPlaceholderText(/Search action/i)).toBeNull();
  });

  it('2: Admin receiving HTTP 200 sees real audit log data', async () => {
    mockedGet.mockResolvedValue({
      data: {
        success: true,
        data: {
          items: [
            {
              id: 'AUD-1',
              timestamp: '2026-12-25T08:00:00.000Z',
              userId: 'USR-001',
              location: 'Chennai, Tamil Nadu, India',
              action: 'LOGIN',
              entity: 'users',
              entityId: 'USR-001',
              newValue: '{}',
            },
          ],
          page: 1,
          limit: 20,
          total: 1,
        },
      },
    });

    render(<AuditLogPage />);
    await waitFor(() => {
      expect(screen.getByText('LOGIN')).toBeTruthy();
      expect(screen.getAllByText('USR-001').length).toBeGreaterThan(0);
    });
    expect(screen.queryByTestId('audit-access-denied')).toBeNull();
  });

  it('3: Admin receiving HTTP 200 with empty list sees legitimate empty state', async () => {
    mockedGet.mockResolvedValue({
      data: {
        success: true,
        data: { items: [], page: 1, limit: 20, total: 0 },
      },
    });

    render(<AuditLogPage />);
    await waitFor(() => {
      expect(screen.getAllByText('No data').length).toBeGreaterThan(0);
    });
    expect(screen.queryByTestId('audit-access-denied')).toBeNull();
    expect(screen.queryByTestId('audit-load-error')).toBeNull();
  });

  it('4: Unauthenticated HTTP 401 shows clear authentication error Alert (not "No data")', async () => {
    mockedGet.mockRejectedValue({
      isAxiosError: true,
      response: { status: 401, data: { success: false, message: 'Unauthorized session' } },
    });

    render(<AuditLogPage />);
    await waitFor(() => {
      expect(screen.getByTestId('audit-load-error')).toBeTruthy();
      expect(screen.getByText(/Authentication required/i)).toBeTruthy();
    });
    expect(screen.queryByText('No data')).toBeNull();
  });
});
