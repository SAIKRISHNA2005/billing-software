import { NextRequest, NextResponse } from 'next/server';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { getSessionToken } from '@/lib/server/session';
import { CreateBillSchema, validateBody, parseJsonObject } from '@/lib/server/validation';

export async function GET(req: NextRequest) {
  try {
    const sessionToken = await getSessionToken();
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
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json({ success: false, message: 'Unauthorized session' }, { status: 401 });
    }

    const __parsed___raw_payload = await parseJsonObject(req);
    if (!__parsed___raw_payload.ok) {
      return NextResponse.json(__parsed___raw_payload.body, { status: __parsed___raw_payload.status });
    }
    const __raw_payload = __parsed___raw_payload.data;
    const __val_payload = validateBody(__raw_payload, CreateBillSchema);
    if (!__val_payload.ok) {
      return NextResponse.json({ success: false, data: null, message: __val_payload.message, errors: __val_payload.errors }, { status: 400 });
    }
    const payload = __val_payload.data as any;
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
