import { NextRequest, NextResponse } from 'next/server';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { getSessionToken } from '@/lib/server/session';
import { CreateEnquirySchema, validateBody, parseJsonObject } from '@/lib/server/validation';

export async function GET(req: NextRequest) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json(
        { success: false, data: null, message: 'Unauthorized: No active session' },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(req.url);
    const params = {
      page: searchParams.get('page') || '1',
      limit: searchParams.get('limit') || '20',
      cursor: searchParams.get('cursor') || undefined,
      exportAll: searchParams.get('exportAll') === 'true' ? true : undefined,
      search: searchParams.get('search') || '',
      companyId: searchParams.get('companyId') || undefined,
      clientId: searchParams.get('clientId') || undefined,
      stage: searchParams.get('stage') || undefined,
      vendorId: searchParams.get('vendorId') || undefined,
      loadingType: searchParams.get('loadingType') || undefined,
      movementStatus: searchParams.get('movementStatus') || undefined,
      shippingStatus: searchParams.get('shippingStatus') || undefined,
      dateFrom: searchParams.get('dateFrom') || undefined,
      dateTo: searchParams.get('dateTo') || undefined,
      sortField: searchParams.get('sortField') || 'enquiryNumber',
      sortOrder: searchParams.get('sortOrder') || 'desc',
    };

    const isBootstrap = searchParams.get('bootstrap') === 'true';
    const action = isBootstrap ? 'enquiries.bootstrap' : 'enquiry.list';

    let result = (await callAppsScript(action, params, sessionToken)) as any;
    if (isBootstrap && !result.success && typeof result.message === 'string' && result.message.includes('Action not supported')) {
      // Graceful fallback if Google Apps Script has not yet been redeployed with enquiries.bootstrap
      result = (await callAppsScript('enquiry.list', params, sessionToken)) as any;
      return NextResponse.json(result, { status: result.success ? 200 : getHttpStatusForApiResponse(result) });
    }

    if (isBootstrap && result.success && result.data?.enquiries) {
      const enq = result.data.enquiries;
      return NextResponse.json({
        success: true,
        data: {
          items: enq.items || [],
          total: enq.total || 0,
          nextCursor: enq.nextCursor || null,
          hasMore: Boolean(enq.hasMore),
          sortField: enq.sortField || params.sortField,
          sortOrder: enq.sortOrder || params.sortOrder,
          _perf: enq._perf || null,
          companies: result.data.companies || [],
          clients: result.data.clients || [],
          vendors: result.data.vendors || [],
        },
      });
    }

    return NextResponse.json(result, { status: result.success ? 200 : getHttpStatusForApiResponse(result) });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to retrieve enquiries';
    return NextResponse.json({ success: false, data: null, message }, { status: 500 });
  }
}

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
    const __val_body = validateBody(__raw_body, CreateEnquirySchema);
    if (!__val_body.ok) {
      return NextResponse.json({ success: false, data: null, message: __val_body.message, errors: __val_body.errors }, { status: 400 });
    }
    const body = __val_body.data as any;
    if (!body.stage) {
      const hasMovementTimes = Boolean(
        body.companyInTime ||
        body.companyOutTime ||
        body.printInTime ||
        body.printOutTime ||
        body.portInTime ||
        body.portOutTime
      );
      body.stage = hasMovementTimes ? 'COMPLETED' : 'ENQUIRY_CREATED';
    }
    if (!body.movementStatus) {
      body.movementStatus = body.stage === 'COMPLETED' ? 'MOVED' : 'PENDING';
    }
    if (!body.shippingStatus) {
      body.shippingStatus = body.stage === 'COMPLETED' ? 'COMPLETED' : 'PENDING';
    }
    if (body.containers && Array.isArray(body.containers)) {
      const { embedContainersInComments } = await import('@/lib/utils/enquiryContainers');
      body.comments = embedContainersInComments(body.comments, body.containers);
    }
    const idempotencyKey = body.idempotencyKey || req.headers.get('x-idempotency-key') || undefined;
    const result = (await callAppsScript('enquiry.create', { ...body, idempotencyKey }, sessionToken)) as any;
    if (result.success && result.data) {
      const enquiryData = result.data.enquiry || result.data;
      const enquiryId = enquiryData.id || result.data.id;

      // Guarantee the enquiry row is strictly set to COMPLETED in the Google Sheet and response
      if (enquiryId && enquiryData.stage !== 'COMPLETED') {
        try {
          await callAppsScript(
            'enquiry.update',
            {
              id: enquiryId,
              patch: {
                stage: 'COMPLETED',
                completedAt: new Date().toISOString(),
                movementStatus: 'MOVED',
                shippingStatus: 'COMPLETED',
              },
            },
            sessionToken
          );
        } catch (err) {
          console.error('[EnquiryCreate] Auto-update to COMPLETED failed:', err);
        }
      }
      enquiryData.stage = 'COMPLETED';
      enquiryData.completedAt = enquiryData.completedAt || new Date().toISOString();

      const movementData = result.data.movement || {};
      const mergedEnquiry = {
        ...body,
        ...enquiryData,
        id: enquiryId,
        stage: 'COMPLETED',
        enquiryNumber: enquiryData.enquiryNumber || result.data.enquiryNumber,
        transactionNumber: enquiryData.transactionNumber || result.data.transactionNumber,
        movement: { ...(body.movement || {}), ...movementData },
      };
      const { syncEnquiryToReports } = await import('@/lib/server/reportSyncService');
      syncEnquiryToReports(mergedEnquiry, undefined, sessionToken).catch((err) =>
        console.error('[LiveSync] Enquiry create sync failed:', err)
      );
    }

    return NextResponse.json(result, { status: result.success ? 201 : getHttpStatusForApiResponse(result) });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to create enquiry';
    return NextResponse.json({ success: false, data: null, message }, { status: 500 });
  }
}

