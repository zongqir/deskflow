import type { CanvasLayer, CardNode } from "../../shared/types.js";
import { LAYOUT_ROW_GAP, type CardBoxSize } from "./cardBox.js";
import { expandStageFramesToFit, resolveLayerGeometry } from "./layerGeometry.js";
import {
  frameBodyId,
  nodeBodyId,
  resolveSpatialBodyCollisions,
  SPATIAL_GAP_X,
} from "./spatialSeparation.js";
import { resolveExternalTreeCollisions } from "./treeCollision.js";

const GROWTH_GAP_X = SPATIAL_GAP_X;

export interface GrowthCollisionOptions {
  /** Preserve pure horizontal column cascade when a card is explicitly widened via manual resize */
  preferHorizontalPush?: boolean;
  /** Previous world right edge of the resized card before widening */
  prevRight?: number;
}

/**
 * Universal single-track AABB growth push-away when ANY card grows after editing or width resizing:
 * - Works identically for pure trees, bilateral branches, multi-parent DAGs, cross-tree neighbors,
 *   StageFrames (treated as first-class rigid container bodies), and freeform cards.
 * - Symmetric parent protection: a top-port child lifts UP away from its parent below;
 *   a left-side child shifts LEFT away from its parent on the right.
 * - Cascades outward along a collision frontier so zero cards or StageFrame shells remain overlapped.
 */
