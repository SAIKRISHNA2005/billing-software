import { NextRequest, NextResponse } from 'next/server';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { getSessionToken } from '@/lib/server/session';
import { VehicleStatusSchema, validateBody, parseJsonObject } from '@/lib/server/validation';

export async function POST(req: NextRequest) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json(
        { success: false, data: null, message: 'Unauthorized: No active session' },
        { status: 401 }
      );
    }

    const __parsed___raw_body = await parseJsonObject(req);
    if (!__parsed___raw_body.ok) {
      return NextResponse.json(__parsed___raw_body.body, { status: __parsed___raw_body.status });
    }
    const __raw_body = __parsed___raw_body.data;
    const __val_body = validateBody(__raw_body, VehicleStatusSchema);
    if (!__val_body.ok) {
      return NextResponse.json({ success: false, data: null, message: __val_body.message, errors: __val_body.errors }, { status: 400 });
    }
    const body = __val_body.data as any;
    const {
      vehicleNumber,
      sentForWork,
      enquiryId,
      vehicleId,
      expectedUpdatedAt,
      expectedMovementUpdatedAt,
      expectedVehicleUpdatedAt,
    } = body;

    if (!vehicleNumber && !vehicleId && !enquiryId) {
      return NextResponse.json(
        { success: false, data: null, message: 'Missing vehicle identifier or enquiry ID' },
        { status: 400 }
      );
    }

    // Call Google Apps Script backend to persist the operational status
    // 1. If enquiryId is present, resolve OCC expectedUpdatedAt and update the enquiry movement status
    if (enquiryId) {
      let movExpectedUpdatedAt: string | undefined = expectedMovementUpdatedAt || expectedUpdatedAt;
      if (!movExpectedUpdatedAt) {
        const enqGet = await callAppsScript<any>('enquiry.get', { id: enquiryId }, sessionToken);
        if (!enqGet || enqGet.success === false) {
          return NextResponse.json(
            { success: false, data: null, message: enqGet?.message || 'Failed to load enquiry for movement status update', errors: enqGet?.errors },
            { status: getHttpStatusForApiResponse(enqGet) }
          );
        }
        movExpectedUpdatedAt = enqGet.data?.movement?.updatedAt || enqGet.data?.updatedAt;
      }

      const movRes = await callAppsScript(
        'enquiry.updateMovement',
        {
          id: enquiryId,
          movement: {
            movementStatus: sentForWork ? 'IN_TRANSIT' : 'NOT_MOVED',
            expectedUpdatedAt: movExpectedUpdatedAt,
          },
        },
        sessionToken
      );
      if (!movRes || movRes.success === false) {
        return NextResponse.json(
          { success: false, data: null, message: movRes?.message || 'Failed to update enquiry movement status', errors: movRes?.errors },
          { status: getHttpStatusForApiResponse(movRes) }
        );
      }
    }

    // 2. If vehicleId is present, resolve OCC expectedUpdatedAt and update vehicles master
    if (vehicleId) {
      let vehExpectedUpdatedAt: string | undefined = expectedVehicleUpdatedAt || expectedUpdatedAt;
      if (!vehExpectedUpdatedAt) {
        const vehGet = await callAppsScript<any>('vehicles.get', { id: vehicleId }, sessionToken);
        if (!vehGet || vehGet.success === false) {
          return NextResponse.json(
            { success: false, data: null, message: vehGet?.message || 'Failed to load vehicle for status update', errors: vehGet?.errors },
            { status: getHttpStatusForApiResponse(vehGet) }
          );
        }
        vehExpectedUpdatedAt = vehGet.data?.updatedAt;
      }

      const vehRes = await callAppsScript(
        'vehicles.update',
        {
          id: vehicleId,
          patch: {
            sentForWork: Boolean(sentForWork),
            status: sentForWork ? 'SENT_FOR_WORK' : 'AVAILABLE',
            expectedUpdatedAt: vehExpectedUpdatedAt,
          },
        },
        sessionToken
      );
      if (!vehRes || vehRes.success === false) {
        return NextResponse.json(
          { success: false, data: null, message: vehRes?.message || 'Failed to update vehicle status', errors: vehRes?.errors },
          { status: getHttpStatusForApiResponse(vehRes) }
        );
      }
    }

    return NextResponse.json({
      success: true,
      data: {
        vehicleNumber,
        sentForWork: Boolean(sentForWork),
        enquiryId,
        vehicleId,
        updatedAt: new Date().toISOString(),
      },
      message: `Vehicle ${vehicleNumber || 'status'} updated to ${sentForWork ? 'SENT FOR WORK' : 'NOT SENT FOR WORK'}`,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to update vehicle status';
    return NextResponse.json({ success: false, data: null, message }, { status: 500 });
  }
}
