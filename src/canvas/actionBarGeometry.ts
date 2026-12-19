import type { CardNode, ViewportState } from "../../shared/types.js";
import {
  clamp,
  estimateCardBox,
  worldToScreen,
  type NodeRect,
  type Point,
} from "../domain/index.js";

function getWorldHalfSize(
  node: CardNode,
  worldNodeHalfSizes: ReadonlyMap<string, { hw: number; hh: number }>
): { hw: number; hh: number } {
  const sz = worldNodeHalfSizes.get(node.id);
  if (sz) return sz;
  const est = estimateCardBox(node);
  return { hw: est.w / 2, hh: est.h / 2 };
}

function getScreenHalfSize(
  node: CardNode,
  worldNodeHalfSizes: ReadonlyMap<string, { hw: number; hh: number }>,
  scale: number
) {
  const w = getWorldHalfSize(node, worldNodeHalfSizes);
  return { hw: w.hw * scale, hh: w.hh * scale };
}

export function computeMultiBarAnchor(params: {
  selectedIds: Set<string>;
  selectedFrameIds?: ReadonlySet<string>;
  nodeMap: ReadonlyMap<string, CardNode>;
  resolvedRects?: ReadonlyMap<string, NodeRect>;
  resolvedFrameRects?: ReadonlyMap<string, { x: number; y: number; w: number; h: number }>;
  viewport: ViewportState;
  stageSize: { w: number; h: number };
  worldNodeHalfSizes: ReadonlyMap<string, { hw: number; hh: number }>;
}): Point | null {
  const {
    selectedIds,
    selectedFrameIds,
    nodeMap,
    resolvedRects,
    resolvedFrameRects,
    viewport,
    stageSize,
    worldNodeHalfSizes,
  } = params;
  let minLeft = Infinity;
  let maxRight = -Infinity;
  let minTop = Infinity;
  let count = 0;
  for (const id of selectedIds) {
    const n = nodeMap.get(id);
    if (!n) continue;
    const r = resolvedRects?.get(id);
    const wHalf = getWorldHalfSize(n, worldNodeHalfSizes);
    const posX = r ? r.left : n.x;
    const posY = r ? r.top : n.y;
    const pt = worldToScreen(posX + wHalf.hw, posY + wHalf.hh, viewport, stageSize.w, stageSize.h);
    const sz = getScreenHalfSize(n, worldNodeHalfSizes, viewport.scale);
    if (pt.x - sz.hw < minLeft) minLeft = pt.x - sz.hw;
    if (pt.x + sz.hw > maxRight) maxRight = pt.x + sz.hw;
    if (pt.y - sz.hh < minTop) minTop = pt.y - sz.hh;
    count += 1;
  }
  if (selectedFrameIds && resolvedFrameRects) {
    for (const fid of selectedFrameIds) {
      const fr = resolvedFrameRects.get(fid);
      if (!fr) continue;
      const tl = worldToScreen(fr.x, fr.y, viewport, stageSize.w, stageSize.h);
      const br = worldToScreen(fr.x + fr.w, fr.y + fr.h, viewport, stageSize.w, stageSize.h);
      if (tl.x < minLeft) minLeft = tl.x;
      if (br.x > maxRight) maxRight = br.x;
      if (tl.y < minTop) minTop = tl.y;
      count += 1;
    }
  }
  if (count < 2) return null;
  const halfPad = Math.min(175, stageSize.w / 2);
  return {
    x: clamp((minLeft + maxRight) / 2, halfPad, Math.max(halfPad, stageSize.w - halfPad)),
    y: clamp(minTop - 16, 78, Math.max(78, stageSize.h - 110)),
  };
}

