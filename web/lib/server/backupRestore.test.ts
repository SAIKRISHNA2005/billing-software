import { describe, expect, it, vi } from 'vitest';
import path from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const BackupModule = require(path.resolve(process.cwd(), '../appsscript/Backup.js'));

const STAGING_SCRIPT_ID = '1UUBQRlwODsmvadCu5aEPBtkh_pwHFZlbNOELl-XGdCJDzU2Af8cIEGKM';
const PROD_SCRIPT_ID = '1loTjhVuqP4DFJrChavoZWzfGj57sjZRneDGuzeLMBwo7BItcHV2bcBLs';
const PROD_MASTER_ID = '11PvzwwPpFwHlZ-05WmJ4cMLMX3d4UEzhA8Z0Amx3ZM4';
const PROD_FOLDER_ID = '1PWa8XzQMOoEYzsn5yDcMk92rTHSlGvd9';

const STAGING_WBS: Record<string, string> = {
  master: 'STG_MASTER_ID',
  dailyReport: 'STG_DAILY_ID',
  clientReport: 'STG_CLIENT_ID',
  processedBills: 'STG_PROCESSED_ID',
};

class FakeSheet {
  name: string;
  values: unknown[][];
  formulas: string[][];
  formats: string[][];

  constructor(name: string, values: unknown[][] = [], formulas: string[][] = [], formats: string[][] = []) {
    this.name = name;
    this.values = values.map((r) => r.slice());
    this.formulas = values.map((r, ri) => r.map((_, ci) => (formulas[ri] && formulas[ri][ci]) || ''));
    this.formats = values.map((r, ri) => r.map((_, ci) => (formats[ri] && formats[ri][ci]) || 'General'));
  }

  getName() {
    return this.name;
  }
  getLastRow() {
    return this.values.length;
  }
  getLastColumn() {
    return this.values.reduce((max, r) => Math.max(max, r.length), 0);
  }
  clear() {
    this.values = [];
    this.formulas = [];
    this.formats = [];
  }
  getRange(row: number, col: number, numRows = 1, numCols = 1) {
    const r0 = row - 1;
    const c0 = col - 1;
    const ensure = () => {
      while (this.values.length < r0 + numRows) this.values.push([]);
      while (this.formulas.length < r0 + numRows) this.formulas.push([]);
      while (this.formats.length < r0 + numRows) this.formats.push([]);
    };
    return {
      getValues: () =>
        Array.from({ length: numRows }, (_, dr) =>
          Array.from({ length: numCols }, (_, dc) => {
            const rowVals = this.values[r0 + dr];
            return rowVals && c0 + dc < rowVals.length ? rowVals[c0 + dc] : '';
          })
        ),
      getFormulas: () =>
        Array.from({ length: numRows }, (_, dr) =>
          Array.from({ length: numCols }, (_, dc) => {
            const rowForms = this.formulas[r0 + dr];
            return rowForms && c0 + dc < rowForms.length ? rowForms[c0 + dc] : '';
          })
        ),
      getNumberFormats: () =>
        Array.from({ length: numRows }, (_, dr) =>
          Array.from({ length: numCols }, (_, dc) => {
            const rowFmts = this.formats[r0 + dr];
            return rowFmts && c0 + dc < rowFmts.length ? rowFmts[c0 + dc] : 'General';
          })
        ),
      setNumberFormats: (fmts: string[][]) => {
        ensure();
        for (let dr = 0; dr < numRows; dr++) {
          for (let dc = 0; dc < numCols; dc++) {
            this.formats[r0 + dr][c0 + dc] = fmts[dr][dc];
          }
        }
      },
      setValues: (vals: unknown[][]) => {
        ensure();
        for (let dr = 0; dr < numRows; dr++) {
          for (let dc = 0; dc < numCols; dc++) {
            this.values[r0 + dr][c0 + dc] = vals[dr][dc];
          }
        }
      },
      setFormula: (f: string) => {
        ensure();
        this.formulas[r0][c0] = f;
      },
    };
  }
}

class FakeSpreadsheet {
  id: string;
  name: string;
  sheets: FakeSheet[];

  constructor(id: string, name: string, sheets: FakeSheet[] = [new FakeSheet('Sheet1')]) {
    this.id = id;
    this.name = name;
    this.sheets = sheets;
  }
  getId() {
    return this.id;
  }
  getSheets() {
    return this.sheets.slice();
  }
  insertSheet(name: string) {
    const s = new FakeSheet(name);
    this.sheets.push(s);
    return s;
  }
  deleteSheet(sheet: FakeSheet) {
    this.sheets = this.sheets.filter((s) => s !== sheet);
  }
}

