import { NextRequest, NextResponse } from 'next/server';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { getSessionToken } from '@/lib/server/session';

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const sessionToken = getSessionToken();
    if (!sessionToken) {
      return NextResponse.json({ success: false, message: 'Unauthorized session' }, { status: 401 });
    }

    const body = await req.json().catch(() => ({}));
    const idempotencyKey = body.idempotencyKey || req.headers.get('x-idempotency-key') || undefined;
    const payload = { ...body, idempotencyKey, id: params.id };

    const result = (await callAppsScript('bill.process', payload, sessionToken)) as any;
    if (result.success && result.data) {
      const { syncProcessedBillToReports } = await import('@/lib/server/reportSyncService');
      syncProcessedBillToReports(result.data, sessionToken).catch((err) =>
        console.error('[LiveSync] Process bill sync failed:', err)
      );
    }
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, message: error.message || 'Failed to process bill' },
      { status: 500 }
    );
  }
}

