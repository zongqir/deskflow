import type { CanvasLayer, CardNode, EdgeItem, OrbKind, StageFrame } from "../../shared/types.js";
import { getOrbSpecs } from "../../shared/orbSpecs.js";
import { getLocale, type Locale } from "../../shared/i18n/index.js";
import type { CardBoxSize, NodeRect } from "./cardBox.js";
import { isNodeVisibleInFocus } from "./causalGraph.js";
import { clamp, type Point } from "./coordinates.js";
import { computeCurvedEdge, computeParallelSpreadMap } from "./edgeRouting.js";
import { buildFrameMap, isFrameHiddenByAncestor, isNodeHiddenByCollapsedFrame } from "./frameTree.js";
import { resolveNodeFoldState, type FoldedBranchStats } from "./nodeFold.js";
import { resolveLayerGeometry, type FrameRect } from "./layerGeometry.js";
import {
  applyFoldPillEdgeClearance,
  computeProxyEdgePartition,
  estimateFoldPillReach,
  frameRectToNodeRect,
  type EdgeProxyEndpoint,
} from "./stageOverview.js";

export interface ExportBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface ExportNodeItem {
  node: CardNode;
  rect: NodeRect;
  x: number;
  y: number;
  dimmed: boolean;
}

export interface ExportFrameItem {
  frame: StageFrame;
  rect: FrameRect;
  x: number;
  y: number;
  w: number;
  h: number;
  dimmed: boolean;
}

export interface ExportEdgeItem {
  edge: EdgeItem;
  path: string;
  mid: Point;
  done: boolean;
  isTree: boolean;
  dimmed: boolean;
  isMacro?: boolean;
  hasBlocked?: boolean;
  macroCount?: number;
}

export interface ExportLegendItem {
  kind: Exclude<OrbKind, "reset">;
  label: string;
}

export interface ExportLegendLayout {
  items: ExportLegendItem[];
  y: number;
  height: number;
}

export interface LayerExportScene {
  bounds: ExportBounds;
  pixelRatio: number;
  nodes: ExportNodeItem[];
  frames: ExportFrameItem[];
  edges: ExportEdgeItem[];
  legend: ExportLegendLayout | null;
}

export function collectExportLegendItems(
  exportNodes: ReadonlyArray<ExportNodeItem>,
  locale: Locale = getLocale()
): ExportLegendItem[] {
  const activeNodes = exportNodes.filter((n) => !n.dimmed);
  const sample = activeNodes.length > 0 ? activeNodes : exportNodes;
  const used = new Set<Exclude<OrbKind, "reset">>();

  for (const { node } of sample) {
    if (node.weight === 1) used.add("core");
    else if (node.weight === -1) used.add("recede");
    if (node.done) used.add("done");
    else if (node.flow === "active") used.add("active");
    else if (node.flow === "fuzzy") used.add("fuzzy");
    else if (node.flow === "waiting") used.add("waiting");
  }

  const out: ExportLegendItem[] = [];
  for (const spec of getOrbSpecs(locale)) {
    if (spec.kind === "reset") continue;
    if (used.has(spec.kind)) {
      out.push({ kind: spec.kind, label: spec.shortLabel });
    }
  }
  return out;
}

export function computeExportLegendLayout(
  items: ReadonlyArray<ExportLegendItem>,
  canvasWidth: number,
  contentBottom: number
): ExportLegendLayout | null {
  if (items.length === 0) return null;
  const availW = Math.max(120, canvasWidth - 32);
  let rows = 1;
  let curW = 0;
  const itemWidth = 54;
  const gapX = 14;
  for (const _item of items) {
    const need = curW === 0 ? itemWidth : itemWidth + gapX;
    if (curW > 0 && curW + need > availW) {
      rows += 1;
      curW = itemWidth;
    } else {
      curW += need;
    }
  }
  const height = 10 + rows * 20 + 8;
  return {
    items: [...items],
    y: Math.max(0, contentBottom - 12),
    height,
  };
}

export interface BuildLayerExportSceneParams {
  layer: CanvasLayer;
  measuredSizes?: ReadonlyMap<string, CardBoxSize>;
  focusOnly?: boolean;
  spotlightChain?: { nodeIds: Set<string>; edgeIds: Set<string> } | null;
  padding?: number;
  targetDpr?: number;
  maxPixelDim?: number;
  maxTotalPixels?: number;
}

