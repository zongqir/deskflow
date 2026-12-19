import type { CanvasLayer, CardNode } from "../../shared/types.js";
import {
  getStageFramePadTop,
  STAGE_FRAME_MIN_H,
  STAGE_FRAME_MIN_W,
  STAGE_FRAME_PAD_BOTTOM,
  STAGE_FRAME_PAD_X,
  type CardBoxSize,
} from "./cardBox.js";
import {
  buildFrameMap,
  getChildFrameIds,
  getFrameSubtreeFrameIds,
  getRootFrameId,
  sortFramesParentFirst,
} from "./frameTree.js";
import { frameBodyId, resolveSpatialBodyCollisions } from "./spatialSeparation.js";

export interface PinnedScope {
  pinnedFrameIds: Set<string>;
  pinnedNodeIds: Set<string>;
}

/**
 * Snapshot StageFrame member IDs before auto-layout shifts any nodes.
 */
export function snapshotFrameMembers(
  layer: CanvasLayer,
  allNodeMap: ReadonlyMap<string, CardNode>,
  sizeOf: (id: string) => CardBoxSize,
  stageMembersOverride?: ReadonlyMap<string, string[]>
): Map<string, string[]> {
  const frameMembers = new Map<string, string[]>();
  const hasAnyExplicitFrameId = layer.nodes.some((n) => Boolean(n.frameId));
  for (const f of layer.frames ?? []) {
    const override = stageMembersOverride?.get(f.id);
    const members = override
      ? override.filter((id) => allNodeMap.has(id))
      : layer.nodes
          .filter((n) => {
            if (n.frameId) return n.frameId === f.id;
            if (hasAnyExplicitFrameId) return false;
            const s = sizeOf(n.id);
            const cx = n.x + s.w / 2;
            const cy = n.y + s.h / 2;
            return cx >= f.x && cx <= f.x + f.w && cy >= f.y && cy <= f.y + f.h;
          })
          .map((n) => n.id);
    if (members.length > 0) {
      frameMembers.set(f.id, members);
    }
  }
  return frameMembers;
}

/**
 * Identify StageFrames marked `pinned` and their member cards during full-layer auto-layout:
 * - Propagates pinning hierarchically across a pinned frame's root outer zone subtree so a pinned
 *   child stage never causes its outer zone to stretch across other zones on auto-layout.
 * - Partial/local layout (`isPartial === true`) only freezes external pinned frames outside the selection.
 */
export function collectPinnedScope(
  layer: CanvasLayer,
  isPartial: boolean,
  frameMembers: ReadonlyMap<string, string[]>,
  scopeIdSet?: ReadonlySet<string>
): PinnedScope {
  const pinnedFrameIds = new Set<string>();
  const pinnedNodeIds = new Set<string>();
  const frames = layer.frames ?? [];
  const frameById = buildFrameMap(frames);

  for (const f of frames) {
    if (!f.pinned) continue;
    const rootId = isPartial ? f.id : getRootFrameId(f.id, frameById);
    const subtreeIds = getFrameSubtreeFrameIds(rootId, frames);
    const subtreeMembers: string[] = [];
    for (const sid of subtreeIds) {
      for (const nid of frameMembers.get(sid) ?? []) subtreeMembers.push(nid);
    }
    if (isPartial && scopeIdSet && subtreeMembers.some((id) => scopeIdSet.has(id))) continue;
    for (const sid of subtreeIds) pinnedFrameIds.add(sid);
    for (const id of subtreeMembers) pinnedNodeIds.add(id);
  }

  return { pinnedFrameIds, pinnedNodeIds };
}

/**
 * Refit non-pinned StageFrames bottom-up (child stages before outer zones) affected by `scopeIdSet`.
 * Preserves expanded width/height of manually collapsed frames while applying their new origin.
 */
