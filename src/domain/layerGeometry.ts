import type { CanvasLayer, CardNode, EdgeItem } from "../../shared/types.js";
import {
  getNodeRect,
  getStageFramePadTop,
  getStageFrameSafeTop,
  isStageFrameUntitled,
  resolveCardBox,
  STAGE_FRAME_MIN_H,
  STAGE_FRAME_MIN_W,
  STAGE_FRAME_PAD_BOTTOM,
  STAGE_FRAME_PAD_X,
  STAGE_FRAME_SAFE_BOTTOM,
  STAGE_FRAME_SAFE_X,
  type CardBoxSize,
  type NodeRect,
} from "./cardBox.js";
import {
  buildFrameMap,
  computeFoldedFrameSize,
  computeStageFrameStats,
  getChildFrameIds,
  getFrameSubtreeFrameIds,
  isFrameHiddenByAncestor,
  sortFramesParentFirst,
} from "./frameTree.js";
import { resolveNodeFoldState } from "./nodeFold.js";
export { materializeImplicitFrameIds, migrateBoardToV2 } from "./boardMigration.js";

export interface FrameRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ResolvedLayerGeometry {
  /** Canonical world Top-Left rect + center for every node (0 implicit coordinate overrides) */
  rects: Map<string, NodeRect>;
  /** Effective visual StageFrame rects (collapsed frames take compact dossier bounds; parents enclose child frames) */
  frameRects: Map<string, FrameRect>;
  /** Full expanded StageFrame rects (ignoring manual collapsed state, used for layout & unfold collision) */
  expandedFrameRects: Map<string, FrameRect>;
  /** Single unified edge list (`layer.edges`) */
  allEdges: EdgeItem[];
}

/** Single-track helper returning the layer's canonical edges */
export function collectAllLayerEdges(layer: CanvasLayer): EdgeItem[] {
  return layer.edges;
}

/**
 * Compute tight bounding box for a StageFrame around its explicit `frameId` members.
 * Empty frames preserve their stored (x, y, w, h) clamped to minimum frame size.
 */
export function computeStageFrameTightRect(
  frame: { id: string; title?: string; x: number; y: number; w: number; h: number },
  nodes: CardNode[],
  rects: ReadonlyMap<string, NodeRect>,
  childFrameRects?: ReadonlyArray<FrameRect>,
  hiddenNodeIds?: ReadonlySet<string>
): FrameRect {
  let minL = Infinity;
  let maxR = -Infinity;
  let minT = Infinity;
  let maxB = -Infinity;
  for (const n of nodes) {
    if (n.frameId !== frame.id || hiddenNodeIds?.has(n.id)) continue;
    const r = rects.get(n.id);
    if (!r) continue;
    if (r.left < minL) minL = r.left;
    if (r.right > maxR) maxR = r.right;
    if (r.top < minT) minT = r.top;
    if (r.bottom > maxB) maxB = r.bottom;
  }
  if (childFrameRects) {
    for (const cr of childFrameRects) {
      if (cr.x < minL) minL = cr.x;
      if (cr.x + cr.w > maxR) maxR = cr.x + cr.w;
      if (cr.y < minT) minT = cr.y;
      if (cr.y + cr.h > maxB) maxB = cr.y + cr.h;
    }
  }
  if (!Number.isFinite(minL)) {
    return {
      x: Math.round(frame.x),
      y: Math.round(frame.y),
      w: Math.max(STAGE_FRAME_MIN_W, Math.round(frame.w)),
      h: Math.max(STAGE_FRAME_MIN_H, Math.round(frame.h)),
    };
  }
  const padTop = getStageFramePadTop(frame);
  const left = Math.round(minL - STAGE_FRAME_PAD_X);
  const top = Math.round(minT - padTop);
  const right = Math.round(maxR + STAGE_FRAME_PAD_X);
  const bottom = Math.round(maxB + STAGE_FRAME_PAD_BOTTOM);
  return {
    x: left,
    y: top,
    w: Math.max(STAGE_FRAME_MIN_W, right - left),
    h: Math.max(STAGE_FRAME_MIN_H, bottom - top),
  };
}

/**
 * Compute effective StageFrame bounds preserving user-adjusted padding/margins:
 * - Empty frames preserve their stored (x, y, w, h).
 * - Sides that safely enclose all explicit `frameId` members keep the stored boundary verbatim.
 * - Any side breached by a member expands outward with comfortable STAGE_FRAME_PAD_* clearance.
 */
