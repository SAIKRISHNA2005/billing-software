/**
 * Sanitizes enquiry update payloads against `SHEET_SCHEMAS.enquiries` in Apps Script
 * (`appsscript/Setup.js`) and extracts linked movement gate fields so `/edit`
 * and API updates never trigger `Unexpected field(s)` schema validation errors.
 */

export const ENQUIRY_UPDATABLE_SCHEMA_FIELDS = new Set<string>([
  'date',
  'companyId',
  'clientId',
  'loadingType',
  'vehicleId',
  'driverId',
  'containerId',
  'sealNumber',
  'stage',
  'vendorId',
  'freightAmount',
  'dieselAmount',
  'advanceAmount',
  'extraAdvance',
  'haltingDays',
  'haltingAmount',
  'bonus',
  'bookingNumber',
  'bookingDate',
  'containerSize',
  'noOfContainers',
  'weight',
  'clientAddress',
  'comments',
  'otherCharges',
  'shipmentDate',
  'containerFrom',
  'containerTo',
  'invoiceNumber',
  'invoiceDate',
  'truckCount20',
  'truckCount40',
  'billId',
  'completedAt',
  'active',
  'remarks',
  'status',
  'movement',
  'vehicleNumber',
  'driverName',
  'driverPhone',
  'companyInTime',
  'companyOutTime',
  'printInTime',
  'printOutTime',
  'portInTime',
  'portOutTime',
  'movementStatus',
  'containerNumber',
  'containerType',
  'enquiryId',
  'shippingStatus',
  'paidStatus',
  'numCustomCharges',
  'customCharges',
  'amountPaid',
  'amountReceived',
  'containers',
  'expectedUpdatedAt',
]);

export const MOVEMENT_SYNC_FIELDS = [
  'companyInTime',
  'companyOutTime',
  'printInTime',
  'printOutTime',
  'portInTime',
  'portOutTime',
  'movementStatus',
  'shippingStatus',
] as const;

/**
 * Promotes UI `billAmount` to canonical `freightAmount` when `freightAmount`
 * was left blank or zero while a positive `billAmount` was entered.
 */
export function syncBillingRateToFreight<T extends Record<string, unknown>>(payload: T): T {
  const billAmt = Number(payload.billAmount);
  const freightRaw = payload.freightAmount;
  const hasFreight =
    freightRaw !== undefined &&
    freightRaw !== null &&
    freightRaw !== '' &&
    Number(freightRaw) !== 0;

  if (!hasFreight && !Number.isNaN(billAmt) && billAmt > 0) {
    (payload as Record<string, unknown>).freightAmount = billAmt;
  }
  return payload;
}

export interface SanitizedEnquiryPatchResult {
  patch: Record<string, unknown>;
  movementPatch: Record<string, unknown>;
  movementUpdatedAt?: string;
}

/**
 * Separates valid `enquiries` sheet fields from UI-only/hydrated properties
 * (such as `billAmount`, `paymentType`, `paymentDate`, `vendorDriverName`,
 * `clientAdd1..3`, `clientPan`, `clientGstin`, `companyName`, etc.) and collects
 * movement gate fields for companion `MOV-*` synchronization.
 */
export function sanitizeEnquiryUpdatePatch(
  rawInput: Record<string, unknown>,
  topLevelExpectedUpdatedAt?: unknown
): SanitizedEnquiryPatchResult {
  const working = syncBillingRateToFreight({ ...rawInput });

  if (
    working.expectedUpdatedAt === undefined &&
    typeof topLevelExpectedUpdatedAt === 'string' &&
    topLevelExpectedUpdatedAt
  ) {
    working.expectedUpdatedAt = topLevelExpectedUpdatedAt;
  }

  const patch: Record<string, unknown> = {};
  const movementPatch: Record<string, unknown> = {};

  for (const key of Object.keys(working)) {
    const val = working[key];
    if (val === undefined) continue;
    if (ENQUIRY_UPDATABLE_SCHEMA_FIELDS.has(key)) {
      patch[key] = val;
    }
  }

  for (const field of MOVEMENT_SYNC_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(patch, field) && patch[field] !== undefined) {
      movementPatch[field] = patch[field];
    }
  }

  const movementUpdatedAt =
    typeof working.movementUpdatedAt === 'string' && working.movementUpdatedAt.trim()
      ? working.movementUpdatedAt.trim()
      : undefined;

  return { patch, movementPatch, movementUpdatedAt };
}
