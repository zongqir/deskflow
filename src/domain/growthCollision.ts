import type { CanvasLayer, CardNode } from "../../shared/types.js";
import { LAYOUT_ROW_GAP, type CardBoxSize } from "./cardBox.js";
import { expandStageFramesToFit } from "./layerGeometry.js";
import { resolveNodeFoldState } from "./nodeFold.js";
import {
  nodeBodyId,
  propagateContainerGrowth,
  resolveIntraContainerCollisions,
  resolveSpatialBodyCollisions,
  SPATIAL_GAP_X,
} from "./spatialSeparation.js";

const GROWTH_GAP_X = SPATIAL_GAP_X;

export interface GrowthCollisionOptions {
  /** Preserve pure horizontal column cascade when a card is explicitly widened via manual resize */
  preferHorizontalPush?: boolean;
  /** Previous world right edge of the resized card before widening */
  prevRight?: number;
}

/**
 * Universal single-track AABB growth push-away when ANY card grows after editing, spawning, or resizing:
 * - Symmetric parent protection lifts top-port children UP and shifts left-side children LEFT.
 * - Delegates all frontier push propagation to the unified `scopedCollision` engine via
 *   `resolveIntraContainerCollisions` + `propagateContainerGrowth` (framed) or `resolveSpatialBodyCollisions` (unframed).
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
    };
  };

  let movedAny = false;
  const nodeFold = resolveNodeFoldState(layer);

  // 1. Symmetric parent protection for upward (top-port) and leftward (left-branch) children
  let liftUp = 0;
  let shiftLeft = 0;
  const tBox0 = boxOf(target);
  for (const e of layer.edges) {
    if (e.to !== grownNodeId || e.from === grownNodeId) continue;
    if (nodeFold.hiddenNodeIds.has(e.from)) continue;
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
  if (liftUp > 0 || shiftLeft > 0) {
    if (liftUp > 0) target.y = Math.round(target.y - liftUp);
    if (shiftLeft > 0) target.x = Math.round(target.x - shiftLeft);
    // Carry folded hidden descendants rigidly with their shifted root
    const hiddenIds = nodeFold.statsByCollapsedId.get(grownNodeId)?.hiddenIds;
    if (hiddenIds && hiddenIds.length > 0) {
      const hiddenSet = new Set(hiddenIds);
      for (const n of layer.nodes) {
        if (!hiddenSet.has(n.id)) continue;
        if (liftUp > 0) n.y = Math.round(n.y - liftUp);
        if (shiftLeft > 0) n.x = Math.round(n.x - shiftLeft);
      }
    }
    movedAny = true;
  }

  const sepOpts = {
    lockUpper: false,
    preferHorizontalPush: Boolean(options?.preferHorizontalPush),
    prevRight: options?.prevRight,
    allowUp: liftUp > 0,
  };

  // 2. Scoped frontier cascade (zero duplicated loops)
  if (!target.frameId) {
    if (resolveSpatialBodyCollisions(layer, new Set([nodeBodyId(grownNodeId)]), sizeOf, sepOpts)) {
      movedAny = true;
    }
    return movedAny;
  }

  if (resolveIntraContainerCollisions(layer, target.frameId, new Set([nodeBodyId(grownNodeId)]), sizeOf, sepOpts)) {
    movedAny = true;
  }
  if (propagateContainerGrowth(layer, target.frameId, sizeOf, sizeMap, sepOpts)) {
    movedAny = true;
  }
  return movedAny;
}
