import type {
  CanvasLayer,
  CardNode,
  EdgeItem,
  OrbKind,
  StageFrame,
} from "../../shared/types.js";
import { getOrbSpecs } from "../../shared/orbSpecs.js";
import { getLocale, type Locale } from "../../shared/i18n/index.js";
import { isDeadlineUrgent } from "../../shared/deadline.js";
import type { CardBoxSize, NodeRect } from "./cardBox.js";
import { clamp, type Point } from "./coordinates.js";
import { computeCurvedEdge, computeParallelSpreadMap } from "./edgeRouting.js";
import { buildFrameMap, isFrameHiddenByAncestor, isNodeHiddenByCollapsedFrame } from "./frameTree.js";
import { resolveNodeFoldState } from "./nodeFold.js";
import {
  resolveLayerGeometry,
  type FrameRect,
} from "./layerGeometry.js";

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
  spotlightChain: { nodeIds: Set<string>; edgeIds: Set<string> } | null
): boolean {
  if (spotlightChain) return spotlightChain.nodeIds.has(node.id);
  if (!focusOnly) return true;
  if (node.done || node.weight === -1) return false;
  return (
    node.weight === 1 ||
    node.flow === "active" ||
    node.flow === "fuzzy" ||
    node.flow === "waiting" ||
    isDeadlineUrgent(node.deadline)
  );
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
  const visibleNodeIds = new Set<string>();
  for (const n of layer.nodes) {
    if (!isNodeHiddenByCollapsedFrame(n, frameById) && !nodeFold.hiddenNodeIds.has(n.id)) {
      visibleNodeIds.add(n.id);
    }
  }
  for (const [id, r] of resolved.rects.entries()) {
    if (!visibleNodeIds.has(id)) continue;
    expand(r.left, r.top, r.right, r.bottom);
  }
  for (const [fid, fr] of resolved.frameRects.entries()) {
    if (isFrameHiddenByAncestor(fid, frameById)) continue;
    expand(fr.x, fr.y, fr.x + fr.w, fr.y + fr.h);
  }

  // First pass: check edge midpoints/labels in world space so wide bends stay inside bounds
  for (const edge of resolved.allEdges) {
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
      dimmed: !isNodeVisible(node, focusOnly, spotlightChain),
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
        !isNodeVisible(a, focusOnly, spotlightChain) &&
        !isNodeVisible(b, focusOnly, spotlightChain);
    exportEdges.push({
      edge,
      path: geom.path,
      mid: geom.mid,
      done,
      isTree: false,
      dimmed,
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
