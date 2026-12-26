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
    const params = {
      companyId: searchParams.get('companyId') || '',
      clientId: searchParams.get('clientId') || '',
      loadingType: searchParams.get('loadingType') || '',
      stage: searchParams.get('stage') || '',
      dateFrom: searchParams.get('dateFrom') || '',
      dateTo: searchParams.get('dateTo') || ''
    };

    const result = await callAppsScript('reports.company', params, sessionToken);
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, message: error.message || 'Failed to fetch company report' },
      { status: 500 }
    );
  }
}
