import type { CanvasLayer, CardNode, EdgeItem, FrameTint } from "../../shared/types.js";
import { isDeadlineUrgent } from "../../shared/deadline.js";
import { t } from "../../shared/i18n/index.js";
import { estimateCardBox } from "./cardBox.js";
import { summarizeUntitledStageFrame } from "./frameTree.js";
import { collectAllLayerEdges, resolveLayerGeometry } from "./layerGeometry.js";

export type MobileLens = "outline" | "focus" | "stage";

export interface OutlineRef {
  id: string;
  title: string;
  label?: string;
}

export interface OutlineRow {
  node: CardNode;
  depth: number;
  parentId: string | null;
  edgeLabel?: string;
  edgeDashed?: boolean;
  childCount: number;
  descendantCount: number;
  extraUpstream: OutlineRef[];
  ancestorTrail: string[];
  ancestorHasMore: boolean[];
  isLastChild: boolean;
}

export interface OutlineGroup {
  id: string;
  kind: "tree" | "priority" | "stage" | "standalone";
  title?: string;
  tint?: FrameTint;
  stageDepth?: 0 | 1;
  rootId?: string;
  rows: OutlineRow[];
}

export interface MobileLayerSummary {
  total: number;
  active: number;
  done: number;
  core: number;
  inProgress: number;
  fuzzy: number;
  waiting: number;
  urgent: number;
  focusCount: number;
  hasEdges: boolean;
  hasFrames: boolean;
}

export interface DoneOutlineEntry {
  node: CardNode;
  parentTitle?: string;
}

export interface MobileOutlineProjection {
  summary: MobileLayerSummary;
  groups: OutlineGroup[];
  doneNodes: DoneOutlineEntry[];
}

interface InternalTreeNode {
  node: CardNode;
  parentId: string | null;
  edgeLabel?: string;
  edgeDashed?: boolean;
  children: InternalTreeNode[];
  descendantCount: number;
  extraUpstream: OutlineRef[];
}

export function bySpatialOrder(a: CardNode, b: CardNode): number {
  if (Math.abs(a.y - b.y) > 12) return a.y - b.y;
  if (Math.abs(a.x - b.x) > 4) return a.x - b.x;
  return a.id.localeCompare(b.id);
}

function flowRank(flow: CardNode["flow"]): number {
  if (flow === "active") return 3;
  if (flow === "fuzzy") return 2;
  if (flow === "waiting") return 1;
  return 0;
}

function byPriorityOrder(a: CardNode, b: CardNode): number {
  if (a.weight !== b.weight) return b.weight - a.weight;
  const fa = flowRank(a.flow);
  const fb = flowRank(b.flow);
  return fa !== fb ? fb - fa : bySpatialOrder(a, b);
}

function isFocusNode(node: CardNode, now: Date): boolean {
  if (node.done || node.weight === -1) return false;
  return (
    node.weight === 1 ||
    node.flow === "active" ||
    node.flow === "fuzzy" ||
    node.flow === "waiting" ||
    isDeadlineUrgent(node.deadline, now)
  );
}

function makeFlatRow(node: CardNode, ancestorTrail: string[] = []): OutlineRow {
  return {
    node,
    depth: 0,
    parentId: null,
    childCount: 0,
    descendantCount: 0,
    extraUpstream: [],
    ancestorTrail,
    ancestorHasMore: [],
    isLastChild: true,
  };
}

function flattenTree(
  treeNode: InternalTreeNode,
  depth: number,
  ancestorHasMore: boolean[],
  isLastChild: boolean,
  ancestorTrail: string[],
  out: OutlineRow[]
): void {
  out.push({
    node: treeNode.node,
    depth,
    parentId: treeNode.parentId,
    edgeLabel: treeNode.edgeLabel,
    edgeDashed: treeNode.edgeDashed,
    childCount: treeNode.children.length,
    descendantCount: treeNode.descendantCount,
    extraUpstream: treeNode.extraUpstream,
    ancestorTrail,
    ancestorHasMore,
    isLastChild,
  });
  const nextTrail = [...ancestorTrail, treeNode.node.title || t("common.untitled")];
  treeNode.children.forEach((child, idx) => {
    const childIsLast = idx === treeNode.children.length - 1;
    const nextGuides = depth === 0 ? [] : [...ancestorHasMore, !isLastChild];
    flattenTree(child, depth + 1, nextGuides, childIsLast, nextTrail, out);
  });
}

