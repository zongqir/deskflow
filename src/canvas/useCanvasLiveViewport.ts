import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ViewportState } from "../../shared/types.js";
import {
  clamp, computeCameraGlideDuration, computeMacroFrameTitleScale, computeRelativeOverlayTransform,
  computeStagePosterScale, easeCameraGlide, formatWorldTransform, interpolateCameraViewport,
  resolveZoomLod, snapViewportToDevicePixels, type AnimateViewportOptions, type Point,
  type ResolveZoomLodOptions, type SmoothPanToFn, type ZoomLod,
} from "../domain/geometry.js";
import { DEFAULT_SINGLE_BAR_SIZE, resolveSingleBarLayout, type SingleBarAnchor } from "./canvasGeometry.js";
import { shouldRebaseViewportForCulling, VIEWPORT_PAN_REBASE_PX } from "./viewportCulling.js";

export interface UseCanvasLiveViewportParams {
  stageRef: React.RefObject<HTMLDivElement | null>;
  viewport: ViewportState;
  viewportRef: React.MutableRefObject<ViewportState>;
  zoomPctRef?: React.RefObject<HTMLSpanElement | null>;
  /** Enable pan-distance rebase commits only when viewport culling is active (>140 nodes) */
  cullingActive?: boolean;
  lodFlagsRef?: React.MutableRefObject<ResolveZoomLodOptions>;
  onZoomLodChange?: (lod: ZoomLod) => void;
  onCommitViewport: (next: ViewportState) => void;
  onLiveViewportFrameRef?: React.MutableRefObject<((vp: ViewportState, isMoving: boolean) => void) | null>;
}

export interface ApplyLiveViewportOptions {
  /** Re-commit React viewport if |ln(live.scale / base.scale)| crosses this threshold (default 0.38) */
  rebaseLogThreshold?: number;
}

export interface CanvasLiveViewportController {
  stageSize: { w: number; h: number };
  nodesWorldRef: React.RefObject<HTMLDivElement | null>;
  framesWorldRef: React.RefObject<HTMLDivElement | null>;
  edgeSvgRef: React.RefObject<SVGSVGElement | null>;
  edgeOverlayRef: React.RefObject<HTMLDivElement | null>;
  multiBarRef: React.RefObject<HTMLDivElement | null>;
  multiBarPosRef: React.MutableRefObject<Point | null>;
  singleBarRef: React.RefObject<HTMLDivElement | null>;
  singleBarAnchorRef: React.MutableRefObject<SingleBarAnchor | null>;
  singleBarSizeRef: React.MutableRefObject<{ w: number; h: number }>;
  externalVersionRef: React.MutableRefObject<number>;
  applyLiveViewport: (next: ViewportState, opts?: ApplyLiveViewportOptions) => void;
  commitViewport: (next?: ViewportState) => void;
  animateViewportTo: SmoothPanToFn;
  syncFloatingBars: (singleAnchor: SingleBarAnchor | null, multiPos: Point | null) => void;
  notifyGestureTakeover: () => void;
}

/**
 * GPU-composited transient camera pipeline with crisp resting text re-rasterization:
 * - Active gesture & wheel glide frames promote layers via `.is-viewport-moving` (`will-change: transform`)
 *   and mutate 3D DOM transforms directly via refs (0 React renders mid-glide)
 * - Screen-space SVG edges & overlays ride the exact affine delta transform in lockstep with cards
 * - On settle, releases `.is-viewport-moving`, snaps offsets to the physical device-pixel grid, and
 *   switches to 2D `translate() scale()` so Blink/WebKit re-rasterize crisp vector text at `scale * DPR`
 */
