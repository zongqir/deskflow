import type { Board, BoardSummary } from "../../shared/types.js";
import { idbDeleteDirty, idbPutDirty, isIdbUsable } from "./offlineIdb.js";
import { notifyQuotaWarning, setItemWithQuotaEviction } from "./offlineQuota.js";

export const DIRTY_KEY = "deskflow-offline:dirty";

export interface DirtyBoardEntry {
  board: Board;
  baseRev?: number;
  baseUpdatedAt: string;
  /** Optional clean server snapshot from before offline/concurrent edits for 3-way auto-merge */
  baseBoard?: Board;
  savedAt: number;
  conflictRemote?: Board;
  /** True when registered only as an online write-ahead log before debounce/in-flight PUT */
  onlineWal?: boolean;
}

export interface MarkDirtyOfflineOptions {
  /** Write through memory + IndexedDB only (skips synchronous localStorage DIRTY_KEY serialization for hot edits). */
  idbOnly?: boolean;
  /** True for online write-ahead durability entries (replayed via meta probe to prevent post-keepalive 409). */
  onlineWal?: boolean;
  summary?: BoardSummary;
}

export interface DirtyStoreEnv {
  boardPrefix: string;
  memDirty: Map<string, DirtyBoardEntry>;
  isMemoryMirrorActive: () => boolean;
  getStorage: () => Storage | null;
  getActiveBoardId: () => string | null | undefined;
  saveBoard: (board: Board, opts?: { summary?: BoardSummary; syncLocalStorage?: boolean }) => boolean;
}

export function getDirtyOfflineMapFrom(env: DirtyStoreEnv): Record<string, DirtyBoardEntry> {
  const merged: Record<string, DirtyBoardEntry> = {};
  const st = env.getStorage();
  if (st) {
    try {
      const raw = st.getItem(DIRTY_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, DirtyBoardEntry>;
        if (parsed && typeof parsed === "object") {
          Object.assign(merged, parsed);
        }
      }
    } catch {
      // ignore malformed localStorage dirty map
    }
  }
  if (env.isMemoryMirrorActive()) {
    for (const [id, entry] of env.memDirty) {
      merged[id] = entry;
    }
  }
  return merged;
}

