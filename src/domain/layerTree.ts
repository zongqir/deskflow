import type { Board, CanvasLayer, CardNode, EdgeItem, NestedRadar } from "../../shared/types.js";
import { isDeadlineUrgent } from "../../shared/deadline.js";
import { t } from "../../shared/i18n/index.js";
import { findNonOverlappingGroupOffset } from "./coordinates.js";
import { pruneStaleNodeCollapsed, resolveNodeFoldState } from "./nodeFold.js";
import { collectPlacementObstacles, getVisiblePlacementNodes } from "./spatialSeparation.js";
import {
  estimateCardBox,
  LAYOUT_COL_GAP,
  LAYOUT_ROW_GAP,
  sanitizeLayerOwnership,
} from "./cardBox.js";

export interface LayerBreadcrumb {
  id: string | null;
  title: string;
  node: CardNode | null;
  layer: CanvasLayer;
}

export function cloneBoard(board: Board): Board {
  return structuredClone(board);
}

/** Walk path of node IDs from root to get full breadcrumb chain */
export function resolveLayerChain(board: Board, path: string[]): LayerBreadcrumb[] {
  const chain: LayerBreadcrumb[] = [
    { id: null, title: board.name || t("common.rootBoard"), node: null, layer: board.root },
  ];
  let cur = board.root;
  for (const id of path) {
    const found = cur.nodes.find((n) => n.id === id);
    if (!found) break;
    if (!found.children) found.children = { nodes: [], edges: [] };
    chain.push({
      id: found.id,
      title: found.title || t("common.untitled"),
      node: found,
      layer: found.children,
    });
    cur = found.children;
  }
  return chain;
}

function sameNodeShallow(a: CardNode, b: CardNode): boolean {
  if (a === b) return true;
  if (
    a.id !== b.id ||
    a.html !== b.html ||
    a.title !== b.title ||
    a.x !== b.x ||
    a.y !== b.y ||
    a.frameId !== b.frameId ||
    a.weight !== b.weight ||
    a.flow !== b.flow ||
    a.done !== b.done ||
    a.shape !== b.shape ||
    a.deadline !== b.deadline ||
    a.collapsed !== b.collapsed ||
    a.children !== b.children
  ) {
    return false;
  }
  const ak = Object.keys(a);
  const bk = Object.keys(b);
  if (ak.length !== bk.length) return false;
  for (const k of ak) {
    if ((a as unknown as Record<string, unknown>)[k] !== (b as unknown as Record<string, unknown>)[k]) {
      return false;
    }
  }
  return true;
}

function shallowCloneLayer(layer: CanvasLayer): CanvasLayer {
  const next: CanvasLayer = {
    ...layer,
    nodes: layer.nodes.map((n) => ({ ...n })),
    edges: layer.edges.map((e) => ({ ...e })),
  };
  if (layer.frames) next.frames = layer.frames.map((f) => ({ ...f }));
  if (layer.viewport) next.viewport = { ...layer.viewport };
  return next;
}

/** Mutate the target layer using structural sharing so untouched cards keep object identity. */
export function updateLayerAtPath(
  board: Board,
  path: string[],
  updater: (layer: CanvasLayer, parentNode: CardNode | null) => void
): Board {
  const spine: Array<{ layer: CanvasLayer; parentIdx: number }> = [];
  let curLayer = board.root;
  let origParentNode: CardNode | null = null;
  for (const id of path) {
    const idx = curLayer.nodes.findIndex((n) => n.id === id);
    if (idx < 0) break;
    spine.push({ layer: curLayer, parentIdx: idx });
    const found = curLayer.nodes[idx];
    origParentNode = found;
    curLayer = found.children ?? { nodes: [], edges: [] };
  }

  const origNodesById = new Map<string, CardNode>();
  for (const n of curLayer.nodes) origNodesById.set(n.id, n);

  const nextLayer = shallowCloneLayer(curLayer);
  const nextParentNode = origParentNode ? { ...origParentNode, children: nextLayer } : null;
  updater(nextLayer, nextParentNode);

  // Reconcile untouched nodes back to their original references for React.memo & undo-stack sharing.
  for (let i = 0; i < nextLayer.nodes.length; i++) {
    const candidate = nextLayer.nodes[i];
    const orig = origNodesById.get(candidate.id);
    if (orig && sameNodeShallow(orig, candidate)) {
      nextLayer.nodes[i] = orig;
    }
  }

  let rebuiltLayer = nextLayer;
  let rebuiltChildNode = nextParentNode;
  if (rebuiltChildNode && origParentNode) {
    rebuiltChildNode.children = rebuiltLayer;
    if (sameNodeShallow(origParentNode, rebuiltChildNode)) {
      rebuiltChildNode = origParentNode;
    }
  }

  for (let i = spine.length - 1; i >= 0; i--) {
    const { layer: ancLayer, parentIdx } = spine[i];
    const nextNodes = ancLayer.nodes.slice();
    nextNodes[parentIdx] = rebuiltChildNode!;
    rebuiltLayer = { ...ancLayer, nodes: nextNodes };
    if (i > 0) {
      const grand = spine[i - 1];
      const origAncNode = grand.layer.nodes[grand.parentIdx];
      rebuiltChildNode = { ...origAncNode, children: rebuiltLayer };
    }
  }

  return {
    ...board,
    root: rebuiltLayer,
    updatedAt: new Date().toISOString(),
  };
}