export function computeStageFrameRect(
  frame: { id: string; title?: string; x: number; y: number; w: number; h: number },
  nodes: CardNode[],
  rects: ReadonlyMap<string, NodeRect>,
  childFrameRects?: ReadonlyArray<FrameRect>,
  hiddenNodeIds?: ReadonlySet<string>
): FrameRect {
  const storedL = frame.x;
  const storedT = frame.y;
  const storedW = Math.max(STAGE_FRAME_MIN_W, frame.w);
  const storedH = Math.max(STAGE_FRAME_MIN_H, frame.h);
  const storedR = storedL + storedW;
  const storedB = storedT + storedH;

  let minL = Infinity;
  let maxR = -Infinity;
  let minT = Infinity;
  let maxB = -Infinity;
  for (const n of nodes) {
    if (n.frameId !== frame.id || hiddenNodeIds?.has(n.id)) continue;
    const r = rects.get(n.id);
    if (!r) continue;
    if (r.left < minL) minL = r.left;
    if (r.right > maxR) maxR = r.right;
    if (r.top < minT) minT = r.top;
    if (r.bottom > maxB) maxB = r.bottom;
  }
  if (childFrameRects) {
    for (const cr of childFrameRects) {
      if (cr.x < minL) minL = cr.x;
      if (cr.x + cr.w > maxR) maxR = cr.x + cr.w;
      if (cr.y < minT) minT = cr.y;
      if (cr.y + cr.h > maxB) maxB = cr.y + cr.h;
    }
  }
  if (!Number.isFinite(minL)) {
    return {
      x: Math.round(storedL),
      y: Math.round(storedT),
      w: Math.round(storedW),
      h: Math.round(storedH),
    };
  }

  const padTop = getStageFramePadTop(frame);
  const safeTop = getStageFrameSafeTop(frame);
  const effL =
    storedL <= minL - STAGE_FRAME_SAFE_X
      ? storedL
      : Math.min(storedL, minL - STAGE_FRAME_PAD_X);
  const effT =
    storedT <= minT - safeTop
      ? storedT
      : Math.min(storedT, minT - padTop);
  const effR =
    storedR >= maxR + STAGE_FRAME_SAFE_X
      ? storedR
      : Math.max(storedR, maxR + STAGE_FRAME_PAD_X);
  const effB =
    storedB >= maxB + STAGE_FRAME_SAFE_BOTTOM
      ? storedB
      : Math.max(storedB, maxB + STAGE_FRAME_PAD_BOTTOM);

  const left = Math.round(effL);
  const top = Math.round(effT);
  return {
    x: left,
    y: top,
    w: Math.max(STAGE_FRAME_MIN_W, Math.round(effR - left)),
    h: Math.max(STAGE_FRAME_MIN_H, Math.round(effB - top)),
  };
}

/** Post-order bottom-up computation of all StageFrame rects (child stages before outer zones). */
export function computeAllStageFrameRects(
  layer: CanvasLayer,
  nodeRects: ReadonlyMap<string, NodeRect>,
  opts?: { respectCollapsed?: boolean; tight?: boolean; respectNodeFold?: boolean }
): Map<string, FrameRect> {
  const frames = layer.frames ?? [];
  const out = new Map<string, FrameRect>();
  if (frames.length === 0) return out;
  const respectCollapsed = opts?.respectCollapsed ?? true;
  const tight = opts?.tight ?? false;
  const hiddenNodeIds =
    (opts?.respectNodeFold ?? true) ? resolveNodeFoldState(layer).hiddenNodeIds : undefined;
  // Reverse parent-first order => deepest child frames computed first, outer parent frames last
  const postOrder = sortFramesParentFirst(frames).reverse();
  for (const f of postOrder) {
    if (respectCollapsed && f.collapsed) {
      const sz = computeFoldedFrameSize(computeStageFrameStats(layer, f.id), isStageFrameUntitled(f));
      out.set(f.id, { x: Math.round(f.x), y: Math.round(f.y), w: sz.w, h: sz.h });
      continue;
    }
    const childRects: FrameRect[] = [];
    for (const cid of getChildFrameIds(f.id, frames)) {
      const cr = out.get(cid);
      if (cr) childRects.push(cr);
    }
    out.set(
      f.id,
      tight
        ? computeStageFrameTightRect(f, layer.nodes, nodeRects, childRects, hiddenNodeIds)
        : computeStageFrameRect(f, layer.nodes, nodeRects, childRects, hiddenNodeIds)
    );
  }
  return out;
}

