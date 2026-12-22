import { useCallback, useMemo } from "react";
import type { Board, CanvasLayer, SelectionPaletteOps, ViewportState } from "../../shared/types.js";
import { t } from "../../shared/i18n/index.js";
import {
  clampCardHeight,
  clampCardWidth,
  deleteNodesPreservingTrees,
  estimateCardBox,
  expandStageFramesToFit,
  getFoldedSubtreeIdsForNodes,
  getFrameSubtreeFrameIds,
  pruneStaleNodeCollapsed,
  resolveCardBox,
  resolveGrowthCollisions,
  resolveLayerChain,
  sanitizeLayerOwnership,
  updateLayerAtPath,
  type CardResizeMeta,
  type LayerBreadcrumb,
  type SmoothPanToFn,
} from "../domain/index.js";
import { useWorkspaceUiStore } from "../store/useWorkspaceUiStore.js";
import { useViewActions } from "./useViewActions.js";
import { useCardActions } from "./useCardActions.js";
import { useLayerHierarchyActions } from "./useLayerHierarchyActions.js";
import { useFlowActions } from "./useFlowActions.js";

export interface UseBoardActionsParams {
  boardRef: React.MutableRefObject<Board | null>;
  stageRef: React.RefObject<HTMLDivElement | null>;
  smoothPanToRef: React.MutableRefObject<SmoothPanToFn | null>;
  preSpotlightVpRef: React.MutableRefObject<ViewportState | null>;
  path: string[];
  crumbs: LayerBreadcrumb[];
  currentLayer: CanvasLayer;
  viewportRef: React.MutableRefObject<ViewportState>;
  selectedIds: Set<string>;
  focusOnly: boolean;
  spotlightNodeId: string | null;
  spotlightChain: { nodeIds: Set<string>; edgeIds: Set<string> } | null;
  mutateBoard: (updater: (draft: Board) => Board) => void;
  onViewportChange: (vp: ViewportState) => void;
  onOpenDeadlineBatch?: (ids: string[], rect: DOMRect) => void;
}

