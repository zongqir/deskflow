import { useCallback } from "react";
import type { Board, BoardSummary } from "../../shared/types.js";
import { t } from "../../shared/i18n/index.js";
import { api, ApiError } from "../api/client.js";
import { isDemoMode } from "../api/demoState.js";
import { getFoldedSubtreeIdsForNodes, resolveLayerChain, saveOfflineBoard } from "../domain/index.js";
import { clearBoardHistory, setBoardSilent, useBoardStore } from "../store/useBoardStore.js";
import type { ToastOptions } from "./useBoardSync.js";
import { exportSingleBoardJson, triggerBlobDownload } from "./boardCrudHelpers.js";
import { broadcastTabSync } from "./useTabBroadcast.js";

export interface UseBoardIoCrudParams {
  boardRef: React.MutableRefObject<Board | null>;
  isOfflineRef: React.MutableRefObject<boolean>;
  pathRef: React.MutableRefObject<string[]>;
  syncServerVersion: (board: Board) => void;
  flushSave: () => Promise<unknown>;
  onSelectBoard: (id: string) => Promise<void>;
  onApplyRestoredBoard: (
    restored: Board,
    summary: BoardSummary,
    opts: { activate: boolean; toastText: string }
  ) => void;
  showToast: (text: string, opts?: ToastOptions) => void;
}

