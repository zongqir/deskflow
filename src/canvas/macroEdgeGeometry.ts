import type { CanvasLayer, CardNode, ViewportState } from "../../shared/types.js";
import {
  computeCurvedEdge,
  computeProxyEdgePartition,
  estimateCardBox,
  frameRectToNodeRect,
  worldToScreen,
  type EdgeProxyEndpoint,
  type FrameRect,
  type NodeRect,
  type ZoomLod,
} from "../domain/index.js";
import type { RenderedMacroEdgeItem } from "./canvasTypes.js";
import type { NodeHalfSize } from "./useNodeSizeObserver.js";

function resolveEndpointWorldRect(
  ep: EdgeProxyEndpoint,
  nodeMap: ReadonlyMap<string, CardNode>,
  nodeRects: ReadonlyMap<string, NodeRect>,
  frameRects: ReadonlyMap<string, FrameRect>,
  worldNodeHalfSizes?: ReadonlyMap<string, NodeHalfSize>,
  useMacroCompact = false
): NodeRect | null {
  if (ep.kind === "frame") {
    const fr = frameRects.get(ep.id);
    return fr ? frameRectToNodeRect(fr) : null;
  }
  const existing = nodeRects.get(ep.id);
  const sz = worldNodeHalfSizes?.get(ep.id);
  const applyCompact = (r: NodeRect): NodeRect => {
    if (!useMacroCompact || !sz?.macroHw || !sz?.macroHh) return r;
    const hw = sz.macroHw;
    const hh = sz.macroHh;
    return { left: r.cx - hw, right: r.cx + hw, top: r.cy - hh, bottom: r.cy + hh, w: hw * 2, h: hh * 2, cx: r.cx, cy: r.cy };
  };
  if (existing) return applyCompact(existing);
  const node = nodeMap.get(ep.id);
  if (!node) return null;
  const box = estimateCardBox(node);
  return applyCompact({
    left: node.x,
    top: node.y,
    right: node.x + box.w,
    bottom: node.y + box.h,
    w: box.w,
    h: box.h,
    cx: node.x + box.w / 2,
    cy: node.y + box.h / 2,
  });
}

/**
 * Compute screen-space aggregated macro proxy edges (for both manually collapsed StageFrames
 * and semantic zoom `stage`/`zone` overview tiers) alongside the set of superseded detail edge IDs.
 */
