import type { CardNode } from "../../shared/types.js";
import {
  DEFAULT_CARD_BOX,
  estimateCardBox,
  LAYOUT_COL_GAP,
  LAYOUT_COMPONENT_GAP,
  LAYOUT_COMPONENT_GAP_X,
  LAYOUT_ROW_GAP,
  LAYOUT_SUBTREE_EXTRA_GAP,
  resolveCardBox,
  type CardBoxSize,
} from "./cardBox.js";

export {
  DEFAULT_CARD_BOX,
  estimateCardBox,
  LAYOUT_COL_GAP,
  LAYOUT_COMPONENT_GAP,
  LAYOUT_COMPONENT_GAP_X,
  LAYOUT_ROW_GAP,
  LAYOUT_SUBTREE_EXTRA_GAP,
  resolveCardBox,
  type CardBoxSize,
};

export interface LayoutEdge {
  from: string;
  to: string;
  dashed?: boolean;
}

export interface LocalLayoutResult {
  positions: Map<string, { x: number; y: number }>;
  width: number;
  height: number;
}

export const SIDE_THRESHOLD_PX = 20;

/** Symmetric world horizontal center for a card (top-left x + half box width) */
export function nodeCenterX(
  node: CardNode,
  sizeOf?: (id: string) => CardBoxSize
): number {
  const w = sizeOf ? sizeOf(node.id).w : estimateCardBox(node).w;
  return node.x + w / 2;
}

/**
 * Partition direct children of a hub/root into left vs right sides using symmetric box centers,
 * falling back to each child's descendant mean center when a child sits vertically aligned with the hub.
 */
export function classifyHubChildren(
  hubId: string,
  hubCx: number,
  directChildren: ReadonlyArray<string>,
  outAdj: ReadonlyMap<string, string[]>,
  cxMap: ReadonlyMap<string, number>
): { leftRoots: string[]; rightRoots: string[] } {
  const directSet = new Set(directChildren);
  const leftRoots: string[] = [];
  const rightRoots: string[] = [];

  for (const cid of directChildren) {
    const dx = (cxMap.get(cid) ?? hubCx) - hubCx;
    if (dx < -SIDE_THRESHOLD_PX) {
      leftRoots.push(cid);
      continue;
    }
    if (dx > SIDE_THRESHOLD_PX) {
      rightRoots.push(cid);
      continue;
    }
    const descDist = runGraphBfs([cid], outAdj, (id) => id !== hubId && !directSet.has(id));
    let sum = 0;
    let count = 0;
    for (const id of descDist.keys()) {
      if (id === cid) continue;
      const cx = cxMap.get(id);
      if (cx !== undefined) {
        sum += cx;
        count += 1;
      }
    }
    const descCx = count > 0 ? sum / count : null;
    if (descCx !== null && descCx < hubCx - SIDE_THRESHOLD_PX) leftRoots.push(cid);
    else if (descCx !== null && descCx > hubCx + SIDE_THRESHOLD_PX) rightRoots.push(cid);
    else if (dx < 0) leftRoots.push(cid);
    else rightRoots.push(cid);
  }
  return { leftRoots, rightRoots };
}

/** Pure multi-source BFS returning shortest hop distance for visited nodes */
export function runGraphBfs(
  seeds: ReadonlyArray<string>,
  adj: ReadonlyMap<string, string[]>,
  canVisit: (id: string) => boolean = () => true
): Map<string, number> {
  const dist = new Map<string, number>();
  const queue: string[] = [];
  for (const s of seeds) {
    if (!dist.has(s)) {
      dist.set(s, 0);
      queue.push(s);
    }
  }
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const d = dist.get(cur)!;
    for (const nxt of adj.get(cur) ?? []) {
      if (!dist.has(nxt) && canVisit(nxt)) {
        dist.set(nxt, d + 1);
        queue.push(nxt);
      }
    }
  }
  return dist;
}

/** Verify every node in `targets` is weakly (undirected) connected to `rootId` via `edges` */
export function isWeaklyConnectedTo(
  rootId: string,
  targets: ReadonlySet<string>,
  edges: ReadonlyArray<LayoutEdge>
): boolean {
  const adj = new Map<string, string[]>();
  const add = (a: string, b: string) => {
    const list = adj.get(a);
    if (list) list.push(b);
    else adj.set(a, [b]);
  };
  for (const e of edges) {
    add(e.from, e.to);
    add(e.to, e.from);
  }
  const dist = runGraphBfs([rootId], adj);
  for (const id of targets) {
    if (!dist.has(id)) return false;
  }
  return true;
}

