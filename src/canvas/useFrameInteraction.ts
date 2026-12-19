import { useEffect, useRef, useState } from "react";
import type { CanvasLayer, CardNode, OrbKind, StageFrame, ViewportState } from "../../shared/types.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import {
  buildFrameMap,
  canNestStageFrame,
  estimateCardBox,
  findFrameContainingPoint,
  getFrameDescendantIds,
  getFrameSubtreeFrameIds,
  isMultiSelectModifier,
  STAGE_FRAME_MIN_H,
  STAGE_FRAME_MIN_W,
  type FrameRect,
  type ResolvedLayerGeometry,
} from "../domain/index.js";
import type { Point } from "../domain/geometry.js";
import { createLiveDragSession, type LiveDragSession } from "./liveDragDom.js";
import { bindCapturedWindowPointer } from "./nodeDragHelpers.js";
import type { FrameResizeDir, FrameResizePreview } from "./canvasTypes.js";

export interface UseFrameInteractionParams {
  stageRef: React.RefObject<HTMLDivElement | null>;
  edgeSvgRef: React.RefObject<SVGSVGElement | null>;
  edgeOverlayRef: React.RefObject<HTMLDivElement | null>;
  stageSizeRef: React.MutableRefObject<{ w: number; h: number }>;
  worldNodeHalfSizesRef: React.MutableRefObject<ReadonlyMap<string, { hw: number; hh: number }>>;
  parallelSpreadMapRef: React.MutableRefObject<ReadonlyMap<string, Point>>;
  viewportRef: React.MutableRefObject<ViewportState>;
  activeOrbRef: React.MutableRefObject<OrbKind | null>;
  layerRef: React.MutableRefObject<CanvasLayer>;
  layerFrames?: StageFrame[];
  layerNodesRef: React.MutableRefObject<CardNode[]>;
  selectedIdsRef?: React.MutableRefObject<Set<string>>;
  resolvedRef: React.MutableRefObject<ResolvedLayerGeometry>;
  spaceDownRef: React.MutableRefObject<boolean>;
  touchPtsRef: React.MutableRefObject<Map<number, Point>>;
  pinchRef: React.MutableRefObject<unknown>;
  onClearCardSelection?: () => void;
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
  stageSizeRef,
  worldNodeHalfSizesRef,
  parallelSpreadMapRef,
  viewportRef,
  activeOrbRef,
  layerRef,
  layerFrames,
  layerNodesRef,
  selectedIdsRef,
  resolvedRef,
  spaceDownRef,
  touchPtsRef,
  pinchRef,
  onClearCardSelection,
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
      activeOrbRef.current
    ) {
      return;
    }
    if (e.pointerType === "touch" && (pinchRef.current || touchPtsRef.current.size >= 2)) return;
    e.stopPropagation();

    if (e.pointerType !== "touch" && isMultiSelectModifier(e)) {
      useUiTransientStore.getState().toggleSelectedFrameId(frame.id);
      return;
    }

    const barEl = e.currentTarget as HTMLElement;
    const uiState = useUiTransientStore.getState();
    const isPartOfMultiSel =
      uiState.selectedFrameIds.has(frame.id) &&
      (uiState.selectedFrameIds.size > 1 || (selectedIdsRef?.current.size ?? 0) > 0);
    if (!isPartOfMultiSel && !frame.collapsed) {
      uiState.setSelectedFrameIds(new Set([frame.id]));
      onClearCardSelection?.();
    }

    const sx = e.clientX;
    const sy = e.clientY;
    const resolved = resolvedRef.current;
    const effFrame = resolved.frameRects.get(frame.id) ?? frame;
    const origX = effFrame.x;
    const origY = effFrame.y;
    const origW = effFrame.w;
    const origH = effFrame.h;
    const carriedOrigins = new Map<string, Point>();
    const carriedFrameOrigins = new Map<string, Point>();
    const curLayer = layerRef.current;
    const addCarriedNode = (cid: string) => {
      if (carriedOrigins.has(cid)) return;
      const r = resolved.rects.get(cid);
      const node = layerNodesRef.current.find((x) => x.id === cid);
      if (r) carriedOrigins.set(cid, { x: r.left, y: r.top });
      else if (node) carriedOrigins.set(cid, { x: node.x, y: node.y });
    };
    const addFrameTree = (rootFid: string, includeSelf: boolean) => {
      const subtreeFrames = getFrameSubtreeFrameIds(rootFid, curLayer.frames);
      if (includeSelf) {
        const rf = (curLayer.frames ?? []).find((f) => f.id === rootFid);
        const rRect = resolved.frameRects.get(rootFid);
        if (rRect) carriedFrameOrigins.set(rootFid, { x: rRect.x, y: rRect.y });
        else if (rf) carriedFrameOrigins.set(rootFid, { x: rf.x, y: rf.y });
      }
      for (const dfId of getFrameDescendantIds(rootFid, curLayer.frames)) {
        if (carriedFrameOrigins.has(dfId)) continue;
        const df = (curLayer.frames ?? []).find((f) => f.id === dfId);
        const dRect = resolved.frameRects.get(dfId);
        if (dRect) carriedFrameOrigins.set(dfId, { x: dRect.x, y: dRect.y });
        else if (df) carriedFrameOrigins.set(dfId, { x: df.x, y: df.y });
      }
      const hasAnyExplicit = layerNodesRef.current.some((n) => Boolean(n.frameId));
      const rootRect = resolved.frameRects.get(rootFid) ?? (curLayer.frames ?? []).find((f) => f.id === rootFid);
      layerNodesRef.current.forEach((n) => {
        const belongs = n.frameId
          ? subtreeFrames.has(n.frameId)
          : !hasAnyExplicit &&
            Boolean(rootRect) &&
            (() => {
              const r = resolved.rects.get(n.id);
              const cx = r ? r.cx : n.x + estimateCardBox(n).w / 2;
              const cy = r ? r.cy : n.y + estimateCardBox(n).h / 2;
              return (
                cx >= rootRect!.x &&
                cx <= rootRect!.x + rootRect!.w &&
                cy >= rootRect!.y &&
                cy <= rootRect!.y + rootRect!.h
              );
            })();
        if (belongs) addCarriedNode(n.id);
      });
    };

    if (!e.altKey || frame.collapsed) {
      addFrameTree(frame.id, false);
      if (isPartOfMultiSel) {
        for (const otherFid of uiState.selectedFrameIds) {
          if (otherFid !== frame.id) addFrameTree(otherFid, true);
        }
        selectedIdsRef?.current.forEach((nid) => addCarriedNode(nid));
      }
    }

    let moved = false;
    let abortedByPinch = false;
    let latestDelta: Point = { x: 0, y: 0 };
    let latestHoverTarget: string | null = null;
    let liveSession: LiveDragSession | null = null;
    const carriedSet = new Set(carriedOrigins.keys());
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
            worldNodeHalfSizes: worldNodeHalfSizesRef.current,
            parallelSpreadMap: parallelSpreadMapRef.current,
            viewportRef,
            stageSizeRef,
          });
        }
        if (!moved || !liveSession) return;
        const sc = viewportRef.current.scale;
        const wdx = Math.round(dx / sc);
        const wdy = Math.round(dy / sc);
        latestDelta = { x: wdx, y: wdy };
        let nextHover: string | null = null;
        if (!isPartOfMultiSel && (curLayer.frames?.length ?? 0) > 1) {
          const frameById = buildFrameMap(curLayer.frames);
          let curCandId: string | undefined =
            findFrameContainingPoint(
              { x: origX + wdx + origW / 2, y: origY + wdy + origH / 2 },
              curLayer,
              resolved.frameRects,
              frame.id,
              frame.id
            ) ?? undefined;
          const seen = new Set<string>();
          while (curCandId && !seen.has(curCandId)) {
            seen.add(curCandId);
            const cand = frameById.get(curCandId);
            if (!cand) break;
            if (!cand.collapsed && canNestStageFrame(curLayer.frames, frame.id, cand.id)) {
              nextHover = cand.id;
              break;
            }
            curCandId = cand.parentFrameId;
          }
        }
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
              useUiTransientStore.getState().setSelectedFrameIds(new Set([frame.id]));
              onClearCardSelection?.();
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
    if (e.button !== 0 || spaceDownRef.current || activeOrbRef.current) {
      return;
    }
    if (e.pointerType !== "touch" && isMultiSelectModifier(e)) {
      e.stopPropagation();
      useUiTransientStore.getState().toggleSelectedFrameId(frame.id);
      return;
    }
    if (e.pointerType === "touch" && (pinchRef.current || touchPtsRef.current.size >= 2)) return;
    e.stopPropagation();
    const resEl = e.currentTarget as HTMLElement;
    const sx = e.clientX;
    const sy = e.clientY;
    const effFrame = resolvedRef.current.frameRects.get(frame.id) ?? frame;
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
