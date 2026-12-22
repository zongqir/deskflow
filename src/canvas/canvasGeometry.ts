import type { CanvasLayer, CardNode, EdgeItem, ViewportState } from "../../shared/types.js";
import {
  clamp,
  computeCurvedEdge,
  computeFitViewport,
  computeSpotlightViewport,
  estimateCardBox,
  isLayerContentOffscreen,
  isNodeVisibleInFocus,
  isViewportClose,
  resolveNodeFoldState,
  worldToScreen,
  type CanvasLens,
  type CardBoxSize,
  type FitViewportInsets,
  type FoldedBranchStats,
  type LayerTopologyAnalysis,
  type NodeRect,
  type Point,
  type ZoomLod,
} from "../domain/index.js";
import type { NodeHalfSize } from "./useNodeSizeObserver.js";
import type {
  CurvedEdgeGeometry,
  FrameMovePreview,
  LiveLinkState,
  LiveSpawnGhost,
} from "./canvasTypes.js";

export { isNodeVisibleInFocus };
export {
  computeMultiBarAnchor,
  computeSingleBarAnchor,
  computeSingleBarState,
  DEFAULT_SINGLE_BAR_SIZE,
  resolveSingleBarLayout,
  type SingleBarAnchor,
  type SingleBarLayout,
} from "./actionBarGeometry.js";

export interface RenderedEdgeItem {
  edge: EdgeItem;
  geom: CurvedEdgeGeometry;
  done: boolean;
  dimmed: boolean;
}

export function resolveEffectiveNodePos(
  node: CardNode,
  dragPositions: Map<string, Point> | null,
  frameMovePreview: FrameMovePreview | null,
  resolvedRects?: ReadonlyMap<string, NodeRect>
): Point {
  const dragPos = dragPositions?.get(node.id);
  if (dragPos) return dragPos;
  const framePos = frameMovePreview?.carriedNodes.get(node.id);
  if (framePos) return framePos;
  const r = resolvedRects?.get(node.id);
  if (r) return { x: r.left, y: r.top };
  return { x: node.x, y: node.y };
}

function getWorldHalfSize(
  node: CardNode,
  worldNodeHalfSizes: ReadonlyMap<string, NodeHalfSize>
): { hw: number; hh: number } {
  const sz = worldNodeHalfSizes.get(node.id);
  if (sz) return { hw: sz.hw, hh: sz.hh };
  const est = estimateCardBox(node);
  return { hw: est.w / 2, hh: est.h / 2 };
}

export function resolveEdgeHalfSize(
  node: CardNode,
  worldNodeHalfSizes: ReadonlyMap<string, NodeHalfSize>,
  useMacroCompact: boolean
): { hw: number; hh: number } {
  const sz = worldNodeHalfSizes.get(node.id);
  if (sz) {
    if (useMacroCompact && sz.macroHw && sz.macroHh) {
      return { hw: sz.macroHw, hh: sz.macroHh };
    }
    return { hw: sz.hw, hh: sz.hh };
  }
  const est = estimateCardBox(node);
  return { hw: est.w / 2, hh: est.h / 2 };
}

