import { useCallback, useRef, useState } from "react";
import type { CanvasLayer, CardNode, OrbKind, ViewportState } from "../../shared/types.js";
import {
  computeBoxSnapGuides,
  getFrameSubtreeFrameIds,
  isMultiSelectModifier,
  resolveCardPointerSelection,
  type FrameRect,
  type Point,
  type ResolvedLayerGeometry,
  type SnapGuidesState,
} from "../domain/index.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import { createLiveDragSession, type LiveDragSession } from "./liveDragDom.js";
import {
  buildDragSelectionSnapshot,
  findContainingFrameId,
  hitTestAbsorbCardId,
  hitTestBreadcrumbDepth,
  startTouchPanGuard,
  translateRect,
} from "./nodeDragHelpers.js";

export interface UseNodeDragSnapParams {
  stageRef: React.RefObject<HTMLDivElement | null>;
  edgeSvgRef: React.RefObject<SVGSVGElement | null>;
  edgeOverlayRef: React.RefObject<HTMLDivElement | null>;
  snapGuidesRef: React.RefObject<SVGGElement | null>;
  stageSizeRef: React.MutableRefObject<{ w: number; h: number }>;
  worldNodeHalfSizesRef: React.MutableRefObject<ReadonlyMap<string, { hw: number; hh: number }>>;
  parallelSpreadMapRef: React.MutableRefObject<ReadonlyMap<string, Point>>;
  viewportRef: React.MutableRefObject<ViewportState>;
  activeOrbRef: React.MutableRefObject<OrbKind | null>;
  selectedIdsRef: React.MutableRefObject<Set<string>>;
  layerRef: React.MutableRefObject<CanvasLayer>;
  resolvedRef: React.MutableRefObject<ResolvedLayerGeometry>;
  spaceDownRef: React.MutableRefObject<boolean>;
  touchPtsRef: React.MutableRefObject<Map<number, Point>>;
  pinchRef: React.MutableRefObject<unknown>;
  pinchSessionActiveRef: React.MutableRefObject<boolean>;
  lastTouchTapRef: React.MutableRefObject<{
    time: number;
    x: number;
    y: number;
    targetId: string | null;
  } | null>;
  setSelectedEdgeId: (id: string | null) => void;
  applyLiveViewport: (next: ViewportState) => void;
  commitViewport: (next?: ViewportState) => void;
  notifyGestureTakeover: () => void;
  onSelectIds: (ids: Set<string>) => void;
  onStampNode: (nodeId: string) => void;
  onStartEdit: (nodeId: string) => void;
  onCommitMoveNodes: (
    positions: Map<string, Point>,
    frameAssignments?: Map<string, string | null>
  ) => void;
  onMoveFrame?: (
    frameId: string,
    rect: FrameRect,
    carriedNodes: Map<string, Point>,
    carriedFrames?: Map<string, Point>
  ) => void;
  onPromoteHoverChange: (depth: number | null) => void;
  onPromoteNodesToAncestor: (targetDepth: number, ids: string[]) => void;
  onAbsorbNodesIntoCard: (targetCardId: string, ids: string[]) => void;
}

