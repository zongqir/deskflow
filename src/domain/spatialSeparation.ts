import type { CanvasLayer, CardNode, StageFrame } from "../../shared/types.js";
import {
  getNodeRect,
  LAYOUT_ROW_GAP,
  resolveCardBox,
  type CardBoxSize,
  type NodeRect,
} from "./cardBox.js";
import { computeAllStageFrameRects, computeStageFrameRect, expandStageFramesToFit, type FrameRect } from "./layerGeometry.js";
import { buildFrameMap, getFrameDescendantIds, getRootFrameId } from "./frameTree.js";

export const SPATIAL_GAP_X = 28;

export interface ObstacleBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SpatialBodyBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
}

export interface SpatialBody {
  id: string;
  kind: "node" | "frame";
  frame?: StageFrame;
  descendantFrames?: StageFrame[];
  nodes: CardNode[];
  box: SpatialBodyBox;
}

export function nodeBodyId(nodeId: string): string {
  return `node:${nodeId}`;
}

export function frameBodyId(frameId: string): string {
  return `frame:${frameId}`;
}

export function bodyIdForNode(
  node: CardNode,
  frameByNode?: ReadonlyMap<string, string>,
  frameById?: ReadonlyMap<string, StageFrame>
): string {
  const fid = frameByNode?.get(node.id) ?? node.frameId;
  if (!fid) return nodeBodyId(node.id);
  return frameBodyId(frameById ? getRootFrameId(fid, frameById) : fid);
}

/**
 * Collect top-level obstacle rects for placing a new card or group into `layer`:
 * - Unframed placements avoid all unframed cards AND all effective StageFrame shells.
 * - Placements targeting `targetFrameId` avoid sibling cards inside `targetFrameId`,
 *   all unframed cards, and all OTHER StageFrame shells.
 */
export function collectPlacementObstacles(
  layer: CanvasLayer,
  opts?: {
    measuredSizes?: ReadonlyMap<string, CardBoxSize>;
    targetFrameId?: string;
  }
): ObstacleBox[] {
  const frames = layer.frames ?? [];
  if (frames.length === 0) return [];
  const rects = new Map<string, NodeRect>();
  for (const n of layer.nodes) {
    rects.set(n.id, getNodeRect({ x: n.x, y: n.y }, resolveCardBox(n, opts?.measuredSizes)));
  }
  const frameById = buildFrameMap(frames);
  const skipIds = new Set<string>();
  for (let cur = opts?.targetFrameId; cur && !skipIds.has(cur); cur = frameById.get(cur)?.parentFrameId) {
    skipIds.add(cur);
  }
  const allRects = computeAllStageFrameRects(layer, rects, { respectCollapsed: true });
  const extra: ObstacleBox[] = [];
  for (const f of frames) {
    if (skipIds.has(f.id)) continue;
    const r = allRects.get(f.id) ?? computeStageFrameRect(f, layer.nodes, rects);
    extra.push({ x: r.x, y: r.y, w: r.w, h: r.h });
  }
  return extra;
}

function buildFrameMembershipMap(
  layer: CanvasLayer,
  nodeRects: ReadonlyMap<string, NodeRect>,
  frameMembershipOverride?: ReadonlyMap<string, string[]>
): { frameByNode: Map<string, string>; nodesByFrame: Map<string, CardNode[]> } {
  const frameByNode = new Map<string, string>();
  const nodesByFrame = new Map<string, CardNode[]>();
  const frames = layer.frames ?? [];
  const frameIds = new Set(frames.map((f) => f.id));
  const nodeById = new Map(layer.nodes.map((n) => [n.id, n]));
  const assign = (fid: string, n: CardNode) => {
    frameByNode.set(n.id, fid);
    const list = nodesByFrame.get(fid);
    if (list) list.push(n);
    else nodesByFrame.set(fid, [n]);
  };

  if (frameMembershipOverride) {
    for (const [fid, ids] of frameMembershipOverride) {
      if (!frameIds.has(fid)) continue;
      for (const nid of ids) {
        const node = nodeById.get(nid);
        if (node && !frameByNode.has(nid)) assign(fid, node);
      }
    }
  }

  const hasAnyExplicitFrameId = layer.nodes.some((n) => Boolean(n.frameId));
  for (const n of layer.nodes) {
    if (frameByNode.has(n.id)) continue;
    if (n.frameId && frameIds.has(n.frameId)) {
      assign(n.frameId, n);
    } else if (!frameMembershipOverride && !hasAnyExplicitFrameId && frames.length > 0) {
      // Mirror snapshotFrameMembers & useFrameInteraction fallback for legacy layers without explicit frameId
      const r = nodeRects.get(n.id);
      if (!r) continue;
      for (let i = frames.length - 1; i >= 0; i--) {
        const f = frames[i];
        if (r.cx >= f.x && r.cx <= f.x + f.w && r.cy >= f.y && r.cy <= f.y + f.h) {
          assign(f.id, n);
          break;
        }
      }
    }
  }
  return { frameByNode, nodesByFrame };
}

function makeBox(left: number, top: number, w: number, h: number): SpatialBodyBox {
  return { left, top, right: left + w, bottom: top + h, w, h, cx: left + w / 2, cy: top + h / 2 };
}

