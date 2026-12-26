import { NextRequest, NextResponse } from 'next/server';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { getSessionToken } from '@/lib/server/session';
import { MasterEntityPayloadSchema, validateBody, parseJsonObject } from '@/lib/server/validation';

interface RouteContext {
  params: Promise<{
    id: string;
  }>;
}

export async function GET(req: NextRequest, { params }: RouteContext) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json({ success: false, message: 'Unauthorized session' }, { status: 401 });
    }
    const result = await callAppsScript('vehicles.get', { id: (await params).id }, sessionToken);
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: any) {
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}

export async function PUT(req: NextRequest, { params }: RouteContext) {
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
    const __val_body = validateBody(__raw_body, MasterEntityPayloadSchema);
    if (!__val_body.ok) {
      return NextResponse.json({ success: false, data: null, message: __val_body.message, errors: __val_body.errors }, { status: 400 });
    }
    const body = __val_body.data as any;
    const result = await callAppsScript('vehicles.update', { id: (await params).id, patch: body }, sessionToken);
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: any) {
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: RouteContext) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json({ success: false, message: 'Unauthorized session' }, { status: 401 });
    }
    const result = await callAppsScript('vehicles.deactivate', { id: (await params).id }, sessionToken);
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: any) {
    return NextResponse.json({ success: false, message: error.message }, { status: 500 });
  }
}