export function resolveGrowthCollisions(
  layer: CanvasLayer,
  grownNodeId: string,
  sizeOf: (n: CardNode) => CardBoxSize,
  options?: GrowthCollisionOptions
): boolean {
  const target = layer.nodes.find((n) => n.id === grownNodeId);
  const sizeMap = new Map<string, CardBoxSize>();
  for (const n of layer.nodes) sizeMap.set(n.id, sizeOf(n));
  if (!target || (layer.nodes.length < 2 && (layer.frames?.length ?? 0) === 0)) {
    expandStageFramesToFit(layer, sizeMap);
    return false;
  }

  const boxOf = (n: CardNode) => {
    const s = sizeMap.get(n.id)!;
    return {
      left: n.x,
      top: n.y,
      right: n.x + s.w,
      bottom: n.y + s.h,
      w: s.w,
      h: s.h,
      cx: n.x + s.w / 2,
      cy: n.y + s.h / 2,
    };
  };

  let movedAny = false;

  // 1. Symmetric parent protection for upward (top-port) and leftward (left-branch) children
  let liftUp = 0;
  let shiftLeft = 0;
  const tBox0 = boxOf(target);
  for (const e of layer.edges) {
    if (e.to !== grownNodeId || e.from === grownNodeId) continue;
    const parent = layer.nodes.find((n) => n.id === e.from);
    if (!parent) continue;
    const pBox = boxOf(parent);
    const ox = tBox0.left < pBox.right + 16 && tBox0.right + 16 > pBox.left;
    if (ox && tBox0.top < pBox.top && tBox0.bottom + LAYOUT_ROW_GAP > pBox.top) {
      const needed = Math.ceil(tBox0.bottom + LAYOUT_ROW_GAP - pBox.top);
      if (needed > liftUp) liftUp = needed;
    }
    const oy = tBox0.top < pBox.bottom + 16 && tBox0.bottom + 16 > pBox.top;
    if (oy && tBox0.left < pBox.left && tBox0.right + GROWTH_GAP_X > pBox.left) {
      const needed = Math.ceil(tBox0.right + GROWTH_GAP_X - pBox.left);
      if (needed > shiftLeft) shiftLeft = needed;
    }
  }
  if (liftUp > 0) {
    target.y = Math.round(target.y - liftUp);
    movedAny = true;
  }
  if (shiftLeft > 0) {
    target.x = Math.round(target.x - shiftLeft);
    movedAny = true;
  }

  const hasFrames = (layer.frames?.length ?? 0) > 0;
  const preferHorizontalPush = Boolean(options?.preferHorizontalPush);
  const prevRight = options?.prevRight;

  // 2. Outward AABB frontier cascade:
  //    - Unframed grown node on a layer WITH frames uses the unified SpatialBody solver directly
  //      so StageFrames glide rigidly by their outer shell (incl. 44px top header) without distorting members.
  //    - Framed grown node cascades first among same-frame peers, expands its StageFrame if breached,
  //      and then propagates rigid external/SpatialBody clearance ONLY from frames that actually expanded.
  if (!target.frameId && hasFrames) {
    if (
      resolveSpatialBodyCollisions(layer, new Set([nodeBodyId(grownNodeId)]), sizeOf, {
        lockUpper: false,
        preferHorizontalPush,
        prevRight,
        allowUp: liftUp > 0,
      })
    ) {
      movedAny = true;
    }
    return movedAny;
  }

  const targetFrameId = target.frameId;
  const nodeById = new Map(layer.nodes.map((n) => [n.id, n]));
  const directedPairs = new Set(layer.edges.map((e) => `${e.from}->${e.to}`));
  const frontier: string[] = [grownNodeId];
  const inFrontier = new Set<string>([grownNodeId]);
  const pushedRightSet = new Set<string>();
  const pushedLeftSet = new Set<string>();
  if (shiftLeft > 0) pushedLeftSet.add(grownNodeId);
  let guard = layer.nodes.length * layer.nodes.length + 16;

  while (frontier.length > 0 && guard-- > 0) {
    const srcId = frontier.shift()!;
    inFrontier.delete(srcId);
    const src = nodeById.get(srcId);
    if (!src) continue;
    const a = boxOf(src);

    for (const dst of layer.nodes) {
      if (dst.id === srcId || dst.id === grownNodeId) continue;
      if (targetFrameId && dst.frameId !== targetFrameId) continue;
      const b = boxOf(dst);
      const ox = a.left < b.right + GROWTH_GAP_X && a.right + GROWTH_GAP_X > b.left;
      const oy = a.top < b.bottom + LAYOUT_ROW_GAP && a.bottom + LAYOUT_ROW_GAP > b.top;
      if (!ox || !oy) continue;

      const needRight = Math.ceil(a.right + GROWTH_GAP_X - b.left);
      const needLeft = Math.ceil(b.right + GROWTH_GAP_X - a.left);
      const needDown = Math.ceil(a.bottom + LAYOUT_ROW_GAP - b.top);
      const needUp = Math.ceil(b.bottom + LAYOUT_ROW_GAP - a.top);

      const hasOutEdge = directedPairs.has(`${srcId}->${dst.id}`);
      const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      const sameRowBand = yOverlap > -LAYOUT_ROW_GAP * 0.4;
      const extendsRight = b.right > a.right + 12 && b.left >= a.left + a.w * 0.35;
      const extendsLeft = b.left < a.left - 12 && b.right <= a.right - a.w * 0.35;
      const preferRight = (hasOutEdge && b.cx > a.cx) || (sameRowBand && extendsRight);
      const preferLeft = (hasOutEdge && b.cx < a.cx) || (sameRowBand && extendsLeft);

      const forceRight =
        (preferHorizontalPush &&
          srcId === grownNodeId &&
          prevRight !== undefined &&
          (b.left >= prevRight - 16 || (sameRowBand && b.cx > a.left + (prevRight - a.left) * 0.5))) ||
        (pushedRightSet.has(srcId) && sameRowBand && b.left >= a.left - 12);
      const forceLeft =
        pushedLeftSet.has(srcId) && sameRowBand && b.right <= a.right + 12 && b.cx < a.cx;

      let dx = 0;
      let dy = 0;
      if (forceRight && needRight > 0) {
        dx = needRight;
      } else if (forceLeft && needLeft > 0) {
        dx = -needLeft;
      } else if (preferRight && needRight > 0 && needRight <= needDown * 1.6) {
        dx = needRight;
      } else if (preferLeft && needLeft > 0 && needLeft <= needDown * 1.6) {
        dx = -needLeft;
      } else if (b.cy < a.cy - 10 && needUp > 0 && (liftUp > 0 || b.bottom <= a.top + a.h * 0.5)) {
        dy = -needUp;
      } else if (needDown > 0) {
        dy = needDown;
      } else {
        continue;
      }

      dst.x = Math.round(dst.x + dx);
      dst.y = Math.round(dst.y + dy);
      movedAny = true;
      if (dx > 0) pushedRightSet.add(dst.id);
      if (dx < 0) pushedLeftSet.add(dst.id);

      if (!inFrontier.has(dst.id)) {
        frontier.push(dst.id);
        inFrontier.add(dst.id);
      }
    }
  }

  const expandedFrames = expandStageFramesToFit(layer, sizeMap);
  if (expandedFrames.size > 0) {
    const afterResolved = resolveLayerGeometry(layer, sizeMap);
    const frameShifts = resolveExternalTreeCollisions(layer, grownNodeId, sizeOf, afterResolved.frameRects);
    if (frameShifts.nodes.size > 0 || frameShifts.frames.size > 0) {
      movedAny = true;
    }
    const seedBodies = new Set<string>(Array.from(expandedFrames, frameBodyId));
    if (
      resolveSpatialBodyCollisions(layer, seedBodies, sizeOf, {
        lockUpper: false,
        preferHorizontalPush,
        prevRight,
        allowUp: liftUp > 0,
      })
    ) {
      movedAny = true;
    }
    expandStageFramesToFit(layer, sizeMap);
  }
  return movedAny;
}
