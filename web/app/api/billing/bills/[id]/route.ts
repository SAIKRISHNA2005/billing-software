import { NextRequest, NextResponse } from 'next/server';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { getSessionToken } from '@/lib/server/session';
import { UpdateBillSchema, validateBody, parseJsonObject } from '@/lib/server/validation';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json({ success: false, message: 'Unauthorized session' }, { status: 401 });
    }

    const result = await callAppsScript('bill.get', { id: (await params).id }, sessionToken);
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, message: error.message || 'Failed to fetch bill' },
      { status: 500 }
    );
  }
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json({ success: false, message: 'Unauthorized session' }, { status: 401 });
    }

    const __parsed___raw_body = await parseJsonObject(req);
    if (!__parsed___raw_body.ok) {
      return NextResponse.json(__parsed___raw_body.body, { status: __parsed___raw_body.status });
    }
    const __raw_body = __parsed___raw_body.data;
    const __val_body = validateBody(__raw_body, UpdateBillSchema);
    if (!__val_body.ok) {
      return NextResponse.json({ success: false, data: null, message: __val_body.message, errors: __val_body.errors }, { status: 400 });
    }
    const body = __val_body.data as any;
    const action = body.status === 'PROCESSED' || body.isProcessed ? 'bill.updateProcessed' : 'bill.create';
    const idempotencyKey = body.idempotencyKey || req.headers.get('x-idempotency-key') || undefined;
    const payload = { ...body, idempotencyKey, id: (await params).id };

    const result = (await callAppsScript(action, payload, sessionToken)) as any;
    if (result.success && result.data && (result.data.status === 'PROCESSED' || body.status === 'PROCESSED')) {
      const { syncProcessedBillToReports } = await import('@/lib/server/reportSyncService');
      syncProcessedBillToReports(result.data, sessionToken).catch((err) =>
        console.error('[LiveSync] Bill update sync failed:', err)
      );
    }
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, message: error.message || 'Failed to update bill' },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json({ success: false, message: 'Unauthorized session' }, { status: 401 });
    }

    const result = await callAppsScript('bill.deleteDraft', { id: (await params).id }, sessionToken);
    if (result.success) {
      const { deleteProcessedBillFromReports } = await import('@/lib/server/reportSyncService');
      deleteProcessedBillFromReports((await params).id, undefined, sessionToken).catch((err) =>
        console.error('[LiveSync] Bill delete sync failed:', err)
      );
    }
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, message: error.message || 'Failed to delete draft bill' },
      { status: 500 }
    );
  }
}