export interface SingleBarAnchor {
  cx: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface SingleBarLayout {
  x: number;
  y: number;
  placement: "top" | "bottom";
  visible: boolean;
}

export const DEFAULT_SINGLE_BAR_SIZE = { w: 74, h: 36 };
const SINGLE_BAR_GAP = 12;
const SINGLE_BAR_EDGE_PAD = 12;
const SINGLE_BAR_SAFE_TOP = 60;
const SINGLE_BAR_SAFE_BOTTOM = 72;

export function resolveSingleBarLayout(
  anchor: SingleBarAnchor,
  barSize: { w: number; h: number },
  stageSize: { w: number; h: number }
): SingleBarLayout {
  const barW = Math.max(40, barSize.w);
  const barH = Math.max(28, barSize.h);
  const visible =
    anchor.right >= 8 &&
    anchor.left <= stageSize.w - 8 &&
    anchor.bottom >= 8 &&
    anchor.top <= stageSize.h - 8;

  const halfW = Math.min(barW / 2, Math.max(0, stageSize.w / 2 - SINGLE_BAR_EDGE_PAD));
  const x = clamp(
    anchor.cx,
    halfW + SINGLE_BAR_EDGE_PAD,
    Math.max(halfW + SINGLE_BAR_EDGE_PAD, stageSize.w - halfW - SINGLE_BAR_EDGE_PAD)
  );
  const aboveY = anchor.top - SINGLE_BAR_GAP - barH;
  const belowY = anchor.bottom + SINGLE_BAR_GAP;
  const maxSafeY = Math.max(SINGLE_BAR_SAFE_TOP, stageSize.h - SINGLE_BAR_SAFE_BOTTOM - barH);

  let y: number;
  let placement: "top" | "bottom";
  if (aboveY >= SINGLE_BAR_SAFE_TOP) {
    y = Math.min(aboveY, maxSafeY);
    placement = "top";
  } else if (belowY + barH <= stageSize.h - SINGLE_BAR_SAFE_BOTTOM) {
    y = belowY;
    placement = "bottom";
  } else {
    y = clamp(aboveY, SINGLE_BAR_SAFE_TOP, maxSafeY);
    placement = y + barH / 2 <= (anchor.top + anchor.bottom) / 2 ? "top" : "bottom";
  }

  return { x: Math.round(x), y: Math.round(y), placement, visible };
}

export function computeSingleBarAnchor(params: {
  node: CardNode;
  resolvedRects?: ReadonlyMap<string, NodeRect>;
  viewport: ViewportState;
  stageSize: { w: number; h: number };
  worldNodeHalfSizes: ReadonlyMap<string, { hw: number; hh: number }>;
}): SingleBarAnchor {
  const { node, resolvedRects, viewport, stageSize, worldNodeHalfSizes } = params;
  const r = resolvedRects?.get(node.id);
  const wHalf = getWorldHalfSize(node, worldNodeHalfSizes);
  const posX = r ? r.left : node.x;
  const posY = r ? r.top : node.y;
  const pt = worldToScreen(posX + wHalf.hw, posY + wHalf.hh, viewport, stageSize.w, stageSize.h);
  const sz = getScreenHalfSize(node, worldNodeHalfSizes, viewport.scale);
  return {
    cx: pt.x,
    left: pt.x - sz.hw,
    right: pt.x + sz.hw,
    top: pt.y - sz.hh,
    bottom: pt.y + sz.hh,
  };
}

export function computeSingleBarState(params: {
  node: CardNode | null;
  suppressed: boolean;
  resolvedRects?: ReadonlyMap<string, NodeRect>;
  viewport: ViewportState;
  stageSize: { w: number; h: number };
  worldNodeHalfSizes: ReadonlyMap<string, { hw: number; hh: number }>;
  barSize: { w: number; h: number };
}): { node: CardNode; anchor: SingleBarAnchor; layout: SingleBarLayout } | null {
  if (!params.node || params.suppressed) return null;
  const anchor = computeSingleBarAnchor({
    node: params.node,
    resolvedRects: params.resolvedRects,
    viewport: params.viewport,
    stageSize: params.stageSize,
    worldNodeHalfSizes: params.worldNodeHalfSizes,
  });
  return {
    node: params.node,
    anchor,
    layout: resolveSingleBarLayout(anchor, params.barSize, params.stageSize),
  };
}