export function useBoardActions(params: UseBoardActionsParams) {
  const view = useViewActions({
    boardRef: params.boardRef,
    stageRef: params.stageRef,
    smoothPanToRef: params.smoothPanToRef,
    preSpotlightVpRef: params.preSpotlightVpRef,
    path: params.path,
    currentLayer: params.currentLayer,
    viewportRef: params.viewportRef,
    selectedIds: params.selectedIds,
    focusOnly: params.focusOnly,
    spotlightNodeId: params.spotlightNodeId,
    spotlightChain: params.spotlightChain,
    mutateBoard: params.mutateBoard,
    onViewportChange: params.onViewportChange,
  });

  const cards = useCardActions({
    boardRef: params.boardRef,
    preSpotlightVpRef: params.preSpotlightVpRef,
    path: params.path,
    measureCurrentLayerBoxes: view.measureCurrentLayerBoxes,
    mutateBoard: params.mutateBoard,
  });

  const hierarchy = useLayerHierarchyActions({
    preSpotlightVpRef: params.preSpotlightVpRef,
    path: params.path,
    crumbs: params.crumbs,
    currentLayer: params.currentLayer,
    measureCurrentLayerBoxes: view.measureCurrentLayerBoxes,
    mutateBoard: params.mutateBoard,
  });

  const flow = useFlowActions({
    path: params.path,
    stageRef: params.stageRef,
    viewportRef: params.viewportRef,
    smoothPanToRef: params.smoothPanToRef,
    onViewportChange: params.onViewportChange,
    selectedIds: params.selectedIds,
    measureCurrentLayerBoxes: view.measureCurrentLayerBoxes,
    mutateBoard: params.mutateBoard,
  });

  const { boardRef, mutateBoard, path, selectedIds, currentLayer, stageRef, onOpenDeadlineBatch } = params;
  const selectionOps = useMemo<SelectionPaletteOps>(() => {
    const count = selectedIds.size;
    if (count === 0) return { selectedCount: 0 };
    const ids = Array.from(selectedIds);
    const selectedNodes = currentLayer.nodes.filter((n) => selectedIds.has(n.id));
    const frameIds = new Set(selectedNodes.map((n) => n.frameId).filter((fid): fid is string => Boolean(fid)));
    const sharedFrame =
      frameIds.size === 1
        ? (currentLayer.frames ?? []).find((f) => f.id === Array.from(frameIds)[0])
        : undefined;
    return {
      selectedCount: count,
      selectedFramePinned: Boolean(sharedFrame?.pinned),
      onCycleShapeSelected: () => flow.handleCycleShapeBatch(ids),
      onOpenDeadlineSelected: onOpenDeadlineBatch
        ? () => {
            const el = stageRef.current?.querySelector<HTMLElement>(
              `[data-node-id="${CSS.escape(ids[0])}"]`
            );
            const rect = el
              ? el.getBoundingClientRect()
              : new DOMRect(window.innerWidth / 2 - 40, 140, 80, 36);
            onOpenDeadlineBatch(ids, rect);
          }
        : undefined,
      onAutoLayoutSelected: count >= 2 ? () => view.handleAutoLayoutBatch(ids) : undefined,
      onGroupIntoFrameSelected: count >= 1 ? () => flow.handleGroupSelectedIntoFrame() : undefined,
      onWrapIntoParentSelected: () => hierarchy.handleWrapNodesIntoParent(ids),
      onToggleFramePinnedSelected: sharedFrame
        ? () => flow.handleToggleFramePinned(sharedFrame.id)
        : undefined,
    };
  }, [currentLayer.frames, currentLayer.nodes, flow, hierarchy, onOpenDeadlineBatch, selectedIds, stageRef, view]);
  const handleApplyDeadline = useCallback(
    (nodeIds: string[], iso: string | undefined) => {
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer, parentNode) => {
          if (nodeIds.length === 1 && nodeIds[0] === "__focal__") {
            if (parentNode) parentNode.deadline = iso;
            return;
          }
          const targetSet = new Set(nodeIds);
          layer.nodes.forEach((n) => {
            if (targetSet.has(n.id)) n.deadline = iso;
          });
        })
      );
    },
    [mutateBoard, path]
  );

  const { measureCurrentLayerBoxes, handleAutoLayoutBatch } = view;
  const { handleDeleteNodes: deleteCardNodes } = cards;
  const handleResizeNode = useCallback(
    (
      nodeId: string,
      nextSize: { w?: number | null; h?: number | null },
      meta?: CardResizeMeta
    ) => {
      const resolveDim = (
        incoming: number | null | undefined,
        current: number | undefined,
        clampFn: (v: number) => number
      ): number | undefined => {
        if (incoming === undefined) return current;
        if (incoming === null) return undefined;
        return clampFn(incoming);
      };
      const curBoard = boardRef.current;
      if (curBoard) {
        const curLayer = resolveLayerChain(curBoard, path).at(-1)?.layer;
        const curNode = curLayer?.nodes.find((n) => n.id === nodeId);
        if (!curNode) return;
        const nextW = resolveDim(nextSize.w, curNode.w, clampCardWidth);
        const nextH = resolveDim(nextSize.h, curNode.h, clampCardHeight);
        if ((curNode.w ?? undefined) === nextW && (curNode.h ?? undefined) === nextH) return;
      }
      const boxes = measureCurrentLayerBoxes();
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const target = layer.nodes.find((n) => n.id === nodeId);
          if (!target) return;
          const nextW = resolveDim(nextSize.w, target.w, clampCardWidth);
          const nextH = resolveDim(nextSize.h, target.h, clampCardHeight);
          if ((target.w ?? undefined) === nextW && (target.h ?? undefined) === nextH) return;
          const prevBox = boxes.get(nodeId) ?? estimateCardBox(target);
          const prevW = meta?.prevWidth ?? prevBox.w;
          const prevRight = target.x + prevW;
          if (nextW === undefined) delete target.w;
          else target.w = nextW;
          if (nextH === undefined) delete target.h;
          else target.h = nextH;

          if (nextW === undefined && nextH === undefined) {
            boxes.delete(nodeId);
          } else {
            const est = estimateCardBox(target);
            boxes.set(nodeId, {
              w:
                nextW !== undefined
                  ? nextW
                  : meta?.measuredWidth && meta.measuredWidth > 0
                    ? Math.round(meta.measuredWidth)
                    : est.w,
              h:
                meta?.measuredHeight && meta.measuredHeight > 0
                  ? Math.round(meta.measuredHeight)
                  : est.h,
            });
          }
          const nextBox = resolveCardBox(target, boxes);
          resolveGrowthCollisions(
            layer,
            target.id,
            (n) => resolveCardBox(n, boxes),
            nextBox.w > prevW + 2 ? { preferHorizontalPush: true, prevRight } : undefined
          );
        })
      );
    },
    [boardRef, measureCurrentLayerBoxes, mutateBoard, path]
  );

  const handleDeleteNodesWithFrames = useCallback(
    (nodeIds: string[], opts?: { silent?: boolean }) => {
      const selFrameIds = Array.from(useWorkspaceUiStore.getState().selectedFrameIds);
      if (selFrameIds.length === 0) {
        if (nodeIds.length > 0) deleteCardNodes(nodeIds, opts);
        return;
      }
      // Single atomic mutateBoard so deleting cards + StageFrames (or cutting a StageFrame) undoes in 1 Cmd+Z
      const frameDelSet = new Set(selFrameIds);
      const nodeDelSet = new Set(nodeIds);
      const boxes = measureCurrentLayerBoxes();
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          if (nodeDelSet.size > 0) {
            const effectiveDel = new Set(nodeDelSet);
            for (const hiddenIds of getFoldedSubtreeIdsForNodes(layer, effectiveDel).values()) {
              for (const hid of hiddenIds) effectiveDel.add(hid);
            }
            deleteNodesPreservingTrees(layer, effectiveDel, boxes);
          }
          if (layer.frames) {
            layer.frames = layer.frames.filter((f) => !frameDelSet.has(f.id));
          }
          sanitizeLayerOwnership(layer);
          pruneStaleNodeCollapsed(layer);
          expandStageFramesToFit(layer, boxes);
        })
      );
      useWorkspaceUiStore.getState().clearSelection();
      if (!opts?.silent) {
        useWorkspaceUiStore.getState().showToast(
          nodeIds.length === 0
            ? t("toast.removedFramesOnly", { frames: selFrameIds.length })
            : t("toast.removedNodesAndFrames", { nodes: nodeIds.length, frames: selFrameIds.length }),
          { undo: true }
        );
      }
    },
    [deleteCardNodes, measureCurrentLayerBoxes, mutateBoard, path]
  );

  const handleAutoLayoutBatchWithFrames = useCallback(
    (nodeIds: string[]) => {
      const selFrameIds = useWorkspaceUiStore.getState().selectedFrameIds;
      if (selFrameIds.size === 0) {
        handleAutoLayoutBatch(nodeIds);
        return;
      }
      const coveredFids = new Set<string>();
      for (const fid of selFrameIds) {
        for (const sid of getFrameSubtreeFrameIds(fid, currentLayer.frames)) coveredFids.add(sid);
      }
      const merged = new Set<string>(nodeIds);
      for (const n of currentLayer.nodes) {
        if (n.frameId && coveredFids.has(n.frameId)) merged.add(n.id);
      }
      if (merged.size > 0) handleAutoLayoutBatch(Array.from(merged));
    },
    [currentLayer.frames, currentLayer.nodes, handleAutoLayoutBatch]
  );

  return useMemo(
    () => ({
      ...cards,
      ...hierarchy,
      ...flow,
      handleDeleteNodes: handleDeleteNodesWithFrames,
      handleApplyDeadline,
      handleResizeNode,
      handleFitView: view.handleFitView,
      handleResetZoom100: view.handleResetZoom100,
      handleToggleMobileZoom: view.handleToggleMobileZoom,
      handleToggleSpotlight: view.handleToggleSpotlight,
      exitSpotlight: view.exitSpotlight,
      handleAutoLayout: view.handleAutoLayout,
      handleAutoLayoutBatch: handleAutoLayoutBatchWithFrames,
      handleNavigateDirection: view.handleNavigateDirection,
      handleExtendDirection: view.handleExtendDirection,
      handleStartKbLink: view.handleStartKbLink,
      handleStepKbLink: view.handleStepKbLink,
      selectionOps,
    }),
    [
      cards,
      flow,
      handleApplyDeadline,
      handleAutoLayoutBatchWithFrames,
      handleDeleteNodesWithFrames,
      handleResizeNode,
      hierarchy,
      selectionOps,
      view,
    ]
  );
}
