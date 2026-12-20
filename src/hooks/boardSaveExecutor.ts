import type { Board, BoardSummary } from "../../shared/types.js";
import { t } from "../../shared/i18n/index.js";
import { api, ApiError, type AuthUserInfo } from "../api/client.js";
import { isDemoMode } from "../api/demoState.js";
import {
  clearBoardDirtyOffline,
  getBoardDirtyEntry,
  markBoardConflictOffline,
  markBoardDirtyOffline,
  rebaseDirtyBoardBase,
  saveOfflineBoard,
} from "../domain/index.js";
import {
  clearBoardHistory,
  setBoardSilent,
  useBoardStore,
  type SaveState,
} from "../store/useBoardStore.js";
import { broadcastTabSync } from "./useTabBroadcast.js";
import {
  canUseKeepaliveForPayload,
  isDeterministicClientError,
  reconcileInFlightMerge,
  tryAutoMergeConflict,
} from "./conflictMergeHelper.js";
import type { AuthState, FlushSaveResult, ToastOptions } from "./useBoardSync.js";

export interface ExecuteBoardSaveContext {
  boardRef: React.MutableRefObject<Board | null>;
  isEditingRef: React.MutableRefObject<boolean>;
  pendingSaveRef: React.MutableRefObject<Board | null>;
  failedSaveBoardRef: React.MutableRefObject<Board | null>;
  lockedDraftRef: React.MutableRefObject<{ userId: string | null; board: Board } | null>;
  authUserRef: React.MutableRefObject<AuthUserInfo | null>;
  serverVersionRef: React.MutableRefObject<Map<string, { rev?: number; updatedAt: string }>>;
  serverBaseBoardRef: React.MutableRefObject<Map<string, Board>>;
  setAuthState: React.Dispatch<React.SetStateAction<AuthState>>;
  setBoards: React.Dispatch<React.SetStateAction<BoardSummary[]>>;
  setIsOffline: (v: boolean) => void;
  setSaveState: (v: SaveState) => void;
  setConflictRemoteBoard: (remote: Board | null, base?: Board | null) => void;
  syncServerVersion: (b: Board) => void;
  syncValidPath: (b: Board) => void;
  showToast: (text: string, opts?: ToastOptions) => void;
}