function computeBounds(ids: Iterable<string>, nodeMap: ReadonlyMap<string, CardNode>) {
  let minY = Infinity;
  let minX = Infinity;
  for (const id of ids) {
    const n = nodeMap.get(id);
    if (!n) continue;
    if (n.y < minY) minY = n.y;
    if (n.x < minX) minX = n.x;
  }
  return { minY: Number.isFinite(minY) ? minY : 0, minX: Number.isFinite(minX) ? minX : 0 };
}

function buildForestForSubset(subsetNodes: CardNode[], edges: EdgeItem[]) {
  const nodeMap = new Map(subsetNodes.map((n) => [n.id, n]));
  const outgoing = new Map<string, EdgeItem[]>();
  const incoming = new Map<string, EdgeItem[]>();
  const undirected = new Map<string, Set<string>>();

  for (const n of subsetNodes) {
    outgoing.set(n.id, []);
    incoming.set(n.id, []);
    undirected.set(n.id, new Set());
  }
  for (const e of edges) {
    if (e.from === e.to || !nodeMap.has(e.from) || !nodeMap.has(e.to)) continue;
    outgoing.get(e.from)!.push(e);
    incoming.get(e.to)!.push(e);
    undirected.get(e.from)!.add(e.to);
    undirected.get(e.to)!.add(e.from);
  }
  for (const list of outgoing.values()) {
    list.sort((a, b) => bySpatialOrder(nodeMap.get(a.to)!, nodeMap.get(b.to)!));
  }
  for (const list of incoming.values()) {
    list.sort((a, b) => bySpatialOrder(nodeMap.get(a.from)!, nodeMap.get(b.from)!));
  }

  const seenComp = new Set<string>();
  const connectedComps: Array<{ ids: Set<string>; minY: number; minX: number }> = [];
  const standalone: CardNode[] = [];

  for (const n of subsetNodes) {
    if (seenComp.has(n.id)) continue;
    if (undirected.get(n.id)!.size === 0) {
      seenComp.add(n.id);
      standalone.push(n);
      continue;
    }
    const compIds = new Set<string>([n.id]);
    const queue = [n.id];
    seenComp.add(n.id);
    while (queue.length > 0) {
      for (const nxt of undirected.get(queue.shift()!)!) {
        if (!seenComp.has(nxt)) {
          seenComp.add(nxt);
          compIds.add(nxt);
          queue.push(nxt);
        }
      }
    }
    connectedComps.push({ ids: compIds, ...computeBounds(compIds, nodeMap) });
  }

  connectedComps.sort((a, b) => (Math.abs(a.minY - b.minY) > 12 ? a.minY - b.minY : a.minX - b.minX));

  const visited = new Set<string>();
  const trees: Array<{ root: CardNode; rows: OutlineRow[]; minY: number; minX: number }> = [];
  const ancestorTrailById = new Map<string, string[]>();

  const buildNode = (node: CardNode, parentId: string | null, primaryEdge?: EdgeItem): InternalTreeNode => {
    visited.add(node.id);
    const children: InternalTreeNode[] = [];
    for (const e of outgoing.get(node.id) ?? []) {
      if (visited.has(e.to)) continue;
      const child = nodeMap.get(e.to);
      if (child) children.push(buildNode(child, node.id, e));
    }
    const extraUpstream: OutlineRef[] = [];
    const seenUp = new Set<string>();
    for (const inEdge of incoming.get(node.id) ?? []) {
      if (inEdge.from === parentId || seenUp.has(inEdge.from)) continue;
      seenUp.add(inEdge.from);
      const src = nodeMap.get(inEdge.from);
      if (src) extraUpstream.push({ id: src.id, title: src.title || t("common.untitled"), label: inEdge.label });
    }
    const descendantCount = children.reduce((acc, c) => acc + 1 + c.descendantCount, 0);
    return {
      node,
      parentId,
      edgeLabel: primaryEdge?.label,
      edgeDashed: primaryEdge?.dashed,
      children,
      descendantCount,
      extraUpstream,
    };
  };

  const emitFromRoot = (root: CardNode, allowDemoteStandalone: boolean) => {
    if (visited.has(root.id)) return;
    const tree = buildNode(root, null);
    const rows: OutlineRow[] = [];
    flattenTree(tree, 0, [], true, [], rows);
    for (const r of rows) ancestorTrailById.set(r.node.id, r.ancestorTrail);
    if (allowDemoteStandalone && rows.length === 1 && tree.extraUpstream.length === 0) {
      standalone.push(root);
      return;
    }
    trees.push({ root, rows, ...computeBounds(rows.map((r) => r.node.id), nodeMap) });
  };

  for (const comp of connectedComps) {
    const compNodes = Array.from(comp.ids).map((id) => nodeMap.get(id)!);
    const zeroIn = compNodes.filter((n) => (incoming.get(n.id)?.length ?? 0) === 0).sort(bySpatialOrder);
    const roots =
      zeroIn.length > 0
        ? zeroIn
        : [...compNodes].sort((a, b) => (Math.abs(a.x - b.x) > 12 ? a.x - b.x : a.y - b.y));
    for (const r of roots) emitFromRoot(r, true);
    for (const rem of [...compNodes].sort(bySpatialOrder)) emitFromRoot(rem, false);
  }

  trees.sort((a, b) => (Math.abs(a.minY - b.minY) > 12 ? a.minY - b.minY : a.minX - b.minX));
  standalone.sort(byPriorityOrder);
  return { trees, standalone, ancestorTrailById };
}

