import type { FitViewportInsets, ViewportSafeInsets } from "../domain/index.js";

export function getLiveStageSize(stageRef: React.RefObject<HTMLDivElement | null>): {
  w: number;
  h: number;
} {
  const rect = stageRef.current?.getBoundingClientRect();
  return {
    w: rect && rect.width > 0 ? rect.width : window.visualViewport?.width ?? window.innerWidth,
    h: rect && rect.height > 0 ? rect.height : window.visualViewport?.height ?? window.innerHeight,
  };
}

export interface MeasureFitSafeInsetsOptions {
  /** Reserve vertical clearance for the top spotlight pill before it mounts on the entering tick */
  reserveSpotlightPill?: boolean;
}

const SPOTLIGHT_PILL_CLEARANCE_PX = 42;
const DESKTOP_EXEC_PANEL_MIN_STAGE_W = 900;

function measureRightOverlayInset(stageRect: DOMRect, sidePad: number, gapPx: number): number {
  if (stageRect.width < DESKTOP_EXEC_PANEL_MIN_STAGE_W) return sidePad;
  const panelEl = document.querySelector<HTMLElement>('[data-testid="execution-panel"]');
  if (!panelEl) return sidePad;
  const r = panelEl.getBoundingClientRect();
  if (r.width <= 0 || r.left >= stageRect.right) return sidePad;
  const rightOcc = Math.max(0, stageRect.right - r.left);
  const candidate = Math.round(Math.max(sidePad, rightOcc + gapPx));
  // Guard against ultra-narrow split windows where a fixed panel would collapse available width
  if (stageRect.width - sidePad - candidate < 240) return sidePad;
  return candidate;
}

export function measureFitSafeInsets(
  stageEl: HTMLDivElement | null,
  hasMasthead: boolean,
  opts?: MeasureFitSafeInsetsOptions
): FitViewportInsets {
  const stageRect = stageEl?.getBoundingClientRect();
  const stageW = stageRect && stageRect.width > 0 ? stageRect.width : window.innerWidth;
  const isNarrow = stageW <= 767;
  const sidePad = isNarrow ? 16 : Math.round(Math.min(56, Math.max(28, stageW * 0.04)));

  if (!stageRect || stageRect.height <= 0) {
    const baseTop = isNarrow ? (hasMasthead ? 124 : 62) : hasMasthead ? 168 : 84;
    return {
      top: opts?.reserveSpotlightPill ? Math.max(baseTop, isNarrow ? 108 : 116) : baseTop,
      bottom: isNarrow ? 66 : 122,
      left: sidePad,
      right: sidePad,
    };
  }

  let topBarOcc = 0;
  for (const sel of [".df-top-left", ".df-top-right", '[data-testid="mobile-header"]']) {
    const el = document.querySelector<HTMLElement>(sel);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    if (r.height > 0 && r.bottom > stageRect.top) {
      topBarOcc = Math.max(topBarOcc, r.bottom - stageRect.top);
    }
  }

  let topOcc = topBarOcc;
  let hasMountedSpotlightPill = false;
  for (const sel of [".df-focal-header-wrap", ".df-spotlight-pill"]) {
    const el = document.querySelector<HTMLElement>(sel);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    if (r.height > 0 && r.bottom > stageRect.top) {
      if (sel === ".df-spotlight-pill") hasMountedSpotlightPill = true;
      topOcc = Math.max(topOcc, r.bottom - stageRect.top);
    }
  }
  if (opts?.reserveSpotlightPill && !hasMountedSpotlightPill) {
    topOcc = Math.max(topOcc, (topBarOcc > 0 ? topBarOcc : 50) + SPOTLIGHT_PILL_CLEARANCE_PX);
  }

  let bottomOcc = 0;
  for (const sel of [
    ".df-dock-wrap",
    '[data-testid="canvas-viewport-hud"]',
    '[data-testid="mobile-selection-bar"]',
    '[data-testid="mobile-canvas-fab"]',
    '[data-testid="mobile-canvas-zoom-btn"]',
  ]) {
    const el = document.querySelector<HTMLElement>(sel);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    if (r.height > 0 && r.top < stageRect.bottom) {
      bottomOcc = Math.max(bottomOcc, stageRect.bottom - r.top);
    }
  }

  const vPad = isNarrow ? 14 : 24;
  return {
    top: Math.round(Math.max(topOcc + vPad, isNarrow ? 56 : 72)),
    bottom: Math.round(Math.max(bottomOcc + vPad, isNarrow ? 56 : 78)),
    left: sidePad,
    right: measureRightOverlayInset(stageRect, sidePad, 24),
  };
}

export function measureSafeViewportInsets(stageEl: HTMLDivElement | null): ViewportSafeInsets {
  const stageRect = stageEl?.getBoundingClientRect();
  const stageW = stageRect && stageRect.width > 0 ? stageRect.width : window.innerWidth;
  const sidePad = Math.round(Math.min(48, Math.max(24, stageW * 0.04)));
  if (!stageRect || stageRect.height <= 0) {
    return { top: 96, bottom: 96, left: sidePad, right: sidePad };
  }

  let topOcc = 0;
  for (const sel of [
    ".df-top-left",
    ".df-top-right",
    '[data-testid="mobile-header"]',
    ".df-focal-header-wrap",
    ".df-spotlight-pill",
  ]) {
    const el = document.querySelector<HTMLElement>(sel);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    if (r.height > 0 && r.bottom > stageRect.top) {
      topOcc = Math.max(topOcc, r.bottom - stageRect.top);
    }
  }

  let bottomOcc = 0;
  for (const sel of [".df-dock-wrap", '[data-testid="mobile-selection-bar"]']) {
    const el = document.querySelector<HTMLElement>(sel);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    if (r.height > 0 && r.top < stageRect.bottom) {
      bottomOcc = Math.max(bottomOcc, stageRect.bottom - r.top);
    }
  }

  const actionBarEl = document.querySelector<HTMLElement>('[data-testid="node-action-bar"]');
  const actionBarReserve =
    actionBarEl && actionBarEl.offsetHeight > 0 ? actionBarEl.offsetHeight + 16 : 52;

  return {
    top: Math.round(topOcc + actionBarReserve),
    bottom: Math.round(bottomOcc + 24),
    left: sidePad,
    right: measureRightOverlayInset(stageRect, sidePad, 24),
  };
}
