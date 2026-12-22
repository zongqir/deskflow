import { useCallback, useState } from "react";
import type {
  Board,
  BoardBacklink,
  BoardSummary,
  CanvasLayer,
  CardNode,
  CardPortalRef,
  SearchHit,
  ViewportState,
} from "../../shared/types.js";
import { escapeHtmlText } from "../../shared/sanitize.js";
import { t } from "../../shared/i18n/index.js";
import { api } from "../api/client.js";
import { createId } from "../utils/id.js";
import {
  collectPlacementObstacles,
  findNonOverlappingWorldPos,
  getVisiblePlacementNodes,
  resolvePortalView,
  updateLayerAtPath,
  type PortalReturnEntry,
} from "../domain/index.js";
import { usePortalRelations } from "./usePortalRelations.js";
import type { ToastOptions } from "./useSessionSync.js";

export type PortalPickerTarget =
  | { mode: "create" }
  | { mode: "rebind"; nodeId: string }
  | null;

export interface UsePortalActionsParams {
  board: Board | null;
  boardRef: React.MutableRefObject<Board | null>;
  boards: BoardSummary[];
  path: string[];
  currentLayer: CanvasLayer;
  viewportRef: React.MutableRefObject<ViewportState>;
  isOffline: boolean;
  authReady: boolean;
  bootPending?: boolean;
  mutateBoard: (updater: (draft: Board) => Board) => void;
  setSelectedIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  onSelectBoard: (id: string) => void;
  onJumpToHit: (hit: SearchHit) => void;
  onApplyRestoredBoard: (board: Board, summary: BoardSummary) => void;
  showToast: (text: string, opts?: ToastOptions) => void;
}

