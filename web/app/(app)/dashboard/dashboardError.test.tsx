import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from 'antd';
import axios from 'axios';
import DashboardPage from './page';
import {
  validateDashboardSummaryPayload,
  sanitizeCompanyBillingChart,
  sanitizePendingCompanyChart,
  getDashboardErrorMessage,
  formatDashboardErrorDescription,
} from '@/lib/utils/dashboardSummary';

vi.mock('axios', () => ({
  default: {
    get: vi.fn(),
  },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/dashboard',
}));

vi.mock('@/components/providers/ThemeContext', () => ({
  useTheme: () => ({ themeMode: 'light', isDark: false, toggleTheme: vi.fn() }),
}));

// Stub Recharts primitives in jsdom so tests stay fast and avoid loading the full d3/SVG engine
vi.mock('recharts', () => {
  const Box = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  const Empty = () => null;
  return {
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
      <div style={{ width: 600, height: 280 }}>{children}</div>
    ),
    ComposedChart: Box,
    BarChart: Box,
    Bar: Empty,
    Area: Empty,
    Cell: Empty,
    XAxis: Empty,
    YAxis: Empty,
    Tooltip: Empty,
    CartesianGrid: Empty,
    Legend: Empty,
  };
});

const mockedGet = axios.get as unknown as ReturnType<typeof vi.fn>;

function renderDashboard() {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        gcTime: 0,
      },
    },
  });
  return render(
    <QueryClientProvider client={client}>
      <App>
        <DashboardPage />
      </App>
    </QueryClientProvider>
  );
}

const VALID_SUMMARY = {
  todaysTrips: 3,
  todaysEnquiries: 2,
  pendingBillsCount: 5,
  pendingBillsAmount: 125000,
  processedBillsTodayCount: 1,
  todaysRevenue: 45000,
  todaysExpenses: 8200.5,
  pendingVendorPayments: 1066910,
  totalLoadingAmount: 6200.5,
  totalGeneralAmount: 2000,
  currentFinancialYear: '2026-27',
  companyBillingChart: [{ companyName: 'FIRST SOLAR', totalBilling: 326100, billsCount: 10 }],
  pendingBillsCompanyChart: [{ companyName: 'FIRST SOLAR', amount: 125000, count: 5 }],
  dailyRevenueChart: [{ date: '2026-12-25', displayDate: '25/12', revenue: 45000, billsCount: 1, trips: 3 }],
  allDailyTrend: {},
  recentBills: [],
  recentEnquiries: [],
  vehicleAlerts: [],
};

describe('QA-UI-012: dashboardSummary helpers', () => {
  it('validates 200 valid data and rejects malformed payloads and invalid numeric fields', () => {
    expect(validateDashboardSummaryPayload({ success: true, data: VALID_SUMMARY }).todaysRevenue).toBe(45000);
    expect(() => validateDashboardSummaryPayload(null)).toThrow(/Malformed/);
    expect(() => validateDashboardSummaryPayload([])).toThrow(/Malformed/);
    expect(() => validateDashboardSummaryPayload({ success: false, message: 'Server boom' })).toThrow('Server boom');
    expect(() => validateDashboardSummaryPayload({ success: true, data: null })).toThrow(/Malformed/);
    expect(() => validateDashboardSummaryPayload({ success: true, data: 'corrupted' })).toThrow(/Malformed/);
    expect(() => validateDashboardSummaryPayload({ success: true, data: { todaysRevenue: 'not-a-number' } })).toThrow(/todaysRevenue/);
  });

  it('never returns hardcoded sample business names on empty or missing chart data', () => {
    expect(sanitizeCompanyBillingChart([])).toEqual([]);
    expect(sanitizeCompanyBillingChart(undefined)).toEqual([]);
    expect(sanitizePendingCompanyChart([])).toEqual([]);
    expect(sanitizePendingCompanyChart(null)).toEqual([]);
    const rawStr = JSON.stringify(sanitizeCompanyBillingChart([]));
    expect(rawStr).not.toContain('SPT Logistics');
    expect(rawStr).not.toContain('Prime Transport');
    expect(rawStr).not.toContain('Global Freight');
  });

  it('extracts safe error messages and formats description with proper spacing & punctuation', () => {
    expect(getDashboardErrorMessage({ response: { data: { message: 'Injected 500' } } })).toBe('Injected 500');
    expect(getDashboardErrorMessage(new Error('Network Error'))).toBe('Network Error');
    expect(getDashboardErrorMessage(undefined)).toContain('Unable to load dashboard summary');
    expect(getDashboardErrorMessage(new Error('Boom\n    at foo (file.ts:1:1)'))).toBe('Boom');
    expect(getDashboardErrorMessage(new Error('<!doctype html><html>502</html>'))).toContain('Unable to load dashboard summary');
    expect(formatDashboardErrorDescription({ response: { data: { message: 'Injected 500' } } })).toBe(
      'Injected 500. Live KPIs and charts are hidden so unavailable figures are never shown as ₹0.00.'
    );
    expect(formatDashboardErrorDescription(new Error('Server failed.'))).toBe(
      'Server failed. Live KPIs and charts are hidden so unavailable figures are never shown as ₹0.00.'
    );
  });
});

