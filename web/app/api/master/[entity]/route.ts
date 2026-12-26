import { NextRequest, NextResponse } from 'next/server';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { getSessionToken } from '@/lib/server/session';
import { MasterEntityPayloadSchema, validateBody, parseJsonObject } from '@/lib/server/validation';

interface RouteContext {
  params: Promise<{
    entity: string;
  }>;
}

const VALID_ENTITIES = ['companies', 'clients', 'vendors', 'vehicles', 'drivers', 'containers'];

export async function GET(req: NextRequest, { params }: RouteContext) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json(
        { success: false, data: null, message: 'Unauthorized: No active session' },
        { status: 401 }
      );
    }

    const { entity } = await params;
    if (!VALID_ENTITIES.includes(entity)) {
      return NextResponse.json(
        { success: false, data: null, message: `Invalid master data entity: ${entity}` },
        { status: 400 }
      );
    }

    const { searchParams } = new URL(req.url);
    const isLookup = searchParams.get('lookup') === 'true';

    if (isLookup) {
      const query = {
        search: searchParams.get('search') || '',
        companyId: searchParams.get('companyId') || undefined,
        vendorId: searchParams.get('vendorId') || undefined,
        limit: searchParams.get('limit') || '20',
      };

      const action = `${entity}.lookup`;
      const result = await callAppsScript(action, query, sessionToken);
      return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
    }

    // Standard list query
    const listParams = {
      page: searchParams.get('page') || '1',
      limit: searchParams.get('limit') || '20',
      search: searchParams.get('search') || '',
      active: searchParams.get('active') ?? undefined,
      sortField: searchParams.get('sortField') || undefined,
      sortOrder: searchParams.get('sortOrder') || undefined,
    };

    const action = `${entity}.list`;
    const result = await callAppsScript(action, listParams, sessionToken);
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to retrieve master data';
    return NextResponse.json({ success: false, data: null, message }, { status: 500 });
  }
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

    const { entity } = await params;
    if (!VALID_ENTITIES.includes(entity)) {
      return NextResponse.json(
        { success: false, data: null, message: `Invalid master data entity: ${entity}` },
        { status: 400 }
      );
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
    const action = `${entity}.create`;

    const result = (await callAppsScript(action, body, sessionToken)) as any;
    if (result.success) {
      if (entity === 'clients' && (body.name || result.data?.name)) {
        const clientName = body.name || result.data?.name;
        const { syncClientCreationToReports } = await import('@/lib/server/reportSyncService');
        syncClientCreationToReports(clientName, sessionToken).catch((err) =>
          console.error('[LiveSync] Client sheet auto-create sync failed:', err)
        );
      } else if (entity === 'companies' && (body.name || result.data?.name)) {
        const companyName = body.name || result.data?.name;
        const { syncCompanyCreationToReports } = await import('@/lib/server/reportSyncService');
        syncCompanyCreationToReports(companyName, sessionToken).catch((err) =>
          console.error('[LiveSync] Company sheet auto-create sync failed:', err)
        );
      }
    }
    return NextResponse.json(result, { status: result.success ? 201 : getHttpStatusForApiResponse(result) });

  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to create master data record';
    return NextResponse.json({ success: false, data: null, message }, { status: 500 });
  }
}

