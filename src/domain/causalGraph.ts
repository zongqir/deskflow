import type { CanvasLayer, CardNode } from "../../shared/types.js";
import { isDeadlineUrgent } from "../../shared/deadline.js";
import { buildFrameMap, isNodeHiddenByCollapsedFrame } from "./frameTree.js";
import { resolveNodeFoldState, type FoldedBranchStats } from "./nodeFold.js";
import {
  isNodeLitInFrontier,
  type CanvasLens,
  type LayerTopologyAnalysis,
} from "./topology.js";

/**
 * Single source of truth for whether a card is highlighted/eligible under focusOnly, frontier lens, or spotlight mode.
 */
export function isNodeVisibleInFocus(
  node: CardNode,
  focusOnly: boolean,
  spotlightChain: { nodeIds: Set<string>; edgeIds: Set<string> } | null,
  canvasLens: CanvasLens = focusOnly ? "focus" : "all",
  topology?: LayerTopologyAnalysis | null,
  foldedStats?: FoldedBranchStats | null
): boolean {
  if (spotlightChain) return spotlightChain.nodeIds.has(node.id);
  const effectiveLens: CanvasLens = canvasLens !== "all" ? canvasLens : focusOnly ? "focus" : "all";
  if (effectiveLens === "all") return true;
  if (effectiveLens === "frontier" && topology?.hasDependencyFlow) {
    if (isNodeLitInFrontier(topology.byId.get(node.id))) return true;
    return Boolean(
      foldedStats?.hiddenIds.some((hid) => isNodeLitInFrontier(topology.byId.get(hid)))
    );
  }
  const selfFocused =
    !node.done &&
    node.weight !== -1 &&
    (node.weight === 1 ||
      node.flow === "active" ||
      node.flow === "fuzzy" ||
      node.flow === "waiting" ||
      isDeadlineUrgent(node.deadline));
  if (selfFocused) return true;
  if (foldedStats && !foldedStats.allDone) {
    return (
      foldedStats.core > 0 ||
      foldedStats.active > 0 ||
      foldedStats.fuzzy > 0 ||
      foldedStats.waiting > 0 ||
      foldedStats.urgent > 0
    );
  }
  return false;
}

/**
 * Collect node IDs targeted by Ctrl/Cmd+A on the current canvas layer.
 * In normal mode selects all cards in the layer; in focusOnly / spotlight mode selects
 * all highlighted cards (falling back to all cards if none are highlighted).
 */
export function selectAllLayerNodeIds(
  layer: CanvasLayer,
  focusOnly: boolean,
  spotlightChain: { nodeIds: Set<string>; edgeIds: Set<string> } | null
): Set<string> {
  if (layer.nodes.length === 0) return new Set();
  const frameById = buildFrameMap(layer.frames);
  const nodeFold = resolveNodeFoldState(layer);
  const visibleNodes = layer.nodes.filter(
    (n) => !isNodeHiddenByCollapsedFrame(n, frameById) && !nodeFold.hiddenNodeIds.has(n.id)
  );
  if (visibleNodes.length === 0) return new Set();
  if (!focusOnly && !spotlightChain) {
    return new Set(visibleNodes.map((n) => n.id));
  }
  const focused = visibleNodes
    .filter((n) =>
      isNodeVisibleInFocus(n, focusOnly, spotlightChain, undefined, undefined, nodeFold.statsByCollapsedId.get(n.id))
    )
    .map((n) => n.id);
  if (focused.length > 0) return new Set(focused);
  return new Set(visibleNodes.map((n) => n.id));
}

/**
 * Collect the full directed causal chain passing through `focusId`:
 * - `focusId` itself
 * - All upstream ancestors that lead into `focusId`
 * - All downstream descendants reachable from `focusId`
 * Cycle-safe via visited sets.
 */
export function collectCausalChain(
  layer: CanvasLayer,
  focusId: string
): { nodeIds: Set<string>; edgeIds: Set<string> } {
  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();
  if (!layer.nodes.some((n) => n.id === focusId)) {
    return { nodeIds, edgeIds };
  }

  const allEdges = layer.edges;
  nodeIds.add(focusId);

  const upVisited = new Set<string>([focusId]);
  const upQueue: string[] = [focusId];
  while (upQueue.length > 0) {
    const cur = upQueue.shift()!;
    for (const e of allEdges) {
      if (e.to === cur) {
        edgeIds.add(e.id);
        nodeIds.add(e.from);
        if (!upVisited.has(e.from)) {
          upVisited.add(e.from);
          upQueue.push(e.from);
        }
      }
    }
  }

  const downVisited = new Set<string>([focusId]);
  const downQueue: string[] = [focusId];
  while (downQueue.length > 0) {
    const cur = downQueue.shift()!;
    for (const e of allEdges) {
      if (e.from === cur) {
        edgeIds.add(e.id);
        nodeIds.add(e.to);
        if (!downVisited.has(e.to)) {
          downVisited.add(e.to);
          downQueue.push(e.to);
        }
      }
    }
  }

  return { nodeIds, edgeIds };
}
