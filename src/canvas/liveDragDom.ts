import type { CanvasLayer, CardNode, EdgeItem, ViewportState } from "../../shared/types.js";
import {
  computeCurvedEdge,
  estimateCardBox,
  worldToScreen,
  type FrameRect,
  type NodeRect,
  type Point,
  type ResolvedLayerGeometry,
  type SnapGuidesState,
  type ZoomLod,
} from "../domain/index.js";
import { computeProxyRenderedEdges } from "./macroEdgeGeometry.js";
import { resolveEdgeHalfSize } from "./canvasGeometry.js";
import type { NodeHalfSize } from "./useNodeSizeObserver.js";

const SVG_NS = "http://www.w3.org/2000/svg";

interface IncidentEdgeBinding {
  edge: EdgeItem;
  fromNode: CardNode;
  toNode: CardNode;
  fromBase: Point;
  toBase: Point;
  fromHalf: { hw: number; hh: number };
  toHalf: { hw: number; hh: number };
  fromEdgeHalf: { hw: number; hh: number };
  toEdgeHalf: { hw: number; hh: number };
  fromMoved: boolean;
  toMoved: boolean;
  spreadWorld: Point | undefined;
  visPath: SVGPathElement | null;
  hitPath: SVGPathElement | null;
  origD: string;
  labelWrap: HTMLElement | null;
  origLabelLeft: string;
  origLabelTop: string;
  handleEl: HTMLElement | null;
  origHandleLeft: string;
  origHandleTop: string;
}

export interface LiveDragSessionParams {
  stageEl: HTMLElement | null;
  edgeSvgEl: SVGSVGElement | null;
  edgeOverlayEl: HTMLElement | null;
  snapGuidesEl: SVGGElement | null;
  movedNodeIds: ReadonlySet<string>;
  movedFrameId?: string;
  movedFrameIds?: ReadonlySet<string>;
  layer: CanvasLayer;
  resolved: ResolvedLayerGeometry;
  worldNodeHalfSizes: ReadonlyMap<string, NodeHalfSize>;
  parallelSpreadMap: ReadonlyMap<string, Point>;
  viewportRef: React.MutableRefObject<ViewportState>;
  stageSizeRef: React.MutableRefObject<{ w: number; h: number }>;
}

export interface LiveDragSession {
  scheduleFrame: (wdx: number, wdy: number, guides: SnapGuidesState | null) => void;
  finish: (opts?: {
    commitNodes?: ReadonlyMap<string, Point>;
    commitFrame?: { id: string; x: number; y: number };
    commitFrames?: ReadonlyMap<string, Point>;
  }) => void;
}

function getWorldHalf(
  node: CardNode,
  worldNodeHalfSizes: ReadonlyMap<string, NodeHalfSize>
): { hw: number; hh: number } {
  const sz = worldNodeHalfSizes.get(node.id);
  if (sz) return { hw: sz.hw, hh: sz.hh };
  const est = estimateCardBox(node);
  return { hw: est.w / 2, hh: est.h / 2 };
}

function renderSnapGuidesDom(
  groupEl: SVGGElement | null,
  guides: SnapGuidesState | null,
  viewport: ViewportState,
  stageW: number,
  stageH: number
): void {
  if (!groupEl) return;
  if (!guides || (guides.vertical.length === 0 && guides.horizontal.length === 0)) {
    if (groupEl.childNodes.length > 0) groupEl.textContent = "";
    return;
  }
  const frag = document.createDocumentFragment();
  for (const wx of guides.vertical) {
    const sx = worldToScreen(wx, 0, viewport, stageW, stageH).x;
    const line = document.createElementNS(SVG_NS, "line");
    line.setAttribute("x1", String(sx));
    line.setAttribute("y1", "0");
    line.setAttribute("x2", String(sx));
    line.setAttribute("y2", String(stageH));
    line.setAttribute("stroke", "var(--accent)");
    line.setAttribute("stroke-width", "1");
    line.setAttribute("stroke-dasharray", "4 4");
    line.setAttribute("opacity", "0.55");
    frag.appendChild(line);
  }
  for (const wy of guides.horizontal) {
    const sy = worldToScreen(0, wy, viewport, stageW, stageH).y;
    const line = document.createElementNS(SVG_NS, "line");
    line.setAttribute("x1", "0");
    line.setAttribute("y1", String(sy));
    line.setAttribute("x2", String(stageW));
    line.setAttribute("y2", String(sy));
    line.setAttribute("stroke", "var(--accent)");
    line.setAttribute("stroke-width", "1");
    line.setAttribute("stroke-dasharray", "4 4");
    line.setAttribute("opacity", "0.55");
    frag.appendChild(line);
  }
  groupEl.textContent = "";
  groupEl.appendChild(frag);
}

