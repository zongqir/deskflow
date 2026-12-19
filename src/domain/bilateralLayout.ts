import type { BranchSide, CardNode } from "../../shared/types.js";
import { LAYOUT_COL_GAP, type CardBoxSize } from "./cardBox.js";
import { layoutDagWithElk } from "./elkLayout.js";
import {
  classifyHubChildren,
  isWeaklyConnectedTo,
  nodeCenterX,
  normalizeLocalLayout,
  orientAttachmentsOutward,
  runGraphBfs,
  SIDE_THRESHOLD_PX,
  type LayoutEdge,
  type LocalLayoutResult,
} from "./layoutComponents.js";
import { detectStructuralTree, layoutPureTree } from "./treeLayout.js";

export interface BilateralHubPlan {
  hub: CardNode;
  leftNodes: CardNode[];
  rightNodes: CardNode[];
  leftEdges: LayoutEdge[];
  rightEdges: LayoutEdge[];
}

interface ReachScore {
  solid: number;
  all: number;
}

const INF = Number.MAX_SAFE_INTEGER;

function compareScores(a: ReachScore, b: ReachScore): number {
  const aSolid = a.solid < INF ? 0 : 1;
  const bSolid = b.solid < INF ? 0 : 1;
  if (aSolid !== bSolid) return aSolid - bSolid;
  return a.solid !== b.solid ? a.solid - b.solid : a.all - b.all;
}

function scoreSideReach(
  seeds: ReadonlyArray<string>,
  solidAdj: ReadonlyMap<string, string[]>,
  allAdj: ReadonlyMap<string, string[]>,
  canVisit: (id: string) => boolean
): Map<string, ReachScore> {
  const solidDist = runGraphBfs(seeds, solidAdj, canVisit);
  const allDist = runGraphBfs(seeds, allAdj, canVisit);
  const scores = new Map<string, ReachScore>();
  for (const [id, d] of allDist) scores.set(id, { solid: solidDist.get(id) ?? INF, all: d });
  for (const [id, d] of solidDist) {
    if (!scores.has(id)) scores.set(id, { solid: d, all: d });
  }
  return scores;
}

function applySideScores(
  ids: ReadonlyArray<string>,
  hubCx: number,
  leftScores: ReadonlyMap<string, ReachScore>,
  rightScores: ReadonlyMap<string, ReachScore>,
  cxMap: ReadonlyMap<string, number>,
  sideOf: Map<string, BranchSide>
): void {
  for (const id of ids) {
    if (sideOf.has(id)) continue;
    const ls = leftScores.get(id);
    const rs = rightScores.get(id);
    if (ls && !rs) sideOf.set(id, "left");
    else if (rs && !ls) sideOf.set(id, "right");
    else if (ls && rs) {
      const cmp = compareScores(ls, rs);
      sideOf.set(
        id,
        cmp < 0 ? "left" : cmp > 0 ? "right" : (cxMap.get(id) ?? hubCx) < hubCx ? "left" : "right"
      );
    }
  }
}

/**
 * Partition `comp \ {hub}` by decomposing `G \ {hub}` into its undirected articulation components:
 * - Unbridged branch components belong cleanly to whichever side of `hub` enters them (automatically
 *   carrying reverse/auxiliary attachments like `U -.-> T` and dragged-across descendants).
 * - Only a component bridged across both sides by a cross-side edge runs a fenced-then-open split.
 */