export function useNodeDragSnap({
  stageRef,
  edgeSvgRef,
  edgeOverlayRef,
  snapGuidesRef,
  stageSizeRef,
  worldNodeHalfSizesRef,
  parallelSpreadMapRef,
  viewportRef,
  activeOrbRef,
  selectedIdsRef,
  layerRef,
  resolvedRef,
  spaceDownRef,
  touchPtsRef,
  pinchRef,
  pinchSessionActiveRef,
  lastTouchTapRef,
  setSelectedEdgeId,
  applyLiveViewport,
  commitViewport,
  notifyGestureTakeover,
  onSelectIds,
  onStampNode,
  onStartEdit,
  onCommitMoveNodes,
  onMoveFrame,
  onPromoteHoverChange,
  onPromoteNodesToAncestor,
  onAbsorbNodesIntoCard,
}: UseNodeDragSnapParams) {
  const [draggingNodeIds, setDraggingNodeIds] = useState<Set<string>>(() => new Set());
  const [absorbTargetId, setAbsorbTargetId] = useState<string | null>(null);
  const [hoveredFrameId, setHoveredFrameId] = useState<string | null>(null);
  const activeSessionRef = useRef<LiveDragSession | null>(null);

  const abortNodeDrag = useCallback(() => {
    activeSessionRef.current?.finish();
    activeSessionRef.current = null;
    setDraggingNodeIds(new Set());
    setAbsorbTargetId(null);
    setHoveredFrameId(null);
  }, []);

  const handleNodePointerDown = useCallback(
    (e: React.PointerEvent, node: CardNode) => {
      if (spaceDownRef.current || e.button !== 0) return;
      const isTouch = e.pointerType === "touch";
      if (isTouch && (touchPtsRef.current.size >= 2 || pinchSessionActiveRef.current)) return;
      e.stopPropagation();
      setSelectedEdgeId(null);

      if (activeOrbRef.current) {
        onStampNode(node.id);
        return;
      }

      const targetEl = e.currentTarget as HTMLElement;
      const curSelected = selectedIdsRef.current;

      if (isTouch && !curSelected.has(node.id)) {
        try {
        targetEl.setPointerCapture(e.pointerId);
      } catch {
        // fallback cleanly
      }
        startTouchPanGuard({
          targetEl,
          startX: e.clientX,
          startY: e.clientY,
          nodeId: node.id,
          viewportRef,
          touchPtsRef,
          pinchRef,
          pinchSessionActiveRef,
          lastTouchTapRef,
          applyLiveViewport,
          commitViewport,
          notifyGestureTakeover,
          onSelectIds,
        });
        return;
      }

      const additive = !isTouch && isMultiSelectModifier(e);
      if (!additive && !curSelected.has(node.id)) {
        useUiTransientStore.getState().clearSelectedFrameIds();
      }
      const { nextSelected: dragSet, selectionChanged, startDrag } = resolveCardPointerSelection(
        curSelected,
        node.id,
        additive
      );
      if (selectionChanged) onSelectIds(dragSet);
      if (!startDrag) return;

      try {
        targetEl.setPointerCapture(e.pointerId);
      } catch {
        // fallback cleanly
      }

      const layer = layerRef.current;
      const resolved = resolvedRef.current;
      const activeSelectedFrameIds = useUiTransientStore.getState().selectedFrameIds;
      const carriedFrameRects = new Map<string, FrameRect>();
      const extraFrameNodeIds = new Set<string>();
      if (activeSelectedFrameIds.size > 0) {
        const coveredFids = new Set<string>();
        for (const fid of activeSelectedFrameIds) {
          for (const sid of getFrameSubtreeFrameIds(fid, layer.frames)) coveredFids.add(sid);
        }
        for (const fid of coveredFids) {
          const fr = resolved.frameRects.get(fid) ?? (layer.frames ?? []).find((f) => f.id === fid);
          if (fr) carriedFrameRects.set(fid, { x: fr.x, y: fr.y, w: fr.w, h: fr.h });
        }
        for (const n of layer.nodes) {
          if (n.frameId && coveredFids.has(n.frameId)) extraFrameNodeIds.add(n.id);
        }
      }
      const combinedDragSet =
        extraFrameNodeIds.size > 0 ? new Set([...dragSet, ...extraFrameNodeIds]) : dragSet;
      const { primaryDragIds, visualDragIds, origins, otherRects } =
        buildDragSelectionSnapshot(combinedDragSet, layer, resolved);
      const primaryId = origins.has(node.id) ? node.id : (primaryDragIds[0] ?? node.id);
      const movedFrameIdsSet = carriedFrameRects.size > 0 ? new Set(carriedFrameRects.keys()) : undefined;

      const sx = e.clientX;
      const sy = e.clientY;
      let moved = false;
      let abortedByPinch = false;
      let latestDelta: Point = { x: 0, y: 0 };
      let liveSession: LiveDragSession | null = null;
      let hoveredPromoteDepth: number | null = null;
      let hoveredAbsorbId: string | null = null;
      let latestHoverFrame: string | null = null;

      const isCancelEnd = (ev: PointerEvent) => ev.type === "pointercancel" || ev.type === "lostpointercapture";
      let moveRafId: number | null = null;
      let latestEv: PointerEvent | null = null;

      const processMove = (ev: PointerEvent) => {
        if (pinchRef.current || pinchSessionActiveRef.current || touchPtsRef.current.size >= 2) {
          abortedByPinch = true;
          liveSession?.finish();
          liveSession = null;
          activeSessionRef.current = null;
          return;
        }
        if (abortedByPinch) return;
        const dx = ev.clientX - sx;
        const dy = ev.clientY - sy;
        if (!moved && Math.hypot(dx, dy) > (isTouch ? 7 : 4)) {
          moved = true;
          setDraggingNodeIds(new Set(visualDragIds));
          liveSession = createLiveDragSession({
            stageEl: stageRef.current,
            edgeSvgEl: edgeSvgRef.current,
            edgeOverlayEl: edgeOverlayRef.current,
            snapGuidesEl: snapGuidesRef.current,
            movedNodeIds: visualDragIds,
            movedFrameIds: movedFrameIdsSet,
            layer,
            resolved,
            worldNodeHalfSizes: worldNodeHalfSizesRef.current,
            parallelSpreadMap: parallelSpreadMapRef.current,
            viewportRef,
            stageSizeRef,
          });
          activeSessionRef.current = liveSession;
        }
        if (!moved || !liveSession) return;

        const vp = viewportRef.current;
        let wdx = Math.round(dx / vp.scale);
        let wdy = Math.round(dy / vp.scale);
        const anchorOrig = origins.get(primaryId);

        const foundDepth = hitTestBreadcrumbDepth(ev.clientX, ev.clientY);
        if (foundDepth !== hoveredPromoteDepth) {
          hoveredPromoteDepth = foundDepth;
          onPromoteHoverChange(foundDepth);
        }

        const foundAbsorb =
          foundDepth === null && ev.altKey
            ? hitTestAbsorbCardId(stageRef.current, ev.clientX, ev.clientY, visualDragIds)
            : null;
        if (foundAbsorb !== hoveredAbsorbId) {
          hoveredAbsorbId = foundAbsorb;
          setAbsorbTargetId(foundAbsorb);
        }

        let nextGuides: SnapGuidesState | null = null;
        if (!ev.shiftKey && anchorOrig) {
          const snap = computeBoxSnapGuides(translateRect(anchorOrig, wdx, wdy), otherRects, 6);
          wdx += snap.dx;
          wdy += snap.dy;
          nextGuides = snap.guides;
        }

        let nextFrameHover: string | null = null;
        if (foundDepth === null && foundAbsorb === null && anchorOrig && (layer.frames?.length ?? 0) > 0) {
          nextFrameHover = findContainingFrameId(
            { x: anchorOrig.cx + wdx, y: anchorOrig.cy + wdy },
            layer,
            resolved
          );
        }
        if (nextFrameHover !== latestHoverFrame) {
          latestHoverFrame = nextFrameHover;
          setHoveredFrameId(nextFrameHover);
        }

        latestDelta = { x: wdx, y: wdy };
        liveSession.scheduleFrame(wdx, wdy, nextGuides);
      };

      const onMove = (ev: PointerEvent) => {
        latestEv = ev;
        if (moveRafId !== null) return;
        moveRafId = window.requestAnimationFrame(() => {
          moveRafId = null;
          if (latestEv) processMove(latestEv);
        });
      };

      const onUp = (ev: PointerEvent) => {
        const cancelled = isCancelEnd(ev);
        if (moveRafId !== null) {
          window.cancelAnimationFrame(moveRafId);
          moveRafId = null;
          if (!cancelled && latestEv) processMove(latestEv);
        }
        targetEl.removeEventListener("pointermove", onMove);
        targetEl.removeEventListener("pointerup", onUp);
        targetEl.removeEventListener("pointercancel", onUp);
        targetEl.removeEventListener("lostpointercapture", onUp);
        const sessionToClose = liveSession;
        liveSession = null;
        if (activeSessionRef.current === sessionToClose) activeSessionRef.current = null;
        setDraggingNodeIds(new Set());
        setAbsorbTargetId(null);
        setHoveredFrameId(null);
        onPromoteHoverChange(null);
        if (cancelled || abortedByPinch || pinchSessionActiveRef.current) {
          sessionToClose?.finish();
          return;
        }
        if (moved) {
          if (hoveredPromoteDepth !== null) {
            sessionToClose?.finish();
            onPromoteNodesToAncestor(hoveredPromoteDepth, Array.from(visualDragIds));
          } else if (hoveredAbsorbId !== null) {
            sessionToClose?.finish();
            onAbsorbNodesIntoCard(hoveredAbsorbId, Array.from(visualDragIds));
          } else if (carriedFrameRects.size > 0 && onMoveFrame) {
            const commitNodes = new Map<string, Point>();
            for (const pid of primaryDragIds) {
              const orig = origins.get(pid);
              if (!orig) continue;
              commitNodes.set(pid, {
                x: Math.round(orig.left + latestDelta.x),
                y: Math.round(orig.top + latestDelta.y),
              });
            }
            const commitFrames = new Map<string, Point>();
            const entries = Array.from(carriedFrameRects.entries());
            const [anchorFid, anchorRect] = entries[0];
            const nextAnchorRect: FrameRect = {
              x: Math.round(anchorRect.x + latestDelta.x),
              y: Math.round(anchorRect.y + latestDelta.y),
              w: anchorRect.w,
              h: anchorRect.h,
            };
            const otherFrames = new Map<string, Point>();
            for (const [fid, fr] of entries) {
              const pt = { x: Math.round(fr.x + latestDelta.x), y: Math.round(fr.y + latestDelta.y) };
              commitFrames.set(fid, pt);
              if (fid !== anchorFid) otherFrames.set(fid, pt);
            }
            sessionToClose?.finish({ commitNodes, commitFrames });
            onMoveFrame(anchorFid, nextAnchorRect, commitNodes, otherFrames);
          } else {
            const commitPositions = new Map<string, Point>();
            const frameAssignments = new Map<string, string | null>();
            for (const pid of primaryDragIds) {
              const orig = origins.get(pid);
              if (!orig) continue;
              const p = {
                x: Math.round(orig.left + latestDelta.x),
                y: Math.round(orig.top + latestDelta.y),
              };
              commitPositions.set(pid, p);
              if ((layer.frames?.length ?? 0) > 0) {
                const center = { x: p.x + orig.w / 2, y: p.y + orig.h / 2 };
                frameAssignments.set(pid, findContainingFrameId(center, layer, resolved));
              }
            }
            if (commitPositions.size > 0) {
              sessionToClose?.finish({ commitNodes: commitPositions });
              onCommitMoveNodes(
                commitPositions,
                frameAssignments.size > 0 ? frameAssignments : undefined
              );
            } else {
              sessionToClose?.finish();
            }
          }
        } else {
          sessionToClose?.finish();
          if (!isTouch && !isMultiSelectModifier(ev) && (selectedIdsRef.current.size + useUiTransientStore.getState().selectedFrameIds.size) > 1) {
            onSelectIds(new Set([node.id]));
            useUiTransientStore.getState().clearSelectedFrameIds();
          } else if (isTouch) {
            const now = Date.now();
            const prevTap = lastTouchTapRef.current;
            if (
              prevTap &&
              prevTap.targetId === node.id &&
              now - prevTap.time < 320 &&
              Math.hypot(ev.clientX - prevTap.x, ev.clientY - prevTap.y) < 28
            ) {
              lastTouchTapRef.current = null;
              onStartEdit(node.id);
            } else {
              lastTouchTapRef.current = { time: now, x: ev.clientX, y: ev.clientY, targetId: node.id };
            }
          }
        }
      };

      targetEl.addEventListener("pointermove", onMove);
      targetEl.addEventListener("pointerup", onUp);
      targetEl.addEventListener("pointercancel", onUp);
      targetEl.addEventListener("lostpointercapture", onUp);
    },
    [
      activeOrbRef,
      applyLiveViewport,
      commitViewport,
      edgeOverlayRef,
      edgeSvgRef,
      lastTouchTapRef,
      layerRef,
      notifyGestureTakeover,
      onAbsorbNodesIntoCard,
      onCommitMoveNodes,
      onMoveFrame,
      onPromoteHoverChange,
      onPromoteNodesToAncestor,
      onSelectIds,
      onStampNode,
      onStartEdit,
      parallelSpreadMapRef,
      pinchRef,
      pinchSessionActiveRef,
      resolvedRef,
      selectedIdsRef,
      setSelectedEdgeId,
      snapGuidesRef,
      spaceDownRef,
      stageRef,
      stageSizeRef,
      touchPtsRef,
      viewportRef,
      worldNodeHalfSizesRef,
    ]
  );

  return {
    draggingNodeIds,
    absorbTargetId,
    hoveredFrameId,
    abortNodeDrag,
    handleNodePointerDown,
  };
}