function readLocalStorageDirtyRaw(st: Storage): Record<string, DirtyBoardEntry> | null {
  try {
    const raw = st.getItem(DIRTY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, DirtyBoardEntry>;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function writeQuotaSafeFor(
  env: DirtyStoreEnv,
  st: Storage,
  key: string,
  value: string,
  protectedBoardId?: string,
  suppressWarningIfIdb = false
): boolean {
  const protectedIds = new Set<string>(Object.keys(getDirtyOfflineMapFrom(env)));
  if (protectedBoardId) protectedIds.add(protectedBoardId);
  const activeId = env.getActiveBoardId();
  if (activeId) protectedIds.add(activeId);
  return setItemWithQuotaEviction(st, key, value, env.boardPrefix, protectedIds, suppressWarningIfIdb);
}

export function setDirtyOfflineMapFor(env: DirtyStoreEnv, map: Record<string, DirtyBoardEntry>): boolean {
  const hasIdb = env.isMemoryMirrorActive() && isIdbUsable();
  const st = env.getStorage();
  if (!st) return hasIdb;
  if (Object.keys(map).length === 0) {
    try {
      st.removeItem(DIRTY_KEY);
      return true;
    } catch {
      return false;
    }
  }
  const hasBaseBoards = Object.values(map).some((e) => Boolean(e.baseBoard));
  if (!hasBaseBoards) {
    return writeQuotaSafeFor(env, st, DIRTY_KEY, JSON.stringify(map), undefined, hasIdb);
  }
  try {
    st.setItem(DIRTY_KEY, JSON.stringify(map));
    return true;
  } catch {
    // Strip auxiliary baseBoard snapshots from localStorage so the dirty draft wins quota (IDB keeps full copy).
    const compact: Record<string, DirtyBoardEntry> = {};
    for (const [k, v] of Object.entries(map)) {
      const { baseBoard: _drop, ...rest } = v;
      compact[k] = rest;
    }
    return writeQuotaSafeFor(env, st, DIRTY_KEY, JSON.stringify(compact), undefined, hasIdb);
  }
}

/** Persist an offline/failed board edit while preserving its original server base revision for safe conflict detection */
export function markBoardDirtyWithEnv(
  env: DirtyStoreEnv,
  board: Board,
  baseRev: number | undefined,
  baseUpdatedAt: string,
  baseBoard?: Board,
  opts?: MarkDirtyOfflineOptions
): void {
  const usableIdb = env.isMemoryMirrorActive() && isIdbUsable();
  const idbOnly = usableIdb && Boolean(opts?.idbOnly);
  env.saveBoard(board, { summary: opts?.summary, syncLocalStorage: !idbOnly });
  const map = getDirtyOfflineMapFrom(env);
  const prev = map[board.id];
  const entry: DirtyBoardEntry = {
    board,
    baseRev: prev ? prev.baseRev : baseRev,
    baseUpdatedAt: prev ? prev.baseUpdatedAt : baseUpdatedAt,
    baseBoard: prev ? prev.baseBoard : baseBoard,
    savedAt: Date.now(),
    ...(opts?.onlineWal && (!prev || prev.onlineWal) ? { onlineWal: true } : {}),
  };
  map[board.id] = entry;
  if (usableIdb) {
    env.memDirty.set(board.id, entry);
    void idbPutDirty(board.id, entry).then((ok) => {
      if (!ok) {
        // Fallback synchronously to localStorage if IDB write failed at runtime
        const curMap = getDirtyOfflineMapFrom(env);
        curMap[board.id] = entry;
        const wrote = setDirtyOfflineMapFor(env, curMap);
        if (!wrote) notifyQuotaWarning();
      }
    });
  }
  if (!idbOnly) {
    setDirtyOfflineMapFor(env, map);
  }
}

/** Advance a dirty entry's server baseline after an earlier in-flight save succeeded while newer edits remain pending. */
export function rebaseDirtyBoardBaseWithEnv(
  env: DirtyStoreEnv,
  boardId: string,
  serverBoard: Board
): void {
  const usableIdb = env.isMemoryMirrorActive() && isIdbUsable();
  const map = getDirtyOfflineMapFrom(env);
  const prev = map[boardId];
  if (!prev) return;
  const nextEntry: DirtyBoardEntry = {
    ...prev,
    baseRev: serverBoard.rev,
    baseUpdatedAt: serverBoard.updatedAt,
    baseBoard: serverBoard,
    conflictRemote: undefined,
  };
  map[boardId] = nextEntry;
  if (usableIdb) {
    env.memDirty.set(boardId, nextEntry);
    void idbPutDirty(boardId, nextEntry).then((ok) => {
      if (!ok) {
        const curMap = getDirtyOfflineMapFrom(env);
        curMap[boardId] = nextEntry;
        const wrote = setDirtyOfflineMapFor(env, curMap);
        if (!wrote) notifyQuotaWarning();
      }
    });
    const st = env.getStorage();
    if (st) {
      const lsMap = readLocalStorageDirtyRaw(st);
      if (lsMap && boardId in lsMap) {
        lsMap[boardId] = nextEntry;
        setDirtyOfflineMapFor(env, lsMap);
      }
    }
  } else {
    setDirtyOfflineMapFor(env, map);
  }
}

export function clearBoardDirtyWithEnv(env: DirtyStoreEnv, boardId: string): void {
  env.memDirty.delete(boardId);
  if (isIdbUsable()) void idbDeleteDirty(boardId);
  const map = getDirtyOfflineMapFrom(env);
  if (boardId in map) {
    delete map[boardId];
    setDirtyOfflineMapFor(env, map);
  }
}

/** Preserve an unresolved 409 conflict alongside the user's offline draft so switching boards never silently drops edits */
export function markBoardConflictWithEnv(
  env: DirtyStoreEnv,
  boardId: string,
  remote: Board,
  localBoard?: Board,
  baseBoard?: Board
): void {
  const map = getDirtyOfflineMapFrom(env);
  const prev = map[boardId];
  const draft = localBoard ?? prev?.board;
  if (!draft) return;
  env.saveBoard(draft);
  const entry: DirtyBoardEntry = {
    board: draft,
    baseRev: prev ? prev.baseRev : draft.rev,
    baseUpdatedAt: prev ? prev.baseUpdatedAt : draft.updatedAt,
    baseBoard: prev?.baseBoard ?? baseBoard,
    savedAt: prev ? prev.savedAt : Date.now(),
    conflictRemote: remote,
  };
  map[boardId] = entry;
  if (env.isMemoryMirrorActive() && isIdbUsable()) {
    env.memDirty.set(boardId, entry);
    void idbPutDirty(boardId, entry);
  }
  setDirtyOfflineMapFor(env, map);
}
