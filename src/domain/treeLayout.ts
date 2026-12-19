import type { BranchSide, CardNode } from "../../shared/types.js";
import { STAGE_FRAME_PAD_BOTTOM, STAGE_FRAME_PAD_TOP } from "./cardBox.js";
import {
  classifyHubChildren,
  estimateCardBox,
  LAYOUT_COL_GAP,
  LAYOUT_ROW_GAP,
  LAYOUT_SUBTREE_EXTRA_GAP,
  nodeCenterX,
  normalizeLocalLayout,
  type CardBoxSize,
  type LayoutEdge,
  type LocalLayoutResult,
} from "./layoutComponents.js";

const MULTI_FRAME_SENTINEL = "__multi_frame__";

export interface PureTreeInfo {
  rootId: string;
  childrenMap: Map<string, string[]>;
  leftRootChildren: string[];
  rightRootChildren: string[];
  /** Explicit/inferred StageFrame ownership per node ID for shell-aware sibling spacing */
  frameById?: ReadonlyMap<string, string>;
}

/** Detect whether a weakly connected component is a clean single-root directed tree (acyclic, inDegree <= 1) */
export function detectPureDirectedTree(
  comp: CardNode[],
  edges: ReadonlyArray<{ from: string; to: string }>,
  sizeOf?: (id: string) => CardBoxSize,
  forcedSide?: BranchSide,
  frameOf?: (id: string) => string | undefined
): PureTreeInfo | null {
  if (comp.length < 2 || edges.length !== comp.length - 1) return null;
  const nodeMap = new Map(comp.map((n) => [n.id, n]));
  const inDeg = new Map<string, number>();
  const childrenMap = new Map<string, string[]>();
  for (const n of comp) {
    inDeg.set(n.id, 0);
    childrenMap.set(n.id, []);
  }
  for (const e of edges) {
    if (!nodeMap.has(e.from) || !nodeMap.has(e.to)) return null;
    inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
    if ((inDeg.get(e.to) ?? 0) > 1) return null;
    childrenMap.get(e.from)!.push(e.to);
  }
  const roots = comp.filter((n) => (inDeg.get(n.id) ?? 0) === 0);
  if (roots.length !== 1) return null;
  const root = roots[0];
  const rootId = root.id;

  // Verify every node is reachable from rootId (rules out disconnected cycles + isolated pairs)
  const visited = new Set<string>([rootId]);
  const queue = [rootId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const childId of childrenMap.get(cur) ?? []) {
      if (visited.has(childId)) return null;
      visited.add(childId);
      queue.push(childId);
    }
  }
  if (visited.size !== comp.length) return null;

  const byYThenX = (a: string, b: string) => {
    const na = nodeMap.get(a)!;
    const nb = nodeMap.get(b)!;
    return na.y !== nb.y ? na.y - nb.y : na.x - nb.x;
  };
  for (const kids of childrenMap.values()) {
    kids.sort(byYThenX);
  }

  let leftRootChildren: string[];
  let rightRootChildren: string[];
  const rootChildren = childrenMap.get(rootId) ?? [];

  if (forcedSide === "left") {
    leftRootChildren = [...rootChildren];
    rightRootChildren = [];
  } else if (forcedSide === "right") {
    leftRootChildren = [];
    rightRootChildren = [...rootChildren];
  } else {
    const boxSize = (id: string): CardBoxSize => {
      if (sizeOf) return sizeOf(id);
      const n = nodeMap.get(id);
      return n ? estimateCardBox(n) : { w: 120, h: 48 };
    };
    const cxMap = new Map<string, number>();
    for (const n of comp) cxMap.set(n.id, nodeCenterX(n, boxSize));
    const classified = classifyHubChildren(
      rootId,
      cxMap.get(rootId)!,
      rootChildren,
      childrenMap,
      cxMap
    );
    leftRootChildren = classified.leftRoots;
    rightRootChildren = classified.rightRoots;
  }

  const frameById = new Map<string, string>();
  for (const n of comp) {
    const fid = frameOf ? frameOf(n.id) : n.frameId;
    if (fid) frameById.set(n.id, fid);
  }

  return {
    rootId,
    childrenMap,
    leftRootChildren,
    rightRootChildren,
    ...(frameById.size > 0 ? { frameById } : {}),
  };
}

/**
 * Detect a pure directed tree over all edges, or over solid edges alone when non-blocking
 * dashed reference/feedback edges are overlaid on top of a complete spanning tree.
 */
