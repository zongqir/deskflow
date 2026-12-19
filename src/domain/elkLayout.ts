import type { ELK, ElkExtendedEdge, ElkNode } from "elkjs/lib/elk.bundled.js";
import type { CardNode } from "../../shared/types.js";
import {
  LAYOUT_COL_GAP,
  LAYOUT_ROW_GAP,
  type CardBoxSize,
} from "./cardBox.js";
import {
  nodeCenterX,
  normalizeLocalLayout,
  runGraphBfs,
  SIDE_THRESHOLD_PX,
  type LayoutEdge,
  type LocalLayoutResult,
} from "./layoutComponents.js";

export const STAGE_NODE_PREFIX = "__stage__:";

export class ElkUnavailableError extends Error {
  constructor(cause?: unknown) {
    super("ELK layout engine chunk could not be loaded (offline or unavailable)");
    this.name = "ElkUnavailableError";
    if (cause !== undefined) {
      (this as { cause?: unknown }).cause = cause;
    }
  }
}

let elkSingletonPromise: Promise<ELK> | null = null;

export async function getElk(): Promise<ELK> {
  if (!elkSingletonPromise) {
    elkSingletonPromise = import("elkjs/lib/elk.bundled.js")
      .then((mod) => {
        const raw = (mod as unknown as { default?: { default?: unknown } }).default;
        const Ctor = (typeof raw === "function" ? raw : raw?.default) as (new () => ELK) | undefined;
        if (typeof Ctor !== "function") {
          throw new Error("elkjs bundled constructor missing");
        }
        return new Ctor();
      })
      .catch((err) => {
        elkSingletonPromise = null;
        throw new ElkUnavailableError(err);
      });
  }
  return elkSingletonPromise;
}

export interface PlacedItem {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  origY: number;
}

/**
 * Snap nodes sharing an ELK Sugiyama layer column (overlapping X slabs) strictly to the
 * column's near edge (left for RIGHT, right for LEFT) while guaranteeing vertical clearance.
 * Because every node remains strictly inside its own ELK column slab [minX, maxX],
 * column snapping can never introduce horizontal overlaps or breach compound frame padding.
 */
export function alignColumnsBySlab(items: PlacedItem[], direction: "RIGHT" | "LEFT"): void {
  if (items.length <= 1) return;
  const byX = [...items].sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
  const columns: Array<{ minX: number; maxX: number; members: PlacedItem[] }> = [];

  for (const it of byX) {
    const prev = columns[columns.length - 1];
    if (prev && it.x < prev.maxX) {
      prev.members.push(it);
      prev.maxX = Math.max(prev.maxX, it.x + it.w);
    } else {
      columns.push({ minX: it.x, maxX: it.x + it.w, members: [it] });
    }
  }

  for (const col of columns) {
    col.members.sort((a, b) => (Math.abs(a.y - b.y) > 1 ? a.y - b.y : a.origY - b.origY));
    for (let i = 1; i < col.members.length; i++) {
      const prev = col.members[i - 1];
      const curr = col.members[i];
      const minAllowed = prev.y + prev.h + LAYOUT_ROW_GAP;
      if (curr.y < minAllowed) {
        curr.y = minAllowed;
      }
    }
    for (const it of col.members) {
      it.x = direction === "LEFT" ? col.maxX - it.w : col.minX;
    }
  }
}

function inferDirection(
  nodes: ReadonlyMap<string, CardNode>,
  edges: ReadonlyArray<LayoutEdge>,
  sizeOf: (id: string) => CardBoxSize
): "RIGHT" | "LEFT" {
  const countVotes = (subset: ReadonlyArray<LayoutEdge>) => {
    let lrVotes = 0;
    let rlVotes = 0;
    for (const e of subset) {
      const fa = nodes.get(e.from);
      const ta = nodes.get(e.to);
      if (!fa || !ta) continue;
      const dx = nodeCenterX(ta, sizeOf) - nodeCenterX(fa, sizeOf);
      if (dx < -SIDE_THRESHOLD_PX) rlVotes += 1;
      else if (dx > SIDE_THRESHOLD_PX) lrVotes += 1;
    }
    return { lrVotes, rlVotes };
  };
  const solid = edges.filter((e) => !e.dashed);
  const primary = solid.length > 0 ? countVotes(solid) : { lrVotes: 0, rlVotes: 0 };
  const votes = primary.lrVotes + primary.rlVotes > 0 ? primary : countVotes(edges);
  return votes.rlVotes > votes.lrVotes ? "LEFT" : "RIGHT";
}

function computeRootBfsDepths(comp: CardNode[], edges: ReadonlyArray<LayoutEdge>, rootId: string): Map<string, number> {
  const solidOut = new Map<string, string[]>(comp.map((n) => [n.id, []]));
  const allOut = new Map<string, string[]>(comp.map((n) => [n.id, []]));
  for (const e of edges) {
    if (!allOut.has(e.from) || !allOut.has(e.to)) continue;
    allOut.get(e.from)!.push(e.to);
    if (!e.dashed) solidOut.get(e.from)!.push(e.to);
  }
  const dist = runGraphBfs([rootId], solidOut);
  if (dist.size < comp.length) {
    const queue = Array.from(dist.keys());
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const d = dist.get(cur)!;
      for (const nxt of allOut.get(cur) ?? []) {
        if (!dist.has(nxt)) {
          dist.set(nxt, d + 1);
          queue.push(nxt);
        }
      }
    }
  }
  return dist;
}

