import { NextRequest, NextResponse } from 'next/server';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { getSessionToken } from '@/lib/server/session';
import { ImageAssetUploadSchema, validateBody, parseJsonObject } from '@/lib/server/validation';

export async function POST(req: NextRequest) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json({ success: false, message: 'Unauthorized session' }, { status: 401 });
    }

    const __parsed___raw_payload = await parseJsonObject(req);
    if (!__parsed___raw_payload.ok) {
      return NextResponse.json(__parsed___raw_payload.body, { status: __parsed___raw_payload.status });
    }
    const __raw_payload = __parsed___raw_payload.data;
    const __val_payload = validateBody(__raw_payload, ImageAssetUploadSchema);
    if (!__val_payload.ok) {
      return NextResponse.json({ success: false, data: null, message: __val_payload.message, errors: __val_payload.errors }, { status: 400 });
    }
    const payload = __val_payload.data as any;
    const result = await callAppsScript('settings.uploadSignature', payload, sessionToken);
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, message: error.message || 'Failed to upload signature' },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json({ success: false, message: 'Unauthorized session' }, { status: 401 });
    }

    const result = await callAppsScript('settings.removeSignature', {}, sessionToken);
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, message: error.message || 'Failed to remove signature' },
      { status: 500 }
    );
  }
}
