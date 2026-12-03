import { NextRequest, NextResponse } from 'next/server';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { getSessionToken } from '@/lib/server/session';

export async function GET(req: NextRequest) {
  try {
    const sessionToken = getSessionToken();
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
    const sessionToken = getSessionToken();
    if (!sessionToken) {
      return NextResponse.json(
        { success: false, data: null, message: 'Unauthorized session', errors: [{ code: 'UNAUTHORIZED', message: 'Unauthorized session' }] },
        { status: 401 }
      );
    }

    const payload = await req.json();
    const result = await callAppsScript('settings.update', payload, sessionToken);
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, data: null, message: 'Failed to update settings', errors: [{ code: 'INTERNAL_ERROR', message: 'Failed to update settings' }] },
      { status: 500 }
    );
  }
}
