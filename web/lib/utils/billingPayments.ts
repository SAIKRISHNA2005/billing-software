export interface BillSummaryLike {
  id: string;
  billNumber?: string;
  clientId?: string;
  clientName?: string;
  status?: string;
  pendingAmount?: number | string;
  outstandingAmount?: number | string;
  totalAmount?: number | string;
}

export interface PaymentLike {
  id: string;
  billId?: string;
  billNumber?: string;
  clientId?: string;
  clientName?: string;
  amount?: number | string;
  paymentMode?: string;
  paymentDate?: string;
  referenceNo?: string;
}

export interface BillsPageResponse {
  success?: boolean;
  data?: {
    items?: BillSummaryLike[];
    total?: number;
    page?: number;
    limit?: number;
    totalPages?: number;
    clients?: Array<{ id: string; name: string }>;
  } | BillSummaryLike[];
}

/**
 * Fetches all pages of bills safely using bounded page loops (maxPages guard).
 */
export async function fetchAllBillsPages(
  fetchPage: (page: number, limit: number) => Promise<BillsPageResponse>,
  pageSize = 100,
  maxPages = 50
): Promise<{ bills: BillSummaryLike[]; clients: Array<{ id: string; name: string }> }> {
  const byId = new Map<string, BillSummaryLike>();
  const clientMap = new Map<string, string>();
  let page = 1;
  let totalPages = 1;

  while (page <= totalPages && page <= maxPages) {
    const res = await fetchPage(page, pageSize);
    if (!res || !res.success || !res.data) break;

    if (Array.isArray(res.data)) {
      for (const b of res.data) {
        if (b && b.id) byId.set(String(b.id), b);
      }
      break;
    }

    const items = Array.isArray(res.data.items) ? res.data.items : [];
    for (const b of items) {
      if (b && b.id) byId.set(String(b.id), b);
    }
    if (Array.isArray(res.data.clients)) {
      for (const c of res.data.clients) {
        if (c && c.id && c.name) clientMap.set(String(c.id), String(c.name));
      }
    }

    const reportedTotalPages = Number(res.data.totalPages);
    const total = Number(res.data.total);
    if (Number.isFinite(reportedTotalPages) && reportedTotalPages >= 1) {
      totalPages = reportedTotalPages;
    } else if (Number.isFinite(total) && total >= 0) {
      totalPages = Math.max(1, Math.ceil(total / pageSize));
    } else {
      break;
    }

    if (items.length === 0) break;
    page += 1;
  }

  return {
    bills: Array.from(byId.values()),
    clients: Array.from(clientMap.entries()).map(([id, name]) => ({ id, name })),
  };
}

/**
 * Computes total outstanding receivables in integer paise (exact, no float drift).
 * Only counts positive pending balances on non-deleted PROCESSED bills (excludes DRAFTs & overpayments).
 */
export function sumPendingReceivablesINR(bills: BillSummaryLike[]): number {
  let paise = 0;
  for (const b of bills) {
    if (String(b.status || '').toUpperCase() !== 'PROCESSED') continue;
    const raw = b.pendingAmount ?? b.outstandingAmount ?? 0;
    const p = Math.round((Number(raw) || 0) * 100);
    if (p > 0) paise += p;
  }
  return paise / 100;
}

/**
 * Enriches blank clientName values on payment rows using bill and client lookup maps.
 */
export function enrichPaymentClientNames<T extends PaymentLike>(
  payments: T[],
  bills: BillSummaryLike[],
  clients: Array<{ id: string; name: string }> = []
): T[] {
  const clientById = new Map<string, string>();
  for (const c of clients) {
    if (c && c.id && c.name) clientById.set(String(c.id), String(c.name));
  }
  const billClientName = new Map<string, string>();
  const billNumberClientName = new Map<string, string>();
  for (const b of bills) {
    const name = (b.clientName && String(b.clientName).trim())
      || (b.clientId ? clientById.get(String(b.clientId)) : '')
      || '';
    if (name) {
      if (b.id) billClientName.set(String(b.id), name);
      if (b.billNumber) billNumberClientName.set(String(b.billNumber), name);
    }
  }

  return payments.map((p) => {
    const existing = typeof p.clientName === 'string' ? p.clientName.trim() : '';
    if (existing) return p;
    const resolved =
      (p.billId ? billClientName.get(String(p.billId)) : '')
      || (p.billNumber ? billNumberClientName.get(String(p.billNumber)) : '')
      || (p.clientId ? clientById.get(String(p.clientId)) : '')
      || '';
    return { ...p, clientName: resolved || '-' };
  });
}
