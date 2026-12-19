import type { ViewportState } from "../../shared/types.js";
import {
  clamp,
  computeMacroFrameTitleScale,
  computeRelativeOverlayTransform,
  computeStagePosterScale,
  resolveZoomLod,
  type Point,
  type ResolveZoomLodOptions,
  type ZoomLod,
} from "../domain/geometry.js";
import { resolveSingleBarLayout, type SingleBarAnchor } from "./canvasGeometry.js";

export interface LodDomState {
  zoomLod: ZoomLod;
  lastMacroFrameScale: number;
  lastPosterScale: number;
}

export function syncStageLodDom(
  stageEl: HTMLDivElement | null,
  scale: number,
  state: LodDomState,
  lodFlags?: ResolveZoomLodOptions,
  onZoomLodChange?: (lod: ZoomLod) => void
): void {
  const nextLod = resolveZoomLod(scale, state.zoomLod, lodFlags);
  if (nextLod !== state.zoomLod || stageEl?.dataset.zoomLod !== nextLod) {
    const changed = nextLod !== state.zoomLod;
    state.zoomLod = nextLod;
    if (stageEl) stageEl.dataset.zoomLod = nextLod;
    if (changed) onZoomLodChange?.(nextLod);
  }
  if (!stageEl) return;
  if (nextLod === "macro" || nextLod === "stage") {
    const fs = computeMacroFrameTitleScale(scale, nextLod === "stage" ? 2.75 : undefined);
    if (Math.abs(fs - state.lastMacroFrameScale) >= 0.03) {
      state.lastMacroFrameScale = fs;
      stageEl.style.setProperty("--macro-frame-scale", fs.toFixed(2));
    }
  } else if (state.lastMacroFrameScale !== 0) {
    state.lastMacroFrameScale = 0;
    stageEl.style.removeProperty("--macro-frame-scale");
  }
  if (nextLod === "stage" || nextLod === "zone") {
    const ps = computeStagePosterScale(scale);
    if (Math.abs(ps - state.lastPosterScale) >= 0.04) {
      state.lastPosterScale = ps;
      stageEl.style.setProperty("--stage-poster-scale", ps.toFixed(2));
    }
  } else if (state.lastPosterScale !== 0) {
    state.lastPosterScale = 0;
    stageEl.style.removeProperty("--stage-poster-scale");
  }
}

export function applyFloatingBarsDom(params: {
  live: ViewportState;
  base: ViewportState;
  stageSize: { w: number; h: number };
  multiBarEl: HTMLDivElement | null;
  multiBarPos: Point | null;
  singleBarEl: HTMLDivElement | null;
  singleBarAnchor: SingleBarAnchor | null;
  singleBarSize: { w: number; h: number };
}): void {
  const { live, base, stageSize, multiBarEl, multiBarPos, singleBarEl, singleBarAnchor, singleBarSize } = params;
  const { w, h } = stageSize;
  const isAtBase = live.x === base.x && live.y === base.y && live.scale === base.scale;
  if (isAtBase) {
    if (multiBarEl && multiBarPos) {
      multiBarEl.style.left = `${multiBarPos.x}px`;
      multiBarEl.style.top = `${multiBarPos.y}px`;
    }
    if (singleBarEl && singleBarAnchor) {
      const lay = resolveSingleBarLayout(singleBarAnchor, singleBarSize, { w, h });
      singleBarEl.style.left = `${lay.x}px`;
      singleBarEl.style.top = `${lay.y}px`;
      singleBarEl.style.visibility = lay.visible ? "visible" : "hidden";
      singleBarEl.style.pointerEvents = lay.visible ? "auto" : "none";
      singleBarEl.dataset.placement = lay.placement;
    }
    return;
  }
  const { tx, ty, k } = computeRelativeOverlayTransform(base, live, w, h);
  if (multiBarEl && multiBarPos) {
    const halfPad = Math.min(175, w / 2);
    const nx = clamp(multiBarPos.x * k + tx, halfPad, Math.max(halfPad, w - halfPad));
    const ny = clamp(multiBarPos.y * k + ty, 78, Math.max(78, h - 110));
    multiBarEl.style.left = `${nx}px`;
    multiBarEl.style.top = `${ny}px`;
  }
  if (singleBarEl && singleBarAnchor) {
    const lay = resolveSingleBarLayout(
      {
        cx: singleBarAnchor.cx * k + tx,
        left: singleBarAnchor.left * k + tx,
        right: singleBarAnchor.right * k + tx,
        top: singleBarAnchor.top * k + ty,
        bottom: singleBarAnchor.bottom * k + ty,
      },
      singleBarSize,
      { w, h }
    );
    singleBarEl.style.left = `${lay.x}px`;
    singleBarEl.style.top = `${lay.y}px`;
    singleBarEl.style.visibility = lay.visible ? "visible" : "hidden";
    singleBarEl.style.pointerEvents = lay.visible ? "auto" : "none";
    singleBarEl.dataset.placement = lay.placement;
  }
}

export function applyOverlayAffineDom(
  edgeSvgEl: SVGSVGElement | null,
  edgeOverlayEl: HTMLDivElement | null,
  live: ViewportState,
  base: ViewportState,
  stageSize: { w: number; h: number },
  gpuPromote: boolean
): void {
  const isAtBase = live.x === base.x && live.y === base.y && live.scale === base.scale;
  if (isAtBase) {
    if (edgeSvgEl) edgeSvgEl.style.transform = "";
    if (edgeOverlayEl) edgeOverlayEl.style.transform = "";
    return;
  }
  const { tx, ty, k } = computeRelativeOverlayTransform(base, live, stageSize.w, stageSize.h);
  const overlayTransform = gpuPromote
    ? `translate3d(${tx}px, ${ty}px, 0) scale(${k})`
    : `translate(${tx}px, ${ty}px) scale(${k})`;
  if (edgeSvgEl) edgeSvgEl.style.transform = overlayTransform;
  if (edgeOverlayEl) edgeOverlayEl.style.transform = overlayTransform;
}