/** Compute X-ray radar stats recursively across all descendants of a card */
export function computeNestedRadar(layer?: CanvasLayer, now = new Date()): NestedRadar {
  const stats: NestedRadar = {
    total: 0,
    active: 0,
    core: 0,
    inProgress: 0,
    fuzzy: 0,
    waiting: 0,
    done: 0,
    urgent: 0,
  };
  if (!layer || !layer.nodes || layer.nodes.length === 0) return stats;

  for (const n of layer.nodes) {
    stats.total += 1;
    if (n.done) {
      stats.done += 1;
    } else {
      stats.active += 1;
      if (n.weight === 1) stats.core += 1;
      if (n.flow === "active") stats.inProgress += 1;
      if (n.flow === "fuzzy" && n.weight !== -1) stats.fuzzy += 1;
      if (n.flow === "waiting" && n.weight !== -1) stats.waiting += 1;
      if (isDeadlineUrgent(n.deadline, now)) stats.urgent += 1;
    }
    if (n.children && n.children.nodes.length > 0) {
      const sub = computeNestedRadar(n.children, now);
      stats.total += sub.total;
      stats.active += sub.active;
      stats.core += sub.core;
      stats.inProgress += sub.inProgress;
      stats.fuzzy += sub.fuzzy;
      stats.waiting += sub.waiting;
      stats.done += sub.done;
      stats.urgent += sub.urgent;
    }
  }
  return stats;
}

/** Count all nested descendant cards strictly beneath a node (used for delete warnings) */
export function countDescendantCards(node: CardNode): number {
  if (!node.children || node.children.nodes.length === 0) return 0;
  let total = 0;
  for (const child of node.children.nodes) {
    total += 1 + countDescendantCards(child);
  }
  return total;
}

/**
 * Promote one or more cards from a nested sub-canvas up into an ancestor layer (depth < currentPath.length).
 * Preserves internal edges among the moved group and places them neatly near their former container card.
 */
