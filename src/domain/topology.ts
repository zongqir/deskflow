import type { CanvasLayer, CardNode } from "../../shared/types.js";

export type CanvasLens = "all" | "focus" | "frontier";

export type TopologyRole =
  | "done"
  | "recede"
  | "container"
  | "clarify"
  | "waiting"
  | "actionable"
  | "blocked"
  | "standalone";

export interface NodeTopologyInfo {
  nodeId: string;
  role: TopologyRole;
  /** Number of active (not done, not recede, not container) downstream nodes reachable via solid edges */
  blockedDownstream: number;
  /** Number of direct active solid upstream blockers (excluding done, recede, container roots) */
  unmetUpstreamCount: number;
  /**
   * Real bottleneck gate:
   * - Active (not done, not recede, not container)
   * - Either blocks >= 2 active downstream nodes, OR is fuzzy (`clarify`) while blocking >= 1 active downstream node
   */
  isBottleneck: boolean;
  /** Direct active solid upstream blocker IDs */
  blockerIds: string[];
}

export interface LayerTopologyAnalysis {
  /** True when the layer contains at least one solid dependency edge involving active non-container nodes */
  hasDependencyFlow: boolean;
  byId: Map<string, NodeTopologyInfo>;
  actionableIds: string[];
  clarifyIds: string[];
  waitingIds: string[];
  bottleneckIds: string[];
  blockedIds: string[];
  containerIds: string[];
}

function isUnmarkedContainerCandidate(
  node: CardNode,
  hasLabeledIn: boolean,
  hasLabeledOut: boolean
): boolean {
  return (
    !node.done &&
    node.weight === 0 &&
    node.flow === "none" &&
    !node.deadline &&
    (!node.shape || node.shape === "rect") &&
    !hasLabeledIn &&
    !hasLabeledOut
  );
}

/**
 * Pure O(V*(V+E)) cycle-safe single-track topology analyzer:
 * - Only solid edges (`!edge.dashed`) carry blocking dependency semantics; dashed edges are non-blocking references.
 * - Completed (`done`) and abandoned (`weight === -1` recede) nodes never block downstream work and are excluded from active counts.
 * - Scheme C cascading container detection: unmarked, unlabeled, rect-shape multi-child (`outDeg >= 2`) root headers
 *   cascade top-down to single-parent (`inDeg === 1`, from a container) multi-child sub-headers so multi-level mindmaps
 *   expose concrete leaves directly without false blocking alarms. Orbs, deadlines, edge labels, non-rect workflow shapes,
 *   single chains (`outDeg === 1`), or diamond joins (`inDeg >= 2`) immediately activate real dependency blocking.
 */
