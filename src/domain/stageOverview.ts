import type { CanvasLayer, CardNode, StageFrame, ViewportState } from "../../shared/types.js";
import { clamp, findNonOverlappingWorldPos, MIN_SCALE } from "./coordinates.js";
import { getStageFramePadTop, resolveCardBox, STAGE_FRAME_PAD_X, type CardBoxSize, type NodeRect } from "./cardBox.js";
import {
  buildFrameMap,
  getCollapsedAncestorsForNode,
  getOutermostCollapsedFrameId,
  getRootFrameId,
  type StageFrameRect,
} from "./frameTree.js";
import { expandStageFramesToFit } from "./layerGeometry.js";
import { resolveNodeFoldState, type FoldedBranchStats, type FoldedSideBadge } from "./nodeFold.js";
import {
  frameBodyId,
  nodeBodyId,
  propagateContainerGrowth,
  resolveIntraContainerCollisions,
  resolveSpatialBodyCollisions,
} from "./spatialSeparation.js";

export type SemanticZoomTier = "detail" | "macro" | "stage" | "zone";

export interface EdgeProxyEndpoint {
  kind: "node" | "frame";
  id: string;
}

export interface AggregatedProxyEdge {
  id: string;
  from: EdgeProxyEndpoint;
  to: EdgeProxyEndpoint;
  count: number;
  allDone: boolean;
  hasBlocked: boolean;
  dashed: boolean;
  labels: string[];
  edgeIds: string[];
}

/** True when a layer has at least one nested (depth >= 1) StageFrame, enabling the 4th `zone` zoom tier. */
export function layerHasNestedFrames(layer: CanvasLayer): boolean {
  const frames = layer.frames ?? [];
  if (frames.length < 2) return false;
  const frameById = buildFrameMap(frames);
  return frames.some((f) => Boolean(f.parentFrameId && frameById.has(f.parentFrameId)));
}

/** True when semantic zoom may enter `stage` overview (has at least one framed card or empty stage template). */
export function layerHasMeaningfulStages(layer: CanvasLayer): boolean {
  const frames = layer.frames ?? [];
  if (frames.length === 0) return false;
  if (layer.nodes.length === 0) return true;
  const frameIds = new Set(frames.map((f) => f.id));
  let framedCount = 0;
  for (const n of layer.nodes) {
    if (n.frameId && frameIds.has(n.frameId)) framedCount += 1;
  }
  if (framedCount === 0) return false;
  const hasNested = frames.some((f) => Boolean(f.parentFrameId && frameIds.has(f.parentFrameId)));
  return hasNested || frames.length >= 2 || framedCount * 3 >= layer.nodes.length;
}

/**
 * Unified `resolveVisibleProxy` endpoint resolver (rules manual frame folding, manual node branch folding, AND multi-tier semantic zoom):
 * - Manual StageFrame collapse always takes precedence (outermost collapsed ancestor frame).
 * - In `stage` LOD, framed cards project onto their direct frame (or outermost collapsed ancestor).
 * - In `zone` LOD, framed cards project onto their root outer zone frame.
 * - Otherwise, cards hidden inside a folded card branch project onto their outermost visible collapsed card.
 */
export function resolveVisibleEdgeProxy(
  node: CardNode,
  frameById: ReadonlyMap<string, StageFrame>,
  lod: SemanticZoomTier,
  foldedRootByHiddenId?: ReadonlyMap<string, string>
): EdgeProxyEndpoint {
  if (node.frameId && frameById.has(node.frameId)) {
    if (lod === "zone") {
      return { kind: "frame", id: getRootFrameId(node.frameId, frameById) };
    }
    const collapsedAnchor = getOutermostCollapsedFrameId(node.frameId, frameById);
    if (collapsedAnchor) return { kind: "frame", id: collapsedAnchor };
    if (lod === "stage") {
      return { kind: "frame", id: node.frameId };
    }
  }
  const foldedRoot = foldedRootByHiddenId?.get(node.id);
  if (foldedRoot) return { kind: "node", id: foldedRoot };
  return { kind: "node", id: node.id };
}

/**
 * Partition layer edges into hidden detail edges vs deduplicated macro proxy edges.
 * When no frame or card branch is collapsed and `lod` is `detail`/`macro`, returns empty sets with zero allocations.
 */
