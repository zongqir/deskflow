import { useEffect, useRef } from "react";
import type { ViewportState } from "../../shared/types.js";
import {
  clamp,
  classifyWheelInput,
  MAX_SCALE,
  MIN_SCALE,
  zoomAtPoint,
} from "../domain/geometry.js";

interface UseCanvasWheelZoomParams {
  stageRef: React.RefObject<HTMLDivElement | null>;
  viewportRef: React.MutableRefObject<ViewportState>;
  externalVersionRef: React.MutableRefObject<number>;
  editingId: string | null;
  applyLiveViewport: (next: ViewportState) => void;
  commitViewport: (next?: ViewportState) => void;
}

interface WheelAnimState {
  rafId: number | null;
  idleCommitTimer: number | null;
  lastTime: number;
  lastEventTime: number;
  targetScale: number | null;
  anchorSx: number;
  anchorSy: number;
  stageRect: { left: number; top: number; width: number; height: number } | null;
  zoomTauMs: number;
  immediatePanX: number;
  immediatePanY: number;
  remainingPanX: number;
  remainingPanY: number;
  panTauMs: number;
  hasUncommitted: boolean;
  settleMode: "none" | "immediate" | "idle";
  lastEmitted: ViewportState | null;
  externalVersion: number;
}

const CONTINUOUS_COMMIT_IDLE_MS = 90;

/**
 * Smooth, frame-rate-independent wheel pan & Ctrl/Cmd+wheel / pinch zoom:
 * - Direct scroll (and Shift+scroll) always pans the canvas (damped glide for mouse notches, 1:1 for trackpad)
 * - Ctrl/Cmd+wheel & trackpad pinch zoom smoothly in log-scale space around the exact cursor point
 * - Drives live frames via GPU transform refs (0 React renders mid-glide) and commits once on settle
 * - Yields immediately whenever an external gesture or command (pointer pan, touch pinch, Ctrl+0) takes over
 */