export function analyzeLayerTopology(layer: CanvasLayer): LayerTopologyAnalysis {
  const nodeById = new Map(layer.nodes.map((n) => [n.id, n]));
  const solidOut = new Map<string, string[]>();
  const solidIn = new Map<string, string[]>();
  const hasLabeledOut = new Set<string>();
  const hasLabeledIn = new Set<string>();
  for (const n of layer.nodes) {
    solidOut.set(n.id, []);
    solidIn.set(n.id, []);
  }

  const seenSolidPair = new Set<string>();
  for (const e of layer.edges) {
    if (e.dashed || e.from === e.to) continue;
    if (!nodeById.has(e.from) || !nodeById.has(e.to)) continue;
    if ((e.label ?? "").trim().length > 0) {
      hasLabeledOut.add(e.from);
      hasLabeledIn.add(e.to);
    }
    const key = `${e.from}->${e.to}`;
    if (seenSolidPair.has(key)) continue;
    seenSolidPair.add(key);
    solidOut.get(e.from)!.push(e.to);
    solidIn.get(e.to)!.push(e.from);
  }

  const containerSet = new Set<string>();
  const containerQueue: string[] = [];
  for (const n of layer.nodes) {
    if (
      solidIn.get(n.id)!.length === 0 &&
      solidOut.get(n.id)!.length >= 2 &&
      isUnmarkedContainerCandidate(n, hasLabeledIn.has(n.id), hasLabeledOut.has(n.id))
    ) {
      containerSet.add(n.id);
      containerQueue.push(n.id);
    }
  }
  while (containerQueue.length > 0) {
    const parentId = containerQueue.shift()!;
    for (const childId of solidOut.get(parentId) ?? []) {
      if (containerSet.has(childId)) continue;
      const child = nodeById.get(childId);
      const parents = solidIn.get(childId) ?? [];
      if (
        child &&
        parents.length === 1 &&
        parents[0] === parentId &&
        (solidOut.get(childId)?.length ?? 0) >= 2 &&
        isUnmarkedContainerCandidate(child, hasLabeledIn.has(childId), hasLabeledOut.has(childId))
      ) {
        containerSet.add(childId);
        containerQueue.push(childId);
      }
    }
  }

  // Active non-container nodes that participate in real work flow
  const isActiveWorkNode = (n: CardNode): boolean =>
    !n.done && n.weight !== -1 && !containerSet.has(n.id);

  // Track which nodes participate in solid edges (and whether real non-container dependency depth exists)
  const inConnectedSolid = new Set<string>();
  let hasRealDependencyEdge = false;
  for (const e of layer.edges) {
    if (e.dashed || e.from === e.to) continue;
    if (!nodeById.has(e.from) || !nodeById.has(e.to)) continue;
    inConnectedSolid.add(e.from);
    inConnectedSolid.add(e.to);
    if (!containerSet.has(e.from) && !containerSet.has(e.to)) {
      hasRealDependencyEdge = true;
    }
  }

  const hasDependencyFlow = hasRealDependencyEdge;

  // Compute reachable active downstream work count via solid edges (cycle-safe BFS)
  const countReachableActiveDownstream = (startId: string): number => {
    const visited = new Set<string>([startId]);
    const queue = [...(solidOut.get(startId) ?? [])];
    let count = 0;
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (visited.has(cur)) continue;
      visited.add(cur);
      const node = nodeById.get(cur);
      if (!node) continue;
      if (isActiveWorkNode(node)) {
        count += 1;
      }
      // Continue traversal even through done/recede bridges only if active or container
      if (node.weight !== -1) {
        for (const nxt of solidOut.get(cur) ?? []) {
          if (!visited.has(nxt)) queue.push(nxt);
        }
      }
    }
    return count;
  };

  const byId = new Map<string, NodeTopologyInfo>();
  const actionableIds: string[] = [];
  const clarifyIds: string[] = [];
  const waitingIds: string[] = [];
  const bottleneckIds: string[] = [];
  const blockedIds: string[] = [];
  const containerIds: string[] = [];

  for (const n of layer.nodes) {
    if (n.done) {
      byId.set(n.id, {
        nodeId: n.id,
        role: "done",
        blockedDownstream: 0,
        unmetUpstreamCount: 0,
        isBottleneck: false,
        blockerIds: [],
      });
      continue;
    }

    if (n.weight === -1) {
      byId.set(n.id, {
        nodeId: n.id,
        role: "recede",
        blockedDownstream: 0,
        unmetUpstreamCount: 0,
        isBottleneck: false,
        blockerIds: [],
      });
      continue;
    }

    if (containerSet.has(n.id)) {
      containerIds.push(n.id);
      byId.set(n.id, {
        nodeId: n.id,
        role: "container",
        blockedDownstream: 0,
        unmetUpstreamCount: 0,
        isBottleneck: false,
        blockerIds: [],
      });
      continue;
    }

    const blockerIds = (solidIn.get(n.id) ?? []).filter((upId) => {
      const up = nodeById.get(upId);
      return Boolean(up && isActiveWorkNode(up));
    });
    const unmetUpstreamCount = blockerIds.length;
    const blockedDownstream = countReachableActiveDownstream(n.id);
    const isBottleneck =
      blockedDownstream >= 2 ||
      ((n.flow === "fuzzy" || n.flow === "waiting") && blockedDownstream >= 1);

    let role: TopologyRole;
    if (n.flow === "fuzzy") {
      role = "clarify";
      clarifyIds.push(n.id);
    } else if (n.flow === "waiting") {
      role = "waiting";
      waitingIds.push(n.id);
    } else if (unmetUpstreamCount > 0) {
      role = "blocked";
      blockedIds.push(n.id);
    } else if (hasDependencyFlow && inConnectedSolid.has(n.id)) {
      role = "actionable";
      actionableIds.push(n.id);
    } else {
      role = "standalone";
    }

    if (isBottleneck) {
      bottleneckIds.push(n.id);
    }

    byId.set(n.id, {
      nodeId: n.id,
      role,
      blockedDownstream,
      unmetUpstreamCount,
      isBottleneck,
      blockerIds,
    });
  }

  // Sort bottlenecks by impact: blocked downstream count desc, fuzzy first, core first
  bottleneckIds.sort((aId, bId) => {
    const ia = byId.get(aId)!;
    const ib = byId.get(bId)!;
    if (ia.blockedDownstream !== ib.blockedDownstream) {
      return ib.blockedDownstream - ia.blockedDownstream;
    }
    const na = nodeById.get(aId)!;
    const nb = nodeById.get(bId)!;
    const fa = na.flow === "fuzzy" ? 2 : na.flow === "waiting" ? 1 : 0;
    const fb = nb.flow === "fuzzy" ? 2 : nb.flow === "waiting" ? 1 : 0;
    if (fa !== fb) return fb - fa;
    return nb.weight - na.weight;
  });

  return {
    hasDependencyFlow,
    byId,
    actionableIds,
    clarifyIds,
    waitingIds,
    bottleneckIds,
    blockedIds,
    containerIds,
  };
}

/**
 * Determine whether a node is highlighted (not dimmed) in the `frontier` topology lens:
 * - Actionable frontier nodes (`actionable`), internal stop-gates (`clarify`), and external wait gates (`waiting`) stay sharp.
 * - Real bottlenecks (`isBottleneck`) stay sharp even inside cycles so no layer ever dims completely blank.
 * - Blocked downstream nodes, completed nodes, receded branches, pure category containers, and unrelated drafts dim back.
 */
export function isNodeLitInFrontier(info: NodeTopologyInfo | undefined): boolean {
  if (!info) return false;
  if (info.role === "actionable" || info.role === "clarify" || info.role === "waiting") return true;
  return info.isBottleneck;
}
