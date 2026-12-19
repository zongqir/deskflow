import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { Board } from "../../shared/types.js";
import { t } from "../../shared/i18n/index.js";
import { api, ApiError, type AuthUserInfo } from "../api/client.js";
import { isDemoMode } from "../api/demoState.js";
import {
  clearBoardDirtyOffline,
  cloneBoard,
  computeLocalBoardSummary,
  getBoardDirtyEntry,
  markBoardConflictOffline,
  markBoardDirtyOffline,
  rebaseDirtyBoardBase,
  resolveLayerChain,
  saveOfflineBoard,
} from "../domain/index.js";
import {
  setBoardSilent,
  useBoardStore,
  useCanRedo,
  useCanUndo,
  type SaveState,
} from "../store/useBoardStore.js";
import { useBoardHistoryAndConflict } from "./useBoardHistoryAndConflict.js";
import { useOfflineSyncAndRefresh } from "./useOfflineSyncAndRefresh.js";
import { broadcastTabSync } from "./useTabBroadcast.js";
import {
  canUseKeepaliveForPayload,
  isDeterministicClientError,
  tryAutoMergeConflict,
} from "./conflictMergeHelper.js";

export type AuthState = "checking" | "locked" | "offline" | "ready";
export type { SaveState };
export { canUseKeepaliveForPayload, isDeterministicClientError };

export interface ToastOptions {
  undo?: boolean;
  reload?: boolean;
  actionLabel?: string;
  onAction?: () => void;
}

export interface UseBoardSyncParams {
  authState: AuthState;
  bootPending?: boolean;
  pathRef: React.MutableRefObject<string[]>;
  setPath: React.Dispatch<React.SetStateAction<string[]>>;
  authUserRef: React.MutableRefObject<AuthUserInfo | null>;
  setAuthState: React.Dispatch<React.SetStateAction<AuthState>>;
  showToast: (text: string, opts?: ToastOptions) => void;
  onClearSelectionAndEditing: () => void;
  isEditing?: boolean;
}

