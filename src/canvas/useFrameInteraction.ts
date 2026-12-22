import { useEffect, useRef, useState } from "react";
import type { StageFrame, ViewportState } from "../../shared/types.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import { useWorkspaceUiStore } from "../store/useWorkspaceUiStore.js";
import {
  findEligibleNestParentFrame,
  isMultiSelectModifier,
  STAGE_FRAME_MIN_H,
  STAGE_FRAME_MIN_W,
  type FrameRect,
} from "../domain/index.js";
import type { Point } from "../domain/geometry.js";
import { createLiveDragSession, type LiveDragSession } from "./liveDragDom.js";
import { bindCapturedWindowPointer, collectHybridCarrySnapshot } from "./nodeDragHelpers.js";
import type { CanvasRuntimeState, FrameResizeDir, FrameResizePreview } from "./canvasTypes.js";

export interface UseFrameInteractionParams {
  stageRef: React.RefObject<HTMLDivElement | null>;
  edgeSvgRef: React.RefObject<SVGSVGElement | null>;
  edgeOverlayRef: React.RefObject<HTMLDivElement | null>;
  viewportRef: React.MutableRefObject<ViewportState>;
  runtimeRef: React.MutableRefObject<CanvasRuntimeState>;
  layerFrames?: StageFrame[];
  spaceDownRef: React.MutableRefObject<boolean>;
  touchPtsRef: React.MutableRefObject<Map<number, Point>>;
  pinchRef: React.MutableRefObject<unknown>;
  onMoveFrame: (
    frameId: string,
    rect: FrameRect,
    carriedNodes: Map<string, Point>,
    carriedFrames?: Map<string, Point>
  ) => void;
  onResizeFrame: (frameId: string, rect: FrameRect) => void;
  onToggleFrameCollapsed?: (frameId: string) => void;
}

