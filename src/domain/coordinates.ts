import type { CardNode, ViewportState } from "../../shared/types.js";
import {
  DEFAULT_CARD_BOX,
  estimateCardBox,
  type CardBoxSize,
} from "./cardBox.js";

/** Manual zoom floor allowing smooth transition into stage/zone semantic overview */
export const MIN_SCALE = 0.16;
/** Auto-fit & initial board-open zoom floor (lands cleanly in macro/detail, never hides cards unexpectedly) */
export const MIN_FIT_SCALE = 0.35;
export const MAX_SCALE = 2.4;
export const MOBILE_VIEWPORT_MAX_W = 767;
export const MOBILE_READABLE_MIN_SCALE = 0.84;

export type FitViewportMode = "fit" | "readable";

export interface FitViewportInsets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface FitViewportOptions {
  measuredSizes?: ReadonlyMap<string, CardBoxSize>;
  insets?: Partial<FitViewportInsets>;
  maxScale?: number;
  hiddenNodeIds?: ReadonlySet<string>;
}

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * World -> Stage-local screen coordinates.
 * Origin (0,0) in world sits at stage center + viewport offset.
 */
export function worldToScreen(
  wx: number,
  wy: number,
  viewport: ViewportState,
  stageWidth: number,
  stageHeight: number
): Point {
  return {
    x: wx * viewport.scale + viewport.x + stageWidth / 2,
    y: wy * viewport.scale + viewport.y + stageHeight / 2,
  };
}

/** Stage-local screen coordinates -> World coordinates */
export function screenToWorld(
  sx: number,
  sy: number,
  viewport: ViewportState,
  stageWidth: number,
  stageHeight: number
): Point {
  return {
    x: (sx - stageWidth / 2 - viewport.x) / viewport.scale,
    y: (sy - stageHeight / 2 - viewport.y) / viewport.scale,
  };
}

/** Cursor-anchored zoom keeping the world point under (sx, sy) completely stationary */
export function zoomAtPoint(
  viewport: ViewportState,
  nextScaleRaw: number,
  sx: number,
  sy: number,
  stageWidth: number,
  stageHeight: number
): ViewportState {
  const nextScale = clamp(nextScaleRaw, MIN_SCALE, MAX_SCALE);
  const worldBefore = screenToWorld(sx, sy, viewport, stageWidth, stageHeight);
  return {
    scale: nextScale,
    x: sx - stageWidth / 2 - worldBefore.x * nextScale,
    y: sy - stageHeight / 2 - worldBefore.y * nextScale,
  };
}

/** Viewport-center-anchored zoom (keeps the visual center of the stage stationary) */
export function zoomAtViewportCenter(
  viewport: ViewportState,
  nextScaleRaw: number
): ViewportState {
  return zoomAtPoint(viewport, nextScaleRaw, 0, 0, 0, 0);
}

export function normalizeRect(a: Point, b: Point): Rect {
  return {
    left: Math.min(a.x, b.x),
    top: Math.min(a.y, b.y),
    right: Math.max(a.x, b.x),
    bottom: Math.max(a.y, b.y),
  };
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top;
}

export function isViewportClose(a: ViewportState, b: ViewportState): boolean {
  return Math.abs(a.scale - b.scale) < 0.02 && Math.hypot(a.x - b.x, a.y - b.y) < 16;
}

/**
 * Deterministic 2-state mobile canvas zoom toggle (no overlapping magic tolerance bands):
 * - When already positioned at `fitAll` (within exact scale + pan identity), switch to `readable`.
 * - From anywhere else (at `readable`, panned, or manually pinched), return cleanly to `fitAll`.
 */
export function computeMobileZoomToggleTarget(
  current: ViewportState,
  fitAll: ViewportState,
  readable: ViewportState
): ViewportState {
  if (isViewportClose(current, fitAll) && !isViewportClose(fitAll, readable)) {
    return readable;
  }
  return fitAll;
}

export interface PlacedBox {
  x: number; // world top-left X
  y: number; // world top-left Y
  w: number;
  h: number;
}

function toPlacedBoxes(nodes: CardNode[]): PlacedBox[] {
  return nodes.map((n) => {
    const b = estimateCardBox(n);
    return { x: n.x, y: n.y, w: b.w, h: b.h };
  });
}

function boxesOverlap(a: PlacedBox, b: PlacedBox, gapX: number, gapY: number): boolean {
  return (
    a.x < b.x + b.w + gapX &&
    a.x + a.w + gapX > b.x &&
    a.y < b.y + b.h + gapY &&
    a.y + a.h + gapY > b.y
  );
}

