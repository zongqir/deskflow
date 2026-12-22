import type { CardNode, StageFrame, ViewportState } from "../../shared/types.js";
import {
  getNodeRect,
  resolveCardBox,
  type CardBoxSize,
  type NodeRect,
} from "./cardBox.js";
import { buildFrameMap, isFrameHiddenByAncestor, isNodeHiddenByCollapsedFrame } from "./frameTree.js";
import { computeAllStageFrameRects } from "./layerGeometry.js";
import {
  clamp,
  MAX_SCALE,
  MIN_FIT_SCALE,
  MIN_SCALE,
  MOBILE_READABLE_MIN_SCALE,
  MOBILE_VIEWPORT_MAX_W,
  rectsIntersect,
  worldToScreen,
  type FitViewportInsets,
  type FitViewportMode,
  type FitViewportOptions,
  type Rect,
} from "./coordinates.js";

export interface WorldBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface StoredViewportRecord extends ViewportState {
  stageW?: number;
  stageH?: number;
  bounds?: WorldBounds;
}

function resolveFitInsets(
  stageWidth: number,
  hasMasthead: boolean,
  insets?: Partial<FitViewportInsets>
): FitViewportInsets {
  const isNarrow = stageWidth <= MOBILE_VIEWPORT_MAX_W;
  const defaultSide = isNarrow ? 16 : Math.round(Math.min(56, Math.max(28, stageWidth * 0.04)));
  return {
    top: insets?.top ?? (isNarrow ? (hasMasthead ? 124 : 62) : hasMasthead ? 152 : 74),
    bottom: insets?.bottom ?? (isNarrow ? 74 : 82),
    left: insets?.left ?? defaultSide,
    right: insets?.right ?? defaultSide,
  };
}

function computeContentRects(
  nodes: CardNode[],
  frames: StageFrame[],
  measuredSizes?: ReadonlyMap<string, CardBoxSize>,
  hiddenNodeIds?: ReadonlySet<string>
): Rect[] {
  const rects: Rect[] = [];
  const nodeRects = new Map<string, NodeRect>();

  const frameById = buildFrameMap(frames);
  for (const n of nodes) {
    const r = getNodeRect({ x: n.x, y: n.y }, resolveCardBox(n, measuredSizes));
    nodeRects.set(n.id, r);
    if (isNodeHiddenByCollapsedFrame(n, frameById) || hiddenNodeIds?.has(n.id)) continue;
    rects.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
  }

  const visibleNodes =
    hiddenNodeIds && hiddenNodeIds.size > 0 ? nodes.filter((n) => !hiddenNodeIds.has(n.id)) : nodes;
  const frameRects = computeAllStageFrameRects({ nodes: visibleNodes, edges: [], frames }, nodeRects, {
    respectCollapsed: true,
    respectNodeFold: false,
  });
  for (const f of frames) {
    if (isFrameHiddenByAncestor(f.id, frameById)) continue;
    const fr = frameRects.get(f.id);
    if (fr) rects.push({ left: fr.x, top: fr.y, right: fr.x + fr.w, bottom: fr.y + fr.h });
  }

  return rects;
}

export function computeLayerContentBounds(
  nodes: CardNode[],
  frames: StageFrame[] = [],
  measuredSizes?: ReadonlyMap<string, CardBoxSize>,
  hiddenNodeIds?: ReadonlySet<string>
): WorldBounds | null {
  const rects = computeContentRects(nodes, frames, measuredSizes, hiddenNodeIds);
  if (rects.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    if (r.left < minX) minX = r.left;
    if (r.right > maxX) maxX = r.right;
    if (r.top < minY) minY = r.top;
    if (r.bottom > maxY) maxY = r.bottom;
  }
  return { minX, maxX, minY, maxY };
}

function computeContentBounds(
  nodes: CardNode[],
  frames: StageFrame[],
  measuredSizes?: ReadonlyMap<string, CardBoxSize>,
  hiddenNodeIds?: ReadonlySet<string>
): WorldBounds | null {
  return computeLayerContentBounds(nodes, frames, measuredSizes, hiddenNodeIds);
}

