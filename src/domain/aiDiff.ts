import type { Board, CanvasLayer, CardNode } from "../../shared/types.js";
import { nodeFlagsToOrb, type AIPlanOrb } from "../../shared/aiPlan.js";
import { extractTitleFromHtml, htmlToMarkdown } from "../../shared/markdown.js";
import { isZhLocale, t } from "../../shared/i18n/index.js";
import { estimateCardBox, getNodeRect } from "./cardBox.js";
import { getCollapsedAncestorsForNode } from "./frameTree.js";
import { resolveNodeFoldState } from "./nodeFold.js";

export interface SnapshotNodeRecord {
  path: string[];
  title: string;
  md: string;
  orb: AIPlanOrb;
  shape?: string;
  deadline?: string;
}

export interface SnapshotEdgeRecord {
  path: string[];
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
}

export interface SemanticSnapshot {
  boardId: string;
  rev: number;
  capturedAt: string;
  nodes: Record<string, SnapshotNodeRecord>;
  edges: SnapshotEdgeRecord[];
}

export interface SemanticDiffEntry {
  kind: "added" | "deleted" | "moved" | "edited";
  nodeId: string;
  path: string;
  detail: string;
}

export interface SemanticDiff {
  baseRev: number;
  currentRev: number;
  hasChanges: boolean;
  entries: SemanticDiffEntry[];
  edgeChanges: string[];
  dirtyNodeIds: string[];
  dirtyAncestorIds: string[];
}

export interface SpatialSummary {
  bbox: string;
  aspectRatio: number;
  overlaps: number;
  unlinkedClusters?: Array<{ zone: string; nodes: string[] }>;
}

export function formatLayerPath(segments: string[]): string {
  return segments.length === 0 ? "root" : segments.join("/");
}

export function shortCardTitle(node: CardNode, maxChars = 30): string {
  const raw = (node.title || extractTitleFromHtml(node.html, t("common.untitled"))).trim();
  const chars = [...raw];
  return chars.length > maxChars ? chars.slice(0, maxChars).join("") + "…" : raw;
}

export function cardNodeToMd(node: CardNode): string {
  return htmlToMarkdown(node.html) || node.title || t("common.untitled");
}

function edgeKey(path: string[], from: string, to: string): string {
  return `${formatLayerPath(path)}|${from}->${to}`;
}

export function captureSemanticSnapshot(board: Board): SemanticSnapshot {
  const nodes: Record<string, SnapshotNodeRecord> = {};
  const edges: SnapshotEdgeRecord[] = [];

  const walk = (layer: CanvasLayer, curPath: string[]) => {
    for (const n of layer.nodes) {
      nodes[n.id] = {
        path: [...curPath],
        title: shortCardTitle(n, 48),
        md: cardNodeToMd(n),
        orb: nodeFlagsToOrb(n),
        shape: n.shape,
        deadline: n.deadline,
      };
      if (n.children && n.children.nodes.length > 0) {
        walk(n.children, [...curPath, n.id]);
      }
    }
    for (const e of layer.edges) {
      edges.push({
        path: [...curPath],
        from: e.from,
        to: e.to,
        label: e.label || undefined,
        dashed: e.dashed || undefined,
      });
    }
  };
  walk(board.root, []);

  return {
    boardId: board.id,
    rev: board.rev ?? 0,
    capturedAt: new Date().toISOString(),
    nodes,
    edges,
  };
}

