import fs from 'fs';
import path from 'path';
import { callAppsScript } from '@/lib/server/appsScriptClient';
import { numberToWordsINR } from '@/lib/utils/pdfHelper';
import { BillData, BillChargeItem } from './types';
import { extractContainersFromEnquiry } from '@/lib/utils/enquiryContainers';

interface RawBillItem {
  enquiryId?: string;
  description?: string;
  amount?: number;
  freightAmount?: number;
  haltingAmount?: number;
  advanceAmount?: number;
  otherCharges?: number;
  rate?: number;
}

interface RawEnquiry {
  id: string;
  enquiryNumber?: string | number;
  transactionNumber?: string;
  loadingType?: string;
  vehicleId?: string;
  vehicleNo?: string;
  vehicleNumber?: string;
  containerId?: string;
  containerNo?: string;
  containerNumber?: string;
  containerSize?: string;
  noOfContainers?: number;
  truckCount20?: number;
  truckCount40?: number;
  containerFrom?: string;
  containerTo?: string;
  sealNumber?: string;
  freightAmount?: number;
  haltingDays?: number;
  haltingAmount?: number;
  advanceAmount?: number;
  otherCharges?: number;
  clientAddress?: string;
  billId?: string;
  product?: string;
  cargo?: string;
}

/**
 * Helper to convert local image to base64 Data URL if it's a real user-uploaded image
 */
function getAssetDataUri(filename: string): string | undefined {
  try {
    const filePath = path.join(process.cwd(), 'public', 'assets', 'billing', filename);
    if (!fs.existsSync(filePath)) return undefined;
    const stats = fs.statSync(filePath);
    // Ignore placeholder 1x1 transparent PNGs (< 200 bytes)
    if (stats.size < 250) return undefined;
    const buffer = fs.readFileSync(filePath);
    const mime = filename.endsWith('.svg') ? 'image/svg+xml' : 'image/png';
    return `data:${mime};base64,${buffer.toString('base64')}`;
  } catch {
    return undefined;
  }
}

/**
 * Format date from ISO or YYYY-MM-DD to DD-MM-YYYY
 */
function formatDateDDMMYYYY(dateStr?: string): string {
  if (!dateStr) {
    const istNow = new Date(Date.now() + 330 * 60 * 1000);
    return `${String(istNow.getUTCDate()).padStart(2, '0')}-${String(istNow.getUTCMonth() + 1).padStart(2, '0')}-${istNow.getUTCFullYear()}`;
  }
  try {
    const trimmed = String(dateStr).trim();
    if (/^\d{2}-\d{2}-\d{4}$/.test(trimmed)) return trimmed;
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const [y, m, d] = trimmed.split('-');
      return `${d}-${m}-${y}`;
    }
    if (trimmed.includes('T')) {
      const dt = new Date(trimmed);
      if (!isNaN(dt.getTime())) {
        // Convert UTC instant to Asia/Kolkata (+05:30) business date (DEF-3)
        const ist = new Date(dt.getTime() + 330 * 60 * 1000);
        return `${String(ist.getUTCDate()).padStart(2, '0')}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}-${ist.getUTCFullYear()}`;
      }
    }
    return trimmed;
  } catch {
    return dateStr;
  }
}

export class InvalidBillIdentifierError extends Error {
  constructor(message = 'A valid bill identifier (ID or Bill Number) is required.') {
    super(message);
    this.name = 'InvalidBillIdentifierError';
  }
}

export class BillNotFoundError extends Error {
  constructor(identifier: string) {
    super(`Bill or Invoice "${identifier}" could not be found.`);
    this.name = 'BillNotFoundError';
  }
}

/**
 * Maps raw bill and enquiry records from Excel / Backend into a clean BillData object
 */
