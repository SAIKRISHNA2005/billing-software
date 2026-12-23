import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { StoredDraftRecord } from '@/lib/drafts/draftStorage';

let mockUser: { id: string; email: string } | null = { id: 'USR-1', email: 'user1@tms.local' };
const store = new Map<string, StoredDraftRecord>();
let mockStorageFail = false;

vi.mock('@/lib/auth/AuthContext', () => ({
  useAuth: () => ({ user: mockUser }),
}));

vi.mock('@/lib/drafts/draftStorage', () => ({
  saveDraftRecord: vi.fn(async (rec: StoredDraftRecord) => {
    if (mockStorageFail) {
      return { ok: false, errorCode: 'QUOTA_EXCEEDED', message: 'Quota exceeded' };
    }
    store.set(rec.draftKey, rec);
    return { ok: true, data: rec };
  }),
  getDraftRecord: vi.fn(async (key: string) => {
    if (mockStorageFail) {
      return { ok: false, errorCode: 'STORAGE_ERROR', message: 'Storage unavailable' };
    }
    return { ok: true, data: store.get(key) ?? null };
  }),
  deleteDraftRecord: vi.fn(async (key: string) => {
    store.delete(key);
    return { ok: true };
  }),
  pruneAbandonedDrafts: vi.fn(async () => {}),
}));

class FakeBroadcastChannel {
  static instances: FakeBroadcastChannel[] = [];
  name: string;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  constructor(name: string) {
    this.name = name;
    FakeBroadcastChannel.instances.push(this);
  }
  postMessage(data: unknown) {
    for (const inst of FakeBroadcastChannel.instances) {
      if (inst !== this && inst.name === this.name && inst.onmessage) {
        inst.onmessage({ data } as MessageEvent);
      }
    }
  }
  close() {
    FakeBroadcastChannel.instances = FakeBroadcastChannel.instances.filter((i) => i !== this);
  }
}

import { useAutoSaveDraft } from './useAutoSaveDraft';

function createFakeForm(initial: Record<string, unknown> = {}) {
  let vals = { ...initial };
  return {
    getFieldsValue: () => ({ ...vals }),
    setFieldsValue: (patch: Record<string, unknown>) => {
      vals = { ...vals, ...patch };
    },
    __set: (patch: Record<string, unknown>) => {
      vals = { ...vals, ...patch };
    },
  } as any;
}

