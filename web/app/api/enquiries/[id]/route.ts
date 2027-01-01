import { NextRequest, NextResponse } from 'next/server';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { getSessionToken } from '@/lib/server/session';
import { UpdateEnquirySchema, validateBody, parseJsonObject } from '@/lib/server/validation';

interface RouteContext {
  params: Promise<{
    id: string;
  }>;
}

export async function GET(req: NextRequest, { params }: RouteContext) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json(
        { success: false, data: null, message: 'Unauthorized: No active session' },
        { status: 401 }
      );
    }

    const { id } = await params;
    const result = (await callAppsScript('enquiry.get', { id }, sessionToken)) as any;
    if (result.success && result.data) {
      const { extractContainersFromEnquiry, cleanEnquiryComments } = await import('@/lib/utils/enquiryContainers');
      const enquiry = result.data.enquiry || result.data;
      enquiry.containers = extractContainersFromEnquiry(enquiry);
      enquiry.comments = cleanEnquiryComments(enquiry.comments);
    }
    return NextResponse.json(result, { status: result.success ? 200 : 404 });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to retrieve enquiry';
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

    const { id } = await params;
    const __parsed___raw_body = await parseJsonObject(req);
    if (!__parsed___raw_body.ok) {
      return NextResponse.json(__parsed___raw_body.body, { status: __parsed___raw_body.status });
    }
    const __raw_body = __parsed___raw_body.data;
    const __val_body = validateBody(__raw_body, UpdateEnquirySchema);
    if (!__val_body.ok) {
      return NextResponse.json({ success: false, data: null, message: __val_body.message, errors: __val_body.errors }, { status: 400 });
    }
    const body = __val_body.data as any;
    const rawPatch = body.patch || body;
    const { sanitizeEnquiryUpdatePatch } = await import('@/lib/utils/enquiryPatchSanitizer');
    const { patch, movementPatch, movementUpdatedAt } = sanitizeEnquiryUpdatePatch(
      rawPatch,
      body.expectedUpdatedAt
    );

    if (patch.containers && Array.isArray(patch.containers)) {
      const { embedContainersInComments } = await import('@/lib/utils/enquiryContainers');
      patch.comments = embedContainersInComments(
        typeof patch.comments === 'string' ? patch.comments : '',
        patch.containers
      );
    }

    const result = (await callAppsScript('enquiry.update', { id, patch }, sessionToken)) as any;
    if (result.success && result.data) {
      // Keep companion MOV-* sheet row synchronized even if deployed Apps Script lags behind source
      if (Object.keys(movementPatch).length > 0 && movementUpdatedAt) {
        try {
          await callAppsScript(
            'enquiry.updateMovement',
            { enquiryId: id, ...movementPatch, expectedUpdatedAt: movementUpdatedAt },
            sessionToken
          );
        } catch (movSyncErr) {
          console.warn('[EnquiryUpdate] Non-fatal movement sync warning:', movSyncErr);
        }
      }

      const { extractContainersFromEnquiry, cleanEnquiryComments } = await import('@/lib/utils/enquiryContainers');
      const enquiryData = result.data.enquiry || result.data;
      enquiryData.containers = extractContainersFromEnquiry(enquiryData);
      enquiryData.comments = cleanEnquiryComments(enquiryData.comments);
      const { syncEnquiryToReports } = await import('@/lib/server/reportSyncService');
      syncEnquiryToReports(enquiryData, body.oldCompanyName, sessionToken).catch((err) =>
        console.error('[LiveSync] Enquiry update sync failed:', err)
      );
    }

    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to update enquiry';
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

    const { id } = await params;
    const expectedUpdatedAt = new URL(req.url).searchParams.get('expectedUpdatedAt') || undefined;
    const result = await callAppsScript(
      'enquiry.delete',
      { id, ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}) },
      sessionToken
    );
    if (result.success) {
      const { deleteEnquiryFromReports } = await import('@/lib/server/reportSyncService');
      deleteEnquiryFromReports(id, undefined, sessionToken).catch((err) =>
        console.error('[LiveSync] Enquiry delete sync failed:', err)
      );
    }
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to delete enquiry';
    return NextResponse.json({ success: false, data: null, message }, { status: 500 });
  }
}