describe('QA-UI-012: DashboardPage states & retry behaviour', () => {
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

  it('1 & 9: renders genuine KPIs and charts when API returns 200 with valid data', async () => {
    mockedGet.mockImplementation((url: string) => {
      if (url === '/api/dashboard/summary') return Promise.resolve({ data: { success: true, data: VALID_SUMMARY } });
      if (url === '/api/vehicles/alerts') return Promise.resolve({ data: { success: true, data: [] } });
      return Promise.reject(new Error('unexpected ' + url));
    });

    renderDashboard();
    await waitFor(() => {
      expect(screen.getByText('₹10,66,910.00')).toBeTruthy();
      expect(screen.getByText('₹45,000.00')).toBeTruthy();
    });
    expect(screen.queryByTestId('dashboard-error-state')).toBeNull();
    expect(screen.queryByText(/SPT Logistics/i)).toBeNull();
    expect(screen.queryByText(/Prime Transport/i)).toBeNull();
    expect(screen.queryByText(/Global Freight/i)).toBeNull();
  });

  it('2, 7 & 8: shows clear error state (not ₹0.00 KPIs or fake names) when API returns HTTP 500', async () => {
    mockedGet.mockImplementation((url: string) => {
      if (url === '/api/dashboard/summary') {
        return Promise.reject({ response: { status: 500, data: { success: false, message: 'Internal server error' } } });
      }
      return Promise.resolve({ data: { success: true, data: [] } });
    });

    renderDashboard();
    await waitFor(() => {
      expect(screen.getByTestId('dashboard-error-state')).toBeTruthy();
      expect(screen.getByText('Unable to load dashboard data')).toBeTruthy();
    });
    // Must NEVER display KPI cards or ₹0.00 figures on failed load
    expect(screen.queryByText('₹0.00')).toBeNull();
    expect(screen.queryByText(/Pending Vendor Balances/i)).toBeNull();
    expect(screen.queryByText(/SPT Logistics/i)).toBeNull();
    expect(screen.queryByText(/Prime Transport/i)).toBeNull();
    expect(screen.queryByText(/Global Freight/i)).toBeNull();
  });

  it('3: shows error state when API returns malformed data', async () => {
    mockedGet.mockResolvedValue({ data: { success: true, data: 'not-an-object' } });
    renderDashboard();
    await waitFor(() => {
      expect(screen.getByTestId('dashboard-error-state')).toBeTruthy();
      expect(screen.getByText(/Malformed dashboard summary payload/i)).toBeTruthy();
    });
    expect(screen.queryByText('₹0.00')).toBeNull();
  });

  it('4: shows error state on network failure', async () => {
    mockedGet.mockRejectedValue(new Error('Network Error'));
    renderDashboard();
    await waitFor(() => {
      expect(screen.getByTestId('dashboard-error-state')).toBeTruthy();
      expect(screen.getByText(/Network Error/i)).toBeTruthy();
    });
    expect(screen.queryByText('₹0.00')).toBeNull();
  });

  it('5 & 6: Retry recovers genuine data and removes the error state', async () => {
    let calls = 0;
    mockedGet.mockImplementation((url: string) => {
      if (url === '/api/dashboard/summary') {
        calls += 1;
        if (calls === 1) {
          return Promise.reject({ response: { status: 500, data: { success: false, message: 'Temporary 500' } } });
        }
        return Promise.resolve({ data: { success: true, data: VALID_SUMMARY } });
      }
      return Promise.resolve({ data: { success: true, data: [] } });
    });

    renderDashboard();
    await waitFor(() => {
      expect(screen.getByTestId('dashboard-error-state')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /Retry/i }));

    await waitFor(() => {
      expect(screen.queryByTestId('dashboard-error-state')).toBeNull();
      expect(screen.getByText('₹10,66,910.00')).toBeTruthy();
    });
    expect(calls).toBe(2);
  });

  it('8b: empty real chart arrays render honest Empty states with zero sample business names', async () => {
    mockedGet.mockImplementation((url: string) => {
      if (url === '/api/dashboard/summary') {
        return Promise.resolve({
          data: {
            success: true,
            data: { ...VALID_SUMMARY, companyBillingChart: [], pendingBillsCompanyChart: [] },
          },
        });
      }
      return Promise.resolve({ data: { success: true, data: [] } });
    });

    renderDashboard();
    await waitFor(() => {
      expect(screen.getByText('No company billing data available')).toBeTruthy();
      expect(screen.getByText('No pending unbilled jobs')).toBeTruthy();
    });
    expect(screen.queryByText(/SPT Logistics/i)).toBeNull();
    expect(screen.queryByText(/Prime Transport/i)).toBeNull();
    expect(screen.queryByText(/Global Freight/i)).toBeNull();
  });

  it('OBS-DASH-LOAD-01: initial loading renders skeletons, not ₹0.00 KPIs, empty charts, fake names, or errors', async () => {
    let resolveSummary: ((v: unknown) => void) | undefined;
    mockedGet.mockImplementation((url: string) => {
      if (url === '/api/dashboard/summary') {
        return new Promise((res) => { resolveSummary = res; });
      }
      return Promise.resolve({ data: { success: true, data: [] } });
    });

    renderDashboard();
    expect(screen.getByTestId('dashboard-loading-state')).toBeTruthy();
    expect(screen.queryByTestId('dashboard-error-state')).toBeNull();
    expect(screen.queryByText('₹0.00')).toBeNull();
    expect(screen.queryByText(/Pending Vendor Balances/i)).toBeNull();
    expect(screen.queryByText('No company billing data available')).toBeNull();
    expect(screen.queryByText('No pending unbilled jobs')).toBeNull();
    expect(screen.queryByText(/SPT Logistics|Prime Transport|Global Freight/i)).toBeNull();

    resolveSummary?.({ data: { success: true, data: VALID_SUMMARY } });
    await waitFor(() => {
      expect(screen.queryByTestId('dashboard-loading-state')).toBeNull();
      expect(screen.getByText('₹10,66,910.00')).toBeTruthy();
    });
  });

  it('background refresh failure retains real data and shows stale-data warning', async () => {
    let calls = 0;
    mockedGet.mockImplementation((url: string) => {
      if (url === '/api/dashboard/summary') {
        calls += 1;
        if (calls === 1) return Promise.resolve({ data: { success: true, data: VALID_SUMMARY } });
        return Promise.reject({ response: { status: 500, data: { success: false, message: 'Refresh timeout' } } });
      }
      return Promise.resolve({ data: { success: true, data: [] } });
    });

    renderDashboard();
    await waitFor(() => {
      expect(screen.getByText('₹10,66,910.00')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /Refresh/i }));

    await waitFor(() => {
      expect(screen.getByText('Dashboard refresh failed — showing last loaded figures')).toBeTruthy();
    });
    expect(screen.getByText('₹10,66,910.00')).toBeTruthy();
    expect(screen.queryByTestId('dashboard-error-state')).toBeNull();
  }, 15000);

  it('partial vehicle-alerts failure remains non-blocking while KPIs stay visible', async () => {
    mockedGet.mockImplementation((url: string) => {
      if (url === '/api/dashboard/summary') return Promise.resolve({ data: { success: true, data: VALID_SUMMARY } });
      if (url === '/api/vehicles/alerts') {
        return Promise.reject({ response: { status: 500, data: { success: false, message: 'Alerts unavailable' } } });
      }
      return Promise.reject(new Error('unexpected ' + url));
    });

    renderDashboard();
    await waitFor(() => {
      expect(screen.getByText('Vehicle compliance alerts unavailable')).toBeTruthy();
      expect(screen.getByText('₹10,66,910.00')).toBeTruthy();
    });
    expect(screen.queryByTestId('dashboard-error-state')).toBeNull();
  });
});