function partitionAroundHub(
  hub: CardNode,
  comp: CardNode[],
  edges: ReadonlyArray<LayoutEdge>,
  cxMap: ReadonlyMap<string, number>
): BilateralHubPlan | null {
  const hubCx = cxMap.get(hub.id) ?? hub.x;
  const allOut = new Map<string, string[]>(comp.map((n) => [n.id, []]));
  const solidOut = new Map<string, string[]>(comp.map((n) => [n.id, []]));
  const allUndir = new Map<string, string[]>(comp.map((n) => [n.id, []]));
  const solidUndir = new Map<string, string[]>(comp.map((n) => [n.id, []]));
  const directSeen = new Set<string>();
  const directChildren: string[] = [];

  for (const e of edges) {
    if (e.from === e.to) continue;
    if (e.to !== hub.id) {
      allOut.get(e.from)?.push(e.to);
      if (!e.dashed) solidOut.get(e.from)?.push(e.to);
    }
    if (e.from === hub.id && !directSeen.has(e.to)) {
      directSeen.add(e.to);
      directChildren.push(e.to);
    }
    if (e.from !== hub.id && e.to !== hub.id) {
      allUndir.get(e.from)?.push(e.to);
      allUndir.get(e.to)?.push(e.from);
      if (!e.dashed) {
        solidUndir.get(e.from)?.push(e.to);
        solidUndir.get(e.to)?.push(e.from);
      }
    }
  }
  if (directChildren.length < 2) return null;

  const { leftRoots, rightRoots } = classifyHubChildren(hub.id, hubCx, directChildren, allOut, cxMap);
  if (leftRoots.length === 0 || rightRoots.length === 0) return null;

  const leftRootSet = new Set(leftRoots);
  const rightRootSet = new Set(rightRoots);
  const sideOf = new Map<string, BranchSide>();
  const visited = new Set<string>([hub.id]);

  for (const n of comp) {
    if (visited.has(n.id)) continue;
    const subIds = Array.from(runGraphBfs([n.id], allUndir, (id) => id !== hub.id).keys());
    for (const id of subIds) visited.add(id);

    const subLeft = subIds.filter((id) => leftRootSet.has(id));
    const subRight = subIds.filter((id) => rightRootSet.has(id));

    if (subLeft.length > 0 && subRight.length === 0) {
      for (const id of subIds) sideOf.set(id, "left");
    } else if (subRight.length > 0 && subLeft.length === 0) {
      for (const id of subIds) sideOf.set(id, "right");
    } else if (subLeft.length === 0 && subRight.length === 0) {
      const meanCx = subIds.reduce((acc, id) => acc + (cxMap.get(id) ?? hubCx), 0) / subIds.length;
      const side: BranchSide = meanCx < hubCx ? "left" : "right";
      for (const id of subIds) sideOf.set(id, side);
    } else {
      // Cross-side bridged component: seed direct roots, run same-side fenced directed BFS, then open undirected cut
      const subSet = new Set(subIds);
      for (const id of subLeft) sideOf.set(id, "left");
      for (const id of subRight) sideOf.set(id, "right");

      const fencedL = scoreSideReach(
        subLeft,
        solidOut,
        allOut,
        (id) => subSet.has(id) && !rightRootSet.has(id) && (cxMap.get(id) ?? hubCx) <= hubCx + SIDE_THRESHOLD_PX
      );
      const fencedR = scoreSideReach(
        subRight,
        solidOut,
        allOut,
        (id) => subSet.has(id) && !leftRootSet.has(id) && (cxMap.get(id) ?? hubCx) >= hubCx - SIDE_THRESHOLD_PX
      );
      applySideScores(subIds, hubCx, fencedL, fencedR, cxMap, sideOf);

      if (subIds.some((id) => !sideOf.has(id))) {
        const lSeeds = subIds.filter((id) => sideOf.get(id) === "left");
        const rSeeds = subIds.filter((id) => sideOf.get(id) === "right");
        const openL = scoreSideReach(lSeeds, solidUndir, allUndir, (id) => subSet.has(id) && sideOf.get(id) !== "right");
        const openR = scoreSideReach(rSeeds, solidUndir, allUndir, (id) => subSet.has(id) && sideOf.get(id) !== "left");
        applySideScores(subIds, hubCx, openL, openR, cxMap, sideOf);
      }
    }
  }

  if (sideOf.size !== comp.length - 1) return null;

  const leftSet = new Set<string>();
  const rightSet = new Set<string>();
  const leftNodes: CardNode[] = [];
  const rightNodes: CardNode[] = [];
  for (const n of comp) {
    if (n.id === hub.id) continue;
    if (sideOf.get(n.id) === "left") {
      leftSet.add(n.id);
      leftNodes.push(n);
    } else {
      rightSet.add(n.id);
      rightNodes.push(n);
    }
  }
  if (leftNodes.length === 0 || rightNodes.length === 0) return null;

  // Reject centered converging diamonds (e.g. H -> A(-200) -> M(0) <- B(+200) <- H)
  const solidInLeft = new Set<string>();
  const solidInRight = new Set<string>();
  for (const e of edges) {
    if (e.dashed || e.to === hub.id) continue;
    if (leftSet.has(e.from)) solidInLeft.add(e.to);
    if (rightSet.has(e.from)) solidInRight.add(e.to);
  }
  for (const id of solidInLeft) {
    if (solidInRight.has(id) && Math.abs((cxMap.get(id) ?? hubCx) - hubCx) <= SIDE_THRESHOLD_PX) {
      return null;
    }
  }

  const sideEdgesWithHub = (set: ReadonlySet<string>) =>
    edges.filter((e) => (e.from === hub.id || set.has(e.from)) && (e.to === hub.id || set.has(e.to)));
  const leftWithHub = sideEdgesWithHub(leftSet);
  const rightWithHub = sideEdgesWithHub(rightSet);
  if (!isWeaklyConnectedTo(hub.id, leftSet, leftWithHub) || !isWeaklyConnectedTo(hub.id, rightSet, rightWithHub)) {
    return null;
  }

  return {
    hub,
    leftNodes,
    rightNodes,
    leftEdges: leftWithHub.filter((e) => e.to !== hub.id),
    rightEdges: rightWithHub.filter((e) => e.to !== hub.id),
  };
}

