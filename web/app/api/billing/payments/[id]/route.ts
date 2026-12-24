import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getSessionToken } from '@/lib/server/session';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';

const UpdateBillPaymentSchema = z
  .object({
    amount: z.number().positive('Payment amount must be greater than 0').optional(),
    paymentDate: z.string().optional(),
    mode: z.string().optional(),
    paymentMode: z.string().optional(),
    reference: z.string().optional(),
    remarks: z.string().optional(),
    notes: z.string().optional(),
    expectedUpdatedAt: z.string().optional(),
    idempotencyKey: z.string().min(8).max(128).optional(),
  })
  .passthrough();

export async function PUT(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }

    const rawBody = await req.json();
    const parsed = UpdateBillPaymentSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, message: parsed.error.errors[0]?.message || 'Invalid payment payload', errors: parsed.error.errors },
        { status: 400 }
      );
    }

    const body = parsed.data;
    const response = await callAppsScript(
      'billPayment.update',
      { id: params.id, patch: body, ...(body.idempotencyKey ? { idempotencyKey: body.idempotencyKey } : {}) },
      sessionToken
    );

    return NextResponse.json(response, { status: getHttpStatusForApiResponse(response) });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Internal Server Error';
    return NextResponse.json({ success: false, message }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
    }

    const response = await callAppsScript('billPayment.delete', { id: params.id }, sessionToken);

    return NextResponse.json(response, { status: getHttpStatusForApiResponse(response) });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Internal Server Error';
    return NextResponse.json({ success: false, message }, { status: 500 });
  }
}
