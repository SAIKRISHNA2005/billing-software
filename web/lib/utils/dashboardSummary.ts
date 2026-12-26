export interface CompanyBillingChartPoint {
  companyName: string;
  totalBilling: number;
  billsCount: number;
}

export interface PendingCompanyChartPoint {
  companyName: string;
  amount: number;
  count: number;
}

export interface DashboardSummaryLike {
  todaysTrips?: number;
  todaysEnquiries?: number;
  pendingBillsCount?: number;
  pendingBillsAmount?: number;
  processedBillsTodayCount?: number;
  todaysRevenue?: number;
  todaysExpenses?: number;
  pendingVendorPayments?: number;
  totalLoadingAmount?: number;
  totalGeneralAmount?: number;
  currentFinancialYear?: string;
  companyBillingChart?: unknown[];
  pendingBillsCompanyChart?: unknown[];
  dailyRevenueChart?: unknown[];
  allDailyTrend?: Record<string, unknown>;
  recentBills?: unknown[];
  recentEnquiries?: unknown[];
  vehicleAlerts?: unknown[];
  [key: string]: unknown;
}

const NUMERIC_FIELDS = [
  'todaysTrips',
  'todaysEnquiries',
  'pendingBillsCount',
  'pendingBillsAmount',
  'processedBillsTodayCount',
  'todaysRevenue',
  'todaysExpenses',
  'pendingVendorPayments',
] as const;

/**
 * Validates the raw JSON response from GET /api/dashboard/summary.
 * Rejects non-success flags, null/array/primitive bodies, and malformed numeric fields
 * so failed or corrupted payloads never render as genuine ₹0.00 KPIs.
 */
export function validateDashboardSummaryPayload(response: unknown): DashboardSummaryLike {
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    throw new Error('Malformed dashboard response received from server.');
  }
  const env = response as Record<string, unknown>;
  if (env.success !== true) {
    const msg = typeof env.message === 'string' && env.message.trim()
      ? env.message.trim()
      : 'Failed to load dashboard summary.';
    throw new Error(msg);
  }
  const data = env.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Malformed dashboard summary payload received from server.');
  }
  const obj = data as DashboardSummaryLike;
  for (const field of NUMERIC_FIELDS) {
    const rawVal: unknown = obj[field];
    if (rawVal !== undefined && rawVal !== null && rawVal !== '') {
      const n = Number(rawVal);
      if (!Number.isFinite(n)) {
        throw new Error(`Invalid numeric field "${field}" in dashboard summary.`);
      }
    }
  }
  return obj;
}

/**
 * Returns only real company billing entries from the API response.
 * Never injects hardcoded placeholder business names (e.g., SPT Logistics, Prime Transport, Global Freight).
 */
export function sanitizeCompanyBillingChart(raw: unknown): CompanyBillingChartPoint[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)))
    .map((item) => ({
      companyName: String(item.companyName ?? '').trim() || 'Unknown Company',
      totalBilling: Number.isFinite(Number(item.totalBilling)) ? Number(item.totalBilling) : 0,
      billsCount: Number.isFinite(Number(item.billsCount)) ? Number(item.billsCount) : 0,
    }));
}

/**
 * Returns only real pending unbilled job distribution entries from the API response.
 * Never injects synthetic placeholder bars when no unbilled jobs exist.
 */
export function sanitizePendingCompanyChart(raw: unknown): PendingCompanyChartPoint[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)))
    .map((item) => ({
      companyName: String(item.companyName ?? '').trim() || 'Unknown Company',
      amount: Number.isFinite(Number(item.amount)) ? Number(item.amount) : 0,
      count: Number.isFinite(Number(item.count)) ? Number(item.count) : 0,
    }));
}

/**
 * Extracts a safe user-facing error message from an unknown fetch/query error.
 */
export function getDashboardErrorMessage(err: unknown): string {
  if (err && typeof err === 'object') {
    const axiosLike = err as { response?: { data?: { message?: unknown } }; message?: unknown };
    const apiMsg = axiosLike.response?.data?.message;
    if (typeof apiMsg === 'string' && apiMsg.trim()) return sanitizeErrorLine(apiMsg.trim());
    if (typeof axiosLike.message === 'string' && axiosLike.message.trim()) return sanitizeErrorLine(axiosLike.message.trim());
  }
  return 'Unable to load dashboard summary. Please retry.';
}

function sanitizeErrorLine(raw: string): string {
  // Never leak stack traces, HTML blobs, or multi-line internal errors
  const firstLine = raw.split(/\r?\n/)[0].trim();
  if (/^\s*<!doctype|<html/i.test(firstLine) || /\bat\s+\S+\s+\(/.test(firstLine)) {
    return 'Unable to load dashboard summary. Please retry.';
  }
  return firstLine.length > 220 ? `${firstLine.slice(0, 217).trimEnd()}...` : firstLine;
}

/**
 * Formats the dashboard error Alert description with guaranteed spacing and punctuation
 * between the server message and explanatory fallback notice.
 */
export function formatDashboardErrorDescription(err: unknown): string {
  const base = getDashboardErrorMessage(err);
  const withPeriod = /[.!?]$/.test(base) ? base : `${base}.`;
  return `${withPeriod} Live KPIs and charts are hidden so unavailable figures are never shown as ₹0.00.`;
}
