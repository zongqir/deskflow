import type { CanvasLayer, CardNode } from "../../shared/types.js";
import { LAYOUT_ROW_GAP, resolveCardBox, type CardBoxSize } from "./cardBox.js";
import { buildFrameMap, getRootFrameId } from "./frameTree.js";
import { expandStageFramesToFit } from "./layerGeometry.js";
import {
  bodiesOverlap,
  bodyIdForNode,
  buildSpatialBodies,
  collectPlacementObstacles,
  frameBodyId,
  makeBox,
  nodeBodyId,
  normalizeSeedBodyIds,
  translateBody,
  type ObstacleBox,
  type SpatialBody,
  type SpatialBodyBox,
} from "./spatialSeparationZone.js";

export {
  bodyIdForNode,
  collectPlacementObstacles,
  frameBodyId,
  nodeBodyId,
  type ObstacleBox,
  type SpatialBody,
  type SpatialBodyBox,
};

export const SPATIAL_GAP_X = 28;

/**
 * Detect StageFrame bodies that currently overlap or violate exterior clearance against any
 * other top-level SpatialBody (non-member card or another StageFrame).
 */
export function findCollidingFrameBodyIds(
  layer: CanvasLayer,
  sizeOf: (n: CardNode) => CardBoxSize,
  gapX = SPATIAL_GAP_X,
  gapY = LAYOUT_ROW_GAP,
  frameMembershipOverride?: ReadonlyMap<string, string[]>
): Set<string> {
  const hits = new Set<string>();
  if ((layer.frames?.length ?? 0) === 0) return hits;
  const { bodies } = buildSpatialBodies(layer, sizeOf, frameMembershipOverride);
  for (let i = 0; i < bodies.length; i++) {
    const a = bodies[i];
    for (let j = i + 1; j < bodies.length; j++) {
      const b = bodies[j];
      if (a.kind !== "frame" && b.kind !== "frame") continue;
      if (bodiesOverlap(a.box, b.box, gapX, gapY)) {
        if (a.kind === "frame") hits.add(a.id);
        if (b.kind === "frame") hits.add(b.id);
      }
    }
  }
  return hits;
}

export interface SpatialSeparationOptions {
  gapX?: number;
  gapY?: number;
  /** Keep upper non-seed bodies anchored by yielding colliding seed bodies downward first (default true) */
  lockUpper?: boolean;
  /** Prefer pushing right when horizontally expanding (e.g. manual card width resize) */
  preferHorizontalPush?: boolean;
  prevRight?: number;
  /** Allow pushing bodies upward when a seed expanded upward */
  allowUp?: boolean;
  /** Extra body IDs that must remain stationary */
  lockedBodyIds?: ReadonlySet<string>;
  frameMembershipOverride?: ReadonlyMap<string, string[]>;
}

/**
 * Unified first-class SpatialBody frontier separation solver:
 * - Treats every root StageFrame (frame rect + all descendant frames & members) as a single rigid
 *   container body and every unframed CardNode as an atomic body.
 * - Normalizes nested frame seed IDs via `getRootFrameId` so child-frame expansions never drop seeds.
 * - Guarantees finite termination via locked seeds + directional monotonicity (no push oscillation).
 */