export function computeProxyEdgePartition(
  layer: CanvasLayer,
  lod: SemanticZoomTier
): { hiddenDetailEdgeIds: Set<string>; macroEdges: AggregatedProxyEdge[] } {
  if (layer.edges.length === 0) {
    return { hiddenDetailEdgeIds: new Set(), macroEdges: [] };
  }
  const frames = layer.frames ?? [];
  const hasCollapsedFrame = frames.some((f) => Boolean(f.collapsed));
  const isSemanticProxy = (lod === "stage" || lod === "zone") && frames.length > 0;
  const nodeFold = resolveNodeFoldState(layer);
  const hasCollapsedNode = nodeFold.hiddenNodeIds.size > 0;
  if (!hasCollapsedFrame && !isSemanticProxy && !hasCollapsedNode) {
    return { hiddenDetailEdgeIds: new Set(), macroEdges: [] };
  }

  const frameById = buildFrameMap(frames);
  const nodeById = new Map<string, CardNode>();
  for (const n of layer.nodes) nodeById.set(n.id, n);

  const hiddenDetailEdgeIds = new Set<string>();
  const aggMap = new Map<string, AggregatedProxyEdge>();
  const directCandidates: Array<{
    e: CanvasLayer["edges"][number];
    fromNode: CardNode;
    toNode: CardNode;
    key: string;
  }> = [];

  const mergeIntoAgg = (
    key: string,
    pu: EdgeProxyEndpoint,
    pv: EdgeProxyEndpoint,
    e: CanvasLayer["edges"][number],
    fromNode: CardNode,
    toNode: CardNode
  ) => {
    const edgeDone = fromNode.done || toNode.done;
    const edgeBlocked =
      (!fromNode.done && fromNode.flow === "waiting") ||
      (!toNode.done && toNode.flow === "waiting");
    const existing = aggMap.get(key);
    if (existing) {
      existing.count += 1;
      existing.allDone = existing.allDone && edgeDone;
      existing.hasBlocked = existing.hasBlocked || edgeBlocked;
      existing.dashed = existing.dashed && Boolean(e.dashed);
      existing.edgeIds.push(e.id);
      if (e.label && !existing.labels.includes(e.label)) existing.labels.push(e.label);
    } else {
      aggMap.set(key, {
        id: `proxy:${key}`,
        from: pu,
        to: pv,
        count: 1,
        allDone: edgeDone,
        hasBlocked: edgeBlocked,
        dashed: Boolean(e.dashed),
        labels: e.label ? [e.label] : [],
        edgeIds: [e.id],
      });
    }
  };

  for (const e of layer.edges) {
    const fromNode = nodeById.get(e.from);
    const toNode = nodeById.get(e.to);
    if (!fromNode || !toNode) continue;

    const pu = resolveVisibleEdgeProxy(fromNode, frameById, lod, nodeFold.foldedRootByHiddenId);
    const pv = resolveVisibleEdgeProxy(toNode, frameById, lod, nodeFold.foldedRootByHiddenId);
    const fromProxied = pu.kind !== "node" || pu.id !== fromNode.id;
    const toProxied = pv.kind !== "node" || pv.id !== toNode.id;
    if (!fromProxied && !toProxied) {
      directCandidates.push({
        e,
        fromNode,
        toNode,
        key: `${pu.kind}:${pu.id}->${pv.kind}:${pv.id}`,
      });
      continue;
    }

    hiddenDetailEdgeIds.add(e.id);
    if (pu.kind === pv.kind && pu.id === pv.id) continue;
    mergeIntoAgg(`${pu.kind}:${pu.id}->${pv.kind}:${pv.id}`, pu, pv, e, fromNode, toNode);
  }

  // Absorb visible direct edges sharing the exact endpoint pair of an active proxy edge
  // so direct + proxy edges never draw twice on top of each other.
  for (const cand of directCandidates) {
    const existing = aggMap.get(cand.key);
    if (!existing) continue;
    hiddenDetailEdgeIds.add(cand.e.id);
    mergeIntoAgg(cand.key, existing.from, existing.to, cand.e, cand.fromNode, cand.toNode);
  }

  return { hiddenDetailEdgeIds, macroEdges: Array.from(aggMap.values()) };
}

/** Single source of truth for smooth camera focus on a StageFrame (semantic zoom click-dive & Outline jump). */
export function computeStageFocusViewport(
  rect: StageFrameRect,
  stageW: number,
  stageH: number,
  rightInsetPx = 0,
  isMobile = false
): ViewportState {
  const effectiveRight = rightInsetPx > 0 && stageW >= 900 ? rightInsetPx : 0;
  const padX = isMobile ? 36 : 88;
  const padY = isMobile ? 132 : 148;
  const availW = Math.max(220, stageW - effectiveRight - padX);
  const availH = Math.max(200, stageH - padY);
  const rawFit = Math.min(availW / Math.max(1, rect.w), availH / Math.max(1, rect.h));
  const minTarget = isMobile ? 0.64 : Math.max(MIN_SCALE, 0.36);
  const scale = Number(clamp(rawFit, minTarget, 1).toFixed(3));
  const offsetX = Math.round(effectiveRight / 2);
  return {
    scale,
    x: Math.round(-(rect.x + rect.w / 2) * scale - offsetX),
    y: Math.round(-(rect.y + rect.h / 2) * scale),
  };
}

