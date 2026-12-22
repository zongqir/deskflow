import type { CanvasLayer, CardNode } from "../../shared/types.js";
import { getNodeRect, LAYOUT_ROW_GAP, resolveCardBox, type CardBoxSize, type NodeRect } from "./cardBox.js";
import { buildFrameMap, getFrameSubtreeFrameIds, getRootFrameId } from "./frameTree.js";
import { computeAllStageFrameRects, expandStageFramesToFit } from "./layerGeometry.js";
import { resolveNodeFoldState } from "./nodeFold.js";
import {
  resolveBodyFrontierCollisions,
  type CollidableBody,
} from "./scopedCollision.js";
import {
  bodiesOverlap,
  bodyIdForNode,
  buildSpatialBodies,
  collectPlacementObstacles,
  frameBodyId,
  getVisiblePlacementNodes,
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
  getVisiblePlacementNodes,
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
  const frameByIdAll = buildFrameMap(layer.frames);
  const normalizedSeeds = normalizeSeedBodyIds(seedBodyIds, frameByIdAll);
  const { bodies, frameByNode } = buildSpatialBodies(
    layer,
    sizeOf,
    options?.frameMembershipOverride
  );
  if (bodies.length < 2) return false;

  const lockedIds = options?.lockedBodyIds
    ? normalizeSeedBodyIds(options.lockedBodyIds, frameByIdAll)
    : undefined;

  const directedPairs = new Set<string>();
  const nodeById = new Map(layer.nodes.map((n) => [n.id, n]));
  for (const e of layer.edges) {
    const fn = nodeById.get(e.from);
    const tn = nodeById.get(e.to);
    if (!fn || !tn) continue;
    const fb = bodyIdForNode(fn, frameByNode, frameByIdAll);
    const tb = bodyIdForNode(tn, frameByNode, frameByIdAll);
    if (fb !== tb) directedPairs.add(`${fb}->${tb}`);
  }

  const collidables: CollidableBody[] = bodies.map((body) => ({
    id: body.id,
    box: body.box,
    translate: (dx, dy) => translateBody(body, dx, dy),
  }));

  return resolveBodyFrontierCollisions(collidables, normalizedSeeds, {
    gapX,
    gapY,
    lockUpper: options?.lockUpper ?? true,
    preferHorizontalPush: Boolean(options?.preferHorizontalPush),
    prevRight: options?.prevRight,
    allowUp: Boolean(options?.allowUp),
    lockedIds,
    directedPairs,
  });
}

/**
 * Resolve collisions among direct children (direct CardNodes and direct child StageFrames)
 * inside a single StageFrame container using the shared frontier solver.
 */
