'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import type { FormInstance } from 'antd';
import { useAuth } from '@/lib/auth/AuthContext';
import {
  buildDraftKey,
  deserializeDraftValue,
  DRAFT_SCHEMA_VERSION,
  hasNonEmptyDraftValues,
  serializeDraftValue,
  validateStoredDraftRecord,
} from '@/lib/drafts/draftManager';
import {
  deleteDraftRecord,
  getDraftRecord,
  pruneAbandonedDrafts,
  saveDraftRecord,
  type DraftSubmissionState,
  type StoredDraftRecord,
} from '@/lib/drafts/draftStorage';
import { createIdempotencyKey, isUncertainNetworkError } from '@/lib/utils/idempotency';

export type DraftUiStatus =
  | 'idle'
  | 'unsaved'
  | 'saving'
  | 'saved'
  | 'recovered'
  | 'offline'
  | 'reconnected'
  | 'submitting'
  | 'unknown'
  | 'succeeded'
  | 'failed'
  | 'conflict'
  | 'storageError';

export interface UseAutoSaveDraftOptions {
  formType: string;
  entityId?: string | null;
  form?: FormInstance;
  baseUpdatedAt?: string | null;
  extraData?: Record<string, unknown>;
  enabled?: boolean;
  debounceMs?: number;
  onRestoreExtra?: (extraData: Record<string, unknown>) => void;
}