function buildSpatialBodies(
  layer: CanvasLayer,
  sizeOf: (n: CardNode) => CardBoxSize,
  frameMembershipOverride?: ReadonlyMap<string, string[]>
): { bodies: SpatialBody[]; byId: Map<string, SpatialBody>; frameByNode: Map<string, string> } {
  const nodeRects = new Map<string, NodeRect>();
  for (const n of layer.nodes) {
    nodeRects.set(n.id, getNodeRect({ x: n.x, y: n.y }, sizeOf(n)));
  }

  const { frameByNode, nodesByFrame } = buildFrameMembershipMap(
    layer,
    nodeRects,
    frameMembershipOverride
  );
  const frames = layer.frames ?? [];
  const frameById = buildFrameMap(frames);
  const allFrameRects = computeAllStageFrameRects(layer, nodeRects, { respectCollapsed: true });
  const bodies: SpatialBody[] = [];
  const byId = new Map<string, SpatialBody>();

  // Only top-level (root) StageFrames act as independent top-level SpatialBodies;
  // nested child frames translate rigidly with their parent root frame (never collide against own parent).
  for (const f of frames) {
    if (f.parentFrameId && frameById.has(f.parentFrameId)) continue;
    const descIds = getFrameDescendantIds(f.id, frames);
    const subtreeIds = new Set<string>([f.id, ...descIds]);
    const descendantFrames = descIds
      .map((did) => frameById.get(did))
      .filter((df): df is StageFrame => Boolean(df));
    const members: CardNode[] = [];
    for (const sid of subtreeIds) {
      for (const m of nodesByFrame.get(sid) ?? []) members.push(m);
    }
    let rect: FrameRect;
    if (descendantFrames.length === 0 && members.length > 0 && members.some((m) => m.frameId !== f.id)) {
      const pseudoNodes = members.map((m) => (m.frameId === f.id ? m : { ...m, frameId: f.id }));
      rect = computeStageFrameRect(f, pseudoNodes, nodeRects);
    } else {
      rect = allFrameRects.get(f.id) ?? computeStageFrameRect(f, layer.nodes, nodeRects);
    }
    const body: SpatialBody = {
      id: frameBodyId(f.id),
      kind: "frame",
      frame: f,
      descendantFrames,
      nodes: members,
      box: makeBox(rect.x, rect.y, rect.w, rect.h),
    };
    bodies.push(body);
    byId.set(body.id, body);
  }

  for (const n of layer.nodes) {
    if (frameByNode.has(n.id)) continue;
    const r = nodeRects.get(n.id)!;
    const body: SpatialBody = {
      id: nodeBodyId(n.id),
      kind: "node",
      nodes: [n],
      box: makeBox(r.left, r.top, r.w, r.h),
    };
    bodies.push(body);
    byId.set(body.id, body);
  }

  return { bodies, byId, frameByNode };
}

function translateBody(body: SpatialBody, dx: number, dy: number): void {
  if (dx === 0 && dy === 0) return;
  body.box.left += dx;
  body.box.right += dx;
  body.box.top += dy;
  body.box.bottom += dy;
  body.box.cx += dx;
  body.box.cy += dy;
  if (body.frame) {
    body.frame.x = Math.round(body.box.left);
    body.frame.y = Math.round(body.box.top);
    if (!body.frame.collapsed) {
      body.frame.w = Math.round(body.box.w);
      body.frame.h = Math.round(body.box.h);
    }
  }
  if (body.descendantFrames) {
    for (const df of body.descendantFrames) {
      df.x = Math.round(df.x + dx);
      df.y = Math.round(df.y + dy);
    }
  }
  for (const n of body.nodes) {
    n.x = Math.round(n.x + dx);
    n.y = Math.round(n.y + dy);
  }
}

function bodiesOverlap(a: SpatialBodyBox, b: SpatialBodyBox, gapX: number, gapY: number): boolean {
  return (
    a.left < b.right + gapX &&
    a.right + gapX > b.left &&
    a.top < b.bottom + gapY &&
    a.bottom + gapY > b.top
  );
}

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
 * - Treats every StageFrame (frame rect + all frameId members) as a single rigid container body
 *   and every unframed CardNode as an atomic body.
 * - Seeds frontier propagation ONLY from `seedBodyIds`, preserving unrelated pre-existing manual
 *   overlaps (such as deliberately stacked frames).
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

  const { bodies, byId, frameByNode } = buildSpatialBodies(
    layer,
    sizeOf,
    options?.frameMembershipOverride
  );
  if (bodies.length < 2) return false;

  const seeds: SpatialBody[] = [];
  for (const sid of seedBodyIds) {
    const b = byId.get(sid);
    if (b) seeds.push(b);
  }
  if (seeds.length === 0) return false;

  let movedAny = false;
  const locked = new Set<string>(seedBodyIds);
  if (options?.lockedBodyIds) {
    for (const id of options.lockedBodyIds) locked.add(id);
  }

  // 1. Optional upper-anchor preservation ("上稳下让"): if a non-seed body sits clearly above a seed
  //    and collides with it, lock the upper body and slide the seed cleanly downward.
  if (lockUpper) {
    for (const seed of seeds) {
      let pushSeedDown = 0;
      for (const ext of bodies) {
        if (seedBodyIds.has(ext.id)) continue;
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

  // Build directed body-to-body edge set so parent->child links prefer natural outward horizontal push
  const directedBodyPairs = new Set<string>();
  const nodeById = new Map(layer.nodes.map((n) => [n.id, n]));
  const frameByIdAll = buildFrameMap(layer.frames);
  for (const e of layer.edges) {
    const fn = nodeById.get(e.from);
    const tn = nodeById.get(e.to);
    if (!fn || !tn) continue;
    const fb = bodyIdForNode(fn, frameByNode, frameByIdAll);
    const tb = bodyIdForNode(tn, frameByNode, frameByIdAll);
    if (fb !== tb) directedBodyPairs.add(`${fb}->${tb}`);
  }

  // 2. Monotonic outward frontier cascade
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
          seedBodyIds.has(src.id) &&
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
