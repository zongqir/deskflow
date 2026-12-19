import { useEffect, useRef, useState } from "react";
import type { CanvasLayer, OrbKind, ViewportState } from "../../shared/types.js";
import {
  classifyStagePointerDown,
  isMultiSelectModifier,
  normalizeRect,
  screenToWorld,
  type Point,
  type Rect,
} from "../domain/geometry.js";
import {
  bindCapturedWindowPointer,
  collectMarqueeSelectionFromSnapshot,
  snapshotMarqueeRects,
} from "./nodeDragHelpers.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import { isEditableTarget } from "../hooks/useNativeTouchGuard.js";
import { useCanvasWheelZoom } from "./useCanvasWheelZoom.js";
import { useNodeSizeObserver } from "./useNodeSizeObserver.js";
import { useTouchPinchZoom, type PinchGestureState } from "./useTouchPinchZoom.js";

export type { PinchGestureState };

export interface UseCanvasViewportGesturesParams {
  stageRef: React.RefObject<HTMLDivElement | null>;
  layer: CanvasLayer;
  viewportRef: React.MutableRefObject<ViewportState>;
  externalVersionRef: React.MutableRefObject<number>;
  spaceDownRef?: React.MutableRefObject<boolean>;
  touchPtsRef?: React.MutableRefObject<Map<number, Point>>;
  pinchRef?: React.MutableRefObject<PinchGestureState | null>;
  selectedIds: Set<string>;
  editingId: string | null;
  editingEdgeId: string | null;
  editingFrameId: string | null;
  selectedEdgeId: string | null;
  activeOrb: OrbKind | null;
  setSelectedEdgeId: (id: string | null) => void;
  applyLiveViewport: (next: ViewportState) => void;
  commitViewport: (next?: ViewportState) => void;
  notifyGestureTakeover: () => void;
  onSelectIds: (ids: Set<string>) => void;
  onCreateCardAt: (wx: number, wy: number) => void;
  onEnterSubCanvas: (nodeId: string) => void;
  onDeleteEdge: (edgeId: string) => void;
  onClearStamp: () => void;
  onSpaceHeldChange?: (held: boolean) => void;
  onAbortNodeDrag: () => void;
}