/** Convert a StageFrameRect into NodeRect shape for unified edge routing via computeCurvedEdge. */
export function frameRectToNodeRect(r: StageFrameRect): NodeRect {
  return {
    left: r.x,
    top: r.y,
    right: r.x + r.w,
    bottom: r.y + r.h,
    w: r.w,
    h: r.h,
    cx: r.x + r.w / 2,
    cy: r.y + r.h / 2,
  };
}

/**
 * Estimate world-space horizontal protrusion of `.df-fold-pill` beyond its host card border
 * (stem + pill padding + optical dots/check + `+N` count + breathing room).
 * Single source of truth shared by proxy-edge pill clearance and PNG export bounding boxes.
 */
export function estimateFoldPillReach(badge: FoldedSideBadge): number {
  const digits = String(badge.total).length;
  const iconW = badge.allDone
    ? 14
    : ((badge.urgent > 0 ? 1 : 0) +
        (badge.waiting > 0 ? 1 : 0) +
        (badge.core > 0 ? 1 : 0) +
        (badge.active > 0 ? 1 : 0) +
        (badge.fuzzy > 0 && badge.waiting === 0 && badge.active === 0 ? 1 : 0)) *
      8.5;
  return Math.ceil(8 + 16 + (digits + 1) * 7 + iconW + 4);
}

/** Extend a folded node's world rect on the pill-occupied side so horizontal proxy edges anchor cleanly at the pill outer tip. */
export function applyFoldPillEdgeClearance(
  rect: NodeRect,
  otherRect: NodeRect,
  stats: FoldedBranchStats | undefined
): NodeRect {
  if (!stats || stats.sides.length === 0) return rect;
  const dx = otherRect.cx - rect.cx;
  const dy = otherRect.cy - rect.cy;
  if (Math.abs(dx) < Math.abs(dy)) return rect;
  const side: "left" | "right" = dx >= 0 ? "right" : "left";
  const badge = stats.sides.find((s) => s.side === side);
  if (!badge) return rect;
  const reach = estimateFoldPillReach(badge);
  if (side === "right") {
    const w = rect.w + reach;
    return { ...rect, right: rect.right + reach, w, cx: rect.left + w / 2 };
  }
  const left = rect.left - reach;
  const w = rect.w + reach;
  return { ...rect, left, w, cx: left + w / 2 };
}

/**
 * Unfold a collapsed StageFrame and push colliding neighbors cleanly out of its expanded footprint.
 */
export function unfoldFrameAndSeparate(
  layer: CanvasLayer,
  frameId: string,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>
): boolean {
  const frames = layer.frames ?? [];
  const target = frames.find((f) => f.id === frameId);
  if (!target) return false;
  delete target.collapsed;
  expandStageFramesToFit(layer, measuredSizes);
  const frameById = buildFrameMap(frames);
  const rootId = getRootFrameId(frameId, frameById);
  return resolveSpatialBodyCollisions(
    layer,
    new Set([frameBodyId(rootId)]),
    (n) => resolveCardBox(n, measuredSizes),
    { lockUpper: false }
  );
}

/** Place a card dropped onto a collapsed StageFrame cleanly inside its hidden interior without jumping frame origin. */
export function depositNodeIntoCollapsedFrame(
  layer: CanvasLayer,
  node: CardNode,
  frame: StageFrame,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>,
  carriedHiddenIds?: readonly string[]
): void {
  const skipIds = new Set<string>([node.id, ...(carriedHiddenIds ?? [])]);
  const peers = layer.nodes.filter((o) => !skipIds.has(o.id) && o.frameId === frame.id);
  const padTop = getStageFramePadTop(frame);
  const maxB = peers.reduce(
    (m, o) => Math.max(m, o.y + resolveCardBox(o, measuredSizes).h),
    frame.y + padTop
  );
  const prevX = node.x;
  const prevY = node.y;
  const pos = findNonOverlappingWorldPos(
    peers,
    frame.x + STAGE_FRAME_PAD_X,
    peers.length > 0 ? maxB + 16 : frame.y + padTop,
    resolveCardBox(node, measuredSizes),
    20,
    16
  );
  node.x = pos.x;
  node.y = pos.y;
  if (carriedHiddenIds && carriedHiddenIds.length > 0) {
    const dx = node.x - prevX;
    const dy = node.y - prevY;
    const carriedSet = new Set(carriedHiddenIds);
    for (const o of layer.nodes) {
      if (!carriedSet.has(o.id)) continue;
      o.frameId = frame.id;
      o.x = Math.round(o.x + dx);
      o.y = Math.round(o.y + dy);
    }
  }
}

/**
 * Commit dragged card positions and StageFrame assignments atomically while keeping
 * folded branch subtrees rigid when dropped onto a collapsed StageFrame.
 */