export function detectStructuralTree(
  comp: CardNode[],
  edges: ReadonlyArray<LayoutEdge>,
  sizeOf?: (id: string) => CardBoxSize,
  forcedSide?: BranchSide,
  frameOf?: (id: string) => string | undefined
): PureTreeInfo | null {
  const full = detectPureDirectedTree(comp, edges, sizeOf, forcedSide, frameOf);
  if (full) return full;
  if (!edges.some((e) => e.dashed)) return null;
  const solidEdges = edges.filter((e) => !e.dashed);
  if (solidEdges.length !== comp.length - 1) return null;
  return detectPureDirectedTree(comp, solidEdges, sizeOf, forcedSide, frameOf);
}

export interface SideMeasurements {
  depthMap: Map<string, number>;
  colMaxW: number[];
  subtreeH: Map<string, number>;
  childrenBlockH: Map<string, number>;
  /** True iff the node's descendants vertically overflow its own card height (`childrenBlockH > ownH`) */
  expandedSubtree: Map<string, boolean>;
  /** StageFrame protruding above the top edge of a subtree's nominal vertical slot (if any) */
  topFrame: Map<string, string | undefined>;
  topPad: Map<string, number>;
  /** StageFrame protruding below the bottom edge of a subtree's nominal vertical slot (if any) */
  bottomFrame: Map<string, string | undefined>;
  bottomPad: Map<string, number>;
  blockH: number;
}

type SiblingGapContext = Pick<
  SideMeasurements,
  "expandedSubtree" | "bottomFrame" | "bottomPad" | "topFrame" | "topPad"
>;

function siblingGap(a: string, b: string, ctx: SiblingGapContext): number {
  const base =
    LAYOUT_ROW_GAP +
    (ctx.expandedSubtree.get(a) || ctx.expandedSubtree.get(b) ? LAYOUT_SUBTREE_EXTRA_GAP : 0);
  const aBotF = ctx.bottomFrame.get(a);
  const bTopF = ctx.topFrame.get(b);
  if (aBotF && aBotF === bTopF && aBotF !== MULTI_FRAME_SENTINEL) return base;
  return base + (ctx.bottomPad.get(a) ?? 0) + (ctx.topPad.get(b) ?? 0);
}

function combineShellEdge(
  ownPad: number,
  ownFrame: string | undefined,
  childPad: number,
  childFrame: string | undefined
): { pad: number; frame: string | undefined } {
  if (ownPad <= 0 && childPad <= 0) return { pad: 0, frame: undefined };
  if (ownPad > childPad) return { pad: ownPad, frame: ownFrame };
  if (childPad > ownPad) return { pad: childPad, frame: childFrame };
  return {
    pad: ownPad,
    frame: ownFrame === childFrame ? ownFrame : MULTI_FRAME_SENTINEL,
  };
}

