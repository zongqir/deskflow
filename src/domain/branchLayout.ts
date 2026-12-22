import type { BranchSide, CanvasLayer, CardNode, PortSide } from "../../shared/types.js";
import type { Point } from "./coordinates.js";
import {
  DEFAULT_CARD_BOX,
  LAYOUT_COL_GAP,
  LAYOUT_ROW_GAP,
  resolveCardBox,
  type CardBoxSize,
  type NodeRect,
} from "./cardBox.js";
import { expandStageFramesToFit, resolveLayerGeometry } from "./layerGeometry.js";
import { nodeCenterX, SIDE_THRESHOLD_PX, type LayoutEdge } from "./layoutComponents.js";
import { resolveNodeFoldState } from "./nodeFold.js";
import {
  bodyIdForNode,
  frameBodyId,
  resolveSpatialBodyCollisions,
} from "./spatialSeparation.js";
import { resolveExternalTreeCollisions } from "./treeCollision.js";
import { detectStructuralTree, layoutPureTree, type PureTreeInfo } from "./treeLayout.js";
export { alignNodesCleanly, deleteNodesPreservingTrees } from "./treeEditOps.js";

export type { BranchSide };

const VERTICAL_PORT_GAP = 64;

/** Infer natural horizontal growth direction for a card by checking incoming edge geometry (solid edges preferred) */
export function inferNodeBranchSide(
  layer: CanvasLayer,
  node: CardNode,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>
): BranchSide {
  const nodeMap = new Map(layer.nodes.map((n) => [n.id, n]));
  const sizeById = (id: string): CardBoxSize => {
    const n = nodeMap.get(id);
    return n ? resolveCardBox(n, measuredSizes) : DEFAULT_CARD_BOX;
  };
  const visited = new Set<string>([node.id]);
  let curr: CardNode = node;

  for (let depth = 0; depth < 24; depth++) {
    const allIncoming = layer.edges.filter((e) => e.to === curr.id && e.from !== curr.id);
    const solidIncoming = allIncoming.filter((e) => !e.dashed);
    const activeIncoming = solidIncoming.length > 0 ? solidIncoming : allIncoming;
    const parents = activeIncoming
      .map((e) => nodeMap.get(e.from))
      .filter((p): p is CardNode => Boolean(p));
    if (parents.length === 0) return "right";

    const currCx = nodeCenterX(curr, sizeById);
    const avgParentCx =
      parents.reduce((sum, p) => sum + nodeCenterX(p, sizeById), 0) / parents.length;
    if (avgParentCx > currCx + SIDE_THRESHOLD_PX) return "left";
    if (avgParentCx < currCx - SIDE_THRESHOLD_PX) return "right";

    const nextParent = parents.length === 1 ? parents[0] : null;
    if (!nextParent || visited.has(nextParent.id)) return "right";
    visited.add(nextParent.id);
    curr = nextParent;
  }
  return "right";
}

function makeEmptyCard(id: string, x: number, y: number): CardNode {
  return {
    id,
    html: "<p></p>",
    title: "",
    x: Math.round(x),
    y: Math.round(y),
    weight: 0,
    flow: "none",
    done: false,
    children: { nodes: [], edges: [] },
  };
}

