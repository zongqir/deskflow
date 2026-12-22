import { useLayoutEffect, useMemo, useState } from "react";
import type { CanvasLayer, CardNode, EdgeItem, ViewportState } from "../../shared/types.js";
import { buildFrameMap, getFrameSubtreeFrameIds, isNodeHiddenByCollapsedFrame, type FitViewportInsets, type NodeRect } from "../domain/index.js";
import { measureFitSafeInsets } from "../hooks/useViewActions.js";
import type { LiveLinkState } from "./canvasTypes.js";
import { selectVisibleCanvasEdges, selectVisibleCanvasNodes, VIEWPORT_CULL_THRESHOLD } from "./viewportCulling.js";

export interface UseCanvasVisibilityParams {
  stageRef: React.RefObject<HTMLDivElement | null>;
  stageSize: { w: number; h: number };
  hasMasthead: boolean;
  isMobile: boolean;
  layer: CanvasLayer;
  nodeMap: ReadonlyMap<string, CardNode>;
  allEdges: EdgeItem[];
  resolvedRects: ReadonlyMap<string, NodeRect>;
  viewport: ViewportState;
  selectedIds: Set<string>;
  editingId: string | null;
  poppedId: string | null;
  absorbTargetId: string | null;
  draggingNodeIds: Set<string>;
  draggingFrameId?: string | null;
  liveLink: LiveLinkState | null;
  spotlightNodeId: string | null;
  spotlightChain: { nodeIds: Set<string>; edgeIds: Set<string> } | null;
  selectedEdgeId: string | null;
  editingEdgeId: string | null;
  draggingEdgeId: string | null;
  disableViewportCulling: boolean;
  hiddenByNodeFold?: ReadonlySet<string>;
}

/**
 * Owns layout-phase safe-inset measurement (avoiding render-phase DOM reflow)
 * and AABB viewport culling for both nodes and edges on >140-node layers.
 */
export function useCanvasVisibility({
  stageRef, stageSize, hasMasthead, isMobile, layer, nodeMap, allEdges, resolvedRects,
  viewport, selectedIds, editingId, poppedId, absorbTargetId, draggingNodeIds, draggingFrameId, liveLink,
  spotlightNodeId, spotlightChain, selectedEdgeId, editingEdgeId, draggingEdgeId,
  disableViewportCulling, hiddenByNodeFold,
}: UseCanvasVisibilityParams) {
  const [fitInsets, setFitInsets] = useState<FitViewportInsets | undefined>(undefined);
  const hasSelection = selectedIds.size > 0;
  const hasSpotlight = Boolean(spotlightNodeId);
  useLayoutEffect(() => {
    const next = measureFitSafeInsets(stageRef.current, hasMasthead);
    setFitInsets((prev) =>
      prev &&
      prev.top === next.top &&
      prev.bottom === next.bottom &&
      prev.left === next.left &&
      prev.right === next.right
        ? prev
        : next
    );
  }, [hasMasthead, hasSelection, hasSpotlight, isMobile, stageRef, stageSize.h, stageSize.w]);

  const pinnedNodeIds = useMemo(() => {
    const pinned = new Set<string>(selectedIds);
    if (editingId) pinned.add(editingId);
    if (poppedId) pinned.add(poppedId);
    if (absorbTargetId) pinned.add(absorbTargetId);
    draggingNodeIds.forEach((id) => pinned.add(id));
    if (draggingFrameId && (layer.frames?.length ?? 0) > 0) {
      const subtree = getFrameSubtreeFrameIds(draggingFrameId, layer.frames);
      for (const n of layer.nodes) {
        if (n.frameId && subtree.has(n.frameId)) pinned.add(n.id);
      }
    }
    if (liveLink) {
      pinned.add(liveLink.fromId);
      if (liveLink.hoveredId) pinned.add(liveLink.hoveredId);
    }
    if (spotlightNodeId) pinned.add(spotlightNodeId);
    spotlightChain?.nodeIds.forEach((id) => pinned.add(id));
    return pinned;
  }, [
    absorbTargetId, draggingFrameId, draggingNodeIds, editingId, layer.frames, layer.nodes, liveLink, poppedId, selectedIds, spotlightChain, spotlightNodeId,
  ]);

  const uncollapsedNodes = useMemo(() => {
    const frames = layer.frames ?? [];
    const hasCollapsedFrame = frames.some((f) => Boolean(f.collapsed));
    const hasHiddenNode = Boolean(hiddenByNodeFold && hiddenByNodeFold.size > 0);
    if (!hasCollapsedFrame && !hasHiddenNode) return layer.nodes;
    const frameById = hasCollapsedFrame ? buildFrameMap(frames) : null;
    return layer.nodes.filter(
      (n) =>
        (!frameById || !isNodeHiddenByCollapsedFrame(n, frameById)) &&
        !hiddenByNodeFold?.has(n.id)
    );
  }, [hiddenByNodeFold, layer.frames, layer.nodes]);

  const cullingActive = !disableViewportCulling && uncollapsedNodes.length > VIEWPORT_CULL_THRESHOLD;

  const visibleEdges = useMemo(() => {
    const pinnedEdgeIds = new Set<string>();
    if (selectedEdgeId) pinnedEdgeIds.add(selectedEdgeId);
    if (editingEdgeId) pinnedEdgeIds.add(editingEdgeId);
    if (draggingEdgeId) pinnedEdgeIds.add(draggingEdgeId);
    spotlightChain?.edgeIds.forEach((id) => pinnedEdgeIds.add(id));
    return selectVisibleCanvasEdges({
      edges: allEdges,
      nodeCount: uncollapsedNodes.length,
      nodeMap,
      rects: resolvedRects,
      viewport,
      stageSize,
      pinnedNodeIds,
      pinnedEdgeIds,
      disabled: disableViewportCulling,
    });
  }, [
    allEdges, disableViewportCulling, draggingEdgeId, editingEdgeId,
    nodeMap, pinnedNodeIds, resolvedRects, selectedEdgeId, spotlightChain, stageSize, uncollapsedNodes.length, viewport,
  ]);

  const visibleNodes = useMemo(
    () =>
      selectVisibleCanvasNodes({
        nodes: uncollapsedNodes,
        rects: resolvedRects,
        viewport,
        stageSize,
        pinnedIds: pinnedNodeIds,
        disabled: disableViewportCulling,
      }),
    [disableViewportCulling, pinnedNodeIds, resolvedRects, stageSize, uncollapsedNodes, viewport]
  );

  return { fitInsets, visibleNodes, visibleEdges, cullingActive };
}