export function computeProxyRenderedEdges(params: {
  layer: CanvasLayer;
  zoomLod: ZoomLod;
  nodeMap: ReadonlyMap<string, CardNode>;
  resolvedRects: ReadonlyMap<string, NodeRect>;
  resolvedFrameRects: ReadonlyMap<string, FrameRect>;
  worldNodeHalfSizes?: ReadonlyMap<string, NodeHalfSize>;
  viewport: ViewportState;
  stageSize: { w: number; h: number };
  spotlightChain?: { nodeIds: Set<string>; edgeIds: Set<string> } | null;
}): { hiddenDetailEdgeIds: Set<string>; renderedMacroEdges: RenderedMacroEdgeItem[] } {
  const { layer, zoomLod, nodeMap, resolvedRects, resolvedFrameRects, worldNodeHalfSizes, viewport, stageSize, spotlightChain = null } = params;
  const useMacroCompact = zoomLod !== "detail";
  const { hiddenDetailEdgeIds, macroEdges } = computeProxyEdgePartition(layer, zoomLod);
  if (macroEdges.length === 0) {
    return { hiddenDetailEdgeIds, renderedMacroEdges: [] };
  }

  const epKey = (ep: EdgeProxyEndpoint) => `${ep.kind}:${ep.id}`;
  const pairSet = new Set(macroEdges.map((m) => `${epKey(m.from)}->${epKey(m.to)}`));

  // Pre-resolve screen rects so sibling edges landing on the same side of the same endpoint fan out cleanly
  interface PreparedMacro {
    me: (typeof macroEdges)[number];
    fromPt: { x: number; y: number };
    toPt: { x: number; y: number };
    sHwFrom: number;
    sHhFrom: number;
    sHwTo: number;
    sHhTo: number;
    isBidir: boolean;
    toSide: "left" | "right" | "top" | "bottom";
  }
  const prepared: PreparedMacro[] = [];
  const toSideBuckets = new Map<string, PreparedMacro[]>();
  for (const me of macroEdges) {
    const fromRect = resolveEndpointWorldRect(me.from, nodeMap, resolvedRects, resolvedFrameRects, worldNodeHalfSizes, useMacroCompact);
    const toRect = resolveEndpointWorldRect(me.to, nodeMap, resolvedRects, resolvedFrameRects, worldNodeHalfSizes, useMacroCompact);
    if (!fromRect || !toRect) continue;
    const fromPt = worldToScreen(fromRect.cx, fromRect.cy, viewport, stageSize.w, stageSize.h);
    const toPt = worldToScreen(toRect.cx, toRect.cy, viewport, stageSize.w, stageSize.h);
    const dx = toPt.x - fromPt.x;
    const dy = toPt.y - fromPt.y;
    const toSide: "left" | "right" | "top" | "bottom" =
      Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? "left" : "right") : dy >= 0 ? "top" : "bottom";
    const item: PreparedMacro = {
      me,
      fromPt,
      toPt,
      sHwFrom: (fromRect.w * viewport.scale) / 2,
      sHhFrom: (fromRect.h * viewport.scale) / 2,
      sHwTo: (toRect.w * viewport.scale) / 2,
      sHhTo: (toRect.h * viewport.scale) / 2,
      isBidir: pairSet.has(`${epKey(me.to)}->${epKey(me.from)}`),
      toSide,
    };
    prepared.push(item);
    const bKey = `${epKey(me.to)}:${toSide}`;
    const list = toSideBuckets.get(bKey);
    if (list) list.push(item);
    else toSideBuckets.set(bKey, [item]);
  }

  for (const bucket of toSideBuckets.values()) {
    if (bucket.length <= 1) continue;
    const horizontal = bucket[0].toSide === "left" || bucket[0].toSide === "right";
    bucket.sort((a, b) => (horizontal ? a.fromPt.y - b.fromPt.y : a.fromPt.x - b.fromPt.x));
  }

  const renderedMacroEdges: RenderedMacroEdgeItem[] = [];
  for (const item of prepared) {
    const { me, fromPt, toPt, sHwFrom, sHhFrom, sHwTo, sHhTo, isBidir, toSide } = item;
    let shiftedToPt = toPt;
    let bidirSpread: { x: number; y: number } | null = null;
    const bucket = toSideBuckets.get(`${epKey(me.to)}:${toSide}`) ?? [];
    if (bucket.length > 1) {
      const idx = bucket.indexOf(item);
      const centered = idx - (bucket.length - 1) / 2;
      const horizontal = toSide === "left" || toSide === "right";
      const maxSpan = horizontal ? Math.max(8, sHhTo * 0.6) : Math.max(8, sHwTo * 0.6);
      const step = Math.min(11, (maxSpan * 2) / Math.max(1, bucket.length - 1));
      const shift = centered * step;
      shiftedToPt = horizontal ? { x: toPt.x, y: toPt.y + shift } : { x: toPt.x + shift, y: toPt.y };
    }
    if (isBidir) {
      const dx = toPt.x - fromPt.x;
      const dy = toPt.y - fromPt.y;
      const len = Math.hypot(dx, dy) || 1;
      bidirSpread = { x: (-dy / len) * 10, y: (dx / len) * 10 };
    }

    const geom = computeCurvedEdge(
      fromPt,
      shiftedToPt,
      sHwFrom,
      sHhFrom,
      sHwTo,
      sHhTo,
      "curve",
      undefined,
      undefined,
      null,
      bidirSpread,
      viewport.scale
    );
    if (!geom) continue;

    const gapX = Math.max(0, Math.abs(toPt.x - fromPt.x) - sHwFrom - sHwTo);
    const gapY = Math.max(0, Math.abs(toPt.y - fromPt.y) - sHhFrom - sHhTo);
    const screenSpan = Math.hypot(gapX, gapY);
    const label = screenSpan >= 64 ? (me.count > 1 ? `×${me.count}` : me.labels[0]) : undefined;
    const dimmed = spotlightChain
      ? !(
          me.from.kind === "node" &&
          me.to.kind === "node" &&
          spotlightChain.nodeIds.has(me.from.id) &&
          spotlightChain.nodeIds.has(me.to.id)
        )
      : false;
    renderedMacroEdges.push({
      id: me.id,
      geom,
      count: me.count,
      done: me.allDone,
      hasBlocked: me.hasBlocked,
      dashed: me.dashed,
      dimmed,
      label,
    });
  }

  return { hiddenDetailEdgeIds, renderedMacroEdges };
}
