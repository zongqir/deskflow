import type { CanvasLayer, CardNode } from "../../shared/types.js";
import { isDeadlineUrgent } from "../../shared/deadline.js";
import { estimateCardBox } from "./cardBox.js";

export interface FoldedSideBadge {
  side: "left" | "right";
  total: number;
  done: number;
  active: number;
  core: number;
  waiting: number;
  fuzzy: number;
  urgent: number;
  allDone: boolean;
  hiddenIds: string[];
}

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
  isBilateral: boolean;
  sides: FoldedSideBadge[];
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
  orderById: Map<string, number>;
  solidOutSameFrame: Map<string, string[]>;
  solidInAll: Map<string, string[]>;
}

function buildSolidAdjacency(layer: CanvasLayer): SolidAdjacency {
  const nodeById = new Map<string, CardNode>();
  const orderById = new Map<string, number>();
  const solidOutSameFrame = new Map<string, string[]>();
  const solidInAll = new Map<string, string[]>();
  layer.nodes.forEach((n, idx) => {
    nodeById.set(n.id, n);
    orderById.set(n.id, idx);
    solidOutSameFrame.set(n.id, []);
    solidInAll.set(n.id, []);
  });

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

  return { nodeById, orderById, solidOutSameFrame, solidInAll };
}

/** Pick deterministic canonical root of a pure source-less SCC (leftmost column ±12px, then topmost, then order). */
function pickCanonicalCycleOrigin(sccIds: ReadonlySet<string>, adj: SolidAdjacency): string | null {
  let minX = Infinity;
  for (const id of sccIds) {
    const n = adj.nodeById.get(id);
    if (n && n.x < minX) minX = n.x;
  }
  if (!Number.isFinite(minX)) return null;
  let bestId: string | null = null;
  let bestNode: CardNode | null = null;
  let bestOrder = Infinity;
  for (const id of sccIds) {
    const n = adj.nodeById.get(id);
    if (!n || n.x > minX + 12) continue;
    const ord = adj.orderById.get(id) ?? Infinity;
    const better =
      !bestNode ||
      n.y < bestNode.y ||
      (n.y === bestNode.y && (n.x < bestNode.x || (n.x === bestNode.x && ord < bestOrder)));
    if (better) {
      bestId = id;
      bestNode = n;
      bestOrder = ord;
    }
  }
  return bestId;
}

/**
 * Compute exclusive same-frame solid downstream descendants dominated by `rootId`.
 * Stops at frame boundaries, excludes multi-parent external feeders, and protects the canonical
 * spatial origin of any source-less SCC so folding inside 2/3/N-cycles never swallows ancestors.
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
    const nextDist = dist.get(cur)! + 1;
    for (const nextId of solidOutSameFrame.get(cur) ?? []) {
      if (nextId === rootId || dist.has(nextId)) continue;
      dist.set(nextId, nextDist);
      reachOrder.push(nextId);
      queue.push(nextId);
    }
  }
  if (dist.size === 0) return new Set<string>();

  const kept = new Set<string>();
  const keptQueue: string[] = [];
  const markKept = (id: string) => {
    if (!kept.has(id)) { kept.add(id); keptQueue.push(id); }
  };

  for (const v of reachOrder) {
    if (kept.has(v)) continue;
    if ((solidInAll.get(v) ?? []).some((w) => w !== rootId && !dist.has(w))) markKept(v);
  }

  // Same-frame SCC containing rootId (nodes in Reach(rootId) able to reach rootId backward).
  const scc = new Set<string>([rootId]);
  const sccQueue: string[] = [rootId];
  while (sccQueue.length > 0) {
    const cur = sccQueue.shift()!;
    for (const prev of solidInAll.get(cur) ?? []) {
      if (!scc.has(prev) && dist.has(prev)) { scc.add(prev); sccQueue.push(prev); }
    }
  }
  if (scc.size >= 2) {
    const hasExternalFeeder = Array.from(scc).some((u) =>
      (solidInAll.get(u) ?? []).some((w) => !scc.has(w))
    );
    if (!hasExternalFeeder) {
      const origin = pickCanonicalCycleOrigin(scc, adj);
      if (origin && origin !== rootId && dist.has(origin)) markKept(origin);
    }
  }

  while (keptQueue.length > 0) {
    const cur = keptQueue.shift()!;
    for (const nextId of solidOutSameFrame.get(cur) ?? []) {
      if (dist.has(nextId) && !kept.has(nextId)) markKept(nextId);
    }
  }

  return new Set(reachOrder.filter((v) => !kept.has(v)));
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

/** Clear stale `collapsed: true` flags on cards that no longer have exclusive solid descendants. */
export function pruneStaleNodeCollapsed(layer: CanvasLayer): boolean {
  if (!layer.nodes.some((n) => n.collapsed)) return false;
  const adj = buildSolidAdjacency(layer);
  let changed = false;
  for (const n of layer.nodes) {
    if (!n.collapsed) continue;
    if (computeExclusiveDescendantsFromAdj(n.id, adj).size === 0) {
      delete n.collapsed;
      changed = true;
    }
  }
  return changed;
}