export function moveNodesToAncestorLayer(
  board: Board,
  currentPath: string[],
  targetDepth: number,
  nodeIds: string[]
): Board {
  if (targetDepth < 0 || targetDepth >= currentPath.length || nodeIds.length === 0) {
    return board;
  }
  const next = cloneBoard(board);
  const srcChain = resolveLayerChain(next, currentPath);
  const srcLayer = srcChain[srcChain.length - 1]?.layer;
  const dstLayer = srcChain[targetDepth]?.layer;
  if (!srcLayer || !dstLayer || srcLayer === dstLayer) return board;

  const moveSet = new Set(nodeIds);
  const movingNodes = srcLayer.nodes.filter((n) => moveSet.has(n.id));
  if (movingNodes.length === 0) return board;

  const internalEdges = srcLayer.edges.filter((e) => moveSet.has(e.from) && moveSet.has(e.to));
  srcLayer.nodes = srcLayer.nodes.filter((n) => !moveSet.has(n.id));
  srcLayer.edges = srcLayer.edges.filter((e) => !moveSet.has(e.from) && !moveSet.has(e.to));
  sanitizeLayerOwnership(srcLayer);
  pruneStaleNodeCollapsed(srcLayer);

  const movingFold = resolveNodeFoldState({ nodes: movingNodes, edges: internalEdges });
  const visibleMoving = movingNodes.filter((n) => !movingFold.hiddenNodeIds.has(n.id));
  const layoutMoving = visibleMoving.length > 0 ? visibleMoving : movingNodes;
  const originContainerId = currentPath[targetDepth];
  const originCard = dstLayer.nodes.find((n) => n.id === originContainerId);
  const movingMinLeft = Math.min(...layoutMoving.map((n) => n.x));
  const movingMinTop = Math.min(...layoutMoving.map((n) => n.y));
  const movingMaxBottom = Math.max(...layoutMoving.map((n) => n.y + estimateCardBox(n).h));
  const movingCenterY = (movingMinTop + movingMaxBottom) / 2;

  const initOffsetX = originCard
    ? Math.round(originCard.x + estimateCardBox(originCard).w + LAYOUT_COL_GAP - movingMinLeft)
    : Math.round(-movingMinLeft);
  const initOffsetY = originCard
    ? Math.round(originCard.y + estimateCardBox(originCard).h / 2 - movingCenterY)
    : Math.round(-movingCenterY);
  const { x: offsetX, y: offsetY } = findNonOverlappingGroupOffset(
    getVisiblePlacementNodes(dstLayer),
    layoutMoving,
    initOffsetX,
    initOffsetY,
    24,
    20,
    collectPlacementObstacles(dstLayer)
  );

  movingNodes.forEach((n) => {
    n.x = Math.round(n.x + offsetX);
    n.y = Math.round(n.y + offsetY);
    delete n.frameId;
    dstLayer.nodes.push(n);
  });
  internalEdges.forEach((e) => dstLayer.edges.push(e));
  sanitizeLayerOwnership(dstLayer);
  next.updatedAt = new Date().toISOString();
  return next;
}

/**
 * Absorb one or more sibling cards into another card's nested sub-canvas.
 * Preserves internal edges among the absorbed group and centers them cleanly inside the child layer.
 */
export function absorbNodesIntoCard(
  board: Board,
  currentPath: string[],
  targetCardId: string,
  nodeIds: string[]
): Board {
  const filteredIds = nodeIds.filter((id) => id !== targetCardId);
  if (filteredIds.length === 0) return board;

  const next = cloneBoard(board);
  const chain = resolveLayerChain(next, currentPath);
  const layer = chain[chain.length - 1]?.layer;
  if (!layer) return board;

  const targetCard = layer.nodes.find((n) => n.id === targetCardId);
  if (!targetCard) return board;
  if (!targetCard.children) targetCard.children = { nodes: [], edges: [] };

  const moveSet = new Set(filteredIds);
  const movingNodes = layer.nodes.filter((n) => moveSet.has(n.id));
  if (movingNodes.length === 0) return board;

  const internalEdges = layer.edges.filter((e) => moveSet.has(e.from) && moveSet.has(e.to));
  layer.nodes = layer.nodes.filter((n) => !moveSet.has(n.id));
  layer.edges = layer.edges.filter((e) => !moveSet.has(e.from) && !moveSet.has(e.to));
  sanitizeLayerOwnership(layer);
  pruneStaleNodeCollapsed(layer);

  const dstLayer = targetCard.children;
  const movingFold = resolveNodeFoldState({ nodes: movingNodes, edges: internalEdges });
  const visibleMoving = movingNodes.filter((n) => !movingFold.hiddenNodeIds.has(n.id));
  const layoutMoving = visibleMoving.length > 0 ? visibleMoving : movingNodes;
  const visibleDst = getVisiblePlacementNodes(dstLayer);
  const movingMinLeft = Math.min(...layoutMoving.map((n) => n.x));
  const movingMaxRight = Math.max(...layoutMoving.map((n) => n.x + estimateCardBox(n).w));
  const movingCenterX = (movingMinLeft + movingMaxRight) / 2;
  const movingMinTop = Math.min(...layoutMoving.map((n) => n.y));
  const movingMaxBottom = Math.max(...layoutMoving.map((n) => n.y + estimateCardBox(n).h));
  const movingCenterY = (movingMinTop + movingMaxBottom) / 2;

  let initOffsetY = -movingCenterY;
  if (visibleDst.length > 0) {
    const maxBottom = Math.max(...visibleDst.map((n) => n.y + estimateCardBox(n).h));
    initOffsetY = maxBottom + LAYOUT_ROW_GAP - movingMinTop;
  }
  const { x: offsetX, y: offsetY } = findNonOverlappingGroupOffset(
    visibleDst,
    layoutMoving,
    -movingCenterX,
    initOffsetY,
    24,
    20,
    collectPlacementObstacles(dstLayer)
  );

  movingNodes.forEach((n) => {
    n.x = Math.round(n.x + offsetX);
    n.y = Math.round(n.y + offsetY);
    delete n.frameId;
    dstLayer.nodes.push(n);
  });
  internalEdges.forEach((e) => dstLayer.edges.push(e));
  sanitizeLayerOwnership(dstLayer);
  next.updatedAt = new Date().toISOString();
  return next;
}

