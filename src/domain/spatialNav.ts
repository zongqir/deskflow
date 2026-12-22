import type { CanvasLayer, CardNode, ViewportState } from "../../shared/types.js";
import type { CardBoxSize, NodeRect } from "./cardBox.js";
import { isNodeVisibleInFocus } from "./causalGraph.js";
import { screenToWorld, worldToScreen, type Rect } from "./coordinates.js";
import { buildFrameMap, isNodeHiddenByCollapsedFrame } from "./frameTree.js";
import { resolveLayerGeometry } from "./layerGeometry.js";
import { resolveNodeFoldState, type FoldedBranchStats } from "./nodeFold.js";

export type NavDirection = "up" | "down" | "left" | "right";

export interface ViewportSafeInsets {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface SpatialNavOptions {
  measuredSizes?: ReadonlyMap<string, CardBoxSize>;
  focusOnly?: boolean;
  spotlightChain?: { nodeIds: Set<string>; edgeIds: Set<string> } | null;
  viewport?: ViewportState;
  stageWidth?: number;
  stageHeight?: number;
  /** Memory map: `${parentId}:${direction}` -> last visited childId when stepping back to parent */
  childMemory?: ReadonlyMap<string, string>;
}

export interface SpatialNavResult {
  targetId: string;
  targetRect: NodeRect;
  /** Optional memory entry to record when stepping from a child back to its single upstream parent */
  rememberChild?: { key: string; childId: string };
}

interface ProjectedMetrics {
  /** Signed center-to-center progress along direction (must be > 0 to be ahead) */
  primary: number;
  /** Unsigned perpendicular center offset */
  cross: number;
  /** Non-negative gap between facing AABB edges along direction */
  edgeGap: number;
  /** Positive when projections on the perpendicular axis overlap */
  crossOverlap: number;
  /** Non-negative gap between AABB projections on the perpendicular axis */
  crossGap: number;
  /**
   * True when the candidate genuinely advances past `from` along `direction` without being a
   * wider/taller card aligned in the same perpendicular column/row.
   */
  validAdvance: boolean;
}

const STRICT_CONE_SLOPE = 1.43; // ~55 deg
const WIDE_CONE_SLOPE = 2.75; // ~70 deg
const EDGE_AFFINITY = 0.55;
const CROSS_WEIGHT = 2.2;

function oppositeHorizontal(dir: "left" | "right"): "left" | "right" {
  return dir === "left" ? "right" : "left";
}

function projectDirection(from: NodeRect, to: NodeRect, dir: NavDirection): ProjectedMetrics {
  if (dir === "right") {
    const primary = to.cx - from.cx;
    const cross = Math.abs(to.cy - from.cy);
    const edgeGap = Math.max(0, to.left - from.right);
    const crossOverlap = Math.min(from.bottom, to.bottom) - Math.max(from.top, to.top);
    const crossGap = Math.max(0, -crossOverlap);
    const validAdvance =
      primary > 1 && (edgeGap > 0 || (to.left >= from.cx && to.right > from.right));
    return { primary, cross, edgeGap, crossOverlap, crossGap, validAdvance };
  }
  if (dir === "left") {
    const primary = from.cx - to.cx;
    const cross = Math.abs(to.cy - from.cy);
    const edgeGap = Math.max(0, from.left - to.right);
    const crossOverlap = Math.min(from.bottom, to.bottom) - Math.max(from.top, to.top);
    const crossGap = Math.max(0, -crossOverlap);
    const validAdvance =
      primary > 1 && (edgeGap > 0 || (to.right <= from.cx && to.left < from.left));
    return { primary, cross, edgeGap, crossOverlap, crossGap, validAdvance };
  }
  if (dir === "down") {
    const primary = to.cy - from.cy;
    const cross = Math.abs(to.cx - from.cx);
    const edgeGap = Math.max(0, to.top - from.bottom);
    const crossOverlap = Math.min(from.right, to.right) - Math.max(from.left, to.left);
    const crossGap = Math.max(0, -crossOverlap);
    const validAdvance =
      primary > 1 && (edgeGap > 0 || (to.top >= from.cy && to.bottom > from.bottom));
    return { primary, cross, edgeGap, crossOverlap, crossGap, validAdvance };
  }
  // dir === "up"
  const primary = from.cy - to.cy;
  const cross = Math.abs(to.cx - from.cx);
  const edgeGap = Math.max(0, from.top - to.bottom);
  const crossOverlap = Math.min(from.right, to.right) - Math.max(from.left, to.left);
  const crossGap = Math.max(0, -crossOverlap);
  const validAdvance =
    primary > 1 && (edgeGap > 0 || (to.bottom <= from.cy && to.top < from.top));
  return { primary, cross, edgeGap, crossOverlap, crossGap, validAdvance };
}

function buildEligibleIds(
  nodes: CardNode[],
  selectedIds: ReadonlySet<string>,
  focusOnly: boolean,
  spotlightChain: { nodeIds: Set<string>; edgeIds: Set<string> } | null,
  statsByCollapsedId?: ReadonlyMap<string, FoldedBranchStats>
): Set<string> {
  const allIds = new Set(nodes.map((n) => n.id));
  if (!focusOnly && !spotlightChain) return allIds;

  const focused = new Set<string>();
  for (const n of nodes) {
    if (isNodeVisibleInFocus(n, focusOnly, spotlightChain, undefined, undefined, statsByCollapsedId?.get(n.id))) {
      focused.add(n.id);
    }
  }
  if (focused.size === 0) return allIds;
  // If the user explicitly clicked a dimmed card, allow navigating across all cards to escape it
  if (selectedIds.size > 0) {
    let anyFocusedSelected = false;
    for (const id of selectedIds) {
      if (focused.has(id)) {
        anyFocusedSelected = true;
        break;
      }
    }
    if (!anyFocusedSelected) return allIds;
  }
  return focused;
}

function pickInitialNode(
  eligibleNodes: CardNode[],
  rects: ReadonlyMap<string, NodeRect>,
  viewport?: ViewportState,
  stageWidth?: number,
  stageHeight?: number
): CardNode | null {
  if (eligibleNodes.length === 0) return null;

  let centerWx = 0;
  let centerWy = 0;
  let visibleWorld: Rect | null = null;
  if (viewport && stageWidth && stageHeight) {
    const tl = screenToWorld(0, 0, viewport, stageWidth, stageHeight);
    const br = screenToWorld(stageWidth, stageHeight, viewport, stageWidth, stageHeight);
    visibleWorld = { left: tl.x, top: tl.y, right: br.x, bottom: br.y };
    centerWx = (tl.x + br.x) / 2;
    centerWy = (tl.y + br.y) / 2;
  }

  let bestVisible: CardNode | null = null;
  let bestVisibleDist = Infinity;
  let bestAny: CardNode | null = null;
  let bestAnyDist = Infinity;

  for (const n of eligibleNodes) {
    const r = rects.get(n.id);
    if (!r) continue;
    const dist = Math.hypot(r.cx - centerWx, r.cy - centerWy);
    if (dist < bestAnyDist) {
      bestAnyDist = dist;
      bestAny = n;
    }
    if (
      visibleWorld &&
      r.right >= visibleWorld.left &&
      r.left <= visibleWorld.right &&
      r.bottom >= visibleWorld.top &&
      r.top <= visibleWorld.bottom
    ) {
      if (dist < bestVisibleDist) {
        bestVisibleDist = dist;
        bestVisible = n;
      }
    }
  }
  return bestVisible ?? bestAny;
}

function pickFrontierSelectedId(
  selectedIds: ReadonlySet<string>,
  rects: ReadonlyMap<string, NodeRect>,
  dir: NavDirection
): string | null {
  let bestId: string | null = null;
  let bestCoord = -Infinity;
  for (const id of selectedIds) {
    const r = rects.get(id);
    if (!r) continue;
    const coord =
      dir === "right" ? r.right : dir === "left" ? -r.left : dir === "down" ? r.bottom : -r.top;
    if (coord > bestCoord) {
      bestCoord = coord;
      bestId = id;
    }
  }
  return bestId;
}

/**
 * Single-track hybrid topology + 2D AABB directional node navigator:
 * 1. Derives parent/child & sibling structure directly from canonical `layer.edges` + live AABB rects:
 *    - Horizontal steps along a branch honor single-parent return (recording per-side child memory)
 *      and remembered child re-entry for crisp bilateral tree navigation.
 *    - Vertical steps within a shared-parent same-side sibling group walk cleanly by visual Y,
 *      falling through at group ends to neighboring clusters.
 * 2. Explicit edges receive a geometric distance affinity (`0.55x`) without hijacking across distant
 *    jumps when a much closer unlinked neighbor sits immediately ahead.
 * 3. General 2D navigation enforces strict AABB edge progression + two-tier directional cones so
 *    left-aligned cards of varying widths never falsely register as horizontal neighbors.
 */
export function findNextNodeInDirection(
  layer: CanvasLayer,
  selectedIds: ReadonlySet<string>,
  direction: NavDirection,
  opts: SpatialNavOptions = {}
): SpatialNavResult | null {
  if (layer.nodes.length === 0) return null;

  const { rects, allEdges } = resolveLayerGeometry(layer, opts.measuredSizes);
  const frameById = buildFrameMap(layer.frames);
  const nodeFold = resolveNodeFoldState(layer);
  const visibleNodes = layer.nodes.filter(
    (n) => !isNodeHiddenByCollapsedFrame(n, frameById) && !nodeFold.hiddenNodeIds.has(n.id)
  );
  const eligibleIds = buildEligibleIds(
    visibleNodes,
    selectedIds,
    Boolean(opts.focusOnly),
    opts.spotlightChain ?? null,
    nodeFold.statsByCollapsedId
  );
  const nodeMap = new Map(visibleNodes.map((n) => [n.id, n]));
  const eligibleNodes = visibleNodes.filter((n) => eligibleIds.has(n.id));
  if (eligibleNodes.length === 0) return null;

  // Case 0: Nothing selected -> land cleanly on the card nearest to the viewport center
  if (selectedIds.size === 0) {
    const initial = pickInitialNode(
      eligibleNodes,
      rects,
      opts.viewport,
      opts.stageWidth,
      opts.stageHeight
    );
    if (!initial) return null;
    const targetRect = rects.get(initial.id);
    return targetRect ? { targetId: initial.id, targetRect } : null;
  }

  const fromId =
    selectedIds.size === 1
      ? Array.from(selectedIds)[0]
      : pickFrontierSelectedId(selectedIds, rects, direction);
  const fromNode = fromId ? nodeMap.get(fromId) : undefined;
  const fromRect = fromId ? rects.get(fromId) : undefined;
  if (!fromNode || !fromRect) return null;

  const excludedIds = selectedIds.size > 1 ? selectedIds : new Set([fromNode.id]);

  // Build single-track directed adjacency from canonical edges
  const incomingParents: string[] = [];
  const outgoingChildren: string[] = [];
  const linkedNeighborIds = new Set<string>();
  for (const e of allEdges) {
    if (e.from === fromNode.id && e.to !== fromNode.id && eligibleIds.has(e.to)) {
      outgoingChildren.push(e.to);
      linkedNeighborIds.add(e.to);
    } else if (e.to === fromNode.id && e.from !== fromNode.id && eligibleIds.has(e.from)) {
      incomingParents.push(e.from);
      linkedNeighborIds.add(e.from);
    }
  }

  // Step 1: Single-selection topology helpers (bilateral branch memory + shared-parent siblings)
  if (selectedIds.size === 1) {
    if (direction === "left" || direction === "right") {
      // 1a. Re-enter remembered child on the requested horizontal side if still directly linked there
      const memKey = `${fromNode.id}:${direction}`;
      const memChildId = opts.childMemory?.get(memKey);
      if (memChildId && outgoingChildren.includes(memChildId)) {
        const memRect = rects.get(memChildId);
        if (memRect && projectDirection(fromRect, memRect, direction).validAdvance) {
          return { targetId: memChildId, targetRect: memRect };
        }
      }

      // 1b. If stepping back toward a unique incoming parent that sits in this direction, remember self
      if (incomingParents.length === 1) {
        const parentId = incomingParents[0];
        const parentRect = rects.get(parentId);
        if (parentRect) {
          const pm = projectDirection(fromRect, parentRect, direction);
          if (pm.validAdvance && (pm.crossOverlap > 0 || pm.cross <= pm.primary * WIDE_CONE_SLOPE)) {
            return {
              targetId: parentId,
              targetRect: parentRect,
              rememberChild: {
                key: `${parentId}:${oppositeHorizontal(direction)}`,
                childId: fromNode.id,
              },
            };
          }
        }
      }
    } else if (incomingParents.length === 1) {
      // 1c. Up/Down among siblings sharing the same single upstream parent on the same horizontal side
      const parentId = incomingParents[0];
      const parentRect = rects.get(parentId);
      if (parentRect) {
        const fromSideSign = fromRect.cx >= parentRect.cx ? 1 : -1;
        const siblingIds = new Set<string>();
        for (const e of allEdges) {
          if (e.from !== parentId || !eligibleIds.has(e.to)) continue;
          const sr = rects.get(e.to);
          if (!sr) continue;
          const sibSign = sr.cx >= parentRect.cx ? 1 : -1;
          if (sibSign === fromSideSign && Math.abs(sr.cx - parentRect.cx) > 12) {
            siblingIds.add(e.to);
          }
        }
        if (siblingIds.size >= 2 && siblingIds.has(fromNode.id)) {
          const sortedSibs = Array.from(siblingIds).sort((a, b) => {
            const ra = rects.get(a)!;
            const rb = rects.get(b)!;
            const dy = ra.cy - rb.cy;
            return Math.abs(dy) > 0.5 ? dy : a.localeCompare(b);
          });
          const idx = sortedSibs.indexOf(fromNode.id);
          const nextIdx = direction === "down" ? idx + 1 : idx - 1;
          if (idx >= 0 && nextIdx >= 0 && nextIdx < sortedSibs.length) {
            const nextSibId = sortedSibs[nextIdx];
            const nextSibRect = rects.get(nextSibId)!;
            if (projectDirection(fromRect, nextSibRect, direction).primary > 1) {
              return { targetId: nextSibId, targetRect: nextSibRect };
            }
          }
        }
      }
    }
  }

  // Step 2: General 2D AABB directional search with explicit-edge topology affinity
  let bestStrictId: string | null = null;
  let bestStrictScore = Infinity;
  let bestWideId: string | null = null;
  let bestWideScore = Infinity;

  for (const cand of eligibleNodes) {
    if (excludedIds.has(cand.id)) continue;
    const candRect = rects.get(cand.id);
    if (!candRect) continue;

    const m = projectDirection(fromRect, candRect, direction);
    if (!m.validAdvance) continue;

    const isLinked = linkedNeighborIds.has(cand.id);
    const inStrictCone = m.crossOverlap > 0 || m.cross <= m.primary * STRICT_CONE_SLOPE;
    const inWideCone = inStrictCone || m.cross <= m.primary * WIDE_CONE_SLOPE;
    if (!inWideCone) continue;

    const primaryDist = m.edgeGap > 0 ? m.edgeGap : m.primary * 0.5;
    const crossDist =
      m.crossOverlap > 0 ? m.cross * 0.2 : m.crossGap + m.cross * 0.35;
    let score = primaryDist + crossDist * CROSS_WEIGHT;
    if (isLinked) score *= EDGE_AFFINITY;

    if (inStrictCone) {
      if (score < bestStrictScore) {
        bestStrictScore = score;
        bestStrictId = cand.id;
      }
    } else if (score < bestWideScore) {
      bestWideScore = score;
      bestWideId = cand.id;
    }
  }

  const chosenId = bestStrictId ?? bestWideId;
  if (chosenId) {
    const targetRect = rects.get(chosenId);
    if (targetRect) {
      const rememberChild =
        selectedIds.size === 1 &&
        (direction === "left" || direction === "right") &&
        incomingParents.length === 1 &&
        incomingParents[0] === chosenId
          ? { key: `${chosenId}:${oppositeHorizontal(direction)}`, childId: fromNode.id }
          : undefined;
      return { targetId: chosenId, targetRect, rememberChild };
    }
  }

  // Multi-select at outer boundary: collapse cleanly onto the frontier card instead of dead key
  if (selectedIds.size > 1) {
    return { targetId: fromNode.id, targetRect: fromRect };
  }
  return null;
}

/**
 * Compute the minimal viewport pan (preserving scale) that brings `nodeRect` inside the
 * safe visible stage area. Returns `null` when the card is already fully inside the safe frame
 * so navigating nearby cards never causes unnecessary camera motion.
 */
export function computeEnsureNodeVisibleViewport(
  viewport: ViewportState,
  nodeRect: NodeRect,
  stageWidth: number,
  stageHeight: number,
  insets: ViewportSafeInsets
): ViewportState | null {
  if (stageWidth <= 0 || stageHeight <= 0) return null;

  const tl = worldToScreen(nodeRect.left, nodeRect.top, viewport, stageWidth, stageHeight);
  const br = worldToScreen(nodeRect.right, nodeRect.bottom, viewport, stageWidth, stageHeight);
  const cardScreenW = br.x - tl.x;
  const cardScreenH = br.y - tl.y;

  const safeLeft = Math.min(insets.left, stageWidth * 0.35);
  const safeRight = Math.max(stageWidth - insets.right, safeLeft + 1);
  const safeTop = Math.min(insets.top, stageHeight * 0.4);
  const safeBottom = Math.max(stageHeight - insets.bottom, safeTop + 1);
  const safeW = safeRight - safeLeft;
  const safeH = safeBottom - safeTop;

  let dx = 0;
  if (cardScreenW >= safeW) {
    dx = (safeLeft + safeRight) / 2 - (tl.x + br.x) / 2;
  } else if (tl.x < safeLeft) {
    dx = safeLeft - tl.x;
  } else if (br.x > safeRight) {
    dx = safeRight - br.x;
  }

  let dy = 0;
  if (cardScreenH >= safeH) {
    dy = (safeTop + safeBottom) / 2 - (tl.y + br.y) / 2;
  } else if (tl.y < safeTop) {
    dy = safeTop - tl.y;
  } else if (br.y > safeBottom) {
    dy = safeBottom - br.y;
  }

  if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return null;

  return {
    scale: viewport.scale,
    x: viewport.x + dx,
    y: viewport.y + dy,
  };
}
