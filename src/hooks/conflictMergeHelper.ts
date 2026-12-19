import type { Board, BoardSummary } from "../../shared/types.js";
import { api, ApiError } from "../api/client.js";
import { computeLocalBoardSummary } from "../domain/offlineCache.js";

const KEEPALIVE_SAFE_MAX_BYTES = 58 * 1024;

export function isDeterministicClientError(err: unknown): err is ApiError {
  if (!(err instanceof ApiError)) return false;
  return (
    err.status >= 400 &&
    err.status < 500 &&
    err.status !== 401 &&
    err.status !== 408 &&
    err.status !== 409 &&
    err.status !== 429
  );
}

export function canUseKeepaliveForPayload(payload: unknown): boolean {
  try {
    const encoded = new TextEncoder().encode(JSON.stringify(payload));
    return encoded.byteLength <= KEEPALIVE_SAFE_MAX_BYTES;
  } catch {
    return false;
  }
}

export type AutoMergeOutcome =
  | {
      status: "merged";
      board: Board;
      summary: BoardSummary;
      remoteAppliedCount: number;
    }
  | {
      status: "conflict";
      remoteBoard: Board;
      baseBoard: Board | null;
    };

/**
 * Attempt a single conflict-free 3-way merge when an optimistic-lock 409 occurs.
 * Dynamically imports `boardMerge.ts` so merge logic stays out of the initial JS bundle.
 */
export async function reconcileInFlightMerge(
  baseBoard: Board,
  currentLocal: Board,
  mergedServer: Board
): Promise<{ ok: true; board: Board } | { ok: false }> {
  const { threeWayMergeBoard } = await import("../domain/boardMerge.js");
  const res = threeWayMergeBoard(baseBoard, currentLocal, mergedServer, { prefer: "local" });
  if (res.conflicts.length > 0) return { ok: false };
  return { ok: true, board: res.merged };
}

export interface WalProbeOutcome {
  action: "save" | "already_saved" | "merge_save" | "conflict";
  remoteBoard?: Board;
  mergedBoard?: Board;
}

/** Probe server rev before replaying an online write-ahead log entry to avoid post-keepalive 409s. */
export async function probeOnlineWalEntry(entry: {
  board: Board;
  baseRev?: number;
  baseBoard?: Board;
}): Promise<WalProbeOutcome> {
  if (typeof entry.baseRev !== "number") return { action: "save" };
  try {
    const meta = await api.getBoardMeta(entry.board.id);
    if (meta.rev <= entry.baseRev) return { action: "save" };
    const remote = await api.getBoard(entry.board.id);
    const { threeWayMergeBoard } = await import("../domain/boardMerge.js");
    const { layersDeepEqual } = await import("../domain/boardMergePrimitives.js");
    const baseSnap = entry.baseBoard ?? entry.board;
    if (
      entry.board.name === remote.name &&
      entry.board.archived === remote.archived &&
      layersDeepEqual(entry.board.root, remote.root)
    ) {
      return { action: "already_saved", remoteBoard: remote };
    }
    const res = threeWayMergeBoard(baseSnap, entry.board, remote, { prefer: "local" });
    if (res.conflicts.length > 0) {
      return { action: "conflict", remoteBoard: remote };
    }
    if (
      res.localAppliedCount === 0 ||
      (res.merged.name === remote.name &&
        res.merged.archived === remote.archived &&
        layersDeepEqual(res.merged.root, remote.root))
    ) {
      return { action: "already_saved", remoteBoard: remote };
    }
    return { action: "merge_save", remoteBoard: remote, mergedBoard: res.merged };
  } catch (err) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403 || err.status === 404)) {
      throw err;
    }
    return { action: "save" };
  }
}

export async function tryAutoMergeConflict(params: {
  baseBoard: Board | null | undefined;
  localBoard: Board;
  remoteBoard: Board;
  expectedRev?: number;
  keepalive?: boolean;
}): Promise<AutoMergeOutcome> {
  const { baseBoard, localBoard, remoteBoard, expectedRev, keepalive } = params;
  const validBase =
    baseBoard &&
    baseBoard.id === localBoard.id &&
    (typeof expectedRev !== "number" || baseBoard.rev === expectedRev)
      ? baseBoard
      : null;

  if (!validBase) {
    return { status: "conflict", remoteBoard, baseBoard: null };
  }

  const { threeWayMergeBoard } = await import("../domain/boardMerge.js");
  const mergedRes = threeWayMergeBoard(validBase, localBoard, remoteBoard, { prefer: "local" });
  if (mergedRes.conflicts.length > 0) {
    return { status: "conflict", remoteBoard, baseBoard: validBase };
  }
  if (mergedRes.localAppliedCount === 0) {
    return {
      status: "merged",
      board: remoteBoard,
      summary: computeLocalBoardSummary(remoteBoard),
      remoteAppliedCount: mergedRes.remoteAppliedCount,
    };
  }

  try {
    const saved = await api.saveBoard(
      localBoard.id,
      {
        ...mergedRes.merged,
        expectedRev: remoteBoard.rev,
        expectedUpdatedAt: typeof remoteBoard.rev === "number" ? undefined : remoteBoard.updatedAt,
      },
      { keepalive }
    );
    return {
      status: "merged",
      board: saved.board,
      summary: saved.summary,
      remoteAppliedCount: mergedRes.remoteAppliedCount,
    };
  } catch (err) {
    if (err instanceof ApiError && err.status === 409 && err.data?.board) {
      return { status: "conflict", remoteBoard: err.data.board, baseBoard: validBase };
    }
    throw err;
  }
}
