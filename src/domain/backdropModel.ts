import type { CardNode, StageFrame, ViewportState } from "../../shared/types.js";
import {
  getStageFramePadTop,
  resolveCardBox,
  STAGE_FRAME_MIN_H,
  STAGE_FRAME_MIN_W,
  STAGE_FRAME_PAD_BOTTOM,
  STAGE_FRAME_PAD_X,
  type CardBoxSize,
} from "./cardBox.js";
import { clamp, worldToScreen } from "./coordinates.js";
import { MACRO_ENTER_SCALE } from "./wheelPhysics.js";

export type BackdropIntent = "normal" | "editing" | "dragging";

export interface BackdropContentBounds {
  hasContent: boolean;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  cx: number;
  cy: number;
}

export interface BackdropOctave {
  step: number;
  radius: number;
  alpha: number;
  major: boolean;
}

export interface OffscreenEdgeGlow {
  visible: boolean;
  /** Projected point on the viewport boundary pointing toward offscreen content */
  x: number;
  y: number;
  /** Normalized glow strength in [0, 1] */
  intensity: number;
}

export interface SpotlightWorldTarget {
  anchorCx: number;
  anchorCy: number;
  anchorW: number;
  anchorH: number;
  chainBounds?: { minX: number; maxX: number; minY: number; maxY: number } | null;
}

export interface SpotlightAperture {
  active: boolean;
  x: number;
  y: number;
  rx: number;
  ry: number;
}

export const DESKTOP_GRID_BASE_PX = 26;
export const MOBILE_GRID_BASE_PX = 30;

/**
 * Compute world-space content bounding box and centroid for the active layer.
 * Used to anchor the soft desk-lamp glow and directional offscreen edge indicator.
 */
export function computeBackdropContentBounds(
  nodes: CardNode[],
  frames: StageFrame[] = [],
  measuredSizes?: ReadonlyMap<string, CardBoxSize>
): BackdropContentBounds {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  const byNodeId = new Map<string, { left: number; top: number; right: number; bottom: number }>();
  for (const n of nodes) {
    const box = resolveCardBox(n, measuredSizes);
    const left = n.x;
    const top = n.y;
    const right = n.x + box.w;
    const bottom = n.y + box.h;
    byNodeId.set(n.id, { left, top, right, bottom });
    if (left < minX) minX = left;
    if (right > maxX) maxX = right;
    if (top < minY) minY = top;
    if (bottom > maxY) maxY = bottom;
  }

  for (const f of frames) {
    let fMinL = Infinity;
    let fMaxR = -Infinity;
    let fMinT = Infinity;
    let fMaxB = -Infinity;
    for (const n of nodes) {
      if (n.frameId !== f.id) continue;
      const r = byNodeId.get(n.id);
      if (!r) continue;
      if (r.left < fMinL) fMinL = r.left;
      if (r.right > fMaxR) fMaxR = r.right;
      if (r.top < fMinT) fMinT = r.top;
      if (r.bottom > fMaxB) fMaxB = r.bottom;
    }
    const padTop = getStageFramePadTop(f);
    const left = Number.isFinite(fMinL) ? Math.round(fMinL - STAGE_FRAME_PAD_X) : f.x;
    const top = Number.isFinite(fMinT) ? Math.round(fMinT - padTop) : f.y;
    const right = Number.isFinite(fMaxR)
      ? left + Math.max(STAGE_FRAME_MIN_W, Math.round(fMaxR + STAGE_FRAME_PAD_X) - left)
      : f.x + f.w;
    const bottom = Number.isFinite(fMaxB)
      ? top + Math.max(STAGE_FRAME_MIN_H, Math.round(fMaxB + STAGE_FRAME_PAD_BOTTOM) - top)
      : f.y + f.h;
    if (left < minX) minX = left;
    if (right > maxX) maxX = right;
    if (top < minY) minY = top;
    if (bottom > maxY) maxY = bottom;
  }

  if (!Number.isFinite(minX) || !Number.isFinite(maxX)) {
    return { hasContent: false, minX: 0, maxX: 0, minY: 0, maxY: 0, cx: 0, cy: 0 };
  }

  return {
    hasContent: true,
    minX,
    maxX,
    minY,
    maxY,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
  };
}

/**
 * Compute world-locked multi-octave dot-grid layers across the full zoom range [0.35, 2.4].
 * Every octave step stays strictly proportional to `viewport.scale` (zero clamp slip at <61%).
 */
export function computeBackdropOctaves(scale: number, isMobile = false): BackdropOctave[] {
  const safeScale = Math.max(0.15, scale);
  const worldUnit = isMobile ? MOBILE_GRID_BASE_PX : DESKTOP_GRID_BASE_PX;
  const base = worldUnit * safeScale;
  const major = base * 4;
  const sub = base * 0.5;
  const isMacro = safeScale <= MACRO_ENTER_SCALE;

  const baseVisibility = clamp((base - (isMobile ? 16 : 13.5)) / 10, 0, 1);
  const fineAlpha = baseVisibility * (isMacro ? 0.44 : 1);
  const farFade = clamp((safeScale - 0.16) / 0.14, 0.25, 1);
  const majorAlpha = (0.42 + 0.58 * (1 - baseVisibility)) * (isMacro ? 0.76 : 0.92) * farFade;
  const subAlpha = isMobile ? 0 : clamp((safeScale - 1.55) / 0.85, 0, 0.44);

  return [
    { step: sub, radius: 0.62, alpha: subAlpha, major: false },
    { step: base, radius: 0.85, alpha: fineAlpha, major: false },
    { step: major, radius: 1.18, alpha: majorAlpha, major: true },
  ];
}

