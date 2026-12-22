import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { CardNode, StageFrame, ViewportState } from "../../shared/types.js";
import {
  computeBackdropContentBounds,
  computeOffscreenEdgeGlow,
  computeSpotlightAperture,
  resolveCardBox,
  type BackdropIntent,
  type CardBoxSize,
  type SpotlightWorldTarget,
} from "../domain/index.js";
import {
  drawDotGridCanvas,
  type BackdropTheme,
} from "./canvasBackdrop.js";

export interface UseCanvasBackdropParams {
  stageRef: React.RefObject<HTMLDivElement | null>;
  viewportRef: React.MutableRefObject<ViewportState>;
  stageSize: { w: number; h: number };
  theme: BackdropTheme;
  isSubCanvas: boolean;
  isMobile: boolean;
  intent: BackdropIntent;
  nodes: CardNode[];
  frames: StageFrame[];
  hiddenNodeIds?: ReadonlySet<string>;
  measuredSizes?: ReadonlyMap<string, CardBoxSize>;
  spotlightNodeId?: string | null;
  spotlightChain?: { nodeIds: Set<string>; edgeIds: Set<string> } | null;
}

export interface CanvasBackdropController {
  backdropCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  offscreenGlowRef: React.RefObject<HTMLDivElement | null>;
  ambientRef: React.RefObject<HTMLDivElement | null>;
  drawLiveViewport: (vp: ViewportState, isMoving: boolean) => void;
}

/**
 * GPU-composited neutral canvas backdrop controller:
 * - Kinetic breathing opacity, offscreen directional glow, and spotlight aperture tracking run
 *   directly on DOM refs during live camera frames (0 React re-renders mid-glide)
 * - Transparent dot-grid `<canvas>` redraws only the batched grid points on live frames, with
 *   0 idle rAF loops.
 */
