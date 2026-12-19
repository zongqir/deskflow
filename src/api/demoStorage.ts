import { createStarterBoard } from "../../shared/starterBoard.js";
import type { Board } from "../../shared/types.js";

const DEMO_STORAGE_KEY = "deskflow_demo_v1:state";
const DEMO_STARTER_ID = "demo-starter";
const DEMO_IDB_NAME = "deskflow_demo_idb_v1";
const DEMO_IDB_STORE = "kv";
const DEMO_IDB_KEY = "workspace";
const MAX_LS_MIRROR_CHARS = 1_500_000;

export interface DemoWorkspaceState {
  activeBoardId: string;
  order: string[];
  boards: Record<string, Board>;
}

let memState: DemoWorkspaceState | null = null;
let idbHydrated = false;
let idbDbPromise: Promise<IDBDatabase | null> | null = null;

function openDemoIdb(): Promise<IDBDatabase | null> {
  if (typeof window === "undefined" || typeof window.indexedDB === "undefined") {
    return Promise.resolve(null);
  }
  if (idbDbPromise) return idbDbPromise;
  idbDbPromise = new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DEMO_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(DEMO_IDB_STORE)) {
          db.createObjectStore(DEMO_IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return idbDbPromise;
}

function normalizeLoadedState(raw: unknown): DemoWorkspaceState | null {
  if (!raw || typeof raw !== "object") return null;
  const parsed = raw as Partial<DemoWorkspaceState>;
  if (!parsed.boards || typeof parsed.boards !== "object") return null;
  const validIds = (Array.isArray(parsed.order) ? parsed.order : Object.keys(parsed.boards)).filter(
    (id) => Boolean(parsed.boards?.[id])
  );
  if (validIds.length === 0) return null;
  const activeBoardId =
    parsed.activeBoardId && parsed.boards[parsed.activeBoardId] ? parsed.activeBoardId : validIds[0];
  return {
    activeBoardId,
    order: validIds,
    boards: parsed.boards as Record<string, Board>,
  };
}

async function readStateFromIdb(): Promise<DemoWorkspaceState | null> {
  const db = await openDemoIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(DEMO_IDB_STORE, "readonly");
      const req = tx.objectStore(DEMO_IDB_STORE).get(DEMO_IDB_KEY);
      req.onsuccess = () => resolve(normalizeLoadedState(req.result));
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function writeStateToIdb(state: DemoWorkspaceState): void {
  void openDemoIdb().then((db) => {
    if (!db) return;
    try {
      const tx = db.transaction(DEMO_IDB_STORE, "readwrite");
      tx.objectStore(DEMO_IDB_STORE).put(state, DEMO_IDB_KEY);
    } catch {
      // Non-fatal; in-memory and localStorage fallback remain valid.
    }
  });
}

function clearStateInIdb(): void {
  void openDemoIdb().then((db) => {
    if (!db) return;
    try {
      const tx = db.transaction(DEMO_IDB_STORE, "readwrite");
      tx.objectStore(DEMO_IDB_STORE).delete(DEMO_IDB_KEY);
    } catch {
      // ignore cleanup error
    }
  });
}

export function makeFreshDemoState(): DemoWorkspaceState {
  const starter = createStarterBoard(DEMO_STARTER_ID);
  return {
    activeBoardId: starter.id,
    order: [starter.id],
    boards: { [starter.id]: starter },
  };
}

export function persistDemoState(state: DemoWorkspaceState): void {
  memState = state;
  writeStateToIdb(state);
  if (typeof window === "undefined") return;
  try {
    const serialized = JSON.stringify(state);
    if (serialized.length <= MAX_LS_MIRROR_CHARS) {
      window.localStorage.setItem(DEMO_STORAGE_KEY, serialized);
    } else {
      window.localStorage.removeItem(DEMO_STORAGE_KEY);
    }
  } catch {
    // Fallback to IndexedDB + in-memory state when localStorage is full or unavailable.
  }
}

export function loadDemoState(): DemoWorkspaceState {
  if (memState) return memState;
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(DEMO_STORAGE_KEY);
      if (raw) {
        const normalized = normalizeLoadedState(JSON.parse(raw));
        if (normalized) {
          memState = normalized;
          return memState;
        }
      }
    } catch {
      // Corrupted demo cache: reset cleanly.
    }
  }
  const fresh = makeFreshDemoState();
  persistDemoState(fresh);
  return fresh;
}

export async function ensureHydratedDemoState(): Promise<DemoWorkspaceState> {
  if (!idbHydrated) {
    idbHydrated = true;
    const fromIdb = await readStateFromIdb();
    if (fromIdb) {
      memState = fromIdb;
      return fromIdb;
    }
  }
  return loadDemoState();
}

export function resetDemoStorage(): DemoWorkspaceState {
  idbHydrated = true;
  clearStateInIdb();
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(DEMO_STORAGE_KEY);
    } catch {
      // ignore storage cleanup failure
    }
  }
  const fresh = makeFreshDemoState();
  persistDemoState(fresh);
  return fresh;
}
