import { describe, expect, it } from "vitest";
import { createStarterBoard } from "./fixtures/starterBoard.js";
import {
  clearAllOfflineData,
  clearBoardDirtyOffline,
  computeLocalBoardSummary,
  getAllDirtyOfflineBoards,
  getBoardDirtyEntry,
  getConflictedOfflineBoards,
  getPendingSyncDirtyBoards,
  hydrateOfflineCacheFromIdb,
  loadOfflineBoard,
  loadOfflineSession,
  markBoardConflictOffline,
  markBoardDirtyOffline,
  rebaseDirtyBoardBase,
  resetOfflineMemoryMirrorForTest,
  saveOfflineBoard,
  saveOfflineSession,
} from "../src/domain/offlineCache.js";
import { searchOfflineBoards } from "../src/domain/offlineSearch.js";
import {
  resetIdbUsableForTest,
  resetOfflineIdbConnectionForTest,
} from "../src/domain/offlineIdb.js";
import { ApiError } from "../src/api/client.js";
import { isDeterministicClientError } from "../src/hooks/useBoardSync.js";
import { toggleNodeDoneOffline } from "../src/hooks/boardCrudHelpers.js";

function withMockLocalStorage(fn: () => void): void {
  const store = new Map<string, string>();
  const fakeStorage = {
    get length() {
      return store.size;
    },
    key(i: number) {
      return Array.from(store.keys())[i] ?? null;
    },
    getItem(k: string) {
      return store.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      store.set(k, v);
    },
    removeItem(k: string) {
      store.delete(k);
    },
    clear() {
      store.clear();
    },
  };
  const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
  Object.defineProperty(globalThis, "localStorage", { value: fakeStorage, configurable: true });
  try {
    fn();
  } finally {
    if (prevStorage === undefined) {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    } else {
      Object.defineProperty(globalThis, "localStorage", { value: prevStorage, configurable: true });
    }
  }
}

