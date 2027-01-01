import { NextRequest, NextResponse } from 'next/server';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { getSessionToken } from '@/lib/server/session';

export async function GET(req: NextRequest) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json({ success: false, message: 'Unauthorized session' }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const params = {
      companyId: searchParams.get('companyId') || '',
      clientId: searchParams.get('clientId') || '',
      search: searchParams.get('search') || ''
    };

    const result = (await callAppsScript('bill.pending', params, sessionToken)) as any;

    if (result && result.success && result.data && Array.isArray(result.data.items) && result.data.items.length > 0) {
      try {
        const enqListRes = (await callAppsScript('enquiry.list', { limit: 100 }, sessionToken)) as any;
        const enqMap = new Map<string, any>();
        if (enqListRes && enqListRes.success && Array.isArray(enqListRes.data?.items)) {
          enqListRes.data.items.forEach((e: any) => {
            if (e.id) enqMap.set(e.id, e);
            if (e.enquiryNumber) enqMap.set(String(e.enquiryNumber), e);
          });
        }

        for (const item of result.data.items) {
          let e = enqMap.get(item.enquiryId) || enqMap.get(String(item.enquiryNumber));
          if (!e && item.enquiryId) {
            try {
              const singleRes = (await callAppsScript('enquiry.get', { id: item.enquiryId }, sessionToken)) as any;
              if (singleRes && singleRes.success && singleRes.data) {
                e = singleRes.data.enquiry || singleRes.data;
              }
            } catch (enrichErr) {
              console.warn('[BillingPending] Failed to enrich pending item:', item.enquiryId, enrichErr instanceof Error ? enrichErr.message : enrichErr);
            }
          }

          if (e) {
            item.advanceAmount = Number(e.advanceAmount) || 0;
            item.extraAdvance = Number(e.extraAdvance) || 0;
            item.totalAdvance = item.advanceAmount + item.extraAdvance;
            item.otherCharges = Number(e.otherCharges) || 0;
            item.dieselAmount = Number(e.dieselAmount) || 0;
            item.bonus = Number(e.bonus) || 0;
            if (e.customCharges) item.customCharges = e.customCharges;
            const resolvedVehNo = e.vehicleNumber || e.vehicleNo;
            if ((!item.vehicleNo || /^VEH-/i.test(String(item.vehicleNo))) && resolvedVehNo) {
              item.vehicleNo = resolvedVehNo;
            }
            const resolvedConNo = e.containerNumber || e.containerNo;
            if ((!item.containerNo || /^CON-/i.test(String(item.containerNo))) && resolvedConNo) {
              item.containerNo = resolvedConNo;
            }

            // Recalculate suggestedAmount to accurately deduct advance
            const freight = Number(item.freightAmount) || 0;
            const halting = Number(item.haltingAmount) || 0;
            const other = Number(item.otherCharges) || 0;
            let customSum = 0;
            if (Array.isArray(item.customCharges)) {
              customSum = item.customCharges.reduce((s: number, c: any) => s + (Number(c.amount || c.chargeAmount) || 0), 0);
            }
            const gross = freight + halting + other + customSum;
            item.suggestedAmount = Math.max(0, gross - item.totalAdvance);
          }
        }

        // Resolve any remaining raw VEH-* / CON-* IDs from master tables
        const needsVehLookup = result.data.items.some((it: any) => !it.vehicleNo || /^VEH-/i.test(String(it.vehicleNo)));
        const needsConLookup = result.data.items.some((it: any) => !it.containerNo || /^CON-/i.test(String(it.containerNo)));
        if (needsVehLookup || needsConLookup) {
          const [vehRes, conRes] = await Promise.all([
            needsVehLookup ? callAppsScript<any>('vehicles.list', { limit: 500 }, sessionToken).catch(() => null) : Promise.resolve(null),
            needsConLookup ? callAppsScript<any>('containers.list', { limit: 500 }, sessionToken).catch(() => null) : Promise.resolve(null),
          ]);
          const vehMap = new Map<string, string>();
          if (vehRes?.success && Array.isArray(vehRes.data?.items)) {
            vehRes.data.items.forEach((v: any) => {
              if (v?.id && v?.vehicleNumber) vehMap.set(String(v.id), String(v.vehicleNumber));
            });
          }
          const conMap = new Map<string, string>();
          if (conRes?.success && Array.isArray(conRes.data?.items)) {
            conRes.data.items.forEach((c: any) => {
              if (c?.id && c?.containerNumber) conMap.set(String(c.id), String(c.containerNumber));
            });
          }
          result.data.items.forEach((item: any) => {
            const matchedEnq = enqMap.get(item.enquiryId) || enqMap.get(String(item.enquiryNumber));
            if ((!item.vehicleNo || /^VEH-/i.test(String(item.vehicleNo)))) {
              const vehKey = String(matchedEnq?.vehicleId || item.vehicleNo || '');
              if (vehMap.has(vehKey)) item.vehicleNo = vehMap.get(vehKey);
            }
            if ((!item.containerNo || /^CON-/i.test(String(item.containerNo)))) {
              const conKey = String(matchedEnq?.containerId || item.containerNo || '');
              if (conMap.has(conKey)) item.containerNo = conMap.get(conKey);
            }
          });
        }
      } catch (enrichErr) {
        console.warn('[BillingPending] Error enriching pending items with enquiry details:', enrichErr);
      }
    }

    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, message: error.message || 'Failed to fetch pending bills' },
      { status: 500 }
    );
  }
}
