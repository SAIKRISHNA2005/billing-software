import { NextRequest, NextResponse } from 'next/server';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { getSessionToken } from '@/lib/server/session';

export async function GET(req: NextRequest) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json(
        { success: false, data: null, message: 'Unauthorized: No active session', errors: [{ code: 'UNAUTHORIZED', message: 'No active session' }] },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(req.url);
    const since = searchParams.get('since') || undefined;
    const result = await callAppsScript('sync.changes', { since }, sessionToken);

    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: unknown) {
    return NextResponse.json(
      { success: false, data: null, message: 'Failed to retrieve change markers', errors: [{ code: 'INTERNAL_ERROR', message: 'Failed to retrieve change markers' }] },
      { status: 500 }
    );
  }
}
