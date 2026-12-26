import { NextRequest, NextResponse } from 'next/server';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { getSessionToken } from '@/lib/server/session';
import { ProcessBillSchema, validateBody } from '@/lib/server/validation';

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json({ success: false, message: 'Unauthorized session' }, { status: 401 });
    }

    const __raw_body = await req.json().catch(() => ({}));
    const __val_body = validateBody(__raw_body, ProcessBillSchema);
    if (!__val_body.ok) {
      return NextResponse.json({ success: false, data: null, message: __val_body.message, errors: __val_body.errors }, { status: 400 });
    }
    const body = __val_body.data as any;
    const idempotencyKey = body.idempotencyKey || req.headers.get('x-idempotency-key') || undefined;
    const payload = { ...body, idempotencyKey, id: (await params).id };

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

