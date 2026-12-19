import type { Board, BoardSummary } from "../../shared/types.js";
import { t } from "../../shared/i18n/index.js";
import { api, ApiError, type AuthUserInfo } from "../api/client.js";
import {
  clearBoardDirtyOffline,
  markBoardConflictOffline,
  rebaseDirtyBoardBase,
  saveOfflineBoard,
  type DirtyBoardEntry,
} from "../domain/index.js";
import { clearBoardHistory, setBoardSilent, useBoardStore, type SaveState } from "../store/useBoardStore.js";
import { isDeterministicClientError, type AuthState, type ToastOptions } from "./useBoardSync.js";
import { probeOnlineWalEntry, reconcileInFlightMerge, tryAutoMergeConflict } from "./conflictMergeHelper.js";
import { broadcastTabSync } from "./useTabBroadcast.js";

export interface ReplayDirtyBatchContext {
  dirtyEntries: DirtyBoardEntry[];
  boardRef: React.MutableRefObject<Board | null>;
  isEditingRef: React.MutableRefObject<boolean>;
  pendingSaveRef: React.MutableRefObject<Board | null>;
  failedSaveBoardRef: React.MutableRefObject<Board | null>;
  lockedDraftRef: React.MutableRefObject<{ userId: string | null; board: Board } | null>;
  authUserRef: React.MutableRefObject<AuthUserInfo | null>;
  serverBaseBoardRef: React.MutableRefObject<Map<string, Board>>;
  setAuthState: React.Dispatch<React.SetStateAction<AuthState>>;
  setBoards: (updater: BoardSummary[] | ((prev: BoardSummary[]) => BoardSummary[])) => void;
  setIsOffline: (offline: boolean) => void;
  setSaveState: (state: SaveState) => void;
  setConflictRemoteBoard: (board: Board | null, base?: Board | null) => void;
  syncServerVersion: (board: Board) => void;
  syncValidPath: (board: Board) => void;
  showToast: (text: string, opts?: ToastOptions) => void;
}