export function measureTreeSide(
  sideRoots: string[],
  childrenMap: Map<string, string[]>,
  sizeOf: (id: string) => CardBoxSize,
  frameById?: ReadonlyMap<string, string>
): SideMeasurements {
  const depthMap = new Map<string, number>();
  const colMaxW: number[] = [];

  const assignDepth = (id: string, depth: number) => {
    depthMap.set(id, depth);
    const w = sizeOf(id).w;
    colMaxW[depth] = Math.max(colMaxW[depth] ?? 0, w);
    for (const cid of childrenMap.get(id) ?? []) {
      assignDepth(cid, depth + 1);
    }
  };
  for (const rid of sideRoots) {
    assignDepth(rid, 1);
  }

  const subtreeH = new Map<string, number>();
  const childrenBlockH = new Map<string, number>();
  const expandedSubtree = new Map<string, boolean>();
  const topFrame = new Map<string, string | undefined>();
  const topPad = new Map<string, number>();
  const bottomFrame = new Map<string, string | undefined>();
  const bottomPad = new Map<string, number>();
  const anchorCenter = new Map<string, number>();
  const gapCtx: SiblingGapContext = {
    expandedSubtree,
    bottomFrame,
    bottomPad,
    topFrame,
    topPad,
  };

  const measure = (id: string): number => {
    const kids = childrenMap.get(id) ?? [];
    const ownH = sizeOf(id).h;
    const ownFid = frameById?.get(id);
    if (kids.length === 0) {
      expandedSubtree.set(id, false);
      childrenBlockH.set(id, 0);
      subtreeH.set(id, ownH);
      anchorCenter.set(id, ownH / 2);
      topFrame.set(id, ownFid);
      topPad.set(id, ownFid ? STAGE_FRAME_PAD_TOP : 0);
      bottomFrame.set(id, ownFid);
      bottomPad.set(id, ownFid ? STAGE_FRAME_PAD_BOTTOM : 0);
      return ownH;
    }
    // Measure all children first so every sibling's `expandedSubtree` & shell edges are ready
    const kidHeights = kids.map((cid) => measure(cid));
    let total = 0;
    for (let i = 0; i < kids.length; i++) {
      total += kidHeights[i];
      if (i < kids.length - 1) {
        total += siblingGap(kids[i], kids[i + 1], gapCtx);
      }
    }
    childrenBlockH.set(id, total);
    const slotH = Math.max(ownH, total);
    subtreeH.set(id, slotH);
    expandedSubtree.set(id, total > ownH);

    // Mirror `placeNode` parent centering to derive exact top/bottom StageFrame overhang
    const childOffsetY = (slotH - total) / 2;
    const firstId = kids[0];
    const lastId = kids[kids.length - 1];
    const firstCenter = childOffsetY + (anchorCenter.get(firstId) ?? sizeOf(firstId).h / 2);
    const lastTop = childOffsetY + total - (subtreeH.get(lastId) ?? sizeOf(lastId).h);
    const lastCenter = lastTop + (anchorCenter.get(lastId) ?? sizeOf(lastId).h / 2);
    const clampedCenter = Math.max(
      ownH / 2,
      Math.min(slotH - ownH / 2, (firstCenter + lastCenter) / 2)
    );
    anchorCenter.set(id, clampedCenter);

    const ownTopPad = ownFid ? Math.max(0, STAGE_FRAME_PAD_TOP - (clampedCenter - ownH / 2)) : 0;
    const childTopPad = Math.max(0, (topPad.get(firstId) ?? 0) - childOffsetY);
    const topEdge = combineShellEdge(ownTopPad, ownFid, childTopPad, topFrame.get(firstId));
    topFrame.set(id, topEdge.frame);
    topPad.set(id, topEdge.pad);

    const ownBotOffset = slotH - (clampedCenter + ownH / 2);
    const ownBotPad = ownFid ? Math.max(0, STAGE_FRAME_PAD_BOTTOM - ownBotOffset) : 0;
    const childBotPad = Math.max(0, (bottomPad.get(lastId) ?? 0) - childOffsetY);
    const botEdge = combineShellEdge(ownBotPad, ownFid, childBotPad, bottomFrame.get(lastId));
    bottomFrame.set(id, botEdge.frame);
    bottomPad.set(id, botEdge.pad);

    return slotH;
  };

  const rootHeights = sideRoots.map((rid) => measure(rid));
  let blockH = 0;
  for (let i = 0; i < sideRoots.length; i++) {
    blockH += rootHeights[i];
    if (i < sideRoots.length - 1) {
      blockH += siblingGap(sideRoots[i], sideRoots[i + 1], gapCtx);
    }
  }

  return {
    depthMap,
    colMaxW,
    subtreeH,
    childrenBlockH,
    expandedSubtree,
    topFrame,
    topPad,
    bottomFrame,
    bottomPad,
    blockH,
  };
}

