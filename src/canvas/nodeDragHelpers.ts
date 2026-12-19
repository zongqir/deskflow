import type { CanvasLayer, CardNode, ViewportState } from "../../shared/types.js";
import {
  buildFrameMap,
  findFrameContainingPoint,
  getFrameAncestors,
  getFrameSubtreeFrameIds,
  rectsIntersect,
  type NodeRect,
  type Point,
  type Rect,
  type ResolvedLayerGeometry,
} from "../domain/index.js";

/** Capture pointer on element (best-effort) and bind window move/up/cancel filtered by pointerId */
export function bindCapturedWindowPointer(
  el: HTMLElement,
  pointerId: number,
  onMove: (ev: PointerEvent) => void,
  onEnd: (ev: PointerEvent) => void
): void {
  try {
    el.setPointerCapture(pointerId);
  } catch {
    // Fallback to window listeners when pointer capture is unavailable
  }
  const handleMove = (ev: PointerEvent) => {
    if (ev.pointerId === pointerId) onMove(ev);
  };
  const handleEnd = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    window.removeEventListener("pointermove", handleMove);
    window.removeEventListener("pointerup", handleEnd);
    window.removeEventListener("pointercancel", handleEnd);
    try {
      if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
    } catch {
      // ignore
    }
    onEnd(ev);
  };
  window.addEventListener("pointermove", handleMove);
  window.addEventListener("pointerup", handleEnd);
  window.addEventListener("pointercancel", handleEnd);
}

/** Collect all canvas node IDs intersecting a stage-local marquee rectangle */
export function collectMarqueeNodeIds(
  stageEl: HTMLElement,
  stageRect: DOMRect,
  box: Rect
): Set<string> {
  const hits = new Set<string>();
  stageEl.querySelectorAll<HTMLElement>("[data-node-id]").forEach((el) => {
    const id = el.dataset.nodeId;
    if (!id) return;
    const r = el.getBoundingClientRect();
    const localRect: Rect = {
      left: r.left - stageRect.left,
      top: r.top - stageRect.top,
      right: r.right - stageRect.left,
      bottom: r.bottom - stageRect.top,
    };
    if (rectsIntersect(box, localRect)) hits.add(id);
  });
  return hits;
}

/**
 * Collect both StageFrame IDs and CardNode IDs hit by a stage-local marquee rectangle:
 * - Folded frames hit on any intersection.
 * - Expanded frames hit when fully enclosed OR when the marquee touches their top header bar
 *   (dragging strictly inside a frame body selects only inner cards, never hijacking the frame).
 * - Cards already covered by a selected frame's subtree are omitted from `nodeIds` to avoid double-counting.
 */
export function collectMarqueeSelection(
  stageEl: HTMLElement,
  stageRect: DOMRect,
  box: Rect,
  layer: CanvasLayer
): { nodeIds: Set<string>; frameIds: Set<string> } {
  const rawFrameIds = new Set<string>();
  stageEl.querySelectorAll<HTMLElement>("[data-frame-id]").forEach((el) => {
    const fid = el.dataset.frameId;
    if (!fid) return;
    const r = el.getBoundingClientRect();
    const fRect: Rect = {
      left: r.left - stageRect.left,
      top: r.top - stageRect.top,
      right: r.right - stageRect.left,
      bottom: r.bottom - stageRect.top,
    };
    if (el.dataset.folded === "true") {
      if (rectsIntersect(box, fRect)) rawFrameIds.add(fid);
      return;
    }
    const enclosed =
      box.left <= fRect.left &&
      box.right >= fRect.right &&
      box.top <= fRect.top &&
      box.bottom >= fRect.bottom;
    if (enclosed) {
      rawFrameIds.add(fid);
      return;
    }
    const barEl = el.querySelector<HTMLElement>(':scope > [data-testid="stage-frame-bar"]');
    if (barEl) {
      const br = barEl.getBoundingClientRect();
      const barRect: Rect = {
        left: br.left - stageRect.left,
        top: br.top - stageRect.top,
        right: br.right - stageRect.left,
        bottom: br.bottom - stageRect.top,
      };
      if (rectsIntersect(box, barRect)) rawFrameIds.add(fid);
    }
  });

  const frames = layer.frames ?? [];
  const frameById = buildFrameMap(frames);
  const frameIds = new Set<string>();
  for (const fid of rawFrameIds) {
    const hasSelectedAncestor = getFrameAncestors(fid, frameById).some((aid) => rawFrameIds.has(aid));
    if (!hasSelectedAncestor) frameIds.add(fid);
  }

  const coveredSubtreeFrameIds = new Set<string>();
  for (const fid of frameIds) {
    for (const sid of getFrameSubtreeFrameIds(fid, frames)) {
      coveredSubtreeFrameIds.add(sid);
    }
  }

  const nodeById = new Map(layer.nodes.map((n) => [n.id, n]));
  const rawNodes = collectMarqueeNodeIds(stageEl, stageRect, box);
  const nodeIds = new Set<string>();
  for (const nid of rawNodes) {
    const n = nodeById.get(nid);
    if (n?.frameId && coveredSubtreeFrameIds.has(n.frameId)) continue;
    nodeIds.add(nid);
  }
  return { nodeIds, frameIds };
}

export function findContainingFrameId(
  center: Point,
  layer: CanvasLayer,
  resolved: ResolvedLayerGeometry
): string | null {
  return findFrameContainingPoint(center, layer, resolved.frameRects);
}

