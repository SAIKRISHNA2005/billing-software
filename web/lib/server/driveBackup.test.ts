import { describe, expect, it } from 'vitest';
import crypto from 'crypto';
import path from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const DriveBackupModule = require(path.resolve(process.cwd(), '../appsscript/DriveBackup.js'));

function makeIter<T>(arr: T[]) {
  let idx = 0;
  return {
    hasNext: () => idx < arr.length,
    next: () => arr[idx++],
  };
}

class FakeFile {
  id: string;
  name: string;
  mimeType: string;
  bytes: Buffer;
  updatedAt: Date;
  trashed = false;
  shouldThrowOnCopy = false;

  constructor(id: string, name: string, mimeType: string, bytes: Buffer) {
    this.id = id;
    this.name = name;
    this.mimeType = mimeType;
    this.bytes = Buffer.from(bytes);
    this.updatedAt = new Date('2026-12-27T10:00:00.000Z');
  }
  getId() { return this.id; }
  getName() { return this.name; }
  getMimeType() { return this.mimeType; }
  getSize() { return this.bytes.length; }
  getLastUpdated() { return this.updatedAt; }
  isTrashed() { return this.trashed; }
  getBlob() { return { getBytes: () => Array.from(this.bytes) }; }
  makeCopy(newName: string, dest: FakeFolder) {
    if (this.shouldThrowOnCopy) throw new Error('PERMISSION_DENIED');
    const copy = new FakeFile(`copy_${dest.registry.nextId++}`, newName, this.mimeType, this.bytes);
    dest.files.push(copy);
    dest.registry.filesById[copy.id] = copy;
    return copy;
  }
}

class FakeFolder {
  id: string;
  name: string;
  files: FakeFile[] = [];
  folders: FakeFolder[] = [];
  registry: { nextId: number; filesById: Record<string, FakeFile>; foldersById: Record<string, FakeFolder> };

  constructor(id: string, name: string, registry: FakeFolder['registry']) {
    this.id = id;
    this.name = name;
    this.registry = registry;
    registry.foldersById[id] = this;
  }
  getId() { return this.id; }
  getName() { return this.name; }
  isTrashed() { return false; }
  getFiles() { return makeIter(this.files); }
  getFolders() { return makeIter(this.folders); }
  createFolder(name: string) {
    const sub = new FakeFolder(`fld_${this.registry.nextId++}`, name, this.registry);
    this.folders.push(sub);
    return sub;
  }
  createFile(name: string, content: string, mimeType: string) {
    const f = new FakeFile(`file_${this.registry.nextId++}`, name, mimeType, Buffer.from(content, 'utf8'));
    this.files.push(f);
    this.registry.filesById[f.id] = f;
    return f;
  }
}

