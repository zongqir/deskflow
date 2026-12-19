import type { CanvasLayer, CardNode, FrameTint, StageFrame } from "../../shared/types.js";
import {
  EMPTY_EDIT_CARD_BOX,
  estimateCardBox,
  getNodeRect,
  LAYOUT_ROW_GAP,
  resolveCardBox,
  STAGE_FRAME_MIN_H,
  STAGE_FRAME_MIN_W,
  type CardBoxSize,
  type NodeRect,
} from "./cardBox.js";
import { findNonOverlappingWorldPos, type Point } from "./coordinates.js";
import {
  buildFrameMap,
  getChildFrameIds,
  getFrameSubtreeFrameIds,
  isNodeHiddenByCollapsedFrame,
  pickAutoStageFrameTint,
} from "./frameTree.js";
import { resolveGrowthCollisions } from "./growthCollision.js";
import {
  computeAllStageFrameRects,
  expandStageFramesToFit,
  materializeImplicitFrameIds,
  resolveLayerGeometry,
} from "./layerGeometry.js";
import {
  collectPlacementObstacles,
  frameBodyId,
  resolveSpatialBodyCollisions,
  SPATIAL_GAP_X,
} from "./spatialSeparation.js";

export const EMPTY_STAGE_FRAME_DEFAULT_W = 260;
export const EMPTY_STAGE_FRAME_DEFAULT_H = 180;

/**
 * Create an empty StageFrame at `preferredCenter`, stepping cleanly horizontally to the right
 * (and top-aligning with blocking root StageFrames) so consecutive stage areas line up side-by-side
 * with zero overlap and auto-rotated soft tints.
 */
export function createEmptyStageFrameInLayer(
  layer: CanvasLayer,
  opts: {
    newFrameId: string;
    preferredCenter: Point;
    tint?: FrameTint;
    w?: number;
    h?: number;
    measuredSizes?: ReadonlyMap<string, CardBoxSize>;
  }
): StageFrame {
  const { newFrameId, preferredCenter, tint, measuredSizes } = opts;
  const w = Math.max(STAGE_FRAME_MIN_W, Math.round(opts.w ?? EMPTY_STAGE_FRAME_DEFAULT_W));
  const h = Math.max(STAGE_FRAME_MIN_H, Math.round(opts.h ?? EMPTY_STAGE_FRAME_DEFAULT_H));
  if (!layer.frames) layer.frames = [];
  if (layer.frames.length > 0) materializeImplicitFrameIds(layer, measuredSizes);

  const rects = new Map<string, NodeRect>();
  for (const n of layer.nodes) {
    rects.set(n.id, getNodeRect({ x: n.x, y: n.y }, resolveCardBox(n, measuredSizes)));
  }
  const frameRects = computeAllStageFrameRects(layer, rects, { respectCollapsed: true });
  const obstacles: Array<{ left: number; top: number; right: number; bottom: number; isFrame: boolean }> = [];
  for (const f of layer.frames) {
    if (f.parentFrameId) continue;
    const r = frameRects.get(f.id) ?? f;
    obstacles.push({ left: r.x, top: r.y, right: r.x + r.w, bottom: r.y + r.h, isFrame: true });
  }
  for (const n of layer.nodes) {
    if (n.frameId) continue;
    const r = rects.get(n.id)!;
    obstacles.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom, isFrame: false });
  }

  let x = Math.round(preferredCenter.x - w / 2);
  let y = Math.round(preferredCenter.y - h / 2);
  let snappedTop = false;
  let guard = obstacles.length + 4;
  while (guard-- > 0) {
    let blocker: (typeof obstacles)[number] | null = null;
    for (const ob of obstacles) {
      const ox = x < ob.right + SPATIAL_GAP_X && x + w + SPATIAL_GAP_X > ob.left;
      const oy = y < ob.bottom + LAYOUT_ROW_GAP && y + h + LAYOUT_ROW_GAP > ob.top;
      if (ox && oy && (!blocker || ob.right > blocker.right)) {
        blocker = ob;
      }
    }
    if (!blocker) break;
    x = Math.ceil(blocker.right + SPATIAL_GAP_X);
    if (!snappedTop && blocker.isFrame) {
      y = Math.round(blocker.top);
      snappedTop = true;
    }
  }

  const resolvedTint =
    tint !== undefined
      ? tint === "none"
        ? undefined
        : tint
      : pickAutoStageFrameTint(layer.frames);
  const frame: StageFrame = {
    id: newFrameId,
    title: "",
    x,
    y,
    w,
    h,
    ...(resolvedTint ? { tint: resolvedTint } : {}),
  };
  layer.frames.push(frame);
  return frame;
}

