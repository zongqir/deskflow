import type { CanvasLayer, CardNode } from "../../shared/types.js";
import { isDeadlineUrgent } from "../../shared/deadline.js";
import { estimateCardBox } from "./cardBox.js";

export interface FoldedBranchStats {
  rootId: string;
  total: number;
  done: number;
  active: number;
  core: number;
  waiting: number;
  fuzzy: number;
  urgent: number;
  allDone: boolean;
  badgeSide: "left" | "right";
  hiddenIds: string[];
}

export interface NodeFoldState {
  hiddenNodeIds: ReadonlySet<string>;
  foldedRootByHiddenId: ReadonlyMap<string, string>;
  statsByCollapsedId: ReadonlyMap<string, FoldedBranchStats>;
}

export const EMPTY_NODE_FOLD_STATE: NodeFoldState = {
  hiddenNodeIds: new Set<string>(),
  foldedRootByHiddenId: new Map<string, string>(),
  statsByCollapsedId: new Map<string, FoldedBranchStats>(),
};

interface SolidAdjacency {
  nodeById: Map<string, CardNode>;
  solidOutSameFrame: Map<string, string[]>;
  solidInAll: Map<string, string[]>;
}

function buildSolidAdjacency(layer: CanvasLayer): SolidAdjacency {
  const nodeById = new Map<string, CardNode>();
  const solidOutSameFrame = new Map<string, string[]>();
  const solidInAll = new Map<string, string[]>();
  for (const n of layer.nodes) {
    nodeById.set(n.id, n);
    solidOutSameFrame.set(n.id, []);
    solidInAll.set(n.id, []);
  }

  const seenSolidPair = new Set<string>();
  for (const e of layer.edges) {
    if (e.dashed || e.from === e.to) continue;
    const fromNode = nodeById.get(e.from);
    const toNode = nodeById.get(e.to);
    if (!fromNode || !toNode) continue;
    const pairKey = `${e.from}->${e.to}`;
    if (seenSolidPair.has(pairKey)) continue;
    seenSolidPair.add(pairKey);

    solidInAll.get(e.to)!.push(e.from);
    if ((fromNode.frameId ?? "") === (toNode.frameId ?? "")) {
      solidOutSameFrame.get(e.from)!.push(e.to);
    }
  }

  return { nodeById, solidOutSameFrame, solidInAll };
}

/**
 * Compute exclusive same-frame solid downstream descendants dominated by `rootId`:
 * - Follows only solid edges (`!edge.dashed`) that stay within `rootId`'s `frameId` scope
 *   (cross-frame edges stop at the frame boundary and render as proxy edges when folded).
 * - Excludes any node reachable from an external solid feeder outside `{rootId} U Reach(rootId)`
 *   (preserving multi-parent DAG diamond joins and their downstream chains).
 * - Protects strict ancestors reached via a cycle back-edge (`P -> rootId -> ... -> P`, dist >= 2)
 *   so folding a child inside a loop never swallows its own upstream parent or sibling branches.
 */