export async function mapBillData(billIdentifier: string, sessionToken?: string | null): Promise<BillData> {
  if (!billIdentifier || !billIdentifier.trim()) {
    throw new InvalidBillIdentifierError();
  }

  const cleanIdentifier = billIdentifier.trim();
  let bill: any = null;
  let isUnbilledEnquirySynthetic = false;

  // 1. Fetch bill via Apps Script or local fallback
  try {
    const res = await callAppsScript<any>('bill.get', { id: cleanIdentifier }, sessionToken);
    if (res.success && res.data) {
      bill = res.data;
    }
  } catch (err) {
    console.warn('[BillDataMapper] Apps Script bill.get failed, checking local store:', err);
  }

  // 1b. If not found by ID, attempt listing to match by billNumber
  if (!bill) {
    try {
      const listRes = await callAppsScript<any>('bill.list', { search: cleanIdentifier, limit: 10 }, sessionToken);
      if (listRes.success && listRes.data?.items) {
        bill = listRes.data.items.find(
          (b: any) => b.id === cleanIdentifier || b.billNumber === cleanIdentifier
        );
      }
    } catch (err) { console.warn('[billDataMapper] Bill lookup fallback failed (L127):', err); }
  }

  // 1c. If still not found, check if cleanIdentifier is an Enquiry ID or Enquiry Number
  if (!bill) {
    try {
      // First check if an existing bill is linked to this enquiry in bill.list
      const listRes = await callAppsScript<any>('bill.list', { limit: 100 }, sessionToken);
      if (listRes.success && listRes.data?.items) {
        bill = listRes.data.items.find((b: any) =>
          b.enquiryId === cleanIdentifier ||
          b.enquiryNumber === cleanIdentifier ||
          (Array.isArray(b.enquiryIds) && b.enquiryIds.map(String).includes(cleanIdentifier)) ||
          (Array.isArray(b.enquiries) && b.enquiries.some((e: any) => e.id === cleanIdentifier || e.enquiryNumber === cleanIdentifier))
        );
      }
    } catch (err) { console.warn('[billDataMapper] Bill lookup fallback failed (L143):', err); }

    // If still not found, fetch the enquiry directly
    if (!bill) {
      try {
        const enqRes = await callAppsScript<any>('enquiry.get', { id: cleanIdentifier }, sessionToken);
        if (enqRes.success && enqRes.data) {
          const foundEnquiry = enqRes.data.enquiry || enqRes.data;
          if (foundEnquiry && foundEnquiry.id) {
            // Check if this enquiry references a billId
            if (foundEnquiry.billId) {
              try {
                const bRes = await callAppsScript<any>('bill.get', { id: foundEnquiry.billId }, sessionToken);
                if (bRes.success && bRes.data) {
                  bill = bRes.data;
                }
              } catch (err) { console.warn('[billDataMapper] Secondary bill fetch failed (L159):', err); }
            }

            // If enquiry is still unbilled or draft, construct a bill representation from the enquiry
            if (!bill) {
              isUnbilledEnquirySynthetic = true;
              const freightPaise = Math.round((Number(foundEnquiry.freightAmount) || 0) * 100);
              const haltingPaise = Math.round((Number(foundEnquiry.haltingAmount) || 0) * 100);
              const otherPaise = Math.round((Number(foundEnquiry.otherCharges) || 0) * 100);
              const advPaise = Math.round((Number(foundEnquiry.advanceAmount) || 0) * 100);
              const subtotalPaise = freightPaise + haltingPaise + otherPaise;
              const grandTotalPaise = Math.max(0, subtotalPaise - advPaise);

              bill = {
                id: foundEnquiry.id,
                billNumber: foundEnquiry.billNumber || `INV-${foundEnquiry.enquiryNumber || foundEnquiry.id}`,
                billingDate: foundEnquiry.completedAt || foundEnquiry.createdAt || new Date().toISOString(),
                createdAt: foundEnquiry.createdAt || new Date().toISOString(),
                status: foundEnquiry.status || 'DRAFT',
                companyId: foundEnquiry.companyId,
                companyName: foundEnquiry.companyName,
                clientId: foundEnquiry.clientId,
                clientName: foundEnquiry.clientName,
                clientAddress: foundEnquiry.clientAddress,
                enquiryId: foundEnquiry.id,
                enquiryIds: [foundEnquiry.id],
                enquiries: [foundEnquiry],
                items: [],
                subtotal: subtotalPaise / 100,
                totalAmount: grandTotalPaise / 100,
              };
            }
          }
        }
      } catch (err) { console.warn('[billDataMapper] Master lookup enrichment skipped (L192):', err); }
    }
  }

  if (!bill) {
    throw new BillNotFoundError(cleanIdentifier);
  }

  // 2. Fetch Linked Enquiries
  let linkedEnquiries: RawEnquiry[] = Array.isArray(bill.enquiries) ? bill.enquiries : [];

  if (linkedEnquiries.length === 0) {
    const enquiryIds: string[] = [];
    if (Array.isArray(bill.enquiryIds)) {
      bill.enquiryIds.forEach((id: any) => { if (id) enquiryIds.push(String(id)); });
    }
    if (bill.enquiryId && !enquiryIds.includes(String(bill.enquiryId))) {
      enquiryIds.push(String(bill.enquiryId));
    }
    if (bill.enquiryNumber && !enquiryIds.includes(String(bill.enquiryNumber))) {
      enquiryIds.push(String(bill.enquiryNumber));
    }

    try {
      const enqRes = await callAppsScript<any>('enquiry.list', { limit: 100 }, sessionToken);
      if (enqRes.success && enqRes.data?.items) {
        linkedEnquiries = enqRes.data.items.filter((e: any) =>
          e.billId === bill.id ||
          enquiryIds.includes(String(e.id)) ||
          enquiryIds.includes(String(e.enquiryNumber))
        );
      }
    } catch (err) { console.warn('[billDataMapper] Company enrichment lookup skipped (L224):', err); }

    // Fallback: If any enquiryId was missing from enquiry.list, fetch via enquiry.get
    if (linkedEnquiries.length < enquiryIds.length) {
      const existingIds = new Set(linkedEnquiries.map((e) => String(e.id)));
      for (const eId of enquiryIds) {
        if (!existingIds.has(eId)) {
          try {
            const single = await callAppsScript<any>('enquiry.get', { id: eId }, sessionToken);
            if (single.success && single.data) {
              const eObj = single.data.enquiry || single.data;
              linkedEnquiries.push(eObj);
            }
          } catch (err) { console.warn('[billDataMapper] Linked enquiry fetch skipped (L237):', err); }
        }
      }
    }
  }

  // 3. Resolve Client Details (Ensure address, GSTIN, and PAN are populated)
  let clientAddress = bill.clientAddress || bill.client?.address || '';
  let clientGstin = bill.clientGstin || bill.client?.gstin || bill.client?.gstNo || '';
  let clientPan = bill.clientPan || bill.client?.pan || bill.client?.panNo || '';
  const clientName = bill.clientName || bill.client?.name || 'SIA LOGISTICS GLOBAL';

  if ((!clientAddress || !clientGstin || !clientPan) && bill.clientId) {
    try {
      const cltRes = await callAppsScript<any>('clients.get', { id: bill.clientId }, sessionToken);
      if (cltRes.success && cltRes.data) {
        if (!clientAddress && cltRes.data.address) clientAddress = cltRes.data.address;
        if (!clientGstin && (cltRes.data.gstin || cltRes.data.gstNo)) clientGstin = cltRes.data.gstin || cltRes.data.gstNo;
        if (!clientPan && (cltRes.data.pan || cltRes.data.panNo)) clientPan = cltRes.data.pan || cltRes.data.panNo;
      }
    } catch (err) { console.warn('[billDataMapper] Client PAN enrichment skipped (L257):', err); }
  }

  if (!clientAddress) {
    const firstEnqWithAddr = linkedEnquiries.find((e) => e.clientAddress);
    clientAddress = firstEnqWithAddr?.clientAddress || '#37/24, Narayana Sarang Garden Street,\n5th Floor, Seethakathi Centre,\nParrys, Chennai - 600 001.';
  }

  if (!clientGstin) {
    clientGstin = '33AAECS1234F1Z5';
  }
  if (!clientPan) {
    clientPan = clientGstin && clientGstin.length >= 12 ? clientGstin.substring(2, 12) : 'AAECS1234F';
  }

  // 4b. Pre-fetch vehicle and container masters for ID resolution if necessary
  const vehicleMap = new Map<string, string>();
  const containerMap = new Map<string, string>();

  try {
    const vRes = await callAppsScript<any>('vehicles.list', { limit: 100 }, sessionToken);
    if (vRes.success && vRes.data?.items) {
      vRes.data.items.forEach((v: any) => {
        if (v.id && v.vehicleNumber) vehicleMap.set(v.id, v.vehicleNumber);
      });
    }
  } catch (err) { console.warn('[billDataMapper] Master enrichment lookup skipped (L283):', err); }

  try {
    const cRes = await callAppsScript<any>('containers.list', { limit: 100 }, sessionToken);
    if (cRes.success && cRes.data?.items) {
      cRes.data.items.forEach((c: any) => {
        if (c.id && c.containerNumber) containerMap.set(c.id, c.containerNumber);
      });
    }
  } catch (err) { console.warn('[billDataMapper] Master enrichment lookup skipped (L292):', err); }

  // 4c. Resolve Route, Load Types (set-based across combined enquiries) & Container Sizes
  // Never fabricate route defaults when source enquiries lack route fields (DEF-4, DEF-9).
  const loadTypesSet = new Set<string>();
  const routesSet = new Set<string>();
  let containerFrom = '';
  let containerTo = '';
  let truckCount20 = 0;
  let truckCount40 = 0;
  const truckNumbersSet = new Set<string>();
  const containerNumbersSet = new Set<string>();

  linkedEnquiries.forEach((e) => {
    if (e.loadingType && String(e.loadingType).trim()) {
      loadTypesSet.add(String(e.loadingType).trim());
    }
    const ef = e.containerFrom ? String(e.containerFrom).trim() : '';
    const et = e.containerTo ? String(e.containerTo).trim() : '';
    if (ef && !containerFrom) containerFrom = ef;
    if (et && !containerTo) containerTo = et;
    if (ef && et) routesSet.add(`${ef} TO ${et}`);
    else if (ef) routesSet.add(ef);
    else if (et) routesSet.add(et);

    // Vehicle numbers
    const vNo = e.vehicleNo || e.vehicleNumber || (e.vehicleId ? vehicleMap.get(e.vehicleId) : undefined);
    if (vNo && vNo !== '-') truckNumbersSet.add(vNo.trim());

    // Container numbers
    const cNo = e.containerNo || e.containerNumber || (e.containerId ? containerMap.get(e.containerId) : undefined);
    if (cNo && cNo !== '-') containerNumbersSet.add(cNo.trim());

    // Also collect all extra containers from enquiry
    const cList = extractContainersFromEnquiry(e);
    cList.forEach((rc) => {
      if (rc.vehicleNumber && rc.vehicleNumber !== '-') truckNumbersSet.add(rc.vehicleNumber.trim());
      if (rc.containerNumber && rc.containerNumber !== '-') containerNumbersSet.add(rc.containerNumber.trim());
    });

    // 20 FT vs 40 FT counts
    const count20 = Number(e.truckCount20) || 0;
    const count40 = Number(e.truckCount40) || 0;

    if (count20 > 0 || count40 > 0) {
      truckCount20 += count20;
      truckCount40 += count40;
    } else {
      const sizeStr = (e.containerSize || '').toUpperCase();
      const num = Number(e.noOfContainers) || 1;
      if (sizeStr.includes('20')) {
        truckCount20 += num;
      } else {
        truckCount40 += num;
      }
    }
  });

  const truckNumbers = Array.from(truckNumbersSet);
  const containerNumbers: string[] = Array.from(containerNumbersSet);
  const containersTable: Array<{ vehicleNumber: string; containerNumber: string; sealNumber?: string; enquiryRef?: string }> = [];
  linkedEnquiries.forEach((e) => {
    const enqRef = String(e.transactionNumber || e.enquiryNumber || e.id || '');
    const vNo = e.vehicleNo || e.vehicleNumber || (e.vehicleId ? vehicleMap.get(e.vehicleId) : undefined) || '-';
    const cNo = e.containerNo || e.containerNumber || (e.containerId ? containerMap.get(e.containerId) : undefined) || '-';
    const rawC = extractContainersFromEnquiry(e);
    if (rawC.length > 0) {
      rawC.forEach((rc) => {
        containersTable.push({
          vehicleNumber: rc.vehicleNumber || vNo || '-',
          containerNumber: rc.containerNumber || cNo || '-',
          sealNumber: rc.sealNumber || e.sealNumber || '-',
          enquiryRef: enqRef || '-',
        });
      });
    } else {
      containersTable.push({
        vehicleNumber: vNo || '-',
        containerNumber: cNo || '-',
        sealNumber: e.sealNumber || '-',
        enquiryRef: enqRef || '-',
      });
    }
  });
  if (containersTable.length === 0 && (truckNumbers.length > 0 || containerNumbers.length > 0)) {
    const maxLen = Math.max(truckNumbers.length, containerNumbers.length);
    for (let i = 0; i < maxLen; i++) {
      containersTable.push({
        vehicleNumber: truckNumbers[i] || truckNumbers[0] || '-',
        containerNumber: containerNumbers[i] || containerNumbers[0] || '-',
        sealNumber: '-',
        enquiryRef: '-',
      });
    }
  }

  // Helper: exact integer paise math to eliminate floating-point drift on invoice totals
  const toPaise = (val: unknown): number => {
    if (val === null || val === undefined || val === '') return 0;
    const n = Number(val);
    if (!Number.isFinite(n)) return 0;
    return Math.round(n * 100);
  };
  const fromPaise = (p: number): number => Math.round(p) / 100;

  // Helper to format currency inside formulas
  const formatINR = (val: number) =>
    Number(val).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // Helper to build truck/container pair HTML strictly from non-financial display metadata
  const buildPairsHtml = (pairs: { truck: string; container: string }[]) => `
      <table style="width: 100%; border: none; border-collapse: collapse; margin: 0; padding: 0;">
        <tbody>
          ${pairs.map((p) => `
            <tr>
              <td style="border: none; text-align: left; padding: 2px 14px 2px 0; font-size: 11px; font-weight: 600; color: #111; white-space: nowrap;">${p.truck}</td>
              <td style="border: none; text-align: left; padding: 2px 0; font-size: 11px; font-weight: 600; color: #111; white-space: nowrap;">${p.container}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `.trim();

  const buildDisplayPairs = (): { truck: string; container: string }[] => {
    if (containersTable.length > 0) {
      return containersTable.map((ct) => ({
        truck: ct.vehicleNumber || '-',
        container: ct.containerNumber || '-',
      }));
    }
    const maxLen = Math.max(truckNumbers.length, containerNumbers.length);
    if (maxLen > 0) {
      const out: { truck: string; container: string }[] = [];
      for (let i = 0; i < maxLen; i++) {
        out.push({
          truck: truckNumbers[i] || truckNumbers[0] || '-',
          container: containerNumbers[i] || containerNumbers[0] || '-',
        });
      }
      return out;
    }
    return [{ truck: '-', container: '-' }];
  };

  // 5. Build Charges Table — Processed bills MUST use persisted snapshot (never mutable enquiry amounts!)
  const rawItems: RawBillItem[] = Array.isArray(bill.items)
    ? bill.items.filter((it: any) => it && typeof it === 'object' && Number.isFinite(Number(it.amount)))
    : [];
  const isProcessedBill = String(bill.status || '').toUpperCase() === 'PROCESSED' && !isUnbilledEnquirySynthetic;
  const charges: BillChargeItem[] = [];

  let freightPaiseTotal = 0;
  let otherChargesPaiseTotal = 0;
  let haltingPaiseTotal = 0;
  let advancePaiseTotal = 0;
  let grandTotalPaise = 0;
  let snapshotSource: BillData['snapshotSource'] = 'DRAFT_DERIVED_FROM_ENQUIRY';
  let snapshotWarning: string | undefined;

  let currentSNo = 1;

  if (isProcessedBill && rawItems.length > 0) {
    // Authoritative persisted bill_items snapshot — linkedEnquiries ONLY contributes non-financial display pairs
    snapshotSource = 'PERSISTED_BILL_ITEMS';
    const displayPairs = buildDisplayPairs();
    const itemDescHtml = buildPairsHtml(displayPairs);
    const itemPlainDesc = displayPairs.map((p) => `${p.truck}\t${p.container}`).join('\n');

    let usedTruckTableHtml = false;
    rawItems.forEach((it, itemIdx) => {
      const rawAmtPaise = toPaise(it.amount);
      const desc = String(it.description || 'Freight Charges').trim();
      const descLower = desc.toLowerCase();
      const isFreight = descLower.includes('freight') || descLower.includes('transport');
      const isHalting = descLower.includes('halting');
      const isAdv = descLower.includes('advance') || rawAmtPaise < 0;
      const isStandardOther = descLower.startsWith('other charges') || descLower.startsWith('other ');
      const isCustom = !isFreight && !isHalting && !isAdv && !isStandardOther;
      const attachTruckTable = !usedTruckTableHtml && (isFreight || itemIdx === 0);
      if (attachTruckTable) usedTruckTableHtml = true;

      if (isAdv) {
        const advAbsPaise = Math.abs(rawAmtPaise);
        advancePaiseTotal += advAbsPaise;
        grandTotalPaise -= advAbsPaise;
        charges.push({
          sNo: currentSNo++,
          description: desc || itemPlainDesc,
          descriptionHtml: attachTruckTable ? itemDescHtml : undefined,
          freightCharges: null,
          otherCharges: null,
          haltingCharges: null,
          advance: fromPaise(advAbsPaise),
          rate: null,
          amount: -fromPaise(advAbsPaise),
        });
      } else if (isHalting) {
        haltingPaiseTotal += rawAmtPaise;
        grandTotalPaise += rawAmtPaise;
        charges.push({
          sNo: currentSNo++,
          description: desc || itemPlainDesc,
          descriptionHtml: attachTruckTable ? itemDescHtml : undefined,
          freightCharges: null,
          otherCharges: null,
          haltingCharges: fromPaise(rawAmtPaise),
          advance: null,
          rate: null,
          amount: fromPaise(rawAmtPaise),
        });
      } else if (isCustom) {
        const cleanName = desc.replace(/\s*-\s*enquiry\s*#.*$/i, '').replace(/\s*-\s*enq.*$/i, '').trim() || desc;
        otherChargesPaiseTotal += 0;
        grandTotalPaise += rawAmtPaise;
        charges.push({
          sNo: currentSNo++,
          description: desc || itemPlainDesc,
          descriptionHtml: attachTruckTable ? itemDescHtml : undefined,
          freightCharges: null,
          otherCharges: null,
          haltingCharges: null,
          advance: null,
          customCharges: rawAmtPaise > 0 ? [{ name: cleanName, amount: fromPaise(rawAmtPaise) }] : undefined,
          rate: null,
          amount: fromPaise(rawAmtPaise),
        });
      } else if (isStandardOther) {
        otherChargesPaiseTotal += rawAmtPaise;
        grandTotalPaise += rawAmtPaise;
        charges.push({
          sNo: currentSNo++,
          description: desc || itemPlainDesc,
          descriptionHtml: attachTruckTable ? itemDescHtml : undefined,
          freightCharges: null,
          otherCharges: fromPaise(rawAmtPaise),
          haltingCharges: null,
          advance: null,
          rate: null,
          amount: fromPaise(rawAmtPaise),
        });
      } else {
        freightPaiseTotal += rawAmtPaise;
        grandTotalPaise += rawAmtPaise;
        charges.push({
          sNo: currentSNo++,
          description: desc || itemPlainDesc,
          descriptionHtml: attachTruckTable ? itemDescHtml : undefined,
          freightCharges: fromPaise(rawAmtPaise),
          otherCharges: null,
          haltingCharges: null,
          advance: null,
          rate: null,
          amount: fromPaise(rawAmtPaise),
        });
      }
    });
  } else if (isProcessedBill && rawItems.length === 0) {
    // Historical processed bill lacking persisted bill_items — use persisted bill header ONLY (never mutable enquiry amounts!)
    snapshotSource = 'PERSISTED_BILL_HEADER_FALLBACK';
    snapshotWarning = 'Summary line rendered from persisted invoice header record (line-item snapshot unavailable).';

    const displayPairs = buildDisplayPairs();
    const descriptionHtml = buildPairsHtml(displayPairs);
    const plainDescription = displayPairs.map((p) => `${p.truck}\t${p.container}`).join('\n');
    const totalCount = (truckCount20 + truckCount40) || 1;
    const taxPaise = Math.max(0, toPaise(bill.taxAmount));
    const persistedTotalPaise = Math.max(0, toPaise(bill.totalAmount));
    const persistedSubtotalPaise = bill.subtotal !== undefined && bill.subtotal !== null && bill.subtotal !== '' && Number.isFinite(Number(bill.subtotal))
      ? Math.max(0, toPaise(bill.subtotal))
      : Math.max(0, persistedTotalPaise - taxPaise);
    const basePaise = persistedSubtotalPaise > 0 ? persistedSubtotalPaise : Math.max(0, persistedTotalPaise - taxPaise);
    const unitRatePaise = totalCount > 0 ? Math.round(basePaise / totalCount) : basePaise;

    charges.push({
      sNo: currentSNo++,
      description: plainDescription,
      descriptionHtml,
      freightFormula: basePaise > 0 ? `${totalCount} X ${formatINR(fromPaise(unitRatePaise))}` : undefined,
      freightCharges: basePaise > 0 ? fromPaise(basePaise) : null,
      otherCharges: null,
      haltingCharges: null,
      advance: null,
      rate: null,
      amount: fromPaise(basePaise),
    });

    freightPaiseTotal = basePaise;
    grandTotalPaise = persistedTotalPaise > 0 ? persistedTotalPaise : basePaise + taxPaise;
  } else if (linkedEnquiries.length > 0) {
    // Draft or unbilled synthetic enquiry: compute from enquiry fields using integer paise
    snapshotSource = 'DRAFT_DERIVED_FROM_ENQUIRY';
    linkedEnquiries.forEach((e) => {
      // 1. Vehicle number
      let vNum = e.vehicleNo || e.vehicleNumber || '';
      if (!vNum && e.vehicleId) {
        vNum = vehicleMap.get(e.vehicleId) || e.vehicleId;
      }

      // 2. Container number
      let cNum = e.containerNo || e.containerNumber || '';
      if (!cNum && e.containerId) {
        cNum = containerMap.get(e.containerId) || e.containerId;
      }
      if (!cNum) {
        const matchItem = rawItems.find((it) => it.enquiryId === e.id && it.description);
        if (matchItem?.description) {
          const match = matchItem.description.match(/([A-Z]{4}\d{6,7})/i);
          if (match) cNum = match[1];
        }
      }

      // 3. Count and size
      const count20 = Number(e.truckCount20) || 0;
      const count40 = Number(e.truckCount40) || 0;
      const explicitCount = count20 + count40;
      const count = explicitCount > 0 ? explicitCount : (Number(e.noOfContainers) || 1);

      let sizeDesc = (e.containerSize || '').trim();
      if (!sizeDesc) {
        if (count20 > 0 && count40 === 0) sizeDesc = '20 FT';
        else if (count40 > 0 && count20 === 0) sizeDesc = '40 FT';
        else if (count20 > 0 && count40 > 0) sizeDesc = `${count20}x20FT, ${count40}x40FT`;
        else sizeDesc = '40 FT';
      }

      const freightPaise = Math.max(0, toPaise(e.freightAmount));
      const unitRatePaise = count > 0 && freightPaise > 0 ? Math.round(freightPaise / count) : freightPaise;

      const pairs: { truck: string; container: string }[] = [];
      const rawContainers = extractContainersFromEnquiry(e);
      if (rawContainers.length > 0) {
        rawContainers.forEach((rc) => {
          pairs.push({ truck: rc.vehicleNumber || vNum || '-', container: rc.containerNumber || cNum || '-' });
        });
      } else {
        pairs.push({ truck: vNum || '-', container: cNum || '-' });
      }

      const descriptionHtml = buildPairsHtml(pairs);
      const plainDescription = pairs.map((p) => `${p.truck}\t${p.container}`).join('\n');
      const freightFormula = freightPaise > 0 ? `${count} X ${formatINR(fromPaise(unitRatePaise))}` : '-';

      const haltingPaise = Math.max(0, toPaise(e.haltingAmount));
      const haltingDays = Number(e.haltingDays) || 0;
      let haltingFormula: string | undefined = undefined;
      if (haltingPaise > 0) {
        if (haltingDays > 0) {
          haltingFormula = `${haltingDays} Day${haltingDays > 1 ? 's' : ''} X ${formatINR(fromPaise(Math.round(haltingPaise / haltingDays)))}`;
        } else {
          haltingFormula = formatINR(fromPaise(haltingPaise));
        }
      }

      const otherPaise = Math.max(0, toPaise(e.otherCharges));
      const advPaise = Math.max(0, toPaise(e.advanceAmount)) + Math.max(0, toPaise((e as any).extraAdvance));

      let rowCustomCharges: { name: string; amount: number }[] = [];
      const rawCustom = (e as any).customCharges;
      if (Array.isArray(rawCustom)) {
        rowCustomCharges = rawCustom.map((cc) => ({
          name: String(cc.name || cc.chargeName || 'Custom Charge').trim(),
          amount: fromPaise(Math.max(0, toPaise(cc.amount || cc.chargeAmount))),
        }));
      } else if (typeof rawCustom === 'string' && rawCustom.trim()) {
        try {
          const parsed = JSON.parse(rawCustom);
          if (Array.isArray(parsed)) {
            rowCustomCharges = parsed.map((cc) => ({
              name: String(cc.name || cc.chargeName || 'Custom Charge').trim(),
              amount: fromPaise(Math.max(0, toPaise(cc.amount || cc.chargeAmount))),
            }));
          }
        } catch (err) { console.warn('[billDataMapper] Optional bill item metadata parse skipped (L503):', err); }
      }

      rawItems.forEach((it) => {
        const itEnqId = it.enquiryId || (it as any).enquiryNumber;
        const matchesEnq = !itEnqId || itEnqId === e.id || itEnqId === e.enquiryNumber;
        if (matchesEnq && it.description && toPaise(it.amount) > 0) {
          const desc = it.description.trim();
          const descLower = desc.toLowerCase();
          const isFreight = descLower.includes('transportation charges') || descLower.includes('freight charges');
          const isHalting = descLower.includes('halting charges');
          const isAdv = descLower.includes('advance');
          const isStandardOther = descLower.startsWith('other charges');
          if (!isFreight && !isHalting && !isAdv && !isStandardOther) {
            const cleanName = desc.replace(/\s*-\s*enquiry\s*#.*$/i, '').replace(/\s*-\s*enq.*$/i, '').trim();
            if (cleanName) {
              const amt = fromPaise(toPaise(it.amount));
              const existingIdx = rowCustomCharges.findIndex((cc) => cc.name.trim().toLowerCase() === cleanName.toLowerCase());
              if (existingIdx === -1) rowCustomCharges.push({ name: cleanName, amount: amt });
              else if (rowCustomCharges[existingIdx].amount === 0) rowCustomCharges[existingIdx].amount = amt;
            }
          }
        }
      });

      rowCustomCharges = rowCustomCharges.filter((cc) => cc.name && cc.name.trim() && cc.amount > 0);
      const rowCustomTotalPaise = rowCustomCharges.reduce((s, cc) => s + toPaise(cc.amount), 0);
      const rowNetPaise = Math.max(0, freightPaise + otherPaise + haltingPaise + rowCustomTotalPaise - advPaise);

      charges.push({
        sNo: currentSNo++,
        description: plainDescription,
        descriptionHtml,
        freightFormula: freightPaise > 0 ? freightFormula : undefined,
        freightCharges: freightPaise > 0 ? fromPaise(freightPaise) : null,
        otherCharges: otherPaise > 0 ? fromPaise(otherPaise) : null,
        haltingFormula,
        haltingCharges: haltingPaise > 0 ? fromPaise(haltingPaise) : null,
        advance: advPaise > 0 ? fromPaise(advPaise) : null,
        customCharges: rowCustomCharges.length > 0 ? rowCustomCharges : undefined,
        rate: null,
        amount: fromPaise(rowNetPaise),
      });

      freightPaiseTotal += freightPaise;
      otherChargesPaiseTotal += otherPaise;
      haltingPaiseTotal += haltingPaise;
      advancePaiseTotal += advPaise;
      grandTotalPaise += rowNetPaise;
    });

    const linkedEnqIds = new Set(linkedEnquiries.map((e) => e.id));
    const standaloneItems = rawItems.filter((it) => it.enquiryId && !linkedEnqIds.has(it.enquiryId));
    if (standaloneItems.length > 0) {
      const displayPairs = buildDisplayPairs();
      const standaloneDescHtml = buildPairsHtml(displayPairs);
      const standalonePlainDesc = displayPairs.map((p) => `${p.truck}\t${p.container}`).join('\n');
      standaloneItems.forEach((it) => {
        const amtPaise = toPaise(it.amount);
        if (amtPaise > 0) {
          charges.push({
            sNo: currentSNo++,
            description: standalonePlainDesc,
            descriptionHtml: standaloneDescHtml,
            freightCharges: null,
            otherCharges: fromPaise(amtPaise),
            haltingCharges: null,
            advance: null,
            rate: null,
            amount: fromPaise(amtPaise),
          });
          otherChargesPaiseTotal += amtPaise;
          grandTotalPaise += amtPaise;
        }
      });
    }
  } else if (rawItems.length > 0) {
    snapshotSource = 'PERSISTED_BILL_ITEMS';
    const displayPairs = buildDisplayPairs();
    const itemDescHtml = buildPairsHtml(displayPairs);
    const itemPlainDesc = displayPairs.map((p) => `${p.truck}\t${p.container}`).join('\n');

    rawItems.forEach((it) => {
      const amtPaise = toPaise(it.amount);
      const desc = it.description || 'Freight Charges';
      const descLower = desc.toLowerCase();
      const isFreight = descLower.includes('freight') || descLower.includes('transport');
      const isHalting = descLower.includes('halting');
      const isAdv = descLower.includes('advance') || amtPaise < 0;
      const isCustom = !isFreight && !isHalting && !isAdv && !descLower.startsWith('other charges') && !descLower.startsWith('other');
      const itemCustom = isCustom && amtPaise > 0 ? [{ name: desc, amount: fromPaise(amtPaise) }] : undefined;
      const isOther = (descLower.includes('other') || descLower.includes('additional')) && !isCustom;

      const itemFreightPaise = (isFreight || (!isOther && !isHalting && !isAdv && !isCustom)) ? amtPaise : 0;
      const itemOtherPaise = isOther ? amtPaise : 0;
      const itemHaltingPaise = isHalting ? amtPaise : 0;
      const itemAdvPaise = isAdv ? Math.abs(amtPaise) : 0;

      charges.push({
        sNo: currentSNo++,
        description: itemPlainDesc,
        descriptionHtml: itemDescHtml,
        freightCharges: itemFreightPaise > 0 ? fromPaise(itemFreightPaise) : null,
        otherCharges: itemOtherPaise > 0 ? fromPaise(itemOtherPaise) : null,
        haltingCharges: itemHaltingPaise > 0 ? fromPaise(itemHaltingPaise) : null,
        advance: itemAdvPaise > 0 ? fromPaise(itemAdvPaise) : null,
        customCharges: itemCustom,
        rate: null,
        amount: isAdv ? -fromPaise(itemAdvPaise) : fromPaise(amtPaise),
      });

      freightPaiseTotal += itemFreightPaise;
      otherChargesPaiseTotal += itemOtherPaise;
      haltingPaiseTotal += itemHaltingPaise;
      advancePaiseTotal += itemAdvPaise;
      grandTotalPaise += isAdv ? -itemAdvPaise : amtPaise;
    });
  } else {
    snapshotSource = 'PERSISTED_BILL_HEADER_FALLBACK';
    const totalCount = (truckCount20 + truckCount40) || 1;
    const freightPaise = Math.max(0, toPaise(bill.subtotal || bill.totalAmount));
    const unitRatePaise = totalCount > 0 ? Math.round(freightPaise / totalCount) : freightPaise;
    const displayPairs = buildDisplayPairs();
    const descriptionHtml = buildPairsHtml(displayPairs);
    const plainDescription = displayPairs.map((p) => `${p.truck}\t${p.container}`).join('\n');

    charges.push({
      sNo: currentSNo++,
      description: plainDescription,
      descriptionHtml,
      freightFormula: freightPaise > 0 ? `${totalCount} X ${formatINR(fromPaise(unitRatePaise))}` : undefined,
      freightCharges: freightPaise > 0 ? fromPaise(freightPaise) : null,
      otherCharges: null,
      haltingCharges: null,
      advance: null,
      rate: null,
      amount: fromPaise(freightPaise),
    });

    freightPaiseTotal = freightPaise;
    grandTotalPaise = freightPaise;
  }

  // 5b. Authoritative Totals (exact integer paise)
  const taxPaise = Math.max(0, toPaise(bill.taxAmount));
  const persistedTotalPaise = bill.totalAmount !== undefined && bill.totalAmount !== null && bill.totalAmount !== '' && Number.isFinite(Number(bill.totalAmount))
    ? Math.max(0, toPaise(bill.totalAmount))
    : null;
  const computedNetPaise = Math.max(0, grandTotalPaise);
  const finalGrandTotalPaise = isProcessedBill && persistedTotalPaise !== null
    ? persistedTotalPaise
    : (computedNetPaise > 0 ? computedNetPaise + (snapshotSource === 'PERSISTED_BILL_ITEMS' ? taxPaise : 0) : (persistedTotalPaise ?? 0));
  const persistedSubtotalPaise = bill.subtotal !== undefined && bill.subtotal !== null && bill.subtotal !== '' && Number.isFinite(Number(bill.subtotal))
    ? Math.max(0, toPaise(bill.subtotal))
    : Math.max(0, finalGrandTotalPaise - taxPaise);
  const paidPaise = Math.max(0, toPaise(bill.paidAmount));
  // Always compute authoritative outstanding in integer paise from verified bill total - paid
  // so blank cells never coerce to 0 and conflicting cached cells (e.g. BIL-10001) are flagged cleanly.
  const computedOutstandingPaise = Math.max(0, finalGrandTotalPaise - paidPaise);
  const hasStoredOutstanding =
    bill.outstandingAmount !== undefined &&
    bill.outstandingAmount !== null &&
    bill.outstandingAmount !== '' &&
    Number.isFinite(Number(bill.outstandingAmount));
  const storedOutstandingPaise = hasStoredOutstanding ? Math.max(0, toPaise(bill.outstandingAmount)) : undefined;
  const balanceReconciliationConflict =
    hasStoredOutstanding && storedOutstandingPaise !== computedOutstandingPaise;
  if (balanceReconciliationConflict) {
    const conflictNote = `Stored outstandingAmount (₹${fromPaise(storedOutstandingPaise!)}) conflicts with computed balance (₹${fromPaise(computedOutstandingPaise)}). Using computed integer-paise balance.`;
    snapshotWarning = snapshotWarning ? `${snapshotWarning} ${conflictNote}` : conflictNote;
  }
  const outstandingPaise = computedOutstandingPaise;

  const freightTotal = fromPaise(freightPaiseTotal);
  const otherChargesTotal = fromPaise(otherChargesPaiseTotal);
  const haltingTotal = fromPaise(haltingPaiseTotal);
  const advanceTotal = fromPaise(advancePaiseTotal);
  const finalGrandTotal = fromPaise(finalGrandTotalPaise);

  // 6. Number to words
  const totalInWords = numberToWordsINR(finalGrandTotal);

  // 6b. Resolve Company Profile from historical snapshot (immutable) or live settings
  let snapshot: Record<string, any> | null = null;
  if (bill.companySnapshotJson && typeof bill.companySnapshotJson === 'string') {
    try {
      snapshot = JSON.parse(bill.companySnapshotJson);
    } catch (err) { console.warn('[billDataMapper] Invalid companySnapshotJson (L749):', err); }
  } else if (bill.companySnapshot && typeof bill.companySnapshot === 'object') {
    snapshot = bill.companySnapshot;
  }

  let liveSettings: Record<string, any> = {};
  try {
    const sRes = await callAppsScript<any>('settings.get', {}, sessionToken);
    if (sRes.success && sRes.data) {
      liveSettings = sRes.data;
    }
  } catch (err) { console.warn('[billDataMapper] Live settings fallback skipped (L760):', err); }

  const resolvedCompany = {
    id: bill.companyId || snapshot?.companyId || 'CMP-001',
    name: snapshot?.companyName || bill.companyName || liveSettings.companyName || '',
    address: snapshot?.address ?? liveSettings.address ?? '',
    gstin: snapshot?.gstin ?? liveSettings.gstin ?? '',
    pan: snapshot?.pan ?? liveSettings.pan ?? '',
    phone: snapshot?.phone ?? liveSettings.phone ?? '',
    email: snapshot?.email ?? liveSettings.email ?? '',
    bankName: snapshot?.bankName ?? liveSettings.bankName ?? '',
    accountNo: String(snapshot?.accountNumber ?? liveSettings.accountNumber ?? ''),
    ifscCode: snapshot?.ifscCode ?? liveSettings.ifscCode ?? '',
    branch: snapshot?.branch ?? liveSettings.branch ?? '',
  };

  const normalizedCompanyName = String(resolvedCompany.name || '').trim().toUpperCase();
  const isDefaultPonniammanBrand = !normalizedCompanyName || normalizedCompanyName.includes('PONNIAMMAN');

  return {
    id: bill.id,
    billNumber: bill.billNumber || bill.id,
    billDate: formatDateDDMMYYYY(bill.billingDate || bill.createdAt),
    rawDate: bill.billingDate || bill.createdAt,
    financialYear: bill.financialYear || '2026-27',
    status: bill.status || 'PROCESSED',

    client: {
      id: bill.clientId,
      name: clientName,
      address: clientAddress,
      gstin: clientGstin,
      pan: clientPan,
    },

    company: resolvedCompany,

    loadType: Array.from(loadTypesSet).join(', '),
    loadTypes: Array.from(loadTypesSet),
    containerFrom,
    containerTo,
    routeText: routesSet.size > 0 ? Array.from(routesSet).join(' | ') : '-',

    truckCount20,
    truckCount40,

    truckNumbers,
    containerNumbers,
    containersTable,

    charges,

    totals: {
      freightTotal,
      otherChargesTotal,
      haltingTotal,
      advanceTotal,
      subtotal: fromPaise(persistedSubtotalPaise),
      taxAmount: fromPaise(taxPaise),
      paidAmount: fromPaise(paidPaise),
      pendingAmount: fromPaise(outstandingPaise),
      outstandingAmount: fromPaise(outstandingPaise),
      grandTotal: finalGrandTotal,
    },

    snapshotSource,
    snapshotWarning,
    balanceReconciliationConflict: balanceReconciliationConflict || undefined,
    storedOutstandingAmount: storedOutstandingPaise !== undefined ? fromPaise(storedOutstandingPaise) : undefined,
    paymentStatus: bill.paymentStatus,

    totalInWords,

    assets: isDefaultPonniammanBrand
      ? {
          headerImage: getAssetDataUri('header.png'),
          sealAndSignatureImage: getAssetDataUri('seal-and-signature.png'),
          sealImage: getAssetDataUri('seal.png') || getAssetDataUri('seal-and-signature.png'),
          signatureImage: getAssetDataUri('signature.png'),
        }
      : {},
  };
}
