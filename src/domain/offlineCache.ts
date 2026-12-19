import type { Board, BoardSummary, CanvasLayer } from "../../shared/types.js";
import type { AuthUserInfo } from "../../shared/contracts.js";
import { isDeadlineUrgent } from "../../shared/deadline.js";
import { migrateBoardToV2 } from "./layerGeometry.js";
import {
  clearBoardDirtyWithEnv,
  DIRTY_KEY,
  getDirtyOfflineMapFrom,
  markBoardConflictWithEnv,
  markBoardDirtyWithEnv,
  rebaseDirtyBoardBaseWithEnv,
  writeQuotaSafeFor,
  type DirtyBoardEntry,
  type DirtyStoreEnv,
  type MarkDirtyOfflineOptions,
} from "./offlineDirty.js";
import {
  idbClearAll,
  idbDeleteBoard,
  idbGetBoard,
  idbGetDirty,
  idbPutBoard,
  isIdbUsable,
  isOfflineIdbSupported,
  loadAllFromOfflineIdb,
  loadBootFromOfflineIdb,
} from "./offlineIdb.js";
import { notifyQuotaWarning, OFFLINE_QUOTA_WARNING_EVENT } from "./offlineQuota.js";

const META_KEY = "deskflow-offline:meta";
const BOARD_PREFIX = "deskflow-offline:board:";
const LOGOUT_EXTRA_KEYS = ["deskflow-edit-draft:v1", "deskflow-card-clipboard"];
const VIEWPORT_KEY_PREFIX = "deskflow-vp:";

export { OFFLINE_QUOTA_WARNING_EVENT, type DirtyBoardEntry, type MarkDirtyOfflineOptions };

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
  return idbMirrorEnabled || isIdbUsable();
}

export function clearOfflineMemoryMirror(): void {
  memBoards.clear();
  memDirty.clear();
}

export function resetOfflineMemoryMirrorForTest(): void {
  memBoards.clear();
  memDirty.clear();
  idbMirrorEnabled = false;
}

function getStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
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
  if (!isIdbUsable()) return;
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
  if (force) {
    memBoards.clear();
    memDirty.clear();
  }
  for (const [id, b] of snap.boards) if (force || !memBoards.has(id)) putMemBoard(id, b);
  for (const [id, entry] of Object.entries(snap.dirty)) {
    const cur = memDirty.get(id);
    if (force || !cur || entry.savedAt >= cur.savedAt) memDirty.set(id, entry);
  }
}

export interface OfflineSessionMeta {
  authEnabled: boolean;
  user: AuthUserInfo | null;
  activeBoardId: string | null;
  boards: BoardSummary[];
  boardRevs?: Record<string, number>;
  cachedAt: number;
}