export function useFrameInteraction({
  stageRef,
  edgeSvgRef,
  edgeOverlayRef,
  viewportRef,
  runtimeRef,
  layerFrames,
  spaceDownRef,
  touchPtsRef,
  pinchRef,
  onMoveFrame,
  onResizeFrame,
  onToggleFrameCollapsed,
}: UseFrameInteractionParams) {
  const [draggingFrameId, setDraggingFrameId] = useState<string | null>(null);
  const [frameDropHoverId, setFrameDropHoverId] = useState<string | null>(null);
  const [frameResizePreview, setFrameResizePreview] = useState<FrameResizePreview | null>(null);
  const [editingFrameId, setEditingFrameId] = useState<string | null>(null);
  const [frameDraft, setFrameDraft] = useState("");
  const pendingRenameFrameId = useUiTransientStore((s) => s.pendingRenameFrameId);
  const pendingTarget = pendingRenameFrameId
    ? (layerFrames ?? []).find((f) => f.id === pendingRenameFrameId)
    : undefined;
  const pendingId = pendingTarget?.id ?? null;
  const activeDragDisposeRef = useRef<(() => void) | null>(null);
  const frameTitle = pendingTarget?.title ?? "";

  useEffect(() => {
    return () => {
      activeDragDisposeRef.current?.();
      activeDragDisposeRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!pendingId) return;
    setEditingFrameId(pendingId);
    setFrameDraft(frameTitle);
    useUiTransientStore.getState().clearPendingRenameFrame();
  }, [pendingId, frameTitle]);

  const handleFrameBarDown = (e: React.PointerEvent, frame: StageFrame, allowTapUnfold = false) => {
    if (
      e.button !== 0 ||
      (e.target as HTMLElement).tagName === "INPUT" ||
      (e.target as HTMLElement).closest("button") ||
      spaceDownRef.current ||
      runtimeRef.current.activeOrb
    ) {
      return;
    }
    if (e.pointerType === "touch" && (pinchRef.current || touchPtsRef.current.size >= 2)) return;
    e.stopPropagation();

    if (e.pointerType !== "touch" && isMultiSelectModifier(e)) {
      useWorkspaceUiStore.getState().toggleSelectedFrameId(frame.id);
      return;
    }

    const barEl = e.currentTarget as HTMLElement;
    const selState = useWorkspaceUiStore.getState();
    const isPartOfMultiSel =
      selState.selectedFrameIds.has(frame.id) &&
      (selState.selectedFrameIds.size > 1 || selState.selectedIds.size > 0);
    if (!isPartOfMultiSel && !frame.collapsed) {
      selState.selectSingleFrame(frame.id);
    }

    const sx = e.clientX;
    const sy = e.clientY;
    const {
      layer: curLayer,
      resolved,
      worldNodeHalfSizes,
      parallelSpreadMap,
    } = runtimeRef.current;
    const effFrame = resolved.frameRects.get(frame.id) ?? frame;
    const origX = effFrame.x;
    const origY = effFrame.y;
    const origW = effFrame.w;
    const origH = effFrame.h;
    const shouldCarry = !e.altKey || frame.collapsed;
    const seedFrameIds = shouldCarry
      ? isPartOfMultiSel
        ? new Set([frame.id, ...selState.selectedFrameIds])
        : new Set([frame.id])
      : new Set<string>();
    const seedNodeIds = shouldCarry && isPartOfMultiSel ? selState.selectedIds : new Set<string>();
    const {
      carriedNodeIds: carriedSet,
      carriedNodeOrigins: carriedOrigins,
      carriedFrameOrigins,
    } = collectHybridCarrySnapshot(curLayer, resolved, seedNodeIds, seedFrameIds, {
      excludeSelfFrameId: frame.id,
      includeFoldedSubtrees: true,
    });

    let moved = false;
    let abortedByPinch = false;
    let latestDelta: Point = { x: 0, y: 0 };
    let latestHoverTarget: string | null = null;
    let liveSession: LiveDragSession | null = null;
    const movedFrameIds = new Set<string>([frame.id, ...carriedFrameOrigins.keys()]);

    activeDragDisposeRef.current?.();
    activeDragDisposeRef.current = bindCapturedWindowPointer(
      barEl,
      e.pointerId,
      (ev) => {
        if (pinchRef.current || touchPtsRef.current.size >= 2) {
          abortedByPinch = true;
          liveSession?.finish();
          liveSession = null;
          return;
        }
        if (abortedByPinch) return;
        const dx = ev.clientX - sx;
        const dy = ev.clientY - sy;
        if (!moved && Math.hypot(dx, dy) > 4) {
          moved = true;
          setDraggingFrameId(frame.id);
          liveSession = createLiveDragSession({
            stageEl: stageRef.current,
            edgeSvgEl: edgeSvgRef.current,
            edgeOverlayEl: edgeOverlayRef.current,
            snapGuidesEl: null,
            movedNodeIds: carriedSet,
            movedFrameId: frame.id,
            movedFrameIds,
            layer: curLayer,
            resolved,
            worldNodeHalfSizes,
            parallelSpreadMap,
            viewportRef,
            runtimeRef,
          });
        }
        if (!moved || !liveSession) return;
        const sc = viewportRef.current.scale;
        const wdx = Math.round(dx / sc);
        const wdy = Math.round(dy / sc);
        latestDelta = { x: wdx, y: wdy };
        const nextHover =
          !isPartOfMultiSel && (curLayer.frames?.length ?? 0) > 1
            ? (findEligibleNestParentFrame(
                { x: origX + wdx + origW / 2, y: origY + wdy + origH / 2 },
                frame.id,
                curLayer,
                resolved.frameRects
              )?.id ?? null)
            : null;
        if (nextHover !== latestHoverTarget) {
          latestHoverTarget = nextHover;
          setFrameDropHoverId(nextHover);
        }
        liveSession.scheduleFrame(wdx, wdy, null);
      },
      (_ev, cancelled) => {
        activeDragDisposeRef.current = null;
        const sessionToClose = liveSession;
        liveSession = null;
        setDraggingFrameId(null);
        setFrameDropHoverId(null);
        if (!cancelled && !abortedByPinch && moved) {
          const nextCarried = new Map<string, Point>();
          carriedOrigins.forEach((p, id) => {
            nextCarried.set(id, { x: p.x + latestDelta.x, y: p.y + latestDelta.y });
          });
          const nextCarriedFrames = new Map<string, Point>();
          carriedFrameOrigins.forEach((p, id) => {
            nextCarriedFrames.set(id, { x: p.x + latestDelta.x, y: p.y + latestDelta.y });
          });
          const nextFrameX = origX + latestDelta.x;
          const nextFrameY = origY + latestDelta.y;
          const commitFrames = new Map(nextCarriedFrames);
          commitFrames.set(frame.id, { x: nextFrameX, y: nextFrameY });
          sessionToClose?.finish({
            commitNodes: nextCarried,
            commitFrame: { id: frame.id, x: nextFrameX, y: nextFrameY },
            commitFrames,
          });
          onMoveFrame(
            frame.id,
            { x: nextFrameX, y: nextFrameY, w: origW, h: origH },
            nextCarried,
            nextCarriedFrames
          );
        } else {
          sessionToClose?.finish();
          if (!cancelled && !abortedByPinch && !moved) {
            if (allowTapUnfold && frame.collapsed) {
              onToggleFrameCollapsed?.(frame.id);
            } else if (isPartOfMultiSel && !frame.collapsed) {
              useWorkspaceUiStore.getState().selectSingleFrame(frame.id);
            }
          }
        }
      }
    );
  };

  const handleFrameResizeDown = (
    e: React.PointerEvent,
    frame: StageFrame,
    dir: FrameResizeDir
  ) => {
    if (e.button !== 0 || spaceDownRef.current || runtimeRef.current.activeOrb) {
      return;
    }
    if (e.pointerType !== "touch" && isMultiSelectModifier(e)) {
      e.stopPropagation();
      useWorkspaceUiStore.getState().toggleSelectedFrameId(frame.id);
      return;
    }
    if (e.pointerType === "touch" && (pinchRef.current || touchPtsRef.current.size >= 2)) return;
    e.stopPropagation();
    const resEl = e.currentTarget as HTMLElement;
    const sx = e.clientX;
    const sy = e.clientY;
    const effFrame = runtimeRef.current.resolved.frameRects.get(frame.id) ?? frame;
    const { x: ox, y: oy, w: ow, h: oh } = effFrame;
    const minW = STAGE_FRAME_MIN_W;
    const minH = STAGE_FRAME_MIN_H;
    let moved = false;
    let abortedByPinch = false;
    let latestRect: FrameRect | null = null;

    let resizeRafId: number | null = null;
    activeDragDisposeRef.current?.();
    activeDragDisposeRef.current = bindCapturedWindowPointer(
      resEl,
      e.pointerId,
      (ev) => {
        if (pinchRef.current || touchPtsRef.current.size >= 2) {
          abortedByPinch = true;
          return;
        }
        if (abortedByPinch) return;
        const dx = ev.clientX - sx;
        const dy = ev.clientY - sy;
        if (!moved && Math.hypot(dx, dy) > 3) moved = true;
        if (!moved) return;
        const sc = viewportRef.current.scale;
        const wdx = Math.round(dx / sc);
        const wdy = Math.round(dy / sc);

        let nx = ox;
        let ny = oy;
        let nw = ow;
        let nh = oh;

        if (dir === "e" || dir === "se") nw = Math.max(minW, ow + wdx);
        if (dir === "s" || dir === "se") nh = Math.max(minH, oh + wdy);
        if (dir === "w") {
          const clampedDx = Math.min(wdx, ow - minW);
          nx = ox + clampedDx;
          nw = ow - clampedDx;
        }
        if (dir === "n") {
          const clampedDy = Math.min(wdy, oh - minH);
          ny = oy + clampedDy;
          nh = oh - clampedDy;
        }

        latestRect = { x: nx, y: ny, w: nw, h: nh };
        if (resizeRafId === null) {
          resizeRafId = window.requestAnimationFrame(() => {
            resizeRafId = null;
            if (!abortedByPinch && latestRect) setFrameResizePreview({ frameId: frame.id, rect: latestRect });
          });
        }
      },
      (_ev, cancelled) => {
        activeDragDisposeRef.current = null;
        if (resizeRafId !== null) {
          window.cancelAnimationFrame(resizeRafId);
          resizeRafId = null;
        }
        setFrameResizePreview(null);
        if (!cancelled && !abortedByPinch && moved && latestRect) onResizeFrame(frame.id, latestRect);
      }
    );
  };

  return {
    draggingFrameId,
    frameDropHoverId,
    frameResizePreview,
    editingFrameId,
    setEditingFrameId,
    frameDraft,
    setFrameDraft,
    handleFrameBarDown,
    handleFrameResizeDown,
  };
}
