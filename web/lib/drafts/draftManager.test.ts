import { describe, it, expect } from 'vitest';
import dayjs from 'dayjs';
import {
  buildDraftKey,
  deserializeDraftValue,
  DRAFT_SCHEMA_VERSION,
  hasNonEmptyDraftValues,
  serializeDraftValue,
  validateStoredDraftRecord,
} from './draftManager';
import { createIdempotencyKey, isUncertainNetworkError } from '../utils/idempotency';

describe('Idempotency & Draft Manager', () => {
  it('generates valid idempotency keys matching backend regex', () => {
    const k1 = createIdempotencyKey('enquiry');
    const k2 = createIdempotencyKey('enquiry');
    expect(k1).not.toBe(k2);
    expect(k1.length).toBeGreaterThanOrEqual(8);
    expect(k1.length).toBeLessThanOrEqual(128);
    expect(/^[A-Za-z0-9:_\-\.]+$/.test(k1)).toBe(true);
  });

  it('detects uncertain network/timeout/5xx errors for safe key reuse', () => {
    expect(isUncertainNetworkError({ code: 'ECONNABORTED' })).toBe(true);
    expect(isUncertainNetworkError({ code: 'ERR_NETWORK' })).toBe(true);
    expect(isUncertainNetworkError({ response: { status: 504 } })).toBe(true);
    expect(isUncertainNetworkError({ response: { status: 400 } })).toBe(false);
    expect(isUncertainNetworkError({ response: { status: 409 } })).toBe(false);
  });

  it('isolates draft keys by userId, formType, and entityId', () => {
    const userA = buildDraftKey('userA@tms.local', 'enquiry', null);
    const userB = buildDraftKey('userB@tms.local', 'enquiry', null);
    const editA = buildDraftKey('userA@tms.local', 'enquiry', 'ENQ-101');
    expect(userA).not.toBe(userB);
    expect(userA).not.toBe(editA);
  });

  it('strips sensitive credentials and round-trips dayjs dates cleanly', () => {
    const now = dayjs('2026-12-03T10:30:00.000Z');
    const raw = {
      companyId: 'CMP-1',
      date: now,
      password: 'secret-password',
      sessionToken: 'tok-123',
      customCharges: [{ name: 'Toll', amount: 250 }],
    };
    const serialized = serializeDraftValue(raw) as Record<string, unknown>;
    expect(serialized.password).toBeUndefined();
    expect(serialized.sessionToken).toBeUndefined();
    expect(hasNonEmptyDraftValues(serialized)).toBe(true);

    const restored = deserializeDraftValue(serialized) as Record<string, unknown>;
    expect(dayjs.isDayjs(restored.date)).toBe(true);
    expect((restored.date as dayjs.Dayjs).toISOString()).toBe('2026-12-03T10:30:00.000Z');
    expect(restored.customCharges).toEqual([{ name: 'Toll', amount: 250 }]);
  });

  it('rejects corrupted, incompatible, or wrong-user stored draft records', () => {
    const valid = {
      draftKey: 'u1::enquiry::new',
      draftId: 'd1',
      userId: 'u1',
      formType: 'enquiry',
      entityId: 'new',
      schemaVersion: DRAFT_SCHEMA_VERSION,
      values: { bookingNumber: 'BK-1' },
      extraData: { currentStep: 2 },
      idempotencyKey: 'enquiry_abc_12345',
      submissionState: 'editing',
      createdAt: '2026-12-23T12:00:00.000Z',
      updatedAt: '2026-12-23T12:01:00.000Z',
    };
    expect(validateStoredDraftRecord(valid, 'u1', 'enquiry')).toEqual(valid);
    expect(validateStoredDraftRecord(valid, 'u2', 'enquiry')).toBeNull();
    expect(validateStoredDraftRecord(valid, 'u1', 'billing')).toBeNull();
    expect(validateStoredDraftRecord(null, 'u1', 'enquiry')).toBeNull();
    expect(validateStoredDraftRecord('corrupt-string', 'u1', 'enquiry')).toBeNull();
    expect(validateStoredDraftRecord({ ...valid, schemaVersion: DRAFT_SCHEMA_VERSION + 1 }, 'u1', 'enquiry')).toBeNull();
    expect(validateStoredDraftRecord({ ...valid, values: 'not-an-object' }, 'u1', 'enquiry')).toBeNull();
    expect(validateStoredDraftRecord({ ...valid, updatedAt: 'invalid-date' }, 'u1', 'enquiry')).toBeNull();
    expect(validateStoredDraftRecord({ ...valid, submissionState: 'bogus' }, 'u1', 'enquiry')).toBeNull();
  });
});