export function useCanvasBackdrop({
  stageRef,
  viewportRef,
  stageSize,
  theme,
  isSubCanvas,
  isMobile,
  intent,
  nodes,
  frames,
  hiddenNodeIds,
  measuredSizes,
  spotlightNodeId = null,
  spotlightChain = null,
}: UseCanvasBackdropParams): CanvasBackdropController {
  const backdropCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenGlowRef = useRef<HTMLDivElement | null>(null);
  const ambientRef = useRef<HTMLDivElement | null>(null);

  const contentBounds = useMemo(
    () => computeBackdropContentBounds(nodes, frames, measuredSizes, hiddenNodeIds),
    [frames, hiddenNodeIds, measuredSizes, nodes]
  );

  const spotlightTarget = useMemo<SpotlightWorldTarget | null>(() => {
    if (!spotlightNodeId || !spotlightChain) return null;
    const anchor = nodes.find((n) => n.id === spotlightNodeId);
    if (!anchor) return null;
    const anchorBox = resolveCardBox(anchor, measuredSizes);
    const litNodes = nodes.filter(
      (n) => spotlightChain.nodeIds.has(n.id) && !hiddenNodeIds?.has(n.id)
    );
    const litBounds = computeBackdropContentBounds(litNodes, [], measuredSizes);
    return {
      anchorCx: anchor.x + anchorBox.w / 2,
      anchorCy: anchor.y + anchorBox.h / 2,
      anchorW: anchorBox.w,
      anchorH: anchorBox.h,
      chainBounds: litBounds.hasContent
        ? {
            minX: litBounds.minX,
            maxX: litBounds.maxX,
            minY: litBounds.minY,
            maxY: litBounds.maxY,
          }
        : null,
    };
  }, [hiddenNodeIds, measuredSizes, nodes, spotlightChain, spotlightNodeId]);

  const stageSizeRef = useRef(stageSize);
  stageSizeRef.current = stageSize;
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const isSubRef = useRef(isSubCanvas);
  isSubRef.current = isSubCanvas;
  const isMobileRef = useRef(isMobile);
  isMobileRef.current = isMobile;
  const contentBoundsRef = useRef(contentBounds);
  contentBoundsRef.current = contentBounds;
  const spotlightTargetRef = useRef(spotlightTarget);
  spotlightTargetRef.current = spotlightTarget;

  const idleTimerRef = useRef<number>(0);
  const lastOffscreenRef = useRef<boolean | null>(null);
  const lastGridKeyRef = useRef<string>("");
  const lastApertureKeyRef = useRef<string>("");
  const isAwakeRef = useRef<boolean>(false);

  const applyBackdropFrame = useCallback(
    (vp: ViewportState) => {
      const { w, h } = stageSizeRef.current;
      if (w <= 0 || h <= 0) return;

      const bounds = contentBoundsRef.current;

      // 1. HiDPI batched dot grid + world origin crosshair (skip redraw on identical params)
      const canvas = backdropCanvasRef.current;
      if (canvas) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const gridKey = `${w}:${h}:${dpr}:${themeRef.current}:${isSubRef.current ? 1 : 0}:${isMobileRef.current ? 1 : 0}:${vp.scale.toFixed(4)}:${vp.x.toFixed(1)}:${vp.y.toFixed(1)}`;
        if (gridKey !== lastGridKeyRef.current) {
          lastGridKeyRef.current = gridKey;
          drawDotGridCanvas(canvas, {
            viewport: vp,
            stageW: w,
            stageH: h,
            theme: themeRef.current,
            isSubCanvas: isSubRef.current,
            isMobile: isMobileRef.current,
          });
        }
      }

      // 2. Directional offscreen content edge glow (GPU opacity + transform)
      const glow = computeOffscreenEdgeGlow(bounds, vp, w, h);
      const glowEl = offscreenGlowRef.current;
      if (glowEl) {
        if (glow.visible) {
          glowEl.style.opacity = glow.intensity.toFixed(2);
          glowEl.style.transform = `translate3d(${(glow.x - 160).toFixed(1)}px, ${(glow.y - 160).toFixed(1)}px, 0)`;
        } else {
          glowEl.style.opacity = "0";
        }
      }
      if (lastOffscreenRef.current !== glow.visible) {
        lastOffscreenRef.current = glow.visible;
        if (stageRef.current) {
          stageRef.current.dataset.backdropOffscreen = glow.visible ? "true" : "false";
        }
      }

      // 3. Dynamic causal spotlight aperture locked to the focal anchor card (0 React renders)
      const ambientEl = ambientRef.current;
      if (ambientEl) {
        const aperture = computeSpotlightAperture(spotlightTargetRef.current, vp, w, h);
        if (aperture.active) {
          const sx = Math.round(aperture.x);
          const sy = Math.round(aperture.y);
          const rx = Math.round(aperture.rx);
          const ry = Math.round(aperture.ry);
          const apertureKey = `${sx}:${sy}:${rx}:${ry}`;
          if (apertureKey !== lastApertureKeyRef.current) {
            lastApertureKeyRef.current = apertureKey;
            ambientEl.style.setProperty("--spotlight-x", `${sx}px`);
            ambientEl.style.setProperty("--spotlight-y", `${sy}px`);
            ambientEl.style.setProperty("--spotlight-rx", `${rx}px`);
            ambientEl.style.setProperty("--spotlight-ry", `${ry}px`);
          }
        } else if (lastApertureKeyRef.current !== "") {
          lastApertureKeyRef.current = "";
          ambientEl.style.removeProperty("--spotlight-x");
          ambientEl.style.removeProperty("--spotlight-y");
          ambientEl.style.removeProperty("--spotlight-rx");
          ambientEl.style.removeProperty("--spotlight-ry");
        }
      }
    },
    [stageRef]
  );

  const setGridAwake = useCallback(
    (awake: boolean) => {
      if (isAwakeRef.current === awake) return;
      isAwakeRef.current = awake;
      stageRef.current?.classList.toggle("is-grid-awake", awake);
    },
    [stageRef]
  );

  const drawLiveViewport = useCallback(
    (vp: ViewportState, isMoving: boolean) => {
      if (isMoving) {
        if (idleTimerRef.current) {
          window.clearTimeout(idleTimerRef.current);
          idleTimerRef.current = 0;
        }
        setGridAwake(true);
      } else if (isAwakeRef.current && !idleTimerRef.current) {
        idleTimerRef.current = window.setTimeout(() => {
          idleTimerRef.current = 0;
          setGridAwake(false);
        }, 360);
      }
      applyBackdropFrame(vp);
    },
    [applyBackdropFrame, setGridAwake]
  );

  // Repaint on structural, size, theme, spotlight target, or intent changes
  useLayoutEffect(() => {
    if (stageRef.current) {
      stageRef.current.dataset.backdropIntent = intent;
    }
    applyBackdropFrame(viewportRef.current);
  }, [
    applyBackdropFrame,
    contentBounds.cx,
    contentBounds.cy,
    contentBounds.hasContent,
    contentBounds.maxX,
    contentBounds.maxY,
    contentBounds.minX,
    contentBounds.minY,
    intent,
    isMobile,
    isSubCanvas,
    spotlightTarget?.anchorCx,
    spotlightTarget?.anchorCy,
    spotlightTarget?.anchorH,
    spotlightTarget?.anchorW,
    spotlightTarget?.chainBounds?.maxX,
    spotlightTarget?.chainBounds?.maxY,
    spotlightTarget?.chainBounds?.minX,
    spotlightTarget?.chainBounds?.minY,
    stageRef,
    stageSize.h,
    stageSize.w,
    theme,
    viewportRef,
  ]);

  useEffect(() => {
    const stageEl = stageRef.current;
    return () => {
      if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
      stageEl?.classList.remove("is-grid-awake");
    };
  }, [stageRef]);

  return { backdropCanvasRef, offscreenGlowRef, ambientRef, drawLiveViewport };
}