/**
 * Pure single-track geometry resolver (<0.2ms):
 * - Every node's render rect is directly derived from its canonical Top-Left (x, y) + real DOM dimensions.
 * - StageFrames compute bottom-up so outer zones enclose nested child stages cleanly while collapsed frames take compact dossier bounds.
 */
export function resolveLayerGeometry(
  layer: CanvasLayer,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>
): ResolvedLayerGeometry {
  const rects = new Map<string, NodeRect>();
  for (const n of layer.nodes) {
    rects.set(n.id, getNodeRect({ x: n.x, y: n.y }, resolveCardBox(n, measuredSizes)));
  }

  const expandedFrameRects = computeAllStageFrameRects(layer, rects, { respectCollapsed: false });
  const hasCollapsed = (layer.frames ?? []).some((f) => Boolean(f.collapsed));
  const frameRects = hasCollapsed
    ? computeAllStageFrameRects(layer, rects, { respectCollapsed: true })
    : expandedFrameRects;

  return {
    rects,
    frameRects,
    expandedFrameRects,
    allEdges: layer.edges,
  };
}

/** Find deepest visible StageFrame whose rect contains a world point (inner child stages win over outer zones). */
export function findFrameContainingPoint(
  point: { x: number; y: number },
  layer: CanvasLayer,
  frameRects?: ReadonlyMap<string, FrameRect>,
  excludeFrameId?: string,
  excludeSubtreeOf?: string
): string | null {
  const frames = sortFramesParentFirst(layer.frames);
  const frameById = buildFrameMap(frames);
  const excludedSubtree = excludeSubtreeOf ? getFrameSubtreeFrameIds(excludeSubtreeOf, frames) : null;
  for (let i = frames.length - 1; i >= 0; i--) {
    const f = frames[i];
    if (excludeFrameId && f.id === excludeFrameId) continue;
    if (excludedSubtree?.has(f.id)) continue;
    if (isFrameHiddenByAncestor(f.id, frameById)) continue;
    const r = frameRects?.get(f.id) ?? f;
    if (point.x >= r.x && point.x <= r.x + r.w && point.y >= r.y && point.y <= r.y + r.h) {
      return f.id;
    }
  }
  return null;
}

/**
 * Expand persisted StageFrame bounds in-place ONLY where explicit members overflow,
 * preserving user-resized margins and manual whitespace.
 * Returns the set of frame IDs whose geometry actually changed.
 */
export function expandStageFramesToFit(
  layer: CanvasLayer,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>,
  onlyFrameIds?: ReadonlySet<string>
): Set<string> {
  const expanded = new Set<string>();
  const frames = layer.frames;
  if (!frames || frames.length === 0) return expanded;
  const rects = new Map<string, NodeRect>();
  for (const n of layer.nodes) {
    rects.set(n.id, getNodeRect({ x: n.x, y: n.y }, resolveCardBox(n, measuredSizes)));
  }
  const computed = computeAllStageFrameRects(layer, rects, { respectCollapsed: false });
  for (const f of sortFramesParentFirst(frames).reverse()) {
    if (onlyFrameIds && !onlyFrameIds.has(f.id)) continue;
    const next = computed.get(f.id);
    if (!next) continue;
    if (f.x !== next.x || f.y !== next.y || f.w !== next.w || f.h !== next.h) {
      f.x = next.x;
      f.y = next.y;
      f.w = next.w;
      f.h = next.h;
      expanded.add(f.id);
    }
  }
  return expanded;
}

/** Tightly refit persisted StageFrame bounds in-place around their explicit members & child frames */
export function refitStageFrames(
  layer: CanvasLayer,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>,
  onlyFrameIds?: ReadonlySet<string>
): void {
  const frames = layer.frames;
  if (!frames || frames.length === 0) return;
  const rects = new Map<string, NodeRect>();
  for (const n of layer.nodes) {
    rects.set(n.id, getNodeRect({ x: n.x, y: n.y }, resolveCardBox(n, measuredSizes)));
  }
  const tightRects = computeAllStageFrameRects(layer, rects, { respectCollapsed: false, tight: true });
  for (const f of sortFramesParentFirst(frames).reverse()) {
    if (onlyFrameIds && !onlyFrameIds.has(f.id)) continue;
    const hasMembers =
      layer.nodes.some((n) => n.frameId === f.id) ||
      frames.some((c) => c.parentFrameId === f.id);
    if (!hasMembers) continue;
    const next = tightRects.get(f.id);
    if (!next) continue;
    f.x = next.x;
    f.y = next.y;
    f.w = next.w;
    f.h = next.h;
  }
}
