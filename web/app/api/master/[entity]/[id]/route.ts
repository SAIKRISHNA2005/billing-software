import { NextRequest, NextResponse } from 'next/server';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { getSessionToken } from '@/lib/server/session';
import { MasterEntityPayloadSchema, validateBody, parseJsonObject } from '@/lib/server/validation';

interface RouteContext {
  params: Promise<{
    entity: string;
    id: string;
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

    const { entity, id } = await params;
    if (!VALID_ENTITIES.includes(entity)) {
      return NextResponse.json(
        { success: false, data: null, message: `Invalid master data entity: ${entity}` },
        { status: 400 }
      );
    }

    const action = `${entity}.get`;
    const result = await callAppsScript(action, { id }, sessionToken);

    return NextResponse.json(result, { status: result.success ? 200 : 404 });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to retrieve master record';
    return NextResponse.json({ success: false, data: null, message }, { status: 500 });
  }
}

export async function PUT(req: NextRequest, { params }: RouteContext) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json(
        { success: false, data: null, message: 'Unauthorized: No active session' },
        { status: 401 }
      );
    }

    const { entity, id } = await params;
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
    const action = `${entity}.update`;
    const result = await callAppsScript(action, { id, patch: body }, sessionToken);

    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to update master record';
    return NextResponse.json({ success: false, data: null, message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: RouteContext) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json(
        { success: false, data: null, message: 'Unauthorized: No active session' },
        { status: 401 }
      );
    }

    const { entity, id } = await params;
    if (!VALID_ENTITIES.includes(entity)) {
      return NextResponse.json(
        { success: false, data: null, message: `Invalid master data entity: ${entity}` },
        { status: 400 }
      );
    }

    const action = `${entity}.deactivate`;
    const result = await callAppsScript(action, { id }, sessionToken);

    return NextResponse.json(result, { status: result.success ? 200 : 400 });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to deactivate master record';
    return NextResponse.json({ success: false, data: null, message }, { status: 500 });
  }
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

    const { entity, id } = await params;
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
    const rawAction = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
    if (!rawAction) {
      return NextResponse.json(
        {
          success: false,
          data: null,
          message:
            'Missing required "action" field. Use { "action": "deactivate" } or { "action": "reactivate" }, or send HTTP PUT to update entity fields.',
          errors: [{ field: 'action', code: 'VALIDATION_ERROR', message: 'action is required for PATCH requests' }],
        },
        { status: 400 }
      );
    }
    if (rawAction !== 'deactivate' && rawAction !== 'reactivate') {
      return NextResponse.json(
        {
          success: false,
          data: null,
          message: `Invalid action "${rawAction}". Allowed values: "deactivate", "reactivate".`,
          errors: [{ field: 'action', code: 'VALIDATION_ERROR', message: 'Unsupported PATCH action' }],
        },
        { status: 400 }
      );
    }
    const action = rawAction === 'reactivate' ? `${entity}.reactivate` : `${entity}.deactivate`;
    const result = await callAppsScript(action, { id }, sessionToken);

    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to update status of master record';
    return NextResponse.json({ success: false, data: null, message }, { status: 500 });
  }
}