export async function executeBoardSaveRequest(
  snapshot: Board,
  ctx: ExecuteBoardSaveContext,
  opts?: { keepalive?: boolean; force?: boolean }
): Promise<FlushSaveResult> {
  const {
    boardRef, isEditingRef, pendingSaveRef, failedSaveBoardRef, lockedDraftRef,
    authUserRef, serverVersionRef, serverBaseBoardRef, setAuthState, setBoards,
    setIsOffline, setSaveState, setConflictRemoteBoard, syncServerVersion,
    syncValidPath, showToast,
  } = ctx;

  const known = serverVersionRef.current.get(snapshot.id);
  const payload = {
    ...snapshot,
    expectedRev: opts?.force ? undefined : (known?.rev ?? snapshot.rev),
    expectedUpdatedAt:
      opts?.force || typeof (known?.rev ?? snapshot.rev) === "number"
        ? undefined
        : (known?.updatedAt ?? snapshot.updatedAt),
  };

  try {
    const useKeepalive = Boolean(opts?.keepalive) && canUseKeepaliveForPayload(payload);
    const res = await api.saveBoard(snapshot.id, payload, { keepalive: useKeepalive });
    syncServerVersion(res.board);
    if (!isDemoMode()) {
      if (!pendingSaveRef.current || pendingSaveRef.current.id !== res.board.id) {
        clearBoardDirtyOffline(res.board.id);
      } else {
        rebaseDirtyBoardBase(res.board.id, res.board);
      }
      saveOfflineBoard(res.board, { summary: res.summary });
      broadcastTabSync({ type: "board_saved", boardId: res.board.id, rev: res.board.rev });
    }
    setIsOffline(false);
    setConflictRemoteBoard(null);
    const cur = useBoardStore.getState().board;
    if (cur && cur.id === res.board.id) {
      const updated = { ...cur, rev: res.board.rev, updatedAt: res.board.updatedAt };
      boardRef.current = updated;
      setBoardSilent(updated);
    }
    setBoards((prev) =>
      prev.some((b) => b.id === res.summary.id)
        ? prev.map((b) => (b.id === res.summary.id ? res.summary : b))
        : [res.summary, ...prev]
    );
    if (!pendingSaveRef.current) {
      failedSaveBoardRef.current = null;
      setSaveState("saved");
    }
    return "saved";
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      const baseSnap = serverBaseBoardRef.current.get(snapshot.id) ?? getBoardDirtyEntry(snapshot.id)?.baseBoard;
      lockedDraftRef.current = { userId: authUserRef.current?.id ?? null, board: snapshot };
      markBoardDirtyOffline(snapshot, known?.rev ?? snapshot.rev, known?.updatedAt ?? snapshot.updatedAt, baseSnap);
      pendingSaveRef.current = null;
      setAuthState("locked");
      return "locked";
    }
    if (err instanceof ApiError && err.status === 409 && err.data?.board) {
      const baseSnap = serverBaseBoardRef.current.get(snapshot.id) ?? getBoardDirtyEntry(snapshot.id)?.baseBoard;
      try {
        const outcome = await tryAutoMergeConflict({
          baseBoard: baseSnap,
          localBoard: snapshot,
          remoteBoard: err.data.board,
          expectedRev: payload.expectedRev,
          keepalive: Boolean(opts?.keepalive) && canUseKeepaliveForPayload(payload),
        });
        if (outcome.status === "merged") {
          const cur = useBoardStore.getState().board;
          const hasNewerLocal = Boolean(
            cur && cur.id === outcome.board.id && ((pendingSaveRef.current && pendingSaveRef.current.id === outcome.board.id) || isEditingRef.current)
          );
          if (hasNewerLocal && cur) {
            const rec = await reconcileInFlightMerge(snapshot, cur, outcome.board);
            if (!rec.ok) { setSaveState("error"); return "conflict"; }
            syncServerVersion(outcome.board);
            rebaseDirtyBoardBase(outcome.board.id, outcome.board);
            clearBoardHistory();
            boardRef.current = rec.board;
            setBoardSilent(rec.board);
            syncValidPath(rec.board);
            if (pendingSaveRef.current?.id === outcome.board.id) pendingSaveRef.current = rec.board;
          } else {
            syncServerVersion(outcome.board);
            clearBoardDirtyOffline(outcome.board.id);
            clearBoardHistory();
            if (cur && cur.id === outcome.board.id) {
              boardRef.current = outcome.board;
              setBoardSilent(outcome.board);
              syncValidPath(outcome.board);
            }
          }
          saveOfflineBoard(outcome.board);
          broadcastTabSync({ type: "board_saved", boardId: outcome.board.id, rev: outcome.board.rev });
          setIsOffline(false);
          setConflictRemoteBoard(null);
          setBoards((prev) =>
            prev.some((b) => b.id === outcome.summary.id)
              ? prev.map((b) => (b.id === outcome.summary.id ? outcome.summary : b))
              : [outcome.summary, ...prev]
          );
          if (!pendingSaveRef.current) { failedSaveBoardRef.current = null; setSaveState("saved"); }
          showToast(outcome.remoteAppliedCount > 0 ? t("toast.autoMerged", { count: outcome.remoteAppliedCount }) : t("toast.autoSynced"));
          return "merged";
        }
        pendingSaveRef.current = null;
        failedSaveBoardRef.current = null;
        markBoardConflictOffline(snapshot.id, outcome.remoteBoard, snapshot, outcome.baseBoard ?? undefined);
        if (useBoardStore.getState().board?.id === snapshot.id) setConflictRemoteBoard(outcome.remoteBoard, outcome.baseBoard);
        setSaveState("error");
        showToast(t("toast.remoteUpdated"));
        return "conflict";
      } catch (mergeErr) {
        if (isDeterministicClientError(mergeErr)) {
          failedSaveBoardRef.current = snapshot;
          setSaveState("error");
          showToast(t("toast.saveFailed", { msg: mergeErr.message }));
          return "error";
        }
        markBoardDirtyOffline(snapshot, known?.rev ?? snapshot.rev, known?.updatedAt ?? snapshot.updatedAt, baseSnap);
        setIsOffline(true);
        setSaveState("error");
        return "error";
      }
    }
    if (isDeterministicClientError(err)) {
      failedSaveBoardRef.current = snapshot;
      setSaveState("error");
      showToast(t("toast.saveFailed", { msg: err.message }));
      return "error";
    }
    const baseSnap = serverBaseBoardRef.current.get(snapshot.id) ?? getBoardDirtyEntry(snapshot.id)?.baseBoard;
    failedSaveBoardRef.current = snapshot;
    markBoardDirtyOffline(snapshot, known?.rev ?? snapshot.rev, known?.updatedAt ?? snapshot.updatedAt, baseSnap);
    setIsOffline(true);
    setSaveState("error");
    return "error";
  }
}