describe('useAutoSaveDraft lifecycle & recovery', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    store.clear();
    mockStorageFail = false;
    mockUser = { id: 'USR-1', email: 'user1@tms.local' };
    FakeBroadcastChannel.instances = [];
    (globalThis as any).BroadcastChannel = FakeBroadcastChannel;
    Object.defineProperty(window.navigator, 'onLine', { value: true, configurable: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('transitions unsaved -> saved on debounce and persists latest rapid edits', async () => {
    const form = createFakeForm({ bookingNumber: 'BK-1' });
    const { result } = renderHook(() =>
      useAutoSaveDraft({ formType: 'enquiry', form, debounceMs: 500, extraData: { currentStep: 2 } })
    );

    act(() => {
      form.__set({ bookingNumber: 'BK-12' });
      result.current.scheduleSave();
      form.__set({ bookingNumber: 'BK-123' });
      result.current.scheduleSave();
    });
    expect(result.current.status).toBe('unsaved');

    await act(async () => {
      vi.advanceTimersByTime(500);
      await Promise.resolve();
    });

    expect(result.current.status).toBe('saved');
    const saved = store.get(result.current.draftKey);
    expect(saved?.values.bookingNumber).toBe('BK-123');
    expect(saved?.extraData?.currentStep).toBe(2);
  });

  it('flushes pending debounced edits on pagehide before refresh/close', async () => {
    const form = createFakeForm({ bookingNumber: 'FLUSH-99' });
    const { result } = renderHook(() => useAutoSaveDraft({ formType: 'enquiry', form, debounceMs: 5000 }));

    act(() => {
      result.current.scheduleSave();
    });
    expect(store.size).toBe(0);

    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
      await Promise.resolve();
    });
    expect(store.get(result.current.draftKey)?.values.bookingNumber).toBe('FLUSH-99');
  });

  it('quarantines corrupted stored drafts safely instead of crashing', async () => {
    store.set('usr-1::enquiry::new', { broken: true } as any);
    const { result } = renderHook(() => useAutoSaveDraft({ formType: 'enquiry' }));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.recoverableDraft).toBeNull();
    expect(result.current.status).toBe('storageError');
    expect(store.has('usr-1::enquiry::new')).toBe(false);
  });

  it('isolates drafts between different signed-in users', async () => {
    store.set('usr-1::enquiry::new', {
      draftKey: 'usr-1::enquiry::new',
      draftId: 'd1',
      userId: 'USR-1',
      formType: 'enquiry',
      entityId: 'new',
      schemaVersion: 1,
      values: { bookingNumber: 'USER1-SECRET' },
      idempotencyKey: 'enquiry_u1_123456',
      submissionState: 'editing',
      createdAt: '2026-12-23T10:00:00.000Z',
      updatedAt: '2026-12-23T10:01:00.000Z',
    });

    mockUser = { id: 'USR-2', email: 'user2@tms.local' };
    const { result } = renderHook(() => useAutoSaveDraft({ formType: 'enquiry' }));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.recoverableDraft).toBeNull();
  });

  it('detects offline state and flushes dirty changes automatically on reconnect', async () => {
    const form = createFakeForm({ bookingNumber: 'OFFLINE-1' });
    const { result } = renderHook(() => useAutoSaveDraft({ formType: 'enquiry', form, debounceMs: 5000 }));

    act(() => {
      Object.defineProperty(window.navigator, 'onLine', { value: false, configurable: true });
      window.dispatchEvent(new Event('offline'));
      result.current.scheduleSave();
    });
    expect(result.current.status).toBe('offline');

    await act(async () => {
      Object.defineProperty(window.navigator, 'onLine', { value: true, configurable: true });
      window.dispatchEvent(new Event('online'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(store.get(result.current.draftKey)?.values.bookingNumber).toBe('OFFLINE-1');
    expect(result.current.status).toBe('saved');
  });

  it('flags multi-tab conflicts when another tab saves the same draftKey', async () => {
    const formA = createFakeForm({ bookingNumber: 'TAB-A' });
    const formB = createFakeForm({ bookingNumber: 'TAB-B' });
    const hookA = renderHook(() => useAutoSaveDraft({ formType: 'enquiry', form: formA, debounceMs: 50 }));
    const hookB = renderHook(() => useAutoSaveDraft({ formType: 'enquiry', form: formB, debounceMs: 50 }));

    await act(async () => {
      await hookA.result.current.persistNow({ bookingNumber: 'TAB-A-NEW' }, 'editing');
      await Promise.resolve();
    });

    expect(hookB.result.current.hasServerConflict).toBe(true);
    expect(hookB.result.current.status).toBe('conflict');
  });

  it('prevents double-submit, preserves idempotencyKey on lost response, blocks editing overwrite, and clears on success', async () => {
    const form = createFakeForm({ bookingNumber: 'IDEMP-1' });
    const { result } = renderHook(() => useAutoSaveDraft({ formType: 'enquiry', form }));

    let key1: string | null = null;
    let key2: string | null = null;
    await act(async () => {
      key1 = await result.current.beginSubmission();
      key2 = await result.current.beginSubmission();
    });
    expect(key1).toBeTruthy();
    expect(key2).toBeNull(); // duplicate click blocked

    await act(async () => {
      await result.current.markSubmissionFailure({ code: 'ECONNABORTED', message: 'timeout' });
    });
    expect(result.current.status).toBe('unknown');
    expect(store.get(result.current.draftKey)?.submissionState).toBe('unknown');
    expect(store.get(result.current.draftKey)?.idempotencyKey).toBe(key1);

    // Retry reuses exact same idempotencyKey
    let retryKey: string | null = null;
    await act(async () => {
      retryKey = await result.current.beginSubmission();
    });
    expect(retryKey).toBe(key1);

    // Success clears draft and rotates key
    await act(async () => {
      await result.current.markSubmissionSuccess();
    });
    expect(result.current.status).toBe('succeeded');
    expect(store.has(result.current.draftKey)).toBe(false);
    expect(result.current.idempotencyKey).not.toBe(key1);
  });

  it('does not overwrite an existing unknown-submission draft during ordinary editing autosave', async () => {
    store.set('usr-1::enquiry::new', {
      draftKey: 'usr-1::enquiry::new',
      draftId: 'd-unk',
      userId: 'USR-1',
      formType: 'enquiry',
      entityId: 'new',
      schemaVersion: 1,
      values: { bookingNumber: 'PENDING-TX' },
      idempotencyKey: 'enquiry_safe_key_99',
      submissionState: 'unknown',
      createdAt: '2026-12-23T10:00:00.000Z',
      updatedAt: '2026-12-23T10:01:00.000Z',
    });

    const form = createFakeForm({ bookingNumber: 'STALE-OVERWRITE' });
    const { result } = renderHook(() => useAutoSaveDraft({ formType: 'enquiry', form }));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await result.current.persistNow({ bookingNumber: 'STALE-OVERWRITE' }, 'editing');
    });

    expect(store.get('usr-1::enquiry::new')?.submissionState).toBe('unknown');
    expect(store.get('usr-1::enquiry::new')?.values.bookingNumber).toBe('PENDING-TX');
  });
});
