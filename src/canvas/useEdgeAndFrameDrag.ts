import { useCallback, useEffect, useRef, useState } from "react";
import type { CanvasLayer, CardNode, EdgeItem, OrbKind, PortSide, StageFrame, ViewportState } from "../../shared/types.js";
import {
  pickNearestPortSide,
  resolveDragSourcePortSide,
  type FrameRect,
  type ResolvedLayerGeometry,
} from "../domain/index.js";
import { screenToWorld, type Point } from "../domain/geometry.js";
import { bindCapturedWindowPointer } from "./nodeDragHelpers.js";
import { useFrameInteraction } from "./useFrameInteraction.js";
import type { LiveLinkState } from "./canvasTypes.js";

export interface UseEdgeAndFrameDragParams {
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
  onToggleEdge: (fromId: string, toId: string, fromSide?: PortSide, toSide?: PortSide) => void;
  onSpawnFromPort: (fromNode: CardNode, side: PortSide, dropWorld?: Point) => void;
  onUpdateEdgeLabel: (edgeId: string, label: string) => void;
  onBendEdge: (edgeId: string, bend: { x: number; y: number }) => void;
  onMoveFrame: (
    frameId: string,
    rect: FrameRect,
    carriedNodes: Map<string, Point>,
    carriedFrames?: Map<string, Point>
  ) => void;
  onResizeFrame: (frameId: string, rect: FrameRect) => void;
  onToggleFrameCollapsed?: (frameId: string) => void;
}

