import { NextRequest, NextResponse } from 'next/server';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { getSessionToken } from '@/lib/server/session';

export async function GET(req: NextRequest) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json({ success: false, message: 'Unauthorized session' }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const date = searchParams.get('date') || '';
    const all = searchParams.get('all') || '';
    const fromDate = searchParams.get('fromDate') || '';
    const toDate = searchParams.get('toDate') || '';

    const result = await callAppsScript('reports.daily', { date, all, fromDate, toDate }, sessionToken);
    const status = !result.success && /VALIDATION_ERROR/i.test(result.message || '')
      ? 400
      : getHttpStatusForApiResponse(result);
    return NextResponse.json(result, { status });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, message: error.message || 'Failed to fetch daily report' },
      { status: 500 }
    );
  }
}