export function placeTreeSide(
  sideRoots: string[],
  dir: 1 | -1,
  rootLeft: number,
  rootRight: number,
  startTopY: number,
  m: SideMeasurements,
  childrenMap: Map<string, string[]>,
  sizeOf: (id: string) => CardBoxSize,
  positions: Map<string, { x: number; y: number }>
): number[] {
  if (sideRoots.length === 0) return [];

  // For dir = 1: colNearEdge[d] is each column's LEFT edge; for dir = -1: each column's RIGHT edge
  const colNearEdge: number[] = [];
  let cursorX = dir === 1 ? rootRight + LAYOUT_COL_GAP : rootLeft - LAYOUT_COL_GAP;
  for (let d = 1; d < m.colMaxW.length; d++) {
    colNearEdge[d] = cursorX;
    cursorX += dir * ((m.colMaxW[d] ?? 0) + LAYOUT_COL_GAP);
  }

  const placeNode = (id: string, topY: number): number => {
    const depth = m.depthMap.get(id) ?? 1;
    const s = sizeOf(id);
    const slotH = m.subtreeH.get(id) ?? s.h;
    // Top-left X: left-aligned for right branches, right-aligned for left branches
    const x = dir === 1 ? colNearEdge[depth] : colNearEdge[depth] - s.w;
    const kids = childrenMap.get(id) ?? [];

    if (kids.length === 0) {
      const centerY = topY + slotH / 2;
      positions.set(id, { x, y: centerY - s.h / 2 });
      return centerY;
    }

    const childBlockH = m.childrenBlockH.get(id) ?? 0;
    let cursorY = topY + (slotH - childBlockH) / 2;
    const childYs: number[] = [];
    for (let i = 0; i < kids.length; i++) {
      const cid = kids[i];
      const ch = m.subtreeH.get(cid) ?? sizeOf(cid).h;
      childYs.push(placeNode(cid, cursorY));
      if (i < kids.length - 1) {
        cursorY += ch + siblingGap(cid, kids[i + 1], m);
      }
    }

    const rawCenterY = (childYs[0] + childYs[childYs.length - 1]) / 2;
    const clampedCenterY = Math.max(topY + s.h / 2, Math.min(topY + slotH - s.h / 2, rawCenterY));
    positions.set(id, { x, y: clampedCenterY - s.h / 2 });
    return clampedCenterY;
  };

  let cursorY = startTopY;
  const directYs: number[] = [];
  for (let i = 0; i < sideRoots.length; i++) {
    const rid = sideRoots[i];
    const ch = m.subtreeH.get(rid) ?? sizeOf(rid).h;
    directYs.push(placeNode(rid, cursorY));
    if (i < sideRoots.length - 1) {
      cursorY += ch + siblingGap(rid, sideRoots[i + 1], m);
    }
  }
  return directYs;
}

/**
 * Deterministic XMind-style pure tree layout supporting unilateral (right/left) and bilateral trees:
 * - Right branches align strictly by left edge per depth; left branches align by right edge per depth
 * - Exact bottom-up subtree vertical slots with extra breathing gap around expanded branches
 *   and StageFrame shell margins whenever adjacent siblings cross a frameId boundary
 * - Unilateral roots center at midpoint of first & last child; bilateral roots center both sides symmetrically
 */
export function layoutPureTree(
  tree: PureTreeInfo,
  sizeOf: (id: string) => CardBoxSize
): LocalLayoutResult {
  const rootSize = sizeOf(tree.rootId);
  const rightM = measureTreeSide(tree.rightRootChildren, tree.childrenMap, sizeOf, tree.frameById);
  const leftM = measureTreeSide(tree.leftRootChildren, tree.childrenMap, sizeOf, tree.frameById);
  const hasRight = tree.rightRootChildren.length > 0;
  const hasLeft = tree.leftRootChildren.length > 0;
  const totalH = Math.max(rootSize.h, rightM.blockH, leftM.blockH);

  const positions = new Map<string, { x: number; y: number }>();
  const rightStartTop = (totalH - rightM.blockH) / 2;
  const leftStartTop = (totalH - leftM.blockH) / 2;

  const rightYs = placeTreeSide(
    tree.rightRootChildren,
    1,
    0,
    rootSize.w,
    rightStartTop,
    rightM,
    tree.childrenMap,
    sizeOf,
    positions
  );
  const leftYs = placeTreeSide(
    tree.leftRootChildren,
    -1,
    0,
    rootSize.w,
    leftStartTop,
    leftM,
    tree.childrenMap,
    sizeOf,
    positions
  );

  let rootCenterY = totalH / 2;
  if (hasRight && !hasLeft && rightYs.length > 0) {
    const rawCenterY = (rightYs[0] + rightYs[rightYs.length - 1]) / 2;
    rootCenterY = Math.max(rootSize.h / 2, Math.min(totalH - rootSize.h / 2, rawCenterY));
  } else if (hasLeft && !hasRight && leftYs.length > 0) {
    const rawCenterY = (leftYs[0] + leftYs[leftYs.length - 1]) / 2;
    rootCenterY = Math.max(rootSize.h / 2, Math.min(totalH - rootSize.h / 2, rawCenterY));
  }

  positions.set(tree.rootId, { x: 0, y: rootCenterY - rootSize.h / 2 });
  return normalizeLocalLayout(positions, sizeOf);
}
