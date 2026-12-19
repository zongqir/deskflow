import type { CardNode, EdgeItem, ViewportState } from "../../shared/types.js";
import { estimateCardBox, type Rect } from "../domain/index.js";

/**
 * Enable viewport culling only on genuinely large layers so typical & 120-node boards
 * avoid unnecessary DOM mount/unmount churn while 150-500+ node boards stay bounded.
 */
export const VIEWPORT_CULL_THRESHOLD = 140;
export const VIEWPORT_CULL_MARGIN_PX = 480;
export const VIEWPORT_PAN_REBASE_PX = 320;

export interface ViewportCullParams {
  nodes: readonly CardNode[];
  rects: ReadonlyMap<string, Rect>;
  viewport: ViewportState;
  stageSize: { w: number; h: number };
  pinnedIds: ReadonlySet<string>;
  disabled?: boolean;
  threshold?: number;
  marginPx?: number;
}

export interface EdgeCullParams {
  edges: EdgeItem[];
  nodeCount: number;
  nodeMap: ReadonlyMap<string, CardNode>;
  rects: ReadonlyMap<string, Rect>;
  viewport: ViewportState;
  stageSize: { w: number; h: number };
  pinnedNodeIds: ReadonlySet<string>;
  pinnedEdgeIds: ReadonlySet<string>;
  disabled?: boolean;
  threshold?: number;
  marginPx?: number;
}

function getViewportWorldBounds(
  viewport: ViewportState,
  stageSize: { w: number; h: number },
  marginPx: number
): { minX: number; maxX: number; minY: number; maxY: number } {
  const halfW = stageSize.w / 2;
  const halfH = stageSize.h / 2;
  const invScale = 1 / viewport.scale;
  return {
    minX: (-marginPx - viewport.x - halfW) * invScale,
    maxX: (stageSize.w + marginPx - viewport.x - halfW) * invScale,
    minY: (-marginPx - viewport.y - halfH) * invScale,
    maxY: (stageSize.h + marginPx - viewport.y - halfH) * invScale,
  };
}

function getNodeWorldBounds(
  node: CardNode,
  rects: ReadonlyMap<string, Rect>
): { left: number; right: number; top: number; bottom: number; cx: number; cy: number } {
  const rect = rects.get(node.id);
  if (rect) {
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      cx: (rect.left + rect.right) / 2,
      cy: (rect.top + rect.bottom) / 2,
    };
  }
  const box = estimateCardBox(node);
  return {
    left: node.x,
    right: node.x + box.w,
    top: node.y,
    bottom: node.y + box.h,
    cx: node.x + box.w / 2,
    cy: node.y + box.h / 2,
  };
}

/**
 * Returns true when a live GPU pan has drifted far enough from the last React-committed
 * viewport that culled large layers should re-run AABB selection before reaching blank margin.
 */
export function shouldRebaseViewportForCulling(
  live: ViewportState,
  base: ViewportState,
  panThresholdPx = VIEWPORT_PAN_REBASE_PX
): boolean {
  if (panThresholdPx <= 0) return false;
  return Math.hypot(live.x - base.x, live.y - base.y) >= panThresholdPx;
}

/**
 * Filter large canvas layers down to nodes intersecting the buffered viewport AABB
 * plus any actively interacted/pinned nodes (selection, editing, dragging, spotlight, linking).
 */
export function selectVisibleCanvasNodes({
  nodes,
  rects,
  viewport,
  stageSize,
  pinnedIds,
  disabled = false,
  threshold = VIEWPORT_CULL_THRESHOLD,
  marginPx = VIEWPORT_CULL_MARGIN_PX,
}: ViewportCullParams): readonly CardNode[] {
  if (
    disabled ||
    nodes.length <= threshold ||
    stageSize.w <= 0 ||
    stageSize.h <= 0 ||
    viewport.scale <= 0
  ) {
    return nodes;
  }

  const { minX, maxX, minY, maxY } = getViewportWorldBounds(viewport, stageSize, marginPx);

  return nodes.filter((node) => {
    if (pinnedIds.has(node.id)) return true;
    const b = getNodeWorldBounds(node, rects);
    return b.right >= minX && b.left <= maxX && b.bottom >= minY && b.top <= maxY;
  });
}

/**
 * Filter edges on large layers by the AABB spanning both endpoint cards and any manual bend control point,
 * keeping cross-viewport edges whose segment spans across the visible screen while dropping far off-screen edges.
 */
export function selectVisibleCanvasEdges({
  edges,
  nodeCount,
  nodeMap,
  rects,
  viewport,
  stageSize,
  pinnedNodeIds,
  pinnedEdgeIds,
  disabled = false,
  threshold = VIEWPORT_CULL_THRESHOLD,
  marginPx = VIEWPORT_CULL_MARGIN_PX,
}: EdgeCullParams): EdgeItem[] {
  if (
    disabled ||
    nodeCount <= threshold ||
    stageSize.w <= 0 ||
    stageSize.h <= 0 ||
    viewport.scale <= 0
  ) {
    return edges;
  }

  const { minX, maxX, minY, maxY } = getViewportWorldBounds(viewport, stageSize, marginPx);

  return edges.filter((edge) => {
    if (pinnedEdgeIds.has(edge.id)) return true;
    if (pinnedNodeIds.has(edge.from) || pinnedNodeIds.has(edge.to)) return true;
    const fromNode = nodeMap.get(edge.from);
    const toNode = nodeMap.get(edge.to);
    if (!fromNode || !toNode) return false;
    const a = getNodeWorldBounds(fromNode, rects);
    const b = getNodeWorldBounds(toNode, rects);
    let eMinX = Math.min(a.left, b.left);
    let eMaxX = Math.max(a.right, b.right);
    let eMinY = Math.min(a.top, b.top);
    let eMaxY = Math.max(a.bottom, b.bottom);
    if (edge.bend) {
      const mx = (a.cx + b.cx) / 2 + edge.bend.x;
      const my = (a.cy + b.cy) / 2 + edge.bend.y;
      eMinX = Math.min(eMinX, mx);
      eMaxX = Math.max(eMaxX, mx);
      eMinY = Math.min(eMinY, my);
      eMaxY = Math.max(eMaxY, my);
    }
    return eMaxX >= minX && eMinX <= maxX && eMaxY >= minY && eMinY <= maxY;
  });
}
