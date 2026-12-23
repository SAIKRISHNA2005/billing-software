import dayjs from 'dayjs';

export const DRAFT_SCHEMA_VERSION = 1;

const SENSITIVE_KEYS = new Set([
  'password',
  'currentPassword',
  'newPassword',
  'confirmPassword',
  'secret',
  'token',
  'sessionToken',
  'cookie',
  'apiKey',
  'sharedSecret',
]);

interface SerializedDate {
  __tmsDate: true;
  iso: string;
}

function isSerializedDate(val: unknown): val is SerializedDate {
  return (
    Boolean(val) &&
    typeof val === 'object' &&
    (val as Record<string, unknown>).__tmsDate === true &&
    typeof (val as Record<string, unknown>).iso === 'string'
  );
}

export function buildDraftKey(userId: string, formType: string, entityId?: string | null): string {
  const safeUser = String(userId || 'anonymous').trim().toLowerCase();
  const safeForm = String(formType || 'form').trim();
  const safeEntity = entityId ? String(entityId).trim() : 'new';
  return `${safeUser}::${safeForm}::${safeEntity}`;
}

export function serializeDraftValue(val: unknown): unknown {
  if (val === null || val === undefined) return val;
  if (dayjs.isDayjs(val)) {
    return val.isValid() ? { __tmsDate: true, iso: val.toISOString() } : null;
  }
  if (val instanceof Date) {
    return isNaN(val.getTime()) ? null : { __tmsDate: true, iso: val.toISOString() };
  }
  if (Array.isArray(val)) {
    return val.map((item) => serializeDraftValue(item));
  }
  if (typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(k)) continue;
      if (typeof v === 'function') continue;
      // Skip raw File/Blob objects inside form fields (handled by FILES_STORE)
      if (typeof Blob !== 'undefined' && v instanceof Blob) continue;
      out[k] = serializeDraftValue(v);
    }
    return out;
  }
  return val;
}

export function deserializeDraftValue(val: unknown): unknown {
  if (val === null || val === undefined) return val;
  if (isSerializedDate(val)) {
    const parsed = dayjs(val.iso);
    return parsed.isValid() ? parsed : undefined;
  }
  if (Array.isArray(val)) {
    return val.map((item) => deserializeDraftValue(item));
  }
  if (typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(k)) continue;
      out[k] = deserializeDraftValue(v);
    }
    return out;
  }
  return val;
}

export function hasNonEmptyDraftValues(values: Record<string, unknown>): boolean {
  return Object.values(values).some((v) => {
    if (v === undefined || v === null || v === '') return false;
    if (Array.isArray(v)) return v.length > 0;
    if (typeof v === 'number') return v !== 0;
    if (typeof v === 'boolean') return true;
    return true;
  });
}

const VALID_SUBMISSION_STATES = new Set(['editing', 'pending', 'unknown', 'failed', 'conflict']);

/**
 * Validates a raw record read from IndexedDB before exposing it to recovery UI.
 * Returns null if the record is corrupted, incompatible, or missing required fields.
 */
export function validateStoredDraftRecord<T extends Record<string, any>>(
  raw: unknown,
  expectedUserId?: string,
  expectedFormType?: string
): T | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.draftKey !== 'string' || !rec.draftKey) return null;
  if (typeof rec.userId !== 'string' || !rec.userId) return null;
  if (typeof rec.formType !== 'string' || !rec.formType) return null;
  if (expectedUserId && rec.userId !== expectedUserId) return null;
  if (expectedFormType && rec.formType !== expectedFormType) return null;
  if (typeof rec.schemaVersion !== 'number' || rec.schemaVersion > DRAFT_SCHEMA_VERSION || rec.schemaVersion < 1) {
    return null;
  }
  if (!rec.values || typeof rec.values !== 'object' || Array.isArray(rec.values)) return null;
  if (rec.extraData !== undefined && (rec.extraData === null || typeof rec.extraData !== 'object' || Array.isArray(rec.extraData))) {
    return null;
  }
  if (typeof rec.submissionState !== 'string' || !VALID_SUBMISSION_STATES.has(rec.submissionState)) {
    return null;
  }
  if (typeof rec.updatedAt !== 'string' || isNaN(new Date(rec.updatedAt).getTime())) {
    return null;
  }
  return rec as T;
}