function isNodeVisible(
  node: CardNode,
  focusOnly: boolean,
  spotlightChain: { nodeIds: Set<string>; edgeIds: Set<string> } | null,
  foldedStats?: FoldedBranchStats | null
): boolean {
  return isNodeVisibleInFocus(node, focusOnly, spotlightChain, focusOnly ? "focus" : "all", null, foldedStats);
}

function resolveProxyEndpointRect(
  ep: EdgeProxyEndpoint,
  rects: ReadonlyMap<string, NodeRect>,
  frameRects: ReadonlyMap<string, FrameRect>
): NodeRect | null {
  if (ep.kind === "frame") {
    const fr = frameRects.get(ep.id);
    return fr ? frameRectToNodeRect(fr) : null;
  }
  return rects.get(ep.id) ?? null;
}

function computeExportProxyGeom(
  me: ReturnType<typeof computeProxyEdgePartition>["macroEdges"][number],
  rects: ReadonlyMap<string, NodeRect>,
  frameRects: ReadonlyMap<string, FrameRect>,
  statsByCollapsedId: ReadonlyMap<string, FoldedBranchStats>,
  macroPairSet: ReadonlySet<string>,
  offsetX = 0,
  offsetY = 0
) {
  const rawFrom = resolveProxyEndpointRect(me.from, rects, frameRects);
  const rawTo = resolveProxyEndpointRect(me.to, rects, frameRects);
  if (!rawFrom || !rawTo) return null;
  const aRect =
    me.from.kind === "node"
      ? applyFoldPillEdgeClearance(rawFrom, rawTo, statsByCollapsedId.get(me.from.id))
      : rawFrom;
  const bRect =
    me.to.kind === "node"
      ? applyFoldPillEdgeClearance(rawTo, rawFrom, statsByCollapsedId.get(me.to.id))
      : rawTo;
  const isBidir = macroPairSet.has(`${me.to.kind}:${me.to.id}->${me.from.kind}:${me.from.id}`);
  const dx = bRect.cx - aRect.cx;
  const dy = bRect.cy - aRect.cy;
  const len = Math.hypot(dx, dy) || 1;
  const spread = isBidir ? { x: (-dy / len) * 10, y: (dx / len) * 10 } : null;
  const geom = computeCurvedEdge(
    { x: aRect.cx - offsetX, y: aRect.cy - offsetY },
    { x: bRect.cx - offsetX, y: bRect.cy - offsetY },
    aRect.w / 2,
    aRect.h / 2,
    bRect.w / 2,
    bRect.h / 2,
    "curve",
    undefined,
    undefined,
    null,
    spread,
    1
  );
  if (!geom) return null;
  const span = Math.hypot(
    Math.max(0, Math.abs(dx) - aRect.w / 2 - bRect.w / 2),
    Math.max(0, Math.abs(dy) - aRect.h / 2 - bRect.h / 2)
  );
  return { geom, span };
}

/**
 * Compute adaptive pixel ratio so normal boards export sharp @2x PNGs
 * while massive 120+ node boards stay bounded below browser OOM thresholds.
 */
export function computeSafeExportPixelRatio(
  width: number,
  height: number,
  targetDpr = 2,
  maxPixelDim = 4096,
  maxTotalPixels = 12_000_000
): number {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const desired = clamp(targetDpr, 1, 2);
  const dimCap = maxPixelDim / Math.max(safeW, safeH);
  const areaCap = Math.sqrt(maxTotalPixels / (safeW * safeH));
  return Number(clamp(Math.min(desired, dimCap, areaCap), 0.5, 2).toFixed(3));
}

/**
 * Build a scale=1, world-aligned export scene covering every node, stage frame,
 * and edge bend/label in the current layer with adaptive padding and OOM bounds.
 */