/**
 * Detect whether a non-tree connected component is a bilateral hub graph (branches placed on both
 * left and right sides of a central hub, even with cycles, diamonds, cross-links, or auxiliary roots).
 */
export function detectBilateralHub(
  comp: CardNode[],
  edges: ReadonlyArray<LayoutEdge>,
  sizeOf: (id: string) => CardBoxSize
): BilateralHubPlan | null {
  if (comp.length < 3 || edges.length < 2) return null;

  const cxMap = new Map<string, number>();
  const allInDeg = new Map<string, number>();
  const solidInDeg = new Map<string, number>();
  const allOutDeg = new Map<string, number>();
  const outLeft = new Map<string, number>();
  const outRight = new Map<string, number>();
  let minCx = Infinity;
  let maxCx = -Infinity;

  for (const n of comp) {
    const cx = nodeCenterX(n, sizeOf);
    cxMap.set(n.id, cx);
    allInDeg.set(n.id, 0);
    solidInDeg.set(n.id, 0);
    allOutDeg.set(n.id, 0);
    outLeft.set(n.id, 0);
    outRight.set(n.id, 0);
    minCx = Math.min(minCx, cx);
    maxCx = Math.max(maxCx, cx);
  }

  let hasSolid = false;
  for (const e of edges) {
    if (e.from === e.to || !cxMap.has(e.from) || !cxMap.has(e.to)) continue;
    allInDeg.set(e.to, (allInDeg.get(e.to) ?? 0) + 1);
    allOutDeg.set(e.from, (allOutDeg.get(e.from) ?? 0) + 1);
    if (!e.dashed) {
      hasSolid = true;
      solidInDeg.set(e.to, (solidInDeg.get(e.to) ?? 0) + 1);
    }
    const dx = cxMap.get(e.to)! - cxMap.get(e.from)!;
    if (dx < -SIDE_THRESHOLD_PX) outLeft.set(e.from, (outLeft.get(e.from) ?? 0) + 1);
    else if (dx > SIDE_THRESHOLD_PX) outRight.set(e.from, (outRight.get(e.from) ?? 0) + 1);
  }

  const zeroAllIn = comp.filter((n) => allInDeg.get(n.id) === 0);
  const zeroSolidIn = hasSolid ? comp.filter((n) => solidInDeg.get(n.id) === 0) : [];

  const candidateTiers: CardNode[][] = [];
  const tier1 = zeroAllIn.filter((n) => (allOutDeg.get(n.id) ?? 0) >= 2);
  if (tier1.length > 0) candidateTiers.push(tier1);
  const tier2 = zeroSolidIn.filter((n) => (allOutDeg.get(n.id) ?? 0) >= 2);
  if (tier2.length > 0) candidateTiers.push(tier2);
  if (zeroAllIn.length === 0 && zeroSolidIn.length === 0) {
    const tier3 = comp.filter((n) => (outLeft.get(n.id) ?? 0) > 0 && (outRight.get(n.id) ?? 0) > 0);
    if (tier3.length > 0) candidateTiers.push(tier3);
  }

  const midCx = (minCx + maxCx) / 2;
  const tried = new Set<string>();
  for (const tier of candidateTiers) {
    let bestPlan: BilateralHubPlan | null = null;
    let bestScore: readonly number[] | null = null;
    for (const hub of tier) {
      if (tried.has(hub.id)) continue;
      tried.add(hub.id);
      const plan = partitionAroundHub(hub, comp, edges, cxMap);
      if (!plan) continue;
      const score = [
        -(solidInDeg.get(hub.id) ?? 0),
        -(allInDeg.get(hub.id) ?? 0),
        Math.min(plan.leftNodes.length, plan.rightNodes.length),
        (outLeft.get(hub.id) ?? 0) + (outRight.get(hub.id) ?? 0),
        -Math.abs((cxMap.get(hub.id) ?? midCx) - midCx),
      ];
      const better =
        !bestScore ||
        score.some((v, idx) => v !== bestScore![idx] && v > bestScore![idx] && score.slice(0, idx).every((p, j) => p === bestScore![j]));
      if (better) {
        bestPlan = plan;
        bestScore = score;
      }
    }
    if (bestPlan) return bestPlan;
  }
  return null;
}

