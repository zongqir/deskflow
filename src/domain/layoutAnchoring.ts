import type { CanvasLayer, CardNode, PortSide } from "../../shared/types.js";
import {
  STAGE_FRAME_PAD_BOTTOM,
  STAGE_FRAME_PAD_TOP,
  STAGE_FRAME_PAD_X,
  type CardBoxSize,
} from "./cardBox.js";
import {
  computeOrigBounds,
  nodeCenterX,
  SIDE_THRESHOLD_PX,
  type LayoutBlock,
  type LayoutEdge,
  type LocalLayoutResult,
} from "./layoutComponents.js";
import { buildFrameMap, isFrameHiddenByAncestor, isNodeHiddenByCollapsedFrame } from "./frameTree.js";
import { resolveLayerGeometry, type FrameRect } from "./layerGeometry.js";
import {
  bodyIdForNode,
  findCollidingFrameBodyIds,
  resolveSpatialBodyCollisions,
} from "./spatialSeparation.js";
import { resolveAutoEdgePorts } from "./edgeRouting.js";
import { SIDE_NORMALS } from "./orthoRouter.js";
import { resolvePinnedFrameCollisions } from "./pinnedFrameLayout.js";
import { resolveSubsetExternalCollisions } from "./treeCollision.js";

export interface NodeCenterSnapshot {
  cx: number;
  cy: number;
  hw: number;
  hh: number;
}

function portFacingDot(side: PortSide, dx: number, dy: number, isTarget: boolean): number {
  const n = SIDE_NORMALS[side];
  const sign = isTarget ? -1 : 1;
  return sign * (dx * n.x + dy * n.y);
}

/**
 * Reconcile manual edge bends & explicit port locks after layout positions settle:
 * - Preserves `bend` when relative endpoint delta `(dx, dy)` is unchanged (no-op or rigid shift).
 * - Preserves `fromSide`/`toSide` unless layout changes the edge's auto flow orientation
 *   (axis rotation or endpoint swap) or flips a port that previously faced toward its counterpart
 *   (exempting same-side arches orthogonal to the active flow axis).
 */
export function reconcileEdgeOverridesAfterLayout(
  edges: CanvasLayer["edges"],
  scopeIdSet: ReadonlySet<string>,
  beforeCenters: ReadonlyMap<string, NodeCenterSnapshot>,
  afterNodes: ReadonlyMap<string, CardNode>,
  sizeOf: (id: string) => CardBoxSize
): void {
  for (const e of edges) {
    if (!scopeIdSet.has(e.from) || !scopeIdSet.has(e.to)) continue;
    const beforeA = beforeCenters.get(e.from);
    const beforeB = beforeCenters.get(e.to);
    const afterA = afterNodes.get(e.from);
    const afterB = afterNodes.get(e.to);
    if (!beforeA || !beforeB || !afterA || !afterB) continue;

    const sa = sizeOf(e.from);
    const sb = sizeOf(e.to);
    const oldDx = beforeB.cx - beforeA.cx;
    const oldDy = beforeB.cy - beforeA.cy;
    const newDx = afterB.x + sb.w / 2 - (afterA.x + sa.w / 2);
    const newDy = afterB.y + sb.h / 2 - (afterA.y + sa.h / 2);

    if (e.bend && (Math.abs(newDx - oldDx) > 0.5 || Math.abs(newDy - oldDy) > 0.5)) {
      delete e.bend;
    }

    if (!e.fromSide && !e.toSide) continue;

    const oldAuto = resolveAutoEdgePorts(
      oldDx,
      oldDy,
      beforeA.hw,
      beforeA.hh,
      beforeB.hw,
      beforeB.hh,
      undefined,
      undefined,
      1
    );
    const newAuto = resolveAutoEdgePorts(
      newDx,
      newDy,
      sa.w / 2,
      sa.h / 2,
      sb.w / 2,
      sb.h / 2,
      undefined,
      undefined,
      1
    );

    let stale = oldAuto.from !== newAuto.from || oldAuto.to !== newAuto.to;
    if (!stale) {
      const sameSideOrthogonalArch =
        e.fromSide !== undefined &&
        e.fromSide === e.toSide &&
        (newAuto.horizontalFlow
          ? e.fromSide === "top" || e.fromSide === "bottom"
          : e.fromSide === "left" || e.fromSide === "right");
      if (!sameSideOrthogonalArch) {
        if (
          e.fromSide &&
          portFacingDot(e.fromSide, oldDx, oldDy, false) > 0 &&
          portFacingDot(e.fromSide, newDx, newDy, false) <= 0
        ) {
          stale = true;
        }
        if (
          e.toSide &&
          portFacingDot(e.toSide, oldDx, oldDy, true) > 0 &&
          portFacingDot(e.toSide, newDx, newDy, true) <= 0
        ) {
          stale = true;
        }
      }
    }

    if (stale) {
      if (e.fromSide) delete e.fromSide;
      if (e.toSide) delete e.toSide;
    }
  }
}

