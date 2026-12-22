import type { CanvasLayer, CardNode, FrameTint, StageFrame } from "../../shared/types.js";
import {
  EMPTY_EDIT_CARD_BOX,
  estimateCardBox,
  getNodeRect,
  LAYOUT_ROW_GAP,
  resolveCardBox,
  isStageFrameUntitled,
  STAGE_FRAME_MIN_H,
  STAGE_FRAME_MIN_W,
  STAGE_FRAME_PAD_TOP,
  STAGE_FRAME_UNTITLED_PAD_TOP,
  type CardBoxSize,
  type NodeRect,
} from "./cardBox.js";
import { findNonOverlappingWorldPos, type Point } from "./coordinates.js";
import {
  getChildFrameIds,
  pickAutoStageFrameTint,
} from "./frameTree.js";
import { resolveGrowthCollisions } from "./growthCollision.js";
import {
  computeAllStageFrameRects,
  resolveLayerGeometry,
} from "./layerGeometry.js";
import { resolveNodeFoldState } from "./nodeFold.js";
import { computeUntitledFrameTitleLiftRect } from "./frameMembership.js";
import {
  collectPlacementObstacles,
  frameBodyId,
  getVisiblePlacementNodes,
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
  const hiddenByFold = resolveNodeFoldState(layer).hiddenNodeIds;
  for (const n of layer.nodes) {
    if (n.frameId || hiddenByFold.has(n.id)) continue;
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
 * Apply StageFrame title rename and synchronize its top header clearance (lifting upward &
 * pushing colliding bodies when transitioning untitled -> titled, or tightening titled -> untitled).
 */
export function applyFrameRenameGeometry(
  layer: CanvasLayer,
  frameId: string,
  title: string,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>
): void {
  const f = (layer.frames ?? []).find((item) => item.id === frameId);
  if (!f) return;
  const wasUntitled = isStageFrameUntitled(f);
  const nextTitle = title.trim();
  const nextUntitled = nextTitle.length === 0;
  f.title = nextTitle;
  if (wasUntitled === nextUntitled || f.collapsed) return;

  if (wasUntitled && !nextUntitled) {
    const lifted = computeUntitledFrameTitleLiftRect(
      layer,
      { id: f.id, title: "", collapsed: false },
      { x: f.x, y: f.y, w: f.w, h: f.h }
    );
    if (lifted.y < f.y) {
      f.y = lifted.y;
      f.h = Math.max(STAGE_FRAME_MIN_H, lifted.h);
      resolveSpatialBodyCollisions(
        layer,
        new Set([frameBodyId(f.id)]),
        (n) => resolveCardBox(n, measuredSizes),
        { lockUpper: true }
      );
    }
    return;
  }

  const hiddenByFold = resolveNodeFoldState(layer).hiddenNodeIds;
  let memberMinY = Infinity;
  for (const n of layer.nodes) {
    if (n.frameId === f.id && !hiddenByFold.has(n.id) && n.y < memberMinY) memberMinY = n.y;
  }
  for (const cf of layer.frames ?? []) {
    if (cf.parentFrameId === f.id && cf.y < memberMinY) memberMinY = cf.y;
  }
  if (!Number.isFinite(memberMinY)) return;
  const desiredTop = Math.round(memberMinY - STAGE_FRAME_UNTITLED_PAD_TOP);
  if (f.y < desiredTop && memberMinY - f.y <= STAGE_FRAME_PAD_TOP + 16) {
    const bottom = f.y + f.h;
    f.y = desiredTop;
    f.h = Math.max(STAGE_FRAME_MIN_H, Math.round(bottom - desiredTop));
  }
}

/**
 * Spawn a new blank card stacked cleanly below `anchorId` without forcing a connecting edge:
 * - Inside a StageFrame: inherits `anchor.frameId`, stays left-aligned with `anchor`, delegates
 *   intra-frame and outer-zone cascading to `resolveGrowthCollisions` (unified scoped solver).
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
      getVisiblePlacementNodes(layer),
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
  const visibleNodes = getVisiblePlacementNodes(layer);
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