/**
 * Cascade downward inside a shared outer zone when a nested depth-1 child StageFrame grows.
 * Handles N-level vertical chains of sibling child frames and direct zone cards cleanly.
 */
function cascadeIntraZoneDownward(
  layer: CanvasLayer,
  outerId: string,
  seedFrameId: string,
  sizeOf: (n: CardNode) => CardBoxSize,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>
): boolean {
  const frames = layer.frames ?? [];
  type Peer = {
    key: string;
    x: number;
    y: number;
    w: number;
    h: number;
    shiftY: (dy: number) => void;
  };

  const { frameRects } = resolveLayerGeometry(layer, measuredSizes);
  const peers: Peer[] = [];
  for (const f of frames) {
    if (f.parentFrameId !== outerId) continue;
    const r = frameRects.get(f.id) ?? f;
    const subIds = getFrameSubtreeFrameIds(f.id, frames);
    const peer: Peer = {
      key: `f:${f.id}`,
      x: r.x,
      y: r.y,
      w: r.w,
      h: r.h,
      shiftY: (dy) => {
        peer.y = Math.round(peer.y + dy);
        for (const sf of frames) {
          if (subIds.has(sf.id)) sf.y = Math.round(sf.y + dy);
        }
        for (const sn of layer.nodes) {
          if (sn.frameId && subIds.has(sn.frameId)) sn.y = Math.round(sn.y + dy);
        }
      },
    };
    peers.push(peer);
  }
  for (const n of layer.nodes) {
    if (n.frameId !== outerId) continue;
    const nb = sizeOf(n);
    const peer: Peer = {
      key: `n:${n.id}`,
      x: n.x,
      y: n.y,
      w: nb.w,
      h: nb.h,
      shiftY: (dy) => {
        peer.y = Math.round(peer.y + dy);
        n.y = Math.round(n.y + dy);
      },
    };
    peers.push(peer);
  }

  const peerByKey = new Map(peers.map((p) => [p.key, p]));
  const seedKey = `f:${seedFrameId}`;
  if (!peerByKey.has(seedKey)) return false;

  const queue: string[] = [seedKey];
  const inQueue = new Set<string>([seedKey]);
  let moved = false;
  let guard = peers.length * peers.length + 8;
  while (queue.length > 0 && guard-- > 0) {
    const srcKey = queue.shift()!;
    inQueue.delete(srcKey);
    const src = peerByKey.get(srcKey);
    if (!src) continue;
    const srcBottom = src.y + src.h;
    for (const dst of peers) {
      if (dst.key === srcKey || dst.key === seedKey) continue;
      const ox = src.x < dst.x + dst.w + SPATIAL_GAP_X && src.x + src.w + SPATIAL_GAP_X > dst.x;
      const oy = src.y < dst.y + dst.h + LAYOUT_ROW_GAP && srcBottom + LAYOUT_ROW_GAP > dst.y;
      if (!ox || !oy || dst.y < src.y) continue;
      const dy = Math.ceil(srcBottom + LAYOUT_ROW_GAP - dst.y);
      if (dy <= 0) continue;
      dst.shiftY(dy);
      moved = true;
      if (!inQueue.has(dst.key)) {
        queue.push(dst.key);
        inQueue.add(dst.key);
      }
    }
  }
  return moved;
}

/**
 * Spawn a new blank card stacked cleanly below `anchorId` without forcing a connecting edge:
 * - Inside a StageFrame: inherits `anchor.frameId`, stays left-aligned with `anchor`, cascades any
 *   overlapping same-frame cards (and intra-zone sibling frames/cards if nested) smoothly downward,
 *   and expands the StageFrame with outward external clearance.
 * - Unframed: uses real measured height + exact AABB obstacle avoidance below `anchor`.
 */
