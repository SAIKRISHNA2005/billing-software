export interface NormalizedVendorReportRow {
  vendorId: string;
  vendorName: string;
  contactPerson?: string;
  phone?: string;
  vehicleCount: number;
  tripCount: number;
  advance: number;
  diesel: number;
  halting: number;
  extraAdvance: number;
  bonus: number;
  totalAmount: number;
  paid: number;
  pending: number;
}

export interface NormalizedVendorReportTotals {
  vehicleCount: number;
  tripCount: number;
  advance: number;
  diesel: number;
  halting: number;
  extraAdvance: number;
  bonus: number;
  totalAmount: number;
  paid: number;
  pending: number;
  grossPending: number;
  overpaidCredit: number;
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Normalizes backend Vendor.getVendorReport() response (canonical singular keys:
 * grandTotal, vehicleCount, tripCount) with safe fallback for legacy plural keys.
 */
export function normalizeVendorReportResponse(data: unknown): {
  rows: NormalizedVendorReportRow[];
  grandTotal: NormalizedVendorReportTotals | null;
} {
  if (!data || typeof data !== 'object') {
    return { rows: [], grandTotal: null };
  }
  const obj = data as Record<string, unknown>;
  const rawRows = Array.isArray(obj.rows) ? obj.rows : [];
  const rows: NormalizedVendorReportRow[] = rawRows.map((item) => {
    const r = (item || {}) as Record<string, unknown>;
    return {
      vendorId: String(r.vendorId ?? ''),
      vendorName: String(r.vendorName ?? ''),
      contactPerson: typeof r.contactPerson === 'string' ? r.contactPerson : undefined,
      phone: typeof r.phone === 'string' ? r.phone : undefined,
      vehicleCount: num(r.vehicleCount ?? r.vehiclesCount),
      tripCount: num(r.tripCount ?? r.tripsCount),
      advance: num(r.advance),
      diesel: num(r.diesel),
      halting: num(r.halting),
      extraAdvance: num(r.extraAdvance),
      bonus: num(r.bonus),
      totalAmount: num(r.totalAmount),
      paid: num(r.paid),
      pending: num(r.pending),
    };
  });

  const rawTotal = (obj.grandTotal ?? obj.grandTotals) as Record<string, unknown> | null | undefined;
  if (!rawTotal || typeof rawTotal !== 'object') {
    return { rows, grandTotal: null };
  }

  const pending = num(rawTotal.pending);
  let grossPendingPaise = 0;
  let overpaidCreditPaise = 0;
  for (const r of rows) {
    const p = Math.round(r.pending * 100);
    if (p > 0) grossPendingPaise += p;
    else if (p < 0) overpaidCreditPaise += p;
  }

  return {
    rows,
    grandTotal: {
      vehicleCount: num(rawTotal.vehicleCount ?? rawTotal.vehiclesCount),
      tripCount: num(rawTotal.tripCount ?? rawTotal.tripsCount),
      advance: num(rawTotal.advance),
      diesel: num(rawTotal.diesel),
      halting: num(rawTotal.halting),
      extraAdvance: num(rawTotal.extraAdvance),
      bonus: num(rawTotal.bonus),
      totalAmount: num(rawTotal.totalAmount),
      paid: num(rawTotal.paid),
      pending,
      grossPending: rawTotal.grossPending !== undefined ? num(rawTotal.grossPending) : grossPendingPaise / 100,
      overpaidCredit: rawTotal.overpaidCredit !== undefined ? num(rawTotal.overpaidCredit) : overpaidCreditPaise / 100,
    },
  };
}