export function useBoardSync({
  authState,
  bootPending = false,
  pathRef,
  setPath,
  authUserRef,
  setAuthState,
  showToast,
  onClearSelectionAndEditing,
  isEditing = false,
}: UseBoardSyncParams) {
  const board = useBoardStore((s) => s.board);
  const boards = useBoardStore((s) => s.boards);
  const saveState = useBoardStore((s) => s.saveState);
  const isOffline = useBoardStore((s) => s.isOffline);
  const conflictRemoteBoard = useBoardStore((s) => s.conflictRemoteBoard);
  const conflictBaseBoard = useBoardStore((s) => s.conflictBaseBoard);
  const setBoard = useBoardStore((s) => s.setBoard);
  const setBoards = useBoardStore((s) => s.setBoards);
  const setSaveState = useBoardStore((s) => s.setSaveState);
  const setIsOffline = useBoardStore((s) => s.setIsOffline);
  const setConflictRemoteBoard = useBoardStore((s) => s.setConflictRemoteBoard);
  const canUndo = useCanUndo();
  const canRedo = useCanRedo();

  const isOfflineRef = useRef(isOffline);
  const isEditingRef = useRef(isEditing);
  const boardRef = useRef<Board | null>(board);
  useLayoutEffect(() => {
    isOfflineRef.current = isOffline;
    isEditingRef.current = isEditing;
    boardRef.current = board;
  }, [board, isEditing, isOffline]);

  const saveTimerRef = useRef<number | null>(null);
  const pendingSaveRef = useRef<Board | null>(null);
  const failedSaveBoardRef = useRef<Board | null>(null);
  const lockedDraftRef = useRef<{ userId: string | null; board: Board } | null>(null);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const inFlightSaveRef = useRef(false);
  const serverVersionRef = useRef<Map<string, { rev?: number; updatedAt: string }>>(new Map());
  const serverBaseBoardRef = useRef<Map<string, Board>>(new Map());

  const syncServerVersion = useCallback((b: Board) => {
    serverVersionRef.current.set(b.id, { rev: b.rev, updatedAt: b.updatedAt });
    const baseMap = serverBaseBoardRef.current;
    baseMap.delete(b.id);
    baseMap.set(b.id, cloneBoard(b));
    if (baseMap.size > 4) {
      for (const k of baseMap.keys()) {
        if (baseMap.size <= 4) break;
        if (k !== b.id && !getBoardDirtyEntry(k)) baseMap.delete(k);
      }
    }
  }, []);

  const clearServerVersionCache = useCallback(() => {
    serverVersionRef.current.clear();
    serverBaseBoardRef.current.clear();
  }, []);

  const syncValidPath = useCallback(
    (nextBoard: Board) => {
      const curPath = pathRef.current;
      if (curPath.length === 0) return;
      const validChain = resolveLayerChain(nextBoard, curPath);
      const validDepth = validChain.length - 1;
      if (validDepth < curPath.length) {
        setPath(curPath.slice(0, validDepth));
      }
    },
    [pathRef, setPath]
  );

  const sendSaveRequest = useCallback(
    async (snapshot: Board, opts?: { keepalive?: boolean; force?: boolean }) => {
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
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          const baseSnap = serverBaseBoardRef.current.get(snapshot.id) ?? getBoardDirtyEntry(snapshot.id)?.baseBoard;
          lockedDraftRef.current = { userId: authUserRef.current?.id ?? null, board: snapshot };
          markBoardDirtyOffline(
            snapshot,
            known?.rev ?? snapshot.rev,
            known?.updatedAt ?? snapshot.updatedAt,
            baseSnap
          );
          pendingSaveRef.current = null;
          setAuthState("locked");
          return;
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
              syncServerVersion(outcome.board);
              clearBoardDirtyOffline(outcome.board.id);
              saveOfflineBoard(outcome.board);
              broadcastTabSync({ type: "board_saved", boardId: outcome.board.id, rev: outcome.board.rev });
              setIsOffline(false);
              setConflictRemoteBoard(null);
              const cur = useBoardStore.getState().board;
              if (cur && cur.id === outcome.board.id) {
                if (!pendingSaveRef.current && !isEditingRef.current) {
                  boardRef.current = outcome.board;
                  setBoardSilent(outcome.board);
                  syncValidPath(outcome.board);
                } else {
                  const bumped = { ...cur, rev: outcome.board.rev, updatedAt: outcome.board.updatedAt };
                  boardRef.current = bumped;
                  setBoardSilent(bumped);
                }
              }
              setBoards((prev) =>
                prev.some((b) => b.id === outcome.summary.id)
                  ? prev.map((b) => (b.id === outcome.summary.id ? outcome.summary : b))
                  : [outcome.summary, ...prev]
              );
              if (!pendingSaveRef.current) {
                failedSaveBoardRef.current = null;
                setSaveState("saved");
              }
              showToast(
                outcome.remoteAppliedCount > 0
                  ? t("toast.autoMerged", { count: outcome.remoteAppliedCount })
                  : t("toast.autoSynced")
              );
              return;
            }
            pendingSaveRef.current = null;
            failedSaveBoardRef.current = null;
            markBoardConflictOffline(snapshot.id, outcome.remoteBoard, snapshot, outcome.baseBoard ?? undefined);
            if (useBoardStore.getState().board?.id === snapshot.id) {
              setConflictRemoteBoard(outcome.remoteBoard, outcome.baseBoard);
            }
            setSaveState("error");
            showToast(t("toast.remoteUpdated"));
            return;
          } catch (mergeErr) {
            if (isDeterministicClientError(mergeErr)) {
              failedSaveBoardRef.current = snapshot;
              setSaveState("error");
              showToast(t("toast.saveFailed", { msg: mergeErr.message }));
              return;
            }
            markBoardDirtyOffline(snapshot, known?.rev ?? snapshot.rev, known?.updatedAt ?? snapshot.updatedAt, baseSnap);
            setIsOffline(true);
            setSaveState("error");
            return;
          }
        }
        if (isDeterministicClientError(err)) {
          failedSaveBoardRef.current = snapshot;
          setSaveState("error");
          showToast(t("toast.saveFailed", { msg: err.message }));
          return;
        }
        const baseSnap = serverBaseBoardRef.current.get(snapshot.id) ?? getBoardDirtyEntry(snapshot.id)?.baseBoard;
        failedSaveBoardRef.current = snapshot;
        markBoardDirtyOffline(
          snapshot,
          known?.rev ?? snapshot.rev,
          known?.updatedAt ?? snapshot.updatedAt,
          baseSnap
        );
        setIsOffline(true);
        setSaveState("error");
      }
    },
    [authUserRef, setAuthState, setBoards, setConflictRemoteBoard, setIsOffline, setSaveState, showToast, syncServerVersion, syncValidPath]
  );

  const flushSave = useCallback(
    async (opts?: { keepalive?: boolean; force?: boolean }) => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const snapshot = pendingSaveRef.current;
      if (snapshot) {
        pendingSaveRef.current = null;
        const runQueued = async () => {
          inFlightSaveRef.current = true;
          try {
            await sendSaveRequest(snapshot, opts);
          } finally {
            inFlightSaveRef.current = false;
          }
        };
        saveQueueRef.current = saveQueueRef.current.then(runQueued, runQueued);
        if (opts?.keepalive) {
          return;
        }
      }
      await saveQueueRef.current;
    },
    [sendSaveRequest]
  );

  const scheduleSave = useCallback(
    (nextBoard: Board) => {
      pendingSaveRef.current = nextBoard;
      setSaveState("saving");
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void flushSave();
      }, 320);
    },
    [flushSave, setSaveState]
  );

  useEffect(() => {
    const persistIfOversized = () => {
      const pending = pendingSaveRef.current;
      if (!pending) return;
      if (!isDemoMode() && !canUseKeepaliveForPayload(pending)) {
        const known = serverVersionRef.current.get(pending.id);
        const baseSnap = serverBaseBoardRef.current.get(pending.id) ?? getBoardDirtyEntry(pending.id)?.baseBoard;
        markBoardDirtyOffline(
          pending,
          known?.rev ?? pending.rev,
          known?.updatedAt ?? pending.updatedAt,
          baseSnap
        );
      }
      void flushSave({ keepalive: true });
    };
    const onHidden = () => {
      if (document.visibilityState === "hidden") persistIfOversized();
    };
    const onPageHide = () => persistIfOversized();
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [flushSave]);

  const { syncDirtyOfflineBoards } = useOfflineSyncAndRefresh({
    authState,
    bootPending,
    isOffline,
    boardRef,
    isOfflineRef,
    isEditingRef,
    inFlightSaveRef,
    pendingSaveRef,
    failedSaveBoardRef,
    lockedDraftRef,
    authUserRef,
    serverVersionRef,
    serverBaseBoardRef,
    setAuthState,
    setBoards,
    setIsOffline,
    setSaveState,
    setConflictRemoteBoard,
    syncServerVersion,
    syncValidPath,
    showToast,
  });

  const mutateBoard = useCallback(
    (
      updater: (draft: Board) => Board,
      opts: { recordHistory?: boolean; save?: boolean } = { recordHistory: true, save: true }
    ) => {
      const prev = useBoardStore.getState().board;
      if (!prev) return;
      const next = updater(prev);
      boardRef.current = next;
      if (opts.recordHistory === false) setBoardSilent(next);
      else setBoard(next);

      const localSummary = computeLocalBoardSummary(next);
      setBoards((curBoards) =>
        curBoards.some((b) => b.id === localSummary.id)
          ? curBoards.map((b) => (b.id === localSummary.id ? localSummary : b))
          : curBoards
      );
      if (opts.save !== false) {
        if (isDemoMode()) {
          scheduleSave(next);
          return;
        }
        const known = serverVersionRef.current.get(next.id);
        const baseSnap = serverBaseBoardRef.current.get(next.id);
        if (isOfflineRef.current || !navigator.onLine) {
          markBoardDirtyOffline(next, known?.rev ?? next.rev, known?.updatedAt ?? next.updatedAt, baseSnap, {
            summary: localSummary,
          });
          broadcastTabSync({ type: "board_dirty", boardId: next.id });
          setIsOffline(true);
          setSaveState("saving");
        } else {
          // Write-ahead dirty registration protects >58KB online edits if page closes mid-debounce/in-flight.
          markBoardDirtyOffline(next, known?.rev ?? next.rev, known?.updatedAt ?? next.updatedAt, baseSnap, {
            idbOnly: true,
            summary: localSummary,
          });
          scheduleSave(next);
        }
      } else if (!isDemoMode()) {
        saveOfflineBoard(next, { summary: localSummary });
      }
    },
    [scheduleSave, setBoard, setBoards, setIsOffline, setSaveState]
  );

  const {
    handleUndo,
    handleRedo,
    handleResolveConflictLoadRemote,
    handleResolveConflictForceLocal,
    handleResolveConflictMergeLocal,
  } = useBoardHistoryAndConflict({
    boardRef,
    isOfflineRef,
    pendingSaveRef,
    serverVersionRef,
    serverBaseBoardRef,
    syncServerVersion,
    syncValidPath,
    scheduleSave,
    flushSave,
    setIsOffline,
    setSaveState,
    setConflictRemoteBoard,
    onClearSelectionAndEditing,
    showToast,
  });

  const cancelPendingSave = useCallback(() => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    pendingSaveRef.current = null;
  }, []);

  return {
    board,
    boards,
    boardRef,
    saveState,
    isOffline,
    isOfflineRef,
    conflictRemoteBoard,
    conflictBaseBoard,
    canUndo,
    canRedo,
    lockedDraftRef,
    failedSaveBoardRef,
    syncServerVersion,
    clearServerVersionCache,
    flushSave,
    scheduleSave,
    cancelPendingSave,
    syncDirtyOfflineBoards,
    mutateBoard,
    handleUndo,
    handleRedo,
    handleResolveConflictLoadRemote,
    handleResolveConflictForceLocal,
    handleResolveConflictMergeLocal,
  };
}
