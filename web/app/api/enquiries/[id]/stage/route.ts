import { NextRequest, NextResponse } from 'next/server';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { getSessionToken } from '@/lib/server/session';
import { MoveStageSchema, validateBody, parseJsonObject } from '@/lib/server/validation';

interface RouteContext {
  params: Promise<{
    id: string;
  }>;
}

export async function POST(req: NextRequest, { params }: RouteContext) {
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
    const __val_body = validateBody(__raw_body, MoveStageSchema);
    if (!__val_body.ok) {
      return NextResponse.json({ success: false, data: null, message: __val_body.message, errors: __val_body.errors }, { status: 400 });
    }
    const body = __val_body.data as any;

    const payload = {
      id,
      toStage: body.toStage,
      remarks: body.remarks || '',
    };

    let result = (await callAppsScript('enquiry.moveStage', payload, sessionToken)) as any;
    if (!result?.success && body.toStage === 'COMPLETED') {
      result = (await callAppsScript(
        'enquiry.update',
        {
          id,
          patch: {
            stage: 'COMPLETED',
            completedAt: new Date().toISOString(),
          },
        },
        sessionToken
      )) as any;
    }
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to transition enquiry stage';
    return NextResponse.json({ success: false, data: null, message }, { status: 500 });
  }
}