export function computeSingleEdgeGeometry(params: {
  edge: EdgeItem;
  fromPos: Point;
  toPos: Point;
  fromHalf: { hw: number; hh: number };
  toHalf: { hw: number; hh: number };
  fromEdgeHalf: { hw: number; hh: number };
  toEdgeHalf: { hw: number; hh: number };
  viewport: ViewportState;
  stageSize: { w: number; h: number };
  bend?: Point | null;
  spreadWorld?: Point | null;
}): CurvedEdgeGeometry | null {
  const {
    edge,
    fromPos,
    toPos,
    fromHalf,
    toHalf,
    fromEdgeHalf,
    toEdgeHalf,
    viewport,
    stageSize,
    bend = edge.bend,
    spreadWorld = null,
  } = params;
  const fromPt = worldToScreen(
    fromPos.x + fromHalf.hw,
    fromPos.y + fromHalf.hh,
    viewport,
    stageSize.w,
    stageSize.h
  );
  const toPt = worldToScreen(
    toPos.x + toHalf.hw,
    toPos.y + toHalf.hh,
    viewport,
    stageSize.w,
    stageSize.h
  );
  const bendScreen = bend ? { x: bend.x * viewport.scale, y: bend.y * viewport.scale } : null;
  const autoSpreadScreen =
    !bendScreen && spreadWorld
      ? { x: spreadWorld.x * viewport.scale, y: spreadWorld.y * viewport.scale }
      : null;
  return computeCurvedEdge(
    fromPt,
    toPt,
    fromEdgeHalf.hw * viewport.scale,
    fromEdgeHalf.hh * viewport.scale,
    toEdgeHalf.hw * viewport.scale,
    toEdgeHalf.hh * viewport.scale,
    edge.routing ?? "curve",
    edge.fromSide,
    edge.toSide,
    bendScreen,
    autoSpreadScreen,
    viewport.scale
  );
}

export function computeRenderedEdges(params: {
  layer: CanvasLayer;
  edges?: EdgeItem[];
  nodeMap: ReadonlyMap<string, CardNode>;
  resolvedRects?: ReadonlyMap<string, NodeRect>;
  viewport: ViewportState;
  stageSize: { w: number; h: number };
  worldNodeHalfSizes: ReadonlyMap<string, NodeHalfSize>;
  zoomLod?: ZoomLod;
  dragPositions: Map<string, Point> | null;
  frameMovePreview: FrameMovePreview | null;
  bendPreview: { edgeId: string; bend: Point } | null;
  parallelSpreadMap: ReadonlyMap<string, Point>;
  focusOnly: boolean;
  canvasLens?: CanvasLens;
  layerTopology?: LayerTopologyAnalysis | null;
  spotlightChain: { nodeIds: Set<string>; edgeIds: Set<string> } | null;
  orbPeekMatchIds?: ReadonlySet<string> | null;
  statsByCollapsedId?: ReadonlyMap<string, FoldedBranchStats>;
}): RenderedEdgeItem[] {
  const {
    layer,
    edges,
    nodeMap,
    resolvedRects,
    viewport,
    stageSize,
    worldNodeHalfSizes,
    zoomLod,
    dragPositions,
    frameMovePreview,
    bendPreview,
    parallelSpreadMap,
    focusOnly,
    canvasLens = focusOnly ? "focus" : "all",
    layerTopology = null,
    spotlightChain,
    orbPeekMatchIds = null,
    statsByCollapsedId,
  } = params;
  const useMacroCompact = zoomLod !== undefined && zoomLod !== "detail";

  return (edges ?? layer.edges)
    .map((edge) => {
      const a = nodeMap.get(edge.from);
      const b = nodeMap.get(edge.to);
      if (!a || !b) return null;
      const aPos = resolveEffectiveNodePos(a, dragPositions, frameMovePreview, resolvedRects);
      const bPos = resolveEffectiveNodePos(b, dragPositions, frameMovePreview, resolvedRects);
      const geom = computeSingleEdgeGeometry({
        edge,
        fromPos: aPos,
        toPos: bPos,
        fromHalf: getWorldHalfSize(a, worldNodeHalfSizes),
        toHalf: getWorldHalfSize(b, worldNodeHalfSizes),
        fromEdgeHalf: resolveEdgeHalfSize(a, worldNodeHalfSizes, useMacroCompact),
        toEdgeHalf: resolveEdgeHalfSize(b, worldNodeHalfSizes, useMacroCompact),
        viewport,
        stageSize,
        bend: bendPreview && bendPreview.edgeId === edge.id ? bendPreview.bend : edge.bend,
        spreadWorld: parallelSpreadMap.get(edge.id),
      });
      if (!geom) return null;
      const done = a.done || b.done;
      const aFold = statsByCollapsedId?.get(a.id);
      const bFold = statsByCollapsedId?.get(b.id);
      const dimmed = spotlightChain
        ? !spotlightChain.edgeIds.has(edge.id)
        : orbPeekMatchIds
          ? !orbPeekMatchIds.has(a.id) && !orbPeekMatchIds.has(b.id)
          : canvasLens === "frontier" && layerTopology?.hasDependencyFlow
            ? edge.dashed || !isNodeVisibleInFocus(a, false, null, "frontier", layerTopology, aFold)
            : focusOnly &&
              !isNodeVisibleInFocus(a, focusOnly, spotlightChain, canvasLens, layerTopology, aFold) &&
              !isNodeVisibleInFocus(b, focusOnly, spotlightChain, canvasLens, layerTopology, bFold);
      return { edge, geom, done, dimmed };
    })
    .filter((item): item is RenderedEdgeItem => Boolean(item));
}

