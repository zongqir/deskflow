import type { CanvasLayer, StageFrame } from "../../shared/types.js";
import {
  getNodeRect,
  isStageFrameUntitled,
  resolveCardBox,
  STAGE_FRAME_MIN_H,
  STAGE_FRAME_MIN_W,
  STAGE_FRAME_PAD_TOP,
  type CardBoxSize,
  type NodeRect,
} from "./cardBox.js";
import {
  buildFrameMap,
  canNestStageFrame,
  getChildFrameIds,
} from "./frameTree.js";
import {
  computeAllStageFrameRects,
  computeStageFrameRect,
  expandStageFramesToFit,
  findFrameContainingPoint,
  type FrameRect,
} from "./layerGeometry.js";
import { resolveNodeFoldState } from "./nodeFold.js";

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
  const hiddenByFold = resolveNodeFoldState(layer).hiddenNodeIds;
  let memberMinY = Infinity;
  for (const n of layer.nodes) {
    if (n.frameId === frame.id && !hiddenByFold.has(n.id) && n.y < memberMinY) memberMinY = n.y;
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
 * Find the deepest eligible non-collapsed ancestor StageFrame capable of nesting `frameId`
 * around `center` while enforcing MAX_STAGE_FRAME_DEPTH and cycle freedom.
 */
export function findEligibleNestParentFrame(
  center: { x: number; y: number },
  frameId: string,
  layer: CanvasLayer,
  frameRects?: ReadonlyMap<string, FrameRect>
): StageFrame | null {
  const frames = layer.frames ?? [];
  if (frames.length <= 1) return null;
  const frameById = buildFrameMap(frames);
  let curId: string | undefined =
    findFrameContainingPoint(center, layer, frameRects, frameId, frameId) ?? undefined;
  const seen = new Set<string>();
  while (curId && !seen.has(curId)) {
    seen.add(curId);
    const cand = frameById.get(curId);
    if (!cand) break;
    if (!cand.collapsed && canNestStageFrame(frames, frameId, cand.id)) {
      return cand;
    }
    curId = cand.parentFrameId;
  }
  return null;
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
  const nodeFoldBefore = resolveNodeFoldState(layer);
  const nodeById = new Map(layer.nodes.map((n) => [n.id, n]));
  const changedFoldedRootFrame = new Map<string, string | null>();

  for (const n of layer.nodes) {
    if (nodeFoldBefore.hiddenNodeIds.has(n.id)) continue;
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
        if (nodeFoldBefore.statsByCollapsedId.has(n.id)) {
          changedFoldedRootFrame.set(n.id, fallback ?? null);
        }
      }
    } else if (!n.frameId && insideTarget) {
      n.frameId = frameId;
      if (nodeFoldBefore.statsByCollapsedId.has(n.id)) {
        changedFoldedRootFrame.set(n.id, frameId);
      }
    }
  }

  for (const [rootId, nextFid] of changedFoldedRootFrame) {
    const hiddenIds = nodeFoldBefore.statsByCollapsedId.get(rootId)?.hiddenIds ?? [];
    for (const hid of hiddenIds) {
      const hn = nodeById.get(hid);
      if (!hn) continue;
      if (nextFid) hn.frameId = nextFid;
      else delete hn.frameId;
    }
  }

  const childRects: FrameRect[] = [];
  for (const cid of childIds) {
    const cr = allRects.get(cid);
    if (cr) childRects.push(cr);
  }
  const settled = computeStageFrameRect(
    targetFrame,
    layer.nodes,
    rects,
    childRects,
    resolveNodeFoldState(layer).hiddenNodeIds
  );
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
  const eligible = findEligibleNestParentFrame(center, frameId, detachedLayer, allRects);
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