export function useCanvasLiveViewport({
  stageRef,
  viewport,
  viewportRef,
  zoomPctRef,
  cullingActive = false,
  lodFlagsRef,
  onZoomLodChange,
  onCommitViewport,
  onLiveViewportFrameRef,
}: UseCanvasLiveViewportParams): CanvasLiveViewportController {
  const [stageSize, setStageSize] = useState(() => ({
    w:
      typeof window !== "undefined"
        ? Math.round(window.visualViewport?.width ?? window.innerWidth)
        : 1200,
    h:
      typeof window !== "undefined"
        ? Math.round(window.visualViewport?.height ?? window.innerHeight)
        : 760,
  }));

  const nodesWorldRef = useRef<HTMLDivElement | null>(null);
  const framesWorldRef = useRef<HTMLDivElement | null>(null);
  const edgeSvgRef = useRef<SVGSVGElement | null>(null);
  const edgeOverlayRef = useRef<HTMLDivElement | null>(null);
  const multiBarRef = useRef<HTMLDivElement | null>(null);
  const multiBarPosRef = useRef<Point | null>(null);
  const singleBarRef = useRef<HTMLDivElement | null>(null);
  const singleBarAnchorRef = useRef<SingleBarAnchor | null>(null);
  const singleBarSizeRef = useRef<{ w: number; h: number }>({ ...DEFAULT_SINGLE_BAR_SIZE });

  const baseViewportRef = useRef<ViewportState>(viewport);
  const lastPropRef = useRef<ViewportState>(viewport);
  const lastSelfCommitRef = useRef<ViewportState | null>(null);
  const isLiveDirtyRef = useRef(false);
  const isMovingClassRef = useRef(false);
  const isCameraGlidingRef = useRef(false);
  const externalVersionRef = useRef(0);
  const lastZoomPctRef = useRef(Math.round(viewport.scale * 100));
  const zoomLodRef = useRef<ZoomLod>(resolveZoomLod(viewport.scale, "detail", lodFlagsRef?.current));
  const lastMacroFrameScaleRef = useRef<number>(0);
  const lastPosterScaleRef = useRef<number>(0);
  const onZoomLodChangeRef = useRef(onZoomLodChange);
  onZoomLodChangeRef.current = onZoomLodChange;
  const panAnimRef = useRef<{ rafId: number; version: number; active: boolean }>({
    rafId: 0,
    version: 0,
    active: false,
  });

  const setStageMoving = useCallback(
    (moving: boolean) => {
      if (isMovingClassRef.current === moving) return;
      isMovingClassRef.current = moving;
      stageRef.current?.classList.toggle("is-viewport-moving", moving);
    },
    [stageRef]
  );

  const setCameraGliding = useCallback(
    (gliding: boolean) => {
      if (isCameraGlidingRef.current === gliding) return;
      isCameraGlidingRef.current = gliding;
      stageRef.current?.classList.toggle("is-camera-gliding", gliding);
    },
    [stageRef]
  );

  const cancelPanAnim = useCallback(() => {
    const anim = panAnimRef.current;
    if (anim.rafId) {
      window.cancelAnimationFrame(anim.rafId);
      anim.rafId = 0;
    }
    anim.active = false;
    setCameraGliding(false);
  }, [setCameraGliding]);

  const stageSizeRef = useRef(stageSize);
  stageSizeRef.current = stageSize;

  useEffect(() => {
    const el = stageRef.current;
    return () => {
      cancelPanAnim();
      isMovingClassRef.current = false;
      isCameraGlidingRef.current = false;
      el?.classList.remove("is-viewport-moving", "is-camera-gliding");
    };
  }, [cancelPanAnim, stageRef]);

  const syncLodDom = useCallback(
    (scale: number) => {
      const stageEl = stageRef.current;
      const nextLod = resolveZoomLod(scale, zoomLodRef.current, lodFlagsRef?.current);
      if (nextLod !== zoomLodRef.current || stageEl?.dataset.zoomLod !== nextLod) {
        const changed = nextLod !== zoomLodRef.current;
        zoomLodRef.current = nextLod;
        if (stageEl) stageEl.dataset.zoomLod = nextLod;
        if (changed) onZoomLodChangeRef.current?.(nextLod);
      }
      if (!stageEl) return;
      if (nextLod === "macro" || nextLod === "stage") {
        const fs = computeMacroFrameTitleScale(scale, nextLod === "stage" ? 2.75 : undefined);
        if (Math.abs(fs - lastMacroFrameScaleRef.current) >= 0.03) {
          lastMacroFrameScaleRef.current = fs;
          stageEl.style.setProperty("--macro-frame-scale", fs.toFixed(2));
        }
      } else if (lastMacroFrameScaleRef.current !== 0) {
        lastMacroFrameScaleRef.current = 0;
        stageEl.style.removeProperty("--macro-frame-scale");
      }
      if (nextLod === "stage" || nextLod === "zone") {
        const ps = computeStagePosterScale(scale);
        if (Math.abs(ps - lastPosterScaleRef.current) >= 0.04) {
          lastPosterScaleRef.current = ps;
          stageEl.style.setProperty("--stage-poster-scale", ps.toFixed(2));
        }
      } else if (lastPosterScaleRef.current !== 0) {
        lastPosterScaleRef.current = 0;
        stageEl.style.removeProperty("--stage-poster-scale");
      }
    },
    [lodFlagsRef, stageRef]
  );

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    syncLodDom(viewportRef.current.scale);
    const sync = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) setStageSize({ w: r.width, h: r.height });
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [stageRef, syncLodDom, viewportRef]);

  const applyFloatingBars = useCallback(
    (live: ViewportState, base: ViewportState) => {
      if (isCameraGlidingRef.current) return;
      const { w, h } = stageSizeRef.current;
      const isAtBase =
        live.x === base.x && live.y === base.y && live.scale === base.scale;
      if (isAtBase) {
        if (multiBarRef.current && multiBarPosRef.current) {
          multiBarRef.current.style.left = `${multiBarPosRef.current.x}px`;
          multiBarRef.current.style.top = `${multiBarPosRef.current.y}px`;
        }
        if (singleBarRef.current && singleBarAnchorRef.current) {
          const lay = resolveSingleBarLayout(
            singleBarAnchorRef.current,
            singleBarSizeRef.current,
            { w, h }
          );
          singleBarRef.current.style.left = `${lay.x}px`;
          singleBarRef.current.style.top = `${lay.y}px`;
          singleBarRef.current.style.visibility = lay.visible ? "visible" : "hidden";
          singleBarRef.current.style.pointerEvents = lay.visible ? "auto" : "none";
          singleBarRef.current.dataset.placement = lay.placement;
        }
        return;
      }
      const { tx, ty, k } = computeRelativeOverlayTransform(base, live, w, h);
      if (multiBarRef.current && multiBarPosRef.current) {
        const halfPad = Math.min(175, w / 2);
        const nx = clamp(
          multiBarPosRef.current.x * k + tx,
          halfPad,
          Math.max(halfPad, w - halfPad)
        );
        const ny = clamp(
          multiBarPosRef.current.y * k + ty,
          78,
          Math.max(78, h - 110)
        );
        multiBarRef.current.style.left = `${nx}px`;
        multiBarRef.current.style.top = `${ny}px`;
      }
      if (singleBarRef.current && singleBarAnchorRef.current) {
        const a = singleBarAnchorRef.current;
        const lay = resolveSingleBarLayout(
          {
            cx: a.cx * k + tx,
            left: a.left * k + tx,
            right: a.right * k + tx,
            top: a.top * k + ty,
            bottom: a.bottom * k + ty,
          },
          singleBarSizeRef.current,
          { w, h }
        );
        singleBarRef.current.style.left = `${lay.x}px`;
        singleBarRef.current.style.top = `${lay.y}px`;
        singleBarRef.current.style.visibility = lay.visible ? "visible" : "hidden";
        singleBarRef.current.style.pointerEvents = lay.visible ? "auto" : "none";
        singleBarRef.current.dataset.placement = lay.placement;
      }
    },
    []
  );

  const applyDom = useCallback(
    (live: ViewportState, base: ViewportState, gpuPromote: boolean, syncBars = true) => {
      const worldTransform = formatWorldTransform(live, gpuPromote);
      if (nodesWorldRef.current) {
        nodesWorldRef.current.style.transform = worldTransform;
      }
      if (framesWorldRef.current) {
        framesWorldRef.current.style.transform = worldTransform;
      }

      const { w, h } = stageSizeRef.current;
      const isAtBase =
        live.x === base.x && live.y === base.y && live.scale === base.scale;

      if (isAtBase) {
        if (edgeSvgRef.current) edgeSvgRef.current.style.transform = "";
        if (edgeOverlayRef.current) edgeOverlayRef.current.style.transform = "";
      } else {
        const { tx, ty, k } = computeRelativeOverlayTransform(base, live, w, h);
        const overlayTransform = gpuPromote
          ? `translate3d(${tx}px, ${ty}px, 0) scale(${k})`
          : `translate(${tx}px, ${ty}px) scale(${k})`;
        if (edgeSvgRef.current) edgeSvgRef.current.style.transform = overlayTransform;
        if (edgeOverlayRef.current) edgeOverlayRef.current.style.transform = overlayTransform;
      }
      if (syncBars) {
        applyFloatingBars(live, base);
      }

      onLiveViewportFrameRef?.current?.(live, gpuPromote);

      const pctEl = zoomPctRef?.current;
      if (pctEl) {
        const pct = Math.round(live.scale * 100);
        if (pct !== lastZoomPctRef.current) {
          lastZoomPctRef.current = pct;
          pctEl.textContent = `${pct}%`;
        }
      }

      syncLodDom(live.scale);
    },
    [applyFloatingBars, onLiveViewportFrameRef, syncLodDom, zoomPctRef]
  );

  const syncFloatingBars = useCallback(
    (singleAnchor: SingleBarAnchor | null, multiPos: Point | null) => {
      singleBarAnchorRef.current = singleAnchor;
      multiBarPosRef.current = multiPos;
      applyFloatingBars(viewportRef.current, baseViewportRef.current);
    },
    [applyFloatingBars, viewportRef]
  );

  const commitViewport = useCallback(
    (next?: ViewportState) => {
      cancelPanAnim();
      if (!next && !isLiveDirtyRef.current) {
        setStageMoving(false);
        return;
      }
      const raw = next ?? viewportRef.current;
      const { w, h } = stageSizeRef.current;
      const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
      const target = snapViewportToDevicePixels(raw, w, h, dpr);
      viewportRef.current = target;
      lastSelfCommitRef.current = target;
      isLiveDirtyRef.current = false;
      setStageMoving(false);
      applyDom(target, baseViewportRef.current, false);
      onCommitViewport(target);
    },
    [applyDom, cancelPanAnim, onCommitViewport, setStageMoving, viewportRef]
  );

  const applyLiveInternal = useCallback(
    (next: ViewportState, opts?: ApplyLiveViewportOptions) => {
      viewportRef.current = next;
      isLiveDirtyRef.current = true;
      setStageMoving(true);
      const base = baseViewportRef.current;
      const prevLod = zoomLodRef.current;
      applyDom(next, base, true);
      const shouldLodRebase = zoomLodRef.current !== prevLod;

      const threshold = opts?.rebaseLogThreshold ?? 0.38;
      const shouldZoomRebase =
        threshold > 0 &&
        base.scale > 0 &&
        next.scale > 0 &&
        Math.abs(Math.log(next.scale / base.scale)) >= threshold;
      const shouldPanRebase =
        threshold > 0 &&
        cullingActive &&
        shouldRebaseViewportForCulling(next, base, VIEWPORT_PAN_REBASE_PX);
      if (shouldZoomRebase || shouldLodRebase || shouldPanRebase) {
        lastSelfCommitRef.current = next;
        isLiveDirtyRef.current = false;
        onCommitViewport(next);
      }
    },
    [applyDom, cullingActive, onCommitViewport, setStageMoving, viewportRef]
  );

  const applyLiveViewport = useCallback(
    (next: ViewportState, opts?: ApplyLiveViewportOptions) => {
      cancelPanAnim();
      applyLiveInternal(next, opts);
    },
    [applyLiveInternal, cancelPanAnim]
  );

  const animateViewportTo = useCallback(
    (target: ViewportState, durationMs?: number, opts?: AnimateViewportOptions) => {
      cancelPanAnim();
      externalVersionRef.current += 1;
      const myVersion = externalVersionRef.current;
      const start = { ...viewportRef.current };
      const dx = target.x - start.x;
      const dy = target.y - start.y;
      const ds = target.scale - start.scale;
      const { w, h } = stageSizeRef.current;
      const effectiveDuration =
        durationMs ?? computeCameraGlideDuration(start, target, w, h);

      const reducedMotion =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (
        reducedMotion ||
        effectiveDuration <= 0 ||
        (Math.hypot(dx, dy) < 2 && Math.abs(ds) < 0.001)
      ) {
        commitViewport(target);
        opts?.onSettled?.();
        return;
      }

      // Pre-promote GPU compositor layer & suppress floating bars before React commits click state
      isLiveDirtyRef.current = true;
      setStageMoving(true);
      setCameraGliding(true);
      applyDom(start, baseViewportRef.current, true);

      let startTs: number | null = null;
      const anim = panAnimRef.current;
      anim.version = myVersion;
      anim.active = true;

      const tick = (now: number) => {
        if (!anim.active || externalVersionRef.current !== myVersion) {
          anim.rafId = 0;
          anim.active = false;
          setCameraGliding(false);
          return;
        }
        if (startTs === null) {
          startTs = now;
        }
        const t = Math.min(1, Math.max(0, (now - startTs) / effectiveDuration));
        if (t >= 1) {
          anim.rafId = 0;
          anim.active = false;
          setCameraGliding(false);
          commitViewport(target);
          opts?.onSettled?.();
          return;
        }
        const eased = easeCameraGlide(t);
        const frameVp = interpolateCameraViewport(start, target, eased);
        applyLiveInternal(frameVp, { rebaseLogThreshold: 0 });
        anim.rafId = window.requestAnimationFrame(tick);
      };
      anim.rafId = window.requestAnimationFrame(tick);
    },
    [
      applyDom,
      applyLiveInternal,
      cancelPanAnim,
      commitViewport,
      setCameraGliding,
      setStageMoving,
      viewportRef,
    ]
  );

  const notifyGestureTakeover = useCallback(() => {
    cancelPanAnim();
    externalVersionRef.current += 1;
  }, [cancelPanAnim]);

  useLayoutEffect(() => {
    if (viewport !== lastPropRef.current) {
      lastPropRef.current = viewport;
      baseViewportRef.current = viewport;
      if (viewport !== lastSelfCommitRef.current) {
        cancelPanAnim();
        viewportRef.current = viewport;
        isLiveDirtyRef.current = false;
        externalVersionRef.current += 1;
        setStageMoving(false);
        applyDom(viewport, viewport, false, false);
      } else {
        const active = isLiveDirtyRef.current;
        setStageMoving(active);
        applyDom(active ? viewportRef.current : viewport, viewport, active, false);
      }
    } else if (isLiveDirtyRef.current) {
      setStageMoving(true);
      applyDom(viewportRef.current, baseViewportRef.current, true, false);
    } else {
      setStageMoving(false);
      applyDom(viewport, viewport, false, false);
    }
  });

  return {
    stageSize,
    nodesWorldRef,
    framesWorldRef,
    edgeSvgRef,
    edgeOverlayRef,
    multiBarRef,
    multiBarPosRef,
    singleBarRef,
    singleBarAnchorRef,
    singleBarSizeRef,
    externalVersionRef,
    applyLiveViewport,
    commitViewport,
    animateViewportTo,
    syncFloatingBars,
    notifyGestureTakeover,
  };
}
