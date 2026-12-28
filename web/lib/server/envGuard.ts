/**
 * Environment Safety Guard for Synthetic Test / UAT Automation.
 * Prevents accidental creation of UAT/synthetic records against Production databases or URLs.
 */

export const PRODUCTION_MASTER_DB_ID = '11PvzwwPpFwHlZ-05WmJ4cMLMX3d4UEzhA8Z0Amx3ZM4';
export const PRODUCTION_SCRIPT_ID = '1loTjhVuqP4DFJrChavoZWzfGj57sjZRneDGuzeLMBwo7BItcHV2bcBLs';
export const PRODUCTION_FRONTEND_HOST = 'billingsoft-sage.vercel.app';
export const SYNTHETIC_MARKER_REGEX = /^(UAT[-_]|TEST[-_]|SYNTH[-_]|DEMO[-_]QA)/i;

export class ProductionWriteBlockedError extends Error {
  readonly code = 'PROD_SYNTHETIC_WRITE_BLOCKED';
  constructor(message: string) {
    super(message);
    this.name = 'ProductionWriteBlockedError';
  }
}

export function isSyntheticPayload(input: unknown): boolean {
  if (!input) return false;
  if (typeof input === 'string') return SYNTHETIC_MARKER_REGEX.test(input.trim()) || /\bUAT-(PROD|STG|TEST)-\d{8}\b/i.test(input);
  if (Array.isArray(input)) return input.some(isSyntheticPayload);
  if (typeof input === 'object') {
    for (const val of Object.values(input as Record<string, unknown>)) {
      if (isSyntheticPayload(val)) return true;
    }
  }
  return false;
}

export function assertNotProductionForSyntheticWrite(opts: {
  targetSpreadsheetId?: string;
  targetScriptId?: string;
  targetUrl?: string;
  payload?: unknown;
  explicitAllowProductionSynthetic?: boolean;
}): void {
  if (opts.explicitAllowProductionSynthetic) return;

  const isProdDb = opts.targetSpreadsheetId?.trim() === PRODUCTION_MASTER_DB_ID;
  const isProdScript = opts.targetScriptId?.trim() === PRODUCTION_SCRIPT_ID;
  const isProdHost = Boolean(opts.targetUrl && opts.targetUrl.toLowerCase().includes(PRODUCTION_FRONTEND_HOST));

  if ((isProdDb || isProdScript || isProdHost) && isSyntheticPayload(opts.payload)) {
    throw new ProductionWriteBlockedError(
      'PROD_SYNTHETIC_WRITE_BLOCKED: Refusing to write synthetic UAT/test records to Production.'
    );
  }
}