function makeBackupEnv(manifestStatus = 'VERIFIED', scriptId = STAGING_SCRIPT_ID) {
  const spreadsheets: Record<string, FakeSpreadsheet> = {};
  const files: Record<string, { id: string; name: string; mime: string; trashed: boolean; content?: string; moveTo: ReturnType<typeof vi.fn>; setTrashed: ReturnType<typeof vi.fn>; getId: () => string; getName: () => string; getMimeType: () => string; isTrashed: () => boolean; getBlob: () => { getDataAsString: () => string } }> = {};
  const propsStore: Record<string, string> = {
    BACKUP_FOLDER_ID: scriptId === PROD_SCRIPT_ID ? PROD_FOLDER_ID : 'STG_BKP_FOLDER',
    SPREADSHEET_ID: scriptId === PROD_SCRIPT_ID ? PROD_MASTER_ID : STAGING_WBS.master,
    DAILY_REPORT_SPREADSHEET_ID: scriptId === PROD_SCRIPT_ID ? '1nNV4hNa6C9AV929jrWP3uT_0wXXH4Cl-ESJ1LpZ6Jio' : STAGING_WBS.dailyReport,
    COMPANY_REPORT_SPREADSHEET_ID: scriptId === PROD_SCRIPT_ID ? '1yTJ8wkzCP0zkYfwtBh0xChEfL7GKk5jOGzl2UmPYYHk' : STAGING_WBS.clientReport,
    PROCESSED_BILLS_SPREADSHEET_ID: scriptId === PROD_SCRIPT_ID ? '1ZhoTFFOARxJiTtnEKyuljFmgTmMWXdxTkVCkuBsH1Ug' : STAGING_WBS.processedBills,
    BACKUP_RETENTION_LIMIT: '30',
    BACKUP_SCHEDULE_HOUR: '2',
  };

  let seq = 1;
  const registerFile = (id: string, name: string, mime: string, content?: string) => {
    const rec = {
      id,
      name,
      mime,
      trashed: false,
      content,
      getId: () => id,
      getName: () => name,
      getMimeType: () => mime,
      isTrashed: () => rec.trashed,
      moveTo: vi.fn(),
      setTrashed: vi.fn((val: boolean) => {
        rec.trashed = val;
      }),
      getBlob: () => ({ getDataAsString: () => content || '' }),
    };
    files[id] = rec;
    return rec;
  };

  // Seed 4 backup workbook copies with headers, numeric amounts, leading-zero strings, formulas, and empty tab
  const backupIds: Record<string, string> = {};
  for (const key of ['master', 'dailyReport', 'clientReport', 'processedBills']) {
    const bid = `BKP_${key}`;
    backupIds[key] = bid;
    spreadsheets[bid] = new FakeSpreadsheet(bid, `Backup ${key}`, [
      new FakeSheet(
        'bills',
        [
          ['id', 'billNumber', 'amount', 'total'],
          ['BIL-1', '001/2026-27', 1500, 1500],
          ['BIL-2', '002/2026-27', 2500, 4000],
        ],
        [
          ['', '', '', ''],
          ['', '', '', '=C2'],
          ['', '', '', '=SUM(C2:C3)'],
        ]
      ),
      new FakeSheet('empty_tab', []),
    ]);
  }

  const manifestObj = {
    schema: BackupModule.MANIFEST_SCHEMA,
    runId: 'BK-TEST-001',
    status: manifestStatus,
    verifiedAt: '2026-12-30T02:31:00.000Z',
    workbooks: {
      master: { backupFileId: backupIds.master },
      dailyReport: { backupFileId: backupIds.dailyReport },
      clientReport: { backupFileId: backupIds.clientReport },
      processedBills: { backupFileId: backupIds.processedBills },
    },
  };
  registerFile('MANIFEST_1', 'TMS_STAGING_MANIFEST_BK-TEST-001.json', 'application/json', JSON.stringify(manifestObj));

  const folder = {
    getFiles: () => {
      const list = Object.values(files);
      let idx = 0;
      return { hasNext: () => idx < list.length, next: () => list[idx++] };
    },
  };

  const deps = {
    scriptId,
    propertiesService: {
      getScriptProperties: () => ({
        getProperty: (k: string) => propsStore[k] ?? null,
        setProperty: (k: string, v: string) => {
          propsStore[k] = v;
        },
        deleteProperty: (k: string) => {
          delete propsStore[k];
        },
      }),
    },
    driveApp: {
      getFolderById: () => folder,
      getFileById: (id: string) => {
        if (!files[id]) throw new Error(`File not found: ${id}`);
        return files[id];
      },
    },
    spreadsheetApp: {
      create: (name: string) => {
        const id = `TMP_RESTORE_${seq++}`;
        const ss = new FakeSpreadsheet(id, name);
        spreadsheets[id] = ss;
        registerFile(id, name, 'application/vnd.google-apps.spreadsheet');
        return ss;
      },
      openById: (id: string) => {
        if (!spreadsheets[id]) throw new Error(`Spreadsheet not found: ${id}`);
        return spreadsheets[id];
      },
    },
    sheetRepo: {
      insertRow: vi.fn(),
    },
    nowFn: () => new Date('2026-12-30T09:00:00.000Z'),
  };

  return { deps, spreadsheets, files, propsStore };
}

