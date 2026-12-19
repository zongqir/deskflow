import type { Board, BoardSummary, CanvasLayer } from "../../shared/types.js";
import type { AuthUserInfo } from "../../shared/contracts.js";
import { isDeadlineUrgent } from "../../shared/deadline.js";
import { migrateBoardToV2 } from "./layerGeometry.js";
import {
  idbClearAll,
  idbDeleteBoard,
  idbDeleteDirty,
  idbGetBoard,
  idbGetDirty,
  idbPutBoard,
  idbPutDirty,
  isOfflineIdbSupported,
  loadAllFromOfflineIdb,
  loadBootFromOfflineIdb,
} from "./offlineIdb.js";
import {
  notifyQuotaWarning,
  OFFLINE_QUOTA_WARNING_EVENT,
  setItemWithQuotaEviction,
} from "./offlineQuota.js";

const META_KEY = "deskflow-offline:meta";
const DIRTY_KEY = "deskflow-offline:dirty";
const BOARD_PREFIX = "deskflow-offline:board:";
const LOGOUT_EXTRA_KEYS = ["deskflow-edit-draft:v1", "deskflow-card-clipboard"];
const VIEWPORT_KEY_PREFIX = "deskflow-vp:";

export { OFFLINE_QUOTA_WARNING_EVENT };

// Write-through in-memory mirror backed durably by IndexedDB in browser environments.
const MAX_MEM_BOARDS = 12;
const memBoards = new Map<string, Board>();
const memDirty = new Map<string, DirtyBoardEntry>();
let idbMirrorEnabled = false;
function putMemBoard(id: string, board: Board): void {
  memBoards.delete(id);
  memBoards.set(id, board);
  if (memBoards.size <= MAX_MEM_BOARDS) return;
  for (const k of memBoards.keys()) {
    if (memBoards.size <= MAX_MEM_BOARDS) break;
    if (!memDirty.has(k)) memBoards.delete(k);
  }
}

function isMemoryMirrorActive(): boolean {
  return idbMirrorEnabled || isOfflineIdbSupported();
}

export function resetOfflineMemoryMirrorForTest(): void {
  memBoards.clear();
  memDirty.clear();
  idbMirrorEnabled = false;
}

export interface HydrateOfflineOptions {
  force?: boolean;
  boardId?: string;
  bootBoardId?: string | null;
}

/**
 * Hydrate the in-memory offline mirror from IndexedDB at app boot (or per-board
 * force refresh on cross-tab BroadcastChannel `board_dirty` notifications).
 */
export async function hydrateOfflineCacheFromIdb(opts?: HydrateOfflineOptions): Promise<void> {
  if (!isOfflineIdbSupported()) return;
  const force = Boolean(opts?.force);
  if (opts && opts.bootBoardId !== undefined) {
    const snap = await loadBootFromOfflineIdb(opts.bootBoardId);
    if (!snap) return;
    idbMirrorEnabled = true;
    if (snap.board && (force || !memBoards.has(snap.board.id))) putMemBoard(snap.board.id, snap.board);
    for (const [id, entry] of Object.entries(snap.dirty)) {
      const cur = memDirty.get(id);
      if (force || !cur || entry.savedAt >= cur.savedAt) memDirty.set(id, entry);
    }
    return;
  }
  if (opts?.boardId) {
    const id = opts.boardId;
    const [board, dirty] = await Promise.all([idbGetBoard(id), idbGetDirty(id)]);
    idbMirrorEnabled = true;
    if (board && (force || !memBoards.has(id))) putMemBoard(id, board);
    if (dirty) {
      const cur = memDirty.get(id);
      if (force || !cur || dirty.savedAt >= cur.savedAt) memDirty.set(id, dirty);
    } else if (force) {
      memDirty.delete(id);
    }
    return;
  }
  const snap = await loadAllFromOfflineIdb();
  if (!snap) return;
  idbMirrorEnabled = true;
  if (force) { memBoards.clear(); memDirty.clear(); }
  for (const [id, b] of snap.boards) if (force || !memBoards.has(id)) putMemBoard(id, b);
  for (const [id, entry] of Object.entries(snap.dirty)) {
    const cur = memDirty.get(id);
    if (force || !cur || entry.savedAt >= cur.savedAt) memDirty.set(id, entry);
  }
}

