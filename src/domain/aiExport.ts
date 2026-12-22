import type { Board, CanvasLayer, CardNode, NestedRadar } from "../../shared/types.js";
import { nodeFlagsToOrb, type AIPlanOrb } from "../../shared/aiPlan.js";
import { isDeadlineUrgent } from "../../shared/deadline.js";
import { t } from "../../shared/i18n/index.js";
import { computeNestedRadar, resolveLayerChain } from "./layerTree.js";
import {
  cardNodeToMd,
  computeSemanticDiff,
  computeSpatialSummary,
  formatLayerPath,
  shortCardTitle,
  type SemanticDiff,
  type SemanticSnapshot,
  type SpatialSummary,
} from "./aiDiff.js";

export * from "./aiDiff.js";

export interface BoardMapNode {
  id: string;
  path: string;
  orb: AIPlanOrb;
  title: string;
  deadline?: string;
  collapsed?: boolean;
  portal?: { boardId: string; nodeId?: string };
  radar?: NestedRadar;
  children?: BoardMapNode[];
}

export interface BoardMapView {
  boardId: string;
  name: string;
  rev: number;
  archived: boolean;
  totalNodes: number;
  nodes: BoardMapNode[];
}

export interface ExportedNodeView {
  id: string;
  orb: AIPlanOrb;
  shape?: string;
  deadline?: string;
  collapsed?: boolean;
  portal?: { boardId: string; nodeId?: string; fallbackTitle?: string };
  md: string;
  sub?: NestedRadar & { dirty?: boolean };
  sub_preview?: string[];
  children?: ExportedLayerBody;
}

export interface ExportedLayerBody {
  stages?: Array<{
    id: string;
    title: string;
    tint?: string;
    parent?: string;
    collapsed?: boolean;
    pinned?: boolean;
    nodes: string[];
  }>;
  nodes: ExportedNodeView[];
  edges?: string[];
  done_folded?: string[];
  truncated_count?: number;
}

export interface LayerExportView {
  board: string;
  name: string;
  rev: number;
  archived: boolean;
  scope: string;
  budget: string;
  breadcrumb?: string[];
  diff_since_last_ai?: SemanticDiff;
  spatial: SpatialSummary;
  stages?: ExportedLayerBody["stages"];
  nodes: ExportedNodeView[];
  edges?: string[];
  done_folded?: string[];
  truncated_count?: number;
}

export interface ExportLayerOptions {
  path?: string[];
  expand?: string[];
  maxNodes?: number;
  includeDone?: boolean;
  autoInline?: boolean;
  prevSnapshot?: SemanticSnapshot | null;
  now?: Date;
}

export interface QueryNodesFilter {
  orbs?: AIPlanOrb[];
  changedOnly?: boolean;
  urgentOnly?: boolean;
  text?: string;
  prevSnapshot?: SemanticSnapshot | null;
  now?: Date;
}

export interface QueryNodeHit {
  path: string;
  id: string;
  orb: AIPlanOrb;
  shape?: string;
  deadline?: string;
  collapsed?: boolean;
  md: string;
  radar?: NestedRadar;
}

export function buildBoardMap(board: Board, maxDepth = 32, now = new Date()): BoardMapView {
  let totalNodes = 0;
  const walk = (layer: CanvasLayer, curPath: string[], depth: number): BoardMapNode[] => {
    const out: BoardMapNode[] = [];
    for (const n of layer.nodes) {
      totalNodes += 1;
      const itemPath = [...curPath, n.id];
      const hasKids = Boolean(n.children && n.children.nodes.length > 0);
      const entry: BoardMapNode = {
        id: n.id,
        path: formatLayerPath(curPath),
        orb: nodeFlagsToOrb(n),
        title: shortCardTitle(n, 30),
      };
      if (n.deadline) entry.deadline = n.deadline;
      if (n.collapsed) entry.collapsed = true;
      if (n.portal) {
        entry.portal = { boardId: n.portal.boardId, ...(n.portal.nodeId ? { nodeId: n.portal.nodeId } : {}) };
      }
      if (hasKids) {
        entry.radar = computeNestedRadar(n.children, now);
        if (depth < maxDepth) {
          entry.children = walk(n.children, itemPath, depth + 1);
        }
      }
      out.push(entry);
    }
    return out;
  };
  const nodes = walk(board.root, [], 0);
  return {
    boardId: board.id,
    name: board.name,
    rev: board.rev ?? 0,
    archived: board.archived,
    totalNodes,
    nodes,
  };
}

function countAllNodes(layer: CanvasLayer): number {
  let total = layer.nodes.length;
  for (const n of layer.nodes) {
    if (n.children && n.children.nodes.length > 0) total += countAllNodes(n.children);
  }
  return total;
}

