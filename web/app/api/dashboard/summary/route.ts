import { NextRequest, NextResponse } from 'next/server';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { getSessionToken } from '@/lib/server/session';
import { computeVehicleAlerts } from '@/lib/server/vehicleAlertsHelper';

export async function GET(req: NextRequest) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json({ success: false, message: 'Unauthorized session' }, { status: 401 });
    }

    const result = await callAppsScript<any>('dashboard.summary', {}, sessionToken);

    if (result.success && result.data) {
      let cachedVehiclesList: any[] | null = null;
      const getVehiclesList = async () => {
        if (cachedVehiclesList !== null) return cachedVehiclesList;
        try {
          const vehiclesRes = await callAppsScript<{ items: any[] }>('vehicles.list', { limit: 500 }, sessionToken);
          cachedVehiclesList = vehiclesRes.success && Array.isArray(vehiclesRes.data?.items) ? vehiclesRes.data.items : [];
        } catch {
          cachedVehiclesList = [];
        }
        return cachedVehiclesList;
      };

      // 1. Fallback / enrich recentEnquiries if omitted or missing resolved vehicleNumber
      if (!result.data.recentEnquiries || result.data.recentEnquiries.length === 0) {
        try {
          const enqRes = await callAppsScript<any>('enquiry.list', { limit: 20 }, sessionToken);
          if (enqRes.success && enqRes.data?.items) {
            result.data.recentEnquiries = enqRes.data.items.slice(0, 20).map((e: any) => ({
              id: e.id,
              enquiryNumber: e.enquiryNumber || e.id,
              transactionNumber: e.transactionNumber || e.transactionNo || '',
              companyName: e.companyName || '-',
              clientName: e.clientName || '-',
              date: e.date || e.createdAt,
              loadingType: e.loadingType || 'Import',
              vehicleNumber: e.vehicleNumber || e.vehicleNo || '-',
              stage: e.stage || 'BOOKED',
              freightAmount: Number(e.freightAmount) || 0,
            }));
          }
        } catch {
          // non-blocking
        }
      } else {
        const needsVehicleLookup = result.data.recentEnquiries.some(
          (row: any) => !row?.vehicleNumber || row.vehicleNumber === '-' || /^VEH-/i.test(String(row.vehicleNumber))
        );
        if (needsVehicleLookup) {
          try {
            const [enqRes, vehList] = await Promise.all([
              callAppsScript<any>('enquiry.list', { limit: 50 }, sessionToken),
              getVehiclesList(),
            ]);
            const vehNumById = new Map<string, string>();
            vehList.forEach((v: any) => {
              if (v?.id && v?.vehicleNumber) vehNumById.set(String(v.id), String(v.vehicleNumber));
            });
            const enqById = new Map<string, any>();
            if (enqRes.success && Array.isArray(enqRes.data?.items)) {
              enqRes.data.items.forEach((e: any) => {
                if (e?.id) enqById.set(String(e.id), e);
              });
            }
            result.data.recentEnquiries = result.data.recentEnquiries.map((row: any) => {
              const cur = String(row?.vehicleNumber || '').trim();
              if (cur && cur !== '-' && !/^VEH-/i.test(cur)) return row;
              const matchedEnq = enqById.get(String(row.id));
              const resolvedVeh =
                matchedEnq?.vehicleNumber ||
                matchedEnq?.vehicleNo ||
                vehNumById.get(String(matchedEnq?.vehicleId || cur)) ||
                cur;
              return { ...row, vehicleNumber: resolvedVeh || '-' };
            });
          } catch {
            // non-blocking
          }
        }
      }

      // 2. Fallback for vehicleAlerts: ensure compliance renewal alerts are ALWAYS populated
      if (!result.data.vehicleAlerts || !Array.isArray(result.data.vehicleAlerts)) {
        try {
          const vehicleList = await getVehiclesList();
          result.data.vehicleAlerts = computeVehicleAlerts(vehicleList, 30);
        } catch (vehErr) {
          console.warn('[DashboardSummaryRoute] Failed to fetch vehicles for alerts:', vehErr);
          result.data.vehicleAlerts = [];
        }
      }
    }

    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, message: error.message || 'Failed to fetch dashboard summary' },
      { status: 500 }
    );
  }
}