export function useAutoSaveDraft({
  formType,
  entityId = null,
  form,
  baseUpdatedAt = null,
  extraData,
  enabled = true,
  debounceMs = 600,
  onRestoreExtra,
}: UseAutoSaveDraftOptions) {
  const { user } = useAuth();
  const userId = user?.id || user?.email || '';
  const draftKey = userId ? buildDraftKey(userId, formType, entityId) : '';

  const [status, setStatus] = useState<DraftUiStatus>('idle');
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [recoverableDraft, setRecoverableDraft] = useState<StoredDraftRecord | null>(null);
  const [hasServerConflict, setHasServerConflict] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => createIdempotencyKey(formType));

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedAtRef = useRef<string | null>(null);
  const activeKeyRef = useRef<string>(idempotencyKey);
  const submittingRef = useRef<boolean>(false);
  const createdAtRef = useRef<string>(new Date().toISOString());
  const extraDataRef = useRef<Record<string, unknown> | undefined>(extraData);
  const recoverableDraftRef = useRef<StoredDraftRecord | null>(recoverableDraft);
  const dirtyRef = useRef<boolean>(false);
  const hasPendingTimerRef = useRef<boolean>(false);
  const tabIdRef = useRef<string>(createIdempotencyKey('tab'));
  const revisionRef = useRef<number>(0);
  const initialLoadDoneRef = useRef<boolean>(false);
  const persistNowRef = useRef<(overrideValues?: Record<string, unknown>, submissionState?: DraftSubmissionState, lastError?: string) => Promise<void>>(async () => {});
  const channelRef = useRef<BroadcastChannel | null>(null);

  useEffect(() => {
    activeKeyRef.current = idempotencyKey;
  }, [idempotencyKey]);

  useEffect(() => {
    extraDataRef.current = extraData;
  }, [extraData]);

  useEffect(() => {
    recoverableDraftRef.current = recoverableDraft;
  }, [recoverableDraft]);

  // Network online / offline awareness (auto-flush dirty changes on reconnect)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let active = true;
    if (!navigator.onLine) {
      queueMicrotask(() => {
        if (!active) return;
        setStatus('offline');
        setStatusMessage('Connection lost. Your draft is safe on this device.');
      });
    }
    const handleOffline = () => {
      setStatus('offline');
      setStatusMessage('Connection lost. Your draft is safe on this device.');
    };
    const handleOnline = () => {
      if (dirtyRef.current || hasPendingTimerRef.current) {
        persistNowRef.current(undefined, 'editing');
      } else {
        setStatus('reconnected');
        setStatusMessage('Connection restored. You can continue.');
      }
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      active = false;
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  // Multi-tab conflict detection via BroadcastChannel
  useEffect(() => {
    if (typeof window === 'undefined' || !enabled || !draftKey || typeof BroadcastChannel === 'undefined') {
      return;
    }
    const ch = new BroadcastChannel('tms_drafts_sync');
    channelRef.current = ch;
    ch.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as { draftKey?: string; senderTab?: string; type?: string; updatedAt?: string };
      if (!msg || msg.draftKey !== draftKey || msg.senderTab === tabIdRef.current) return;
      if (msg.type === 'saved') {
        if (!lastSavedAtRef.current || (msg.updatedAt && msg.updatedAt > lastSavedAtRef.current)) {
          setHasServerConflict(true);
          setStatus('conflict');
          setStatusMessage('This draft was updated in another browser tab. Review before saving.');
        }
      } else if (msg.type === 'cleared') {
        setRecoverableDraft(null);
      }
    };
    return () => {
      ch.close();
      channelRef.current = null;
    };
  }, [enabled, draftKey]);

  // Load and validate any existing draft for this exact user + formType + entityId
  useEffect(() => {
    let cancelled = false;
    if (!enabled || !draftKey) return;

    pruneAbandonedDrafts().catch(() => {});

    getDraftRecord(draftKey).then((res) => {
      if (cancelled) return;
      if (!res.ok) {
        setStatus('storageError');
        setStatusMessage(res.message || 'Local draft storage is unavailable.');
        return;
      }
      if (!res.data) {
        initialLoadDoneRef.current = true;
        recoverableDraftRef.current = null;
        setRecoverableDraft(null);
        setHasServerConflict(false);
        return;
      }
      const existing = validateStoredDraftRecord<StoredDraftRecord>(res.data, userId, formType);
      if (!existing) {
        // Corrupted or incompatible stored draft: quarantine/clear safely instead of crashing
        deleteDraftRecord(draftKey).catch(() => {});
        initialLoadDoneRef.current = true;
        recoverableDraftRef.current = null;
        setRecoverableDraft(null);
        setStatus('storageError');
        setStatusMessage('An outdated or corrupted local draft was safely ignored.');
        return;
      }
      if (existing.idempotencyKey) {
        setIdempotencyKey(existing.idempotencyKey);
        activeKeyRef.current = existing.idempotencyKey;
      }
      createdAtRef.current = existing.createdAt || createdAtRef.current;
      lastSavedAtRef.current = existing.updatedAt || null;

      // Detect stale edit conflict if server record updatedAt changed
      if (entityId && baseUpdatedAt && existing.baseUpdatedAt && existing.baseUpdatedAt !== baseUpdatedAt) {
        setHasServerConflict(true);
        setStatus('conflict');
        setStatusMessage('This record was modified elsewhere. Review the latest version before saving.');
      }
      initialLoadDoneRef.current = true;
      recoverableDraftRef.current = existing;
      setRecoverableDraft(existing);
    });

    return () => {
      cancelled = true;
    };
  }, [draftKey, userId, formType, entityId, baseUpdatedAt, enabled]);

  const persistNow = useCallback(
    async (
      overrideValues?: Record<string, unknown>,
      submissionState: DraftSubmissionState = 'editing',
      lastError?: string
    ) => {
      if (!enabled || !draftKey || !userId) return;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      hasPendingTimerRef.current = false;

      // Never overwrite an uncertain/pending submission draft with an ordinary editing autosave
      let currentRecoverable = recoverableDraftRef.current;
      if (submissionState === 'editing' && !initialLoadDoneRef.current) {
        const probe = await getDraftRecord(draftKey);
        if (probe.ok && probe.data) {
          const valid = validateStoredDraftRecord<StoredDraftRecord>(probe.data, userId, formType);
          if (valid) {
            recoverableDraftRef.current = valid;
            currentRecoverable = valid;
          }
        }
      }
      if (
        submissionState === 'editing' &&
        currentRecoverable &&
        (currentRecoverable.submissionState === 'pending' || currentRecoverable.submissionState === 'unknown')
      ) {
        return;
      }

      const myRevision = ++revisionRef.current;
      const rawValues = overrideValues ?? (form ? (form.getFieldsValue(true) as Record<string, unknown>) : {});
      const serializedValues = (serializeDraftValue(rawValues) || {}) as Record<string, unknown>;
      const latestExtra = extraDataRef.current;
      const serializedExtra = latestExtra
        ? ((serializeDraftValue(latestExtra) || {}) as Record<string, unknown>)
        : undefined;

      if (
        submissionState === 'editing' &&
        !hasNonEmptyDraftValues(serializedValues) &&
        (!serializedExtra || !hasNonEmptyDraftValues(serializedExtra))
      ) {
        dirtyRef.current = false;
        return;
      }

      if (typeof navigator !== 'undefined' && navigator.onLine && submissionState === 'editing') {
        setStatus('saving');
      }
      const nowIso = new Date().toISOString();
      const record: StoredDraftRecord = {
        draftKey,
        draftId: currentRecoverable?.draftId || activeKeyRef.current,
        userId,
        formType,
        entityId: entityId || 'new',
        schemaVersion: DRAFT_SCHEMA_VERSION,
        values: serializedValues,
        extraData: serializedExtra,
        baseUpdatedAt: baseUpdatedAt || currentRecoverable?.baseUpdatedAt || undefined,
        idempotencyKey: activeKeyRef.current,
        submissionState,
        lastError,
        createdAt: createdAtRef.current,
        updatedAt: nowIso,
      };

      const res = await saveDraftRecord(record);
      // Ignore stale completion if a newer edit has already started persisting
      if (myRevision < revisionRef.current) return;

      if (!res.ok) {
        setStatus('storageError');
        setStatusMessage(res.message || 'Unable to save draft locally.');
        return;
      }
      dirtyRef.current = false;
      lastSavedAtRef.current = nowIso;
      channelRef.current?.postMessage({
        draftKey,
        senderTab: tabIdRef.current,
        type: 'saved',
        updatedAt: nowIso,
      });

      if (submissionState === 'unknown') {
        setStatus('unknown');
        setStatusMessage('The submission status is uncertain. Retrying will reuse your safe idempotency key.');
      } else if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setStatus('offline');
        setStatusMessage('Connection lost. Your draft is saved on this device.');
      } else if (submissionState === 'editing') {
        setStatus('saved');
        setStatusMessage('Draft saved on this device.');
      }
    },
    [enabled, draftKey, userId, form, formType, entityId, baseUpdatedAt]
  );

  useEffect(() => {
    persistNowRef.current = persistNow;
  }, [persistNow]);

  const scheduleSave = useCallback(
    (overrideValues?: Record<string, unknown>) => {
      if (!enabled || !draftKey) return;
      dirtyRef.current = true;
      hasPendingTimerRef.current = true;
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setStatus('offline');
        setStatusMessage('Offline — saving changes locally...');
      } else {
        setStatus('unsaved');
        setStatusMessage('Unsaved changes');
      }
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        persistNowRef.current(overrideValues, 'editing');
      }, debounceMs);
    },
    [enabled, draftKey, debounceMs]
  );

  // Flush pending debounced edits on tab hide, pagehide, or unmount so rapid edits are never lost
  useEffect(() => {
    if (typeof window === 'undefined' || !enabled || !draftKey) return;
    const flushIfPending = () => {
      if (dirtyRef.current || hasPendingTimerRef.current) {
        if (timerRef.current) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        void persistNowRef.current(undefined, 'editing');
      }
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') flushIfPending();
    };
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current || hasPendingTimerRef.current || submittingRef.current) {
        flushIfPending();
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('pagehide', flushIfPending);
    window.addEventListener('beforeunload', handleBeforeUnload);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('pagehide', flushIfPending);
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibility);
      flushIfPending();
    };
  }, [enabled, draftKey]);

  const resumeDraft = useCallback(() => {
    if (!recoverableDraft || recoverableDraft.userId !== userId) return;
    if (form && recoverableDraft.values) {
      const hydrated = deserializeDraftValue(recoverableDraft.values) as Record<string, unknown>;
      form.setFieldsValue(hydrated);
    }
    if (onRestoreExtra && recoverableDraft.extraData) {
      const hydratedExtra = deserializeDraftValue(recoverableDraft.extraData) as Record<string, unknown>;
      onRestoreExtra(hydratedExtra);
    }
    if (recoverableDraft.idempotencyKey) {
      setIdempotencyKey(recoverableDraft.idempotencyKey);
      activeKeyRef.current = recoverableDraft.idempotencyKey;
    }
    setRecoverableDraft(null);
    setStatus('recovered');
    setStatusMessage('Draft recovered.');
  }, [recoverableDraft, userId, form, onRestoreExtra]);

  const discardDraft = useCallback(async () => {
    if (!draftKey) return;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    dirtyRef.current = false;
    hasPendingTimerRef.current = false;
    await deleteDraftRecord(draftKey);
    channelRef.current?.postMessage({
      draftKey,
      senderTab: tabIdRef.current,
      type: 'cleared',
    });
    const freshKey = createIdempotencyKey(formType);
    setIdempotencyKey(freshKey);
    activeKeyRef.current = freshKey;
    setRecoverableDraft(null);
    setHasServerConflict(false);
    setStatus('idle');
    setStatusMessage('');
  }, [draftKey, formType]);

  const beginSubmission = useCallback(async (): Promise<string | null> => {
    if (submittingRef.current) return null;
    submittingRef.current = true;
    setStatus('submitting');
    setStatusMessage('Submitting safely...');
    await persistNowRef.current(undefined, 'pending');
    return activeKeyRef.current;
  }, []);

  const markSubmissionSuccess = useCallback(async () => {
    submittingRef.current = false;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    dirtyRef.current = false;
    hasPendingTimerRef.current = false;
    if (draftKey) {
      await deleteDraftRecord(draftKey);
      channelRef.current?.postMessage({
        draftKey,
        senderTab: tabIdRef.current,
        type: 'cleared',
      });
    }
    const freshKey = createIdempotencyKey(formType);
    setIdempotencyKey(freshKey);
    activeKeyRef.current = freshKey;
    setRecoverableDraft(null);
    setHasServerConflict(false);
    setStatus('succeeded');
    setStatusMessage('');
  }, [draftKey, formType]);

  const markSubmissionFailure = useCallback(
    async (err: unknown) => {
      submittingRef.current = false;
      const uncertain = isUncertainNetworkError(err);
      const errMsg =
        err instanceof Error ? err.message : 'Submission did not complete. Your draft is preserved.';
      await persistNow(undefined, uncertain ? 'unknown' : 'failed', errMsg);
      setStatus(uncertain ? 'unknown' : 'failed');
      setStatusMessage(
        uncertain
          ? 'The submission status is uncertain. Your draft is safe; Retry will reuse the same idempotency key.'
          : errMsg
      );
    },
    [persistNow]
  );

  const rotateIdempotencyKey = useCallback(() => {
    const freshKey = createIdempotencyKey(formType);
    setIdempotencyKey(freshKey);
    activeKeyRef.current = freshKey;
    return freshKey;
  }, [formType]);

  return {
    draftKey,
    userId,
    status,
    statusMessage,
    recoverableDraft,
    hasServerConflict,
    idempotencyKey,
    scheduleSave,
    persistNow,
    resumeDraft,
    discardDraft,
    beginSubmission,
    markSubmissionSuccess,
    markSubmissionFailure,
    rotateIdempotencyKey,
  };
}