/**
 * Zero-React-rerender drag compositor:
 * - GPU-translates dragged card/frame DOM nodes via `translate3d(wdx, wdy, 0)` inside a single coalesced rAF
 * - Recomputes & patches ONLY incident SVG edges + overlays touching the moved node set
 * - Paints snap alignment guides directly into the dedicated SVG `<g>` layer
 */
export function createLiveDragSession(params: LiveDragSessionParams): LiveDragSession {
  const {
    stageEl,
    edgeSvgEl,
    edgeOverlayEl,
    snapGuidesEl,
    movedNodeIds,
    movedFrameId,
    movedFrameIds,
    layer,
    resolved,
    worldNodeHalfSizes,
    parallelSpreadMap,
    viewportRef,
    stageSizeRef,
  } = params;

  const nodeEls = new Map<string, HTMLElement>();
  if (stageEl) {
    for (const id of movedNodeIds) {
      const el = stageEl.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`);
      if (el) nodeEls.set(id, el);
    }
  }
  const frameEls = new Map<string, HTMLElement>();
  if (stageEl) {
    if (movedFrameId) {
      const el = stageEl.querySelector<HTMLElement>(`[data-frame-id="${CSS.escape(movedFrameId)}"]`);
      if (el) frameEls.set(movedFrameId, el);
    }
    if (movedFrameIds) {
      for (const fid of movedFrameIds) {
        if (frameEls.has(fid)) continue;
        const el = stageEl.querySelector<HTMLElement>(`[data-frame-id="${CSS.escape(fid)}"]`);
        if (el) frameEls.set(fid, el);
      }
    }
  }
  const movedFrameSet = new Set<string>();
  if (movedFrameId) movedFrameSet.add(movedFrameId);
  if (movedFrameIds) {
    for (const fid of movedFrameIds) movedFrameSet.add(fid);
  }
  const zoomLod = (stageEl?.getAttribute("data-zoom-lod") as ZoomLod | null) ?? "detail";
  const macroBindings = new Map<
    string,
    { pathEl: SVGPathElement; origD: string; badgeEl: HTMLElement | null; origLeft: string; origTop: string }
  >();
  if (edgeSvgEl) {
    edgeSvgEl.querySelectorAll<SVGPathElement>("path[data-macro-edge-id]").forEach((pathEl) => {
      const mid = pathEl.getAttribute("data-macro-edge-id");
      if (!mid) return;
      const badgeEl =
        edgeOverlayEl?.querySelector<HTMLElement>(`[data-macro-badge-id="${CSS.escape(mid)}"]`) ?? null;
      macroBindings.set(mid, {
        pathEl,
        origD: pathEl.getAttribute("d") ?? "",
        badgeEl,
        origLeft: badgeEl?.style.left ?? "",
        origTop: badgeEl?.style.top ?? "",
      });
    });
  }

  const nodeMap = new Map(layer.nodes.map((n) => [n.id, n]));
  const isMacroRelevant = (() => {
    if (macroBindings.size === 0) return false;
    if (movedFrameSet.size > 0 || zoomLod !== "detail") return true;
    const frameById = new Map((layer.frames ?? []).map((f) => [f.id, f]));
    for (const nid of movedNodeIds) {
      const n = nodeMap.get(nid);
      if (n?.frameId) {
        let cur: string | undefined = n.frameId;
        const seen = new Set<string>();
        while (cur && !seen.has(cur)) {
          seen.add(cur);
          const f = frameById.get(cur);
          if (!f) break;
          if (f.collapsed) return true;
          cur = f.parentFrameId;
        }
      }
    }
    return false;
  })();
  const incidentEdges: IncidentEdgeBinding[] = [];
  for (const edge of resolved.allEdges) {
    const fromMoved = movedNodeIds.has(edge.from);
    const toMoved = movedNodeIds.has(edge.to);
    if (!fromMoved && !toMoved) continue;
    const fromNode = nodeMap.get(edge.from);
    const toNode = nodeMap.get(edge.to);
    if (!fromNode || !toNode) continue;
    const fromRect = resolved.rects.get(edge.from);
    const toRect = resolved.rects.get(edge.to);
    const escId = CSS.escape(edge.id);
    const edgeGroup = edgeSvgEl?.querySelector<SVGGElement>(`g[data-edge-id="${escId}"]`) ?? null;
    const visPath = edgeGroup?.querySelector<SVGPathElement>(".df-edge-vis") ?? null;
    const hitPath = edgeGroup?.querySelector<SVGPathElement>(".df-edge-hit") ?? null;
    const labelWrap =
      edgeOverlayEl?.querySelector<HTMLElement>(`[data-edge-label-id="${escId}"]`) ?? null;
    const handleEl =
      edgeOverlayEl?.querySelector<HTMLElement>(`[data-edge-handle-id="${escId}"]`) ?? null;
    incidentEdges.push({
      edge,
      fromNode,
      toNode,
      fromBase: fromRect ? { x: fromRect.left, y: fromRect.top } : { x: fromNode.x, y: fromNode.y },
      toBase: toRect ? { x: toRect.left, y: toRect.top } : { x: toNode.x, y: toNode.y },
      fromHalf: getWorldHalf(fromNode, worldNodeHalfSizes),
      toHalf: getWorldHalf(toNode, worldNodeHalfSizes),
      fromEdgeHalf: resolveEdgeHalfSize(fromNode, worldNodeHalfSizes, zoomLod !== "detail"),
      toEdgeHalf: resolveEdgeHalfSize(toNode, worldNodeHalfSizes, zoomLod !== "detail"),
      fromMoved,
      toMoved,
      spreadWorld: parallelSpreadMap.get(edge.id),
      visPath,
      hitPath,
      origD: visPath?.getAttribute("d") ?? "",
      labelWrap,
      origLabelLeft: labelWrap?.style.left ?? "",
      origLabelTop: labelWrap?.style.top ?? "",
      handleEl,
      origHandleLeft: handleEl?.style.left ?? "",
      origHandleTop: handleEl?.style.top ?? "",
    });
  }

  let rafId: number | null = null;
  let pending: { wdx: number; wdy: number; guides: SnapGuidesState | null } | null = null;
  let finished = false;

  const updateIncidentEdges = (wdx: number, wdy: number) => {
    if (incidentEdges.length === 0 && macroBindings.size === 0) return;
    const vp = viewportRef.current;
    const { w: stageW, h: stageH } = stageSizeRef.current;
    for (const item of incidentEdges) {
      const ax = item.fromBase.x + (item.fromMoved ? wdx : 0);
      const ay = item.fromBase.y + (item.fromMoved ? wdy : 0);
      const bx = item.toBase.x + (item.toMoved ? wdx : 0);
      const by = item.toBase.y + (item.toMoved ? wdy : 0);
      const fromPt = worldToScreen(ax + item.fromHalf.hw, ay + item.fromHalf.hh, vp, stageW, stageH);
      const toPt = worldToScreen(bx + item.toHalf.hw, by + item.toHalf.hh, vp, stageW, stageH);
      const bendScreen = item.edge.bend
        ? { x: item.edge.bend.x * vp.scale, y: item.edge.bend.y * vp.scale }
        : null;
      const spreadScreen =
        !bendScreen && item.spreadWorld
          ? { x: item.spreadWorld.x * vp.scale, y: item.spreadWorld.y * vp.scale }
          : null;
      const geom = computeCurvedEdge(
        fromPt,
        toPt,
        item.fromEdgeHalf.hw * vp.scale,
        item.fromEdgeHalf.hh * vp.scale,
        item.toEdgeHalf.hw * vp.scale,
        item.toEdgeHalf.hh * vp.scale,
        item.edge.routing ?? "curve",
        item.edge.fromSide,
        item.edge.toSide,
        bendScreen,
        spreadScreen,
        vp.scale
      );
      if (!geom) continue;
      if (item.visPath) item.visPath.setAttribute("d", geom.path);
      if (item.hitPath) item.hitPath.setAttribute("d", geom.path);
      if (item.labelWrap) {
        item.labelWrap.style.left = `${geom.mid.x}px`;
        item.labelWrap.style.top = `${geom.mid.y}px`;
      }
      if (item.handleEl) {
        item.handleEl.style.left = `${geom.mid.x}px`;
        item.handleEl.style.top = `${geom.mid.y}px`;
      }
    }
    if (macroBindings.size > 0 && isMacroRelevant) {
      const shiftedRects = new Map<string, NodeRect>(resolved.rects);
      for (const nid of movedNodeIds) {
        const base = shiftedRects.get(nid);
        if (base) {
          shiftedRects.set(nid, {
            ...base,
            left: base.left + wdx,
            right: base.right + wdx,
            top: base.top + wdy,
            bottom: base.bottom + wdy,
            cx: base.cx + wdx,
            cy: base.cy + wdy,
          });
        }
      }
      const shiftedFrameRects = new Map<string, FrameRect>(resolved.frameRects);
      for (const fid of movedFrameSet) {
        const fr = shiftedFrameRects.get(fid);
        if (fr) {
          shiftedFrameRects.set(fid, { ...fr, x: fr.x + wdx, y: fr.y + wdy });
        }
      }
      const { renderedMacroEdges } = computeProxyRenderedEdges({
        layer,
        zoomLod,
        nodeMap,
        resolvedRects: shiftedRects,
        resolvedFrameRects: shiftedFrameRects,
        worldNodeHalfSizes,
        viewport: vp,
        stageSize: { w: stageW, h: stageH },
      });
      for (const me of renderedMacroEdges) {
        const bind = macroBindings.get(me.id);
        if (!bind) continue;
        bind.pathEl.setAttribute("d", me.geom.path);
        if (bind.badgeEl) {
          bind.badgeEl.style.left = `${me.geom.mid.x}px`;
          bind.badgeEl.style.top = `${me.geom.mid.y}px`;
        }
      }
    }
  };

  const paintFrame = (wdx: number, wdy: number, guides: SnapGuidesState | null) => {
    const isMoving = wdx !== 0 || wdy !== 0;
    const nodeTransform = !isMoving
      ? ""
      : frameEls.size > 0
        ? `translate3d(${wdx}px, ${wdy}px, 0)`
        : `translate3d(${wdx}px, ${wdy}px, 0) scale(1.016)`;
    nodeEls.forEach((el) => {
      el.style.transform = nodeTransform;
    });
    frameEls.forEach((el) => {
      el.style.transform = isMoving ? `translate3d(${wdx}px, ${wdy}px, 0)` : "";
    });
    updateIncidentEdges(wdx, wdy);
    const { w: stageW, h: stageH } = stageSizeRef.current;
    renderSnapGuidesDom(snapGuidesEl, guides, viewportRef.current, stageW, stageH);
  };

  return {
    scheduleFrame(wdx, wdy, guides) {
      if (finished) return;
      pending = { wdx, wdy, guides };
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (finished || !pending) return;
        const cur = pending;
        pending = null;
        paintFrame(cur.wdx, cur.wdy, cur.guides);
      });
    },

    finish(opts) {
      if (finished) return;
      finished = true;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (snapGuidesEl && snapGuidesEl.childNodes.length > 0) {
        snapGuidesEl.textContent = "";
      }

      const commitNodes = opts?.commitNodes;
      const commitFrame = opts?.commitFrame;
      const commitFrames = opts?.commitFrames;
      if (commitNodes || commitFrame || commitFrames) {
        nodeEls.forEach((el, id) => {
          const finalPos = commitNodes?.get(id);
          if (finalPos) {
            el.style.left = `${finalPos.x}px`;
            el.style.top = `${finalPos.y}px`;
          }
          el.style.transform = "";
        });
        frameEls.forEach((el, fid) => {
          const fp = commitFrames?.get(fid) ?? (commitFrame && commitFrame.id === fid ? commitFrame : null);
          if (fp) {
            el.style.left = `${fp.x}px`;
            el.style.top = `${fp.y}px`;
          }
          el.style.transform = "";
        });
        if (pending) updateIncidentEdges(pending.wdx, pending.wdy);
      } else {
        nodeEls.forEach((el) => {
          el.style.transform = "";
        });
        frameEls.forEach((el) => {
          el.style.transform = "";
        });
        for (const item of incidentEdges) {
          if (item.origD) {
            if (item.visPath) item.visPath.setAttribute("d", item.origD);
            if (item.hitPath) item.hitPath.setAttribute("d", item.origD);
          }
          if (item.labelWrap) {
            item.labelWrap.style.left = item.origLabelLeft;
            item.labelWrap.style.top = item.origLabelTop;
          }
          if (item.handleEl) {
            item.handleEl.style.left = item.origHandleLeft;
            item.handleEl.style.top = item.origHandleTop;
          }
        }
        macroBindings.forEach((bind) => {
          if (bind.origD) bind.pathEl.setAttribute("d", bind.origD);
          if (bind.badgeEl) {
            bind.badgeEl.style.left = bind.origLeft;
            bind.badgeEl.style.top = bind.origTop;
          }
        });
      }
      pending = null;
    },
  };
}
