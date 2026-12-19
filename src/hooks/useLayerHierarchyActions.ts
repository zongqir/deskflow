import { useCallback } from "react";
import type { Board, CanvasLayer, SweptItem, ViewportState } from "../../shared/types.js";
import { extractTitleFromHtml } from "../../shared/markdown.js";
import { createId } from "../utils/id.js";
import {
  absorbNodesIntoCard,
  alignNodesCleanly,
  deleteNodesPreservingTrees,
  moveNodesToAncestorLayer,
  updateLayerAtPath,
  wrapNodesIntoNewParentCard,
  type CardBoxSize,
  type LayerBreadcrumb,
} from "../domain/index.js";
import type { ToastOptions } from "./useSessionSync.js";

export interface UseLayerHierarchyActionsParams {
  preSpotlightVpRef: React.MutableRefObject<ViewportState | null>;
  path: string[];
  crumbs: LayerBreadcrumb[];
  currentLayer: CanvasLayer;
  spotlightNodeId: string | null;
  measureCurrentLayerBoxes: () => Map<string, CardBoxSize>;
  setSelectedIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  setEditingId: React.Dispatch<React.SetStateAction<string | null>>;
  setEditOverrideText: React.Dispatch<React.SetStateAction<string | null>>;
  setNewEditingId: React.Dispatch<React.SetStateAction<string | null>>;
  setSpotlightNodeId: React.Dispatch<React.SetStateAction<string | null>>;
  mutateBoard: (updater: (draft: Board) => Board) => void;
  showToast: (text: string, opts?: ToastOptions) => void;
}

export function useLayerHierarchyActions({
  preSpotlightVpRef,
  path,
  crumbs,
  currentLayer,
  spotlightNodeId,
  measureCurrentLayerBoxes,
  setSelectedIds,
  setEditingId,
  setEditOverrideText,
  setNewEditingId,
  setSpotlightNodeId,
  mutateBoard,
  showToast,
}: UseLayerHierarchyActionsParams) {
  const handlePromoteNodesToAncestor = useCallback(
    (targetDepth: number, ids: string[]) => {
      const targetName = crumbs[targetDepth]?.title || "上层画布";
      mutateBoard((prev) => moveNodesToAncestorLayer(prev, path, targetDepth, ids));
      setSelectedIds(new Set());
      showToast(`已将 ${ids.length} 张卡片提回「${targetName}」`);
    },
    [crumbs, mutateBoard, path, setSelectedIds, showToast]
  );

  const handleAbsorbNodesIntoCard = useCallback(
    (targetCardId: string, ids: string[]) => {
      const targetTitle = currentLayer.nodes.find((n) => n.id === targetCardId)?.title || "目标卡片";
      mutateBoard((prev) => absorbNodesIntoCard(prev, path, targetCardId, ids));
      setSelectedIds(new Set());
      showToast(`已将 ${ids.length} 张卡片收进「${targetTitle}」子画布`);
    },
    [currentLayer.nodes, mutateBoard, path, setSelectedIds, showToast]
  );

  const handleAlignNodesBatch = useCallback(
    (ids: string[]) => {
      if (ids.length < 2) return;
      const boxes = measureCurrentLayerBoxes();
      let dir: "horizontal" | "vertical" | null = null;
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          dir = alignNodesCleanly(layer, ids, boxes);
        })
      );
      if (dir) {
        showToast(
          dir === "horizontal"
            ? `已横向排齐 ${ids.length} 张卡片`
            : `已纵向排齐 ${ids.length} 张卡片`,
          { undo: true }
        );
      }
    },
    [measureCurrentLayerBoxes, mutateBoard, path, showToast]
  );

  const handleWrapNodesIntoParent = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const newParentId = createId("n");
      mutateBoard((prev) => wrapNodesIntoNewParentCard(prev, path, ids, newParentId));
      setSelectedIds(new Set([newParentId]));
      setEditOverrideText(null);
      setEditingId(newParentId);
      setNewEditingId(newParentId);
      showToast(`已将 ${ids.length} 张卡片收进新母卡，请命名`, { undo: true });
    },
    [mutateBoard, path, setEditOverrideText, setEditingId, setNewEditingId, setSelectedIds, showToast]
  );

  const handleSweepDone = useCallback(() => {
    const doneNodes = currentLayer.nodes.filter((n) => n.done);
    if (doneNodes.length === 0) return;
    const kill = new Set(doneNodes.map((n) => n.id));
    const scopeTrail = crumbs.slice(1).map((c) => c.title);
    const nowIso = new Date().toISOString();
    const logEntries: SweptItem[] = doneNodes.map((n) => ({
      title: n.title || extractTitleFromHtml(n.html, "已完成事项"),
      path: scopeTrail,
      sweptAt: nowIso,
      deadline: n.deadline,
      weight: n.weight,
    }));

    const boxes = measureCurrentLayerBoxes();
    mutateBoard((prev) => {
      const updated = updateLayerAtPath(prev, path, (layer) => {
        deleteNodesPreservingTrees(layer, kill, boxes);
      });
      updated.sweptLog = [...logEntries, ...(updated.sweptLog ?? [])].slice(0, 200);
      return updated;
    });
    setSelectedIds(new Set());
    if (spotlightNodeId && kill.has(spotlightNodeId)) {
      setSpotlightNodeId(null);
      preSpotlightVpRef.current = null;
    }
    showToast(`已扫除 ${doneNodes.length} 张已完成卡片（已记入 .md 复盘日志）`, { undo: true });
  }, [
    crumbs,
    currentLayer.nodes,
    measureCurrentLayerBoxes,
    mutateBoard,
    path,
    preSpotlightVpRef,
    setSelectedIds,
    setSpotlightNodeId,
    showToast,
    spotlightNodeId,
  ]);

  return {
    handlePromoteNodesToAncestor,
    handleAbsorbNodesIntoCard,
    handleAlignNodesBatch,
    handleWrapNodesIntoParent,
    handleSweepDone,
  };
}
