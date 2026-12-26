import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { callAppsScript, getHttpStatusForApiResponse } from '@/lib/server/appsScriptClient';
import { getSessionToken } from '@/lib/server/session';
import { parseJsonObject } from '@/lib/server/validation';

interface RouteContext {
  params: Promise<{
    id: string;
  }>;
}

const UpdateLoadingExpenseSchema = z
  .object({
    expenseDate: z.string().optional(),
    category: z
      .enum([
        'Diesel',
        'Loading Charges',
        'Unloading Charges',
        'Parking',
        'Halting',
        'Other Trip Expenses',
      ])
      .optional(),
    amount: z.number().positive('Amount must be greater than 0').optional(),
    description: z.string().optional(),
    enquiryId: z.string().optional(),
    vehicleId: z.string().optional(),
    expectedUpdatedAt: z
      .string({ message: 'expectedUpdatedAt is required for concurrency validation' })
      .trim()
      .min(1, 'expectedUpdatedAt is required for concurrency validation')
      .refine((val) => !Number.isNaN(Date.parse(val)), {
        message: 'expectedUpdatedAt must be a valid ISO timestamp',
      }),
  })
  .strict();

export async function GET(req: NextRequest, { params }: RouteContext) {
  try {
    const sessionToken = await getSessionToken();
    if (!sessionToken) {
      return NextResponse.json(
        { success: false, data: null, message: 'Unauthorized: No active session' },
        { status: 401 }
      );
    }

    const result = await callAppsScript('loadingExpense.get', { id: (await params).id }, sessionToken);
    return NextResponse.json(result, { status: result.success ? 200 : 404 });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to retrieve loading expense';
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

    const __parsed_body = await parseJsonObject(req);
    if (!__parsed_body.ok) {
      return NextResponse.json(__parsed_body.body, { status: __parsed_body.status });
    }
    const body = __parsed_body.data;
    const parseResult = UpdateLoadingExpenseSchema.safeParse(body);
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
      'loadingExpense.update',
      { id: (await params).id, patch: parseResult.data },
      sessionToken
    );
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to update loading expense';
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

    const result = await callAppsScript('loadingExpense.delete', { id: (await params).id }, sessionToken);
    return NextResponse.json(result, { status: getHttpStatusForApiResponse(result) });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to delete loading expense';
    return NextResponse.json({ success: false, data: null, message }, { status: 500 });
  }
}
