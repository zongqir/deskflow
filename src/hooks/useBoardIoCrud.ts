import { useCallback } from "react";
import type { Board, BoardSummary } from "../../shared/types.js";
import { api, ApiError } from "../api/client.js";
import { isDemoMode } from "../api/demoState.js";
import { saveOfflineBoard } from "../domain/index.js";
import { clearBoardHistory, setBoardSilent, useBoardStore } from "../store/useBoardStore.js";
import type { ToastOptions } from "./useBoardSync.js";
import { exportSingleBoardJson, triggerBlobDownload } from "./boardCrudHelpers.js";
import { broadcastTabSync } from "./useTabBroadcast.js";

export interface UseBoardIoCrudParams {
  boardRef: React.MutableRefObject<Board | null>;
  isOfflineRef: React.MutableRefObject<boolean>;
  pathRef: React.MutableRefObject<string[]>;
  syncServerVersion: (board: Board) => void;
  flushSave: () => Promise<void>;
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
        showToast("保存盘面排序失败");
      }
    },
    [isOfflineRef, setBoards, showToast]
  );

  const handleDuplicateBoard = useCallback(
    async (id: string, opts?: { asTemplate?: boolean }) => {
      if (isOfflineRef.current) {
        showToast("离线模式暂不支持复制盘面");
        return;
      }
      try {
        if (boardRef.current?.id === id) await flushSave();
        const res = await api.duplicateBoard(id, opts);
        if (!isDemoMode()) broadcastTabSync({ type: "boards_changed" });
        onApplyRestoredBoard(res.board, res.summary, {
          activate: true,
          toastText: opts?.asTemplate
            ? `已按模板结构新建「${res.board.name}」`
            : `已复制为「${res.board.name}」`,
        });
      } catch {
        showToast("复制盘面失败");
      }
    },
    [boardRef, flushSave, isOfflineRef, onApplyRestoredBoard, showToast]
  );

  const handleExportBoardJson = useCallback(
    async (id: string) => {
      try {
        const name = await exportSingleBoardJson(id, boardRef.current, isOfflineRef.current);
        if (!name) {
          showToast("无法读取该盘面内容");
          return;
        }
        showToast(`已导出「${name}」JSON`);
      } catch {
        showToast("导出 JSON 失败");
      }
    },
    [boardRef, isOfflineRef, showToast]
  );

  const handleImportBoardJson = useCallback(
    async (file: File) => {
      if (isOfflineRef.current) {
        showToast("离线模式暂不支持导入盘面");
        return;
      }
      try {
        const isZip =
          file.name.toLowerCase().endsWith(".zip") ||
          file.type === "application/zip" ||
          file.type === "application/x-zip-compressed";
        if (isZip) {
          if (isDemoMode()) {
            showToast("本地模式仅支持导入单个 .json 盘面");
            return;
          }
          await flushSave();
          const res = await api.importWorkspaceZip(file);
          setBoards(res.boards);
          broadcastTabSync({ type: "boards_changed" });
          onApplyRestoredBoard(res.activeBoard, res.activeSummary, {
            activate: true,
            toastText: `已从全库备份恢复 ${res.importedCount} 张盘面`,
          });
          return;
        }
        const text = await file.text();
        const parsed = JSON.parse(text) as Partial<Board>;
        if (!parsed || typeof parsed !== "object" || !parsed.root || !Array.isArray(parsed.root.nodes)) {
          showToast("文件格式不合法：需要有效的 DeskFlow JSON 或 ZIP 备份");
          return;
        }
        await flushSave();
        const res = await api.importBoard(parsed);
        if (!isDemoMode()) broadcastTabSync({ type: "boards_changed" });
        onApplyRestoredBoard(res.board, res.summary, {
          activate: true,
          toastText: `已导入「${res.board.name}」`,
        });
      } catch {
        showToast("导入失败：请确认选择的是有效的 DeskFlow JSON 或 ZIP 文件");
      }
    },
    [flushSave, isOfflineRef, onApplyRestoredBoard, setBoards, showToast]
  );

  const handleExportWorkspaceZip = useCallback(async () => {
    if (isOfflineRef.current) {
      showToast("离线模式暂不支持打包导出全库");
      return;
    }
    try {
      await flushSave();
      const blob = await api.exportWorkspaceZip();
      const today = new Date().toISOString().slice(0, 10);
      triggerBlobDownload(blob, `deskflow-workspace-${today}.zip`);
      showToast("已打包导出全部盘面 (ZIP)");
    } catch {
      showToast("全库打包导出失败");
    }
  }, [flushSave, isOfflineRef, showToast]);

  const handleTransferCards = useCallback(
    async (nodeIds: string[], targetBoardId: string) => {
      const cur = boardRef.current;
      if (!cur || nodeIds.length === 0) return;
      if (isOfflineRef.current || !navigator.onLine) {
        showToast("离线模式暂不支持跨盘移动卡片");
        return;
      }
      try {
        await flushSave();
        const res = await api.transferCards(cur.id, {
          path: pathRef.current,
          nodeIds,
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
        showToast(`已将 ${res.movedCount} 张卡片移至「${res.targetSummary.name}」`, {
          actionLabel: "去查看",
          onAction: () => void onSelectBoard(targetBoardId),
        });
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          showToast("源盘面已在其他设备更新，请刷新后再移动");
        } else {
          showToast("跨盘移动卡片失败，请稍后重试");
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