/**
 * Compute subtle intent-aware kinetic breathing multiplier for the dot grid.
 * Narrow band [0.54..1.0] avoids flicker while keeping reading/writing calm and alignment crisp.
 */
export function computeGridBreathGain(
  intent: BackdropIntent,
  activity: number,
  reducedMotion = false
): number {
  if (intent === "editing") return 0.38;
  if (intent === "dragging") return 1.0;
  if (reducedMotion) return 0.82;
  const a = clamp(activity, 0, 1);
  return 0.54 + 0.46 * a;
}

/**
 * Soft radial edge falloff for dot grid: crisp across the central work surface,
 * gently receding near the outer 22% behind frosted chrome bars.
 */
export function computeGridEdgeFalloff(
  x: number,
  y: number,
  stageW: number,
  stageH: number
): number {
  if (stageW <= 0 || stageH <= 0) return 1;
  const dx = (x - stageW / 2) / (stageW * 0.52);
  const dy = (y - stageH / 2) / (stageH * 0.52);
  const dist = Math.hypot(dx, dy);
  if (dist <= 0.72) return 1;
  return clamp(1 - (dist - 0.72) * 1.15, 0.28, 1);
}

/**
 * Compute a restrained directional edge glow when the entire layer's content has left the viewport.
 */
export function computeOffscreenEdgeGlow(
  bounds: BackdropContentBounds,
  viewport: ViewportState,
  stageW: number,
  stageH: number,
  margin = 16
): OffscreenEdgeGlow {
  if (!bounds.hasContent || stageW <= 0 || stageH <= 0) {
    return { visible: false, x: 0, y: 0, intensity: 0 };
  }
  const tl = worldToScreen(bounds.minX, bounds.minY, viewport, stageW, stageH);
  const br = worldToScreen(bounds.maxX, bounds.maxY, viewport, stageW, stageH);

  const intersects =
    tl.x <= stageW - margin &&
    br.x >= margin &&
    tl.y <= stageH - margin &&
    br.y >= margin;
  if (intersects) {
    return { visible: false, x: 0, y: 0, intensity: 0 };
  }

  const center = worldToScreen(bounds.cx, bounds.cy, viewport, stageW, stageH);
  const projX = clamp(center.x, 0, stageW);
  const projY = clamp(center.y, 0, stageH);
  const distOut = Math.hypot(center.x - projX, center.y - projY);
  const intensity = clamp(0.45 + distOut / 420, 0.45, 1);
  return { visible: true, x: projX, y: projY, intensity };
}

/**
 * Compute screen-space spotlight aperture center and elliptical radii locked to the focused
 * anchor card (with graceful edge clamping when panned off-screen and adaptive reach for its causal chain).
 */
export function computeSpotlightAperture(
  target: SpotlightWorldTarget | null,
  viewport: ViewportState,
  stageW: number,
  stageH: number
): SpotlightAperture {
  if (!target || stageW <= 0 || stageH <= 0) {
    return {
      active: false,
      x: stageW / 2,
      y: stageH / 2,
      rx: stageW * 0.7,
      ry: stageH * 0.66,
    };
  }

  const anchorScreen = worldToScreen(target.anchorCx, target.anchorCy, viewport, stageW, stageH);
  const x = clamp(anchorScreen.x, 0, stageW);
  const y = clamp(anchorScreen.y, 0, stageH);

  const anchorHw = (target.anchorW * viewport.scale) / 2;
  const anchorHh = (target.anchorH * viewport.scale) / 2;

  let chainReachX = anchorHw;
  let chainReachY = anchorHh;
  if (target.chainBounds) {
    const reachLeft = Math.max(0, (target.anchorCx - target.chainBounds.minX) * viewport.scale);
    const reachRight = Math.max(0, (target.chainBounds.maxX - target.anchorCx) * viewport.scale);
    const reachTop = Math.max(0, (target.anchorCy - target.chainBounds.minY) * viewport.scale);
    const reachBottom = Math.max(0, (target.chainBounds.maxY - target.anchorCy) * viewport.scale);
    chainReachX = Math.max(anchorHw, reachLeft, reachRight);
    chainReachY = Math.max(anchorHh, reachTop, reachBottom);
  }

  const rx = clamp(Math.max(anchorHw + 220, chainReachX * 0.95 + 140), stageW * 0.64, stageW * 0.84);
  const ry = clamp(Math.max(anchorHh + 180, chainReachY * 0.95 + 120), stageH * 0.6, stageH * 0.78);
  return { active: true, x, y, rx, ry };
}
