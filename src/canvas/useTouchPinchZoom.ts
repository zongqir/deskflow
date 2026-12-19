import { useEffect, useRef } from "react";
import type { ViewportState } from "../../shared/types.js";
import { clamp, MAX_SCALE, MIN_SCALE, screenToWorld, type Point } from "../domain/geometry.js";

export interface PinchGestureState {
  startDist: number;
  startScale: number;
  startWorldMid: Point;
  stageRect: { left: number; top: number; width: number; height: number };
}

export interface UseTouchPinchZoomParams {
  stageRef: React.RefObject<HTMLDivElement | null>;
  viewportRef: React.MutableRefObject<ViewportState>;
  touchPtsRef?: React.MutableRefObject<Map<number, Point>>;
  pinchRef?: React.MutableRefObject<PinchGestureState | null>;
  applyLiveViewport: (next: ViewportState) => void;
  commitViewport: (next?: ViewportState) => void;
  notifyGestureTakeover: () => void;
  onAbortNodeDrag: () => void;
}

export function useTouchPinchZoom({
  stageRef,
  viewportRef,
  touchPtsRef: externalTouchPtsRef,
  pinchRef: externalPinchRef,
  applyLiveViewport,
  commitViewport,
  notifyGestureTakeover,
  onAbortNodeDrag,
}: UseTouchPinchZoomParams) {
  const internalTouchPtsRef = useRef<Map<number, Point>>(new Map());
  const touchPtsRef = externalTouchPtsRef ?? internalTouchPtsRef;
  const pinchSessionActiveRef = useRef(false);
  const pinchRafRef = useRef<number | null>(null);
  const pendingPinchVpRef = useRef<ViewportState | null>(null);
  const internalPinchRef = useRef<PinchGestureState | null>(null);
  const pinchRef = externalPinchRef ?? internalPinchRef;

  useEffect(() => {
    const clearTouchPtr = (ev: PointerEvent) => {
      if (ev.pointerType !== "touch") return;
      touchPtsRef.current.delete(ev.pointerId);
      if (touchPtsRef.current.size < 2 && pinchRef.current) {
        pinchRef.current = null;
        if (pinchRafRef.current !== null) {
          window.cancelAnimationFrame(pinchRafRef.current);
          pinchRafRef.current = null;
        }
        pendingPinchVpRef.current = null;
        commitViewport();
      }
      if (touchPtsRef.current.size === 0) pinchSessionActiveRef.current = false;
    };
    const clearAllTouches = () => {
      touchPtsRef.current.clear();
      pinchRef.current = null;
      pendingPinchVpRef.current = null;
      pinchSessionActiveRef.current = false;
      if (pinchRafRef.current !== null) {
        window.cancelAnimationFrame(pinchRafRef.current);
        pinchRafRef.current = null;
      }
    };
    window.addEventListener("pointerup", clearTouchPtr);
    window.addEventListener("pointercancel", clearTouchPtr);
    window.addEventListener("blur", clearAllTouches);
    return () => {
      window.removeEventListener("pointerup", clearTouchPtr);
      window.removeEventListener("pointercancel", clearTouchPtr);
      window.removeEventListener("blur", clearAllTouches);
      if (pinchRafRef.current !== null) {
        window.cancelAnimationFrame(pinchRafRef.current);
        pinchRafRef.current = null;
      }
    };
  }, [commitViewport, pinchRef, touchPtsRef]);

  const handleTouchCaptureDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "touch" || touchPtsRef.current.size === 0) {
      notifyGestureTakeover();
      commitViewport();
    }
    if (e.pointerType !== "touch") return;
    touchPtsRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touchPtsRef.current.size >= 2 && stageRef.current) {
      pinchSessionActiveRef.current = true;
      notifyGestureTakeover();
      onAbortNodeDrag();
      const [p1, p2] = Array.from(touchPtsRef.current.values());
      const rect = stageRef.current.getBoundingClientRect();
      const dist = Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y));
      const midX = (p1.x + p2.x) / 2 - rect.left;
      const midY = (p1.y + p2.y) / 2 - rect.top;
      const vp = viewportRef.current;
      pinchRef.current = {
        startDist: dist,
        startScale: vp.scale,
        startWorldMid: screenToWorld(midX, midY, vp, rect.width, rect.height),
        stageRect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      };
    }
  };

  const handleTouchCaptureMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "touch" || !touchPtsRef.current.has(e.pointerId)) return;
    touchPtsRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touchPtsRef.current.size === 2 && pinchRef.current) {
      const [p1, p2] = Array.from(touchPtsRef.current.values());
      const pinch = pinchRef.current;
      const rect = pinch.stageRect;
      const dist = Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y));
      const midX = (p1.x + p2.x) / 2 - rect.left;
      const midY = (p1.y + p2.y) / 2 - rect.top;
      const nextScale = clamp(pinch.startScale * (dist / pinch.startDist), MIN_SCALE, MAX_SCALE);
      pendingPinchVpRef.current = {
        scale: nextScale,
        x: midX - rect.width / 2 - pinch.startWorldMid.x * nextScale,
        y: midY - rect.height / 2 - pinch.startWorldMid.y * nextScale,
      };
      if (pinchRafRef.current === null) {
        pinchRafRef.current = window.requestAnimationFrame(() => {
          pinchRafRef.current = null;
          if (pendingPinchVpRef.current) {
            applyLiveViewport(pendingPinchVpRef.current);
          }
        });
      }
    }
  };

  const handleTouchCaptureEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "touch") return;
    touchPtsRef.current.delete(e.pointerId);
    if (touchPtsRef.current.size < 2 && pinchRef.current) {
      pinchRef.current = null;
      if (pinchRafRef.current !== null) {
        window.cancelAnimationFrame(pinchRafRef.current);
        pinchRafRef.current = null;
      }
      const finalVp = pendingPinchVpRef.current;
      pendingPinchVpRef.current = null;
      if (finalVp) {
        commitViewport({
          scale: Number(finalVp.scale.toFixed(3)),
          x: Math.round(finalVp.x),
          y: Math.round(finalVp.y),
        });
      } else {
        commitViewport();
      }
    }
    if (touchPtsRef.current.size === 0) {
      window.setTimeout(() => {
        if (touchPtsRef.current.size === 0) pinchSessionActiveRef.current = false;
      }, 0);
    }
  };

  return {
    touchPtsRef,
    pinchRef,
    pinchSessionActiveRef,
    handleTouchCaptureDown,
    handleTouchCaptureMove,
    handleTouchCaptureEnd,
  };
}
