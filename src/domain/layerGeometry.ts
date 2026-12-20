import type { CanvasLayer, CardNode, EdgeItem, StageFrame } from "../../shared/types.js";
import {
  getNodeRect,
  getStageFramePadTop,
  getStageFrameSafeTop,
  isStageFrameUntitled,
  resolveCardBox,
  STAGE_FRAME_MIN_H,
  STAGE_FRAME_MIN_W,
  STAGE_FRAME_PAD_BOTTOM,
  STAGE_FRAME_PAD_TOP,
  STAGE_FRAME_PAD_X,
  STAGE_FRAME_SAFE_BOTTOM,
  STAGE_FRAME_SAFE_X,
  type CardBoxSize,
  type NodeRect,
} from "./cardBox.js";
import {
  buildFrameMap,
  canNestStageFrame,
  computeFoldedFrameSize,
  computeStageFrameStats,
  getChildFrameIds,
  getFrameSubtreeFrameIds,
  isFrameHiddenByAncestor,
  sortFramesParentFirst,
} from "./frameTree.js";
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
  childFrameRects?: ReadonlyArray<FrameRect>
): FrameRect {
  let minL = Infinity;
  let maxR = -Infinity;
  let minT = Infinity;
  let maxB = -Infinity;
  for (const n of nodes) {
    if (n.frameId !== frame.id) continue;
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
  childFrameRects?: ReadonlyArray<FrameRect>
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
    if (n.frameId !== frame.id) continue;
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
  opts?: { respectCollapsed?: boolean; tight?: boolean }
): Map<string, FrameRect> {
  const frames = layer.frames ?? [];
  const out = new Map<string, FrameRect>();
  if (frames.length === 0) return out;
  const respectCollapsed = opts?.respectCollapsed ?? true;
  const tight = opts?.tight ?? false;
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
        ? computeStageFrameTightRect(f, layer.nodes, nodeRects, childRects)
        : computeStageFrameRect(f, layer.nodes, nodeRects, childRects)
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
 * Compute lifted frame rect when an untitled StageFrame enters title-editing mode so its header
 * clears the topmost direct member card or child StageFrame without overlapping.
 */
export function computeUntitledFrameTitleLiftRect(
  layer: CanvasLayer,
  frame: Pick<StageFrame, "id" | "title" | "collapsed">,
  baseRect: FrameRect,
  resolvedFrameRects?: ReadonlyMap<string, FrameRect>
): FrameRect {
  if (!isStageFrameUntitled(frame) || frame.collapsed) return baseRect;
  let memberMinY = Infinity;
  for (const n of layer.nodes) {
    if (n.frameId === frame.id && n.y < memberMinY) memberMinY = n.y;
  }
  for (const cf of layer.frames ?? []) {
    if (cf.parentFrameId !== frame.id) continue;
    const cy = resolvedFrameRects?.get(cf.id)?.y ?? cf.y;
    if (cy < memberMinY) memberMinY = cy;
  }
  if (!Number.isFinite(memberMinY)) return baseRect;
  const desiredTop = Math.round(memberMinY - STAGE_FRAME_PAD_TOP);
  if (baseRect.y > desiredTop) {
    const lift = baseRect.y - desiredTop;
    return {
      x: baseRect.x,
      y: desiredTop,
      w: baseRect.w,
      h: Math.round(baseRect.h + lift),
    };
  }
  return baseRect;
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

/**
 * Synchronize explicit `frameId` membership after a user moves or resizes a StageFrame:
 * - Free cards whose center now falls inside `rect` join `frameId`.
 * - Previous members of `frameId` whose center fell outside `rect` detach (or transfer to another enclosing frame).
 * - Finally ensures `frame` safely encloses every remaining/newly captured member without shrinking manual margins.
 */
export function syncFrameMembershipForRect(
  layer: CanvasLayer,
  frameId: string,
  rect: FrameRect,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>
): void {
  const targetFrame = (layer.frames ?? []).find((f) => f.id === frameId);
  if (!targetFrame) return;

  targetFrame.x = Math.round(rect.x);
  targetFrame.y = Math.round(rect.y);
  targetFrame.w = Math.max(STAGE_FRAME_MIN_W, Math.round(rect.w));
  targetFrame.h = Math.max(STAGE_FRAME_MIN_H, Math.round(rect.h));

  const rects = new Map<string, NodeRect>();
  for (const n of layer.nodes) {
    rects.set(n.id, getNodeRect({ x: n.x, y: n.y }, resolveCardBox(n, measuredSizes)));
  }

  const allRects = computeAllStageFrameRects(layer, rects, { respectCollapsed: true });
  const otherFrameRects = new Map<string, FrameRect>();
  for (const f of layer.frames ?? []) {
    if (f.id === frameId) continue;
    otherFrameRects.set(f.id, allRects.get(f.id) ?? f);
  }

  const fx = targetFrame.x;
  const fy = targetFrame.y;
  const fr = fx + targetFrame.w;
  const fb = fy + targetFrame.h;

  // Never steal cards that already belong to a child frame nested inside targetFrame
  const childIds = new Set(getChildFrameIds(frameId, layer.frames));

  for (const n of layer.nodes) {
    if (n.frameId && childIds.has(n.frameId)) continue;
    const r = rects.get(n.id);
    if (!r) continue;
    const insideTarget = r.cx >= fx && r.cx <= fr && r.cy >= fy && r.cy <= fb;
    if (n.frameId === frameId) {
      if (!insideTarget) {
        const fallback = findFrameContainingPoint(
          { x: r.cx, y: r.cy },
          layer,
          otherFrameRects,
          frameId
        );
        if (fallback) n.frameId = fallback;
        else delete n.frameId;
      }
    } else if (!n.frameId && insideTarget) {
      n.frameId = frameId;
    }
  }

  const childRects: FrameRect[] = [];
  for (const cid of childIds) {
    const cr = allRects.get(cid);
    if (cr) childRects.push(cr);
  }
  const settled = computeStageFrameRect(targetFrame, layer.nodes, rects, childRects);
  targetFrame.x = settled.x;
  targetFrame.y = settled.y;
  targetFrame.w = settled.w;
  targetFrame.h = settled.h;
}

/**
 * Synchronize `parentFrameId` after moving a StageFrame (supports nesting depth <= 2):
 * - If the moved frame's center lands inside an eligible outer zone frame, reparent under it and expand the parent.
 * - If previously nested and dragged outside its parent's bounds, detach cleanly back to root.
 */
export function syncNestedFrameParentForRect(
  layer: CanvasLayer,
  frameId: string,
  rect: FrameRect,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>
): StageFrame | null {
  const frames = layer.frames ?? [];
  const target = frames.find((f) => f.id === frameId);
  if (!target) return null;
  const rects = new Map<string, NodeRect>();
  for (const n of layer.nodes) {
    rects.set(n.id, getNodeRect({ x: n.x, y: n.y }, resolveCardBox(n, measuredSizes)));
  }
  const detachedFrames = frames.map((f) =>
    f.id === frameId && f.parentFrameId ? { ...f, parentFrameId: undefined } : f
  );
  const detachedLayer: CanvasLayer = { ...layer, frames: detachedFrames };
  const allRects = computeAllStageFrameRects(detachedLayer, rects, { respectCollapsed: true });
  const frameById = buildFrameMap(frames);
  const center = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
  const candidateId = findFrameContainingPoint(center, detachedLayer, allRects, frameId, frameId);
  let curId: string | undefined = candidateId ?? undefined;
  let eligible: StageFrame | null = null;
  const seen = new Set<string>();
  while (curId && !seen.has(curId)) {
    seen.add(curId);
    const cand = frameById.get(curId);
    if (!cand) break;
    if (!cand.collapsed && canNestStageFrame(frames, frameId, cand.id)) {
      eligible = cand;
      break;
    }
    curId = cand.parentFrameId;
  }
  if (eligible) {
    target.parentFrameId = eligible.id;
    expandStageFramesToFit(layer, measuredSizes);
    return eligible;
  }
  if (target.parentFrameId) {
    const prevParent = frameById.get(target.parentFrameId);
    const pr = prevParent ? allRects.get(prevParent.id) : null;
    const stillInside =
      pr && center.x >= pr.x && center.x <= pr.x + pr.w && center.y >= pr.y && center.y <= pr.y + pr.h;
    if (!stillInside) {
      delete target.parentFrameId;
    } else if (prevParent) {
      expandStageFramesToFit(layer, measuredSizes);
      return prevParent;
    }
  }
  return null;
}
