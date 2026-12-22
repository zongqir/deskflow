import { useCallback, useMemo, useRef, useState } from "react";
import type { CanvasLayer, CardNode, EdgeItem, ViewportState } from "../../shared/types.js";
import {
  buildFrameMap,
  computeStageFocusViewport,
  getFrameDepth,
  layerHasMeaningfulStages,
  layerHasNestedFrames,
  resolveZoomLod,
  type CanvasLens,
  type FrameRect,
  type LayerTopologyAnalysis,
  type NodeFoldState,
  type NodeRect,
  type ResolveZoomLodOptions,
  type SmoothPanToFn,
  type ZoomLod,
} from "../domain/index.js";
import { computeProxyRenderedEdges } from "./macroEdgeGeometry.js";
import type { NodeHalfSize } from "./useNodeSizeObserver.js";

export interface UseCanvasSemanticZoomParams {
  layer: CanvasLayer;
  nodeMap: ReadonlyMap<string, CardNode>;
  visibleEdges: EdgeItem[];
  resolvedRects: ReadonlyMap<string, NodeRect>;
  resolvedFrameRects: ReadonlyMap<string, FrameRect>;
  worldNodeHalfSizes?: ReadonlyMap<string, NodeHalfSize>;
  viewport: ViewportState;
  stageSize: { w: number; h: number };
  editingId: string | null;
  spotlightChain: { nodeIds: Set<string>; edgeIds: Set<string> } | null;
  focusOnly?: boolean;
  canvasLens?: CanvasLens;
  layerTopology?: LayerTopologyAnalysis | null;
  orbPeekMatchIds?: ReadonlySet<string> | null;
  nodeFold?: NodeFoldState;
  isMobile: boolean;
  onSelectClear: () => void;
}

export function useCanvasSemanticZoom({
  layer,
  nodeMap,
  visibleEdges,
  resolvedRects,
  resolvedFrameRects,
  worldNodeHalfSizes,
  viewport,
  stageSize,
  editingId,
  spotlightChain,
  focusOnly = false,
  canvasLens = focusOnly ? "focus" : "all",
  layerTopology = null,
  orbPeekMatchIds = null,
  nodeFold,
  isMobile,
  onSelectClear,
}: UseCanvasSemanticZoomParams) {
  const lodFlags = useMemo<ResolveZoomLodOptions>(
    () => ({
      hasStages: layerHasMeaningfulStages(layer),
      hasZones: layerHasNestedFrames(layer),
      locked: Boolean(editingId) || Boolean(spotlightChain),
    }),
    [editingId, layer, spotlightChain]
  );
  const lodFlagsRef = useRef<ResolveZoomLodOptions>(lodFlags);
  lodFlagsRef.current = lodFlags;

  const [zoomLod, setZoomLod] = useState<ZoomLod>(() =>
    resolveZoomLod(viewport.scale, "detail", lodFlags)
  );
  const frameDepthById = useMemo(() => {
    const frames = layer.frames ?? [];
    const byId = buildFrameMap(frames);
    const map = new Map<string, number>();
    for (const f of frames) map.set(f.id, getFrameDepth(f.id, byId));
    return map;
  }, [layer.frames]);

  const proxyEdges = useMemo(
    () =>
      computeProxyRenderedEdges({
        layer,
        zoomLod,
        nodeMap,
        resolvedRects,
        resolvedFrameRects,
        worldNodeHalfSizes,
        viewport,
        stageSize,
        spotlightChain,
        focusOnly,
        canvasLens,
        layerTopology,
        orbPeekMatchIds,
        nodeFold,
      }),
    [
      canvasLens, focusOnly, layer, layerTopology, nodeFold, nodeMap, orbPeekMatchIds,
      resolvedFrameRects, resolvedRects, spotlightChain, stageSize, viewport, worldNodeHalfSizes, zoomLod,
    ]
  );

  const filteredDetailEdges = useMemo(() => {
    if (proxyEdges.hiddenDetailEdgeIds.size === 0) return visibleEdges;
    return visibleEdges.filter((e) => !proxyEdges.hiddenDetailEdgeIds.has(e.id));
  }, [proxyEdges.hiddenDetailEdgeIds, visibleEdges]);

  const createFocusFrameHandler = useCallback(
    (animateViewportTo: SmoothPanToFn) => (frameId: string) => {
      const rect = resolvedFrameRects.get(frameId);
      if (!rect) return;
      onSelectClear();
      const targetVp = computeStageFocusViewport(rect, stageSize.w, stageSize.h, 0, isMobile);
      animateViewportTo(targetVp);
    },
    [isMobile, onSelectClear, resolvedFrameRects, stageSize.h, stageSize.w]
  );

  const isSemanticOverview = zoomLod === "stage" || zoomLod === "zone";

  return {
    lodFlagsRef,
    zoomLod,
    setZoomLod,
    isSemanticOverview,
    frameDepthById,
    filteredDetailEdges,
    renderedMacroEdges: proxyEdges.renderedMacroEdges,
    createFocusFrameHandler,
  };
}