function summarizeHiddenSubset(
  side: "left" | "right",
  ids: Iterable<string>,
  nodeById: ReadonlyMap<string, CardNode>,
  now: Date
): FoldedSideBadge {
  let done = 0, active = 0, core = 0, waiting = 0, fuzzy = 0, urgent = 0;
  const hiddenIds: string[] = [];
  for (const hid of ids) {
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
    side, total: hiddenIds.length, done, active, core, waiting, fuzzy, urgent,
    allDone: hiddenIds.length > 0 && done === hiddenIds.length,
    hiddenIds,
  };
}

function bfsSideDistances(
  seeds: readonly string[],
  hidden: ReadonlySet<string>,
  solidOutSameFrame: ReadonlyMap<string, string[]>
): Map<string, number> {
  const dist = new Map<string, number>();
  const q: string[] = [];
  for (const s of seeds) {
    if (!hidden.has(s) || dist.has(s)) continue;
    dist.set(s, 0);
    q.push(s);
  }
  while (q.length > 0) {
    const cur = q.shift()!;
    const d = dist.get(cur)!;
    for (const next of solidOutSameFrame.get(cur) ?? []) {
      if (!hidden.has(next) || dist.has(next)) continue;
      dist.set(next, d + 1);
      q.push(next);
    }
  }
  return dist;
}

function buildBranchStats(
  root: CardNode,
  hidden: ReadonlySet<string>,
  directChildIds: readonly string[],
  adj: SolidAdjacency,
  now: Date
): FoldedBranchStats {
  const rootCx = root.x + estimateCardBox(root).w / 2;
  const leftSeeds: string[] = [];
  const rightSeeds: string[] = [];
  for (const cid of directChildIds) {
    if (!hidden.has(cid)) continue;
    const child = adj.nodeById.get(cid);
    if (!child) continue;
    const childCx = child.x + estimateCardBox(child).w / 2;
    if (childCx < rootCx - 12) leftSeeds.push(cid);
    else rightSeeds.push(cid);
  }

  const isBilateral = leftSeeds.length > 0 && rightSeeds.length > 0;
  const badgeSide: "left" | "right" = leftSeeds.length > 0 && rightSeeds.length === 0 ? "left" : "right";
  const all = summarizeHiddenSubset(badgeSide, hidden, adj.nodeById, now);

  let sides: FoldedSideBadge[];
  if (!isBilateral) {
    sides = [all];
  } else {
    const leftDist = bfsSideDistances(leftSeeds, hidden, adj.solidOutSameFrame);
    const rightDist = bfsSideDistances(rightSeeds, hidden, adj.solidOutSameFrame);
    const leftIds: string[] = [];
    const rightIds: string[] = [];
    for (const hid of all.hiddenIds) {
      const ld = leftDist.get(hid);
      const rd = rightDist.get(hid);
      if (ld !== undefined && rd === undefined) {
        leftIds.push(hid);
      } else if (rd !== undefined && ld === undefined) {
        rightIds.push(hid);
      } else if (ld !== undefined && rd !== undefined && ld !== rd) {
        if (ld < rd) leftIds.push(hid);
        else rightIds.push(hid);
      } else {
        const hn = adj.nodeById.get(hid);
        const cx = hn ? hn.x + estimateCardBox(hn).w / 2 : rootCx;
        if (cx < rootCx - 12) leftIds.push(hid);
        else rightIds.push(hid);
      }
    }
    sides = [];
    if (leftIds.length > 0) sides.push(summarizeHiddenSubset("left", leftIds, adj.nodeById, now));
    if (rightIds.length > 0) sides.push(summarizeHiddenSubset("right", rightIds, adj.nodeById, now));
    if (sides.length === 0) sides = [all];
  }

  return {
    rootId: root.id,
    total: all.total,
    done: all.done,
    active: all.active,
    core: all.core,
    waiting: all.waiting,
    fuzzy: all.fuzzy,
    urgent: all.urgent,
    allDone: all.allDone,
    badgeSide,
    isBilateral: sides.length === 2,
    sides,
    hiddenIds: all.hiddenIds,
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
        adj,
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