export function computeLocalBoardSummary(
  board: Board,
  now = new Date(),
  prevSummary?: BoardSummary
): BoardSummary {
  let cardCount = 0;
  let doneCount = 0;
  let coreCount = 0;
  let activeCount = 0;
  let waitingCount = 0;
  let fuzzyCount = 0;
  let urgentCount = 0;
  const walk = (layer: CanvasLayer) => {
    for (const n of layer.nodes) {
      if (n.done) {
        doneCount += 1;
      } else {
        cardCount += 1;
        if (n.weight === 1) coreCount += 1;
        if (n.flow === "active") activeCount += 1;
        else if (n.flow === "waiting") waitingCount += 1;
        else if (n.flow === "fuzzy") fuzzyCount += 1;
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
    doneCount,
    coreCount,
    activeCount,
    waitingCount,
    fuzzyCount,
    urgentCount,
    ...(prevSummary?.backlinkCount !== undefined ? { backlinkCount: prevSummary.backlinkCount } : {}),
    ...(prevSummary?.referencedBy !== undefined ? { referencedBy: prevSummary.referencedBy } : {}),
  };
}

export function saveOfflineSession(meta: Omit<OfflineSessionMeta, "cachedAt">): void {
  const st = getStorage();
  if (!st) return;
  try {
    const prevRevs = meta.boardRevs ?? loadOfflineSession()?.boardRevs;
    const payload: OfflineSessionMeta = {
      ...meta,
      ...(prevRevs ? { boardRevs: prevRevs } : {}),
      cachedAt: Date.now(),
    };
    st.setItem(META_KEY, JSON.stringify(payload));
  } catch {
    /* ignore storage quota restrictions */
  }
}

export function loadOfflineSession(): OfflineSessionMeta | null {
  const st = getStorage();
  if (!st) return null;
  try {
    const raw = st.getItem(META_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OfflineSessionMeta>;
    if (!Array.isArray(parsed.boards)) return null;
    const boardRevs =
      parsed.boardRevs && typeof parsed.boardRevs === "object" ? parsed.boardRevs : undefined;
    return {
      authEnabled: Boolean(parsed.authEnabled),
      user: parsed.user ?? null,
      activeBoardId: parsed.activeBoardId ?? null,
      boards: parsed.boards,
      ...(boardRevs ? { boardRevs } : {}),
      cachedAt: typeof parsed.cachedAt === "number" ? parsed.cachedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

export interface SaveOfflineBoardOptions {
  summary?: BoardSummary;
  syncLocalStorage?: boolean;
}

const dirtyEnv: DirtyStoreEnv = {
  boardPrefix: BOARD_PREFIX,
  memDirty,
  isMemoryMirrorActive,
  getStorage,
  getActiveBoardId: () => loadOfflineSession()?.activeBoardId,
  saveBoard: (board, opts) => saveOfflineBoard(board, opts),
};

export function saveOfflineBoard(board: Board, opts?: SaveOfflineBoardOptions): boolean {
  const hasIdb = isMemoryMirrorActive() && isIdbUsable();
  if (hasIdb) {
    putMemBoard(board.id, board);
    void idbPutBoard(board).then((ok) => {
      if (!ok) {
        const st = getStorage();
        const wrote = st
          ? writeQuotaSafeFor(dirtyEnv, st, `${BOARD_PREFIX}${board.id}`, JSON.stringify(board), board.id, false)
          : false;
        if (!wrote) notifyQuotaWarning();
      }
    });
  }
  let savedLocal = false;
  if (!hasIdb || opts?.syncLocalStorage === true) {
    const st = getStorage();
    if (st) {
      savedLocal = writeQuotaSafeFor(
        dirtyEnv,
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
      const prevSummary = meta.boards.find((b) => b.id === board.id);
      const summary = opts?.summary ?? computeLocalBoardSummary(board, new Date(), prevSummary);
      const exists = meta.boards.some((b) => b.id === summary.id);
      const nextBoards = exists
        ? meta.boards.map((b) => (b.id === summary.id ? summary : b))
        : [summary, ...meta.boards];
      const nextRevs =
        typeof board.rev === "number"
          ? { ...(meta.boardRevs ?? {}), [board.id]: board.rev }
          : meta.boardRevs;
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
  const dirty = getDirtyOfflineMapFrom(dirtyEnv)[boardId];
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
  if (isOfflineIdbSupported() && isIdbUsable()) void idbDeleteBoard(boardId);
  const st = getStorage();
  if (!st) {
    clearBoardDirtyWithEnv(dirtyEnv, boardId);
    return;
  }
  try {
    st.removeItem(`${BOARD_PREFIX}${boardId}`);
    clearBoardDirtyWithEnv(dirtyEnv, boardId);
  } catch {
    // ignore
  }
}

export function markBoardDirtyOffline(
  board: Board,
  baseRev: number | undefined,
  baseUpdatedAt: string,
  baseBoard?: Board,
  opts?: MarkDirtyOfflineOptions
): void {
  markBoardDirtyWithEnv(dirtyEnv, board, baseRev, baseUpdatedAt, baseBoard, opts);
}

export function rebaseDirtyBoardBase(boardId: string, serverBoard: Board): void {
  rebaseDirtyBoardBaseWithEnv(dirtyEnv, boardId, serverBoard);
}

export function clearBoardDirtyOffline(boardId: string): void {
  clearBoardDirtyWithEnv(dirtyEnv, boardId);
}

export function getAllDirtyOfflineBoards(): DirtyBoardEntry[] {
  return Object.values(getDirtyOfflineMapFrom(dirtyEnv)).sort((a, b) => a.savedAt - b.savedAt);
}

/** Dirty offline boards that do not yet have an unresolved server conflict and are eligible for automatic replay */
export function getPendingSyncDirtyBoards(): DirtyBoardEntry[] {
  return getAllDirtyOfflineBoards().filter((entry) => !entry.conflictRemote);
}

export function getConflictedOfflineBoards(): DirtyBoardEntry[] {
  return getAllDirtyOfflineBoards().filter((entry) => Boolean(entry.conflictRemote));
}

export function getBoardDirtyEntry(boardId: string): DirtyBoardEntry | null {
  return getDirtyOfflineMapFrom(dirtyEnv)[boardId] ?? null;
}

export function markBoardConflictOffline(
  boardId: string,
  remote: Board,
  localBoard?: Board,
  baseBoard?: Board
): void {
  markBoardConflictWithEnv(dirtyEnv, boardId, remote, localBoard, baseBoard);
}

/** Wipe all cached boards and session metadata immediately on logout / account switch */
export function clearAllOfflineData(): Promise<void> {
  memBoards.clear();
  memDirty.clear();
  const st = getStorage();
  if (st) {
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
  return isOfflineIdbSupported() ? idbClearAll() : Promise.resolve();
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
