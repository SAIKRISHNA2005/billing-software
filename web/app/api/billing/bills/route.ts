import { NextRequest, NextResponse } from 'next/server';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { getSessionToken } from '@/lib/server/session';

export async function GET(req: NextRequest) {
  try {
    const sessionToken = getSessionToken();
    if (!sessionToken) {
      return NextResponse.json({ success: false, message: 'Unauthorized session' }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const params = {
      status: searchParams.get('status') || '',
      companyId: searchParams.get('companyId') || '',
      clientId: searchParams.get('clientId') || '',
      financialYear: searchParams.get('financialYear') || '',
      search: searchParams.get('search') || '',
      dateFrom: searchParams.get('dateFrom') || '',
      dateTo: searchParams.get('dateTo') || '',
      page: searchParams.get('page') || '1',
      limit: searchParams.get('limit') || '20'
    };

    const result = await callAppsScript('bill.list', params, sessionToken);
    return NextResponse.json(result);
  } catch (error: any) {
    return NextResponse.json(
      { success: false, message: error.message || 'Failed to list bills' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const sessionToken = getSessionToken();
    if (!sessionToken) {
      return NextResponse.json({ success: false, message: 'Unauthorized session' }, { status: 401 });
    }

    const payload = await req.json();
    if (!Array.isArray(payload?.enquiryIds) || payload.enquiryIds.length === 0) {
      return NextResponse.json(
        { success: false, message: 'At least one enquiryId is required to create a bill.' },
        { status: 400 }
      );
    }
    const normalizedIds = payload.enquiryIds.map((id: unknown) => String(id || '').trim()).filter(Boolean);
    if (normalizedIds.length !== payload.enquiryIds.length || new Set(normalizedIds).size !== normalizedIds.length) {
      return NextResponse.json(
        { success: false, message: 'Duplicate or empty enquiryIds are not permitted in a bill.' },
        { status: 400 }
      );
    }
    const idempotencyKey = payload.idempotencyKey || req.headers.get('x-idempotency-key') || undefined;
    const result = (await callAppsScript('bill.create', { ...payload, idempotencyKey }, sessionToken)) as any;
    if (result.success && result.data && (result.data.status === 'PROCESSED' || payload.status === 'PROCESSED')) {
      const { syncProcessedBillToReports } = await import('@/lib/server/reportSyncService');
      syncProcessedBillToReports({ ...payload, ...result.data }, sessionToken).catch((err) =>
        console.error('[LiveSync] Bill create sync failed:', err)
      );
    }
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, message: error.message || 'Failed to create bill' },
      { status: 500 }
    );
  }
}
