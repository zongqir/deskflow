import { useCallback } from "react";
import type { Board, BoardSummary, SearchHit, ViewportState } from "../../shared/types.js";
import { t } from "../../shared/i18n/index.js";
import { api } from "../api/client.js";
import { isDemoMode } from "../api/demoState.js";
import {
  computeLocalBoardSummary,
  estimateCardBox,
  getBoardDirtyEntry,
  getCollapsedAncestorsForNode,
  loadOfflineBoard,
  markBoardDirtyOffline,
  removeOfflineBoard,
  resolveLayerChain,
  resolveNodeFoldState,
  revealHiddenNodeInLayer,
  saveOfflineBoard,
  updateLayerAtPath,
} from "../domain/index.js";
import { clearBoardHistory, setBoardSilent, useBoardStore } from "../store/useBoardStore.js";
import type { ToastOptions } from "./useBoardSync.js";
import {
  buildOfflineBlankBoard,
  toggleNodeDoneOffline,
  updateBoardMetaOffline,
} from "./boardCrudHelpers.js";
import { useBoardIoCrud } from "./useBoardIoCrud.js";
import { broadcastTabSync } from "./useTabBroadcast.js";

export interface UseBoardCrudParams {
  boardRef: React.MutableRefObject<Board | null>;
  isOfflineRef: React.MutableRefObject<boolean>;
  pathRef: React.MutableRefObject<string[]>;
  setPath: React.Dispatch<React.SetStateAction<string[]>>;
  pendingFocusNodeIdRef: React.MutableRefObject<string | null>;
  syncServerVersion: (board: Board) => void;
  flushSave: () => Promise<unknown>;
  cancelPendingSave: () => void;
  mutateBoard: (
    updater: (draft: Board) => Board,
    opts?: { recordHistory?: boolean; save?: boolean }
  ) => void;
  onInitBoardViewport?: (board: Board, opts?: { forceIfUnmoved?: boolean }) => void;
  onViewportChange: (vp: ViewportState) => void;
  onResetCanvasUi: () => void;
  triggerPop: (id: string) => void;
  showToast: (text: string, opts?: ToastOptions) => void;
}

