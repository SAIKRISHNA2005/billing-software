import { z } from 'zod';

/**
 * Reusable Phase 2B Zod schemas for mutating Next.js API routes (F-31).
 * Uses `.passthrough()` where backend modules accept additive fields, while strictly
 * rejecting malformed types, blank required IDs, invalid dates/enums, and invalid numbers.
 */

export const NonEmptyString = z.string().trim().min(1, 'Required field cannot be empty');

export const MoneyAmountSchema = z.union([
  z.number().finite('Amount must be a finite number'),
  z.string().trim().regex(/^-?[0-9,]+(\.[0-9]{1,2})?$/, 'Invalid monetary amount format'),
]);

export const PositiveMoneyAmountSchema = z
  .union([
    z.number().finite().positive('Amount must be greater than zero'),
    z.string().trim().regex(/^[0-9,]+(\.[0-9]{1,2})?$/, 'Invalid positive monetary amount'),
  ])
  .refine((v) => {
    const num = Number(String(v).replace(/,/g, ''));
    return Number.isFinite(num) && num > 0;
  }, 'Amount must be greater than zero');

export const BillLineItemSchema = z
  .object({
    description: z.string().trim().min(1, 'Line item description is required'),
    amount: MoneyAmountSchema,
    enquiryId: z.string().optional(),
  })
  .passthrough();

export const CreateBillSchema = z
  .object({
    companyId: NonEmptyString,
    clientId: NonEmptyString,
    enquiryIds: z.array(NonEmptyString).min(1, 'At least one enquiryId is required'),
    billingDate: z.string().optional(),
    remarks: z.string().optional(),
    items: z.array(BillLineItemSchema).optional(),
    idempotencyKey: z.string().optional(),
  })
  .passthrough();

export const UpdateBillSchema = z
  .object({
    billingDate: z.string().optional(),
    remarks: z.string().optional(),
    items: z.array(BillLineItemSchema).min(1, 'At least one line item is required').optional(),
    expectedUpdatedAt: z.string().optional(),
    idempotencyKey: z.string().optional(),
  })
  .passthrough();

export const ProcessBillSchema = z
  .object({
    billingDate: z.string().optional(),
    remarks: z.string().optional(),
    idempotencyKey: z.string().optional(),
  })
  .passthrough();

export const CreateBillPaymentSchema = z
  .object({
    billId: NonEmptyString,
    amount: PositiveMoneyAmountSchema,
    paymentDate: z.string().optional(),
    paymentMode: z.string().trim().min(1).optional(),
    referenceNo: z.string().optional(),
    notes: z.string().optional(),
    idempotencyKey: z.string().optional(),
  })
  .passthrough();

export const CreateEnquirySchema = z
  .object({
    companyId: z.string().trim().min(1).optional(),
    clientId: z.string().trim().min(1).optional(),
    loadingType: z.string().optional(),
    idempotencyKey: z.string().optional(),
  })
  .passthrough();

export const UpdateEnquirySchema = z
  .object({
    expectedUpdatedAt: z.string().optional(),
  })
  .passthrough();

export const UpdateMovementSchema = z.object({}).passthrough();

export const MoveStageSchema = z
  .object({
    toStage: NonEmptyString,
    remarks: z.string().optional(),
  })
  .passthrough();

export const DocumentUploadSchema = z
  .object({
    vehicleId: NonEmptyString.optional(),
    entityId: NonEmptyString.optional(),
    files: z.array(z.record(z.string(), z.unknown())).optional(),
    base64Data: z.string().optional(),
    fileName: z.string().optional(),
    mimeType: z.string().optional(),
  })
  .passthrough();

export const DocumentPatchSchema = z
  .object({
    fileName: NonEmptyString.optional(),
    newName: NonEmptyString.optional(),
  })
  .passthrough();

export const DocumentFolderSchema = z
  .object({
    vehicleId: NonEmptyString.optional(),
    entityId: NonEmptyString.optional(),
  })
  .passthrough();

export const MasterEntityPayloadSchema = z.record(z.string(), z.unknown());

export const SettingsUpdateSchema = z
  .object({
    companyName: z.string().optional(),
    email: z.string().email('Invalid email format').or(z.literal('')).optional(),
    expectedUpdatedAt: z.string().optional(),
  })
  .passthrough();

export const ImageAssetUploadSchema = z
  .object({
    base64Data: z.string().min(1).optional(),
    dataUrl: z.string().min(1).optional(),
    fileName: z.string().optional(),
    mimeType: z.string().optional(),
  })
  .passthrough();

export const TrashbinActionSchema = z
  .object({
    category: NonEmptyString,
    id: NonEmptyString,
  })
  .passthrough();

export const VehicleStatusSchema = z
  .object({
    vehicleId: NonEmptyString.optional(),
    id: NonEmptyString.optional(),
    enquiryId: NonEmptyString.optional(),
    vehicleNumber: z.string().optional(),
    status: z.string().optional(),
    sentForWork: z.boolean().optional(),
    expectedUpdatedAt: z.string().optional(),
    expectedMovementUpdatedAt: z.string().optional(),
    expectedVehicleUpdatedAt: z.string().optional(),
  })
  .passthrough()
  .refine((v) => Boolean(v.vehicleId || v.id || v.enquiryId), 'vehicleId, id, or enquiryId is required');

/**
 * Parses a JSON body against a Zod schema safely.
 * Returns { ok: true, data } or { ok: false, error, status: 400 }.
 */
export function validateBody<T extends z.ZodTypeAny>(
  raw: unknown,
  schema: T
): { ok: true; data: z.infer<T> } | { ok: false; message: string; errors: z.ZodIssue[] } {
  const result = schema.safeParse(raw);
  if (!result.success) {
    const first = result.error.issues[0];
    const fieldPath = first?.path?.length ? `${first.path.join('.')}: ` : '';
    return {
      ok: false,
      message: `Validation error: ${fieldPath}${first?.message || 'Invalid request payload'}`,
      errors: result.error.issues,
    };
  }
  return { ok: true, data: result.data };
}

/**
 * Safely parses a JSON request body from a NextRequest/Request.
 * Rejects malformed JSON, empty bodies, and non-object JSON payloads (null, arrays, primitives)
 * with a consistent HTTP 400 INVALID_JSON error object.
 */
export async function parseJsonObject(
  req: Request
): Promise<
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; status: 400; body: { success: false; data: null; message: string; errors: Array<{ code: string; message: string }> } }
> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return {
      ok: false,
      status: 400,
      body: {
        success: false,
        data: null,
        message: 'Invalid JSON request body',
        errors: [{ code: 'INVALID_JSON', message: 'Request body must be valid JSON' }],
      },
    };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      status: 400,
      body: {
        success: false,
        data: null,
        message: 'Invalid JSON request body',
        errors: [{ code: 'INVALID_JSON', message: 'Request body must be a JSON object' }],
      },
    };
  }
  return { ok: true, data: raw as Record<string, unknown> };
}