function createEdgeId(): string {
  return `e-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function collectEdgeComponent(
  layer: CanvasLayer,
  seedId: string,
  hiddenNodeIds?: ReadonlySet<string>
): {
  comp: CardNode[];
  compEdges: LayoutEdge[];
} {
  const nodeMap = new Map<string, CardNode>();
  for (const n of layer.nodes) {
    if (!hiddenNodeIds?.has(n.id)) nodeMap.set(n.id, n);
  }
  const ids = new Set<string>([seedId]);
  const queue = [seedId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const e of layer.edges) {
      if (e.from === cur && nodeMap.has(e.to) && !ids.has(e.to)) {
        ids.add(e.to);
        queue.push(e.to);
      } else if (e.to === cur && nodeMap.has(e.from) && !ids.has(e.from)) {
        ids.add(e.from);
        queue.push(e.from);
      }
    }
  }
  const comp = layer.nodes.filter((n) => ids.has(n.id));
  const compEdges: LayoutEdge[] = [];
  const edgeByPair = new Map<string, LayoutEdge>();
  for (const e of layer.edges) {
    if (!ids.has(e.from) || !ids.has(e.to) || e.from === e.to) continue;
    const key = `${e.from}->${e.to}`;
    const existing = edgeByPair.get(key);
    if (!existing) {
      const entry: LayoutEdge = { from: e.from, to: e.to, ...(e.dashed ? { dashed: true } : {}) };
      edgeByPair.set(key, entry);
      compEdges.push(entry);
    } else if (existing.dashed && !e.dashed) {
      delete existing.dashed;
    }
  }
  return { comp, compEdges };
}

function isOutwardMonotonicTree(
  tree: PureTreeInfo | null,
  nodeById: ReadonlyMap<string, CardNode>,
  sizeById: (id: string) => CardBoxSize
): boolean {
  if (!tree) return false;
  const checkSide = (sideRoots: string[], dir: 1 | -1): boolean => {
    const queue = [...sideRoots];
    while (queue.length > 0) {
      const pid = queue.shift()!;
      const p = nodeById.get(pid);
      if (!p) continue;
      const pCx = nodeCenterX(p, sizeById);
      for (const cid of tree.childrenMap.get(pid) ?? []) {
        const c = nodeById.get(cid);
        if (c && (nodeCenterX(c, sizeById) - pCx) * dir < -SIDE_THRESHOLD_PX) return false;
        queue.push(cid);
      }
    }
    return true;
  };
  return (
    checkSide(tree.rightRootChildren, 1) &&
    checkSide(tree.leftRootChildren, -1)
  );
}

/**
 * Append a connected child card on `side` ("left" | "right") using pure single-track coordinates + EdgeItem:
 * - If parent's connected component is a pure directed tree growing outward, balances the tree cleanly
 *   anchored strictly to the tree root (0px near-edge sibling alignment + bilateral preservation).
 * - Otherwise (multi-parent DAG, cycle, or inward escape branch), places cleanly in an aligned non-overlapping column.
 * - Resolves any cross-component collisions so neighboring trees never overlap.
 */
export function appendBalancedChild(
  layer: CanvasLayer,
  parent: CardNode,
  newId: string,
  afterSiblingId?: string,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>,
  explicitSide?: BranchSide
): CardNode {
  const sizeOf = (n: CardNode): CardBoxSize => resolveCardBox(n, measuredSizes);
  const parentSize = sizeOf(parent);

  const afterNode = afterSiblingId
    ? layer.nodes.find((n) => n.id === afterSiblingId)
    : undefined;
  const inferredParentSide = inferNodeBranchSide(layer, parent, measuredSizes);
  const side: BranchSide =
    explicitSide ??
    (afterNode
      ? afterNode.x + sizeOf(afterNode).w / 2 < parent.x + parentSize.w / 2 - SIDE_THRESHOLD_PX
        ? "left"
        : "right"
      : inferredParentSide);

  const dir: 1 | -1 = side === "left" ? -1 : 1;
  const nw = DEFAULT_CARD_BOX.w;
  const nh = DEFAULT_CARD_BOX.h;

  // Determine whether this is an inward escape branch from a non-root tree child
  const hasIncomingParent = layer.edges.some((e) => e.to === parent.id && e.from !== parent.id);
  const isInwardEscape = hasIncomingParent && explicitSide !== undefined && explicitSide !== inferredParentSide;

  // Compute initial aligned column coordinate so pure-tree ordering places `newNode` accurately
  const sameSideChildren = layer.edges
    .filter((e) => e.from === parent.id && e.to !== parent.id)
    .map((e) => layer.nodes.find((n) => n.id === e.to))
    .filter((n): n is CardNode => {
      if (!n) return false;
      const nBox = sizeOf(n);
      const nCx = n.x + nBox.w / 2;
      const pCx = parent.x + parentSize.w / 2;
      return (nCx - pCx) * dir > 20;
    })
    .sort((a, b) => a.y - b.y);

  let initX = dir === 1 ? parent.x + parentSize.w + LAYOUT_COL_GAP : parent.x - LAYOUT_COL_GAP - nw;
  let initY = Math.round(parent.y + (parentSize.h - nh) / 2);

  if (afterNode) {
    const afterIdx = sameSideChildren.findIndex((s) => s.id === afterNode.id);
    if (afterIdx >= 0 && afterIdx + 1 < sameSideChildren.length) {
      initY = Math.round((afterNode.y + sameSideChildren[afterIdx + 1].y) / 2);
    } else {
      initY = Math.round(afterNode.y + sizeOf(afterNode).h + LAYOUT_ROW_GAP);
    }
  } else if (sameSideChildren.length > 0) {
    const last = sameSideChildren[sameSideChildren.length - 1];
    initY = Math.round(last.y + sizeOf(last).h + LAYOUT_ROW_GAP);
  }

  const newNode = makeEmptyCard(newId, initX, initY);
  if (parent.frameId) newNode.frameId = parent.frameId;
  layer.nodes.push(newNode);
  layer.edges.push({
    id: createEdgeId(),
    from: parent.id,
    to: newNode.id,
  });

  const nodeFold = resolveNodeFoldState(layer);
  const hiddenByFold = nodeFold.hiddenNodeIds;
  // Check if the updated component is a clean outward-monotonic structural tree (not an inward escape)
  const { comp, compEdges } = collectEdgeComponent(layer, parent.id, hiddenByFold);
  const compById = new Map(comp.map((n) => [n.id, n]));
  const compSizeById = (id: string): CardBoxSize => {
    const n = compById.get(id);
    return n ? sizeOf(n) : DEFAULT_CARD_BOX;
  };
  const rawTree = !isInwardEscape ? detectStructuralTree(comp, compEdges, compSizeById) : null;
  const pureTree = rawTree && isOutwardMonotonicTree(rawTree, compById, compSizeById) ? rawTree : null;

  if (pureTree) {
    const root = layer.nodes.find((n) => n.id === pureTree.rootId)!;
    const origRootX = root.x;
    const origRootY = root.y;
    const origFoldedPos = new Map<string, { x: number; y: number }>();
    for (const n of comp) {
      if (nodeFold.statsByCollapsedId.has(n.id)) origFoldedPos.set(n.id, { x: n.x, y: n.y });
    }
    const laid = layoutPureTree(pureTree, compSizeById);
    const laidRoot = laid.positions.get(pureTree.rootId) ?? { x: 0, y: 0 };
    const dx = origRootX - laidRoot.x;
    const dy = origRootY - laidRoot.y;
    for (const n of comp) {
      const p = laid.positions.get(n.id);
      if (p) {
        n.x = Math.round(p.x + dx);
        n.y = Math.round(p.y + dy);
      }
    }
    if (origFoldedPos.size > 0) {
      const allById = new Map(layer.nodes.map((n) => [n.id, n]));
      for (const [fid, op] of origFoldedPos) {
        const fn = allById.get(fid);
        const stats = nodeFold.statsByCollapsedId.get(fid);
        if (!fn || !stats) continue;
        const sdx = fn.x - op.x;
        const sdy = fn.y - op.y;
        if (sdx === 0 && sdy === 0) continue;
        for (const hid of stats.hiddenIds) {
          const hn = allById.get(hid);
          if (hn) { hn.x = Math.round(hn.x + sdx); hn.y = Math.round(hn.y + sdy); }
        }
      }
    }
  } else {
    // Non-tree DAG or inward escape: step cleanly clear of any blocking card or StageFrame via AABB jump-edge
    const preResolved = (layer.frames?.length ?? 0) > 0 ? resolveLayerGeometry(layer, measuredSizes) : null;
    const findBlocker = (candX: number, candY: number): NodeRect | null => {
      for (const n of layer.nodes) {
        if (n.id === newNode.id || n.id === parent.id || hiddenByFold.has(n.id)) continue;
        const s = sizeOf(n);
        if (
          candX < n.x + s.w + 24 &&
          candX + nw + 24 > n.x &&
          candY < n.y + s.h + 16 &&
          candY + nh + 16 > n.y
        ) {
          return {
            left: n.x,
            top: n.y,
            right: n.x + s.w,
            bottom: n.y + s.h,
            w: s.w,
            h: s.h,
            cx: n.x + s.w / 2,
            cy: n.y + s.h / 2,
          };
        }
      }
      if (preResolved) {
        for (const [fid, fr] of preResolved.frameRects) {
          if (newNode.frameId && fid === newNode.frameId) continue;
          if (
            candX < fr.x + fr.w + 24 &&
            candX + nw + 24 > fr.x &&
            candY < fr.y + fr.h + LAYOUT_ROW_GAP &&
            candY + nh + LAYOUT_ROW_GAP > fr.y
          ) {
            return {
              left: fr.x,
              top: fr.y,
              right: fr.x + fr.w,
              bottom: fr.y + fr.h,
              w: fr.w,
              h: fr.h,
              cx: fr.x + fr.w / 2,
              cy: fr.y + fr.h / 2,
            };
          }
        }
      }
      return null;
    };

    if (sameSideChildren.length > 0) {
      initX = Math.round(Math.min(...sameSideChildren.map((n) => n.x)));
      let guard = layer.nodes.length + (layer.frames?.length ?? 0) + 2;
      while (guard-- > 0) {
        const blocker = findBlocker(initX, initY);
        if (!blocker) break;
        initY = Math.round(blocker.bottom + LAYOUT_ROW_GAP);
      }
    } else {
      let guard = layer.nodes.length + (layer.frames?.length ?? 0) + 2;
      while (guard-- > 0) {
        const blocker = findBlocker(initX, initY);
        if (!blocker) break;
        initX = dir === -1 ? Math.round(blocker.left - LAYOUT_COL_GAP - nw) : Math.round(blocker.right + LAYOUT_COL_GAP);
      }
    }
    newNode.x = Math.round(initX);
    newNode.y = Math.round(initY);
  }

  const expandedFrames = expandStageFramesToFit(layer, measuredSizes);
  const nextResolved = resolveLayerGeometry(layer, measuredSizes);
  resolveExternalTreeCollisions(layer, parent.id, sizeOf, nextResolved.frameRects);
  if ((layer.frames?.length ?? 0) > 0) {
    const seeds = new Set<string>([bodyIdForNode(newNode), bodyIdForNode(parent)]);
    for (const fid of expandedFrames) seeds.add(frameBodyId(fid));
    resolveSpatialBodyCollisions(layer, seeds, sizeOf, { lockUpper: true });
  }
  expandStageFramesToFit(layer, measuredSizes);
  return newNode;
}

/**
 * Spawn a connected child card from any of a card's 4 ports:
 * - Click left/right port -> clean balanced branch via `appendBalancedChild`
 * - Drag to blank world pos or click top/bottom port -> exact non-overlapping placement + EdgeItem
 */
export function spawnChildAtPort(
  layer: CanvasLayer,
  parent: CardNode,
  newId: string,
  side: PortSide,
  dropWorld?: Point,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>
): CardNode {
  if (!dropWorld && (side === "left" || side === "right")) {
    return appendBalancedChild(layer, parent, newId, undefined, measuredSizes, side);
  }

  const sizeOf = (n: CardNode): CardBoxSize => resolveCardBox(n, measuredSizes);
  const px = parent.x;
  const py = parent.y;
  const { w: pw, h: ph } = sizeOf(parent);
  const nw = DEFAULT_CARD_BOX.w;
  const nh = DEFAULT_CARD_BOX.h;
  let wx: number;
  let wy: number;

  if (dropWorld) {
    wx = Math.round(dropWorld.x - nw / 2);
    wy = Math.round(dropWorld.y - nh / 2);
    const minClearX = pw / 2 + nw / 2 + 32;
    const minClearY = ph / 2 + nh / 2 + 32;
    const candCx = wx + nw / 2;
    const candCy = wy + nh / 2;
    if (Math.abs(candCx - (px + pw / 2)) < minClearX && Math.abs(candCy - (py + ph / 2)) < minClearY) {
      if (side === "left") wx = Math.round(px - 32 - nw);
      else if (side === "right") wx = Math.round(px + pw + 32);
      else if (side === "top") wy = Math.round(py - 32 - nh);
      else wy = Math.round(py + ph + 32);
    }
  } else {
    wy = Math.round(side === "top" ? py - VERTICAL_PORT_GAP - nh : py + ph + VERTICAL_PORT_GAP);
    wx = Math.round(px + (pw - nw) / 2);
    const gapX = 28;
    const preResolved = (layer.frames?.length ?? 0) > 0 ? resolveLayerGeometry(layer, measuredSizes) : null;
    const hiddenAtPort = resolveNodeFoldState(layer).hiddenNodeIds;
    const findBlockerAt = (lx: number, ty: number): NodeRect | null => {
      for (const n of layer.nodes) {
        if (hiddenAtPort.has(n.id)) continue;
        const raw = sizeOf(n);
        const w = Math.max(raw.w, DEFAULT_CARD_BOX.w);
        const h = raw.h;
        if (lx < n.x + w + gapX && lx + nw + gapX > n.x && ty < n.y + h + 16 && ty + nh + 16 > n.y) {
          return { left: n.x, top: n.y, right: n.x + w, bottom: n.y + h, w, h, cx: n.x + w / 2, cy: n.y + h / 2 };
        }
      }
      if (preResolved) {
        for (const [, fr] of preResolved.frameRects) {
          if (
            lx < fr.x + fr.w + gapX &&
            lx + nw + gapX > fr.x &&
            ty < fr.y + fr.h + LAYOUT_ROW_GAP &&
            ty + nh + LAYOUT_ROW_GAP > fr.y
          ) {
            return {
              left: fr.x,
              top: fr.y,
              right: fr.x + fr.w,
              bottom: fr.y + fr.h,
              w: fr.w,
              h: fr.h,
              cx: fr.x + fr.w / 2,
              cy: fr.y + fr.h / 2,
            };
          }
        }
      }
      return null;
    };
    let guard = layer.nodes.length + (layer.frames?.length ?? 0) + 4;
    while (guard-- > 0) {
      const blocker = findBlockerAt(wx, wy);
      if (!blocker) break;
      wx = Math.round(blocker.right + gapX);
    }
  }

  const newNode = makeEmptyCard(newId, wx, wy);
  layer.nodes.push(newNode);
  layer.edges.push({ id: createEdgeId(), from: parent.id, to: newId });
  expandStageFramesToFit(layer, measuredSizes);
  return newNode;
}