function buildBuckets(
  buckets: Array<{ id: string; title: string; nodes: CardNode[] }>,
  trails: ReadonlyMap<string, string[]>
): OutlineGroup[] {
  return buckets
    .filter((b) => b.nodes.length > 0)
    .map((b) => ({
      id: b.id,
      kind: "priority" as const,
      title: b.title,
      rows: b.nodes.map((n) => makeFlatRow(n, trails.get(n.id) ?? [])),
    }));
}

function projectStageGroup(
  id: string,
  title: string,
  nodes: CardNode[],
  edges: EdgeItem[],
  tint?: FrameTint
): OutlineGroup {
  const sub = buildForestForSubset(nodes, edges);
  return {
    id,
    kind: "stage",
    title,
    tint,
    rows: [...sub.trees.flatMap((t) => t.rows), ...sub.standalone.map((n) => makeFlatRow(n))],
  };
}

function hasPopulatedFrames(layer: CanvasLayer, activeNodes: CardNode[]): boolean {
  if (!layer.frames?.length || activeNodes.length === 0) return false;
  const ids = new Set(layer.frames.map((f) => f.id));
  if (layer.nodes.some((n) => Boolean(n.frameId))) {
    return activeNodes.some((n) => Boolean(n.frameId && ids.has(n.frameId)));
  }
  const resolved = resolveLayerGeometry(layer);
  return layer.frames.some((f) =>
    activeNodes.some((n) => {
      const r = resolved.rects.get(n.id);
      const cx = r ? r.cx : n.x + estimateCardBox(n).w / 2;
      const cy = r ? r.cy : n.y + estimateCardBox(n).h / 2;
      return cx >= f.x && cx <= f.x + f.w && cy >= f.y && cy <= f.y + f.h;
    })
  );
}