/** Deduplicate directed edges within `scopeIdSet` (solid edge wins over dashed on duplicate pair). */
export function dedupeScopeEdges(
  edges: CanvasLayer["edges"],
  scopeIdSet: ReadonlySet<string>,
  foldedRootByHiddenId?: ReadonlyMap<string, string>
): LayoutEdge[] {
  const directedEdges: LayoutEdge[] = [];
  const edgeByPair = new Map<string, LayoutEdge>();
  for (const e of edges) {
    const from = foldedRootByHiddenId?.get(e.from) ?? e.from;
    const to = foldedRootByHiddenId?.get(e.to) ?? e.to;
    if (from === to) continue;
    if (!scopeIdSet.has(from) || !scopeIdSet.has(to)) continue;
    const key = `${from}->${to}`;
    const existing = edgeByPair.get(key);
    if (!existing) {
      const entry: LayoutEdge = { from, to, ...(e.dashed ? { dashed: true } : {}) };
      edgeByPair.set(key, entry);
      directedEdges.push(entry);
    } else if (existing.dashed && !e.dashed) {
      delete existing.dashed;
    }
  }
  return directedEdges;
}

/** Expand a component's layout block bounds to reserve StageFrame shell padding around framed cards. */
export function buildShellAwareBlock(
  nodes: CardNode[],
  res: LocalLayoutResult,
  sizeOf: (id: string) => CardBoxSize,
  frameOf?: (id: string) => string | undefined
): LayoutBlock {
  const b = computeOrigBounds(nodes, sizeOf);
  let origMinX = b.minX;
  let origMaxX = b.maxX;
  let origMinY = b.minY;
  let origMaxY = b.maxY;
  let minL = 0;
  let minT = 0;
  let maxR = res.width;
  let maxB = res.height;

  if (frameOf) {
    for (const n of nodes) {
      if (!frameOf(n.id)) continue;
      const s = sizeOf(n.id);
      origMinX = Math.min(origMinX, n.x - STAGE_FRAME_PAD_X);
      origMaxX = Math.max(origMaxX, n.x + s.w + STAGE_FRAME_PAD_X);
      origMinY = Math.min(origMinY, n.y - STAGE_FRAME_PAD_TOP);
      origMaxY = Math.max(origMaxY, n.y + s.h + STAGE_FRAME_PAD_BOTTOM);
      const pos = res.positions.get(n.id);
      if (!pos) continue;
      minL = Math.min(minL, pos.x - STAGE_FRAME_PAD_X);
      minT = Math.min(minT, pos.y - STAGE_FRAME_PAD_TOP);
      maxR = Math.max(maxR, pos.x + s.w + STAGE_FRAME_PAD_X);
      maxB = Math.max(maxB, pos.y + s.h + STAGE_FRAME_PAD_BOTTOM);
    }
  }

  return {
    origMinX,
    origMaxX,
    origMinY,
    origMaxY,
    width: Math.max(res.width, maxR - minL),
    height: Math.max(res.height, maxB - minT),
    padLeft: Math.max(0, -minL),
    padTop: Math.max(0, -minT),
    positions: res.positions,
  };
}