function makeFakeEnv(corruptSecondHash = false) {
  const registry = { nextId: 1, filesById: {} as Record<string, FakeFile>, foldersById: {} as Record<string, FakeFolder> };
  const srcRoot = new FakeFolder('STG_DOCS_ROOT', 'Documents', registry);
  const subVeh = srcRoot.createFolder('TN04AB1234 documents');
  const bkpParent = new FakeFolder('STG_BKP_PARENT', 'DriveBackups', registry);
  const restoreParent = new FakeFolder('STG_RESTORE_PARENT', 'RestoreDrill', registry);

  const pdf = new FakeFile('f_pdf', 'RC.pdf', 'application/pdf', Buffer.from('%PDF-1.4\nRC-CONTENT\n%%EOF'));
  const png = new FakeFile('f_png', 'permit.png', 'image/png', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpg = new FakeFile('f_jpg', 'truck.jpg', 'image/jpeg', Buffer.from([255, 216, 255, 224, 1, 2, 3]));
  const webp = new FakeFile('f_webp', 'badge.webp', 'image/webp', Buffer.from('RIFF....WEBP'));
  const dup = new FakeFile('f_pdf_dup', 'RC.pdf', 'application/pdf', Buffer.from('%PDF-1.4\nRC-SECOND\n%%EOF'));
  const exe = new FakeFile('f_exe', 'bad.exe', 'application/x-msdownload', Buffer.from('MZ'));

  subVeh.files.push(pdf, png, jpg, webp, dup, exe);
  for (const f of subVeh.files) registry.filesById[f.id] = f;

  let hashCalls = 0;
  const sha256Fn = (blob: { getBytes: () => number[] }) => {
    hashCalls++;
    const h = crypto.createHash('sha256').update(Buffer.from(blob.getBytes())).digest('hex');
    if (corruptSecondHash && hashCalls === 2) return '0000000000000000';
    return h;
  };

  return {
    registry,
    srcRoot,
    subVeh,
    bkpParent,
    restoreParent,
    deps: {
      driveApp: {
        getFolderById: (id: string) => {
          const fl = registry.foldersById[id];
          if (!fl) throw new Error('Folder not found: ' + id);
          return fl;
        },
        getFileById: (id: string) => {
          const f = registry.filesById[id];
          if (!f) throw new Error('File not found: ' + id);
          return f;
        },
      },
      sha256Fn,
      nowFn: () => new Date('2026-12-27T12:00:00.000Z'),
    },
  };
}

describe('DriveBackupModule (Binary Google Drive Backup & Isolated Restore)', () => {
  it('backs up PDF, PNG, JPEG, WebP, disambiguates duplicate names, skips unsupported MIME, and verifies SHA-256', () => {
    const { deps, srcRoot, bkpParent } = makeFakeEnv();
    const manifest = DriveBackupModule.runBinaryDriveBackup(
      { sourceRootId: srcRoot.id, targetParentId: bkpParent.id, runningScriptId: '1UUBQRlwODsmvadCu5aEPBtkh_pwHFZlbNOELl-XGdCJDzU2Af8cIEGKM' },
      deps
    );
    expect(manifest.status).toBe('VERIFIED');
    expect(manifest.fileCount).toBe(5);
    expect(manifest.failedCount).toBe(0);
    expect(manifest.skippedCount).toBe(1);
    expect(manifest.files.every((f: { verified: boolean }) => f.verified)).toBe(true);
    expect(manifest.files.map((f: { backupName: string }) => f.backupName)).toContain('RC__dup1.pdf');
    expect(manifest.manifestFileId).toBeTruthy();
    // Source files strictly untouched
    expect(srcRoot.folders[0].files).toHaveLength(6);
  });

  it('restores verified binary backup into an isolated folder and matches SHA-256 hashes', () => {
    const { deps, srcRoot, bkpParent, restoreParent } = makeFakeEnv();
    const manifest = DriveBackupModule.runBinaryDriveBackup(
      { sourceRootId: srcRoot.id, targetParentId: bkpParent.id, runningScriptId: '1UUBQRlwODsmvadCu5aEPBtkh_pwHFZlbNOELl-XGdCJDzU2Af8cIEGKM' },
      deps
    );
    const restore = DriveBackupModule.restoreDriveDocumentsToIsolatedFolder(manifest, restoreParent.id, {}, deps);
    expect(restore.status).toBe('VERIFIED');
    expect(restore.restoredCount).toBe(5);
    expect(restore.failedCount).toBe(0);
    expect(restore.restored.every((r: { verified: boolean }) => r.verified)).toBe(true);
  });

  it('detects SHA-256 mismatch and reports PARTIAL instead of silently marking VERIFIED', () => {
    const { deps, srcRoot, bkpParent } = makeFakeEnv(true);
    const manifest = DriveBackupModule.runBinaryDriveBackup(
      { sourceRootId: srcRoot.id, targetParentId: bkpParent.id, runningScriptId: '1UUBQRlwODsmvadCu5aEPBtkh_pwHFZlbNOELl-XGdCJDzU2Af8cIEGKM' },
      deps
    );
    expect(manifest.status).toBe('PARTIAL');
    expect(manifest.failedCount).toBe(1);
    expect(manifest.failures[0].error).toBe('SHA256_MISMATCH');
  });

  it('isolates permission errors per file without aborting remaining backups', () => {
    const { deps, srcRoot, subVeh, bkpParent } = makeFakeEnv();
    subVeh.files[0].shouldThrowOnCopy = true;
    const manifest = DriveBackupModule.runBinaryDriveBackup(
      { sourceRootId: srcRoot.id, targetParentId: bkpParent.id, runningScriptId: '1UUBQRlwODsmvadCu5aEPBtkh_pwHFZlbNOELl-XGdCJDzU2Af8cIEGKM' },
      deps
    );
    expect(manifest.status).toBe('PARTIAL');
    expect(manifest.failedCount).toBe(1);
    expect(manifest.failures[0].error).toContain('PERMISSION_DENIED');
    expect(manifest.fileCount).toBe(4);
  });

  it('refuses writing backups into Production docs root or restoring over source root', () => {
    const { deps, srcRoot } = makeFakeEnv();
    expect(() =>
      DriveBackupModule.runBinaryDriveBackup(
        { sourceRootId: DriveBackupModule.PRODUCTION_DOCS_ROOT_ID, targetParentId: 'ANY', runningScriptId: '1UUBQRlwODsmvadCu5aEPBtkh_pwHFZlbNOELl-XGdCJDzU2Af8cIEGKM' },
        deps
      )
    ).toThrow(/DRIVE_BACKUP_PROD_BLOCKED/);

    expect(() =>
      DriveBackupModule.restoreDriveDocumentsToIsolatedFolder(
        { schema: DriveBackupModule.MANIFEST_SCHEMA, runId: 'R1', sourceRootId: srcRoot.id, files: [] },
        srcRoot.id,
        {},
        deps
      )
    ).toThrow(/DRIVE_RESTORE_UNSAFE_TARGET/);

    expect(() =>
      DriveBackupModule.restoreDriveDocumentsToIsolatedFolder(
        { schema: DriveBackupModule.MANIFEST_SCHEMA, runId: 'R1', sourceRootId: srcRoot.id, files: [] },
        DriveBackupModule.PRODUCTION_DOCS_ROOT_ID,
        {},
        deps
      )
    ).toThrow(/DRIVE_RESTORE_UNSAFE_TARGET/);
  });

  it('backs up all 9 supported MIME types including zero-byte, larger file, duplicate names, and empty dirs', () => {
    const { deps, srcRoot, bkpParent } = makeFakeEnv();
    const emptySub = srcRoot.createFolder('EmptySub');
    expect(emptySub.getName()).toBe('EmptySub');
    const types: Array<[string, string, string]> = [
      ['doc.pdf', 'application/pdf', '%PDF-1.4 sample'],
      ['img.png', 'image/png', 'PNGDATA'],
      ['img.jpg', 'image/jpeg', 'JPGDATA'],
      ['img.webp', 'image/webp', 'WEBPDATA'],
      ['img.gif', 'image/gif', 'GIF89a'],
      ['note.txt', 'text/plain', 'hello world'],
      ['data.csv', 'text/csv', 'a,b\n1,2'],
      ['sheet.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'XLSXBIN'],
      ['word.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'DOCXBIN'],
      ['zero.txt', 'text/plain', ''],
      ['large.pdf', 'application/pdf', 'L'.repeat(65536)],
    ];
    for (const [name, mime, content] of types) {
      srcRoot.createFile(name, content, mime);
    }
    const manifest = DriveBackupModule.runBinaryDriveBackup(
      { sourceRootId: srcRoot.id, targetParentId: bkpParent.id, runningScriptId: '1UUBQRlwODsmvadCu5aEPBtkh_pwHFZlbNOELl-XGdCJDzU2Af8cIEGKM' },
      deps
    );
    expect(manifest.status).toBe('VERIFIED');
    expect(manifest.failedCount).toBe(0);
    expect(manifest.fileCount).toBeGreaterThanOrEqual(types.length);
    for (const [name] of types) {
      const hit = manifest.files.find((f: any) => f.originalName === name);
      expect(hit).toBeTruthy();
      expect(hit.verified).toBe(true);
      expect(hit.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('skips unsupported MIME types cleanly and flags hash mismatch / SOURCE_MODIFIED_DURING_BACKUP', () => {
    const { deps, srcRoot, bkpParent } = makeFakeEnv();
    srcRoot.createFile('archive.zip', 'PK..', 'application/zip');
    const modFile = srcRoot.createFile('changing.pdf', '%PDF-changing', 'application/pdf');
    let calls = 0;
    modFile.getLastUpdated = () => {
      calls += 1;
      return new Date(calls === 1 ? '2026-12-28T01:00:00Z' : '2026-12-28T01:05:00Z');
    };
    const manifest = DriveBackupModule.runBinaryDriveBackup(
      { sourceRootId: srcRoot.id, targetParentId: bkpParent.id, runningScriptId: '1UUBQRlwODsmvadCu5aEPBtkh_pwHFZlbNOELl-XGdCJDzU2Af8cIEGKM' },
      deps
    );
    expect(manifest.skippedCount).toBe(2); // fixture unsupported file + archive.zip
    expect(manifest.failedCount).toBe(1);
    expect(manifest.failures[0].error).toBe('SOURCE_MODIFIED_DURING_BACKUP');
    expect(manifest.status).toBe('PARTIAL');
  });

  it('installs and deduplicates daily Drive backup trigger at 03:00 IST using existing script.scriptapp scope', () => {
    const triggers: Array<{ fn: string; deleted?: boolean }> = [
      { fn: 'scheduledDriveBackupRunner' },
      { fn: 'scheduledDriveBackupRunner' },
      { fn: 'scheduledBackupRunner' },
    ];
    const fakeScriptApp = {
      getProjectTriggers: () =>
        triggers
          .filter((t) => !t.deleted)
          .map((t) => ({ ref: t, getHandlerFunction: () => t.fn })),
      deleteTrigger: (trig: any) => {
        trig.ref.deleted = true;
      },
      newTrigger: (fn: string) => {
        const builder: any = {
          timeBased: () => builder,
          everyDays: () => builder,
          atHour: () => builder,
          inTimezone: () => builder,
          create: () => {
            triggers.push({ fn });
          },
        };
        return builder;
      },
    };
    const res1 = DriveBackupModule.installDriveBackupTrigger({ scriptApp: fakeScriptApp });
    expect(res1.removedDuplicates).toBe(1);
    expect(res1.triggerCount).toBe(1);
    expect(res1.atHour).toBe(3);
    expect(res1.timezone).toBe('Asia/Kolkata');

    // Second call is idempotent (no duplicate created, existing Sheets trigger untouched)
    const res2 = DriveBackupModule.installDriveBackupTrigger({ scriptApp: fakeScriptApp });
    expect(res2.alreadyExisted).toBe(true);
    expect(res2.created).toBe(false);
    expect(triggers.filter((t) => !t.deleted && t.fn === 'scheduledBackupRunner').length).toBe(1);
    expect(triggers.filter((t) => !t.deleted && t.fn === 'scheduledDriveBackupRunner').length).toBe(1);
  });
});