/**
 * Exact AABB non-overlapping placement for a single incoming card (top-left coordinates):
 * steps past actual blocking card/frame edges using real estimated dimensions (never gives up early
 * with fixed retry counts or center-distance guesses).
 */
export function findNonOverlappingWorldPos(
  nodes: CardNode[],
  prefX: number,
  prefY: number,
  incomingBox: CardBoxSize = DEFAULT_CARD_BOX,
  gapX = 24,
  gapY = 20,
  extraObstacles?: ReadonlyArray<PlacedBox>
): Point {
  const hasExtra = Boolean(extraObstacles && extraObstacles.length > 0);
  if (nodes.length === 0 && !hasExtra) return { x: Math.round(prefX), y: Math.round(prefY) };
  const existing = hasExtra ? [...toPlacedBoxes(nodes), ...extraObstacles!] : toPlacedBoxes(nodes);
  const w = incomingBox.w;
  const h = incomingBox.h;

  let x = prefX;
  const maxCols = 4;
  for (let col = 0; col < maxCols; col++) {
    let y = prefY;
    let colRightmost = x + w;
    const maxRows = col < maxCols - 1 ? 4 : existing.length + 4;
    for (let row = 0; row < maxRows; row++) {
      const cand: PlacedBox = { x, y, w, h };
      let nextY = y;
      let collided = false;
      for (const ex of existing) {
        if (boxesOverlap(cand, ex, gapX, gapY)) {
          collided = true;
          nextY = Math.max(nextY, Math.ceil(ex.y + ex.h + gapY));
          colRightmost = Math.max(colRightmost, Math.ceil(ex.x + ex.w));
        }
      }
      if (!collided) return { x: Math.round(x), y: Math.round(y) };
      y = nextY;
    }
    x = colRightmost + gapX;
  }
  return { x: Math.round(x), y: Math.round(prefY) };
}

/**
 * Exact AABB non-overlapping translation offset for a rigid group of cards/frames
 * (used by cross-layer promote, absorb-into-card, AI append, and structured clipboard paste).
 */
export function findNonOverlappingGroupOffset(
  existingNodes: CardNode[],
  movingNodes: CardNode[],
  initOffsetX: number,
  initOffsetY: number,
  gapX = 24,
  gapY = 20,
  extraObstacles?: ReadonlyArray<PlacedBox>,
  extraMovingBoxes?: ReadonlyArray<PlacedBox>
): Point {
  const dx = Math.round(initOffsetX);
  let dy = Math.round(initOffsetY);
  const hasExtraObs = Boolean(extraObstacles && extraObstacles.length > 0);
  const hasExtraMov = Boolean(extraMovingBoxes && extraMovingBoxes.length > 0);
  if ((existingNodes.length === 0 && !hasExtraObs) || (movingNodes.length === 0 && !hasExtraMov)) {
    return { x: dx, y: dy };
  }

  const existing = hasExtraObs
    ? [...toPlacedBoxes(existingNodes), ...extraObstacles!]
    : toPlacedBoxes(existingNodes);
  const moving = hasExtraMov
    ? [...toPlacedBoxes(movingNodes), ...extraMovingBoxes!]
    : toPlacedBoxes(movingNodes);
  // Compute exact forbidden dy intervals [lo, hi) across all (moving, existing) pairs overlapping in X
  // so arbitrary multi-card groups always land at the minimal collision-free dy in O(M*E log(M*E)).
  const forbidden: Array<[number, number]> = [];
  for (const m of moving) {
    const mx1 = m.x + dx;
    const mx2 = mx1 + m.w;
    for (const ex of existing) {
      if (mx1 < ex.x + ex.w + gapX && mx2 + gapX > ex.x) {
        const start = Math.floor(ex.y - gapY - m.h - m.y) + 1;
        const end = Math.ceil(ex.y + ex.h + gapY - m.y);
        if (end > dy && end > start) {
          forbidden.push([start, end]);
        }
      }
    }
  }
  if (forbidden.length === 0) return { x: dx, y: dy };
  forbidden.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (const [start, end] of forbidden) {
    if (start <= dy && dy < end) {
      dy = end;
    } else if (start > dy) {
      break;
    }
  }

  return { x: dx, y: dy };
}

/**
 * Deterministic 2-state desktop zoom-readout click target (no dead zones):
 * - When currently at centered 100% and full-fit differs (large board), switch cleanly to full-fit overview.
 * - From any other scale or panned position, return cleanly to centered 100%.
 */
export function computeDesktopZoomResetTarget(
  current: ViewportState,
  fitView: ViewportState,
  center100View: ViewportState
): ViewportState {
  if (isViewportClose(current, center100View) && !isViewportClose(fitView, center100View)) {
    return fitView;
  }
  return center100View;
}