function writeQuotaSafe(
  st: Storage,
  key: string,
  value: string,
  protectedBoardId?: string,
  suppressWarningIfIdb = false
): boolean {
  const protectedIds = new Set<string>(Object.keys(getDirtyOfflineMap()));
  if (protectedBoardId) protectedIds.add(protectedBoardId);
  const meta = loadOfflineSession();
  if (meta?.activeBoardId) protectedIds.add(meta.activeBoardId);
  return setItemWithQuotaEviction(st, key, value, BOARD_PREFIX, protectedIds, suppressWarningIfIdb);
}

export interface OfflineSessionMeta {
  authEnabled: boolean;
  user: AuthUserInfo | null;
  activeBoardId: string | null;
  boards: BoardSummary[];
  boardRevs?: Record<string, number>;
  cachedAt: number;
}

export interface DirtyBoardEntry {
  board: Board;
  baseRev?: number;
  baseUpdatedAt: string;
  /** Optional clean server snapshot from before offline/concurrent edits for 3-way auto-merge */
  baseBoard?: Board;
  savedAt: number;
  conflictRemote?: Board;
}

function getStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function computeLocalBoardSummary(board: Board, now = new Date()): BoardSummary {
  let cardCount = 0;
  let coreCount = 0;
  let fuzzyCount = 0;
  let urgentCount = 0;
  const walk = (layer: CanvasLayer) => {
    for (const n of layer.nodes) {
      if (!n.done) {
        cardCount += 1;
        if (n.weight === 1) coreCount += 1;
        if (n.flow === "fuzzy") fuzzyCount += 1;
        if (isDeadlineUrgent(n.deadline, now)) urgentCount += 1;
      }
      if (n.children && n.children.nodes.length > 0) walk(n.children);
    }
  };
  walk(board.root);
  return {
    id: board.id,
    name: board.name,
    archived: board.archived,
    createdAt: board.createdAt,
    updatedAt: board.updatedAt,
    cardCount,
    coreCount,
    fuzzyCount,
    urgentCount,
  };
}

export function saveOfflineSession(meta: Omit<OfflineSessionMeta, "cachedAt">): void {
  const st = getStorage();
  if (!st) return;
  try {
    const prevRevs = meta.boardRevs ?? loadOfflineSession()?.boardRevs;
    const payload: OfflineSessionMeta = { ...meta, ...(prevRevs ? { boardRevs: prevRevs } : {}), cachedAt: Date.now() };
    st.setItem(META_KEY, JSON.stringify(payload));
  } catch { /* ignore storage quota restrictions */ }
}