export function buildLayerExportScene({
  layer,
  measuredSizes,
  focusOnly = false,
  spotlightChain = null,
  padding = 48,
  targetDpr = 2,
  maxPixelDim = 4096,
  maxTotalPixels = 12_000_000,
}: BuildLayerExportSceneParams): LayerExportScene | null {
  const frames = layer.frames ?? [];
  if (layer.nodes.length === 0 && frames.length === 0) return null;

  const resolved = resolveLayerGeometry(layer, measuredSizes);
  const parallelSpreadMap = computeParallelSpreadMap(layer, resolved.allEdges, resolved.rects);
  const nodeMap = new Map(layer.nodes.map((n) => [n.id, n]));

  let minLeft = Infinity;
  let minTop = Infinity;
  let maxRight = -Infinity;
  let maxBottom = -Infinity;

  const expand = (l: number, t: number, r: number, b: number) => {
    if (l < minLeft) minLeft = l;
    if (t < minTop) minTop = t;
    if (r > maxRight) maxRight = r;
    if (b > maxBottom) maxBottom = b;
  };

  const frameById = buildFrameMap(frames);
  const nodeFold = resolveNodeFoldState(layer);
  const proxyPartition = computeProxyEdgePartition(layer, "detail");
  const edgeById = new Map(layer.edges.map((e) => [e.id, e]));
  const visibleNodeIds = new Set<string>();
  for (const n of layer.nodes) {
    if (!isNodeHiddenByCollapsedFrame(n, frameById) && !nodeFold.hiddenNodeIds.has(n.id)) {
      visibleNodeIds.add(n.id);
    }
  }
  for (const [id, r] of resolved.rects.entries()) {
    if (!visibleNodeIds.has(id)) continue;
    let l = r.left;
    let rightEdge = r.right;
    const stats = nodeFold.statsByCollapsedId.get(id);
    if (stats) {
      for (const side of stats.sides) {
        const reach = estimateFoldPillReach(side);
        if (side.side === "left") l = Math.min(l, r.left - reach);
        else rightEdge = Math.max(rightEdge, r.right + reach);
      }
    }
    expand(l, r.top, rightEdge, r.bottom);
  }
  for (const [fid, fr] of resolved.frameRects.entries()) {
    if (isFrameHiddenByAncestor(fid, frameById)) continue;
    expand(fr.x, fr.y, fr.x + fr.w, fr.y + fr.h);
  }

  // First pass: check normal + proxy edge midpoints/labels in world space so wide bends stay inside bounds
  for (const edge of resolved.allEdges) {
    if (proxyPartition.hiddenDetailEdgeIds.has(edge.id)) continue;
    if (!visibleNodeIds.has(edge.from) || !visibleNodeIds.has(edge.to)) continue;
    const aRect = resolved.rects.get(edge.from);
    const bRect = resolved.rects.get(edge.to);
    if (!aRect || !bRect) continue;
    const spreadVec = !edge.bend ? (parallelSpreadMap.get(edge.id) ?? null) : null;
    const geom = computeCurvedEdge(
      { x: aRect.cx, y: aRect.cy },
      { x: bRect.cx, y: bRect.cy },
      aRect.w / 2,
      aRect.h / 2,
      bRect.w / 2,
      bRect.h / 2,
      edge.routing ?? "curve",
      edge.fromSide,
      edge.toSide,
      edge.bend ?? null,
      spreadVec,
      1
    );
    if (!geom) continue;
    const padX = edge.label ? Math.max(44, edge.label.length * 7 + 16) : 14;
    const padY = 16;
    expand(geom.mid.x - padX, geom.mid.y - padY, geom.mid.x + padX, geom.mid.y + padY);
  }

  const macroPairSet = new Set(
    proxyPartition.macroEdges.map((m) => `${m.from.kind}:${m.from.id}->${m.to.kind}:${m.to.id}`)
  );
  for (const me of proxyPartition.macroEdges) {
    const res = computeExportProxyGeom(
      me, resolved.rects, resolved.frameRects, nodeFold.statsByCollapsedId, macroPairSet
    );
    if (!res) continue;
    const lbl = me.count > 1 ? `×${me.count}` : me.labels[0];
    const padX = lbl ? Math.max(36, lbl.length * 7 + 16) : 14;
    expand(res.geom.mid.x - padX, res.geom.mid.y - 16, res.geom.mid.x + padX, res.geom.mid.y + 16);
  }

  if (!Number.isFinite(minLeft)) return null;

  const left = Math.floor(minLeft - padding);
  const top = Math.floor(minTop - padding);
  const right = Math.ceil(maxRight + padding);
  const bottom = Math.ceil(maxBottom + padding);
  const width = Math.max(1, right - left);
  const height = Math.max(1, bottom - top);

  const exportNodes: ExportNodeItem[] = [];
  for (const node of layer.nodes) {
    if (!visibleNodeIds.has(node.id)) continue;
    const rect = resolved.rects.get(node.id);
    if (!rect) continue;
    exportNodes.push({
      node,
      rect,
      x: rect.left - left,
      y: rect.top - top,
      dimmed: !isNodeVisible(node, focusOnly, spotlightChain, nodeFold.statsByCollapsedId.get(node.id)),
    });
  }

  const exportFrames: ExportFrameItem[] = [];
  for (const frame of frames) {
    if (isFrameHiddenByAncestor(frame.id, frameById)) continue;
    const rect = resolved.frameRects.get(frame.id) ?? {
      x: frame.x,
      y: frame.y,
      w: frame.w,
      h: frame.h,
    };
    exportFrames.push({
      frame,
      rect,
      x: rect.x - left,
      y: rect.y - top,
      w: rect.w,
      h: rect.h,
      dimmed: Boolean(spotlightChain),
    });
  }

  const exportEdges: ExportEdgeItem[] = [];
  for (const edge of resolved.allEdges) {
    if (proxyPartition.hiddenDetailEdgeIds.has(edge.id)) continue;
    if (!visibleNodeIds.has(edge.from) || !visibleNodeIds.has(edge.to)) continue;
    const a = nodeMap.get(edge.from);
    const b = nodeMap.get(edge.to);
    const aRect = resolved.rects.get(edge.from);
    const bRect = resolved.rects.get(edge.to);
    if (!a || !b || !aRect || !bRect) continue;
    const spreadVec = !edge.bend ? (parallelSpreadMap.get(edge.id) ?? null) : null;
    const geom = computeCurvedEdge(
      { x: aRect.cx - left, y: aRect.cy - top },
      { x: bRect.cx - left, y: bRect.cy - top },
      aRect.w / 2,
      aRect.h / 2,
      bRect.w / 2,
      bRect.h / 2,
      edge.routing ?? "curve",
      edge.fromSide,
      edge.toSide,
      edge.bend ?? null,
      spreadVec,
      1
    );
    if (!geom) continue;
    const done = a.done || b.done;
    const dimmed = spotlightChain
      ? !spotlightChain.edgeIds.has(edge.id)
      : focusOnly &&
        !isNodeVisible(a, focusOnly, spotlightChain, nodeFold.statsByCollapsedId.get(a.id)) &&
        !isNodeVisible(b, focusOnly, spotlightChain, nodeFold.statsByCollapsedId.get(b.id));
    exportEdges.push({
      edge,
      path: geom.path,
      mid: geom.mid,
      done,
      isTree: false,
      dimmed,
    });
  }

  for (const me of proxyPartition.macroEdges) {
    const res = computeExportProxyGeom(
      me, resolved.rects, resolved.frameRects, nodeFold.statsByCollapsedId, macroPairSet, left, top
    );
    if (!res) continue;
    const label = res.span >= 54 ? (me.count > 1 ? `×${me.count}` : me.labels[0]) : undefined;
    const epFocused = (ep: EdgeProxyEndpoint) => {
      if (ep.kind !== "node") return false;
      const n = nodeMap.get(ep.id);
      return Boolean(n && isNodeVisible(n, true, null, nodeFold.statsByCollapsedId.get(ep.id)));
    };
    const dimmed = spotlightChain
      ? !me.edgeIds.some((id) => spotlightChain.edgeIds.has(id))
      : focusOnly &&
        !epFocused(me.from) &&
        !epFocused(me.to) &&
        !me.edgeIds.some((id) => {
          const e = edgeById.get(id);
          if (!e) return false;
          const fn = nodeMap.get(e.from);
          const tn = nodeMap.get(e.to);
          return Boolean((fn && isNodeVisible(fn, true, null)) || (tn && isNodeVisible(tn, true, null)));
        });
    exportEdges.push({
      edge: { id: me.id, from: me.from.id, to: me.to.id, dashed: me.dashed, ...(label ? { label } : {}) },
      path: res.geom.path,
      mid: res.geom.mid,
      done: me.allDone,
      isTree: false,
      dimmed,
      isMacro: true,
      hasBlocked: me.hasBlocked,
      macroCount: me.count,
    });
  }

  const legendItems = collectExportLegendItems(exportNodes);
  const legend = computeExportLegendLayout(legendItems, width, height);
  const totalHeight = legend ? legend.y + legend.height : height;

  return {
    bounds: { left, top, right, bottom: bottom + (totalHeight - height), width, height: totalHeight },
    pixelRatio: computeSafeExportPixelRatio(
      width,
      totalHeight,
      targetDpr,
      maxPixelDim,
      maxTotalPixels
    ),
    nodes: exportNodes,
    frames: exportFrames,
    edges: exportEdges,
    legend,
  };
}