export function resolveIntraContainerCollisions(
  layer: CanvasLayer,
  containerFrameId: string,
  seedBodyIds: ReadonlySet<string>,
  sizeOf: (n: CardNode) => CardBoxSize,
  options?: Omit<SpatialSeparationOptions, "frameMembershipOverride">
): boolean {
  if (seedBodyIds.size === 0) return false;
  const frames = layer.frames ?? [];
  const gapX = options?.gapX ?? SPATIAL_GAP_X;
  const gapY = options?.gapY ?? LAYOUT_ROW_GAP;

  const nodeRects = new Map<string, NodeRect>();
  for (const n of layer.nodes) {
    nodeRects.set(n.id, getNodeRect({ x: n.x, y: n.y }, sizeOf(n)));
  }
  const allFrameRects = computeAllStageFrameRects(layer, nodeRects, { respectCollapsed: true });

  const bodies: CollidableBody[] = [];
  const ownerBodyByNode = new Map<string, string>();

  for (const cf of frames) {
    if (cf.parentFrameId !== containerFrameId) continue;
    const r = allFrameRects.get(cf.id) ?? cf;
    const subIds = getFrameSubtreeFrameIds(cf.id, frames);
    const subFrames = frames.filter((item) => subIds.has(item.id));
    const subNodes = layer.nodes.filter((n) => Boolean(n.frameId && subIds.has(n.frameId)));
    const bodyId = frameBodyId(cf.id);
    for (const sn of subNodes) ownerBodyByNode.set(sn.id, bodyId);
    const box = makeBox(r.x, r.y, r.w, r.h);
    bodies.push({
      id: bodyId,
      box,
      translate: (dx, dy) => {
        box.left += dx;
        box.right += dx;
        box.top += dy;
        box.bottom += dy;
        box.cx += dx;
        box.cy += dy;
        for (const sf of subFrames) {
          sf.x = Math.round(sf.x + dx);
          sf.y = Math.round(sf.y + dy);
        }
        for (const sn of subNodes) {
          sn.x = Math.round(sn.x + dx);
          sn.y = Math.round(sn.y + dy);
        }
      },
    });
  }

  const nodeFold = resolveNodeFoldState(layer);
  for (const n of layer.nodes) {
    if (n.frameId !== containerFrameId || nodeFold.hiddenNodeIds.has(n.id)) continue;
    const r = nodeRects.get(n.id)!;
    const bodyId = nodeBodyId(n.id);
    ownerBodyByNode.set(n.id, bodyId);
    const carriedIds = nodeFold.statsByCollapsedId.get(n.id)?.hiddenIds;
    const carriedNodes = carriedIds?.length
      ? layer.nodes.filter((item) => item.id === n.id || carriedIds.includes(item.id))
      : [n];
    const box = makeBox(r.left, r.top, r.w, r.h);
    bodies.push({
      id: bodyId,
      box,
      translate: (dx, dy) => {
        box.left += dx;
        box.right += dx;
        box.top += dy;
        box.bottom += dy;
        box.cx += dx;
        box.cy += dy;
        for (const cn of carriedNodes) {
          cn.x = Math.round(cn.x + dx);
          cn.y = Math.round(cn.y + dy);
        }
      },
    });
  }

  if (bodies.length < 2) return false;

  const directedPairs = new Set<string>();
  for (const e of layer.edges) {
    const fb = ownerBodyByNode.get(e.from);
    const tb = ownerBodyByNode.get(e.to);
    if (fb && tb && fb !== tb) directedPairs.add(`${fb}->${tb}`);
  }

  return resolveBodyFrontierCollisions(bodies, seedBodyIds, {
    gapX,
    gapY,
    lockUpper: options?.lockUpper ?? false,
    preferHorizontalPush: Boolean(options?.preferHorizontalPush),
    prevRight: options?.prevRight,
    allowUp: Boolean(options?.allowUp),
    lockedIds: options?.lockedBodyIds,
    directedPairs,
  });
}

/**
 * Bottom-up container growth propagation:
 * expands `startFrameId` to fit its children, separates colliding siblings inside its parent frame
 * if nested, and finally separates root StageFrame bodies against external cards/frames.
 */
export function propagateContainerGrowth(
  layer: CanvasLayer,
  startFrameId: string,
  sizeOf: (n: CardNode) => CardBoxSize,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>,
  options?: SpatialSeparationOptions
): boolean {
  const frames = layer.frames ?? [];
  if (frames.length === 0) return false;
  const frameById = buildFrameMap(frames);
  let movedAny = false;
  let curId: string | undefined = startFrameId;
  const seen = new Set<string>();

  while (curId && !seen.has(curId)) {
    seen.add(curId);
    const curFrame = frameById.get(curId);
    if (!curFrame) break;
    const expanded = expandStageFramesToFit(layer, measuredSizes, new Set([curId]));
    if (expanded.size === 0) break;
    movedAny = true;

    const parentId = curFrame.parentFrameId && frameById.has(curFrame.parentFrameId)
      ? curFrame.parentFrameId
      : undefined;
    if (parentId) {
      resolveIntraContainerCollisions(
        layer,
        parentId,
        new Set([frameBodyId(curId)]),
        sizeOf,
        {
          gapX: options?.gapX,
          gapY: options?.gapY,
          lockUpper: false,
          preferHorizontalPush: options?.preferHorizontalPush,
          prevRight: options?.prevRight,
          allowUp: options?.allowUp,
          lockedBodyIds: options?.lockedBodyIds,
        }
      );
      curId = parentId;
    } else {
      resolveSpatialBodyCollisions(
        layer,
        new Set([frameBodyId(curId)]),
        sizeOf,
        {
          gapX: options?.gapX,
          gapY: options?.gapY,
          lockUpper: options?.lockUpper ?? false,
          preferHorizontalPush: options?.preferHorizontalPush,
          prevRight: options?.prevRight,
          allowUp: options?.allowUp,
          lockedBodyIds: options?.lockedBodyIds,
        }
      );
      expandStageFramesToFit(layer, measuredSizes);
      break;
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