export function hitTestBreadcrumbDepth(clientX: number, clientY: number): number | null {
  if (clientY > 88) return null;
  let foundDepth: number | null = null;
  document.querySelectorAll<HTMLElement>("[data-crumb-depth]").forEach((el) => {
    const r = el.getBoundingClientRect();
    if (
      clientX >= r.left - 10 &&
      clientX <= r.right + 10 &&
      clientY >= r.top - 10 &&
      clientY <= r.bottom + 10
    ) {
      const parsed = Number(el.dataset.crumbDepth);
      if (!Number.isNaN(parsed)) foundDepth = parsed;
    }
  });
  return foundDepth;
}

export function hitTestAbsorbCardId(
  stageEl: HTMLElement | null,
  clientX: number,
  clientY: number,
  excludeIds: ReadonlySet<string>
): string | null {
  if (!stageEl) return null;
  let found: string | null = null;
  stageEl.querySelectorAll<HTMLElement>("[data-node-id]").forEach((cand) => {
    const cid = cand.dataset.nodeId;
    if (!cid || excludeIds.has(cid)) return;
    const r = cand.getBoundingClientRect();
    if (
      clientX >= r.left - 6 &&
      clientX <= r.right + 6 &&
      clientY >= r.top - 6 &&
      clientY <= r.bottom + 6
    ) {
      found = cid;
    }
  });
  return found;
}

/** Build clean single-track drag selection snapshot (selected cards + non-selected snap targets) */
export function buildDragSelectionSnapshot(
  dragSet: ReadonlySet<string>,
  layer: CanvasLayer,
  resolved: ResolvedLayerGeometry
): {
  nodeMap: Map<string, CardNode>;
  primaryDragIds: string[];
  visualDragIds: Set<string>;
  origins: Map<string, NodeRect>;
  otherRects: NodeRect[];
} {
  const nodeMap = new Map(layer.nodes.map((n) => [n.id, n]));
  const primaryDragIds = Array.from(dragSet).filter((id) => nodeMap.has(id));
  const visualDragIds = new Set<string>(primaryDragIds);

  const origins = new Map<string, NodeRect>();
  for (const id of visualDragIds) {
    const r = resolved.rects.get(id);
    if (r) origins.set(id, r);
  }

  const otherRects: NodeRect[] = [];
  for (const n of layer.nodes) {
    if (visualDragIds.has(n.id)) continue;
    const r = resolved.rects.get(n.id);
    if (r) otherRects.push(r);
  }

  return { nodeMap, primaryDragIds, visualDragIds, origins, otherRects };
}

export function translateRect(r: NodeRect, dx: number, dy: number): NodeRect {
  return {
    left: r.left + dx,
    top: r.top + dy,
    right: r.right + dx,
    bottom: r.bottom + dy,
    w: r.w,
    h: r.h,
    cx: r.cx + dx,
    cy: r.cy + dy,
  };
}

/** Touch guard: swiping across an unselected card pans the canvas instead of accidentally dragging it */
export function startTouchPanGuard(params: {
  targetEl: HTMLElement;
  startX: number;
  startY: number;
  nodeId: string;
  viewportRef: React.MutableRefObject<ViewportState>;
  touchPtsRef: React.MutableRefObject<Map<number, Point>>;
  pinchRef: React.MutableRefObject<unknown>;
  pinchSessionActiveRef: React.MutableRefObject<boolean>;
  lastTouchTapRef: React.MutableRefObject<{
    time: number;
    x: number;
    y: number;
    targetId: string | null;
  } | null>;
  applyLiveViewport: (next: ViewportState) => void;
  commitViewport: (next?: ViewportState) => void;
  notifyGestureTakeover: () => void;
  onSelectIds: (ids: Set<string>) => void;
}): void {
  const {
    targetEl,
    startX,
    startY,
    nodeId,
    viewportRef,
    touchPtsRef,
    pinchRef,
    pinchSessionActiveRef,
    lastTouchTapRef,
    applyLiveViewport,
    commitViewport,
    notifyGestureTakeover,
    onSelectIds,
  } = params;
  const startVp = { ...viewportRef.current };
  let panned = false;
  let abortedByPinch = false;
  let panRafId: number | null = null;
  let latestPanVp: ViewportState | null = null;

  const onMove = (ev: PointerEvent) => {
    if (pinchRef.current || pinchSessionActiveRef.current || touchPtsRef.current.size >= 2) {
      abortedByPinch = true;
      return;
    }
    if (abortedByPinch) return;
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    if (!panned && Math.hypot(dx, dy) > 8) {
      panned = true;
      notifyGestureTakeover();
    }
    if (panned) {
      latestPanVp = { ...startVp, x: startVp.x + dx, y: startVp.y + dy };
      if (panRafId === null) {
        panRafId = window.requestAnimationFrame(() => {
          panRafId = null;
          if (latestPanVp && !abortedByPinch) applyLiveViewport(latestPanVp);
        });
      }
    }
  };
  const onUp = (ev: PointerEvent) => {
    targetEl.removeEventListener("pointermove", onMove);
    targetEl.removeEventListener("pointerup", onUp);
    targetEl.removeEventListener("pointercancel", onUp);
    if (panRafId !== null) {
      window.cancelAnimationFrame(panRafId);
      panRafId = null;
    }
    if (panned && latestPanVp && !abortedByPinch) {
      commitViewport(latestPanVp);
    } else if (!panned && !abortedByPinch && !pinchSessionActiveRef.current) {
      lastTouchTapRef.current = { time: Date.now(), x: ev.clientX, y: ev.clientY, targetId: nodeId };
      onSelectIds(new Set([nodeId]));
    }
  };
  targetEl.addEventListener("pointermove", onMove);
  targetEl.addEventListener("pointerup", onUp);
  targetEl.addEventListener("pointercancel", onUp);
}