function isFiniteBounds(b: WorldBounds | undefined): b is WorldBounds {
  return Boolean(
    b &&
      Number.isFinite(b.minX) &&
      Number.isFinite(b.maxX) &&
      Number.isFinite(b.minY) &&
      Number.isFinite(b.maxY)
  );
}

/**
 * Validate whether a previously saved session viewport still fits the current stage size
 * and layer content geometry (prevents opening off-center after resize or remote/AI/CLI edits).
 */
export function isStoredViewportValidForLayer(
  saved: StoredViewportRecord,
  nodes: CardNode[],
  frames: StageFrame[],
  stageWidth: number,
  stageHeight: number,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>,
  hiddenNodeIds?: ReadonlySet<string>
): boolean {
  if ((nodes.length === 0 && frames.length === 0) || stageWidth <= 0 || stageHeight <= 0) {
    return false;
  }
  if (
    typeof saved.stageW !== "number" ||
    !Number.isFinite(saved.stageW) ||
    typeof saved.stageH !== "number" ||
    !Number.isFinite(saved.stageH)
  ) {
    return false;
  }
  if (Math.abs(stageWidth - saved.stageW) > 80 || Math.abs(stageHeight - saved.stageH) > 80) {
    return false;
  }
  const cur = computeLayerContentBounds(nodes, frames, measuredSizes, hiddenNodeIds);
  if (!cur || !isFiniteBounds(saved.bounds)) return false;

  const curW = Math.max(120, cur.maxX - cur.minX);
  const curH = Math.max(80, cur.maxY - cur.minY);
  const curCx = (cur.minX + cur.maxX) / 2;
  const curCy = (cur.minY + cur.maxY) / 2;

  const savedW = Math.max(120, saved.bounds.maxX - saved.bounds.minX);
  const savedH = Math.max(80, saved.bounds.maxY - saved.bounds.minY);
  const savedCx = (saved.bounds.minX + saved.bounds.maxX) / 2;
  const savedCy = (saved.bounds.minY + saved.bounds.maxY) / 2;

  if (Math.hypot(curCx - savedCx, curCy - savedCy) > 64) return false;
  if (Math.abs(curW - savedW) / Math.max(curW, savedW) > 0.22) return false;
  if (Math.abs(curH - savedH) / Math.max(curH, savedH) > 0.22) return false;

  if (isLayerContentOffscreen(nodes, frames, saved, stageWidth, stageHeight, measuredSizes, 16, hiddenNodeIds)) {
    return false;
  }
  return true;
}

/**
 * Returns true when a non-empty layer has zero cards or frames intersecting the visible stage.
 * Checks individual items (not only combined AABB) so panning into an empty gap between
 * distant clusters is accurately detected as off-screen.
 */
export function isLayerContentOffscreen(
  nodes: CardNode[],
  frames: StageFrame[],
  viewport: ViewportState,
  stageWidth: number,
  stageHeight: number,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>,
  margin = 16,
  hiddenNodeIds?: ReadonlySet<string>
): boolean {
  if (stageWidth <= 0 || stageHeight <= 0) return false;
  const rects = computeContentRects(nodes, frames, measuredSizes, hiddenNodeIds);
  if (rects.length === 0) return false;

  const visibleRect: Rect = {
    left: margin,
    top: margin,
    right: Math.max(margin, stageWidth - margin),
    bottom: Math.max(margin, stageHeight - margin),
  };

  for (const r of rects) {
    const tl = worldToScreen(r.left, r.top, viewport, stageWidth, stageHeight);
    const br = worldToScreen(r.right, r.bottom, viewport, stageWidth, stageHeight);
    if (rectsIntersect({ left: tl.x, top: tl.y, right: br.x, bottom: br.y }, visibleRect)) {
      return false;
    }
  }
  return true;
}