function formatEdgeShorthand(e: { from: string; to: string; label?: string; dashed?: boolean }): string {
  const arrow = e.dashed ? "-.->" : "->";
  return e.label ? `${e.from} ${arrow} ${e.to} : ${e.label}` : `${e.from} ${arrow} ${e.to}`;
}

export function exportLayerView(board: Board, opts: ExportLayerOptions = {}): LayerExportView {
  const now = opts.now ?? new Date();
  const path = opts.path ?? [];
  const maxNodes = Math.max(1, opts.maxNodes ?? 25);
  const includeDone = Boolean(opts.includeDone);
  const autoInline = opts.autoInline !== false;
  const expandSet = new Set(opts.expand ?? []);

  const chain = resolveLayerChain(board, path);
  const targetEntry = chain[chain.length - 1];
  const targetLayer = targetEntry.layer;
  const resolvedPath = chain.slice(1).map((c) => c.id!).filter(Boolean);

  const diff = opts.prevSnapshot ? computeSemanticDiff(opts.prevSnapshot, board) : undefined;
  const dirtyNodeSet = new Set(diff?.dirtyNodeIds ?? []);
  const dirtyAncSet = new Set(diff?.dirtyAncestorIds ?? []);
  const totalBoardNodes = countAllNodes(board.root);

  let usedBudget = 0;

  const buildLayerBody = (layer: CanvasLayer, allowExpand: boolean): ExportedLayerBody => {
    const doneFolded: string[] = [];
    const candidates: CardNode[] = [];

    for (const n of layer.nodes) {
      const orb = nodeFlagsToOrb(n);
      const isChanged = dirtyNodeSet.has(n.id) || dirtyAncSet.has(n.id);
      if (!includeDone && (orb === "done" || orb === "recede") && !isChanged) {
        doneFolded.push(`${n.id}: ${shortCardTitle(n, 36)} (${orb})`);
      } else {
        candidates.push(n);
      }
    }

    const priorityOf = (n: CardNode): number => {
      if (dirtyNodeSet.has(n.id) || dirtyAncSet.has(n.id)) return 0;
      if (n.flow === "fuzzy") return 1;
      if (n.flow === "waiting") return 2;
      if (n.weight === 1 || n.flow === "active") return 3;
      if (isDeadlineUrgent(n.deadline, now)) return 4;
      return 5;
    };

    const prioritized = candidates
      .map((n, idx) => ({ n, idx, p: priorityOf(n) }))
      .sort((a, b) => (a.p !== b.p ? a.p - b.p : a.idx - b.idx));

    const keptIds = new Set<string>();
    const keptOrdered: CardNode[] = [];
    let truncatedCount = 0;

    for (const item of prioritized) {
      if (usedBudget < maxNodes) {
        usedBudget += 1;
        keptIds.add(item.n.id);
        keptOrdered.push(item.n);
      } else {
        truncatedCount += 1;
      }
    }
    const origOrder = new Map(layer.nodes.map((n, idx) => [n.id, idx]));
    keptOrdered.sort((a, b) => (origOrder.get(a.id) ?? 0) - (origOrder.get(b.id) ?? 0));

    const nodesOut: ExportedNodeView[] = keptOrdered.map((n) => {
      const view: ExportedNodeView = {
        id: n.id,
        orb: nodeFlagsToOrb(n),
        md: cardNodeToMd(n),
      };
      if (n.shape && n.shape !== "rect") view.shape = n.shape;
      if (n.deadline) view.deadline = n.deadline;
      if (n.collapsed) view.collapsed = true;
      if (n.portal) view.portal = { ...n.portal };

      if (n.children && n.children.nodes.length > 0) {
        const radar = computeNestedRadar(n.children, now);
        const isSmallLeafSub =
          autoInline &&
          n.children.nodes.length <= 3 &&
          n.children.nodes.every((c) => !c.children || c.children.nodes.length === 0) &&
          usedBudget + n.children.nodes.length <= maxNodes;
        const shouldExpand =
          allowExpand &&
          (expandSet.has(n.id) ||
            (autoInline && totalBoardNodes <= 15 && usedBudget + radar.total <= maxNodes) ||
            isSmallLeafSub);

        if (shouldExpand) {
          view.children = buildLayerBody(n.children, expandSet.has(n.id) || totalBoardNodes <= 15);
        } else {
          const isDirty = dirtyAncSet.has(n.id);
          view.sub = isDirty ? { ...radar, dirty: true } : radar;
          const preview = n.children.nodes
            .filter((c) => !c.done)
            .slice(0, 3)
            .map((c) => `${c.id}: ${shortCardTitle(c, 28)}`);
          if (preview.length > 0) view.sub_preview = preview;
        }
      }
      return view;
    });

    const framesList = layer.frames ?? [];
    const hasExplicitFrameId = layer.nodes.some((n) => Boolean(n.frameId));
    const childFrameParentIds = new Set(framesList.map((f) => f.parentFrameId).filter(Boolean));
    const stagesOut = framesList
      .map((f) => {
        const members = layer.nodes
          .filter((n) =>
            n.frameId
              ? n.frameId === f.id
              : !hasExplicitFrameId && n.x >= f.x && n.x <= f.x + f.w && n.y >= f.y && n.y <= f.y + f.h
          )
          .map((n) => n.id);
        return {
          id: f.id,
          title: f.title,
          ...(f.tint && f.tint !== "none" ? { tint: f.tint } : {}),
          ...(f.parentFrameId ? { parent: f.parentFrameId } : {}),
          ...(f.collapsed ? { collapsed: true } : {}),
          ...(f.pinned ? { pinned: true } : {}),
          nodes: members,
        };
      })
      .filter((s) => s.nodes.length > 0 || childFrameParentIds.has(s.id) || Boolean(s.collapsed));

    const edgesOut = layer.edges
      .filter((e) => keptIds.has(e.from) || keptIds.has(e.to))
      .map(formatEdgeShorthand);

    return {
      ...(stagesOut.length > 0 ? { stages: stagesOut } : {}),
      nodes: nodesOut,
      ...(edgesOut.length > 0 ? { edges: edgesOut } : {}),
      ...(doneFolded.length > 0 ? { done_folded: doneFolded } : {}),
      ...(truncatedCount > 0 ? { truncated_count: truncatedCount } : {}),
    };
  };

  const body = buildLayerBody(targetLayer, true);

  let breadcrumb: string[] | undefined;
  if (resolvedPath.length > 0) {
    breadcrumb = chain.map((entry, idx) => {
      if (idx === 0 || !entry.node) return t("ai.exportRoot", { title: entry.title });
      const parentLayer = chain[idx - 1].layer;
      const ups = parentLayer.edges.filter((e) => e.to === entry.node!.id).map((e) => e.from);
      const downs = parentLayer.edges.filter((e) => e.from === entry.node!.id).map((e) => e.to);
      const relParts: string[] = [];
      if (ups.length > 0) relParts.push(t("ai.exportUpstream", { ids: ups.join(",") }));
      if (downs.length > 0) relParts.push(t("ai.exportDownstream", { ids: downs.join(",") }));
      const rel = relParts.length > 0 ? ` [${relParts.join(" | ")}]` : "";
      return `${entry.node.id} (${nodeFlagsToOrb(entry.node)}): ${entry.title}${rel}`;
    });
  }

  return {
    board: board.id,
    name: board.name,
    rev: board.rev ?? 0,
    archived: board.archived,
    scope: formatLayerPath(resolvedPath),
    budget: `${usedBudget}/${maxNodes} nodes`,
    ...(breadcrumb ? { breadcrumb } : {}),
    ...(diff && diff.hasChanges ? { diff_since_last_ai: diff } : {}),
    spatial: computeSpatialSummary(targetLayer),
    ...body,
  };
}

