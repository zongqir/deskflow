import type { CanvasLayer, CardNode, EdgeItem, StageFrame, Weight } from "../../shared/types.js";
import { t } from "../../shared/i18n/index.js";
import { bySpatialOrder } from "./mobileOutline.js";

export const MAX_OUTLINE_DEPTH = 32;

export interface BoardOutlineRef {
  nodeId: string;
  title: string;
  label?: string;
}

export interface BoardOutlineDoneItem {
  id: string;
  nodeId: string;
  path: string[];
  trail: string[];
  title: string;
  weight: Weight;
}

export interface ForestItem {
  node: CardNode;
  primaryEdge?: EdgeItem;
  extraUpstream: BoardOutlineRef[];
  edgeChildren: ForestItem[];
}

export function makeOutlineCardKey(path: readonly string[], nodeId: string): string {
  return `${path.join("/")}:${nodeId}`;
}

export function outlineCardLabel(node: CardNode): string {
  const txt = node.title.trim();
  return txt.length > 0 ? txt : t("common.untitledCard");
}

export function sortFramesSpatial(frames: readonly StageFrame[]): StageFrame[] {
  return [...frames].sort((a, b) => {
    const rowBandA = Math.round(a.y / 180);
    const rowBandB = Math.round(b.y / 180);
    if (rowBandA !== rowBandB) return rowBandA - rowBandB;
    if (Math.abs(a.x - b.x) > 12) return a.x - b.x;
    return a.y !== b.y ? a.y - b.y : a.id.localeCompare(b.id);
  });
}

export function countActiveInLayer(layer: CanvasLayer, depth = 0): number {
  if (depth >= MAX_OUTLINE_DEPTH) return 0;
  let total = 0;
  for (const n of layer.nodes) {
    if (!n.done) total += 1;
    if (n.children.nodes.length > 0) {
      total += countActiveInLayer(n.children, depth + 1);
    }
  }
  return total;
}

export function collectLayerDoneItems(
  layer: CanvasLayer,
  path: string[],
  trail: string[],
  out: BoardOutlineDoneItem[],
  depth = 0
): void {
  if (depth >= MAX_OUTLINE_DEPTH) return;
  const sorted = [...layer.nodes].sort(bySpatialOrder);
  for (const n of sorted) {
    const label = outlineCardLabel(n);
    if (n.done) {
      out.push({
        id: `done:${makeOutlineCardKey(path, n.id)}`,
        nodeId: n.id,
        path: [...path],
        trail: [...trail],
        title: label,
        weight: n.weight,
      });
    }
    if (n.children.nodes.length > 0) {
      collectLayerDoneItems(n.children, [...path, n.id], [...trail, label], out, depth + 1);
    }
  }
}

function computeAliveSubset(
  subset: readonly CardNode[],
  intraEdges: readonly EdgeItem[],
  subActiveMemo: ReadonlyMap<string, boolean>
): Set<string> {
  const byId = new Map(subset.map((n) => [n.id, n]));
  const revAdj = new Map<string, string[]>();
  for (const n of subset) revAdj.set(n.id, []);
  for (const e of intraEdges) {
    if (e.from !== e.to && byId.has(e.from) && byId.has(e.to)) {
      revAdj.get(e.to)!.push(e.from);
    }
  }

  const alive = new Set<string>();
  const queue: string[] = [];
  for (const n of subset) {
    if (!n.done || subActiveMemo.get(n.id)) {
      alive.add(n.id);
      queue.push(n.id);
    }
  }
  // Keep completed parent bridges intact when active descendants sit beneath them
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const parentId of revAdj.get(cur) ?? []) {
      if (!alive.has(parentId)) {
        alive.add(parentId);
        queue.push(parentId);
      }
    }
  }
  return alive;
}