export function loadOfflineSession(): OfflineSessionMeta | null {
  const st = getStorage();
  if (!st) return null;
  try {
    const raw = st.getItem(META_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OfflineSessionMeta>;
    if (!Array.isArray(parsed.boards)) return null;
    const boardRevs = parsed.boardRevs && typeof parsed.boardRevs === "object" ? parsed.boardRevs : undefined;
    return {
      authEnabled: Boolean(parsed.authEnabled), user: parsed.user ?? null, activeBoardId: parsed.activeBoardId ?? null,
      boards: parsed.boards, ...(boardRevs ? { boardRevs } : {}),
      cachedAt: typeof parsed.cachedAt === "number" ? parsed.cachedAt : Date.now(),
    };
  } catch { return null; }
}

export interface SaveOfflineBoardOptions {
  summary?: BoardSummary;
  syncLocalStorage?: boolean;
}

export function saveOfflineBoard(board: Board, opts?: SaveOfflineBoardOptions): boolean {
  const hasIdb = isMemoryMirrorActive();
  if (hasIdb) {
    putMemBoard(board.id, board);
    void idbPutBoard(board).then((ok) => {
      if (!ok) notifyQuotaWarning();
    });
  }
  let savedLocal = false;
  if (!hasIdb || opts?.syncLocalStorage === true) {
    const st = getStorage();
    if (st) {
      savedLocal = writeQuotaSafe(
        st,
        `${BOARD_PREFIX}${board.id}`,
        JSON.stringify(board),
        board.id,
        hasIdb
      );
    }
  }
  if (!savedLocal && !hasIdb) return false;
  try {
    const meta = loadOfflineSession();
    if (meta) {
      const summary = opts?.summary ?? computeLocalBoardSummary(board);
      const exists = meta.boards.some((b) => b.id === summary.id);
      const nextBoards = exists
        ? meta.boards.map((b) => (b.id === summary.id ? summary : b))
        : [summary, ...meta.boards];
      const nextRevs = typeof board.rev === "number" ? { ...(meta.boardRevs ?? {}), [board.id]: board.rev } : meta.boardRevs;
      saveOfflineSession({
        ...meta,
        activeBoardId: board.archived ? meta.activeBoardId : board.id,
        boards: nextBoards,
        ...(nextRevs ? { boardRevs: nextRevs } : {}),
      });
    }
  } catch {
    // ignore non-critical summary cache update failures
  }
  return true;
}

export function loadOfflineBoard(boardId: string): Board | null {
  // Prefer un-synced dirty copy if present so offline edits survive PWA restarts
  const dirty = getDirtyOfflineMap()[boardId];
  if (dirty?.board) return migrateBoardToV2(dirty.board);
  if (isMemoryMirrorActive()) {
    const mem = memBoards.get(boardId);
    if (mem) return migrateBoardToV2(mem);
  }
  const st = getStorage();
  if (!st) return null;
  try {
    const raw = st.getItem(`${BOARD_PREFIX}${boardId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Board;
    if (isMemoryMirrorActive()) putMemBoard(boardId, parsed);
    return migrateBoardToV2(parsed);
  } catch {
    return null;
  }
}

export function removeOfflineBoard(boardId: string): void {
  memBoards.delete(boardId);
  if (isOfflineIdbSupported()) void idbDeleteBoard(boardId);
  const st = getStorage();
  if (!st) {
    clearBoardDirtyOffline(boardId);
    return;
  }
  try {
    st.removeItem(`${BOARD_PREFIX}${boardId}`);
    clearBoardDirtyOffline(boardId);
  } catch {
    // ignore
  }
}

function getDirtyOfflineMap(): Record<string, DirtyBoardEntry> {
  const merged: Record<string, DirtyBoardEntry> = {};
  const st = getStorage();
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
  if (isMemoryMirrorActive()) {
    for (const [id, entry] of memDirty) {
      merged[id] = entry;
    }
  }
  return merged;
}

function setDirtyOfflineMap(map: Record<string, DirtyBoardEntry>): boolean {
  const hasIdb = isMemoryMirrorActive();
  const st = getStorage();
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
    return writeQuotaSafe(st, DIRTY_KEY, JSON.stringify(map), undefined, hasIdb);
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
    return writeQuotaSafe(st, DIRTY_KEY, JSON.stringify(compact), undefined, hasIdb);
  }
}

export interface MarkDirtyOfflineOptions {
  /** Write through memory + IndexedDB only (skips synchronous localStorage DIRTY_KEY serialization for hot edits). */
  idbOnly?: boolean;
  summary?: BoardSummary;
}

/** Persist an offline/failed board edit while preserving its original server base revision for safe conflict detection */
export function markBoardDirtyOffline(
  board: Board,
  baseRev: number | undefined,
  baseUpdatedAt: string,
  baseBoard?: Board,
  opts?: MarkDirtyOfflineOptions
): void {
  const hasIdb = isMemoryMirrorActive();
  const idbOnly = hasIdb && Boolean(opts?.idbOnly);
  saveOfflineBoard(board, { summary: opts?.summary, syncLocalStorage: !idbOnly && undefined });
  const map = getDirtyOfflineMap();
  const prev = map[board.id];
  const entry: DirtyBoardEntry = {
    board,
    baseRev: prev ? prev.baseRev : baseRev,
    baseUpdatedAt: prev ? prev.baseUpdatedAt : baseUpdatedAt,
    baseBoard: prev ? prev.baseBoard : baseBoard,
    savedAt: Date.now(),
  };
  map[board.id] = entry;
  if (hasIdb) {
    memDirty.set(board.id, entry);
    void idbPutDirty(board.id, entry).then((ok) => {
      if (!ok) notifyQuotaWarning();
    });
  }
  if (!idbOnly) {
    setDirtyOfflineMap(map);
  }
}

/** Advance a dirty entry's server baseline after an earlier in-flight save succeeded while newer edits remain pending. */
export function rebaseDirtyBoardBase(boardId: string, serverBoard: Board): void {
  const hasIdb = isMemoryMirrorActive();
  const map = getDirtyOfflineMap();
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
  if (hasIdb) {
    memDirty.set(boardId, nextEntry);
    void idbPutDirty(boardId, nextEntry).then((ok) => {
      if (!ok) notifyQuotaWarning();
    });
  } else {
    setDirtyOfflineMap(map);
  }
}

export function clearBoardDirtyOffline(boardId: string): void {
  memDirty.delete(boardId);
  if (isOfflineIdbSupported()) void idbDeleteDirty(boardId);
  const map = getDirtyOfflineMap();
  if (boardId in map) {
    delete map[boardId];
    setDirtyOfflineMap(map);
  }
}

export function getAllDirtyOfflineBoards(): DirtyBoardEntry[] {
  return Object.values(getDirtyOfflineMap()).sort((a, b) => a.savedAt - b.savedAt);
}

/** Dirty offline boards that do not yet have an unresolved server conflict and are eligible for automatic replay */
export function getPendingSyncDirtyBoards(): DirtyBoardEntry[] {
  return getAllDirtyOfflineBoards().filter((entry) => !entry.conflictRemote);
}

export function getConflictedOfflineBoards(): DirtyBoardEntry[] {
  return getAllDirtyOfflineBoards().filter((entry) => Boolean(entry.conflictRemote));
}

export function getBoardDirtyEntry(boardId: string): DirtyBoardEntry | null {
  return getDirtyOfflineMap()[boardId] ?? null;
}

/** Preserve an unresolved 409 conflict alongside the user's offline draft so switching boards never silently drops edits */
export function markBoardConflictOffline(
  boardId: string,
  remote: Board,
  localBoard?: Board,
  baseBoard?: Board
): void {
  const map = getDirtyOfflineMap();
  const prev = map[boardId];
  const draft = localBoard ?? prev?.board;
  if (!draft) return;
  saveOfflineBoard(draft);
  const entry: DirtyBoardEntry = {
    board: draft,
    baseRev: prev ? prev.baseRev : draft.rev,
    baseUpdatedAt: prev ? prev.baseUpdatedAt : draft.updatedAt,
    baseBoard: prev?.baseBoard ?? baseBoard,
    savedAt: prev ? prev.savedAt : Date.now(),
    conflictRemote: remote,
  };
  map[boardId] = entry;
  if (isMemoryMirrorActive()) {
    memDirty.set(boardId, entry);
    void idbPutDirty(boardId, entry);
  }
  setDirtyOfflineMap(map);
}

/** Wipe all cached boards and session metadata immediately on logout / account switch */
export function clearAllOfflineData(): void {
  memBoards.clear();
  memDirty.clear();
  if (isOfflineIdbSupported()) void idbClearAll();
  const st = getStorage();
  if (!st) return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < st.length; i++) {
      const k = st.key(i);
      if (
        k &&
        (k === META_KEY ||
          k === DIRTY_KEY ||
          k.startsWith(BOARD_PREFIX) ||
          k.startsWith(VIEWPORT_KEY_PREFIX) ||
          LOGOUT_EXTRA_KEYS.includes(k))
      ) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => st.removeItem(k));
  } catch {
    // ignore
  }
}

/** Load all cached offline boards ordered by session metadata (used by offline workspace triage) */
export function loadAllOfflineBoards(): Board[] {
  const meta = loadOfflineSession();
  if (!meta) return [];
  const out: Board[] = [];
  for (const summary of meta.boards) {
    const board = loadOfflineBoard(summary.id);
    if (board) out.push(board);
  }
  return out;
}