export function computeLiveLinkOverlay(params: {
  liveLink: LiveLinkState | null;
  nodeMap: ReadonlyMap<string, CardNode>;
  resolvedRects?: ReadonlyMap<string, NodeRect>;
  viewport: ViewportState;
  stageSize: { w: number; h: number };
  worldNodeHalfSizes: ReadonlyMap<string, { hw: number; hh: number }>;
  dragPositions: Map<string, Point> | null;
  frameMovePreview: FrameMovePreview | null;
}): { path: string | null; ghost: LiveSpawnGhost | null } {
  const {
    liveLink,
    nodeMap,
    resolvedRects,
    viewport,
    stageSize,
    worldNodeHalfSizes,
    dragPositions,
    frameMovePreview,
  } = params;
  if (!liveLink) return { path: null, ghost: null };
  const src = nodeMap.get(liveLink.fromId);
  if (!src) return { path: null, ghost: null };

  const srcPos = resolveEffectiveNodePos(src, dragPositions, frameMovePreview, resolvedRects);
  const srcWorld = getWorldHalfSize(src, worldNodeHalfSizes);
  const centerPt = worldToScreen(
    srcPos.x + srcWorld.hw,
    srcPos.y + srcWorld.hh,
    viewport,
    stageSize.w,
    stageSize.h
  );
  const srcSize = { hw: srcWorld.hw * viewport.scale, hh: srcWorld.hh * viewport.scale };
  const dst = liveLink.hoveredId ? nodeMap.get(liveLink.hoveredId) : undefined;

  if (dst && (liveLink.hoveredSide || dst.id !== src.id)) {
    const dstPos = resolveEffectiveNodePos(dst, dragPositions, frameMovePreview, resolvedRects);
    const dstWorld = getWorldHalfSize(dst, worldNodeHalfSizes);
    const dstCenter = worldToScreen(
      dstPos.x + dstWorld.hw,
      dstPos.y + dstWorld.hh,
      viewport,
      stageSize.w,
      stageSize.h
    );
    const dstSize = { hw: dstWorld.hw * viewport.scale, hh: dstWorld.hh * viewport.scale };
    const fromSide = liveLink.hoveredSide
      ? liveLink.side
      : dstCenter.x >= centerPt.x
        ? "right"
        : "left";
    const snapped = computeCurvedEdge(
      centerPt,
      dstCenter,
      srcSize.hw,
      srcSize.hh,
      dstSize.hw,
      dstSize.hh,
      "curve",
      fromSide,
      liveLink.hoveredSide ?? undefined,
      null,
      null,
      viewport.scale
    );
    if (snapped) return { path: snapped.path, ghost: null };
  }

  let ghost: LiveSpawnGhost | null = null;
  if (liveLink.spawnReady && !dst) {
    const hw = clamp(44 * viewport.scale, 28, 60);
    const hh = clamp(21 * viewport.scale, 14, 30);
    ghost = { x: liveLink.toScreen.x, y: liveLink.toScreen.y, hw, hh };
    const toGhost = computeCurvedEdge(
      centerPt,
      liveLink.toScreen,
      srcSize.hw,
      srcSize.hh,
      hw,
      hh,
      "curve",
      liveLink.side,
      undefined,
      null,
      null,
      viewport.scale
    );
    if (toGhost) return { path: toGhost.path, ghost };
  }

  const fromPt =
    liveLink.side === "top"
      ? { x: centerPt.x, y: centerPt.y - srcSize.hh - 3 }
      : liveLink.side === "bottom"
        ? { x: centerPt.x, y: centerPt.y + srcSize.hh + 3 }
        : liveLink.side === "left"
          ? { x: centerPt.x - srcSize.hw - 3, y: centerPt.y }
          : { x: centerPt.x + srcSize.hw + 3, y: centerPt.y };

  const dx = liveLink.toScreen.x - fromPt.x;
  const dy = liveLink.toScreen.y - fromPt.y;
  if (Math.abs(dy) < 4 || Math.abs(dx) < 4) {
    return {
      path: `M ${fromPt.x.toFixed(1)} ${fromPt.y.toFixed(1)} L ${liveLink.toScreen.x.toFixed(1)} ${liveLink.toScreen.y.toFixed(1)}`,
      ghost,
    };
  }
  if (liveLink.side === "top" || liveLink.side === "bottom") {
    const c1y = fromPt.y + dy * 0.5;
    const c2y = liveLink.toScreen.y - dy * 0.5;
    return {
      path: `M ${fromPt.x.toFixed(1)} ${fromPt.y.toFixed(1)} C ${fromPt.x.toFixed(1)} ${c1y.toFixed(1)}, ${liveLink.toScreen.x.toFixed(1)} ${c2y.toFixed(1)}, ${liveLink.toScreen.x.toFixed(1)} ${liveLink.toScreen.y.toFixed(1)}`,
      ghost,
    };
  }
  const c1x = fromPt.x + dx * 0.5;
  const c2x = liveLink.toScreen.x - dx * 0.5;
  return {
    path: `M ${fromPt.x.toFixed(1)} ${fromPt.y.toFixed(1)} C ${c1x.toFixed(1)} ${fromPt.y.toFixed(1)}, ${c2x.toFixed(1)} ${liveLink.toScreen.y.toFixed(1)}, ${liveLink.toScreen.x.toFixed(1)} ${liveLink.toScreen.y.toFixed(1)}`,
    ghost,
  };
}