/** Full-tree semantic diff tracking moves across sub-canvases by node ID and flagging dirty ancestors. */
export function computeSemanticDiff(prev: SemanticSnapshot, current: Board): SemanticDiff {
  const nowSnap = captureSemanticSnapshot(current);
  const entries: SemanticDiffEntry[] = [];
  const dirtyNodeSet = new Set<string>();
  const dirtyAncSet = new Set<string>();

  const markDirty = (id: string, path: string[]) => {
    dirtyNodeSet.add(id);
    for (const anc of path) dirtyAncSet.add(anc);
  };

  for (const [id, cur] of Object.entries(nowSnap.nodes)) {
    const old = prev.nodes[id];
    if (!old) {
      entries.push({
        kind: "added",
        nodeId: id,
        path: formatLayerPath(cur.path),
        detail: `added [${id}] (${cur.orb}): ${cur.title}`,
      });
      markDirty(id, cur.path);
      continue;
    }
    const oldPathStr = formatLayerPath(old.path);
    const curPathStr = formatLayerPath(cur.path);
    if (oldPathStr !== curPathStr) {
      entries.push({
        kind: "moved",
        nodeId: id,
        path: `${oldPathStr} -> ${curPathStr}`,
        detail: `moved [${id}] (${oldPathStr} -> ${curPathStr})`,
      });
      markDirty(id, old.path);
      markDirty(id, cur.path);
    }
    const changes: string[] = [];
    if (old.orb !== cur.orb) changes.push(`orb ${old.orb} -> ${cur.orb}`);
    if (old.md !== cur.md) changes.push(`md updated ("${cur.title}")`);
    if ((old.deadline || "") !== (cur.deadline || "")) {
      changes.push(`deadline ${old.deadline || "none"} -> ${cur.deadline || "none"}`);
    }
    if ((old.shape || "rect") !== (cur.shape || "rect")) {
      changes.push(`shape ${old.shape || "rect"} -> ${cur.shape || "rect"}`);
    }
    if (changes.length > 0) {
      entries.push({
        kind: "edited",
        nodeId: id,
        path: curPathStr,
        detail: `${id}: ${changes.join(", ")}`,
      });
      markDirty(id, cur.path);
    }
  }

  for (const [id, old] of Object.entries(prev.nodes)) {
    if (!nowSnap.nodes[id]) {
      entries.push({
        kind: "deleted",
        nodeId: id,
        path: formatLayerPath(old.path),
        detail: `deleted [${id}] (${old.title})`,
      });
      markDirty(id, old.path);
    }
  }

  const prevEdges = new Map(prev.edges.map((e) => [edgeKey(e.path, e.from, e.to), e]));
  const curEdges = new Map(nowSnap.edges.map((e) => [edgeKey(e.path, e.from, e.to), e]));
  const edgeChanges: string[] = [];

  for (const [k, ce] of curEdges) {
    const pe = prevEdges.get(k);
    if (!pe) {
      edgeChanges.push(
        `+ ${formatLayerPath(ce.path)}: ${ce.from} -> ${ce.to}${ce.label ? ` : ${ce.label}` : ""}`
      );
      for (const anc of ce.path) dirtyAncSet.add(anc);
    } else if ((pe.label || "") !== (ce.label || "") || Boolean(pe.dashed) !== Boolean(ce.dashed)) {
      edgeChanges.push(`~ ${formatLayerPath(ce.path)}: ${ce.from} -> ${ce.to}`);
      for (const anc of ce.path) dirtyAncSet.add(anc);
    }
  }
  for (const [k, pe] of prevEdges) {
    if (!curEdges.has(k)) {
      edgeChanges.push(`- ${formatLayerPath(pe.path)}: ${pe.from} -> ${pe.to}`);
      for (const anc of pe.path) dirtyAncSet.add(anc);
    }
  }

  return {
    baseRev: prev.rev,
    currentRev: current.rev ?? 0,
    hasChanges: entries.length > 0 || edgeChanges.length > 0,
    entries,
    edgeChanges,
    dirtyNodeIds: [...dirtyNodeSet],
    dirtyAncestorIds: [...dirtyAncSet],
  };
}

export function computeSpatialSummary(layer: CanvasLayer): SpatialSummary {
  const hiddenByFold = resolveNodeFoldState(layer).hiddenNodeIds;
  const visibleNodes = layer.nodes.filter(
    (n) => getCollapsedAncestorsForNode(layer, n.id).length === 0 && !hiddenByFold.has(n.id)
  );
  if (visibleNodes.length === 0) {
    return { bbox: "0x0", aspectRatio: 1, overlaps: 0 };
  }
  const boxes = visibleNodes.map((n) => {
    const rect = getNodeRect({ x: n.x, y: n.y }, estimateCardBox(n));
    return {
      id: n.id,
      x: rect.cx,
      y: rect.cy,
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
    };
  });
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let overlaps = 0;
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i];
    minX = Math.min(minX, a.left);
    maxX = Math.max(maxX, a.right);
    minY = Math.min(minY, a.top);
    maxY = Math.max(maxY, a.bottom);
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j];
      if (a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top) {
        overlaps += 1;
      }
    }
  }
  const w = Math.max(1, Math.round(maxX - minX));
  const h = Math.max(1, Math.round(maxY - minY));
  const aspectRatio = Number((w / h).toFixed(2));

  const linked = new Set<string>();
  for (const e of layer.edges) {
    linked.add(e.from);
    linked.add(e.to);
  }
  const unlinked = boxes.filter((b) => !linked.has(b.id));
  let unlinkedClusters: Array<{ zone: string; nodes: string[] }> | undefined;
  if (unlinked.length >= 2) {
    const zoneLabel = (cx: number, cy: number): string => {
      const rx = (cx - minX) / w;
      const ry = (cy - minY) / h;
      const col = rx < 0.35 ? t("ai.diffColLeft") : rx > 0.65 ? t("ai.diffColRight") : t("ai.diffColMid");
      const row = ry < 0.35 ? t("ai.diffRowTop") : ry > 0.65 ? t("ai.diffRowBottom") : t("ai.diffRowMid");
      return col === t("ai.diffColMid") && row === t("ai.diffRowMid")
        ? t("ai.diffPosCenter")
        : isZhLocale()
          ? `${col}${row}`
          : `${row}-${col}`;
    };
    const grouped = new Map<string, string[]>();
    for (const u of unlinked) {
      const z = zoneLabel(u.x, u.y);
      const list = grouped.get(z) ?? [];
      list.push(u.id);
      grouped.set(z, list);
    }
    unlinkedClusters = [...grouped.entries()].map(([zone, nodes]) => ({ zone, nodes }));
  }

  return {
    bbox: `${w}x${h}`,
    aspectRatio,
    overlaps,
    ...(unlinkedClusters ? { unlinkedClusters } : {}),
  };
}
