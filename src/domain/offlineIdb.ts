import type { Board } from "../../shared/types.js";
import type { DirtyBoardEntry } from "./offlineDirty.js";

const DB_NAME = "deskflow-offline-v1";
const DB_VERSION = 1;
const STORE_BOARDS = "boards";
const STORE_DIRTY = "dirty";

export interface OfflineIdbSnapshot {
  boards: Map<string, Board>;
  dirty: Record<string, DirtyBoardEntry>;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;
let idbBroken = false;

export function isOfflineIdbSupported(): boolean {
  try {
    return typeof indexedDB !== "undefined" && indexedDB !== null;
  } catch {
    return false;
  }
}

export function isIdbUsable(): boolean {
  return isOfflineIdbSupported() && !idbBroken;
}

export function resetIdbUsableForTest(): void {
  idbBroken = false;
}

export function resetOfflineIdbConnectionForTest(): void {
  dbPromise = null;
  idbBroken = false;
}

function openDb(): Promise<IDBDatabase | null> {
  if (!isIdbUsable()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_BOARDS)) {
          db.createObjectStore(STORE_BOARDS, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORE_DIRTY)) {
          db.createObjectStore(STORE_DIRTY, { keyPath: "id" });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        idbBroken = true;
        dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        idbBroken = true;
        dbPromise = null;
        resolve(null);
      };
    } catch {
      idbBroken = true;
      dbPromise = null;
      resolve(null);
    }
  });
  return dbPromise;
}

function readAllStore<T>(db: IDBDatabase, storeName: string): Promise<T[]> {
  return new Promise<T[]>((resolve) => {
    try {
      const tx = db.transaction(storeName, "readonly");
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? (req.result as T[]) : []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

function runWrite(
  storeName: string,
  op: (store: IDBObjectStore) => void
): Promise<boolean> {
  return openDb().then((db) => {
    if (!db) return false;
    return new Promise<boolean>((resolve) => {
      try {
        const tx = db.transaction(storeName, "readwrite");
        op(tx.objectStore(storeName));
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => {
          idbBroken = true;
          resolve(false);
        };
        tx.onabort = () => {
          idbBroken = true;
          resolve(false);
        };
      } catch {
        idbBroken = true;
        resolve(false);
      }
    });
  });
}

export async function loadAllFromOfflineIdb(): Promise<OfflineIdbSnapshot | null> {
  const db = await openDb();
  if (!db) return null;
  const [boardsList, dirtyRows] = await Promise.all([
    readAllStore<Board>(db, STORE_BOARDS),
    readAllStore<{ id: string; entry: DirtyBoardEntry }>(db, STORE_DIRTY),
  ]);
  const boards = new Map<string, Board>();
  for (const b of boardsList) {
    if (b && typeof b.id === "string") boards.set(b.id, b);
  }
  const dirty: Record<string, DirtyBoardEntry> = {};
  for (const row of dirtyRows) {
    if (row && typeof row.id === "string" && row.entry?.board) {
      dirty[row.id] = row.entry;
    }
  }
  return { boards, dirty };
}

/** Fast boot read: fetches at most one target board plus the small dirty store in a single readonly transaction. */
export async function loadBootFromOfflineIdb(
  boardId: string | null
): Promise<{ board: Board | null; dirty: Record<string, DirtyBoardEntry> } | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction([STORE_BOARDS, STORE_DIRTY], "readonly");
      let board: Board | null = null;
      const dirty: Record<string, DirtyBoardEntry> = {};
      if (boardId) {
        const bReq = tx.objectStore(STORE_BOARDS).get(boardId);
        bReq.onsuccess = () => {
          const val = bReq.result as Board | undefined;
          if (val && typeof val.id === "string") board = val;
        };
      }
      const dReq = tx.objectStore(STORE_DIRTY).getAll();
      dReq.onsuccess = () => {
        const rows = Array.isArray(dReq.result) ? (dReq.result as { id: string; entry: DirtyBoardEntry }[]) : [];
        for (const row of rows) {
          if (row && typeof row.id === "string" && row.entry?.board) dirty[row.id] = row.entry;
        }
      };
      tx.oncomplete = () => resolve({ board, dirty });
      tx.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function readOneStore<T>(db: IDBDatabase, storeName: string, key: string): Promise<T | null> {
  return new Promise<T | null>((resolve) => {
    try {
      const tx = db.transaction(storeName, "readonly");
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function idbGetBoard(boardId: string): Promise<Board | null> {
  const db = await openDb();
  if (!db) return null;
  const board = await readOneStore<Board>(db, STORE_BOARDS, boardId);
  return board && typeof board.id === "string" ? board : null;
}

export async function idbGetDirty(boardId: string): Promise<DirtyBoardEntry | null> {
  const db = await openDb();
  if (!db) return null;
  const row = await readOneStore<{ id: string; entry: DirtyBoardEntry }>(db, STORE_DIRTY, boardId);
  return row?.entry?.board ? row.entry : null;
}

export function idbPutBoard(board: Board): Promise<boolean> {
  return runWrite(STORE_BOARDS, (store) => {
    store.put(board);
  });
}

export function idbDeleteBoard(boardId: string): Promise<boolean> {
  return runWrite(STORE_BOARDS, (store) => {
    store.delete(boardId);
  });
}

export function idbPutDirty(boardId: string, entry: DirtyBoardEntry): Promise<boolean> {
  return runWrite(STORE_DIRTY, (store) => {
    store.put({ id: boardId, entry });
  });
}

export function idbDeleteDirty(boardId: string): Promise<boolean> {
  return runWrite(STORE_DIRTY, (store) => {
    store.delete(boardId);
  });
}

export async function idbClearAll(): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([STORE_BOARDS, STORE_DIRTY], "readwrite");
      tx.objectStore(STORE_BOARDS).clear();
      tx.objectStore(STORE_DIRTY).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}