export function spawnStackedCardBelowInLayer(
  layer: CanvasLayer,
  anchorId: string,
  newId: string,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>,
  linkFromIds?: string[]
): CardNode | null {
  const anchor = layer.nodes.find((n) => n.id === anchorId);
  if (!anchor) return null;
  if ((layer.frames?.length ?? 0) > 0) materializeImplicitFrameIds(layer, measuredSizes);

  const sizeOf = (n: CardNode): CardBoxSize => resolveCardBox(n, measuredSizes);
  const anchorBox = sizeOf(anchor);
  const frames = layer.frames ?? [];
  const targetFrame = anchor.frameId
    ? frames.find((f) => f.id === anchor.frameId && !f.collapsed)
    : undefined;

  let wx: number;
  let wy: number;
  if (targetFrame) {
    wx = Math.round(anchor.x);
    wy = Math.round(anchor.y + anchorBox.h + LAYOUT_ROW_GAP);
    const childFids = getChildFrameIds(targetFrame.id, frames);
    if (childFids.length > 0) {
      const { frameRects } = resolveLayerGeometry(layer, measuredSizes);
      let guard = childFids.length + 2;
      while (guard-- > 0) {
        let hitBottom = -Infinity;
        for (const cid of childFids) {
          const r = frameRects.get(cid);
          if (!r) continue;
          const ox = wx < r.x + r.w + SPATIAL_GAP_X && wx + EMPTY_EDIT_CARD_BOX.w + SPATIAL_GAP_X > r.x;
          const oy = wy < r.y + r.h + LAYOUT_ROW_GAP && wy + EMPTY_EDIT_CARD_BOX.h + LAYOUT_ROW_GAP > r.y;
          if (ox && oy) hitBottom = Math.max(hitBottom, Math.ceil(r.y + r.h + LAYOUT_ROW_GAP));
        }
        if (!Number.isFinite(hitBottom)) break;
        wy = hitBottom;
      }
    }
  } else {
    const obstacles = collectPlacementObstacles(layer, { measuredSizes });
    const pos = findNonOverlappingWorldPos(
      layer.nodes,
      anchor.x,
      anchor.y + anchorBox.h + LAYOUT_ROW_GAP,
      EMPTY_EDIT_CARD_BOX,
      24,
      20,
      obstacles
    );
    wx = pos.x;
    wy = pos.y;
  }

  const created: CardNode = {
    id: newId,
    html: "<p></p>",
    title: "",
    x: wx,
    y: wy,
    ...(targetFrame ? { frameId: targetFrame.id } : {}),
    weight: 0,
    flow: "none",
    done: false,
    children: { nodes: [], edges: [] },
  };
  layer.nodes.push(created);

  if (linkFromIds && linkFromIds.length > 0) {
    for (const fromId of linkFromIds) {
      layer.edges.push({
        id: `e-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        from: fromId,
        to: newId,
      });
    }
  }

  if (targetFrame) {
    resolveGrowthCollisions(layer, newId, sizeOf);
    if (targetFrame.parentFrameId) {
      const outerId = targetFrame.parentFrameId;
      if (cascadeIntraZoneDownward(layer, outerId, targetFrame.id, sizeOf, measuredSizes)) {
        expandStageFramesToFit(layer, measuredSizes);
        resolveSpatialBodyCollisions(layer, new Set([frameBodyId(outerId)]), sizeOf, { lockUpper: false });
        expandStageFramesToFit(layer, measuredSizes);
      }
    }
  }

  return created;
}

/** Place a quick-captured standalone card cleanly below all existing cards and StageFrames. */
export function placeQuickAddCardInLayer(
  layer: CanvasLayer,
  opts: { id: string; html: string; title: string; deadline?: string; createdAt?: string },
  measuredSizes?: ReadonlyMap<string, CardBoxSize>
): CardNode {
  const draftNode: CardNode = {
    id: opts.id,
    html: opts.html,
    title: opts.title,
    x: 0,
    y: 0,
    weight: 0,
    flow: "none",
    done: false,
    ...(opts.deadline ? { deadline: opts.deadline } : {}),
    ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
    children: { nodes: [], edges: [] },
  };
  const newBox = estimateCardBox(draftNode);
  const frameById = buildFrameMap(layer.frames);
  const visibleNodes = layer.nodes.filter((n) => !isNodeHiddenByCollapsedFrame(n, frameById));
  const extraObstacles = collectPlacementObstacles(layer, { measuredSizes });
  const prefX = visibleNodes.length > 0 ? Math.min(...visibleNodes.map((n) => n.x)) : 0;
  const maxNodeBottom =
    visibleNodes.length > 0
      ? Math.max(...visibleNodes.map((n) => n.y + resolveCardBox(n, measuredSizes).h))
      : -Infinity;
  const maxFrameBottom =
    extraObstacles.length > 0
      ? Math.max(...extraObstacles.map((o) => o.y + o.h))
      : -Infinity;
  const maxBottom = Math.max(maxNodeBottom, maxFrameBottom);
  const baseY = Number.isFinite(maxBottom) ? maxBottom + LAYOUT_ROW_GAP : 0;
  const pos = findNonOverlappingWorldPos(visibleNodes, prefX, baseY, newBox, 24, 20, extraObstacles);
  draftNode.x = pos.x;
  draftNode.y = pos.y;
  layer.nodes.push(draftNode);
  return draftNode;
}