/**
 * Orient unreachable auxiliary incoming attachments (e.g. `U -.-> T` where `H -> T`) outward from
 * their attached branch node (`T -> U`) for layout layering ONLY (never mutating `layer.edges`).
 * Prevents auxiliary nodes from wedging between `hub` and `T` where direct `H -> T` edges would
 * slice through `U`, and restores 0px column alignment across `hub`'s direct children.
 */
export function orientAttachmentsOutward(
  hubId: string,
  nodes: CardNode[],
  edges: ReadonlyArray<LayoutEdge>
): LayoutEdge[] {
  const out = edges.map((e) => ({ ...e }));
  const computeReached = () => {
    const adj = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
    for (const e of out) adj.get(e.from)?.push(e.to);
    return runGraphBfs([hubId], adj);
  };

  let reached = computeReached();
  if (reached.size === nodes.length) return out;

  for (let guard = 0; guard < nodes.length && reached.size < nodes.length; guard++) {
    let flipped = false;
    const hasSolidBridge = out.some((e) => !e.dashed && !reached.has(e.from) && reached.has(e.to));
    for (const e of out) {
      if (hasSolidBridge && e.dashed) continue;
      if (!reached.has(e.from) && reached.has(e.to)) {
        const prevFrom = e.from;
        e.from = e.to;
        e.to = prevFrom;
        flipped = true;
      }
    }
    if (!flipped) {
      const next = nodes.find((n) => n.id !== hubId && !reached.has(n.id));
      if (!next) break;
      out.push({ from: hubId, to: next.id });
    }
    reached = computeReached();
  }
  return out;
}

/** Pack disconnected (edge-free) cards into a clean left-aligned grid using real card dimensions */
export function layoutIsolatedGrid(
  isolatedNodes: CardNode[],
  sizeOf: (id: string) => CardBoxSize,
  hasOtherComponents: boolean
): LocalLayoutResult {
  const sortedIso = [...isolatedNodes].sort((a, b) =>
    Math.abs(a.y - b.y) > 24 ? a.y - b.y : a.x - b.x
  );
  const cols = hasOtherComponents
    ? Math.min(4, sortedIso.length)
    : Math.min(4, Math.max(1, Math.ceil(Math.sqrt(sortedIso.length))));
  const rows = Math.ceil(sortedIso.length / cols);
  const gridColW = new Array<number>(cols).fill(0);
  const gridRowH = new Array<number>(rows).fill(0);

  sortedIso.forEach((n, idx) => {
    const r = Math.floor(idx / cols);
    const c = idx % cols;
    const s = sizeOf(n.id);
    gridColW[c] = Math.max(gridColW[c], s.w);
    gridRowH[r] = Math.max(gridRowH[r], s.h);
  });

  const gridGapX = 44;
  const gridColLeft = new Array<number>(cols).fill(0);
  for (let c = 1; c < cols; c++) {
    gridColLeft[c] = gridColLeft[c - 1] + gridColW[c - 1] + gridGapX;
  }

  const positions = new Map<string, { x: number; y: number }>();
  let rowTop = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      if (idx >= sortedIso.length) break;
      const n = sortedIso[idx];
      const s = sizeOf(n.id);
      positions.set(n.id, {
        x: gridColLeft[c],
        y: rowTop + (gridRowH[r] - s.h) / 2,
      });
    }
    rowTop += gridRowH[r] + LAYOUT_ROW_GAP;
  }

  return normalizeLocalLayout(positions, sizeOf);
}