/**
 * Compute viewport offset & scale to frame cards cleanly using real measured (or estimated)
 * card dimensions, tightly hugged stage frames, and responsive/measured chrome reserves.
 * - mode="fit": fits entire board inside the unobstructed safe area (capped at crisp 100%).
 * - mode="readable": on narrow mobile screens (<768px), guarantees a legible minimum zoom
 *   (MOBILE_READABLE_MIN_SCALE) anchored to the top-left focal content instead of shrinking cards to ants.
 */
export function computeFitViewport(
  nodes: CardNode[],
  stageWidth: number,
  stageHeight: number,
  hasMasthead = false,
  frames: StageFrame[] = [],
  mode: FitViewportMode = "fit",
  options?: FitViewportOptions
): ViewportState {
  const insets = resolveFitInsets(stageWidth, hasMasthead, options?.insets);
  const visualCenterShiftX = (insets.left - insets.right) / 2;
  const visualCenterShiftY = (insets.top - insets.bottom) / 2;
  const bounds = computeContentBounds(nodes, frames, options?.measuredSizes, options?.hiddenNodeIds);

  if (!bounds) {
    return {
      x: Math.round(visualCenterShiftX),
      y: Math.round(hasMasthead ? Math.max(30, visualCenterShiftY) : visualCenterShiftY),
      scale: 1,
    };
  }

  const boxW = Math.max(120, bounds.maxX - bounds.minX);
  const boxH = Math.max(80, bounds.maxY - bounds.minY);
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;

  const isNarrow = stageWidth <= MOBILE_VIEWPORT_MAX_W;
  const availW = Math.max(180, stageWidth - insets.left - insets.right);
  const availH = Math.max(160, stageHeight - insets.top - insets.bottom);
  const maxScale = options?.maxScale ?? 1;
  const fitScale = clamp(Math.min(availW / boxW, availH / boxH), MIN_FIT_SCALE, maxScale);

  if (mode === "readable" && isNarrow && fitScale < MOBILE_READABLE_MIN_SCALE) {
    const scale = MOBILE_READABLE_MIN_SCALE;
    const x =
      boxW * scale > availW
        ? Math.round(insets.left - stageWidth / 2 - bounds.minX * scale)
        : Math.round(-cx * scale + visualCenterShiftX);
    const y =
      boxH * scale > availH
        ? Math.round(insets.top + 8 - stageHeight / 2 - bounds.minY * scale)
        : Math.round(-cy * scale + visualCenterShiftY);
    return { x, y, scale: Number(scale.toFixed(3)) };
  }

  return {
    x: Math.round(-cx * fitScale + visualCenterShiftX),
    y: Math.round(-cy * fitScale + visualCenterShiftY),
    scale: Number(fitScale.toFixed(3)),
  };
}

export const DESKTOP_SPOTLIGHT_MIN_SCALE = 0.68;
export const DESKTOP_SPOTLIGHT_OVERFLOW_SCALE = 0.9;

export interface SpotlightViewportOptions extends FitViewportOptions {
  /** Minimum readable scale at which the entire causal chain fits before falling back to anchor-centered framing */
  minReadableScale?: number;
  /** Preferred scale when centering the anchor card on an overflowing chain */
  overflowAnchorScale?: number;
}

/**
 * Compute viewport framing for single-card causal spotlight:
 * - When the full causal chain fits cleanly inside the unobstructed safe area at >= minReadableScale,
 *   frame and center the entire chain.
 * - When the chain overflows (e.g. narrow mobile screens or sprawling desktop chains), never snap to
 *   the chain's top-left corner or shrink into illegible macro LOD; instead center the clicked anchor
 *   card at a crisp readable scale while avoiding needless clipping along any axis that still fits.
 */
