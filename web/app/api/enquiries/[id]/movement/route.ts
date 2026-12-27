import { NextRequest, NextResponse } from 'next/server';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { getSessionToken } from '@/lib/server/session';
import { UpdateMovementSchema, validateBody, parseJsonObject } from '@/lib/server/validation';

interface RouteContext {
  params: Promise<{
    id: string;
  }>;
}

export async function PATCH(req: NextRequest, { params }: RouteContext) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json(
        { success: false, data: null, message: 'Unauthorized: No active session' },
        { status: 401 }
      );
    }

    const { id } = await params;
    const __parsed___raw_body = await parseJsonObject(req);
    if (!__parsed___raw_body.ok) {
      return NextResponse.json(__parsed___raw_body.body, { status: __parsed___raw_body.status });
    }
    const __raw_body = __parsed___raw_body.data;
    const __val_body = validateBody(__raw_body, UpdateMovementSchema);
    if (!__val_body.ok) {
      return NextResponse.json({ success: false, data: null, message: __val_body.message, errors: __val_body.errors }, { status: 400 });
    }
    const body = __val_body.data as any;

    const payload = {
      enquiryId: id,
      movement: body.movement || body,
    };

    const result = (await callAppsScript('enquiry.updateMovement', payload, sessionToken)) as any;
    if (result.success && result.data) {
      // Always sync the parent enquiry (ENQ-*), never the raw movement record (MOV-*),
      // to prevent orphan MOV-* rows in Daily Report / Client-Wise Report (F-17).
      const { syncEnquiryToReports } = await import('@/lib/server/reportSyncService');
      const enqRes = (await callAppsScript('enquiry.get', { id }, sessionToken)) as any;
      if (enqRes?.success && enqRes?.data && !String(enqRes.data.id || '').toUpperCase().startsWith('MOV-')) {
        syncEnquiryToReports(
          { ...enqRes.data, movement: result.data },
          undefined,
          sessionToken
        ).catch((err) => console.error('[LiveSync] Movement update sync failed:', err));
      } else {
        console.warn('[LiveSync] Skipped report sync for movement update: parent enquiry unavailable or deleted for', id);
      }
    }
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to update movement times';
    return NextResponse.json({ success: false, data: null, message }, { status: 500 });
  }
}