export function resolveSpatialBodyCollisions(
  layer: CanvasLayer,
  seedBodyIds: ReadonlySet<string>,
  sizeOf: (n: CardNode) => CardBoxSize,
  options?: SpatialSeparationOptions
): boolean {
  if (seedBodyIds.size === 0) return false;
  const gapX = options?.gapX ?? SPATIAL_GAP_X;
  const gapY = options?.gapY ?? LAYOUT_ROW_GAP;
  const lockUpper = options?.lockUpper ?? true;
  const preferHorizontalPush = Boolean(options?.preferHorizontalPush);
  const prevRight = options?.prevRight;
  const allowUp = Boolean(options?.allowUp);

  const frameByIdAll = buildFrameMap(layer.frames);
  const normalizedSeeds = normalizeSeedBodyIds(seedBodyIds, frameByIdAll);
  const { bodies, byId, frameByNode } = buildSpatialBodies(
    layer,
    sizeOf,
    options?.frameMembershipOverride
  );
  if (bodies.length < 2) return false;

  const seeds: SpatialBody[] = [];
  for (const sid of normalizedSeeds) {
    const b = byId.get(sid);
    if (b) seeds.push(b);
  }
  if (seeds.length === 0) return false;

  let movedAny = false;
  const locked = new Set<string>(normalizedSeeds);
  if (options?.lockedBodyIds) {
    for (const id of normalizeSeedBodyIds(options.lockedBodyIds, frameByIdAll)) locked.add(id);
  }

  if (lockUpper) {
    for (const seed of seeds) {
      let pushSeedDown = 0;
      for (const ext of bodies) {
        if (normalizedSeeds.has(ext.id)) continue;
        const isVerticallyAbove =
          ext.box.cy < seed.box.cy - 20 &&
          ext.box.left < seed.box.right &&
          ext.box.right > seed.box.left &&
          Math.abs(ext.box.cx - seed.box.cx) <= Math.max(ext.box.w, seed.box.w) * 0.75;
        if (!isVerticallyAbove) continue;
        if (bodiesOverlap(ext.box, seed.box, gapX, gapY)) {
          locked.add(ext.id);
          const needDown = Math.ceil(ext.box.bottom + gapY - seed.box.top);
          if (needDown > pushSeedDown) pushSeedDown = needDown;
        }
      }
      if (pushSeedDown > 0) {
        translateBody(seed, 0, pushSeedDown);
        movedAny = true;
      }
    }
  }

  const directedBodyPairs = new Set<string>();
  const nodeById = new Map(layer.nodes.map((n) => [n.id, n]));
  for (const e of layer.edges) {
    const fn = nodeById.get(e.from);
    const tn = nodeById.get(e.to);
    if (!fn || !tn) continue;
    const fb = bodyIdForNode(fn, frameByNode, frameByIdAll);
    const tb = bodyIdForNode(tn, frameByNode, frameByIdAll);
    if (fb !== tb) directedBodyPairs.add(`${fb}->${tb}`);
  }

  const frontier: SpatialBody[] = [...seeds];
  const inFrontier = new Set<string>(seeds.map((s) => s.id));
  const pushedRight = new Set<string>();
  const pushedLeft = new Set<string>();
  const pushedDown = new Set<string>();
  const pushedUp = new Set<string>();
  let guard = bodies.length * bodies.length + 16;

  while (frontier.length > 0 && guard-- > 0) {
    frontier.sort((a, b) =>
      a.box.top !== b.box.top ? a.box.top - b.box.top : a.box.left - b.box.left
    );
    const src = frontier.shift()!;
    inFrontier.delete(src.id);
    const a = src.box;

    for (const dst of bodies) {
      if (dst.id === src.id || locked.has(dst.id)) continue;
      const b = dst.box;
      if (!bodiesOverlap(a, b, gapX, gapY)) continue;

      const needRight = Math.ceil(a.right + gapX - b.left);
      const needLeft = Math.ceil(b.right + gapX - a.left);
      const needDown = Math.ceil(a.bottom + gapY - b.top);
      const needUp = Math.ceil(b.bottom + gapY - a.top);

      const hasOutEdge = directedBodyPairs.has(`${src.id}->${dst.id}`);
      const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      const yBandTol = Math.max(a.h, b.h) * 0.55;
      const sameRowBand = yOverlap > -gapY * 0.4 || Math.abs(b.cy - a.cy) <= yBandTol;
      const extendsRight = b.right > a.right + 12 && b.left >= a.left + Math.min(36, a.w * 0.35);
      const extendsLeft = b.left < a.left - 12 && b.right <= a.right - Math.min(36, a.w * 0.35);
      const preferRight =
        !pushedLeft.has(src.id) && ((hasOutEdge && b.cx > a.cx) || (sameRowBand && extendsRight));
      const preferLeft =
        !pushedRight.has(src.id) && ((hasOutEdge && b.cx < a.cx) || (sameRowBand && extendsLeft));

      const forceRight =
        !pushedLeft.has(src.id) &&
        ((preferHorizontalPush &&
          normalizedSeeds.has(src.id) &&
          prevRight !== undefined &&
          (b.left >= prevRight - 16 || (sameRowBand && b.cx > a.left + (prevRight - a.left) * 0.5))) ||
          (pushedRight.has(src.id) && sameRowBand && b.left >= a.left - 12));
      const forceLeft =
        !pushedRight.has(src.id) &&
        pushedLeft.has(src.id) &&
        sameRowBand &&
        b.right <= a.right + 12 &&
        b.cx < a.cx;

      const wouldHitLocked = (candDx: number, candDy: number): boolean => {
        const shifted = makeBox(b.left + candDx, b.top + candDy, b.w, b.h);
        for (const lid of locked) {
          if (lid === src.id || lid === dst.id) continue;
          const lb = byId.get(lid);
          if (lb && bodiesOverlap(shifted, lb.box, gapX, gapY)) return true;
        }
        return false;
      };

      let dx = 0;
      let dy = 0;
      if (forceRight && needRight > 0 && !wouldHitLocked(needRight, 0)) dx = needRight;
      else if (forceLeft && needLeft > 0 && !wouldHitLocked(-needLeft, 0)) dx = -needLeft;
      else if (preferRight && needRight > 0 && needRight <= needDown * 1.6 && !wouldHitLocked(needRight, 0)) dx = needRight;
      else if (preferLeft && needLeft > 0 && needLeft <= needDown * 1.6 && !wouldHitLocked(-needLeft, 0)) dx = -needLeft;
      else if (
        !pushedDown.has(src.id) &&
        b.cy < a.cy - 10 &&
        needUp > 0 &&
        (allowUp || pushedUp.has(src.id) || b.bottom <= a.top + a.h * 0.5) &&
        !wouldHitLocked(0, -needUp)
      ) {
        dy = -needUp;
      } else if (needDown > 0) {
        dy = needDown;
      } else {
        continue;
      }

      translateBody(dst, dx, dy);
      movedAny = true;
      if (dx > 0) pushedRight.add(dst.id);
      if (dx < 0) pushedLeft.add(dst.id);
      if (dy > 0) pushedDown.add(dst.id);
      if (dy < 0) pushedUp.add(dst.id);

      if (!inFrontier.has(dst.id)) {
        frontier.push(dst);
        inFrontier.add(dst.id);
      }
    }
  }

  return movedAny;
}

/**
 * Expand persisted StageFrames where explicit members overflow, then push away any colliding
 * non-member bodies ONLY from frames that actually grew (0-op when no frame expanded).
 */
export function expandStageFramesAndSeparate(
  layer: CanvasLayer,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>,
  onlyFrameIds?: ReadonlySet<string>
): boolean {
  const expanded = expandStageFramesToFit(layer, measuredSizes, onlyFrameIds);
  if (expanded.size === 0) return false;
  const frameById = buildFrameMap(layer.frames);
  const rootSeeds = new Set<string>();
  for (const fid of expanded) {
    rootSeeds.add(frameBodyId(getRootFrameId(fid, frameById)));
  }
  return resolveSpatialBodyCollisions(
    layer,
    rootSeeds,
    (n) => resolveCardBox(n, measuredSizes),
    { lockUpper: false }
  );
}