/** Compute translation `(shiftX, shiftY)` to anchor laid-out nodes onto their original centroid/edge. */
export function computeLayoutReanchorShift(params: {
  layer: CanvasLayer;
  layoutNodes: readonly CardNode[];
  allNodeMap: ReadonlyMap<string, CardNode>;
  directedEdges: ReadonlyArray<LayoutEdge>;
  placed: ReadonlyMap<string, { x: number; y: number }>;
  compoundFrameRects: ReadonlyMap<string, FrameRect> | null;
  origBounds: { minX: number; maxX: number; minY: number; maxY: number };
  sizeOf: (id: string) => CardBoxSize;
  isPartial: boolean;
}): { shiftX: number; shiftY: number } {
  const {
    layer, layoutNodes, allNodeMap, directedEdges, placed,
    compoundFrameRects, origBounds, sizeOf, isPartial,
  } = params;
  const frameByIdAll = buildFrameMap(layer.frames);
  let newMinX = Infinity;
  let newMaxX = -Infinity;
  let newMinY = Infinity;
  let newMaxY = -Infinity;
  const extendBox = (x: number, y: number, w: number, h: number) => {
    newMinX = Math.min(newMinX, x);
    newMaxX = Math.max(newMaxX, x + w);
    newMinY = Math.min(newMinY, y);
    newMaxY = Math.max(newMaxY, y + h);
  };
  for (const n of layoutNodes) {
    if (compoundFrameRects && isNodeHiddenByCollapsedFrame(n, frameByIdAll)) continue;
    const pos = placed.get(n.id);
    if (pos) { const s = sizeOf(n.id); extendBox(pos.x, pos.y, s.w, s.h); }
  }
  if (compoundFrameRects) {
    for (const [fid, rect] of compoundFrameRects) {
      if (!isFrameHiddenByAncestor(fid, frameByIdAll)) extendBox(rect.x, rect.y, rect.w, rect.h);
    }
  }
  if (!Number.isFinite(newMinX)) {
    for (const n of layoutNodes) {
      const pos = placed.get(n.id);
      if (pos) { const s = sizeOf(n.id); extendBox(pos.x, pos.y, s.w, s.h); }
    }
  }

  const origCx = (origBounds.minX + origBounds.maxX) / 2;
  const origCy = (origBounds.minY + origBounds.maxY) / 2;
  let shiftX = origCx - (newMinX + newMaxX) / 2;
  if (isPartial) {
    const countFlow = (edgesSubset: ReadonlyArray<LayoutEdge>) => {
      let leftFlow = 0;
      let rightFlow = 0;
      for (const e of edgesSubset) {
        const fa = allNodeMap.get(e.from);
        const ta = allNodeMap.get(e.to);
        if (!fa || !ta) continue;
        const dx = nodeCenterX(ta, sizeOf) - nodeCenterX(fa, sizeOf);
        if (dx < -SIDE_THRESHOLD_PX) leftFlow += 1;
        else if (dx > SIDE_THRESHOLD_PX) rightFlow += 1;
      }
      return { leftFlow, rightFlow };
    };
    const solidEdges = directedEdges.filter((e) => !e.dashed);
    const primary = solidEdges.length > 0 ? countFlow(solidEdges) : { leftFlow: 0, rightFlow: 0 };
    const { leftFlow, rightFlow } =
      primary.leftFlow + primary.rightFlow > 0 ? primary : countFlow(directedEdges);
    if (leftFlow > 0 && rightFlow === 0) {
      shiftX = origBounds.maxX - newMaxX;
    } else if (leftFlow === 0) {
      shiftX = origBounds.minX - newMinX;
    }
  }
  return { shiftX, shiftY: origCy - (newMinY + newMaxY) / 2 };
}

/** Resolve post-layout shell/external collisions without blind double-pushing clean partial moves. */
export function applyPostLayoutClearance(params: {
  layer: CanvasLayer;
  layoutNodes: readonly CardNode[];
  scopeIdSet: ReadonlySet<string>;
  frameByNode: ReadonlyMap<string, string>;
  frameMembers: ReadonlyMap<string, string[]>;
  pinnedFrameIds: ReadonlySet<string>;
  sizeOf: (id: string) => CardBoxSize;
  measuredSizes?: ReadonlyMap<string, CardBoxSize>;
  isPartial: boolean;
}): void {
  const {
    layer, layoutNodes, scopeIdSet, frameByNode, frameMembers,
    pinnedFrameIds, sizeOf, measuredSizes, isPartial,
  } = params;
  const hasFrames = (layer.frames?.length ?? 0) > 0;
  const lockedBodies =
    pinnedFrameIds.size > 0
      ? new Set<string>(Array.from(pinnedFrameIds, (id) => `frame:${id}`))
      : undefined;

  if (isPartial) {
    const afterResolved = resolveLayerGeometry(layer, measuredSizes);
    resolveSubsetExternalCollisions(layer, scopeIdSet, (n) => sizeOf(n.id), afterResolved.frameRects);
    if (hasFrames) {
      const frameByIdAll = buildFrameMap(layer.frames);
      const collidingFrames = findCollidingFrameBodyIds(
        layer,
        (n) => sizeOf(n.id),
        undefined,
        undefined,
        frameMembers
      );
      const movedFrameSeeds = new Set<string>();
      for (const n of layoutNodes) {
        const bid = bodyIdForNode(n, frameByNode, frameByIdAll);
        if (collidingFrames.has(bid) && !lockedBodies?.has(bid)) {
          movedFrameSeeds.add(bid);
        }
      }
      if (movedFrameSeeds.size > 0) {
        resolveSpatialBodyCollisions(layer, movedFrameSeeds, (n) => sizeOf(n.id), {
          lockUpper: false,
          lockedBodyIds: lockedBodies,
          frameMembershipOverride: frameMembers,
        });
      }
    }
    if (pinnedFrameIds.size > 0) {
      resolvePinnedFrameCollisions(layer, pinnedFrameIds, (n) => sizeOf(n.id), frameMembers);
    }
    return;
  }

  if (hasFrames) {
    const collidingFrames = findCollidingFrameBodyIds(
      layer,
      (n) => sizeOf(n.id),
      undefined,
      undefined,
      frameMembers
    );
    for (const pid of pinnedFrameIds) collidingFrames.delete(`frame:${pid}`);
    if (collidingFrames.size > 0) {
      resolveSpatialBodyCollisions(layer, collidingFrames, (n) => sizeOf(n.id), {
        lockUpper: true,
        lockedBodyIds: lockedBodies,
        frameMembershipOverride: frameMembers,
      });
    }
  }
  if (pinnedFrameIds.size > 0) {
    resolvePinnedFrameCollisions(layer, pinnedFrameIds, (n) => sizeOf(n.id), frameMembers);
  }
}