/**
 * Wrap selected sibling cards into a newly created parent card positioned at the group's centroid,
 * preserving internal edges inside the new parent's sub-canvas.
 */
export function wrapNodesIntoNewParentCard(
  board: Board,
  currentPath: string[],
  nodeIds: string[],
  newParentId: string
): Board {
  if (nodeIds.length === 0) return board;
  const next = cloneBoard(board);
  const chain = resolveLayerChain(next, currentPath);
  const layer = chain[chain.length - 1]?.layer;
  if (!layer) return board;

  const moveSet = new Set(nodeIds);
  const movingNodes = layer.nodes.filter((n) => moveSet.has(n.id));
  if (movingNodes.length === 0) return board;

  const internalEdges = layer.edges.filter((e) => moveSet.has(e.from) && moveSet.has(e.to));
  const movingFold = resolveNodeFoldState({ nodes: movingNodes, edges: internalEdges });
  const visibleMoving = movingNodes.filter((n) => !movingFold.hiddenNodeIds.has(n.id));
  const centroidNodes = visibleMoving.length > 0 ? visibleMoving : movingNodes;
  const avgX = Math.round(centroidNodes.reduce((s, n) => s + n.x, 0) / centroidNodes.length);
  const avgY = Math.round(centroidNodes.reduce((s, n) => s + n.y, 0) / centroidNodes.length);

  const externalEdges: EdgeItem[] = [];
  const seenExternal = new Set<string>();
  for (const e of layer.edges) {
    const fromIn = moveSet.has(e.from);
    const toIn = moveSet.has(e.to);
    if (fromIn && toIn) continue;
    if (!fromIn && !toIn) {
      externalEdges.push(e);
      continue;
    }
    const nextFrom = fromIn ? newParentId : e.from;
    const nextTo = toIn ? newParentId : e.to;
    const key = `${nextFrom}->${nextTo}`;
    if (nextFrom !== nextTo && !seenExternal.has(key)) {
      seenExternal.add(key);
      externalEdges.push({ ...e, from: nextFrom, to: nextTo });
    }
  }

  layer.nodes = layer.nodes.filter((n) => !moveSet.has(n.id));
  layer.edges = externalEdges;

  const centeredChildren = movingNodes.map((n) => {
    const copy: CardNode = {
      ...n,
      x: Math.round(n.x - avgX),
      y: Math.round(n.y - avgY),
    };
    delete copy.frameId;
    return copy;
  });

  const parentCard: CardNode = {
    id: newParentId,
    html: "<p></p>",
    title: "",
    x: avgX,
    y: avgY,
    weight: 0,
    flow: "none",
    done: false,
    createdAt: new Date().toISOString(),
    children: {
      nodes: centeredChildren,
      edges: internalEdges,
    },
  };
  layer.nodes.push(parentCard);
  sanitizeLayerOwnership(layer);
  pruneStaleNodeCollapsed(layer);
  sanitizeLayerOwnership(parentCard.children);
  next.updatedAt = new Date().toISOString();
  return next;
}

export class HistoryStack<T> {
  private past: T[] = [];
  private future: T[] = [];
  private readonly limit: number;

  constructor(limit = 80) {
    this.limit = limit;
  }

  push(snapshot: T): void {
    this.past.push(snapshot);
    if (this.past.length > this.limit) {
      this.past.shift();
    }
    this.future = [];
  }

  undo(current: T): T | null {
    const prev = this.past.pop();
    if (prev === undefined) return null;
    this.future.push(current);
    return prev;
  }

  redo(current: T): T | null {
    const next = this.future.pop();
    if (next === undefined) return null;
    this.past.push(current);
    return next;
  }

  clear(): void {
    this.past = [];
    this.future = [];
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }
}