export function refitAffectedStageFrames(
  layer: CanvasLayer,
  allNodeMap: ReadonlyMap<string, CardNode>,
  sizeOf: (id: string) => CardBoxSize,
  activeFrameMembers: ReadonlyMap<string, string[]>,
  scopeIdSet: ReadonlySet<string>,
  pinnedFrameIds: ReadonlySet<string>,
  isPartial: boolean,
  shiftX: number,
  shiftY: number,
  compoundFrameRects: ReadonlyMap<string, { x: number; y: number; w: number; h: number }> | null
): void {
  const frames = layer.frames ?? [];
  const postOrder = sortFramesParentFirst(frames).reverse();
  const computedRects = new Map<string, { x: number; y: number; w: number; h: number }>();

  for (const f of postOrder) {
    if (!isPartial && pinnedFrameIds.has(f.id)) {
      computedRects.set(f.id, { x: f.x, y: f.y, w: f.w, h: f.h });
      continue;
    }
    const cRect = compoundFrameRects?.get(f.id);
    if (cRect) {
      f.x = Math.round(cRect.x + shiftX);
      f.y = Math.round(cRect.y + shiftY);
      if (!f.collapsed) {
        f.w = Math.round(cRect.w);
        f.h = Math.round(cRect.h);
      }
      computedRects.set(f.id, { x: f.x, y: f.y, w: Math.round(cRect.w), h: Math.round(cRect.h) });
      continue;
    }
    const members = activeFrameMembers.get(f.id) ?? [];
    const childIds = getChildFrameIds(f.id, frames);
    if (members.length === 0 && childIds.length === 0) continue;
    const childAffected = childIds.some((cid) => computedRects.has(cid) && (() => {
      const cf = frames.find((item) => item.id === cid);
      const prev = cf ? `${cf.x},${cf.y},${cf.w},${cf.h}` : "";
      const next = computedRects.get(cid)!;
      return `${next.x},${next.y},${next.w},${next.h}` !== prev;
    })());
    const anySubtreeInScope =
      members.some((id) => scopeIdSet.has(id)) ||
      Array.from(getFrameSubtreeFrameIds(f.id, frames)).some((sid) =>
        (activeFrameMembers.get(sid) ?? []).some((id) => scopeIdSet.has(id))
      );
    if (isPartial && !anySubtreeInScope && !childAffected) continue;
    let fMinX = Infinity;
    let fMaxX = -Infinity;
    let fMinY = Infinity;
    let fMaxY = -Infinity;
    for (const id of members) {
      const n = allNodeMap.get(id);
      if (!n) continue;
      const s = sizeOf(id);
      fMinX = Math.min(fMinX, n.x);
      fMaxX = Math.max(fMaxX, n.x + s.w);
      fMinY = Math.min(fMinY, n.y);
      fMaxY = Math.max(fMaxY, n.y + s.h);
    }
    for (const cid of childIds) {
      const cr = computedRects.get(cid);
      if (!cr) continue;
      fMinX = Math.min(fMinX, cr.x);
      fMaxX = Math.max(fMaxX, cr.x + cr.w);
      fMinY = Math.min(fMinY, cr.y);
      fMaxY = Math.max(fMaxY, cr.y + cr.h);
    }
    if (Number.isFinite(fMinX)) {
      const padTop = getStageFramePadTop(f);
      f.x = Math.round(fMinX - STAGE_FRAME_PAD_X);
      f.y = Math.round(fMinY - padTop);
      if (!f.collapsed) {
        f.w = Math.max(STAGE_FRAME_MIN_W, Math.round(fMaxX - fMinX + STAGE_FRAME_PAD_X * 2));
        f.h = Math.max(
          STAGE_FRAME_MIN_H,
          Math.round(fMaxY - fMinY + padTop + STAGE_FRAME_PAD_BOTTOM)
        );
      }
      computedRects.set(f.id, { x: f.x, y: f.y, w: f.w, h: f.h });
    }
  }
}

/**
 * Push any unlocked cards or unlocked StageFrames clear of immovable `pinnedFrameIds`
 * without displacing pinned frames or their members by even 1px.
 */
export function resolvePinnedFrameCollisions(
  layer: CanvasLayer,
  pinnedFrameIds: ReadonlySet<string>,
  sizeOf: (n: CardNode) => CardBoxSize,
  frameMembers: ReadonlyMap<string, string[]>
): boolean {
  if (pinnedFrameIds.size === 0) return false;
  const frameById = buildFrameMap(layer.frames);
  const seedBodies = new Set<string>();
  for (const fid of pinnedFrameIds) {
    seedBodies.add(frameBodyId(getRootFrameId(fid, frameById)));
  }
  return resolveSpatialBodyCollisions(layer, seedBodies, sizeOf, {
    lockUpper: false,
    frameMembershipOverride: frameMembers,
  });
}

export type AutoLayoutTargetResolution =
  | { kind: "full" }
  | { kind: "partial"; targetSet: Set<string> }
  | { kind: "insufficient" };

/**
 * Resolve auto-layout target cards when the selection may include cards, StageFrames, or both.
 * - Explicit batch requests (`explicitIds !== undefined`, e.g. MultiSelectBar "局部整理") NEVER
 *   fall back to full-layer layout when the expanded selection has < 2 cards.
 */
export function resolveAutoLayoutTargets(
  layer: CanvasLayer,
  explicitIds: string[] | undefined,
  selectedIds: ReadonlySet<string>,
  selectedFrameIds: ReadonlySet<string>
): AutoLayoutTargetResolution {
  const expandWithFrames = (baseNodeIds: Iterable<string>): Set<string> => {
    const out = new Set<string>(baseNodeIds);
    if (selectedFrameIds.size > 0 && (layer.frames?.length ?? 0) > 0) {
      const coveredFrames = new Set<string>();
      for (const fid of selectedFrameIds) {
        for (const sid of getFrameSubtreeFrameIds(fid, layer.frames)) coveredFrames.add(sid);
      }
      for (const n of layer.nodes) {
        if (n.frameId && coveredFrames.has(n.frameId)) out.add(n.id);
      }
    }
    return out;
  };

  if (explicitIds !== undefined) {
    const expanded = expandWithFrames(explicitIds);
    if (expanded.size < 2) return { kind: "insufficient" };
    return { kind: "partial", targetSet: expanded };
  }

  const totalSelected = selectedIds.size + selectedFrameIds.size;
  if (totalSelected >= 2) {
    const expanded = expandWithFrames(selectedIds);
    if (expanded.size >= 2 && expanded.size < layer.nodes.length) {
      return { kind: "partial", targetSet: expanded };
    }
  }
  return { kind: "full" };
}