export async function replayDirtyOfflineBatch(ctx: ReplayDirtyBatchContext): Promise<void> {
  const {
    dirtyEntries, boardRef, isEditingRef, pendingSaveRef, failedSaveBoardRef,
    lockedDraftRef, authUserRef, serverBaseBoardRef, setAuthState, setBoards,
    setIsOffline, setSaveState, setConflictRemoteBoard, syncServerVersion,
    syncValidPath, showToast,
  } = ctx;

  let syncedCount = 0;
  let conflictedOtherName: string | null = null;
  for (const entry of dirtyEntries) {
    try {
      let boardToSave = entry.board;
      let expectedRev = entry.baseRev;
      if (entry.onlineWal && typeof entry.baseRev === "number") {
        const probe = await probeOnlineWalEntry(entry);
        if (probe.action === "already_saved" && probe.remoteBoard) {
          const remote = probe.remoteBoard;
          syncServerVersion(remote);
          if (!pendingSaveRef.current || pendingSaveRef.current.id !== remote.id) {
            clearBoardDirtyOffline(remote.id);
          } else {
            rebaseDirtyBoardBase(remote.id, remote);
          }
          saveOfflineBoard(remote);
          const cur = useBoardStore.getState().board;
          if (cur && cur.id === remote.id && !pendingSaveRef.current && !isEditingRef.current) {
            clearBoardHistory();
            boardRef.current = remote;
            setBoardSilent(remote);
            syncValidPath(remote);
          }
          continue;
        }
        if (probe.action === "conflict" && probe.remoteBoard) {
          markBoardConflictOffline(entry.board.id, probe.remoteBoard, entry.board, entry.baseBoard);
          if (useBoardStore.getState().board?.id === entry.board.id) {
            setConflictRemoteBoard(probe.remoteBoard, entry.baseBoard ?? null);
            setSaveState("error");
            showToast(t("toast.offlineConflict"));
          } else {
            conflictedOtherName = entry.board.name;
          }
          continue;
        }
        if (probe.action === "merge_save" && probe.remoteBoard && probe.mergedBoard) {
          boardToSave = probe.mergedBoard;
          expectedRev = probe.remoteBoard.rev;
        }
      }
      const isOfflineCreated = expectedRev === undefined && !entry.baseUpdatedAt;
      const res = await api.saveBoard(boardToSave.id, {
        ...boardToSave,
        expectedRev: isOfflineCreated ? undefined : expectedRev,
        expectedUpdatedAt:
          isOfflineCreated || typeof expectedRev === "number" ? undefined : entry.baseUpdatedAt,
      });
      syncServerVersion(res.board);
      const hasNewerPending = Boolean(pendingSaveRef.current && pendingSaveRef.current.id === res.board.id);
      if (!hasNewerPending) {
        clearBoardDirtyOffline(res.board.id);
      } else {
        rebaseDirtyBoardBase(res.board.id, res.board);
      }
      saveOfflineBoard(res.board);
      broadcastTabSync({ type: "board_saved", boardId: res.board.id, rev: res.board.rev });
      syncedCount += 1;
      setBoards((prev) =>
        prev.some((b) => b.id === res.summary.id)
          ? prev.map((b) => (b.id === res.summary.id ? res.summary : b))
          : [res.summary, ...prev]
      );
      const cur = useBoardStore.getState().board;
      if (cur && cur.id === res.board.id) {
        const updated = { ...cur, rev: res.board.rev, updatedAt: res.board.updatedAt };
        boardRef.current = updated;
        setBoardSilent(updated);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        lockedDraftRef.current = { userId: authUserRef.current?.id ?? null, board: entry.board };
        setAuthState("locked");
        return;
      }
      if (err instanceof ApiError && err.status === 409 && err.data?.board) {
        const baseSnap = entry.baseBoard ?? serverBaseBoardRef.current.get(entry.board.id);
        try {
          const outcome = await tryAutoMergeConflict({
            baseBoard: baseSnap,
            localBoard: entry.board,
            remoteBoard: err.data.board,
            expectedRev: entry.baseRev,
          });
          if (outcome.status === "merged") {
            const cur = useBoardStore.getState().board;
            const hasNewerLocal = Boolean(
              cur &&
                cur.id === outcome.board.id &&
                ((pendingSaveRef.current && pendingSaveRef.current.id === outcome.board.id) ||
                  isEditingRef.current)
            );
            if (hasNewerLocal && cur) {
              const rec = await reconcileInFlightMerge(entry.board, cur, outcome.board);
              if (!rec.ok) {
                markBoardConflictOffline(entry.board.id, outcome.board, cur, entry.board);
                setConflictRemoteBoard(outcome.board, entry.board);
                setSaveState("error");
                continue;
              }
              syncServerVersion(outcome.board);
              rebaseDirtyBoardBase(outcome.board.id, outcome.board);
              clearBoardHistory();
              boardRef.current = rec.board;
              setBoardSilent(rec.board);
              syncValidPath(rec.board);
              if (pendingSaveRef.current?.id === outcome.board.id) {
                pendingSaveRef.current = rec.board;
              }
            } else {
              syncServerVersion(outcome.board);
              clearBoardDirtyOffline(outcome.board.id);
              if (cur && cur.id === outcome.board.id) {
                clearBoardHistory();
                boardRef.current = outcome.board;
                setBoardSilent(outcome.board);
                syncValidPath(outcome.board);
                setConflictRemoteBoard(null);
              }
            }
            saveOfflineBoard(outcome.board);
            syncedCount += 1;
            setBoards((prev) =>
              prev.some((b) => b.id === outcome.summary.id)
                ? prev.map((b) => (b.id === outcome.summary.id ? outcome.summary : b))
                : [outcome.summary, ...prev]
            );
            continue;
          }
          // Preserve offline draft + remote conflict snapshot; NEVER silently discard non-active board edits.
          markBoardConflictOffline(entry.board.id, outcome.remoteBoard, entry.board, outcome.baseBoard ?? undefined);
          if (useBoardStore.getState().board?.id === entry.board.id) {
            setConflictRemoteBoard(outcome.remoteBoard, outcome.baseBoard);
            setSaveState("error");
            showToast(t("toast.offlineConflict"));
          } else {
            conflictedOtherName = entry.board.name;
          }
          continue;
        } catch (mergeErr) {
          if (isDeterministicClientError(mergeErr)) {
            setSaveState("error");
            showToast(t("toast.syncRejected", { name: entry.board.name, msg: mergeErr.message }));
            continue;
          }
          setIsOffline(true);
          return;
        }
      }
      if (isDeterministicClientError(err)) {
        setSaveState("error");
        showToast(t("toast.syncRejected", { name: entry.board.name, msg: err.message }));
        continue;
      }
      setIsOffline(true);
      return;
    }
  }

  if (syncedCount > 0) {
    failedSaveBoardRef.current = null;
    setIsOffline(false);
    if (!useBoardStore.getState().conflictRemoteBoard) {
      setSaveState("saved");
    }
    if (conflictedOtherName) {
      showToast(t("toast.syncedWithOtherConflict", { count: syncedCount, other: conflictedOtherName }));
    } else {
      showToast(t("toast.syncedOffline", { count: syncedCount }));
    }
  } else if (conflictedOtherName) {
    setIsOffline(false);
    showToast(t("toast.otherConflict", { other: conflictedOtherName }));
  }
}