export function computeSpotlightViewport(
  litNodes: CardNode[],
  anchorNode: CardNode | null,
  stageWidth: number,
  stageHeight: number,
  hasMasthead = false,
  options?: SpotlightViewportOptions
): ViewportState {
  const insets = resolveFitInsets(stageWidth, hasMasthead, options?.insets);
  const visualCenterShiftX = (insets.left - insets.right) / 2;
  const visualCenterShiftY = (insets.top - insets.bottom) / 2;
  const bounds = computeContentBounds(litNodes, [], options?.measuredSizes, options?.hiddenNodeIds);

  if (!bounds) {
    return {
      x: Math.round(visualCenterShiftX),
      y: Math.round(hasMasthead ? Math.max(30, visualCenterShiftY) : visualCenterShiftY),
      scale: 1,
    };
  }

  const isNarrow = stageWidth <= MOBILE_VIEWPORT_MAX_W;
  const availW = Math.max(180, stageWidth - insets.left - insets.right);
  const availH = Math.max(160, stageHeight - insets.top - insets.bottom);
  const boxW = Math.max(120, bounds.maxX - bounds.minX);
  const boxH = Math.max(80, bounds.maxY - bounds.minY);
  const chainCx = (bounds.minX + bounds.maxX) / 2;
  const chainCy = (bounds.minY + bounds.maxY) / 2;

  const maxScale = options?.maxScale ?? 1;
  const minReadableScale =
    options?.minReadableScale ??
    (isNarrow ? MOBILE_READABLE_MIN_SCALE : DESKTOP_SPOTLIGHT_MIN_SCALE);
  const rawFitScale = Math.min(availW / boxW, availH / boxH);

  if (rawFitScale >= minReadableScale) {
    const scale = clamp(rawFitScale, MIN_SCALE, maxScale);
    return {
      x: Math.round(-chainCx * scale + visualCenterShiftX),
      y: Math.round(-chainCy * scale + visualCenterShiftY),
      scale: Number(scale.toFixed(3)),
    };
  }

  const effectiveAnchor = anchorNode ?? litNodes[0];
  const anchorRect = getNodeRect(
    { x: effectiveAnchor.x, y: effectiveAnchor.y },
    resolveCardBox(effectiveAnchor, options?.measuredSizes)
  );
  const preferredScale =
    options?.overflowAnchorScale ??
    (isNarrow ? MOBILE_READABLE_MIN_SCALE : DESKTOP_SPOTLIGHT_OVERFLOW_SCALE);
  const anchorFitScale = Math.min(
    availW / Math.max(120, anchorRect.w),
    availH / Math.max(80, anchorRect.h)
  );
  const scale = clamp(Math.min(preferredScale, anchorFitScale, maxScale), MIN_SCALE, maxScale);

  const targetWx =
    boxW * scale > availW
      ? anchorRect.cx
      : clamp(anchorRect.cx, bounds.maxX - availW / (2 * scale), bounds.minX + availW / (2 * scale));
  const targetWy =
    boxH * scale > availH
      ? anchorRect.cy
      : clamp(anchorRect.cy, bounds.maxY - availH / (2 * scale), bounds.minY + availH / (2 * scale));

  return {
    x: Math.round(-targetWx * scale + visualCenterShiftX),
    y: Math.round(-targetWy * scale + visualCenterShiftY),
    scale: Number(scale.toFixed(3)),
  };
}

/**
 * Center the current layer's visual bounding box inside the safe viewport at an exact scale (default 1.0 = 100%).
 */
export function computeCenterAtScaleViewport(
  nodes: CardNode[],
  stageWidth: number,
  _stageHeight: number,
  targetScale = 1,
  hasMasthead = false,
  frames: StageFrame[] = [],
  options?: Omit<FitViewportOptions, "maxScale">
): ViewportState {
  const scale = Number(clamp(targetScale, MIN_SCALE, MAX_SCALE).toFixed(3));
  const insets = resolveFitInsets(stageWidth, hasMasthead, options?.insets);
  const visualCenterShiftX = (insets.left - insets.right) / 2;
  const visualCenterShiftY = (insets.top - insets.bottom) / 2;
  const bounds = computeContentBounds(nodes, frames, options?.measuredSizes, options?.hiddenNodeIds);

  if (!bounds) {
    return {
      x: Math.round(visualCenterShiftX),
      y: Math.round(hasMasthead ? Math.max(30, visualCenterShiftY) : visualCenterShiftY),
      scale,
    };
  }

  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  return {
    x: Math.round(-cx * scale + visualCenterShiftX),
    y: Math.round(-cy * scale + visualCenterShiftY),
    scale,
  };
}
