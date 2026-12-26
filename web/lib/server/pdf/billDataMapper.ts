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
  if (!dateStr) return new Date().toISOString().substring(0, 10).split('-').reverse().join('-');
  try {
    const clean = dateStr.includes('T') ? dateStr.split('T')[0] : dateStr;
    const parts = clean.split('-');
    if (parts.length === 3 && parts[0].length === 4) {
      return `${parts[2]}-${parts[1]}-${parts[0]}`;
    }
    return dateStr;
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
              const freightAmt = Number(foundEnquiry.freightAmount) || 0;
              const haltingAmt = Number(foundEnquiry.haltingAmount) || 0;
              const otherAmt = Number(foundEnquiry.otherCharges) || 0;
              const advAmt = Number(foundEnquiry.advanceAmount) || 0;
              const subtotal = freightAmt + haltingAmt + otherAmt;
              const grandTotal = Math.max(0, subtotal - advAmt);

              bill = {
                id: foundEnquiry.id,
                billNumber: foundEnquiry.billNumber || `INV-${foundEnquiry.enquiryNumber || foundEnquiry.id}`,
                billingDate: foundEnquiry.completedAt || foundEnquiry.createdAt || new Date().toISOString(),
                createdAt: foundEnquiry.createdAt || new Date().toISOString(),
                status: foundEnquiry.status || 'PROCESSED',
                companyId: foundEnquiry.companyId,
                companyName: foundEnquiry.companyName,
                clientId: foundEnquiry.clientId,
                clientName: foundEnquiry.clientName,
                clientAddress: foundEnquiry.clientAddress,
                enquiryId: foundEnquiry.id,
                enquiryIds: [foundEnquiry.id],
                enquiries: [foundEnquiry],
                items: [],
                subtotal,
                totalAmount: grandTotal,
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

  // 4c. Resolve Route & Container Sizes
  let loadType = 'Export';
  let containerFrom = 'ZIRCON';
  let containerTo = 'GODREJ AMBATTUR';
  let truckCount20 = 0;
  let truckCount40 = 0;
  const truckNumbersSet = new Set<string>();
  const containerNumbersSet = new Set<string>();

  linkedEnquiries.forEach((e) => {
    if (e.loadingType) loadType = e.loadingType;
    if (e.containerFrom) containerFrom = e.containerFrom;
    if (e.containerTo) containerTo = e.containerTo;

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

  // Helper to format currency inside formulas
  const formatINR = (val: number) =>
    Number(val).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // 5. Build Dynamic Charges Table
  const rawItems: RawBillItem[] = Array.isArray(bill.items) ? bill.items : [];
  const charges: BillChargeItem[] = [];

  let freightTotal = 0;
  let otherChargesTotal = 0;
  let haltingTotal = 0;
  let advanceTotal = 0;
  let grandTotal = 0;

  let currentSNo = 1;

  if (linkedEnquiries.length > 0) {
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

      // 4. Product / Service title
      const prodType = (e.loadingType || loadType || 'Export').toUpperCase();
      const productTitle = (e as any).product || (e as any).cargo || `${prodType} CONTAINER TRANSPORTATION (${sizeDesc})`;

      const countLabel = `${count} Container${count > 1 ? 's' : ''}${sizeDesc ? ` (${sizeDesc})` : ''}`;

      // 5. Freight formula: count X actual rate per count
      const freightAmt = Number(e.freightAmount) || 0;
      const unitRate = count > 0 && freightAmt > 0 ? Math.round(freightAmt / count) : freightAmt;

      // Map truck number and container number pairs
      const pairs: { truck: string; container: string }[] = [];
      const rawContainers = extractContainersFromEnquiry(e);
      if (rawContainers.length > 0) {
        rawContainers.forEach((rc) => {
          const t = rc.vehicleNumber || vNum || '-';
          const c = rc.containerNumber || cNum || '-';
          pairs.push({ truck: t, container: c });
        });
      } else {
        pairs.push({ truck: vNum || '-', container: cNum || '-' });
      }

      const descriptionHtml = `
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

      const plainDescription = pairs.map((p) => `${p.truck}\t${p.container}`).join('\n');

      const freightFormula = freightAmt > 0 ? `${count} X ${formatINR(unitRate)}` : '-';

      // Halting Formula
      const haltingAmt = Number(e.haltingAmount) || 0;
      const haltingDays = Number(e.haltingDays) || 0;
      let haltingFormula: string | undefined = undefined;
      if (haltingAmt > 0) {
        if (haltingDays > 0) {
          const perDay = Math.round(haltingAmt / haltingDays);
          haltingFormula = `${haltingDays} Day${haltingDays > 1 ? 's' : ''} X ${formatINR(perDay)}`;
        } else {
          haltingFormula = formatINR(haltingAmt);
        }
      }

      const otherAmt = Number(e.otherCharges) || 0;
      const advAmt = (Number(e.advanceAmount) || 0) + (Number((e as any).extraAdvance) || 0);

      // Map dynamic custom charges (e.g. Toll, Weighment, Escort)
      let rowCustomCharges: { name: string; amount: number }[] = [];
      const rawCustom = (e as any).customCharges;
      if (Array.isArray(rawCustom)) {
        rowCustomCharges = rawCustom.map((cc) => ({
          name: String(cc.name || cc.chargeName || 'Custom Charge').trim(),
          amount: Number(cc.amount || cc.chargeAmount) || 0,
        }));
      } else if (typeof rawCustom === 'string' && rawCustom.trim()) {
        try {
          const parsed = JSON.parse(rawCustom);
          if (Array.isArray(parsed)) {
            rowCustomCharges = parsed.map((cc) => ({
              name: String(cc.name || cc.chargeName || 'Custom Charge').trim(),
              amount: Number(cc.amount || cc.chargeAmount) || 0,
            }));
          }
        } catch (err) { console.warn('[billDataMapper] Optional bill item metadata parse skipped (L503):', err); }
      }

      // Also extract custom charges from bill's rawItems for this enquiry
      rawItems.forEach((it) => {
        const itEnqId = it.enquiryId || (it as any).enquiryNumber;
        const matchesEnq = !itEnqId || itEnqId === e.id || itEnqId === e.enquiryNumber;
        if (matchesEnq && it.description && (Number(it.amount) || 0) > 0) {
          const desc = it.description.trim();
          const descLower = desc.toLowerCase();
          const isFreight = descLower.includes('transportation charges') || descLower.includes('freight charges');
          const isHalting = descLower.includes('halting charges');
          const isAdv = descLower.includes('advance');
          const isStandardOther = descLower.startsWith('other charges');

          if (!isFreight && !isHalting && !isAdv && !isStandardOther) {
            const cleanName = desc.replace(/\s*-\s*enquiry\s*#.*$/i, '').replace(/\s*-\s*enq.*$/i, '').trim();
            if (cleanName) {
              const amt = Number(it.amount) || 0;
              const existingIdx = rowCustomCharges.findIndex(
                (cc) => cc.name.trim().toLowerCase() === cleanName.toLowerCase()
              );
              if (existingIdx === -1) {
                rowCustomCharges.push({ name: cleanName, amount: amt });
              } else if (rowCustomCharges[existingIdx].amount === 0) {
                rowCustomCharges[existingIdx].amount = amt;
              }
            }
          }
        }
      });

      // Filter only positive custom charges with valid names
      rowCustomCharges = rowCustomCharges.filter(
        (cc) => cc.name && cc.name.trim() && (Number(cc.amount) || 0) > 0
      );

      let rowCustomTotal = 0;
      rowCustomCharges.forEach((cc) => {
        rowCustomTotal += Number(cc.amount) || 0;
      });

      // Calculate row gross and deduct advance
      const rowGross = freightAmt + otherAmt + haltingAmt + rowCustomTotal;
      const rowNet = Math.max(0, rowGross - advAmt);

      charges.push({
        sNo: currentSNo++,
        description: plainDescription,
        descriptionHtml,
        freightFormula: freightAmt > 0 ? freightFormula : undefined,
        freightCharges: freightAmt > 0 ? freightAmt : null,
        otherCharges: otherAmt > 0 ? otherAmt : null,
        haltingFormula,
        haltingCharges: haltingAmt > 0 ? haltingAmt : null,
        advance: advAmt > 0 ? advAmt : null,
        customCharges: rowCustomCharges.length > 0 ? rowCustomCharges : undefined,
        rate: null,
        amount: rowNet,
      });

      freightTotal += freightAmt;
      otherChargesTotal += otherAmt;
      haltingTotal += haltingAmt;
      advanceTotal += advAmt;
      grandTotal += rowNet;
    });

    // Check for any standalone bill items that weren't tied to an enquiry
    const linkedEnqIds = new Set(linkedEnquiries.map((e) => e.id));
    const standaloneItems = rawItems.filter((it) => it.enquiryId && !linkedEnqIds.has(it.enquiryId));
    if (standaloneItems.length > 0) {
      const standalonePairs: { truck: string; container: string }[] = [];
      const sLen = Math.max(truckNumbers.length, containerNumbers.length);
      if (sLen > 0) {
        for (let i = 0; i < sLen; i++) {
          standalonePairs.push({
            truck: truckNumbers[i] || truckNumbers[0] || '-',
            container: containerNumbers[i] || containerNumbers[0] || '-',
          });
        }
      } else {
        standalonePairs.push({ truck: '-', container: '-' });
      }

      const standaloneDescHtml = `
        <table style="width: 100%; border: none; border-collapse: collapse; margin: 0; padding: 0;">
          <tbody>
            ${standalonePairs.map((p) => `
              <tr>
                <td style="border: none; text-align: left; padding: 2px 14px 2px 0; font-size: 11px; font-weight: 600; color: #111; white-space: nowrap;">${p.truck}</td>
                <td style="border: none; text-align: left; padding: 2px 0; font-size: 11px; font-weight: 600; color: #111; white-space: nowrap;">${p.container}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `.trim();

      const standalonePlainDesc = standalonePairs.map((p) => `${p.truck}\t${p.container}`).join('\n');

      standaloneItems.forEach((it) => {
        const amt = Number(it.amount) || 0;
        if (amt > 0) {
          charges.push({
            sNo: currentSNo++,
            description: standalonePlainDesc,
            descriptionHtml: standaloneDescHtml,
            freightCharges: null,
            otherCharges: amt,
            haltingCharges: null,
            advance: null,
            rate: null,
            amount: amt,
          });
          otherChargesTotal += amt;
          grandTotal += amt;
        }
      });
    }
  } else if (rawItems.length > 0) {
    // Non-enquiry items (e.g. manual items or test fixtures)
    const pairs: { truck: string; container: string }[] = [];
    const maxLen = Math.max(truckNumbers.length, containerNumbers.length);
    if (maxLen > 0) {
      for (let i = 0; i < maxLen; i++) {
        pairs.push({
          truck: truckNumbers[i] || truckNumbers[0] || '-',
          container: containerNumbers[i] || containerNumbers[0] || '-',
        });
      }
    } else {
      pairs.push({ truck: '-', container: '-' });
    }

    const itemDescHtml = `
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

    const itemPlainDesc = pairs.map((p) => `${p.truck}\t${p.container}`).join('\n');

    rawItems.forEach((it) => {
      const amt = Number(it.amount) || 0;
      const desc = it.description || 'Freight Charges';
      const descLower = desc.toLowerCase();
      const isFreight = descLower.includes('freight') || descLower.includes('transport');
      const isHalting = descLower.includes('halting');
      const isAdv = descLower.includes('advance');
      const isCustom = !isFreight && !isHalting && !isAdv && !descLower.startsWith('other charges') && !descLower.startsWith('other');
      const itemCustom = isCustom ? [{ name: desc, amount: amt }] : undefined;
      const isOther = (descLower.includes('other') || descLower.includes('additional')) && !isCustom;

      const itemFreight = (isFreight || (!isOther && !isHalting && !isAdv && !isCustom)) ? amt : null;
      const itemOther = isOther ? amt : null;
      const itemHalting = isHalting ? amt : null;
      const itemAdv = isAdv ? Math.abs(amt) : null;

      charges.push({
        sNo: currentSNo++,
        description: itemPlainDesc,
        descriptionHtml: itemDescHtml,
        freightCharges: itemFreight,
        otherCharges: itemOther,
        haltingCharges: itemHalting,
        advance: itemAdv,
        customCharges: itemCustom,
        rate: null,
        amount: amt,
      });

      if (itemFreight) freightTotal += itemFreight;
      if (itemOther) otherChargesTotal += itemOther;
      if (itemHalting) haltingTotal += itemHalting;
      if (itemAdv) advanceTotal += itemAdv;
      grandTotal += amt;
    });
  } else {
    // Fallback single consignment row
    const totalCount = (truckCount20 + truckCount40) || 1;
    const freightAmt = Number(bill.subtotal || bill.totalAmount) || 0;
    const unitRate = totalCount > 0 ? Math.round(freightAmt / totalCount) : freightAmt;
    const pairs: { truck: string; container: string }[] = [];
    const maxLen = Math.max(truckNumbers.length, containerNumbers.length);
    if (maxLen > 0) {
      for (let i = 0; i < maxLen; i++) {
        pairs.push({
          truck: truckNumbers[i] || truckNumbers[0] || '-',
          container: containerNumbers[i] || containerNumbers[0] || '-',
        });
      }
    } else {
      pairs.push({ truck: '-', container: '-' });
    }

    const descriptionHtml = `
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

    const plainDescription = pairs.map((p) => `${p.truck}\t${p.container}`).join('\n');

    charges.push({
      sNo: currentSNo++,
      description: plainDescription,
      descriptionHtml,
      freightFormula: freightAmt > 0 ? `${totalCount} X ${formatINR(unitRate)}` : undefined,
      freightCharges: freightAmt > 0 ? freightAmt : null,
      otherCharges: null,
      haltingCharges: null,
      advance: null,
      rate: null,
      amount: freightAmt,
    });

    freightTotal = freightAmt;
    grandTotal = freightAmt;
  }

  // 5. Grand total: ensure advance deduction is respected
  const netGrandTotal = Math.max(0, grandTotal);
  const finalGrandTotal = netGrandTotal > 0 ? netGrandTotal : (Number(bill.totalAmount) || 0);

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

    loadType,
    containerFrom,
    containerTo,
    routeText: `${containerFrom} TO ${containerTo}`,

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
      grandTotal: finalGrandTotal,
    },

    totalInWords,

    assets: {
      headerImage: getAssetDataUri('header.png'),
      sealAndSignatureImage: getAssetDataUri('seal-and-signature.png'),
      sealImage: getAssetDataUri('seal.png') || getAssetDataUri('seal-and-signature.png'),
      signatureImage: getAssetDataUri('signature.png'),
    },
  };
}