export function useBoardIoCrud({
  boardRef,
  isOfflineRef,
  pathRef,
  syncServerVersion,
  flushSave,
  onSelectBoard,
  onApplyRestoredBoard,
  showToast,
}: UseBoardIoCrudParams) {
  const setBoards = useBoardStore((s) => s.setBoards);

  const handleReorderBoards = useCallback(
    async (order: string[]) => {
      if (isOfflineRef.current) return;
      setBoards((prev) => {
        const byId = new Map(prev.map((b) => [b.id, b]));
        const next: BoardSummary[] = [];
        const seen = new Set<string>();
        for (const id of order) {
          const item = byId.get(id);
          if (item && !seen.has(id)) {
            seen.add(id);
            next.push(item);
          }
        }
        for (const b of prev) {
          if (!seen.has(b.id)) next.push(b);
        }
        return next;
      });
      try {
        const res = await api.reorderBoards(order);
        setBoards(res.boards);
        if (!isDemoMode()) broadcastTabSync({ type: "boards_changed" });
      } catch {
        showToast(t("toast.reorderFailed"));
      }
    },
    [isOfflineRef, setBoards, showToast]
  );

  const handleDuplicateBoard = useCallback(
    async (id: string, opts?: { asTemplate?: boolean }) => {
      if (isOfflineRef.current) {
        showToast(t("toast.offlineNoDuplicate"));
        return;
      }
      try {
        if (boardRef.current?.id === id) await flushSave();
        const res = await api.duplicateBoard(id, opts);
        if (!isDemoMode()) broadcastTabSync({ type: "boards_changed" });
        onApplyRestoredBoard(res.board, res.summary, {
          activate: true,
          toastText: opts?.asTemplate
            ? t("toast.duplicatedTemplate", { name: res.board.name })
            : t("toast.duplicatedBoard", { name: res.board.name }),
        });
      } catch {
        showToast(t("toast.duplicateFailed"));
      }
    },
    [boardRef, flushSave, isOfflineRef, onApplyRestoredBoard, showToast]
  );

  const handleExportBoardJson = useCallback(
    async (id: string) => {
      try {
        const name = await exportSingleBoardJson(id, boardRef.current, isOfflineRef.current);
        if (!name) {
          showToast(t("toast.readBoardFailed"));
          return;
        }
        showToast(t("toast.exportedJson", { name }));
      } catch {
        showToast(t("toast.exportJsonFailed"));
      }
    },
    [boardRef, isOfflineRef, showToast]
  );

  const handleImportBoardJson = useCallback(
    async (file: File) => {
      if (isOfflineRef.current) {
        showToast(t("toast.offlineNoImport"));
        return;
      }
      try {
        const isZip =
          file.name.toLowerCase().endsWith(".zip") ||
          file.type === "application/zip" ||
          file.type === "application/x-zip-compressed";
        if (isZip) {
          if (isDemoMode()) {
            showToast(t("toast.demoJsonOnly"));
            return;
          }
          await flushSave();
          const res = await api.importWorkspaceZip(file);
          setBoards(res.boards);
          broadcastTabSync({ type: "boards_changed" });
          onApplyRestoredBoard(res.activeBoard, res.activeSummary, {
            activate: true,
            toastText: t("toast.importedZip", { count: res.importedCount }),
          });
          return;
        }
        const text = await file.text();
        const parsed = JSON.parse(text) as Partial<Board>;
        if (!parsed || typeof parsed !== "object" || !parsed.root || !Array.isArray(parsed.root.nodes)) {
          showToast(t("toast.invalidImportFile"));
          return;
        }
        await flushSave();
        const res = await api.importBoard(parsed);
        if (!isDemoMode()) broadcastTabSync({ type: "boards_changed" });
        onApplyRestoredBoard(res.board, res.summary, {
          activate: true,
          toastText: t("toast.importedBoard", { name: res.board.name }),
        });
      } catch {
        showToast(t("toast.importFailed"));
      }
    },
    [flushSave, isOfflineRef, onApplyRestoredBoard, setBoards, showToast]
  );

  const handleExportWorkspaceZip = useCallback(async () => {
    if (isOfflineRef.current) {
      showToast(t("toast.offlineNoExportAll"));
      return;
    }
    try {
      await flushSave();
      const blob = await api.exportWorkspaceZip();
      const today = new Date().toISOString().slice(0, 10);
      triggerBlobDownload(blob, `deskflow-workspace-${today}.zip`);
      showToast(t("toast.exportedZip"));
    } catch {
      showToast(t("toast.exportZipFailed"));
    }
  }, [flushSave, isOfflineRef, showToast]);

  const handleTransferCards = useCallback(
    async (nodeIds: string[], targetBoardId: string) => {
      const cur = boardRef.current;
      if (!cur || nodeIds.length === 0) return;
      if (isOfflineRef.current || !navigator.onLine) {
        showToast(t("toast.offlineNoMove"));
        return;
      }
      try {
        await flushSave();
        const curLayer = boardRef.current
          ? resolveLayerChain(boardRef.current, pathRef.current).at(-1)?.layer
          : undefined;
        const expandedIds = new Set<string>(nodeIds);
        if (curLayer) {
          for (const hiddenList of getFoldedSubtreeIdsForNodes(curLayer, nodeIds).values()) {
            for (const hid of hiddenList) expandedIds.add(hid);
          }
        }
        const res = await api.transferCards(cur.id, {
          path: pathRef.current,
          nodeIds: Array.from(expandedIds),
          targetBoardId,
          sourceExpectedRev: boardRef.current?.rev,
        });
        syncServerVersion(res.sourceBoard);
        saveOfflineBoard(res.sourceBoard);
        if (res.targetBoard) {
          syncServerVersion(res.targetBoard);
          saveOfflineBoard(res.targetBoard);
        }
        clearBoardHistory();
        boardRef.current = res.sourceBoard;
        setBoardSilent(res.sourceBoard);
        setBoards((prev) =>
          prev.map((b) =>
            b.id === res.sourceSummary.id
              ? res.sourceSummary
              : b.id === res.targetSummary.id
                ? res.targetSummary
                : b
          )
        );
        broadcastTabSync({ type: "board_saved", boardId: res.sourceBoard.id, rev: res.sourceBoard.rev });
        if (res.targetBoard) {
          broadcastTabSync({ type: "board_saved", boardId: res.targetBoard.id, rev: res.targetBoard.rev });
        }
        broadcastTabSync({ type: "boards_changed" });
        showToast(t("toast.movedCards", { count: res.movedCount, name: res.targetSummary.name }), {
          actionLabel: t("toast.goView"),
          onAction: () => void onSelectBoard(targetBoardId),
        });
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          showToast(t("toast.moveConflict"));
        } else {
          showToast(t("toast.moveFailed"));
        }
      }
    },
    [boardRef, flushSave, isOfflineRef, onSelectBoard, pathRef, setBoards, showToast, syncServerVersion]
  );

  return {
    handleReorderBoards,
    handleDuplicateBoard,
    handleExportBoardJson,
    handleExportWorkspaceZip,
    handleImportBoardJson,
    handleTransferCards,
  };
}