export function queryBoardNodes(board: Board, filter: QueryNodesFilter): QueryNodeHit[] {
  const now = filter.now ?? new Date();
  const orbSet = filter.orbs && filter.orbs.length > 0 ? new Set(filter.orbs) : null;
  const qLower = filter.text ? filter.text.trim().toLowerCase() : "";
  const diff = filter.prevSnapshot ? computeSemanticDiff(filter.prevSnapshot, board) : null;
  const changedSet = new Set(diff?.dirtyNodeIds ?? []);

  const hits: QueryNodeHit[] = [];
  const walk = (layer: CanvasLayer, curPath: string[]) => {
    for (const n of layer.nodes) {
      const orb = nodeFlagsToOrb(n);
      const md = cardNodeToMd(n);
      let ok = true;
      if (orbSet && !orbSet.has(orb)) ok = false;
      if (ok && filter.changedOnly && !changedSet.has(n.id)) ok = false;
      if (ok && filter.urgentOnly && !isDeadlineUrgent(n.deadline, now)) ok = false;
      if (ok && qLower && !md.toLowerCase().includes(qLower) && !n.id.toLowerCase().includes(qLower)) {
        ok = false;
      }
      if (ok) {
        const hit: QueryNodeHit = {
          path: formatLayerPath(curPath),
          id: n.id,
          orb,
          md,
        };
        if (n.shape && n.shape !== "rect") hit.shape = n.shape;
        if (n.deadline) hit.deadline = n.deadline;
        if (n.collapsed) hit.collapsed = true;
        if (n.children && n.children.nodes.length > 0) {
          hit.radar = computeNestedRadar(n.children, now);
        }
        hits.push(hit);
      }
      if (n.children && n.children.nodes.length > 0) {
        walk(n.children, [...curPath, n.id]);
      }
    }
  };
  walk(board.root, []);
  return hits;
}