export function buildMobileOutline(
  layer: CanvasLayer,
  lens: MobileLens,
  now = new Date()
): MobileOutlineProjection {
  const activeNodes = layer.nodes.filter((n) => !n.done);
  const doneRaw = layer.nodes.filter((n) => n.done).sort(bySpatialOrder);
  const allNodeMap = new Map(layer.nodes.map((n) => [n.id, n]));
  const activeIdSet = new Set(activeNodes.map((n) => n.id));
  const allEdges = collectAllLayerEdges(layer);
  const hasEdges = allEdges.some(
    (e) => e.from !== e.to && activeIdSet.has(e.from) && activeIdSet.has(e.to)
  );

  let core = 0;
  let inProgress = 0;
  let fuzzy = 0;
  let waiting = 0;
  let urgent = 0;
  let focusCount = 0;
  for (const n of activeNodes) {
    if (n.weight === 1) core += 1;
    if (n.flow === "active") inProgress += 1;
    if (n.flow === "fuzzy" && n.weight !== -1) fuzzy += 1;
    if (n.flow === "waiting" && n.weight !== -1) waiting += 1;
    if (isDeadlineUrgent(n.deadline, now)) urgent += 1;
    if (isFocusNode(n, now)) focusCount += 1;
  }

  const summary: MobileLayerSummary = {
    total: layer.nodes.length,
    active: activeNodes.length,
    done: doneRaw.length,
    core,
    inProgress,
    fuzzy,
    waiting,
    urgent,
    focusCount,
    hasEdges,
    hasFrames: hasPopulatedFrames(layer, activeNodes),
  };

  const doneNodes: DoneOutlineEntry[] = doneRaw.map((node) => {
    const incoming = allEdges.find((e) => e.to === node.id && e.from !== node.id);
    return { node, parentTitle: incoming ? allNodeMap.get(incoming.from)?.title || undefined : undefined };
  });

  const fullForest = buildForestForSubset(activeNodes, allEdges);

  if (lens === "focus") {
    const focusNodes = activeNodes.filter((n) => isFocusNode(n, now));
    const groups = buildBuckets(
      [
        { id: "focus-active", title: t("outline.groupActive"), nodes: focusNodes.filter((n) => n.flow === "active").sort(byPriorityOrder) },
        { id: "focus-core", title: t("outline.groupCore"), nodes: focusNodes.filter((n) => n.flow !== "active" && n.weight === 1).sort(bySpatialOrder) },
        { id: "focus-fuzzy", title: t("outline.groupFuzzy"), nodes: focusNodes.filter((n) => n.flow === "fuzzy" && n.weight !== 1).sort(bySpatialOrder) },
        { id: "focus-waiting", title: t("outline.groupWaiting"), nodes: focusNodes.filter((n) => n.flow === "waiting" && n.weight !== 1).sort(bySpatialOrder) },
        { id: "focus-urgent", title: t("outline.groupUrgent"), nodes: focusNodes.filter((n) => n.weight !== 1 && n.flow === "none").sort(bySpatialOrder) },
      ],
      fullForest.ancestorTrailById
    );
    return { summary, groups, doneNodes: [] };
  }

  if (lens === "stage" && summary.hasFrames && layer.frames) {
    const groups: OutlineGroup[] = [];
    const assigned = new Set<string>();
    const resolved = resolveLayerGeometry(layer);
    const hasAnyExplicitFrameId = layer.nodes.some((n) => Boolean(n.frameId));
    const spatialSort = (a: (typeof layer.frames)[number], b: (typeof layer.frames)[number]) =>
      Math.abs(a.y - b.y) > 24 ? a.y - b.y : a.x - b.x;
    const frameIds = new Set(layer.frames.map((f) => f.id));
    const collectFrameCards = (f: (typeof layer.frames)[number]) => {
      const explicitIds = new Set(layer.nodes.filter((n) => n.frameId === f.id).map((n) => n.id));
      const inside = activeNodes.filter((n) => {
        if (assigned.has(n.id)) return false;
        if (explicitIds.has(n.id)) return true;
        if (hasAnyExplicitFrameId) return false;
        const r = resolved.rects.get(n.id);
        const cx = r ? r.cx : n.x + estimateCardBox(n).w / 2;
        const cy = r ? r.cy : n.y + estimateCardBox(n).h / 2;
        return cx >= f.x && cx <= f.x + f.w && cy >= f.y && cy <= f.y + f.h;
      });
      inside.forEach((n) => assigned.add(n.id));
      return inside;
    };
    const rootFrames = layer.frames.filter((f) => !f.parentFrameId || !frameIds.has(f.parentFrameId)).sort(spatialSort);
    for (const rf of rootFrames) {
      const childFrames = layer.frames.filter((cf) => cf.parentFrameId === rf.id).sort(spatialSort);
      const childGroups: OutlineGroup[] = [];
      for (const cf of childFrames) {
        const cInside = collectFrameCards(cf);
        if (cInside.length > 0) childGroups.push({ ...projectStageGroup(`stage-${cf.id}`, summarizeUntitledStageFrame(cf, cInside), cInside, allEdges, cf.tint), stageDepth: 1 });
      }
      const rInside = collectFrameCards(rf);
      if (rInside.length > 0 || childGroups.length > 0) {
        groups.push({ ...projectStageGroup(`stage-${rf.id}`, summarizeUntitledStageFrame(rf, rInside), rInside, allEdges, rf.tint), stageDepth: 0 });
        groups.push(...childGroups);
      }
    }
    const ungrouped = activeNodes.filter((n) => !assigned.has(n.id));
    if (ungrouped.length > 0) groups.push(projectStageGroup("stage-ungrouped", t("outline.groupUngrouped"), ungrouped, allEdges));
    return { summary, groups, doneNodes };
  }

  if (fullForest.trees.length === 0) {
    const inProgress = fullForest.standalone.filter((n) => n.flow === "active").sort(byPriorityOrder);
    const coreNodes = fullForest.standalone.filter((n) => n.flow !== "active" && n.weight === 1).sort(bySpatialOrder);
    const fuzzyNodes = fullForest.standalone.filter((n) => n.weight === 0 && n.flow === "fuzzy").sort(bySpatialOrder);
    const waitingNodes = fullForest.standalone.filter((n) => n.weight === 0 && n.flow === "waiting").sort(bySpatialOrder);
    const used = new Set([...inProgress, ...coreNodes, ...fuzzyNodes, ...waitingNodes].map((n) => n.id));
    const restNodes = fullForest.standalone.filter((n) => !used.has(n.id)).sort(byPriorityOrder);
    const hasTop = inProgress.length + coreNodes.length + fuzzyNodes.length + waitingNodes.length > 0;
    const groups = buildBuckets(
      [
        { id: "flat-active", title: t("outline.groupActive"), nodes: inProgress },
        { id: "flat-core", title: t("outline.groupCore"), nodes: coreNodes },
        { id: "flat-fuzzy", title: t("outline.groupFuzzy"), nodes: fuzzyNodes },
        { id: "flat-waiting", title: t("outline.groupWaiting"), nodes: waitingNodes },
        { id: "flat-rest", title: hasTop ? t("outline.groupRest") : t("outline.groupDesk"), nodes: restNodes },
      ],
      fullForest.ancestorTrailById
    );
    return { summary, groups, doneNodes };
  }

  const groups: OutlineGroup[] = [];
  const standaloneCore = fullForest.standalone.filter((n) => n.weight === 1).sort(bySpatialOrder);
  const standaloneRest = fullForest.standalone.filter((n) => n.weight !== 1).sort(byPriorityOrder);
  if (standaloneCore.length > 0) {
    groups.push({
      id: "outline-core-standalone",
      kind: "priority",
      rows: standaloneCore.map((n) => makeFlatRow(n)),
    });
  }
  for (const tree of fullForest.trees) {
    groups.push({ id: `tree-${tree.root.id}`, kind: "tree", rootId: tree.root.id, rows: tree.rows });
  }
  if (standaloneRest.length > 0) {
    groups.push({
      id: "outline-standalone",
      kind: "standalone",
      title: t("outline.groupRest"),
      rows: standaloneRest.map((n) => makeFlatRow(n)),
    });
  }
  return { summary, groups, doneNodes };
}

export function filterCollapsedRows(rows: OutlineRow[], collapsedIds: ReadonlySet<string>): OutlineRow[] {
  if (collapsedIds.size === 0) return rows;
  const visible: OutlineRow[] = [];
  let skipDepth: number | null = null;
  for (const row of rows) {
    if (skipDepth !== null) {
      if (row.depth > skipDepth) continue;
      skipDepth = null;
    }
    visible.push(row);
    if (row.childCount > 0 && collapsedIds.has(row.node.id)) skipDepth = row.depth;
  }
  return visible;
}
