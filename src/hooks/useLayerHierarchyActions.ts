import { useCallback } from "react";
import type { Board, CanvasLayer, SweptItem, ViewportState } from "../../shared/types.js";
import { extractTitleFromHtml } from "../../shared/markdown.js";
import { t } from "../../shared/i18n/index.js";
import { createId } from "../utils/id.js";
import { useWorkspaceUiStore } from "../store/useWorkspaceUiStore.js";
import {
  absorbNodesIntoCard,
  alignNodesCleanly,
  deleteNodesPreservingTrees,
  getFoldedSubtreeIdsForNodes,
  moveNodesToAncestorLayer,
  updateLayerAtPath,
  wrapNodesIntoNewParentCard,
  type CardBoxSize,
  type LayerBreadcrumb,
} from "../domain/index.js";
export interface UseLayerHierarchyActionsParams {
  preSpotlightVpRef: React.MutableRefObject<ViewportState | null>;
  path: string[];
  crumbs: LayerBreadcrumb[];
  currentLayer: CanvasLayer;
  measureCurrentLayerBoxes: () => Map<string, CardBoxSize>;
  mutateBoard: (updater: (draft: Board) => Board) => void;
}

export function useLayerHierarchyActions({
  preSpotlightVpRef,
  path,
  crumbs,
  currentLayer,
  measureCurrentLayerBoxes,
  mutateBoard,
}: UseLayerHierarchyActionsParams) {
  const handlePromoteNodesToAncestor = useCallback(
    (targetDepth: number, ids: string[]) => {
      const targetName = crumbs[targetDepth]?.title || t("common.upperCanvas");
      mutateBoard((prev) => moveNodesToAncestorLayer(prev, path, targetDepth, ids));
      const ui = useWorkspaceUiStore.getState();
      ui.clearSelection();
      ui.showToast(t("toast.liftedCards", { count: ids.length, target: targetName }));
    },
    [crumbs, mutateBoard, path]
  );

  const handleAbsorbNodesIntoCard = useCallback(
    (targetCardId: string, ids: string[]) => {
      const targetTitle = currentLayer.nodes.find((n) => n.id === targetCardId)?.title || t("common.targetCard");
      mutateBoard((prev) => absorbNodesIntoCard(prev, path, targetCardId, ids));
      const ui = useWorkspaceUiStore.getState();
      ui.clearSelection();
      ui.showToast(t("toast.tuckedCards", { count: ids.length, target: targetTitle }));
    },
    [currentLayer.nodes, mutateBoard, path]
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
        useWorkspaceUiStore.getState().showToast(
          dir === "horizontal"
            ? t("toast.alignedHoriz", { count: ids.length })
            : t("toast.alignedVert", { count: ids.length }),
          { undo: true }
        );
      }
    },
    [measureCurrentLayerBoxes, mutateBoard, path]
  );

  const handleWrapNodesIntoParent = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const expanded = new Set<string>(ids);
      for (const hiddenList of getFoldedSubtreeIdsForNodes(currentLayer, ids).values()) {
        for (const hid of hiddenList) expanded.add(hid);
      }
      const wrappedIds = Array.from(expanded);
      const newParentId = createId("n");
      mutateBoard((prev) => wrapNodesIntoNewParentCard(prev, path, wrappedIds, newParentId));
      const ui = useWorkspaceUiStore.getState();
      ui.beginNewCardEdit(newParentId);
      ui.showToast(t("toast.wrappedParent", { count: wrappedIds.length }), { undo: true });
    },
    [currentLayer, mutateBoard, path]
  );

  const handleSweepDone = useCallback(() => {
    const doneNodes = currentLayer.nodes.filter((n) => n.done);
    if (doneNodes.length === 0) return;
    const kill = new Set(doneNodes.map((n) => n.id));
    const scopeTrail = crumbs.slice(1).map((c) => c.title);
    const nowIso = new Date().toISOString();
    const logEntries: SweptItem[] = doneNodes.map((n) => ({
      title: n.title || extractTitleFromHtml(n.html, t("common.completedItem")),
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
    const ui = useWorkspaceUiStore.getState();
    ui.clearSelection();
    if (ui.spotlightNodeId && kill.has(ui.spotlightNodeId)) {
      ui.setSpotlightNodeId(null);
      preSpotlightVpRef.current = null;
    }
    ui.showToast(t("toast.sweptDone", { count: doneNodes.length }), { undo: true });
  }, [crumbs, currentLayer.nodes, measureCurrentLayerBoxes, mutateBoard, path, preSpotlightVpRef]);

  return {
    handlePromoteNodesToAncestor,
    handleAbsorbNodesIntoCard,
    handleAlignNodesBatch,
    handleWrapNodesIntoParent,
    handleSweepDone,
  };
}
