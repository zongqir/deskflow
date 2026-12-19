import { useCallback, useEffect, useRef } from "react";
import type { Board, BoardSummary } from "../../shared/types.js";
import { formatIsoDate } from "../../shared/deadline.js";
import { t } from "../../shared/i18n/index.js";
import { api, ApiError, type AuthUserInfo } from "../api/client.js";
import { isDemoMode } from "../api/demoState.js";
import {
  clearBoardDirtyOffline,
  computeLocalBoardSummary,
  getAllDirtyOfflineBoards,
  getPendingSyncDirtyBoards,
  hydrateOfflineCacheFromIdb,
  loadOfflineBoard,
  loadOfflineSession,
  markBoardConflictOffline,
  OFFLINE_QUOTA_WARNING_EVENT,
  saveOfflineBoard,
} from "../domain/index.js";
import { clearBoardHistory, setBoardSilent, useBoardStore, type SaveState } from "../store/useBoardStore.js";
import { isDeterministicClientError, type AuthState, type ToastOptions } from "./useBoardSync.js";
import { tryAutoMergeConflict } from "./conflictMergeHelper.js";
import { broadcastTabSync, useTabBroadcastListener } from "./useTabBroadcast.js";
import { connectBoardEvents } from "./sseClient.js";

export interface UseOfflineSyncAndRefreshParams {
  authState: AuthState;
  bootPending?: boolean;
  isOffline: boolean;
  boardRef: React.MutableRefObject<Board | null>;
  isOfflineRef: React.MutableRefObject<boolean>;
  isEditingRef: React.MutableRefObject<boolean>;
  inFlightSaveRef: React.MutableRefObject<boolean>;
  pendingSaveRef: React.MutableRefObject<Board | null>;
  failedSaveBoardRef: React.MutableRefObject<Board | null>;
  lockedDraftRef: React.MutableRefObject<{ userId: string | null; board: Board } | null>;
  authUserRef: React.MutableRefObject<AuthUserInfo | null>;
  serverVersionRef: React.MutableRefObject<Map<string, { rev?: number; updatedAt: string }>>;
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

/**
 * Background offline-queue replay, real-time SSE & foreground remote rev sync, midnight date rollover,
 * quota warning handling, and service-worker update notifications extracted from `useBoardSync`.
 */
export function useOfflineSyncAndRefresh({
  authState,
  bootPending = false,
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
}: UseOfflineSyncAndRefreshParams) {
  const lastRemoteCheckRef = useRef(0);
  const lastQuotaWarnRef = useRef(0);
  const lastListRefreshRef = useRef(0);

  const syncDirtyOfflineBoards = useCallback(async () => {
    if (isDemoMode()) return;
    const dirtyEntries = getPendingSyncDirtyBoards();
    if (dirtyEntries.length === 0) {
      if (isOfflineRef.current) {
        try {
          const me = await api.authMe(3500);
          if (me.authenticated) {
            setIsOffline(false);
            setSaveState(useBoardStore.getState().conflictRemoteBoard ? "error" : "saved");
          } else {
            setAuthState("locked");
          }
        } catch {
          // still offline
        }
      }
      return;
    }

    let syncedCount = 0;
    let conflictedOtherName: string | null = null;
    for (const entry of dirtyEntries) {
      try {
        const isOfflineCreated = entry.baseRev === undefined && !entry.baseUpdatedAt;
        const res = await api.saveBoard(entry.board.id, {
          ...entry.board,
          expectedRev: isOfflineCreated ? undefined : entry.baseRev,
          expectedUpdatedAt:
            isOfflineCreated || typeof entry.baseRev === "number" ? undefined : entry.baseUpdatedAt,
        });
        syncServerVersion(res.board);
        clearBoardDirtyOffline(res.board.id);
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
              syncServerVersion(outcome.board);
              clearBoardDirtyOffline(outcome.board.id);
              saveOfflineBoard(outcome.board);
              syncedCount += 1;
              setBoards((prev) =>
                prev.some((b) => b.id === outcome.summary.id)
                  ? prev.map((b) => (b.id === outcome.summary.id ? outcome.summary : b))
                  : [outcome.summary, ...prev]
              );
              const cur = useBoardStore.getState().board;
              if (cur && cur.id === outcome.board.id && !isEditingRef.current) {
                boardRef.current = outcome.board;
                setBoardSilent(outcome.board);
                syncValidPath(outcome.board);
                setConflictRemoteBoard(null);
              }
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
  }, [
    authUserRef,
    boardRef,
    failedSaveBoardRef,
    isEditingRef,
    isOfflineRef,
    lockedDraftRef,
    serverBaseBoardRef,
    setAuthState,
    setBoards,
    setConflictRemoteBoard,
    setIsOffline,
    setSaveState,
    showToast,
    syncServerVersion,
    syncValidPath,
  ]);

  const refreshIfRemoteChanged = useCallback(async (bypassCooldown = false) => {
    if (isDemoMode()) return;
    const nowMs = Date.now();
    if (!bypassCooldown && nowMs - lastRemoteCheckRef.current < 1200) return;
    lastRemoteCheckRef.current = nowMs;
    const cur = boardRef.current;
    const isBusy = () =>
      isOfflineRef.current ||
      !navigator.onLine ||
      inFlightSaveRef.current ||
      Boolean(pendingSaveRef.current) ||
      isEditingRef.current ||
      Boolean(useBoardStore.getState().conflictRemoteBoard) ||
      getAllDirtyOfflineBoards().length > 0;
    if (!cur || isBusy()) return;
    try {
      const meta = await api.getBoardMeta(cur.id);
      const knownRev = serverVersionRef.current.get(cur.id)?.rev ?? cur.rev ?? 0;
      if (meta.rev <= knownRev || isBusy()) return;
      const fresh = await api.getBoard(cur.id);
      if (boardRef.current?.id !== fresh.id || isBusy()) return;
      syncServerVersion(fresh);
      saveOfflineBoard(fresh);
      clearBoardHistory();
      boardRef.current = fresh;
      setBoardSilent(fresh);
      syncValidPath(fresh);
      const nextSummary = computeLocalBoardSummary(fresh);
      setBoards((prev) =>
        prev.some((b) => b.id === nextSummary.id)
          ? prev.map((b) => (b.id === nextSummary.id ? nextSummary : b))
          : prev
      );
      setSaveState("saved");
      showToast(t("toast.boardSyncedLatest"));
    } catch {
      // ignore transient foreground probe errors
    }
  }, [
    boardRef,
    inFlightSaveRef,
    isEditingRef,
    isOfflineRef,
    pendingSaveRef,
    serverVersionRef,
    setBoards,
    setSaveState,
    showToast,
    syncServerVersion,
    syncValidPath,
  ]);

  const refreshBoardListSilently = useCallback(async () => {
    if (isDemoMode()) return;
    const nowMs = Date.now();
    if (nowMs - lastListRefreshRef.current < 1500) return;
    lastListRefreshRef.current = nowMs;
    if (isOfflineRef.current || !navigator.onLine) return;
    try {
      const res = await api.listBoards();
      setBoards(res.boards);
    } catch {
      // ignore transient list refresh failures
    }
  }, [isOfflineRef, setBoards]);

  useTabBroadcastListener(authState === "ready" && !isDemoMode(), (msg) => {
    if (msg.type === "logged_out") {
      setAuthState("locked");
      return;
    }
    if (msg.type === "boards_changed") {
      if (isOfflineRef.current || !navigator.onLine) {
        const meta = loadOfflineSession();
        if (meta) setBoards(meta.boards);
      } else {
        void refreshBoardListSilently();
      }
      return;
    }
    const cur = boardRef.current;
    if (msg.type === "board_saved") {
      if (cur && cur.id === msg.boardId) {
        const knownRev = serverVersionRef.current.get(cur.id)?.rev ?? cur.rev ?? 0;
        if (typeof msg.rev !== "number" || msg.rev > knownRev) {
          void refreshIfRemoteChanged(true);
        }
      } else {
        void refreshBoardListSilently();
      }
      return;
    }
    if (msg.type === "board_dirty" && cur && cur.id === msg.boardId && !isEditingRef.current) {
      void hydrateOfflineCacheFromIdb({ force: true, boardId: msg.boardId }).then(() => {
        const fresh = loadOfflineBoard(msg.boardId);
        if (!fresh || boardRef.current?.id !== msg.boardId || isEditingRef.current) return;
        boardRef.current = fresh;
        setBoardSilent(fresh);
        syncValidPath(fresh);
      });
    }
  });

  useEffect(() => {
    if (authState !== "ready" || bootPending || isOffline || isDemoMode() || typeof EventSource === "undefined") return;
    return connectBoardEvents({
      probeAuth: () => api.authMe(3500),
      onReconnect: () => {
        void refreshIfRemoteChanged(true);
        void refreshBoardListSilently();
      },
      onUnauthorized: () => {
        setAuthState("locked");
      },
      onMessage: (msg) => {
        if (msg.type === "ai_job_progress" && msg.jobId) {
          window.dispatchEvent(new CustomEvent("deskflow:ai-job-progress", { detail: msg }));
          return;
        }
        if (msg.type === "boards_changed") {
          void refreshBoardListSilently();
          return;
        }
        if (msg.type === "board_updated" && msg.boardId) {
          const cur = boardRef.current;
          if (cur && cur.id === msg.boardId) {
            const knownRev = serverVersionRef.current.get(cur.id)?.rev ?? cur.rev ?? 0;
            if (typeof msg.rev !== "number" || msg.rev > knownRev) {
              void refreshIfRemoteChanged(true);
            }
          } else {
            void refreshBoardListSilently();
          }
        }
      },
    });
  }, [authState, boardRef, bootPending, isOffline, refreshBoardListSilently, refreshIfRemoteChanged, serverVersionRef, setAuthState]);

  useEffect(() => {
    const id = window.setInterval(() => {
      const today = formatIsoDate(new Date());
      useBoardStore.getState().setDayKey(today);
    }, 60_000);
    const onOnline = () => void syncDirtyOfflineBoards();
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      useBoardStore.getState().setDayKey(formatIsoDate(new Date()));
      if (isOfflineRef.current || getPendingSyncDirtyBoards().length > 0) {
        void syncDirtyOfflineBoards();
      } else {
        void refreshIfRemoteChanged();
      }
    };
    const onFocus = () => {
      if (document.visibilityState === "visible") {
        void refreshIfRemoteChanged();
      }
    };
    const onUpdateAvailable = () => {
      showToast(t("toast.updateAvailable"), { reload: true });
    };
    const onQuotaWarning = () => {
      const nowMs = Date.now();
      if (nowMs - lastQuotaWarnRef.current < 15_000) return;
      lastQuotaWarnRef.current = nowMs;
      showToast(t("toast.storageFull"));
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);
    window.addEventListener("deskflow:update-available", onUpdateAvailable);
    window.addEventListener(OFFLINE_QUOTA_WARNING_EVENT, onQuotaWarning);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("deskflow:update-available", onUpdateAvailable);
      window.removeEventListener(OFFLINE_QUOTA_WARNING_EVENT, onQuotaWarning);
    };
  }, [isOfflineRef, refreshIfRemoteChanged, showToast, syncDirtyOfflineBoards]);

  return { syncDirtyOfflineBoards, refreshIfRemoteChanged };
}