export function usePortalActions({
  board,
  boardRef,
  boards,
  path,
  currentLayer,
  viewportRef,
  isOffline,
  authReady,
  bootPending = false,
  mutateBoard,
  setSelectedIds,
  onSelectBoard,
  onJumpToHit,
  onApplyRestoredBoard,
  showToast,
}: UsePortalActionsParams) {
  const {
    relations,
    refreshRelations,
    activeReturn,
    pushReturn,
    popReturn,
    clearReturn,
  } = usePortalRelations({ board, boards, isOffline, authReady, bootPending });

  const [pickerTarget, setPickerTarget] = useState<PortalPickerTarget>(null);

  const openCreatePortalPicker = useCallback(() => setPickerTarget({ mode: "create" }), []);
  const openRebindPortalPicker = useCallback((nodeId: string) => setPickerTarget({ mode: "rebind", nodeId }), []);
  const closePortalPicker = useCallback(() => setPickerTarget(null), []);

  const insertPortalCard = useCallback(
    (ref: CardPortalRef) => {
      const curBoard = boardRef.current;
      if (!curBoard) return;
      if (!ref.nodeId && ref.boardId === curBoard.id) {
        showToast(t("toast.portalNoSelfBoard"));
        return;
      }
      const view = resolvePortalView(ref, boards, relations);
      const cleanRef: CardPortalRef = {
        boardId: ref.boardId,
        ...(ref.nodeId ? { nodeId: ref.nodeId } : {}),
        fallbackTitle: ref.fallbackTitle || view.title,
      };
      const vp = viewportRef.current;
      const prefX = Math.round(-vp.x / vp.scale - 102);
      const prefY = Math.round(-vp.y / vp.scale - 32);
      const pos = findNonOverlappingWorldPos(
        getVisiblePlacementNodes(currentLayer),
        prefX,
        prefY,
        { w: 204, h: cleanRef.nodeId ? 58 : 66 },
        24,
        20,
        collectPlacementObstacles(currentLayer)
      );
      const id = createId("p");
      const title = cleanRef.fallbackTitle || t("portal.crossBoardPortal");
      const newNode: CardNode = {
        id,
        title,
        html: `<p>${escapeHtmlText(title)}</p>`,
        x: pos.x,
        y: pos.y,
        weight: 0,
        flow: "none",
        done: false,
        portal: cleanRef,
        children: { nodes: [], edges: [] },
      };
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          layer.nodes.push(newNode);
        })
      );
      setSelectedIds(new Set([id]));
      showToast(t("toast.portalCreated", { title }), { undo: true });
      void refreshRelations();
    },
    [boardRef, boards, currentLayer, mutateBoard, path, refreshRelations, relations, setSelectedIds, showToast, viewportRef]
  );

  const bindPortalToNode = useCallback(
    (nodeId: string, ref: CardPortalRef) => {
      const curBoard = boardRef.current;
      if (!curBoard) return;
      if (!ref.nodeId && ref.boardId === curBoard.id) {
        showToast(t("toast.portalNoSelfLink"));
        return;
      }
      const view = resolvePortalView(ref, boards, relations);
      const title = ref.fallbackTitle || view.title;
      const cleanRef: CardPortalRef = {
        boardId: ref.boardId,
        ...(ref.nodeId ? { nodeId: ref.nodeId } : {}),
        fallbackTitle: title,
      };
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const target = layer.nodes.find((n) => n.id === nodeId);
          if (!target) return;
          if (!target.portal && (target.children.nodes.length > 0 || target.title.trim().length > 0)) {
            return;
          }
          target.portal = cleanRef;
          target.title = title;
          target.html = `<p>${escapeHtmlText(title)}</p>`;
        })
      );
      showToast(t("toast.portalRebound", { title }), { undo: true });
      void refreshRelations();
    },
    [boardRef, boards, mutateBoard, path, refreshRelations, relations, showToast]
  );

  const handleSelectPortalFromPicker = useCallback(
    (ref: CardPortalRef) => {
      if (!pickerTarget || pickerTarget.mode === "create") {
        insertPortalCard(ref);
      } else {
        bindPortalToNode(pickerTarget.nodeId, ref);
      }
      setPickerTarget(null);
    },
    [bindPortalToNode, insertPortalCard, pickerTarget]
  );

  const convertPortalToCard = useCallback(
    (nodeId: string) => {
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const target = layer.nodes.find((n) => n.id === nodeId);
          if (!target?.portal) return;
          const view = resolvePortalView(target.portal, boards, relations);
          const title = view.title || target.title || t("common.plainCard");
          delete target.portal;
          target.title = title;
          target.html = `<p>${escapeHtmlText(title)}</p>`;
          if (!target.createdAt) target.createdAt = new Date().toISOString();
        })
      );
      showToast(t("toast.portalConverted"), { undo: true });
      void refreshRelations();
    },
    [boards, mutateBoard, path, refreshRelations, relations, showToast]
  );

  const restorePortalTrash = useCallback(
    async (trashId: string, _nodeId: string) => {
      if (isOffline) {
        showToast(t("toast.offlineNoTrashRestore"));
        return;
      }
      try {
        const res = await api.restoreTrash(trashId);
        onApplyRestoredBoard(res.board, res.summary);
        showToast(t("toast.portalRestored", { name: res.board.name }));
        void refreshRelations();
      } catch (err) {
        showToast(err instanceof Error ? err.message : t("toast.restoreBoardFailed"));
      }
    },
    [isOffline, onApplyRestoredBoard, refreshRelations, showToast]
  );

  const openPortal = useCallback(
    (node: CardNode) => {
      if (!node.portal) return;
      const curBoard = boardRef.current;
      const view = resolvePortalView(node.portal, boards, relations);
      if (view.status === "trashed" && view.trashId) {
        void restorePortalTrash(view.trashId, node.id);
        return;
      }
      if (view.status === "missing") {
        showToast(t("toast.portalBrokenHint"));
        openRebindPortalPicker(node.id);
        return;
      }
      if (curBoard && curBoard.id !== node.portal.boardId) {
        const ret: PortalReturnEntry = {
          boardId: curBoard.id,
          boardName: curBoard.name,
          path: [...path],
          nodeId: node.id,
          viewport: { ...viewportRef.current },
        };
        pushReturn(ret);
      }
      if (node.portal.nodeId) {
        onJumpToHit({
          boardId: node.portal.boardId,
          boardName: view.boardName ?? view.title,
          archived: view.status === "archived",
          nodeId: node.portal.nodeId,
          path: view.cardPath ?? [],
          trail: view.cardTrail ?? [],
          title: view.title,
          snippet: "",
          weight: view.cardWeight ?? 0,
          flow: view.cardFlow ?? "none",
          done: Boolean(view.cardDone),
          urgent: false,
          overdue: false,
        });
      } else {
        onSelectBoard(node.portal.boardId);
      }
    },
    [boardRef, boards, onJumpToHit, onSelectBoard, openRebindPortalPicker, path, pushReturn, relations, restorePortalTrash, showToast, viewportRef]
  );

  const returnToSourceBoard = useCallback(() => {
    const entry = popReturn();
    if (!entry) return;
    if (entry.nodeId) {
      onJumpToHit({
        boardId: entry.boardId,
        boardName: entry.boardName,
        archived: false,
        nodeId: entry.nodeId,
        path: entry.path,
        trail: [],
        title: entry.boardName,
        snippet: "",
        weight: 0,
        flow: "none",
        done: false,
        urgent: false,
        overdue: false,
      });
    } else {
      onSelectBoard(entry.boardId);
    }
  }, [onJumpToHit, onSelectBoard, popReturn]);

  const jumpToBacklink = useCallback(
    (bl: BoardBacklink) => {
      const curBoard = boardRef.current;
      if (curBoard && curBoard.id !== bl.fromBoardId) {
        pushReturn({
          boardId: curBoard.id,
          boardName: curBoard.name,
          path: [...path],
          viewport: { ...viewportRef.current },
        });
      }
      onJumpToHit({
        boardId: bl.fromBoardId,
        boardName: bl.fromBoardName,
        archived: false,
        nodeId: bl.fromNodeId,
        path: bl.fromPath,
        trail: [],
        title: bl.fromNodeTitle,
        snippet: "",
        weight: 0,
        flow: "none",
        done: false,
        urgent: false,
        overdue: false,
      });
    },
    [boardRef, onJumpToHit, path, pushReturn, viewportRef]
  );

  return {
    relations,
    backlinks: relations?.backlinks ?? [],
    activeReturn,
    clearReturn,
    pickerTarget,
    openCreatePortalPicker,
    openRebindPortalPicker,
    closePortalPicker,
    handleSelectPortalFromPicker,
    insertPortalCard,
    convertPortalToCard,
    restorePortalTrash,
    openPortal,
    returnToSourceBoard,
    jumpToBacklink,
  };
}
