import { NextRequest, NextResponse } from 'next/server';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { getSessionToken } from '@/lib/server/session';
import { SettingsUpdateSchema, validateBody, parseJsonObject } from '@/lib/server/validation';

export async function GET(req: NextRequest) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json(
        { success: false, data: null, message: 'Unauthorized session', errors: [{ code: 'UNAUTHORIZED', message: 'Unauthorized session' }] },
        { status: 401 }
      );
    }

    const result = await callAppsScript('settings.get', {}, sessionToken);
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, data: null, message: 'Failed to fetch settings', errors: [{ code: 'INTERNAL_ERROR', message: 'Failed to fetch settings' }] },
      { status: 500 }
    );
  }
}

export async function PUT(req: NextRequest) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json(
        { success: false, data: null, message: 'Unauthorized session', errors: [{ code: 'UNAUTHORIZED', message: 'Unauthorized session' }] },
        { status: 401 }
      );
    }

    const __parsed___raw_payload = await parseJsonObject(req);
    if (!__parsed___raw_payload.ok) {
      return NextResponse.json(__parsed___raw_payload.body, { status: __parsed___raw_payload.status });
    }
    const __raw_payload = __parsed___raw_payload.data;
    const __val_payload = validateBody(__raw_payload, SettingsUpdateSchema);
    if (!__val_payload.ok) {
      return NextResponse.json({ success: false, data: null, message: __val_payload.message, errors: __val_payload.errors }, { status: 400 });
    }
    const payload = __val_payload.data as any;
    const result = await callAppsScript('settings.update', payload, sessionToken);
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, data: null, message: 'Failed to update settings', errors: [{ code: 'INTERNAL_ERROR', message: 'Failed to update settings' }] },
      { status: 500 }
    );
  }
}