export function computeViewportHudState(params: {
  layer: CanvasLayer;
  spotlightNodeId?: string | null;
  spotlightChain: { nodeIds: Set<string>; edgeIds: Set<string> } | null;
  viewport: ViewportState;
  stageSize: { w: number; h: number };
  hasMasthead: boolean;
  measuredSizes: ReadonlyMap<string, CardBoxSize>;
  insets?: Partial<FitViewportInsets>;
}): { isLost: boolean; isDrifted: boolean } {
  const {
    layer,
    spotlightNodeId = null,
    spotlightChain,
    viewport,
    stageSize,
    hasMasthead,
    measuredSizes,
    insets,
  } = params;
  const hiddenNodeIds = resolveNodeFoldState(layer).hiddenNodeIds;
  const activeNodes = spotlightChain
    ? layer.nodes.filter((n) => spotlightChain.nodeIds.has(n.id) && !hiddenNodeIds.has(n.id))
    : layer.nodes;
  const activeFrames = spotlightChain ? [] : (layer.frames ?? []);
  const isLost = isLayerContentOffscreen(
    activeNodes,
    activeFrames,
    viewport,
    stageSize.w,
    stageSize.h,
    measuredSizes,
    16,
    hiddenNodeIds
  );
  const anchorNode = spotlightNodeId
    ? layer.nodes.find((n) => n.id === spotlightNodeId) ?? null
    : null;
  const fitTarget = spotlightChain
    ? computeSpotlightViewport(activeNodes, anchorNode, stageSize.w, stageSize.h, hasMasthead, {
        measuredSizes,
        insets,
        hiddenNodeIds,
      })
    : computeFitViewport(
        activeNodes,
        stageSize.w,
        stageSize.h,
        hasMasthead,
        activeFrames,
        "fit",
        { measuredSizes, insets, hiddenNodeIds }
      );
  return { isLost, isDrifted: !isViewportClose(viewport, fitTarget) };
}
