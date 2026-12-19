import type { ViewportState } from "../../shared/types.js";
import { clamp } from "./coordinates.js";

export interface ModifierKeysInput {
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

export interface StagePointerInput extends ModifierKeysInput {
  button: number;
  pointerType: string;
  spaceDown: boolean;
  hasActiveOrb: boolean;
}

export type StagePointerAction = "pan" | "marquee" | "clear-stamp" | "ignore";

/** Unified modifier check for desktop multi-selection (Shift / Ctrl / Cmd) */
export function isMultiSelectModifier(input: ModifierKeysInput): boolean {
  return input.shiftKey || input.ctrlKey || input.metaKey;
}

/**
 * Pure card pointer-down selection transition:
 * - Additive toggle (Shift / Ctrl / Cmd + click):
 *   - Clicking an already-selected card deselects it and does NOT initiate a drag of remaining cards.
 *   - Clicking an unselected card adds it to the selection and allows dragging the updated group.
 * - Plain click:
 *   - Clicking an already-selected card preserves the current selection so multi-card drag works.
 *   - Clicking an unselected card replaces selection with just that card.
 */
export function resolveCardPointerSelection(
  curSelected: ReadonlySet<string>,
  nodeId: string,
  additiveToggle: boolean
): { nextSelected: Set<string>; selectionChanged: boolean; startDrag: boolean } {
  if (additiveToggle) {
    const nextSelected = new Set(curSelected);
    if (nextSelected.has(nodeId)) {
      nextSelected.delete(nodeId);
      return { nextSelected, selectionChanged: true, startDrag: false };
    }
    nextSelected.add(nodeId);
    return { nextSelected, selectionChanged: true, startDrag: true };
  }
  if (curSelected.has(nodeId)) {
    return { nextSelected: new Set(curSelected), selectionChanged: false, startDrag: true };
  }
  return { nextSelected: new Set([nodeId]), selectionChanged: true, startDrag: true };
}

/**
 * Pure desktop/touch canvas background pointer router:
 * - Touch: single-finger drag pans (double-tap / tap handled on pointerup).
 * - Middle button (1) or Right button (2): always pans anywhere (even over cards or with an active orb).
 * - Space + Left button (0): always pans anywhere.
 * - Left button (0) on empty canvas:
 *   - Active orb stamp -> clear stamp
 *   - Shift / Ctrl / Cmd held -> marquee box-select
 *   - Plain left-drag -> pan canvas directly (single click without drag still clears selection)
 */
export function classifyStagePointerDown(input: StagePointerInput): StagePointerAction {
  if (input.pointerType === "touch") return "pan";
  if (input.button === 1 || input.button === 2) return "pan";
  if (input.button !== 0) return "ignore";
  if (input.spaceDown) return "pan";
  if (input.hasActiveOrb) return "clear-stamp";
  if (isMultiSelectModifier(input)) return "marquee";
  return "pan";
}

export interface WheelInput {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

export type WheelAction =
  | {
      kind: "zoom";
      factor: number;
      tauMs: number;
      discrete: boolean;
    }
  | {
      kind: "pan";
      dx: number;
      dy: number;
      tauMs: number;
      discrete: boolean;
    };

export const GRID_LAYER_PAD_PX = 80;
export const DISCRETE_ZOOM_SENSITIVITY = 0.00145;
export const DISCRETE_ZOOM_TAU_MS = 78;
export const PINCH_ZOOM_SENSITIVITY = 0.0065;
export const PINCH_ZOOM_MAX_LOG_STEP = 0.22;
export const PINCH_ZOOM_TAU_MS = 18;
export const DISCRETE_PAN_TAU_MS = 52;

/** Convert DOM wheel delta (pixel / line / page mode) into normalized CSS pixels */
export function normalizeWheelAxis(delta: number, deltaMode: number): number {
  if (deltaMode === 1) return delta * 32;
  if (deltaMode === 2) return delta * 320;
  return delta;
}

/**
 * Pure wheel gesture router & physics classifier:
 * - Ctrl/Cmd + scroll (and browser-synthesized trackpad pinch with ctrlKey=true) -> zoom.
 *   Distinguishes notched physical mouse wheel ticks (deltaMode !== 0 or |deltaY| >= 40) from
 *   high-frequency micro-delta trackpad pinch so mouse notches scale ~15-19% with damped glide
 *   instead of exploding 2.2x-2.6x under trackpad pinch coefficients.
 * - Direct scroll (no Ctrl/Cmd) -> always pan the canvas (never hijacked into zoom).
 *   Shift + vertical wheel maps cleanly to horizontal panning when the browser did not swap axes.
 */
export function classifyWheelInput(input: WheelInput): WheelAction {
  if (input.ctrlKey || input.metaKey) {
    const rawDy = normalizeWheelAxis(input.deltaY, input.deltaMode);
    const discrete = input.deltaMode !== 0 || Math.abs(input.deltaY) >= 40;
    if (discrete) {
      const dy = clamp(rawDy, -240, 240);
      return {
        kind: "zoom",
        factor: Math.exp(-dy * DISCRETE_ZOOM_SENSITIVITY),
        tauMs: DISCRETE_ZOOM_TAU_MS,
        discrete: true,
      };
    }
    const dy = clamp(rawDy, -36, 36);
    const logStep = clamp(-dy * PINCH_ZOOM_SENSITIVITY, -PINCH_ZOOM_MAX_LOG_STEP, PINCH_ZOOM_MAX_LOG_STEP);
    return {
      kind: "zoom",
      factor: Math.exp(logStep),
      tauMs: PINCH_ZOOM_TAU_MS,
      discrete: false,
    };
  }

  const rawDx = normalizeWheelAxis(input.deltaX, input.deltaMode);
  const rawDy = normalizeWheelAxis(input.deltaY, input.deltaMode);
  const mapShiftVerticalToHorizontal = input.shiftKey && rawDx === 0 && rawDy !== 0;
  const dx = mapShiftVerticalToHorizontal ? -rawDy : -rawDx;
  const dy = mapShiftVerticalToHorizontal ? 0 : -rawDy;

  const discrete =
    input.deltaMode !== 0 ||
    ((input.deltaX === 0 || input.deltaY === 0) &&
      Math.max(Math.abs(input.deltaX), Math.abs(input.deltaY)) >= 48 &&
      Number.isInteger(input.deltaX) &&
      Number.isInteger(input.deltaY));

  return {
    kind: "pan",
    dx,
    dy,
    tauMs: discrete ? DISCRETE_PAN_TAU_MS : 0,
    discrete,
  };
}

/**
 * Exact 2D affine CSS transform mapping stage-local screen coordinates rendered at `base`
 * viewport onto their exact screen positions at `live` viewport:
 *   screen(live) = screen(base) * k + (tx, ty)
 */
export function computeRelativeOverlayTransform(
  base: ViewportState,
  live: ViewportState,
  stageW: number,
  stageH: number
): { tx: number; ty: number; k: number } {
  const k = base.scale > 0 ? live.scale / base.scale : 1;
  const halfW = stageW / 2;
  const halfH = stageH / 2;
  return {
    tx: halfW + live.x - (halfW + base.x) * k,
    ty: halfH + live.y - (halfH + base.y) * k,
    k,
  };
}

/**
 * Compute GPU-compositable dot-grid tile size and wrapped translate3d offset for an oversized
 * `inset: -padPx` grid layer. Guarantees full stage coverage at all scales [MIN_SCALE, MAX_SCALE]
 * (max tile step = 26 * 2.4 = 62.4px < 80px) with zero main-thread repaint during panning.
 */
export function computeGridLayerLayout(
  viewport: ViewportState,
  stageW: number,
  stageH: number,
  padPx = GRID_LAYER_PAD_PX
): { step: number; ox: number; oy: number } {
  const step = Math.max(16, 26 * viewport.scale);
  const gridX = stageW / 2 + viewport.x;
  const gridY = stageH / 2 + viewport.y;
  const ox = (((gridX + padPx) % step) + step) % step;
  const oy = (((gridY + padPx) % step) + step) % step;
  return { step, ox, oy };
}

/**
 * Snap settled viewport offsets to the physical device pixel grid relative to the stage's
 * `left: 50%; top: 50%` origin so resting text never lands on half-pixel boundaries (even on
 * odd-sized viewports or 1x / 1.25x Windows displays).
 */
export function snapViewportToDevicePixels(
  viewport: ViewportState,
  stageW: number,
  stageH: number,
  dpr = 1
): ViewportState {
  const safeDpr = dpr > 0 && Number.isFinite(dpr) ? dpr : 1;
  const halfW = stageW / 2;
  const halfH = stageH / 2;
  const x = Math.round((halfW + viewport.x) * safeDpr) / safeDpr - halfW;
  const y = Math.round((halfH + viewport.y) * safeDpr) / safeDpr - halfH;
  const scale =
    Math.abs(viewport.scale - 1) < 0.002 ? 1 : Number(viewport.scale.toFixed(4));
  return { x, y, scale };
}

/**
 * Format world transform string:
 * - Active motion (`gpuPromote=true`): 3D `translate3d(...) scale(...)` for 60/120fps GPU composite
 * - Resting state (`gpuPromote=false`): pure 2D `translate(...) [scale(...)]` so Chromium/WebKit
 *   release frozen-scale GPU textures and re-rasterize crisp vector glyphs at `scale * dpr`.
 */
export function formatWorldTransform(viewport: ViewportState, gpuPromote: boolean): string {
  if (gpuPromote) {
    return `translate3d(${viewport.x}px, ${viewport.y}px, 0) scale(${viewport.scale})`;
  }
  if (Math.abs(viewport.scale - 1) < 1e-4) {
    return `translate(${viewport.x}px, ${viewport.y}px)`;
  }
  return `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`;
}

/** Format dot-grid transform (3D during motion, 2D at rest to avoid overlap-promoting cards above it) */
export function formatGridTransform(ox: number, oy: number, gpuPromote: boolean): string {
  const sx = ox.toFixed(2);
  const sy = oy.toFixed(2);
  return gpuPromote ? `translate3d(${sx}px, ${sy}px, 0)` : `translate(${sx}px, ${sy}px)`;
}

export type ZoomLod = "detail" | "macro" | "stage" | "zone";

/** Disjoint hysteresis bands for 4-tier semantic zoom LOD (prevents flicker around thresholds) */
export const MACRO_ENTER_SCALE = 0.56;
export const MACRO_EXIT_SCALE = 0.62;
export const STAGE_ENTER_SCALE = 0.30;
export const STAGE_EXIT_SCALE = 0.36;
export const ZONE_ENTER_SCALE = 0.20;
export const ZONE_EXIT_SCALE = 0.25;

/** Target screen-space readability bounds for StageFrame headers in macro overview */
export const MACRO_FRAME_BASE_FONT_PX = 11;
export const MACRO_FRAME_TARGET_SCREEN_PX = 10.5;
export const MACRO_FRAME_MIN_SCALE = 1.2;
export const MACRO_FRAME_MAX_SCALE = 2.65;

export interface ResolveZoomLodOptions {
  /** True when the active layer has meaningful StageFrames (enables `stage` overview) */
  hasStages?: boolean;
  /** True when the active layer has 2-layer nested StageFrames (enables `zone` overview) */
  hasZones?: boolean;
  /** Lock out of `stage`/`zone` while editing a card or spotlighting a causal chain */
  locked?: boolean;
}

/**
 * Resolve 4-tier semantic zoom level-of-detail with strictly disjoint hysteresis bands:
 * - `detail` (>= 0.62): full prose, checklists, footer, all edges
 * - `macro` (0.36..0.56): card titles + optical dots, inverse-scaled StageFrame headers
 * - `stage` (0.25..0.30, requires `hasStages` & `!locked`): framed cards collapse into StageFrame posters
 * - `zone` (<= 0.20, requires `hasZones` & `!locked`): nested child stages collapse into outer zone posters
 */
export function resolveZoomLod(
  scale: number,
  prev: ZoomLod,
  opts?: ResolveZoomLodOptions
): ZoomLod {
  const allowStage = Boolean(opts?.hasStages) && !opts?.locked;
  const allowZone = allowStage && Boolean(opts?.hasZones);

  // Direct jump to detail if clearly above macro exit band
  if (scale >= MACRO_EXIT_SCALE) return "detail";

  if (allowZone) {
    if (prev === "zone") {
      if (scale < ZONE_EXIT_SCALE) return "zone";
      if (scale < STAGE_EXIT_SCALE) return "stage";
      return "macro";
    }
    if (scale <= ZONE_ENTER_SCALE) return "zone";
  }

  if (allowStage) {
    if (prev === "stage" || prev === "zone") {
      if (scale < STAGE_EXIT_SCALE) return "stage";
      return "macro";
    }
    if (scale <= STAGE_ENTER_SCALE) return "stage";
  }

  if (prev === "macro" || prev === "stage" || prev === "zone") {
    return scale >= MACRO_EXIT_SCALE ? "detail" : "macro";
  }
  return scale <= MACRO_ENTER_SCALE ? "macro" : "detail";
}

/**
 * Compute clamped inverse CSS scale for StageFrame headers in `macro` LOD so stage titles stay
 * ~12.5px readable even at 35% full-board zoom without overflowing into neighboring frames.
 */
export function computeMacroFrameTitleScale(viewportScale: number, maxScale = MACRO_FRAME_MAX_SCALE): number {
  const safeScale = Math.max(0.15, viewportScale);
  const raw = MACRO_FRAME_TARGET_SCREEN_PX / (MACRO_FRAME_BASE_FONT_PX * safeScale);
  const clamped = Math.max(MACRO_FRAME_MIN_SCALE, Math.min(maxScale, raw));
  return Number(clamped.toFixed(2));
}

/**
 * Compute inverse CSS scale for centered StageFrame posters in `stage`/`zone` LOD
 * so poster typography stays ~14-16px crisp across [0.16, 0.36] scales.
 */
export function computeStagePosterScale(viewportScale: number): number {
  const safeScale = Math.max(0.14, viewportScale);
  return Number(clamp(0.78 / safeScale, 2.2, 4.4).toFixed(2));
}

// Asymmetric silky camera glide curve: cubic-bezier(0.24, 0.04, 0.14, 1.0)
// Smooth low-jerk launch (~40ms ramp) into a long, weightless deceleration tail.
const GLIDE_X1 = 0.24;
const GLIDE_Y1 = 0.04;
const GLIDE_X2 = 0.14;
const GLIDE_Y2 = 1.0;

function sampleCubicBezier(u: number, p1: number, p2: number): number {
  const inv = 1 - u;
  return 3 * inv * inv * u * p1 + 3 * inv * u * u * p2 + u * u * u;
}

function sampleCubicBezierDerivative(u: number, p1: number, p2: number): number {
  const inv = 1 - u;
  return 3 * inv * inv * p1 + 6 * inv * u * (p2 - p1) + 3 * u * u * (1 - p2);
}

/** Exact cubic-bezier(0.24, 0.04, 0.14, 1.0) camera glide easing on [0, 1] */
export function easeCameraGlide(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  let u = t;
  for (let i = 0; i < 5; i += 1) {
    const err = sampleCubicBezier(u, GLIDE_X1, GLIDE_X2) - t;
    if (Math.abs(err) < 1e-6) break;
    const deriv = sampleCubicBezierDerivative(u, GLIDE_X1, GLIDE_X2);
    if (Math.abs(deriv) < 1e-6) break;
    u = clamp(u - err / deriv, 0, 1);
  }
  return clamp(sampleCubicBezier(u, GLIDE_Y1, GLIDE_Y2), 0, 1);
}

/**
 * Straight-line world-space focal trajectory + exponential log-scale interpolation:
 * prevents curved "drunk camera" arcs and uneven perceived zoom speed when panning & zooming together.
 */
export function interpolateCameraViewport(
  start: ViewportState,
  target: ViewportState,
  progress: number
): ViewportState {
  if (progress <= 0) return { x: start.x, y: start.y, scale: start.scale };
  if (progress >= 1) return { x: target.x, y: target.y, scale: target.scale };

  const s0 = Math.max(0.05, start.scale);
  const s1 = Math.max(0.05, target.scale);
  const scale = Math.abs(s1 - s0) < 1e-5 ? s0 : s0 * Math.pow(s1 / s0, progress);

  const startWorldX = -start.x / s0;
  const startWorldY = -start.y / s0;
  const targetWorldX = -target.x / s1;
  const targetWorldY = -target.y / s1;

  const wx = startWorldX + (targetWorldX - startWorldX) * progress;
  const wy = startWorldY + (targetWorldY - startWorldY) * progress;
  return {
    x: -wx * scale,
    y: -wy * scale,
    scale,
  };
}

/**
 * Distance- and zoom-aware camera glide duration in [260ms, 460ms]:
 * keeps nearby hops snappy while giving long cross-board / macro-to-detail flights room to glide smoothly.
 */
export function computeCameraGlideDuration(
  start: ViewportState,
  target: ViewportState,
  stageWidth = 1200,
  stageHeight = 800
): number {
  const s0 = Math.max(0.05, start.scale);
  const s1 = Math.max(0.05, target.scale);
  const avgScale = Math.sqrt(s0 * s1);
  const swx = -start.x / s0;
  const swy = -start.y / s0;
  const twx = -target.x / s1;
  const twy = -target.y / s1;
  const travelScreenPx = Math.hypot(twx - swx, twy - swy) * avgScale;
  const diag = Math.max(400, Math.hypot(stageWidth, stageHeight));
  const panEffort = Math.min(1.4, travelScreenPx / diag);
  const zoomEffort = Math.min(1.4, Math.abs(Math.log(s1 / s0)) / 0.85);
  const effort = Math.max(panEffort, zoomEffort) + 0.25 * Math.min(panEffort, zoomEffort);
  return Math.round(clamp(260 + effort * 165, 260, 460));
}

export interface AnimateViewportOptions {
  onSettled?: () => void;
}

export type SmoothPanToFn = (
  target: ViewportState,
  durationMs?: number,
  opts?: AnimateViewportOptions
) => void;

/** Keep current scale if already in a comfortable reading band; otherwise smoothly normalize to 100% */
export function resolveCardFocusScale(currentScale: number): number {
  return currentScale >= 0.78 && currentScale <= 1.35 ? currentScale : 1;
}
