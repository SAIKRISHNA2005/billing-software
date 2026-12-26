import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { getSessionToken } from '@/lib/server/session';
import { parseJsonObject } from '@/lib/server/validation';

const UpdateVendorPaymentSchema = z.object({
  vendorId: z.string().optional(),
  enquiryId: z.string().optional(),
  paymentDate: z.string().optional(),
  amount: z.number().positive('Payment amount must be greater than 0').optional(),
  mode: z.enum(['Cash', 'Bank Transfer', 'Cheque', 'UPI', 'Other']).optional(),
  reference: z.string().optional(),
  notes: z.string().optional(),
  expectedUpdatedAt: z.string().optional(),
  idempotencyKey: z.string().min(8).max(128).optional(),
});

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json(
        { success: false, data: null, message: 'Unauthorized: No active session' },
        { status: 401 }
      );
    }

    const { id } = await params;
    const result = await callAppsScript('vendorPayment.get', { id }, sessionToken);
    return NextResponse.json(result, { status: result.success ? 200 : (getHttpStatusForApiResponse(result) === 400 ? 404 : getHttpStatusForApiResponse(result)) });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to retrieve vendor payment';
    return NextResponse.json({ success: false, data: null, message }, { status: 500 });
  }
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json(
        { success: false, data: null, message: 'Unauthorized: No active session' },
        { status: 401 }
      );
    }

    const { id } = await params;
    const __parsed_body = await parseJsonObject(req);
    if (!__parsed_body.ok) {
      return NextResponse.json(__parsed_body.body, { status: __parsed_body.status });
    }
    const body = __parsed_body.data;
    const parseResult = UpdateVendorPaymentSchema.safeParse(body);
    if (!parseResult.success) {
      return NextResponse.json(
        {
          success: false,
          data: null,
          message: parseResult.error.issues[0]?.message || 'Invalid input data',
          errors: parseResult.error.issues,
        },
        { status: 400 }
      );
    }

    const result = await callAppsScript(
      'vendorPayment.update',
      { id, ...parseResult.data },
      sessionToken
    );
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to update vendor payment';
    return NextResponse.json({ success: false, data: null, message }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json(
        { success: false, data: null, message: 'Unauthorized: No active session' },
        { status: 401 }
      );
    }

    const { id } = await params;
    const result = await callAppsScript('vendorPayment.delete', { id }, sessionToken);
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to delete vendor payment';
    return NextResponse.json({ success: false, data: null, message }, { status: 500 });
  }
}