function computeExclusiveDescendantsFromAdj(
  rootId: string,
  adj: SolidAdjacency
): Set<string> {
  const { solidOutSameFrame, solidInAll } = adj;
  const directOut = solidOutSameFrame.get(rootId);
  if (!directOut || directOut.length === 0) return new Set<string>();

  const dist = new Map<string, number>();
  const reachOrder: string[] = [];
  const queue: string[] = [];
  for (const nextId of directOut) {
    if (nextId === rootId || dist.has(nextId)) continue;
    dist.set(nextId, 1);
    reachOrder.push(nextId);
    queue.push(nextId);
  }
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const curDist = dist.get(cur)!;
    for (const nextId of solidOutSameFrame.get(cur) ?? []) {
      if (nextId === rootId || dist.has(nextId)) continue;
      dist.set(nextId, curDist + 1);
      reachOrder.push(nextId);
      queue.push(nextId);
    }
  }
  if (dist.size === 0) return new Set<string>();

  const kept = new Set<string>();
  const keptQueue: string[] = [];
  const markKept = (id: string) => {
    if (kept.has(id)) return;
    kept.add(id);
    keptQueue.push(id);
  };

  // Protect all strict upstream cycle-return ancestors (dist >= 2) reachable backward from rootId
  // while stopping at direct children (dist === 1) so 2-cycles remain foldable and subtree-only loops stay enclosed.
  const ancVisited = new Set<string>([rootId]);
  const ancQueue: string[] = [rootId];
  while (ancQueue.length > 0) {
    const cur = ancQueue.shift()!;
    for (const prev of solidInAll.get(cur) ?? []) {
      if (ancVisited.has(prev)) continue;
      ancVisited.add(prev);
      if ((dist.get(prev) ?? 0) >= 2) {
        markKept(prev);
        ancQueue.push(prev);
      }
    }
  }

  for (const v of reachOrder) {
    if (kept.has(v)) continue;
    for (const w of solidInAll.get(v) ?? []) {
      if (w !== rootId && !dist.has(w)) {
        markKept(v);
        break;
      }
    }
  }

  while (keptQueue.length > 0) {
    const cur = keptQueue.shift()!;
    for (const nextId of solidOutSameFrame.get(cur) ?? []) {
      if (dist.has(nextId) && !kept.has(nextId)) {
        markKept(nextId);
      }
    }
  }

  const hidden = new Set<string>();
  for (const v of reachOrder) {
    if (!kept.has(v)) hidden.add(v);
  }
  return hidden;
}

/** Compute exclusive foldable descendant node IDs for a single candidate card. */
export function computeExclusiveFoldableDescendants(
  layer: CanvasLayer,
  rootId: string
): Set<string> {
  if (layer.nodes.length < 2 || layer.edges.length === 0) return new Set<string>();
  const adj = buildSolidAdjacency(layer);
  if (!adj.nodeById.has(rootId)) return new Set<string>();
  return computeExclusiveDescendantsFromAdj(rootId, adj);
}

/** True when `nodeId` has at least one exclusive same-frame solid descendant that can be folded. */
export function canNodeFoldBranch(layer: CanvasLayer, nodeId: string): boolean {
  return computeExclusiveFoldableDescendants(layer, nodeId).size > 0;
}

function resolveBadgeSide(
  root: CardNode,
  directChildIds: readonly string[],
  hidden: ReadonlySet<string>,
  nodeById: ReadonlyMap<string, CardNode>
): "left" | "right" {
  const rootCx = root.x + estimateCardBox(root).w / 2;
  let leftCount = 0;
  let rightCount = 0;
  for (const cid of directChildIds) {
    if (!hidden.has(cid)) continue;
    const child = nodeById.get(cid);
    if (!child) continue;
    const childCx = child.x + estimateCardBox(child).w / 2;
    if (childCx < rootCx - 12) leftCount += 1;
    else rightCount += 1;
  }
  return leftCount > 0 && rightCount === 0 ? "left" : "right";
}

function buildBranchStats(
  root: CardNode,
  hidden: ReadonlySet<string>,
  directChildIds: readonly string[],
  nodeById: ReadonlyMap<string, CardNode>,
  now: Date
): FoldedBranchStats {
  let done = 0;
  let active = 0;
  let core = 0;
  let waiting = 0;
  let fuzzy = 0;
  let urgent = 0;
  const hiddenIds: string[] = [];

  for (const hid of hidden) {
    const n = nodeById.get(hid);
    if (!n) continue;
    hiddenIds.push(hid);
    if (n.done) {
      done += 1;
    } else if (!n.portal) {
      if (n.weight === 1) core += 1;
      if (n.flow === "active") active += 1;
      if (n.flow === "waiting") waiting += 1;
      if (n.flow === "fuzzy") fuzzy += 1;
      if (isDeadlineUrgent(n.deadline, now)) urgent += 1;
    }
  }

  return {
    rootId: root.id,
    total: hiddenIds.length,
    done,
    active,
    core,
    waiting,
    fuzzy,
    urgent,
    allDone: hiddenIds.length > 0 && done === hiddenIds.length,
    badgeSide: resolveBadgeSide(root, directChildIds, hidden, nodeById),
    hiddenIds,
  };
}