export function useEdgeAndFrameDrag({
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
  onToggleEdge,
  onSpawnFromPort,
  onUpdateEdgeLabel,
  onBendEdge,
  onMoveFrame,
  onResizeFrame,
  onToggleFrameCollapsed,
}: UseEdgeAndFrameDragParams) {
  const [liveLink, setLiveLink] = useState<LiveLinkState | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [draggingEdgeId, setDraggingEdgeId] = useState<string | null>(null);
  const [bendPreview, setBendPreview] = useState<{ edgeId: string; bend: Point } | null>(null);
  const [editingEdgeId, setEditingEdgeId] = useState<string | null>(null);
  const [edgeDraft, setEdgeDraft] = useState("");
  const activeLinkDisposeRef = useRef<(() => void) | null>(null);
  const frameUi = useFrameInteraction({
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
  });

  useEffect(() => () => {
    activeLinkDisposeRef.current?.();
    activeLinkDisposeRef.current = null;
  }, []);

  const handleLinkPortDown = useCallback(
    (e: React.PointerEvent, fromNode: CardNode, side: PortSide) => {
      if (e.button !== 0 || spaceDownRef.current) return;
      e.stopPropagation();
      const portEl = e.currentTarget as HTMLElement;
      const stageEl = stageRef.current;
      if (!stageEl) return;
      const isTouch = e.pointerType === "touch";
      const tapSlop = isTouch ? 12 : 6;
      const dragSpawnDist = isTouch ? 28 : 18;

      const stageRect = stageEl.getBoundingClientRect();
      const srcNodeEl = portEl.closest("[data-node-id]") as HTMLElement | null;
      const srcBox = srcNodeEl ? srcNodeEl.getBoundingClientRect() : null;
      const candRects: Array<{ id: string; rect: DOMRect }> = [];
      stageEl.querySelectorAll<HTMLElement>("[data-node-id]").forEach((cand) => {
        const cid = cand.dataset.nodeId;
        if (!cid || cid === fromNode.id) return;
        candRects.push({ id: cid, rect: cand.getBoundingClientRect() });
      });

      const startX = e.clientX;
      const startY = e.clientY;
      let maxDist = 0;
      let lastDist = 0;
      let lastScreen: Point = { x: startX - stageRect.left, y: startY - stageRect.top };
      let currentHovered: string | null = null;
      let currentHoveredSide: PortSide | null = null;
      let currentResolvedSide: PortSide = side;
      let moveRafId: number | null = null;
      let latestEv: PointerEvent | null = null;

      const processMove = (ev: PointerEvent) => {
        if (isTouch && (pinchRef.current || touchPtsRef.current.size >= 2)) {
          activeLinkDisposeRef.current?.();
          activeLinkDisposeRef.current = null;
          setLiveLink(null);
          return;
        }
        const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
        lastDist = dist;
        if (dist > maxDist) maxDist = dist;
        const toScreen: Point = { x: ev.clientX - stageRect.left, y: ev.clientY - stageRect.top };
        lastScreen = toScreen;
        if (maxDist <= tapSlop) return;

        let hitId: string | null = null;
        let hitRect: DOMRect | null = null;
        let bestEdgeDistSq = Infinity;
        let bestCenterDistSq = Infinity;
        for (const cand of candRects) {
          const r = cand.rect;
          if (
            ev.clientX >= r.left - 18 &&
            ev.clientX <= r.right + 18 &&
            ev.clientY >= r.top - 18 &&
            ev.clientY <= r.bottom + 18
          ) {
            const clampedX = Math.max(r.left, Math.min(r.right, ev.clientX));
            const clampedY = Math.max(r.top, Math.min(r.bottom, ev.clientY));
            const edgeDistSq = (ev.clientX - clampedX) ** 2 + (ev.clientY - clampedY) ** 2;
            const cx = (r.left + r.right) / 2;
            const cy = (r.top + r.bottom) / 2;
            const centerDistSq = (ev.clientX - cx) ** 2 + (ev.clientY - cy) ** 2;
            if (
              edgeDistSq < bestEdgeDistSq - 0.5 ||
              (Math.abs(edgeDistSq - bestEdgeDistSq) <= 0.5 && centerDistSq < bestCenterDistSq)
            ) {
              bestEdgeDistSq = edgeDistSq;
              bestCenterDistSq = centerDistSq;
              hitId = cand.id;
              hitRect = r;
            }
          }
        }
        const hitSide: PortSide | null =
          hitId && hitRect
            ? pickNearestPortSide({ x: ev.clientX, y: ev.clientY }, hitRect)
            : null;
        const resolvedFromSide: PortSide = srcBox
          ? resolveDragSourcePortSide(
              srcBox,
              hitRect
                ? { x: (hitRect.left + hitRect.right) / 2, y: (hitRect.top + hitRect.bottom) / 2 }
                : { x: ev.clientX, y: ev.clientY },
              side,
              hitSide,
              hitRect
            )
          : side;
        currentHovered = hitId;
        currentHoveredSide = hitSide;
        currentResolvedSide = resolvedFromSide;
        setLiveLink({
          fromId: fromNode.id,
          side: resolvedFromSide,
          toScreen,
          hoveredId: hitId,
          hoveredSide: hitSide,
          spawnReady: !hitId && dist >= dragSpawnDist,
        });
      };

      activeLinkDisposeRef.current?.();
      activeLinkDisposeRef.current = bindCapturedWindowPointer(
        portEl,
        e.pointerId,
        (ev) => {
          latestEv = ev;
          if (moveRafId !== null) return;
          moveRafId = window.requestAnimationFrame(() => {
            moveRafId = null;
            if (latestEv) processMove(latestEv);
          });
        },
        (_ev, cancelled) => {
          activeLinkDisposeRef.current = null;
          if (moveRafId !== null) {
            window.cancelAnimationFrame(moveRafId);
            moveRafId = null;
            if (!cancelled && latestEv) processMove(latestEv);
          }
          setLiveLink(null);
          if (cancelled) return;
          if (currentHovered) {
            onToggleEdge(fromNode.id, currentHovered, currentResolvedSide, currentHoveredSide ?? undefined);
          } else if (maxDist <= tapSlop) {
            onSpawnFromPort(fromNode, side);
          } else if (lastDist >= dragSpawnDist) {
            const dropWorld = screenToWorld(
              lastScreen.x,
              lastScreen.y,
              viewportRef.current,
              stageRect.width,
              stageRect.height
            );
            onSpawnFromPort(fromNode, currentResolvedSide, dropWorld);
          }
        }
      );
    },
    [onSpawnFromPort, onToggleEdge, pinchRef, spaceDownRef, stageRef, touchPtsRef, viewportRef]
  );

  const openEdgeLabelEdit = (edge: EdgeItem) => {
    setSelectedEdgeId(edge.id);
    setEditingEdgeId(edge.id);
    setEdgeDraft(edge.label || "");
  };

  const commitEdgeLabel = (edgeId: string) => {
    onUpdateEdgeLabel(edgeId, edgeDraft.trim());
    setEditingEdgeId(null);
  };

  const handleEdgeHandleDown = (e: React.PointerEvent, edge: EdgeItem, baseMid: Point) => {
    if (e.button !== 0 || spaceDownRef.current) return;
    e.stopPropagation();
    const handleEl = e.currentTarget as HTMLElement;
    const stageEl = stageRef.current;
    if (!stageEl) return;

    const stageRect = stageEl.getBoundingClientRect();
    const sx = e.clientX;
    const sy = e.clientY;
    let moved = false;
    let latestBend: Point | null = null;
    let bendRafId: number | null = null;

    activeLinkDisposeRef.current?.();
    activeLinkDisposeRef.current = bindCapturedWindowPointer(
      handleEl,
      e.pointerId,
      (ev) => {
        if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) > 3) {
          moved = true;
          setDraggingEdgeId(edge.id);
        }
        if (!moved) return;
        const sc = viewportRef.current.scale;
        latestBend = {
          x: Math.round((ev.clientX - stageRect.left - baseMid.x) / sc),
          y: Math.round((ev.clientY - stageRect.top - baseMid.y) / sc),
        };
        if (bendRafId === null) {
          bendRafId = window.requestAnimationFrame(() => {
            bendRafId = null;
            if (latestBend) setBendPreview({ edgeId: edge.id, bend: latestBend });
          });
        }
      },
      (_ev, cancelled) => {
        activeLinkDisposeRef.current = null;
        if (bendRafId !== null) {
          window.cancelAnimationFrame(bendRafId);
          bendRafId = null;
        }
        setDraggingEdgeId(null);
        setBendPreview(null);
        if (!cancelled && moved && latestBend) onBendEdge(edge.id, latestBend);
      }
    );
  };

  return {
    liveLink,
    selectedEdgeId,
    setSelectedEdgeId,
    draggingEdgeId,
    bendPreview,
    editingEdgeId,
    setEditingEdgeId,
    edgeDraft,
    setEdgeDraft,
    ...frameUi,
    handleLinkPortDown,
    openEdgeLabelEdit,
    commitEdgeLabel,
    handleEdgeHandleDown,
  };
}