export function useCanvasWheelZoom({
  stageRef,
  viewportRef,
  externalVersionRef,
  editingId,
  applyLiveViewport,
  commitViewport,
}: UseCanvasWheelZoomParams): void {
  const animRef = useRef<WheelAnimState>({
    rafId: null,
    idleCommitTimer: null,
    lastTime: 0,
    lastEventTime: 0,
    targetScale: null,
    anchorSx: 0,
    anchorSy: 0,
    stageRect: null,
    zoomTauMs: 78,
    immediatePanX: 0,
    immediatePanY: 0,
    remainingPanX: 0,
    remainingPanY: 0,
    panTauMs: 52,
    hasUncommitted: false,
    settleMode: "none",
    lastEmitted: null,
    externalVersion: 0,
  });

  useEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;
    const anim = animRef.current;

    const clearIdleCommit = () => {
      if (anim.idleCommitTimer !== null) {
        window.clearTimeout(anim.idleCommitTimer);
        anim.idleCommitTimer = null;
      }
    };

    const scheduleIdleCommit = () => {
      clearIdleCommit();
      anim.idleCommitTimer = window.setTimeout(() => {
        anim.idleCommitTimer = null;
        if (anim.rafId === null && anim.hasUncommitted) {
          anim.hasUncommitted = false;
          anim.settleMode = "none";
          commitViewport();
        }
      }, CONTINUOUS_COMMIT_IDLE_MS);
    };

    const resetAnimState = () => {
      anim.targetScale = null;
      anim.immediatePanX = 0;
      anim.immediatePanY = 0;
      anim.remainingPanX = 0;
      anim.remainingPanY = 0;
      anim.hasUncommitted = false;
      anim.settleMode = "none";
      anim.lastEmitted = null;
      anim.lastTime = 0;
      anim.stageRect = null;
    };

    const cancelAnim = () => {
      if (anim.rafId !== null) {
        window.cancelAnimationFrame(anim.rafId);
        anim.rafId = null;
      }
      clearIdleCommit();
      if (anim.hasUncommitted && anim.externalVersion === externalVersionRef.current) {
        commitViewport();
      }
      resetAnimState();
    };

    const step = (now: number) => {
      anim.rafId = null;
      const cur = viewportRef.current;

      // External gesture or command (pointer pan, touch pinch, fit-view, board switch) -> yield cleanly
      if (
        anim.externalVersion !== externalVersionRef.current ||
        (anim.lastEmitted && cur !== anim.lastEmitted)
      ) {
        clearIdleCommit();
        resetAnimState();
        return;
      }

      const dt = anim.lastTime > 0 ? clamp(now - anim.lastTime, 4, 48) : 16;
      anim.lastTime = now;

      let next = cur;
      let changed = false;

      if (anim.immediatePanX !== 0 || anim.immediatePanY !== 0) {
        next = {
          ...next,
          x: next.x + anim.immediatePanX,
          y: next.y + anim.immediatePanY,
        };
        anim.immediatePanX = 0;
        anim.immediatePanY = 0;
        changed = true;
      }

      let keepPanning = false;
      if (anim.remainingPanX !== 0 || anim.remainingPanY !== 0) {
        const dist = Math.hypot(anim.remainingPanX, anim.remainingPanY);
        if (dist <= 0.35) {
          next = {
            ...next,
            x: next.x + anim.remainingPanX,
            y: next.y + anim.remainingPanY,
          };
          anim.remainingPanX = 0;
          anim.remainingPanY = 0;
          changed = true;
        } else {
          const alpha = 1 - Math.exp(-dt / anim.panTauMs);
          const stepX = anim.remainingPanX * alpha;
          const stepY = anim.remainingPanY * alpha;
          next = {
            ...next,
            x: next.x + stepX,
            y: next.y + stepY,
          };
          anim.remainingPanX -= stepX;
          anim.remainingPanY -= stepY;
          changed = true;
          keepPanning = true;
        }
      }

      let keepZooming = false;
      if (anim.targetScale !== null && anim.stageRect) {
        const logCur = Math.log(next.scale);
        const logTarget = Math.log(anim.targetScale);
        const diff = logTarget - logCur;
        if (Math.abs(diff) <= 0.0008) {
          if (Math.abs(anim.targetScale - next.scale) > 1e-5) {
            next = zoomAtPoint(
              next,
              anim.targetScale,
              anim.anchorSx,
              anim.anchorSy,
              anim.stageRect.width,
              anim.stageRect.height
            );
            changed = true;
          }
          anim.targetScale = null;
        } else {
          const alpha = 1 - Math.exp(-dt / anim.zoomTauMs);
          const nextScale = clamp(Math.exp(logCur + diff * alpha), MIN_SCALE, MAX_SCALE);
          next = zoomAtPoint(
            next,
            nextScale,
            anim.anchorSx,
            anim.anchorSy,
            anim.stageRect.width,
            anim.stageRect.height
          );
          changed = true;
          keepZooming = true;
        }
      }

      if (changed) {
        anim.lastEmitted = next;
        anim.hasUncommitted = true;
        applyLiveViewport(next);
      }

      const moreWork =
        keepZooming ||
        keepPanning ||
        anim.immediatePanX !== 0 ||
        anim.immediatePanY !== 0;

      if (moreWork) {
        anim.rafId = window.requestAnimationFrame(step);
      } else {
        anim.lastTime = 0;
        anim.lastEmitted = null;
        if (anim.hasUncommitted) {
          if (anim.settleMode === "idle") {
            scheduleIdleCommit();
          } else {
            clearIdleCommit();
            anim.hasUncommitted = false;
            anim.settleMode = "none";
            commitViewport(next);
          }
        }
      }
    };

    const schedule = () => {
      if (anim.rafId === null) {
        anim.lastTime = performance.now();
        anim.rafId = window.requestAnimationFrame(step);
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (editingId) return;
      e.preventDefault();

      const now = performance.now();
      const cur = viewportRef.current;
      const externalChanged =
        anim.externalVersion !== externalVersionRef.current ||
        (anim.lastEmitted !== null && cur !== anim.lastEmitted);

      if (externalChanged) {
        resetAnimState();
        anim.externalVersion = externalVersionRef.current;
      }

      const action = classifyWheelInput({
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        deltaMode: e.deltaMode,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        shiftKey: e.shiftKey,
      });

      if (action.kind === "zoom") {
        // Refresh bounding rect only on new gesture bursts to avoid per-event layout reads
        if (!anim.stageRect || now - anim.lastEventTime > 150) {
          const r = stageEl.getBoundingClientRect();
          anim.stageRect = { left: r.left, top: r.top, width: r.width, height: r.height };
        }
        anim.lastEventTime = now;
        clearIdleCommit();
        anim.remainingPanX = 0;
        anim.remainingPanY = 0;

        const baseScale = anim.targetScale !== null ? anim.targetScale : cur.scale;
        anim.targetScale = clamp(baseScale * action.factor, MIN_SCALE, MAX_SCALE);
        anim.anchorSx = e.clientX - anim.stageRect.left;
        anim.anchorSy = e.clientY - anim.stageRect.top;
        anim.zoomTauMs = action.tauMs;
        anim.settleMode = action.discrete ? "immediate" : "idle";
        schedule();
      } else {
        anim.lastEventTime = now;
        anim.targetScale = null;
        clearIdleCommit();
        if (action.tauMs > 0) {
          anim.remainingPanX += action.dx;
          anim.remainingPanY += action.dy;
          anim.panTauMs = action.tauMs;
          anim.settleMode = "immediate";
        } else {
          // Trackpad 2-finger continuous pan: flush any leftover discrete tail for crisp 1:1 feel
          anim.immediatePanX += anim.remainingPanX + action.dx;
          anim.immediatePanY += anim.remainingPanY + action.dy;
          anim.remainingPanX = 0;
          anim.remainingPanY = 0;
          anim.settleMode = "idle";
        }
        schedule();
      }
    };

    stageEl.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      stageEl.removeEventListener("wheel", onWheel);
      cancelAnim();
    };
  }, [applyLiveViewport, commitViewport, editingId, externalVersionRef, stageRef, viewportRef]);
}