export function normalizeLocalLayout(
  positions: Map<string, { x: number; y: number }>,
  sizeOf: (id: string) => CardBoxSize,
  hintWidth?: number,
  hintHeight?: number
): LocalLayoutResult {
  let minLeft = Infinity;
  let maxRight = -Infinity;
  let minTop = Infinity;
  let maxBottom = -Infinity;
  for (const [id, pos] of positions) {
    const s = sizeOf(id);
    minLeft = Math.min(minLeft, pos.x);
    maxRight = Math.max(maxRight, pos.x + s.w);
    minTop = Math.min(minTop, pos.y);
    maxBottom = Math.max(maxBottom, pos.y + s.h);
  }
  if (!Number.isFinite(minLeft)) {
    return { positions, width: hintWidth ?? 0, height: hintHeight ?? 0 };
  }
  const shifted = new Map<string, { x: number; y: number }>();
  for (const [id, pos] of positions) {
    shifted.set(id, { x: pos.x - minLeft, y: pos.y - minTop });
  }
  return {
    positions: shifted,
    width: Math.max(0, maxRight - minLeft),
    height: Math.max(0, maxBottom - minTop),
  };
}

export interface LayoutBlock {
  origMinX: number;
  origMaxX: number;
  origMinY: number;
  origMaxY: number;
  width: number;
  height: number;
  padLeft: number;
  padTop: number;
  positions: Map<string, { x: number; y: number }>;
}

export function computeOrigBounds(nodes: CardNode[], sizeOf: (id: string) => CardBoxSize) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    const s = sizeOf(n.id);
    minX = Math.min(minX, n.x);
    maxX = Math.max(maxX, n.x + s.w);
    minY = Math.min(minY, n.y);
    maxY = Math.max(maxY, n.y + s.h);
  }
  return { minX, maxX, minY, maxY };
}

/**
 * Pack multiple layout blocks into non-overlapping 2D spatial row-bands:
 * - Blocks originally placed side-by-side (Y-overlapping, X-disjoint) remain side-by-side horizontally
 * - Blocks stacked vertically or overlapping in X stack cleanly in separate rows
 */
export function packBlocksSpatially(blocks: LayoutBlock[]): {
  placed: Map<string, { x: number; y: number }>;
  totalW: number;
  totalH: number;
} {
  if (blocks.length === 0) {
    return { placed: new Map(), totalW: 0, totalH: 0 };
  }

  const sorted = [...blocks].sort((a, b) =>
    Math.abs(a.origMinY - b.origMinY) > 16 ? a.origMinY - b.origMinY : a.origMinX - b.origMinX
  );

  interface SpatialRow {
    origMinY: number;
    origMaxY: number;
    items: LayoutBlock[];
  }
  const rows: SpatialRow[] = [];

  for (const blk of sorted) {
    let targetRow: SpatialRow | null = null;
    for (const row of rows) {
      const yOverlap = Math.min(blk.origMaxY, row.origMaxY) - Math.max(blk.origMinY, row.origMinY);
      if (yOverlap <= 0) continue;
      const xDisjointFromAll = row.items.every(
        (other) => blk.origMinX >= other.origMaxX - 12 || blk.origMaxX <= other.origMinX + 12
      );
      if (xDisjointFromAll) {
        targetRow = row;
        break;
      }
    }
    if (targetRow) {
      targetRow.items.push(blk);
      targetRow.origMinY = Math.min(targetRow.origMinY, blk.origMinY);
      targetRow.origMaxY = Math.max(targetRow.origMaxY, blk.origMaxY);
    } else {
      rows.push({
        origMinY: blk.origMinY,
        origMaxY: blk.origMaxY,
        items: [blk],
      });
    }
  }

  rows.sort((a, b) => a.origMinY - b.origMinY);

  const placed = new Map<string, { x: number; y: number }>();
  let cursorY = 0;
  let maxRowW = 0;

  for (const row of rows) {
    row.items.sort((a, b) => a.origMinX - b.origMinX);
    let cursorX = 0;
    let rowH = 0;
    for (const blk of row.items) {
      for (const [id, pos] of blk.positions) {
        placed.set(id, {
          x: cursorX + blk.padLeft + pos.x,
          y: cursorY + blk.padTop + pos.y,
        });
      }
      cursorX += blk.width + LAYOUT_COMPONENT_GAP_X;
      rowH = Math.max(rowH, blk.height);
    }
    maxRowW = Math.max(maxRowW, Math.max(0, cursorX - LAYOUT_COMPONENT_GAP_X));
    cursorY += rowH + LAYOUT_COMPONENT_GAP;
  }

  return {
    placed,
    totalW: maxRowW,
    totalH: Math.max(0, cursorY - LAYOUT_COMPONENT_GAP),
  };
}