describe("offline local-first cache, conflict preservation & error classification", () => {
  it("mirrors boards offline, tracks dirty queue with original baseRev, searches locally, and wipes on logout", () => {
    withMockLocalStorage(() => {
      const board = createStarterBoard("offline-1");
      board.rev = 5;
      const summary = computeLocalBoardSummary(board);
      saveOfflineSession({
        authEnabled: true,
        user: { id: "zongqi", label: "主空间" },
        activeBoardId: board.id,
        boards: [summary],
      });
      saveOfflineBoard(board);

      expect(loadOfflineSession()?.user?.id).toBe("zongqi");
      expect(loadOfflineBoard(board.id)?.name).toBe("本周作战桌");

      // Offline edit #1 and #2 must keep the ORIGINAL baseRev=5 for safe server conflict check upon reconnect
      const edited1 = { ...board, name: "地铁修改1", rev: 5 };
      markBoardDirtyOffline(edited1, 5, board.updatedAt);
      const edited2 = { ...edited1, name: "地铁修改2", rev: 6 };
      markBoardDirtyOffline(edited2, 6, "2026-12-17T09:00:00.000Z");

      const dirty = getAllDirtyOfflineBoards();
      expect(dirty).toHaveLength(1);
      expect(dirty[0].baseRev).toBe(5);
      expect(dirty[0].board.name).toBe("地铁修改2");
      expect(loadOfflineBoard(board.id)?.name).toBe("地铁修改2");

      // Offline local search & daily triage still discover nested cards without backend
      const hits = searchOfflineBoards("连接池");
      expect(hits).toHaveLength(1);
      expect(hits[0].path).toEqual(["n-inc"]);
      expect(searchOfflineBoards("").length).toBeGreaterThan(0);

      clearBoardDirtyOffline(board.id);
      expect(getAllDirtyOfflineBoards()).toHaveLength(0);

      // Logout must wipe all cached user data completely
      clearAllOfflineData();
      expect(loadOfflineSession()).toBeNull();
      expect(loadOfflineBoard(board.id)).toBeNull();
    });
  });

  it("preserves non-active board 409 conflicts without blocking other dirty boards", () => {
    withMockLocalStorage(() => {
      const boardA = { ...createStarterBoard("board-a"), name: "盘面A-离线改", rev: 3 };
      const boardB = { ...createStarterBoard("board-b"), name: "盘面B-离线改", rev: 1 };
      const remoteA = { ...createStarterBoard("board-a"), name: "盘面A-远端新版", rev: 4 };

      markBoardDirtyOffline(boardA, 3, boardA.updatedAt);
      markBoardDirtyOffline(boardB, 1, boardB.updatedAt);
      expect(getPendingSyncDirtyBoards()).toHaveLength(2);

      // Board A hits 409 while user is viewing Board B -> Board A is preserved as conflicted, Board B stays pending
      markBoardConflictOffline(boardA.id, remoteA, boardA);
      expect(getPendingSyncDirtyBoards().map((e) => e.board.id)).toEqual(["board-b"]);
      expect(getConflictedOfflineBoards().map((e) => e.board.id)).toEqual(["board-a"]);

      const entryA = getBoardDirtyEntry("board-a");
      expect(entryA?.board.name).toBe("盘面A-离线改");
      expect(entryA?.conflictRemote?.name).toBe("盘面A-远端新版");
      expect(entryA?.baseRev).toBe(3);
      expect(loadOfflineBoard("board-a")?.name).toBe("盘面A-离线改");

      // Clearing after user resolves conflict removes it cleanly
      clearBoardDirtyOffline("board-a");
      expect(getConflictedOfflineBoards()).toHaveLength(0);
    });
  });

  it("classifies deterministic 4xx validation errors separately from transient network/offline errors", () => {
    expect(isDeterministicClientError(new ApiError(400, "Invalid payload"))).toBe(true);
    expect(isDeterministicClientError(new ApiError(413, "Payload too large"))).toBe(true);
    expect(isDeterministicClientError(new ApiError(415, "Unsupported Media Type"))).toBe(true);
    expect(isDeterministicClientError(new ApiError(403, "Forbidden"))).toBe(true);

    // Auth expiry, conflict, rate limit, timeouts, 5xx, and network TypeErrors must NOT be classified as deterministic
    expect(isDeterministicClientError(new ApiError(401, "Unauthorized"))).toBe(false);
    expect(isDeterministicClientError(new ApiError(409, "Conflict"))).toBe(false);
    expect(isDeterministicClientError(new ApiError(429, "Too Many Requests"))).toBe(false);
    expect(isDeterministicClientError(new ApiError(502, "Bad Gateway"))).toBe(false);
    expect(isDeterministicClientError(new TypeError("Failed to fetch"))).toBe(false);
  });

  it("evicts oldest non-dirty cold cached boards on localStorage QuotaExceededError while protecting dirty drafts", () => {
    const store = new Map<string, string>();
    const MAX_KEYS = 4;
    const quotaStorage = {
      get length() {
        return store.size;
      },
      key(i: number) {
        return Array.from(store.keys())[i] ?? null;
      },
      getItem(k: string) {
        return store.get(k) ?? null;
      },
      setItem(k: string, v: string) {
        if (!store.has(k) && store.size >= MAX_KEYS) {
          throw new DOMException("QuotaExceededError", "QuotaExceededError");
        }
        store.set(k, v);
      },
      removeItem(k: string) {
        store.delete(k);
      },
      clear() {
        store.clear();
      },
    };
    const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
    Object.defineProperty(globalThis, "localStorage", { value: quotaStorage, configurable: true });
    try {
      const oldCold = { ...createStarterBoard("cold-old"), updatedAt: "2026-01-01T00:00:00.000Z" };
      const newerCold = { ...createStarterBoard("cold-new"), updatedAt: "2026-06-01T00:00:00.000Z" };
      const dirtyBoard = { ...createStarterBoard("dirty-1"), updatedAt: "2026-02-01T00:00:00.000Z" };
      const activeBoard = { ...createStarterBoard("active-1"), updatedAt: "2026-12-01T00:00:00.000Z" };

      expect(saveOfflineBoard(oldCold)).toBe(true);
      expect(saveOfflineBoard(newerCold)).toBe(true);
      markBoardDirtyOffline(dirtyBoard, 1, dirtyBoard.updatedAt); // occupies board + dirty keys => 4 keys total

      // Writing activeBoard exceeds MAX_KEYS=4 -> must evict oldest cold board ("cold-old"), keeping dirty-1 intact
      expect(saveOfflineBoard(activeBoard)).toBe(true);
      expect(loadOfflineBoard("cold-old")).toBeNull();
      expect(loadOfflineBoard("dirty-1")?.id).toBe("dirty-1");
      expect(loadOfflineBoard("active-1")?.id).toBe("active-1");
    } finally {
      if (prevStorage === undefined) {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      } else {
        Object.defineProperty(globalThis, "localStorage", { value: prevStorage, configurable: true });
      }
    }
  });

  it("persists large boards and dirty baseBoard snapshots durably in IndexedDB even when localStorage is empty or full", async () => {
    const stores = new Map<string, Map<string, unknown>>([
      ["boards", new Map()],
      ["dirty", new Map()],
    ]);
    const fakeIdb = {
      open() {
        const req: Record<string, unknown> = {};
        const db = {
          objectStoreNames: { contains: (n: string) => stores.has(n) },
          createObjectStore: (n: string) => {
            if (!stores.has(n)) stores.set(n, new Map());
          },
          close() {},
          transaction(names: string | string[]) {
            const list = Array.isArray(names) ? names : [names];
            const tx: Record<string, unknown> = {
              objectStore(name: string) {
                const map = stores.get(name)!;
                return {
                  put(val: { id: string }) {
                    map.set(val.id, structuredClone(val));
                  },
                  delete(id: string) {
                    map.delete(id);
                  },
                  clear() {
                    map.clear();
                  },
                  get(key: string) {
                    const gReq: Record<string, unknown> = { result: map.get(key) };
                    queueMicrotask(() => (gReq.onsuccess as (() => void) | undefined)?.());
                    return gReq;
                  },
                  getAll() {
                    const gReq: Record<string, unknown> = { result: Array.from(map.values()) };
                    queueMicrotask(() => (gReq.onsuccess as (() => void) | undefined)?.());
                    return gReq;
                  },
                };
              },
            };
            void list;
            queueMicrotask(() => (tx.oncomplete as (() => void) | undefined)?.());
            return tx;
          },
        };
        req.result = db;
        queueMicrotask(() => (req.onsuccess as (() => void) | undefined)?.());
        return req;
      },
    };
    const prevIdb = (globalThis as { indexedDB?: unknown }).indexedDB;
    Object.defineProperty(globalThis, "indexedDB", { value: fakeIdb, configurable: true });
    resetOfflineIdbConnectionForTest();
    resetOfflineMemoryMirrorForTest();
    try {
      const base = createStarterBoard("idb-board-1");
      base.rev = 4;
      const edited = { ...base, name: "离线 IDB 盘面" };

      expect(saveOfflineBoard(base)).toBe(true);
      markBoardDirtyOffline(edited, 4, base.updatedAt, base);
      await new Promise((r) => setTimeout(r, 15));

      // Simulate cold PWA restart with empty localStorage and cleared memory mirror
      resetOfflineMemoryMirrorForTest();
      await hydrateOfflineCacheFromIdb();

      expect(loadOfflineBoard("idb-board-1")?.name).toBe("离线 IDB 盘面");
      const dirty = getBoardDirtyEntry("idb-board-1");
      expect(dirty?.baseRev).toBe(4);
      expect(dirty?.baseBoard?.name).toBe("本周作战桌");

      clearAllOfflineData();
      await new Promise((r) => setTimeout(r, 15));
      resetOfflineMemoryMirrorForTest();
      await hydrateOfflineCacheFromIdb();
      expect(loadOfflineBoard("idb-board-1")).toBeNull();
    } finally {
      resetOfflineIdbConnectionForTest();
      resetOfflineMemoryMirrorForTest();
      if (prevIdb === undefined) {
        delete (globalThis as { indexedDB?: unknown }).indexedDB;
      } else {
        Object.defineProperty(globalThis, "indexedDB", { value: prevIdb, configurable: true });
      }
    }
  });

  it("refreshes stale memory mirror on cross-tab force hydrate, skips localStorage board writes when IDB is active, rebases dirty base, and wipes draft/clipboard/viewport on logout", async () => {
    const stores = new Map<string, Map<string, unknown>>([
      ["boards", new Map()],
      ["dirty", new Map()],
    ]);
    const fakeIdb = {
      open() {
        const req: Record<string, unknown> = {};
        const db = {
          objectStoreNames: { contains: (n: string) => stores.has(n) },
          createObjectStore: (n: string) => {
            if (!stores.has(n)) stores.set(n, new Map());
          },
          close() {},
          transaction(names: string | string[]) {
            void names;
            const tx: Record<string, unknown> = {
              objectStore(name: string) {
                const map = stores.get(name)!;
                return {
                  put(val: { id: string }) {
                    map.set(val.id, structuredClone(val));
                  },
                  delete(id: string) {
                    map.delete(id);
                  },
                  clear() {
                    map.clear();
                  },
                  get(key: string) {
                    const gReq: Record<string, unknown> = { result: map.get(key) };
                    queueMicrotask(() => (gReq.onsuccess as (() => void) | undefined)?.());
                    return gReq;
                  },
                  getAll() {
                    const gReq: Record<string, unknown> = { result: Array.from(map.values()) };
                    queueMicrotask(() => (gReq.onsuccess as (() => void) | undefined)?.());
                    return gReq;
                  },
                };
              },
            };
            queueMicrotask(() => (tx.oncomplete as (() => void) | undefined)?.());
            return tx;
          },
        };
        req.result = db;
        queueMicrotask(() => (req.onsuccess as (() => void) | undefined)?.());
        return req;
      },
    };
    const prevIdb = (globalThis as { indexedDB?: unknown }).indexedDB;
    Object.defineProperty(globalThis, "indexedDB", { value: fakeIdb, configurable: true });
    resetOfflineIdbConnectionForTest();
    resetOfflineMemoryMirrorForTest();
    const lsStore = new Map<string, string>();
    const prevLs = (globalThis as { localStorage?: unknown }).localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        get length() { return lsStore.size; },
        key: (i: number) => Array.from(lsStore.keys())[i] ?? null,
        getItem: (k: string) => lsStore.get(k) ?? null,
        setItem: (k: string, v: string) => { lsStore.set(k, v); },
        removeItem: (k: string) => { lsStore.delete(k); },
        clear: () => lsStore.clear(),
      },
      configurable: true,
    });
    try {
      const b1 = { ...createStarterBoard("xtab-1"), name: "旧标题", rev: 2 };
      saveOfflineBoard(b1);
      // When IDB is active, default saveOfflineBoard MUST NOT double-write full board JSON into localStorage
      expect(lsStore.has("deskflow-offline:board:xtab-1")).toBe(false);

      // Simulate Tab A writing a newer dirty edit directly into IDB
      const newer = { ...b1, name: "TabA最新改动", rev: 2 };
      stores.get("dirty")!.set("xtab-1", {
        id: "xtab-1",
        entry: { board: newer, baseRev: 2, baseUpdatedAt: b1.updatedAt, savedAt: Date.now() + 10 },
      });
      await hydrateOfflineCacheFromIdb({ force: true, boardId: "xtab-1" });
      expect(loadOfflineBoard("xtab-1")?.name).toBe("TabA最新改动");

      // In-flight PUT #1 succeeds while PUT #2 remains pending -> rebase dirty base without losing draft
      const serverAck = { ...b1, name: "PUT1已落盘", rev: 3, updatedAt: "2026-12-19T01:00:00.000Z" };
      rebaseDirtyBoardBase("xtab-1", serverAck);
      const rebased = getBoardDirtyEntry("xtab-1");
      expect(rebased?.baseRev).toBe(3);
      expect(rebased?.baseBoard?.name).toBe("PUT1已落盘");
      expect(rebased?.board.name).toBe("TabA最新改动");

      // Write-ahead idbOnly dirty edit skips localStorage DIRTY_KEY
      markBoardDirtyOffline(newer, 3, serverAck.updatedAt, serverAck, { idbOnly: true });
      expect(lsStore.has("deskflow-offline:dirty")).toBe(false);

      // Logout must wipe draft, card clipboard, and viewport keys alongside offline cache
      lsStore.set("deskflow-edit-draft:v1", "{}");
      lsStore.set("deskflow-card-clipboard", "{}");
      lsStore.set("deskflow-vp:xtab-1:root", "{}");
      clearAllOfflineData();
      expect(lsStore.has("deskflow-edit-draft:v1")).toBe(false);
      expect(lsStore.has("deskflow-card-clipboard")).toBe(false);
      expect(lsStore.has("deskflow-vp:xtab-1:root")).toBe(false);
    } finally {
      resetOfflineIdbConnectionForTest();
      resetOfflineMemoryMirrorForTest();
      if (prevIdb === undefined) delete (globalThis as { indexedDB?: unknown }).indexedDB;
      else Object.defineProperty(globalThis, "indexedDB", { value: prevIdb, configurable: true });
      if (prevLs === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
      else Object.defineProperty(globalThis, "localStorage", { value: prevLs, configurable: true });
    }
  });

  it("toggles done state offline on any cached non-active board and queues dirty sync", () => {
    withMockLocalStorage(() => {
      const cached = { ...createStarterBoard("bg-board"), rev: 5 };
      const firstNode = cached.root.nodes[0];
      expect(firstNode).toBeTruthy();
      const prevDone = firstNode.done;
      saveOfflineBoard(cached, { syncLocalStorage: true });

      const res = toggleNodeDoneOffline("bg-board", [], firstNode.id, null);
      expect(res).not.toBeNull();
      expect(res?.done).toBe(!prevDone);
      const dirty = getBoardDirtyEntry("bg-board");
      expect(dirty?.baseRev).toBe(5);
      expect(dirty?.board.root.nodes[0].done).toBe(!prevDone);
      clearAllOfflineData();
    });
  });

  it("falls back to localStorage when IndexedDB open fails and preserves summary backlinks", async () => {
    const prevIdb = (globalThis as { indexedDB?: unknown }).indexedDB;
    const prevLs = (globalThis as { localStorage?: unknown }).localStorage;
    const lsStore = new Map<string, string>();
    const fakeLs: Storage = {
      get length() { return lsStore.size; },
      clear: () => lsStore.clear(),
      getItem: (k) => lsStore.get(k) ?? null,
      key: (i) => Array.from(lsStore.keys())[i] ?? null,
      removeItem: (k) => { lsStore.delete(k); },
      setItem: (k, v) => { lsStore.set(k, v); },
    };
    const brokenIdb = {
      open: () => {
        const req: { onerror: (() => void) | null } = { onerror: null };
        queueMicrotask(() => req.onerror?.());
        return req;
      },
    };
    Object.defineProperty(globalThis, "localStorage", { value: fakeLs, configurable: true });
    Object.defineProperty(globalThis, "indexedDB", { value: brokenIdb, configurable: true });
    resetOfflineIdbConnectionForTest();
    resetOfflineMemoryMirrorForTest();
    resetIdbUsableForTest();
    try {
      const b = { ...createStarterBoard("fallback-1"), rev: 2 };
      markBoardDirtyOffline(b, 2, b.updatedAt, b, { idbOnly: true, onlineWal: true });
      await new Promise((r) => setTimeout(r, 20));
      // Must have fallen back to localStorage after IDB open failure
      expect(lsStore.has("deskflow-offline:dirty")).toBe(true);
      const entry = getBoardDirtyEntry("fallback-1");
      expect(entry?.onlineWal).toBe(true);
      expect(entry?.baseRev).toBe(2);

      // Next dirty write with broken IDB writes synchronously to localStorage
      const b2 = { ...b, name: "FallbackUpdated" };
      markBoardDirtyOffline(b2, 2, b.updatedAt, b, { idbOnly: true });
      expect(JSON.parse(lsStore.get("deskflow-offline:dirty")!)["fallback-1"].board.name).toBe("FallbackUpdated");

      // computeLocalBoardSummary preserves backlinkCount/referencedBy & counts done/active/waiting
      const summary = computeLocalBoardSummary(b, new Date(), {
        id: b.id, name: b.name, archived: false, createdAt: b.createdAt, updatedAt: b.updatedAt,
        cardCount: 1, coreCount: 0, fuzzyCount: 0, urgentCount: 0, backlinkCount: 3,
        referencedBy: [{ boardId: "src-1", boardName: "Source", count: 3 }],
      });
      expect(summary.backlinkCount).toBe(3);
      expect(summary.referencedBy).toHaveLength(1);
      expect(typeof summary.doneCount).toBe("number");
      expect(typeof summary.activeCount).toBe("number");
      expect(typeof summary.waitingCount).toBe("number");

      await clearAllOfflineData();
    } finally {
      resetOfflineIdbConnectionForTest();
      resetOfflineMemoryMirrorForTest();
      resetIdbUsableForTest();
      if (prevIdb === undefined) delete (globalThis as { indexedDB?: unknown }).indexedDB;
      else Object.defineProperty(globalThis, "indexedDB", { value: prevIdb, configurable: true });
      if (prevLs === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
      else Object.defineProperty(globalThis, "localStorage", { value: prevLs, configurable: true });
    }
  });
});