export function applyCommittedNodeMoves(
  layer: CanvasLayer,
  positions: ReadonlyMap<string, { x: number; y: number }>,
  frameAssignments: ReadonlyMap<string, string | null> | undefined,
  measuredSizes: ReadonlyMap<string, CardBoxSize> | undefined,
  fallbackStageTitle: string
): Array<{ nodeId: string; frameTitle: string }> {
  const preFold = resolveNodeFoldState(layer);
  for (const n of layer.nodes) {
    const p = positions.get(n.id);
    if (p) {
      n.x = p.x;
      n.y = p.y;
    }
  }
  const deposited: Array<{ nodeId: string; frameTitle: string }> = [];
  if (!frameAssignments || frameAssignments.size === 0) return deposited;

  const frameById = new Map((layer.frames ?? []).map((f) => [f.id, f]));
  const rigidlyHandled = new Set<string>();
  for (const n of layer.nodes) {
    if (!frameAssignments.has(n.id) || rigidlyHandled.has(n.id)) continue;
    const nextFrameId = frameAssignments.get(n.id);
    const prevFrameId = n.frameId;
    if (nextFrameId) {
      const parentRoot = preFold.foldedRootByHiddenId.get(n.id);
      if (parentRoot && frameAssignments.get(parentRoot) === nextFrameId) {
        n.frameId = nextFrameId;
        continue;
      }
      n.frameId = nextFrameId;
      const tf = frameById.get(nextFrameId);
      if (tf?.collapsed && prevFrameId !== nextFrameId) {
        const carried = (preFold.statsByCollapsedId.get(n.id)?.hiddenIds ?? []).filter(
          (hid) => frameAssignments.get(hid) === nextFrameId
        );
        for (const hid of carried) rigidlyHandled.add(hid);
        depositNodeIntoCollapsedFrame(layer, n, tf, measuredSizes, carried);
        deposited.push({ nodeId: n.id, frameTitle: tf.title || fallbackStageTitle });
      }
    } else {
      delete n.frameId;
    }
  }
  return deposited;
}

/**
 * Unfold a collapsed CardNode branch and resolve any collisions introduced while it was folded,
 * keeping the unfolded parent anchored and respecting pinned StageFrames (zero-op when clear).
 */
export function unfoldNodeAndSeparate(
  layer: CanvasLayer,
  nodeId: string,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>
): boolean {
  const target = layer.nodes.find((n) => n.id === nodeId);
  if (!target || !target.collapsed) return false;

  const beforeFold = resolveNodeFoldState(layer);
  const prevHidden = beforeFold.statsByCollapsedId.get(nodeId)?.hiddenIds ?? [];
  delete target.collapsed;
  if (prevHidden.length === 0) return true;

  const afterFold = resolveNodeFoldState(layer);
  const revealedIds = prevHidden.filter((id) => !afterFold.hiddenNodeIds.has(id));
  if (revealedIds.length === 0) return true;

  const sizeOf = (n: CardNode) => resolveCardBox(n, measuredSizes);
  const locked = new Set<string>([nodeBodyId(target.id)]);
  for (const f of layer.frames ?? []) {
    if (f.pinned) locked.add(frameBodyId(f.id));
  }

  if (target.frameId) {
    resolveIntraContainerCollisions(
      layer,
      target.frameId,
      new Set(revealedIds.map(nodeBodyId)),
      sizeOf,
      { lockUpper: false, lockedBodyIds: locked }
    );
    propagateContainerGrowth(layer, target.frameId, sizeOf, measuredSizes, {
      lockUpper: false,
      lockedBodyIds: locked,
    });
  } else {
    resolveSpatialBodyCollisions(
      layer,
      new Set(revealedIds.map(nodeBodyId)),
      sizeOf,
      { lockUpper: false, lockedBodyIds: locked }
    );
    expandStageFramesToFit(layer, measuredSizes);
  }
  return true;
}

/**
 * Ensure `targetNodeId` is visible in `layer` by unfolding any enclosing collapsed StageFrames
 * and any outermost-to-innermost collapsed ancestor card branches.
 */
export function revealHiddenNodeInLayer(
  layer: CanvasLayer,
  targetNodeId: string,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>
): boolean {
  let changed = false;
  for (const fid of getCollapsedAncestorsForNode(layer, targetNodeId)) {
    if (unfoldFrameAndSeparate(layer, fid, measuredSizes)) changed = true;
  }
  let guard = layer.nodes.length;
  while (guard-- > 0) {
    const fold = resolveNodeFoldState(layer);
    const rootId = fold.foldedRootByHiddenId.get(targetNodeId);
    if (!rootId) break;
    if (!unfoldNodeAndSeparate(layer, rootId, measuredSizes)) break;
    changed = true;
  }
  return changed;
}