export function useBoardCrud({
  boardRef,
  isOfflineRef,
  pathRef,
  setPath,
  pendingFocusNodeIdRef,
  syncServerVersion,
  flushSave,
  cancelPendingSave,
  mutateBoard,
  onInitBoardViewport,
  onViewportChange,
  onResetCanvasUi,
  triggerPop,
  showToast,
}: UseBoardCrudParams) {
  const setBoards = useBoardStore((s) => s.setBoards);
  const setSaveState = useBoardStore((s) => s.setSaveState);
  const setIsOffline = useBoardStore((s) => s.setIsOffline);
  const setConflictRemoteBoard = useBoardStore((s) => s.setConflictRemoteBoard);

  const handleSelectBoard = useCallback(
    async (id: string) => {
      try {
        await flushSave();
        const demo = isDemoMode();
        const dirtyEntry = demo ? null : getBoardDirtyEntry(id);
        let loaded: Board | null = null;
        if (!isOfflineRef.current || demo) {
          try {
            loaded = await api.getBoard(id);
            await api.setActiveBoard(id);
            if (!demo && !dirtyEntry) {
              saveOfflineBoard(loaded);
            }
          } catch {
            loaded = demo ? null : loadOfflineBoard(id);
            if (loaded) setIsOffline(true);
          }
        } else {
          loaded = loadOfflineBoard(id);
        }
        if (!loaded && !dirtyEntry) {
          showToast(isOfflineRef.current ? t("toast.offlineBoardNotCached") : t("toast.switchBoardFailed"));
          return;
        }
        if (loaded) syncServerVersion(loaded);
        const displayBoard = dirtyEntry ? dirtyEntry.board : loaded!;
        clearBoardHistory();
        boardRef.current = displayBoard;
        setBoardSilent(displayBoard);
        if (dirtyEntry?.conflictRemote) {
          setConflictRemoteBoard(loaded ?? dirtyEntry.conflictRemote, dirtyEntry.baseBoard ?? null);
          setSaveState("error");
          showToast(t("toast.unresolvedConflict"));
        } else {
          setConflictRemoteBoard(null);
        }
        onResetCanvasUi();
        const url = new URL(window.location.href);
        if (url.searchParams.has("board")) {
          url.searchParams.set("board", displayBoard.id);
          window.history.replaceState(null, "", url.toString());
        }
      } catch {
        showToast(t("toast.switchBoardFailed"));
      }
    },
    [boardRef, flushSave, isOfflineRef, onResetCanvasUi, setConflictRemoteBoard, setIsOffline, setSaveState, showToast, syncServerVersion]
  );

  const handleCreateBoard = useCallback(async (): Promise<Board | null> => {
    const demo = isDemoMode();
    if (!demo && (isOfflineRef.current || !navigator.onLine)) {
      const created = buildOfflineBlankBoard();
      const summary = computeLocalBoardSummary(created);
      markBoardDirtyOffline(created, undefined, "");
      clearBoardHistory();
      setBoards((prev) => [summary, ...prev]);
      boardRef.current = created;
      setBoardSilent(created);
      setConflictRemoteBoard(null);
      setIsOffline(true);
      setSaveState("saving");
      onResetCanvasUi();
      broadcastTabSync({ type: "boards_changed" });
      showToast(t("toast.createdBoardOffline", { name: created.name }));
      return created;
    }
    try {
      await flushSave();
      const { board: created, summary } = await api.createBoard();
      syncServerVersion(created);
      if (!demo) saveOfflineBoard(created);
      clearBoardHistory();
      setBoards((prev) => [summary, ...prev]);
      boardRef.current = created;
      setBoardSilent(created);
      setConflictRemoteBoard(null);
      onResetCanvasUi();
      if (!demo) broadcastTabSync({ type: "boards_changed" });
      showToast(t("toast.createdBoard", { name: created.name }));
      return created;
    } catch {
      showToast(t("toast.createBoardFailed"));
      return null;
    }
  }, [boardRef, flushSave, isOfflineRef, onResetCanvasUi, setBoards, setConflictRemoteBoard, setIsOffline, setSaveState, showToast, syncServerVersion]);

  const handleRenameBoard = useCallback(
    async (id: string, name: string) => {
      const cleanName = name.trim();
      if (!cleanName) return;
      const demo = isDemoMode();
      if (!demo && (isOfflineRef.current || !navigator.onLine)) {
        const res = updateBoardMetaOffline(id, boardRef.current, { name: cleanName });
        if (!res) {
          showToast(t("toast.offlineCacheMissing"));
          return;
        }
        setBoards((prev) => prev.map((b) => (b.id === id ? res.summary : b)));
        if (boardRef.current?.id === id) {
          boardRef.current = res.updated;
          setBoardSilent(res.updated);
        }
        setIsOffline(true);
        setSaveState("saving");
        broadcastTabSync({ type: "boards_changed" });
        showToast(t("toast.renamedOffline"));
        return;
      }
      try {
        if (boardRef.current?.id === id) await flushSave();
        const { board: saved, summary } = await api.saveBoard(id, { name: cleanName });
        syncServerVersion(saved);
        if (!demo) saveOfflineBoard(saved);
        setBoards((prev) => prev.map((b) => (b.id === id ? summary : b)));
        if (boardRef.current?.id === id) {
          boardRef.current = saved;
          setBoardSilent(saved);
        }
        if (!demo) broadcastTabSync({ type: "boards_changed" });
      } catch {
        showToast(t("toast.renameFailed"));
      }
    },
    [boardRef, flushSave, isOfflineRef, setBoards, setIsOffline, setSaveState, showToast, syncServerVersion]
  );

  const handleToggleArchive = useCallback(
    async (id: string, archived: boolean) => {
      const demo = isDemoMode();
      if (!demo && (isOfflineRef.current || !navigator.onLine)) {
        const res = updateBoardMetaOffline(id, boardRef.current, { archived });
        if (!res) {
          showToast(t("toast.offlineCacheMissing"));
          return;
        }
        setBoards((prev) => prev.map((b) => (b.id === id ? res.summary : b)));
        if (boardRef.current?.id === id) {
          boardRef.current = res.updated;
          setBoardSilent(res.updated);
        }
        setIsOffline(true);
        setSaveState("saving");
        broadcastTabSync({ type: "boards_changed" });
        showToast(archived ? t("toast.archivedOffline") : t("toast.unarchivedOffline"));
        return;
      }
      try {
        if (boardRef.current?.id === id) await flushSave();
        const { board: saved, summary } = await api.saveBoard(id, { archived });
        syncServerVersion(saved);
        if (!demo) saveOfflineBoard(saved);
        setBoards((prev) => prev.map((b) => (b.id === id ? summary : b)));
        if (boardRef.current?.id === id) {
          boardRef.current = saved;
          setBoardSilent(saved);
        }
        if (!demo) broadcastTabSync({ type: "boards_changed" });
        showToast(archived ? t("toast.archived") : t("toast.unarchived"));
      } catch {
        showToast(t("toast.actionFailed"));
      }
    },
    [boardRef, flushSave, isOfflineRef, setBoards, setIsOffline, setSaveState, showToast, syncServerVersion]
  );

  const handleDeleteBoard = useCallback(
    async (id: string) => {
      try {
        if (boardRef.current?.id === id) cancelPendingSave();
        else await flushSave();
        await api.deleteBoard(id);
        if (!isDemoMode()) removeOfflineBoard(id);
        const list = await api.listBoards();
        setBoards(list.boards);
        if (boardRef.current?.id === id) {
          const nextId = list.activeBoardId ?? list.boards[0]?.id;
          if (nextId) {
            const loaded = await api.getBoard(nextId);
            syncServerVersion(loaded);
            clearBoardHistory();
            boardRef.current = loaded;
            setBoardSilent(loaded);
            setPath([]);
            setConflictRemoteBoard(null);
          }
        }
        showToast(t("toast.deletedBoard"));
      } catch {
        showToast(t("toast.deleteFailed"));
      }
    },
    [boardRef, cancelPendingSave, flushSave, setBoards, setConflictRemoteBoard, setPath, showToast, syncServerVersion]
  );

  const handleJumpToSearchHit = useCallback(
    async (
      hit: SearchHit,
      onPrepareJump: () => void,
      onSelectHit: (nodeId: string) => void
    ) => {
      onPrepareJump();
      const revealHitIfHidden = (targetBoard: Board) => {
        const layer = resolveLayerChain(targetBoard, hit.path).at(-1)?.layer;
        if (
          layer &&
          (getCollapsedAncestorsForNode(layer, hit.nodeId).length > 0 ||
            resolveNodeFoldState(layer).hiddenNodeIds.has(hit.nodeId))
        ) {
          mutateBoard((prev) =>
            updateLayerAtPath(prev, hit.path, (l) => {
              revealHiddenNodeInLayer(l, hit.nodeId);
            })
          );
        }
      };
      if (boardRef.current?.id === hit.boardId) {
        const samePath =
          pathRef.current.length === hit.path.length &&
          pathRef.current.every((seg, i) => seg === hit.path[i]);
        if (samePath) {
          const curLayer = resolveLayerChain(boardRef.current, hit.path).at(-1)?.layer;
          const target = curLayer?.nodes.find((n) => n.id === hit.nodeId);
          if (curLayer && target) {
            revealHitIfHidden(boardRef.current);
            const focusTarget =
              resolveLayerChain(boardRef.current, hit.path)
                .at(-1)
                ?.layer.nodes.find((n) => n.id === hit.nodeId) ?? target;
            const box = estimateCardBox(focusTarget);
            onViewportChange({
              scale: 1,
              x: Math.round(-(focusTarget.x + box.w / 2)),
              y: Math.round(-(focusTarget.y + box.h / 2)),
            });
            onSelectHit(focusTarget.id);
            triggerPop(focusTarget.id);
          }
          return;
        }
        revealHitIfHidden(boardRef.current);
        pendingFocusNodeIdRef.current = hit.nodeId;
        setPath(hit.path);
        return;
      }

      try {
        await flushSave();
        const demo = isDemoMode();
        const loaded = !demo && isOfflineRef.current
          ? loadOfflineBoard(hit.boardId)
          : await api.getBoard(hit.boardId);
        if (!loaded) {
          showToast(t("toast.offlineBoardNotCached"));
          return;
        }
        if (!isOfflineRef.current || demo) {
          await api.setActiveBoard(hit.boardId);
          if (!demo) saveOfflineBoard(loaded);
        }
        syncServerVersion(loaded);
        clearBoardHistory();
        pendingFocusNodeIdRef.current = hit.nodeId;
        boardRef.current = loaded;
        setBoardSilent(loaded);
        revealHitIfHidden(loaded);
        setPath(hit.path);
        setConflictRemoteBoard(null);
      } catch {
        const fallback = loadOfflineBoard(hit.boardId);
        if (fallback) {
          syncServerVersion(fallback);
          pendingFocusNodeIdRef.current = hit.nodeId;
          boardRef.current = fallback;
          setBoardSilent(fallback);
          revealHitIfHidden(fallback);
          setPath(hit.path);
          setIsOffline(true);
          return;
        }
        showToast(t("toast.jumpFailed"));
      }
    },
    [
      boardRef,
      flushSave,
      isOfflineRef,
      mutateBoard,
      onViewportChange,
      pathRef,
      pendingFocusNodeIdRef,
      setConflictRemoteBoard,
      setIsOffline,
      setPath,
      showToast,
      syncServerVersion,
      triggerPop,
    ]
  );

  const handleQuickToggleDoneFromPalette = useCallback(
    async (hit: SearchHit) => {
      if (isOfflineRef.current) {
        if (boardRef.current?.id === hit.boardId) {
          mutateBoard((prev) =>
            updateLayerAtPath(prev, hit.path, (layer) => {
              const target = layer.nodes.find((n) => n.id === hit.nodeId);
              if (target) target.done = !target.done;
            })
          );
          showToast(t("toast.toggledDoneOffline", { title: hit.title }));
        } else {
          const res = toggleNodeDoneOffline(hit.boardId, hit.path, hit.nodeId, boardRef.current);
          if (!res) {
            showToast(t("toast.offlineBoardNotCached"));
            return;
          }
          setBoards((prev) => prev.map((b) => (b.id === res.summary.id ? res.summary : b)));
          setSaveState("saving");
          broadcastTabSync({ type: "boards_changed" });
          showToast(t("toast.toggledDoneOffline", { title: hit.title }));
        }
        return;
      }
      if (boardRef.current?.id === hit.boardId) await flushSave();
      const res = await api.quickToggleDone(hit.boardId, hit.path, hit.nodeId);
      syncServerVersion(res.board);
      if (!isDemoMode()) saveOfflineBoard(res.board);
      setBoards((prev) => prev.map((b) => (b.id === res.summary.id ? res.summary : b)));
      if (boardRef.current?.id === res.board.id) {
        boardRef.current = res.board;
        setBoardSilent(res.board);
      }
      showToast(res.done ? t("toast.markedDone", { title: hit.title }) : t("toast.reopenedCard", { title: hit.title }));
    },
    [boardRef, flushSave, isOfflineRef, mutateBoard, setBoards, setSaveState, showToast, syncServerVersion]
  );

  const handleApplyRestoredBoard = useCallback(
    (restored: Board, summary: BoardSummary, opts: { activate: boolean; toastText: string }) => {
      syncServerVersion(restored);
      saveOfflineBoard(restored);
      setBoards((prev) =>
        prev.some((b) => b.id === summary.id)
          ? prev.map((b) => (b.id === summary.id ? summary : b))
          : [summary, ...prev]
      );
      if (opts.activate || boardRef.current?.id === restored.id) {
        clearBoardHistory();
        boardRef.current = restored;
        setBoardSilent(restored);
        setConflictRemoteBoard(null);
        setSaveState("saved");
        onResetCanvasUi();
        onInitBoardViewport?.(restored);
      }
      showToast(opts.toastText);
    },
    [boardRef, onInitBoardViewport, onResetCanvasUi, setBoards, setConflictRemoteBoard, setSaveState, showToast, syncServerVersion]
  );

  const io = useBoardIoCrud({
    boardRef,
    isOfflineRef,
    pathRef,
    syncServerVersion,
    flushSave,
    onSelectBoard: handleSelectBoard,
    onApplyRestoredBoard: handleApplyRestoredBoard,
    showToast,
  });

  return {
    handleSelectBoard,
    handleCreateBoard,
    handleRenameBoard,
    handleToggleArchive,
    handleDeleteBoard,
    handleApplyRestoredBoard,
    handleReorderBoards: io.handleReorderBoards,
    handleDuplicateBoard: io.handleDuplicateBoard,
    handleExportBoardJson: io.handleExportBoardJson,
    handleExportWorkspaceZip: io.handleExportWorkspaceZip,
    handleImportBoardJson: io.handleImportBoardJson,
    handleTransferCards: io.handleTransferCards,
    handleJumpToSearchHit,
    handleQuickToggleDoneFromPalette,
  };
}