describe('BackupModule — Isolated 4-Workbook Restore Contract & Verification', () => {
  it('restores all 4 verified workbooks into disposable targets preserving order, values, formulas, string formats, and cleans up', () => {
    const { deps, spreadsheets, files, propsStore } = makeBackupEnv('VERIFIED');
    const result = BackupModule.restoreFourWorkbooksToIsolatedTargets(
      {
        runId: 'BK-TEST-001',
        createDisposableTargets: true,
        cleanupTargets: true,
        initiatedBy: 'vitest',
      },
      deps
    );

    expect(result.success).toBe(true);
    expect(result.cleanedUp).toBe(true);
    expect(propsStore.BACKUP_ACTIVE_RESTORE_RUN_ID).toBeUndefined();

    for (const key of ['master', 'dailyReport', 'clientReport', 'processedBills']) {
      const entry = result.results[key];
      expect(entry.verified).toBe(true);
      expect(entry.sheetCount).toBe(2);
      const restoredSs = spreadsheets[entry.targetId];
      expect(restoredSs.getSheets().map((s) => s.getName())).toEqual(['bills', 'empty_tab']);
      const billsSheet = restoredSs.getSheets()[0];
      expect(billsSheet.values[1][1]).toBe('001/2026-27');
      expect(billsSheet.formats[1][1]).toBe('@');
      expect(billsSheet.formulas[2][3]).toBe('=SUM(C2:C3)');
      expect(billsSheet.values[2][3]).toBe(4000);
      expect(files[entry.targetId].trashed).toBe(true);
    }
  });

  it('refuses restore when running under Production script identity', () => {
    const { deps } = makeBackupEnv('VERIFIED', PROD_SCRIPT_ID);
    expect(() =>
      BackupModule.restoreFourWorkbooksToIsolatedTargets({ runId: 'BK-TEST-001', createDisposableTargets: true }, deps)
    ).toThrow(/BACKUP_RESTORE_DISABLED_IN_PRODUCTION/);
  });

  it('refuses restore targeting Production workbook IDs or active Staging workbook IDs', () => {
    const { deps } = makeBackupEnv('VERIFIED');
    expect(() =>
      BackupModule.restoreFourWorkbooksToIsolatedTargets(
        {
          runId: 'BK-TEST-001',
          targetWorkbookIds: { ...STAGING_WBS, master: PROD_MASTER_ID },
        },
        deps
      )
    ).toThrow(/BACKUP_DISABLED_FOR_THIS_PROJECT/);

    expect(() =>
      BackupModule.restoreFourWorkbooksToIsolatedTargets(
        {
          runId: 'BK-TEST-001',
          targetWorkbookIds: { ...STAGING_WBS },
        },
        deps
      )
    ).toThrow(/SAFETY VIOLATION: Cannot overwrite active staging workbook/);
  });

  it('rejects unverified backup manifests and missing runId', () => {
    const { deps } = makeBackupEnv('PARTIAL');
    expect(() =>
      BackupModule.restoreFourWorkbooksToIsolatedTargets({ createDisposableTargets: true }, deps)
    ).toThrow(/runId is required/);
    expect(() =>
      BackupModule.restoreFourWorkbooksToIsolatedTargets(
        { runId: 'BK-TEST-001', createDisposableTargets: true },
        deps
      )
    ).toThrow(/Cannot restore unverified backup run/);
  });

  it('verifyWorkbookCopy catches sheet count, name, dimension, value, and formula mismatches', () => {
    const src = new FakeSpreadsheet('s', 'src', [
      new FakeSheet('bills', [['id', 'amt'], ['BIL-1', 100]], [['', ''], ['', '=50+50']]),
    ]);
    const match = new FakeSpreadsheet('m', 'match', [
      new FakeSheet('bills', [['id', 'amt'], ['BIL-1', 100]], [['', ''], ['', '=50+50']]),
    ]);
    expect(BackupModule.verifyWorkbookCopy(src, match).verified).toBe(true);

    const wrongCount = new FakeSpreadsheet('wc', 'wc', [new FakeSheet('a'), new FakeSheet('b')]);
    expect(BackupModule.verifyWorkbookCopy(src, wrongCount).error).toMatch(/Sheet count mismatch/);

    const wrongName = new FakeSpreadsheet('wn', 'wn', [new FakeSheet('invoices', [['id', 'amt'], ['BIL-1', 100]])]);
    expect(BackupModule.verifyWorkbookCopy(src, wrongName).error).toMatch(/Sheet name mismatch/);

    const wrongDim = new FakeSpreadsheet('wd', 'wd', [new FakeSheet('bills', [['id']])]);
    expect(BackupModule.verifyWorkbookCopy(src, wrongDim).error).toMatch(/Dimension mismatch/);

    const wrongVal = new FakeSpreadsheet('wv', 'wv', [
      new FakeSheet('bills', [['id', 'amt'], ['BIL-1', 999]], [['', ''], ['', '=50+50']]),
    ]);
    expect(BackupModule.verifyWorkbookCopy(src, wrongVal).error).toMatch(/Value mismatch/);

    const wrongForm = new FakeSpreadsheet('wf', 'wf', [
      new FakeSheet('bills', [['id', 'amt'], ['BIL-1', 100]], [['', ''], ['', '=100']]),
    ]);
    expect(BackupModule.verifyWorkbookCopy(src, wrongForm).error).toMatch(/Formula mismatch/);
  });
});
