/**
 * IndexedDB Storage Layer for TMS Form Drafts and Pending Upload Blobs.
 * Isolated by userId + formType + entityId. Never stores credentials or tokens.
 */

export const DRAFT_DB_NAME = 'tms_drafts_v1';
export const DRAFT_DB_VERSION = 1;
export const DRAFTS_STORE = 'drafts';
export const FILES_STORE = 'files';

export type DraftSubmissionState =
  | 'editing'
  | 'pending'
  | 'unknown'
  | 'failed'
  | 'conflict';

export interface StoredDraftRecord {
  draftKey: string;
  draftId: string;
  userId: string;
  formType: string;
  entityId: string;
  schemaVersion: number;
  values: Record<string, unknown>;
  extraData?: Record<string, unknown>;
  baseUpdatedAt?: string;
  idempotencyKey: string;
  submissionState: DraftSubmissionState;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export type StoredFileStatus =
  | 'pending'
  | 'uploading'
  | 'uploaded'
  | 'interrupted'
  | 'failed';

export interface StoredDraftFile {
  fileKey: string;
  draftKey: string;
  userId: string;
  fileId: string;
  name: string;
  mimeType: string;
  size: number;
  category?: string;
  expiryDate?: string;
  status: StoredFileStatus;
  blob: Blob;
  idempotencyKey: string;
  errorMessage?: string;
  updatedAt: string;
}

export interface StorageResult<T> {
  ok: boolean;
  data?: T;
  errorCode?: 'STORAGE_UNAVAILABLE' | 'QUOTA_EXCEEDED' | 'STORAGE_ERROR';
  message?: string;
}

function mapStorageError(err: unknown): StorageResult<never> {
  const e = err as { name?: string; message?: string };
  if (e?.name === 'QuotaExceededError') {
    return {
      ok: false,
      errorCode: 'QUOTA_EXCEEDED',
      message: 'Browser storage quota exceeded. Please keep this tab open or re-select large files.',
    };
  }
  return {
    ok: false,
    errorCode: 'STORAGE_ERROR',
    message: e?.message || 'Unable to access local draft storage.',
  };
}

function openDraftDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !window.indexedDB) {
      reject(new Error('IndexedDB is not available in this browser context.'));
      return;
    }
    const req = window.indexedDB.open(DRAFT_DB_NAME, DRAFT_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(DRAFTS_STORE)) {
        const draftStore = db.createObjectStore(DRAFTS_STORE, { keyPath: 'draftKey' });
        draftStore.createIndex('byUserId', 'userId', { unique: false });
      }
      if (!db.objectStoreNames.contains(FILES_STORE)) {
        const fileStore = db.createObjectStore(FILES_STORE, { keyPath: 'fileKey' });
        fileStore.createIndex('byDraftKey', 'draftKey', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open draft IndexedDB'));
  });
}

export async function saveDraftRecord(record: StoredDraftRecord): Promise<StorageResult<StoredDraftRecord>> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return { ok: false, errorCode: 'STORAGE_UNAVAILABLE', message: 'Local draft storage is unavailable.' };
  }
  try {
    const db = await openDraftDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(DRAFTS_STORE, 'readwrite');
      tx.objectStore(DRAFTS_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
    db.close();
    return { ok: true, data: record };
  } catch (err) {
    return mapStorageError(err);
  }
}

export async function getDraftRecord(draftKey: string): Promise<StorageResult<StoredDraftRecord | null>> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return { ok: false, errorCode: 'STORAGE_UNAVAILABLE', message: 'Local draft storage is unavailable.' };
  }
  try {
    const db = await openDraftDb();
    const data = await new Promise<StoredDraftRecord | null>((resolve, reject) => {
      const tx = db.transaction(DRAFTS_STORE, 'readonly');
      const req = tx.objectStore(DRAFTS_STORE).get(draftKey);
      req.onsuccess = () => resolve((req.result as StoredDraftRecord | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return { ok: true, data };
  } catch (err) {
    return mapStorageError(err);
  }
}

export async function deleteDraftRecord(draftKey: string): Promise<StorageResult<void>> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return { ok: true };
  }
  try {
    const db = await openDraftDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([DRAFTS_STORE, FILES_STORE], 'readwrite');
      tx.objectStore(DRAFTS_STORE).delete(draftKey);
      const idx = tx.objectStore(FILES_STORE).index('byDraftKey');
      const cursorReq = idx.openCursor(IDBKeyRange.only(draftKey));
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return { ok: true };
  } catch (err) {
    return mapStorageError(err);
  }
}

export async function saveDraftFile(file: StoredDraftFile): Promise<StorageResult<StoredDraftFile>> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return { ok: false, errorCode: 'STORAGE_UNAVAILABLE', message: 'Local file recovery storage is unavailable.' };
  }
  try {
    const db = await openDraftDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(FILES_STORE, 'readwrite');
      tx.objectStore(FILES_STORE).put(file);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Quota or transaction error'));
    });
    db.close();
    return { ok: true, data: file };
  } catch (err) {
    return mapStorageError(err);
  }
}

export async function listDraftFiles(draftKey: string, userId: string): Promise<StorageResult<StoredDraftFile[]>> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return { ok: false, errorCode: 'STORAGE_UNAVAILABLE', data: [] };
  }
  try {
    const db = await openDraftDb();
    const files = await new Promise<StoredDraftFile[]>((resolve, reject) => {
      const tx = db.transaction(FILES_STORE, 'readonly');
      const idx = tx.objectStore(FILES_STORE).index('byDraftKey');
      const req = idx.getAll(IDBKeyRange.only(draftKey));
      req.onsuccess = () => {
        const rows = (req.result as StoredDraftFile[] | undefined) || [];
        resolve(rows.filter((f) => f.userId === userId));
      };
      req.onerror = () => reject(req.error);
    });
    db.close();
    return { ok: true, data: files };
  } catch (err) {
    return mapStorageError(err);
  }
}

export async function deleteDraftFile(fileKey: string): Promise<StorageResult<void>> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return { ok: true };
  }
  try {
    const db = await openDraftDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(FILES_STORE, 'readwrite');
      tx.objectStore(FILES_STORE).delete(fileKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return { ok: true };
  } catch (err) {
    return mapStorageError(err);
  }
}

/**
 * Conservative cleanup: only removes editing drafts older than maxAgeMs
 * that have no pending/unknown/failed submissions and no attached files.
 */
export async function pruneAbandonedDrafts(maxAgeMs = 7 * 24 * 60 * 60 * 1000): Promise<void> {
  if (typeof window === 'undefined' || !window.indexedDB) return;
  try {
    const db = await openDraftDb();
    const now = Date.now();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([DRAFTS_STORE, FILES_STORE], 'readwrite');
      const draftStore = tx.objectStore(DRAFTS_STORE);
      const fileIdx = tx.objectStore(FILES_STORE).index('byDraftKey');
      const req = draftStore.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        const rec = cursor.value as StoredDraftRecord;
        const age = now - new Date(rec.updatedAt || rec.createdAt || 0).getTime();
        if (rec.submissionState === 'editing' && age > maxAgeMs) {
          const countReq = fileIdx.count(IDBKeyRange.only(rec.draftKey));
          countReq.onsuccess = () => {
            if (countReq.result === 0) {
              draftStore.delete(rec.draftKey);
            }
          };
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Non-fatal cleanup
  }
}