export function sortNodesReadingOrder(nodes: CardNode[], depthFromRoot?: ReadonlyMap<string, number>): CardNode[] {
  return [...nodes].sort((a, b) => {
    if (depthFromRoot) {
      const da = depthFromRoot.get(a.id) ?? Number.MAX_SAFE_INTEGER;
      const db = depthFromRoot.get(b.id) ?? Number.MAX_SAFE_INTEGER;
      if (da !== db) return da - db;
    }
    return a.y !== b.y ? a.y - b.y : a.x - b.x;
  });
}

export function sortEdgesReadingOrder(edges: ReadonlyArray<LayoutEdge>, nodeMap: ReadonlyMap<string, CardNode>): LayoutEdge[] {
  return [...edges].sort((a, b) => {
    const fa = nodeMap.get(a.from);
    const fb = nodeMap.get(b.from);
    if (fa && fb && fa.y !== fb.y) return fa.y - fb.y;
    const ta = nodeMap.get(a.to);
    const tb = nodeMap.get(b.to);
    return ta && tb ? (ta.y !== tb.y ? ta.y - tb.y : ta.x - tb.x) : 0;
  });
}

function findUniqueSpanningSource(comp: CardNode[], edges: ReadonlyArray<LayoutEdge>): string | null {
  const allIn = new Map<string, number>(comp.map((n) => [n.id, 0]));
  const solidIn = new Map<string, number>(comp.map((n) => [n.id, 0]));
  let hasSolid = false;
  for (const e of edges) {
    if (e.from === e.to || !allIn.has(e.from) || !allIn.has(e.to)) continue;
    allIn.set(e.to, (allIn.get(e.to) ?? 0) + 1);
    if (!e.dashed) {
      hasSolid = true;
      solidIn.set(e.to, (solidIn.get(e.to) ?? 0) + 1);
    }
  }
  const zeroAll = comp.filter((n) => allIn.get(n.id) === 0);
  const zeroSolid = hasSolid ? comp.filter((n) => solidIn.get(n.id) === 0) : [];
  const rootId = zeroAll.length === 1 ? zeroAll[0].id : zeroAll.length === 0 && zeroSolid.length === 1 ? zeroSolid[0].id : null;
  return rootId && computeRootBfsDepths(comp, edges, rootId).size === comp.length ? rootId : null;
}

export interface DagElkOptions {
  forcedDirection?: "RIGHT" | "LEFT";
  anchorRootId?: string;
}

/**
 * General DAG & cyclic subgraph layout powered by lazy-loaded ELK layered algorithm:
 * - LONGEST_PATH_SOURCE keeps direct children of roots in column 1
 * - NODES_AND_EDGES + forceNodeModelOrder prevents upside-down root/sibling flips
 * - GREEDY_MODEL_ORDER handles cycles cleanly without custom reachability oracles
 * - BALANCED Brandes-Kopf alignment centers roots vertically instead of slamming to top/bottom corners
 * - Column slab snapping guarantees 0px near-edge alignment across variable card widths
 */
export async function layoutDagWithElk(
  comp: CardNode[],
  edges: ReadonlyArray<LayoutEdge>,
  sizeOf: (id: string) => CardBoxSize,
  options?: DagElkOptions
): Promise<LocalLayoutResult> {
  const elk = await getElk();
  const anchorRootId = options?.anchorRootId;
  const effectiveEdges = anchorRootId
    ? edges.filter((e) => e.to !== anchorRootId)
    : edges;
  const depthRootId = anchorRootId ?? findUniqueSpanningSource(comp, effectiveEdges);
  const depthMap = depthRootId
    ? computeRootBfsDepths(comp, effectiveEdges, depthRootId)
    : undefined;
  const sortedNodes = sortNodesReadingOrder(comp, depthMap);
  const nodeMap = new Map(sortedNodes.map((n) => [n.id, n]));
  const sortedEdges = sortEdgesReadingOrder(effectiveEdges, nodeMap);
  const direction = options?.forcedDirection ?? inferDirection(nodeMap, sortedEdges, sizeOf);

  const graph: ElkNode = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": direction,
      "elk.layered.layering.strategy": "LONGEST_PATH_SOURCE",
      "elk.layered.nodePlacement.bk.fixedAlignment": "BALANCED",
      "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
      "elk.layered.crossingMinimization.forceNodeModelOrder": "true",
      "elk.layered.cycleBreaking.strategy": "GREEDY_MODEL_ORDER",
      "elk.layered.spacing.nodeNodeBetweenLayers": String(LAYOUT_COL_GAP),
      "elk.spacing.nodeNode": String(LAYOUT_ROW_GAP),
      "elk.spacing.edgeNode": "24",
      "elk.spacing.edgeEdge": "16",
    },
    children: sortedNodes.map((n) => {
      const s = sizeOf(n.id);
      return { id: n.id, width: s.w, height: s.h };
    }),
    edges: sortedEdges.map((e, idx): ElkExtendedEdge => ({
      id: `e-${idx}`,
      sources: [e.from],
      targets: [e.to],
    })),
  };

  const laid = await elk.layout(graph);
  const placed: PlacedItem[] = (laid.children ?? []).map((c) => {
    const s = sizeOf(c.id);
    const orig = nodeMap.get(c.id);
    return {
      id: c.id,
      x: c.x ?? 0,
      y: c.y ?? 0,
      w: s.w,
      h: s.h,
      origY: orig?.y ?? 0,
    };
  });

  alignColumnsBySlab(placed, direction);

  const positions = new Map<string, { x: number; y: number }>();
  for (const it of placed) {
    positions.set(it.id, { x: it.x, y: it.y });
  }
  return normalizeLocalLayout(positions, sizeOf);
}