export function buildForestForSubset(
  subset: readonly CardNode[],
  allLayerNodes: ReadonlyMap<string, CardNode>,
  allLayerEdges: readonly EdgeItem[],
  subActiveMemo: ReadonlyMap<string, boolean>
): { roots: ForestItem[]; fullyDone: CardNode[] } {
  const subsetIds = new Set(subset.map((n) => n.id));
  const intraEdges = allLayerEdges.filter(
    (e) => e.from !== e.to && subsetIds.has(e.from) && subsetIds.has(e.to)
  );
  const aliveIds = computeAliveSubset(subset, intraEdges, subActiveMemo);

  const activeNodes = subset.filter((n) => aliveIds.has(n.id));
  const fullyDone = subset.filter((n) => !aliveIds.has(n.id)).sort(bySpatialOrder);
  if (activeNodes.length === 0) return { roots: [], fullyDone };

  const nodeMap = new Map(activeNodes.map((n) => [n.id, n]));
  const outgoing = new Map<string, EdgeItem[]>();
  const incomingIntra = new Map<string, EdgeItem[]>();
  const incomingAll = new Map<string, EdgeItem[]>();
  for (const n of activeNodes) {
    outgoing.set(n.id, []);
    incomingIntra.set(n.id, []);
    incomingAll.set(n.id, []);
  }
  for (const e of allLayerEdges) {
    if (e.from === e.to || !nodeMap.has(e.to) || !allLayerNodes.has(e.from)) continue;
    incomingAll.get(e.to)!.push(e);
    if (nodeMap.has(e.from)) {
      outgoing.get(e.from)!.push(e);
      incomingIntra.get(e.to)!.push(e);
    }
  }

  const compareEdgeOrder = (a: EdgeItem, b: EdgeItem, getNode: (e: EdgeItem) => CardNode) => {
    if (Boolean(a.dashed) !== Boolean(b.dashed)) return a.dashed ? 1 : -1;
    const na = getNode(a);
    const nb = getNode(b);
    if (na.done !== nb.done) return na.done ? 1 : -1;
    return bySpatialOrder(na, nb);
  };
  for (const list of outgoing.values()) {
    list.sort((a, b) => compareEdgeOrder(a, b, (e) => nodeMap.get(e.to)!));
  }
  for (const list of incomingIntra.values()) {
    list.sort((a, b) => compareEdgeOrder(a, b, (e) => nodeMap.get(e.from)!));
  }

  const primaryParentById = new Map<string, EdgeItem>();
  for (const n of activeNodes) {
    const ins = incomingIntra.get(n.id) ?? [];
    if (ins.length > 0) primaryParentById.set(n.id, ins[0]);
  }

  const placed = new Set<string>();

  const buildItem = (node: CardNode, parentId: string | null, primaryEdge?: EdgeItem): ForestItem => {
    placed.add(node.id);
    const edgeChildren: ForestItem[] = [];
    for (const e of outgoing.get(node.id) ?? []) {
      if (placed.has(e.to)) continue;
      const preferred = primaryParentById.get(e.to);
      if (preferred && preferred.from !== node.id && !placed.has(preferred.from)) {
        continue;
      }
      const child = nodeMap.get(e.to);
      if (child) edgeChildren.push(buildItem(child, node.id, e));
    }

    const extraUpstream: BoardOutlineRef[] = [];
    const seenUp = new Set<string>();
    for (const inEdge of incomingAll.get(node.id) ?? []) {
      if (inEdge.from === parentId || seenUp.has(inEdge.from)) continue;
      seenUp.add(inEdge.from);
      const src = allLayerNodes.get(inEdge.from);
      if (src) {
        extraUpstream.push({
          nodeId: src.id,
          title: outlineCardLabel(src),
          label: inEdge.label,
        });
      }
    }

    return { node, primaryEdge, extraUpstream, edgeChildren };
  };

  const roots: ForestItem[] = [];
  const zeroIn = activeNodes
    .filter((n) => (incomingIntra.get(n.id)?.length ?? 0) === 0)
    .sort(bySpatialOrder);
  for (const r of zeroIn) {
    if (!placed.has(r.id)) roots.push(buildItem(r, null));
  }
  const remaining = activeNodes.filter((n) => !placed.has(n.id)).sort(bySpatialOrder);
  for (const r of remaining) {
    if (!placed.has(r.id)) roots.push(buildItem(r, null));
  }
  for (const n of [...activeNodes].sort(bySpatialOrder)) {
    if (!placed.has(n.id)) roots.push(buildItem(n, null));
  }

  return { roots, fullyDone };
}
