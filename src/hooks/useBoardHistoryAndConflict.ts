import { useCallback } from "react";
import type { Board } from "../../shared/types.js";
import { t } from "../../shared/i18n/index.js";
import {
  clearBoardDirtyOffline,
  cloneBoard,
  getBoardDirtyEntry,
  markBoardDirtyOffline,
  saveOfflineBoard,
} from "../domain/index.js";
import {
  clearBoardHistory,
  performBoardRedo,
  performBoardUndo,
  setBoardSilent,
  useBoardStore,
  type SaveState,
} from "../store/useBoardStore.js";
import type { FlushSaveResult, ToastOptions } from "./useBoardSync.js";

export interface UseBoardHistoryAndConflictParams {
  boardRef: React.MutableRefObject<Board | null>;
  isOfflineRef: React.MutableRefObject<boolean>;
  pendingSaveRef: React.MutableRefObject<Board | null>;
  serverVersionRef: React.MutableRefObject<Map<string, { rev?: number; updatedAt: string }>>;
  serverBaseBoardRef: React.MutableRefObject<Map<string, Board>>;
  syncServerVersion: (board: Board) => void;
  syncValidPath: (board: Board) => void;
  scheduleSave: (board: Board) => void;
  flushSave: (opts?: { keepalive?: boolean; force?: boolean }) => Promise<FlushSaveResult>;
  setIsOffline: (offline: boolean) => void;
  setSaveState: (state: SaveState) => void;
  setConflictRemoteBoard: (board: Board | null, base?: Board | null) => void;
  onClearSelectionAndEditing: () => void;
  showToast: (text: string, opts?: ToastOptions) => void;
}

export function useBoardHistoryAndConflict({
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
}: UseBoardHistoryAndConflictParams) {
  const applyRestoredSnapshot = useCallback(
    (restored: Board, toastText: string) => {
      boardRef.current = restored;
      setBoardSilent(restored);
      saveOfflineBoard(restored);
      syncValidPath(restored);
      onClearSelectionAndEditing();
      const known = serverVersionRef.current.get(restored.id);
      const baseSnap = serverBaseBoardRef.current.get(restored.id);
      if (isOfflineRef.current || !navigator.onLine) {
        markBoardDirtyOffline(
          restored,
          known?.rev ?? restored.rev,
          known?.updatedAt ?? restored.updatedAt,
          baseSnap
        );
        setIsOffline(true);
        setSaveState("saving");
      } else {
        markBoardDirtyOffline(
          restored,
          known?.rev ?? restored.rev,
          known?.updatedAt ?? restored.updatedAt,
          baseSnap,
          { idbOnly: true }
        );
        scheduleSave(restored);
      }
      showToast(toastText);
    },
    [
      boardRef,
      isOfflineRef,
      onClearSelectionAndEditing,
      scheduleSave,
      serverBaseBoardRef,
      serverVersionRef,
      setIsOffline,
      setSaveState,
      showToast,
      syncValidPath,
    ]
  );

  const handleUndo = useCallback(() => {
    const cur = useBoardStore.getState().board;
    if (!cur) return;
    const prev = performBoardUndo();
    if (!prev) return;
    applyRestoredSnapshot({ ...prev, rev: cur.rev, updatedAt: cur.updatedAt }, t("toast.undone"));
  }, [applyRestoredSnapshot]);

  const handleRedo = useCallback(() => {
    const cur = useBoardStore.getState().board;
    if (!cur) return;
    const next = performBoardRedo();
    if (!next) return;
    applyRestoredSnapshot({ ...next, rev: cur.rev, updatedAt: cur.updatedAt }, t("toast.redone"));
  }, [applyRestoredSnapshot]);

  const handleResolveConflictLoadRemote = useCallback(() => {
    const remoteSource = useBoardStore.getState().conflictRemoteBoard;
    if (!remoteSource) return;
    const remote = cloneBoard(remoteSource);
    syncServerVersion(remote);
    clearBoardDirtyOffline(remote.id);
    saveOfflineBoard(remote);
    clearBoardHistory();
    boardRef.current = remote;
    setBoardSilent(remote);
    syncValidPath(remote);
    setConflictRemoteBoard(null);
    setSaveState("saved");
    showToast(t("toast.loadedLatest"));
  }, [boardRef, setConflictRemoteBoard, setSaveState, showToast, syncServerVersion, syncValidPath]);

  const handleResolveConflictForceLocal = useCallback(async () => {
    const cur = useBoardStore.getState().board;
    if (!cur) return;
    clearBoardHistory();
    pendingSaveRef.current = cur;
    setConflictRemoteBoard(null);
    setSaveState("saving");
    const result = await flushSave({ force: true });
    if (result === "saved" || result === "merged") {
      showToast(t("toast.overwroteLocal"));
    }
  }, [flushSave, pendingSaveRef, setConflictRemoteBoard, setSaveState, showToast]);

  const handleResolveConflictMergeLocal = useCallback(
    async (choices?: Record<string, "local" | "remote">) => {
      const state = useBoardStore.getState();
      const cur = state.board;
      const remote = state.conflictRemoteBoard;
      const base = state.conflictBaseBoard ?? (cur ? getBoardDirtyEntry(cur.id)?.baseBoard : undefined);
      if (!cur || !remote || !base) return;
      const { threeWayMergeBoard } = await import("../domain/boardMerge.js");
      const { merged } = threeWayMergeBoard(base, cur, remote, { prefer: "local", choices });
      syncServerVersion(remote);
      clearBoardHistory();
      boardRef.current = merged;
      setBoardSilent(merged);
      syncValidPath(merged);
      pendingSaveRef.current = merged;
      setConflictRemoteBoard(null);
      setSaveState("saving");
      const result = await flushSave();
      if (result === "saved" || result === "merged") {
        showToast(t("toast.mergedSaved"));
      }
    },
    [boardRef, flushSave, pendingSaveRef, setConflictRemoteBoard, setSaveState, showToast, syncServerVersion, syncValidPath]
  );

  return {
    handleUndo,
    handleRedo,
    handleResolveConflictLoadRemote,
    handleResolveConflictForceLocal,
    handleResolveConflictMergeLocal,
  };
}