/**
 * Resolve all manually folded card branches for a layer in O(V+E) per collapsed root.
 * Zero-allocation fast path when no card in `layer` has `collapsed === true`.
 */
export function resolveNodeFoldState(
  layer: CanvasLayer,
  now: Date = new Date()
): NodeFoldState {
  if (layer.nodes.length < 2 || layer.edges.length === 0) return EMPTY_NODE_FOLD_STATE;

  const collapsedRoots: CardNode[] = [];
  for (const n of layer.nodes) {
    if (n.collapsed) collapsedRoots.push(n);
  }
  if (collapsedRoots.length === 0) return EMPTY_NODE_FOLD_STATE;

  const adj = buildSolidAdjacency(layer);
  const rawHiddenByRoot = new Map<string, Set<string>>();
  for (const root of collapsedRoots) {
    const desc = computeExclusiveDescendantsFromAdj(root.id, adj);
    if (desc.size > 0) rawHiddenByRoot.set(root.id, desc);
  }
  if (rawHiddenByRoot.size === 0) return EMPTY_NODE_FOLD_STATE;

  const candidateIds = collapsedRoots.map((r) => r.id).filter((id) => rawHiddenByRoot.has(id));
  const dominated = new Set<string>();
  for (const u of candidateIds) {
    const uHidden = rawHiddenByRoot.get(u)!;
    for (const v of candidateIds) {
      if (u === v || !uHidden.has(v)) continue;
      const vHidden = rawHiddenByRoot.get(v)!;
      // Strict ancestor always dominates inner folded descendant; mutual 2-cycle keeps earlier node order.
      if (!vHidden.has(u)) {
        dominated.add(v);
      } else if (candidateIds.indexOf(u) < candidateIds.indexOf(v)) {
        dominated.add(v);
      }
    }
  }

  const hiddenNodeIds = new Set<string>();
  const foldedRootByHiddenId = new Map<string, string>();
  const statsByCollapsedId = new Map<string, FoldedBranchStats>();

  for (const rootId of candidateIds) {
    if (dominated.has(rootId)) continue;
    const root = adj.nodeById.get(rootId);
    const rawHidden = rawHiddenByRoot.get(rootId);
    if (!root || !rawHidden || rawHidden.size === 0) continue;

    const effectiveHidden = new Set<string>();
    for (const hid of rawHidden) {
      if (hid === rootId || hiddenNodeIds.has(hid)) continue;
      effectiveHidden.add(hid);
      hiddenNodeIds.add(hid);
      foldedRootByHiddenId.set(hid, rootId);
    }
    if (effectiveHidden.size === 0) continue;

    statsByCollapsedId.set(
      rootId,
      buildBranchStats(
        root,
        effectiveHidden,
        adj.solidOutSameFrame.get(rootId) ?? [],
        adj.nodeById,
        now
      )
    );
  }

  if (hiddenNodeIds.size === 0) return EMPTY_NODE_FOLD_STATE;
  return { hiddenNodeIds, foldedRootByHiddenId, statsByCollapsedId };
}

/** True when `nodeId` is currently hidden inside any folded card branch in `foldState`. */
export function isNodeHiddenByCollapsedNode(
  nodeId: string,
  foldState: NodeFoldState
): boolean {
  return foldState.hiddenNodeIds.has(nodeId);
}

/**
 * For a set of selected/moved node IDs, return a map of active folded root ID -> hidden descendant IDs
 * carried with that root (excluding IDs already present in `rootIds`).
 */
export function getFoldedSubtreeIdsForNodes(
  layer: CanvasLayer,
  rootIds: Iterable<string>
): Map<string, string[]> {
  const foldState = resolveNodeFoldState(layer);
  const out = new Map<string, string[]>();
  if (foldState.statsByCollapsedId.size === 0) return out;
  const rootSet = new Set(rootIds);
  for (const rid of rootSet) {
    const stats = foldState.statsByCollapsedId.get(rid);
    if (!stats || stats.hiddenIds.length === 0) continue;
    const carried = stats.hiddenIds.filter((hid) => !rootSet.has(hid));
    if (carried.length > 0) out.set(rid, carried);
  }
  return out;
}