function measureSideExtent(
  nodes: CardNode[],
  positions: ReadonlyMap<string, { x: number; y: number }>,
  hubX: number,
  sizeOf: (id: string) => CardBoxSize
) {
  let minY = Infinity;
  let maxY = -Infinity;
  let minRelLeft = Infinity;
  let maxRelRight = -Infinity;
  for (const n of nodes) {
    const p = positions.get(n.id);
    if (!p) continue;
    const s = sizeOf(n.id);
    const relX = p.x - hubX;
    minRelLeft = Math.min(minRelLeft, relX);
    maxRelRight = Math.max(maxRelRight, relX + s.w);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y + s.h);
  }
  return {
    minY,
    blockH: Number.isFinite(minY) ? Math.max(0, maxY - minY) : 0,
    minRelLeft,
    maxRelRight,
  };
}

async function layoutBilateralSide(
  hub: CardNode,
  sideNodes: CardNode[],
  sideEdges: ReadonlyArray<LayoutEdge>,
  side: BranchSide,
  sizeOf: (id: string) => CardBoxSize,
  frameOf?: (id: string) => string | undefined
): Promise<LocalLayoutResult> {
  const nodes = [hub, ...sideNodes];
  const orientedEdges = orientAttachmentsOutward(hub.id, nodes, sideEdges);
  const tree = detectStructuralTree(nodes, orientedEdges, sizeOf, side, frameOf);
  if (tree) return layoutPureTree(tree, sizeOf);
  return layoutDagWithElk(nodes, orientedEdges, sizeOf, {
    forcedDirection: side === "left" ? "LEFT" : "RIGHT",
    anchorRootId: hub.id,
  });
}

/**
 * Lay out left and right sides of a bilateral hub independently (pure tree when acyclic,
 * directional ELK anchored on the hub otherwise), then stitch both sides symmetrically around
 * the hub with guaranteed >= LAYOUT_COL_GAP horizontal clearance and zero overlap.
 */
export async function layoutBilateralHub(
  plan: BilateralHubPlan,
  sizeOf: (id: string) => CardBoxSize,
  frameOf?: (id: string) => string | undefined
): Promise<LocalLayoutResult> {
  const [leftRes, rightRes] = await Promise.all([
    layoutBilateralSide(plan.hub, plan.leftNodes, plan.leftEdges, "left", sizeOf, frameOf),
    layoutBilateralSide(plan.hub, plan.rightNodes, plan.rightEdges, "right", sizeOf, frameOf),
  ]);

  const hubSize = sizeOf(plan.hub.id);
  const leftHubPos = leftRes.positions.get(plan.hub.id) ?? { x: 0, y: 0 };
  const rightHubPos = rightRes.positions.get(plan.hub.id) ?? { x: 0, y: 0 };
  const leftExt = measureSideExtent(plan.leftNodes, leftRes.positions, leftHubPos.x, sizeOf);
  const rightExt = measureSideExtent(plan.rightNodes, rightRes.positions, rightHubPos.x, sizeOf);

  const leftShiftX =
    Number.isFinite(leftExt.maxRelRight) && leftExt.maxRelRight > -LAYOUT_COL_GAP
      ? -(leftExt.maxRelRight + LAYOUT_COL_GAP)
      : 0;
  const rightMinX = hubSize.w + LAYOUT_COL_GAP;
  const rightShiftX =
    Number.isFinite(rightExt.minRelLeft) && rightExt.minRelLeft < rightMinX
      ? rightMinX - rightExt.minRelLeft
      : 0;

  const totalH = Math.max(hubSize.h, leftExt.blockH, rightExt.blockH);
  const leftShiftY = Number.isFinite(leftExt.minY) ? (totalH - leftExt.blockH) / 2 - leftExt.minY : 0;
  const rightShiftY = Number.isFinite(rightExt.minY) ? (totalH - rightExt.blockH) / 2 - rightExt.minY : 0;

  const combined = new Map<string, { x: number; y: number }>();
  combined.set(plan.hub.id, { x: 0, y: (totalH - hubSize.h) / 2 });
  for (const n of plan.leftNodes) {
    const p = leftRes.positions.get(n.id);
    if (p) combined.set(n.id, { x: p.x - leftHubPos.x + leftShiftX, y: p.y + leftShiftY });
  }
  for (const n of plan.rightNodes) {
    const p = rightRes.positions.get(n.id);
    if (p) combined.set(n.id, { x: p.x - rightHubPos.x + rightShiftX, y: p.y + rightShiftY });
  }

  return normalizeLocalLayout(combined, sizeOf);
}