export function useCanvasViewportGestures({
  stageRef,
  layer,
  viewportRef,
  externalVersionRef,
  spaceDownRef: externalSpaceDownRef,
  touchPtsRef: externalTouchPtsRef,
  pinchRef: externalPinchRef,
  selectedIds,
  editingId,
  editingEdgeId,
  editingFrameId,
  selectedEdgeId,
  activeOrb,
  setSelectedEdgeId,
  applyLiveViewport,
  commitViewport,
  notifyGestureTakeover,
  onSelectIds,
  onCreateCardAt,
  onEnterSubCanvas,
  onDeleteEdge,
  onClearStamp,
  onSpaceHeldChange,
  onAbortNodeDrag,
}: UseCanvasViewportGesturesParams) {
  const [spaceDown, setSpaceDown] = useState(false);
  const [marqueeModDown, setMarqueeModDown] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const worldNodeHalfSizes = useNodeSizeObserver(stageRef, layer.nodes);

  const internalSpaceDownRef = useRef(false);
  const spaceDownRef = externalSpaceDownRef ?? internalSpaceDownRef;
  const spacePannedRef = useRef(false);
  const lastTouchTapRef = useRef<{ time: number; x: number; y: number; targetId: string | null } | null>(null);
  const activePointerDisposeRef = useRef<(() => void) | null>(null);

  useEffect(() => () => {
    activePointerDisposeRef.current?.();
    activePointerDisposeRef.current = null;
  }, []);

  const {
    touchPtsRef,
    pinchRef,
    pinchSessionActiveRef,
    handleTouchCaptureDown,
    handleTouchCaptureMove,
    handleTouchCaptureEnd,
  } = useTouchPinchZoom({
    stageRef,
    viewportRef,
    touchPtsRef: externalTouchPtsRef,
    pinchRef: externalPinchRef,
    applyLiveViewport,
    commitViewport,
    notifyGestureTakeover,
    onAbortNodeDrag,
  });

  useEffect(() => {
    if (selectedIds.size > 0 && selectedEdgeId) {
      setSelectedEdgeId(null);
    }
  }, [selectedIds.size, selectedEdgeId, setSelectedEdgeId]);

  useEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;
    const preventSafariGesture = (ev: Event) => ev.preventDefault();
    stageEl.addEventListener("gesturestart", preventSafariGesture, { passive: false });
    stageEl.addEventListener("gesturechange", preventSafariGesture, { passive: false });
    return () => {
      stageEl.removeEventListener("gesturestart", preventSafariGesture);
      stageEl.removeEventListener("gesturechange", preventSafariGesture);
    };
  }, [stageRef]);

  useEffect(() => {
    const isInputFocused = () => {
      const ae = document.activeElement;
      if (!ae) return false;
      const tag = ae.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || (ae as HTMLElement).isContentEditable;
    };

    const resetModifiers = () => {
      setMarqueeModDown(false);
      if (!spaceDownRef.current) return;
      spaceDownRef.current = false;
      spacePannedRef.current = false;
      setSpaceDown(false);
      onSpaceHeldChange?.(false);
    };

    const isModKey = (k: string) => k === "Shift" || k === "Control" || k === "Meta";
    const syncMarqueeMod = (e: KeyboardEvent, isDown: boolean) => {
      if (isInputFocused() || editingId || editingEdgeId || editingFrameId) {
        setMarqueeModDown(false);
        return;
      }
      const held = isMultiSelectModifier(e);
      if (isDown) {
        if (isModKey(e.key) && held) setMarqueeModDown(true);
      } else if (!held) {
        setMarqueeModDown(false);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      syncMarqueeMod(e, true);
      if (e.code === "Space" && !e.repeat && !isInputFocused() && !editingId && !editingEdgeId) {
        e.preventDefault();
        spaceDownRef.current = true;
        spacePannedRef.current = false;
        setSpaceDown(true);
        onSpaceHeldChange?.(true);
      }
      if ((e.key === "Delete" || e.key === "Backspace") && selectedEdgeId && !editingEdgeId && !isInputFocused()) {
        e.preventDefault();
        onDeleteEdge(selectedEdgeId);
        setSelectedEdgeId(null);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      syncMarqueeMod(e, false);
      if (e.code === "Space" && spaceDownRef.current) {
        e.preventDefault();
        const didPan = spacePannedRef.current;
        spaceDownRef.current = false;
        spacePannedRef.current = false;
        setSpaceDown(false);
        onSpaceHeldChange?.(false);
        if (!didPan && selectedIds.size === 1 && !editingId) {
          const [onlyId] = Array.from(selectedIds);
          onEnterSubCanvas(onlyId);
        }
      }
    };

    const onVisibilityChange = () => {
      if (document.hidden) resetModifiers();
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", resetModifiers);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", resetModifiers);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [editingId, editingEdgeId, editingFrameId, selectedIds, selectedEdgeId, setSelectedEdgeId, spaceDownRef, onEnterSubCanvas, onDeleteEdge, onSpaceHeldChange]);

  useEffect(() => {
    if (!marqueeModDown) return;
    if (editingId || editingEdgeId || editingFrameId) {
      setMarqueeModDown(false);
      return;
    }
    const reconcile = (ev: PointerEvent) => {
      if (!isMultiSelectModifier(ev)) setMarqueeModDown(false);
    };
    window.addEventListener("pointermove", reconcile, { passive: true });
    window.addEventListener("pointerdown", reconcile, { passive: true });
    return () => {
      window.removeEventListener("pointermove", reconcile);
      window.removeEventListener("pointerdown", reconcile);
    };
  }, [marqueeModDown, editingId, editingEdgeId, editingFrameId]);

  useCanvasWheelZoom({
    stageRef,
    viewportRef,
    externalVersionRef,
    editingId,
    applyLiveViewport,
    commitViewport,
  });

  const handleStageContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    if (isEditableTarget(e.target)) return;
    e.preventDefault();
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (editingId || editingEdgeId) return;
    const stageEl = stageRef.current;
    if (!stageEl) return;

    const isTouch = e.pointerType === "touch";
    if (isTouch && (touchPtsRef.current.size >= 2 || pinchSessionActiveRef.current)) return;

    const action = classifyStagePointerDown({
      button: e.button,
      pointerType: e.pointerType,
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      spaceDown: spaceDownRef.current,
      hasActiveOrb: Boolean(activeOrb),
    });
    if (action === "ignore") return;

    if (action === "clear-stamp") {
      setSelectedEdgeId(null);
      commitViewport();
      onClearStamp();
      return;
    }

    const activePointerId = e.pointerId;
    const startedOnPoster = e.target instanceof Element && Boolean(e.target.closest(".df-frame-poster"));
    if (action === "pan") {
      if (e.button === 1) e.preventDefault();
      const sx = e.clientX;
      const sy = e.clientY;
      const pointerButton = e.button;
      const startedWithSpace = spaceDownRef.current;
      const startVp = { ...viewportRef.current };
      let didPan = false;
      let abortedByPinch = false;
      let panRafId: number | null = null;
      let latestPanVp: ViewportState | null = null;

      activePointerDisposeRef.current?.();
      activePointerDisposeRef.current = bindCapturedWindowPointer(
        stageEl,
        activePointerId,
        (ev) => {
          if (pinchRef.current || pinchSessionActiveRef.current || touchPtsRef.current.size >= 2) {
            abortedByPinch = true;
            return;
          }
          if (abortedByPinch) return;
          const dx = ev.clientX - sx;
          const dy = ev.clientY - sy;
          if (!didPan && Math.hypot(dx, dy) > 5) {
            didPan = true;
            spacePannedRef.current = true;
            setIsPanning(true);
            notifyGestureTakeover();
          }
          if (!didPan) return;
          latestPanVp = { ...startVp, x: startVp.x + dx, y: startVp.y + dy };
          if (panRafId === null) {
            panRafId = window.requestAnimationFrame(() => {
              panRafId = null;
              if (latestPanVp && !abortedByPinch) applyLiveViewport(latestPanVp);
            });
          }
        },
        (ev, cancelled) => {
          activePointerDisposeRef.current = null;
          if (panRafId !== null) {
            window.cancelAnimationFrame(panRafId);
            panRafId = null;
          }
          if (didPan) setIsPanning(false);
          if (cancelled) {
            if (didPan) commitViewport();
            return;
          }
          if (didPan && latestPanVp && !abortedByPinch) {
            commitViewport(latestPanVp);
            return;
          }
          if (abortedByPinch || pinchSessionActiveRef.current) return;
          if (isTouch && ev instanceof PointerEvent) {
            if (startedOnPoster) return;
            setSelectedEdgeId(null);
            const now = Date.now();
            const prevTap = lastTouchTapRef.current;
            const isDoubleTap =
              prevTap &&
              prevTap.targetId === null &&
              now - prevTap.time < 320 &&
              Math.hypot(ev.clientX - prevTap.x, ev.clientY - prevTap.y) < 28;
            if (isDoubleTap) {
              lastTouchTapRef.current = null;
              const rect = stageEl.getBoundingClientRect();
              const worldPt = screenToWorld(ev.clientX - rect.left, ev.clientY - rect.top, viewportRef.current, rect.width, rect.height);
              onCreateCardAt(Math.round(worldPt.x - 34), Math.round(worldPt.y - 23));
              return;
            }
            lastTouchTapRef.current = { time: now, x: ev.clientX, y: ev.clientY, targetId: null };
            if (activeOrb) onClearStamp();
            else {
              onSelectIds(new Set());
              useUiTransientStore.getState().clearSelectedFrameIds();
            }
            return;
          }
          if (pointerButton === 0 && !startedWithSpace) {
            setSelectedEdgeId(null);
            onSelectIds(new Set());
            useUiTransientStore.getState().clearSelectedFrameIds();
          }
        }
      );
      return;
    }

    setSelectedEdgeId(null);
    commitViewport();
    const stageRect = stageEl.getBoundingClientRect();
    const marqueeSnapshot = snapshotMarqueeRects(stageEl, stageRect);
    const startPt: Point = { x: e.clientX - stageRect.left, y: e.clientY - stageRect.top };
    let draggingMarquee = false;
    let marqueeRafId: number | null = null;
    let latestMarqueeBox: Rect | null = null;

    activePointerDisposeRef.current?.();
    activePointerDisposeRef.current = bindCapturedWindowPointer(
      stageEl,
      activePointerId,
      (ev) => {
        const curPt: Point = { x: ev.clientX - stageRect.left, y: ev.clientY - stageRect.top };
        if (!draggingMarquee && Math.hypot(curPt.x - startPt.x, curPt.y - startPt.y) > 5) {
          draggingMarquee = true;
        }
        if (!draggingMarquee) return;
        latestMarqueeBox = normalizeRect(startPt, curPt);
        if (marqueeRafId === null) {
          marqueeRafId = window.requestAnimationFrame(() => {
            marqueeRafId = null;
            if (!latestMarqueeBox) return;
            setMarquee(latestMarqueeBox);
            const hit = collectMarqueeSelectionFromSnapshot(marqueeSnapshot, latestMarqueeBox, layer);
            onSelectIds(hit.nodeIds);
            useUiTransientStore.getState().setSelectedFrameIds(hit.frameIds);
          });
        }
      },
      (_ev, cancelled) => {
        activePointerDisposeRef.current = null;
        if (marqueeRafId !== null) {
          window.cancelAnimationFrame(marqueeRafId);
          marqueeRafId = null;
          if (!cancelled && latestMarqueeBox) {
            const hit = collectMarqueeSelectionFromSnapshot(marqueeSnapshot, latestMarqueeBox, layer);
            onSelectIds(hit.nodeIds);
            useUiTransientStore.getState().setSelectedFrameIds(hit.frameIds);
          }
        }
        setMarquee(null);
      }
    );
  };

  const handleStageDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (editingId || editingEdgeId || editingFrameId) return;
    if (activeOrb) {
      onClearStamp();
      return;
    }
    const target = e.target as HTMLElement;
    if (
      target.closest(
        "[data-node-id], .df-edge-label-wrap, .df-frame-bar, .df-frame-edge, .df-frame-resize, .df-frame-poster, .df-frame.is-folded"
      )
    ) {
      return;
    }
    const stageEl = stageRef.current;
    if (!stageEl) return;
    const rect = stageEl.getBoundingClientRect();
    const worldPt = screenToWorld(
      e.clientX - rect.left,
      e.clientY - rect.top,
      viewportRef.current,
      rect.width,
      rect.height
    );
    onCreateCardAt(Math.round(worldPt.x - 34), Math.round(worldPt.y - 23));
  };

  return {
    spaceDown,
    spaceDownRef,
    marqueeModDown,
    isPanning,
    marquee,
    worldNodeHalfSizes,
    touchPtsRef,
    pinchRef,
    pinchSessionActiveRef,
    lastTouchTapRef,
    handleTouchCaptureDown,
    handleTouchCaptureMove,
    handleTouchCaptureEnd,
    handleStageContextMenu,
    handleStagePointerDown,
    handleStageDoubleClick,
  };
}
