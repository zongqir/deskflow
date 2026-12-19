import type { CanvasLayer, CardNode } from "../../shared/types.js";
import {
  DEFAULT_CARD_BOX,
  estimateCardBox,
  getStageFramePadTop,
  LAYOUT_COL_GAP,
  LAYOUT_COMPONENT_GAP,
  LAYOUT_COMPONENT_GAP_X,
  LAYOUT_ROW_GAP,
  LAYOUT_SUBTREE_EXTRA_GAP,
  resolveCardBox,
  STAGE_FRAME_MIN_H,
  STAGE_FRAME_MIN_W,
  STAGE_FRAME_PAD_BOTTOM,
  STAGE_FRAME_PAD_TOP,
  STAGE_FRAME_PAD_X,
  type CardBoxSize,
} from "./cardBox.js";
import {
  computeOrigBounds,
  layoutIsolatedGrid,
  nodeCenterX,
  packBlocksSpatially,
  SIDE_THRESHOLD_PX,
  type LayoutBlock,
  type LayoutEdge,
  type LocalLayoutResult,
} from "./layoutComponents.js";
import { detectStructuralTree, layoutPureTree } from "./treeLayout.js";
import { detectBilateralHub, layoutBilateralHub } from "./bilateralLayout.js";
import {
  ElkUnavailableError,
  layoutDagWithElk,
} from "./elkLayout.js";
import {
  layoutCompoundStagesWithElk,
  shouldUseCompoundStageLayout,
} from "./elkCompoundLayout.js";
import { buildFrameMap, isFrameHiddenByAncestor, isNodeHiddenByCollapsedFrame } from "./frameTree.js";
import { resolveLayerGeometry } from "./layerGeometry.js";
import {
  bodyIdForNode,
  findCollidingFrameBodyIds,
  resolveSpatialBodyCollisions,
} from "./spatialSeparation.js";
import {
  collectPinnedScope,
  refitAffectedStageFrames,
  resolvePinnedFrameCollisions,
  snapshotFrameMembers,
} from "./pinnedFrameLayout.js";
import { resolveSubsetExternalCollisions } from "./treeCollision.js";

export {
  DEFAULT_CARD_BOX,
  ElkUnavailableError,
  estimateCardBox,
  LAYOUT_COL_GAP,
  LAYOUT_COMPONENT_GAP,
  LAYOUT_COMPONENT_GAP_X,
  LAYOUT_ROW_GAP,
  LAYOUT_SUBTREE_EXTRA_GAP,
  resolveCardBox,
  type CardBoxSize,
};

async function layoutConnectedSubgraph(
  comp: CardNode[],
  compEdges: ReadonlyArray<LayoutEdge>,
  sizeOf: (id: string) => CardBoxSize,
  frameOf?: (id: string) => string | undefined
): Promise<LocalLayoutResult> {
  // Pure directed trees (including solid spanning trees with overlaid dashed references) stay synchronous
  const tree = detectStructuralTree(comp, compEdges, sizeOf, undefined, frameOf);
  if (tree) {
    return layoutPureTree(tree, sizeOf);
  }
  // Bilateral non-tree hub graphs (cycles, diamonds, cross-links around a center hub) preserve both sides
  const bilateral = detectBilateralHub(comp, compEdges, sizeOf);
  if (bilateral) {
    return layoutBilateralHub(bilateral, sizeOf, frameOf);
  }
  return layoutDagWithElk(comp, compEdges, sizeOf);
}

function buildShellAwareBlock(
  nodes: CardNode[],
  res: LocalLayoutResult,
  sizeOf: (id: string) => CardBoxSize,
  frameOf?: (id: string) => string | undefined
): LayoutBlock {
  const b = computeOrigBounds(nodes, sizeOf);
  let origMinX = b.minX;
  let origMaxX = b.maxX;
  let origMinY = b.minY;
  let origMaxY = b.maxY;
  let minL = 0;
  let minT = 0;
  let maxR = res.width;
  let maxB = res.height;

  if (frameOf) {
    for (const n of nodes) {
      if (!frameOf(n.id)) continue;
      const s = sizeOf(n.id);
      origMinX = Math.min(origMinX, n.x - STAGE_FRAME_PAD_X);
      origMaxX = Math.max(origMaxX, n.x + s.w + STAGE_FRAME_PAD_X);
      origMinY = Math.min(origMinY, n.y - STAGE_FRAME_PAD_TOP);
      origMaxY = Math.max(origMaxY, n.y + s.h + STAGE_FRAME_PAD_BOTTOM);
      const pos = res.positions.get(n.id);
      if (!pos) continue;
      minL = Math.min(minL, pos.x - STAGE_FRAME_PAD_X);
      minT = Math.min(minT, pos.y - STAGE_FRAME_PAD_TOP);
      maxR = Math.max(maxR, pos.x + s.w + STAGE_FRAME_PAD_X);
      maxB = Math.max(maxB, pos.y + s.h + STAGE_FRAME_PAD_BOTTOM);
    }
  }

  return {
    origMinX,
    origMaxX,
    origMinY,
    origMaxY,
    width: Math.max(res.width, maxR - minL),
    height: Math.max(res.height, maxB - minT),
    padLeft: Math.max(0, -minL),
    padTop: Math.max(0, -minT),
    positions: res.positions,
  };
}

/** Decompose a set of nodes + internal edges into connected components + isolated cards and lay each out */
async function buildBlocksForSubset(
  nodes: CardNode[],
  directedEdges: ReadonlyArray<LayoutEdge>,
  sizeOf: (id: string) => CardBoxSize,
  frameOf?: (id: string) => string | undefined
): Promise<LayoutBlock[]> {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const undirected = new Map<string, Set<string>>();
  for (const n of nodes) undirected.set(n.id, new Set());
  for (const e of directedEdges) {
    if (!nodeMap.has(e.from) || !nodeMap.has(e.to)) continue;
    undirected.get(e.from)!.add(e.to);
    undirected.get(e.to)!.add(e.from);
  }

  const visited = new Set<string>();
  const connectedComps: CardNode[][] = [];
  const isolated: CardNode[] = [];

  for (const n of nodes) {
    if (visited.has(n.id)) continue;
    const comp: CardNode[] = [];
    const queue = [n.id];
    visited.add(n.id);
    while (queue.length > 0) {
      const id = queue.shift()!;
      const node = nodeMap.get(id);
      if (node) comp.push(node);
      for (const nb of undirected.get(id) ?? []) {
        if (!visited.has(nb)) {
          visited.add(nb);
          queue.push(nb);
        }
      }
    }
    if (comp.length >= 2) connectedComps.push(comp);
    else if (comp.length === 1) isolated.push(comp[0]);
  }

  const blocks: LayoutBlock[] = [];
  for (const comp of connectedComps) {
    const compIds = new Set(comp.map((n) => n.id));
    const compEdges = directedEdges.filter((e) => compIds.has(e.from) && compIds.has(e.to));
    const res = await layoutConnectedSubgraph(comp, compEdges, sizeOf, frameOf);
    blocks.push(buildShellAwareBlock(comp, res, sizeOf, frameOf));
  }

  if (isolated.length > 0) {
    const res = layoutIsolatedGrid(isolated, sizeOf, connectedComps.length > 0);
    blocks.push(buildShellAwareBlock(isolated, res, sizeOf, frameOf));
  }

  return blocks;
}

/**
 * Automatically arrange cards into a clean, non-overlapping layout:
 * - Pure directed trees run synchronously via bottom-up subtree centering (zero elkjs load, 100% offline)
 * - General DAGs, cycles & multi-stage compound StageFrames run via lazy-loaded elkjs layered layout
 * - Preserves 2D side-by-side spatial zoning across independent components and self-contained StageFrames
 * - When `targetIds` is provided (partial/local layout), rearranges ONLY the selected cards anchored in place
 */
export async function autoLayoutLayer(
  layer: CanvasLayer,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>,
  targetIds?: ReadonlySet<string>,
  stageMembersOverride?: ReadonlyMap<string, string[]>
): Promise<boolean> {
  const isPartial = Boolean(targetIds && targetIds.size > 0 && targetIds.size < layer.nodes.length);
  const scopeNodes = isPartial
    ? layer.nodes.filter((n) => targetIds!.has(n.id))
    : layer.nodes;
  if (scopeNodes.length < 2 && !(stageMembersOverride && scopeNodes.length === 1 && (layer.frames?.length ?? 0) > 0)) {
    return false;
  }

  const allNodeMap = new Map<string, CardNode>();
  const sizeMap = new Map<string, CardBoxSize>();
  for (const n of layer.nodes) {
    allNodeMap.set(n.id, n);
    sizeMap.set(n.id, resolveCardBox(n, measuredSizes));
  }
  const sizeOf = (id: string): CardBoxSize => {
    const cached = sizeMap.get(id);
    if (cached) return cached;
    const node = allNodeMap.get(id);
    return node ? estimateCardBox(node) : DEFAULT_CARD_BOX;
  };
  const origScopeIdSet = new Set(scopeNodes.map((n) => n.id));

  const frameMembers = snapshotFrameMembers(layer, allNodeMap, sizeOf, stageMembersOverride);

  const { pinnedFrameIds, pinnedNodeIds } = collectPinnedScope(
    layer,
    isPartial,
    frameMembers,
    origScopeIdSet
  );
  const layoutNodes =
    !isPartial && pinnedNodeIds.size > 0
      ? scopeNodes.filter((n) => !pinnedNodeIds.has(n.id))
      : scopeNodes;
  if (layoutNodes.length === 0) return false;
  if (
    layoutNodes.length < 2 &&
    !(stageMembersOverride && layoutNodes.length === 1 && (layer.frames?.length ?? 0) > 0)
  ) {
    if (!isPartial && pinnedFrameIds.size > 0) {
      return resolvePinnedFrameCollisions(layer, pinnedFrameIds, (n) => sizeOf(n.id), frameMembers);
    }
    return false;
  }

  const scopeIdSet = new Set(layoutNodes.map((n) => n.id));
  const activeFrameMembers = new Map<string, string[]>();
  for (const [fid, members] of frameMembers) {
    if (!isPartial && pinnedFrameIds.has(fid)) continue;
    activeFrameMembers.set(fid, members);
  }
  const activeLayerForCompound: CanvasLayer =
    !isPartial && pinnedFrameIds.size > 0
      ? { ...layer, frames: (layer.frames ?? []).filter((f) => !pinnedFrameIds.has(f.id)) }
      : layer;

  const origBounds = computeOrigBounds(layoutNodes, sizeOf);
  const origCx = (origBounds.minX + origBounds.maxX) / 2;
  const origCy = (origBounds.minY + origBounds.maxY) / 2;

  // Deduplicate internal directed edges within the layout scope (solid wins over dashed on duplicate pair)
  const directedEdges: LayoutEdge[] = [];
  const edgeByPair = new Map<string, LayoutEdge>();
  for (const e of layer.edges) {
    if (e.from === e.to) continue;
    if (!scopeIdSet.has(e.from) || !scopeIdSet.has(e.to)) continue;
    const key = `${e.from}->${e.to}`;
    const existing = edgeByPair.get(key);
    if (!existing) {
      const entry: LayoutEdge = { from: e.from, to: e.to, ...(e.dashed ? { dashed: true } : {}) };
      edgeByPair.set(key, entry);
      directedEdges.push(entry);
    } else if (existing.dashed && !e.dashed) {
      delete existing.dashed;
    }
  }

  // Build node -> frame lookup from explicit/inferred frameMembers for shell-aware tree & block sizing
  const frameByNode = new Map<string, string>();
  for (const [fid, members] of activeFrameMembers) {
    for (const id of members) {
      if (!frameByNode.has(id)) frameByNode.set(id, fid);
    }
  }
  const frameOf = frameByNode.size > 0 ? (id: string) => frameByNode.get(id) : undefined;

  let placed: Map<string, { x: number; y: number }>;
  let compoundFrameRects: Map<string, { x: number; y: number; w: number; h: number }> | null = null;
  if (
    !isPartial &&
    shouldUseCompoundStageLayout(
      activeLayerForCompound,
      activeFrameMembers,
      directedEdges,
      Boolean(stageMembersOverride)
    )
  ) {
    const compound = await layoutCompoundStagesWithElk(
      activeLayerForCompound,
      layoutNodes,
      activeFrameMembers,
      directedEdges,
      sizeOf
    );
    placed = compound.positions;
    compoundFrameRects = compound.frameRects;
  } else {
    const blocks: LayoutBlock[] = [];
    const claimedNodeIds = new Set<string>();

    // During full-layer layout, keep EVERY self-contained unlocked StageFrame cohesive & padded
    if (!isPartial && (layer.frames?.length ?? 0) > 0) {
      for (const f of layer.frames ?? []) {
        if (pinnedFrameIds.has(f.id) || f.collapsed || isFrameHiddenByAncestor(f.id, buildFrameMap(layer.frames))) continue;
        const members = activeFrameMembers.get(f.id);
        if (!members || members.length === 0) continue;
        if (members.some((id) => claimedNodeIds.has(id))) continue;
        const memberSet = new Set(members);
        const hasExternalEdge = directedEdges.some(
          (e) => memberSet.has(e.from) !== memberSet.has(e.to)
        );
        if (hasExternalEdge) continue;

        const memberNodes = members
          .map((id) => allNodeMap.get(id))
          .filter((n): n is CardNode => Boolean(n));
        const internalEdges = directedEdges.filter(
          (e) => memberSet.has(e.from) && memberSet.has(e.to)
        );
        const innerBlocks = await buildBlocksForSubset(memberNodes, internalEdges, sizeOf);
        const packedInner = packBlocksSpatially(innerBlocks);
        const b = computeOrigBounds(memberNodes, sizeOf);

        const padTop = getStageFramePadTop(f);
        blocks.push({
          origMinX: Math.min(f.x, b.minX - STAGE_FRAME_PAD_X),
          origMaxX: Math.max(f.x + f.w, b.maxX + STAGE_FRAME_PAD_X),
          origMinY: Math.min(f.y, b.minY - padTop),
          origMaxY: Math.max(f.y + f.h, b.maxY + STAGE_FRAME_PAD_BOTTOM),
          width: Math.max(STAGE_FRAME_MIN_W, packedInner.totalW + STAGE_FRAME_PAD_X * 2),
          height: Math.max(
            STAGE_FRAME_MIN_H,
            packedInner.totalH + padTop + STAGE_FRAME_PAD_BOTTOM
          ),
          padLeft: STAGE_FRAME_PAD_X,
          padTop,
          positions: packedInner.placed,
        });
        for (const id of members) claimedNodeIds.add(id);
      }
    }

    const remainingNodes = layoutNodes.filter((n) => !claimedNodeIds.has(n.id));
    if (remainingNodes.length > 0) {
      const remainingIds = new Set(remainingNodes.map((n) => n.id));
      const remainingEdges = directedEdges.filter(
        (e) => remainingIds.has(e.from) && remainingIds.has(e.to)
      );
      blocks.push(...(await buildBlocksForSubset(remainingNodes, remainingEdges, sizeOf, frameOf)));
    }

    placed = packBlocksSpatially(blocks).placed;
  }

  const frameByIdAll = buildFrameMap(layer.frames);
  let newMinX = Infinity, newMaxX = -Infinity, newMinY = Infinity, newMaxY = -Infinity;
  const extendBox = (x: number, y: number, w: number, h: number) => {
    newMinX = Math.min(newMinX, x);
    newMaxX = Math.max(newMaxX, x + w);
    newMinY = Math.min(newMinY, y);
    newMaxY = Math.max(newMaxY, y + h);
  };
  for (const n of layoutNodes) {
    if (compoundFrameRects && isNodeHiddenByCollapsedFrame(n, frameByIdAll)) continue;
    const pos = placed.get(n.id);
    if (pos) { const s = sizeOf(n.id); extendBox(pos.x, pos.y, s.w, s.h); }
  }
  if (compoundFrameRects) {
    for (const [fid, rect] of compoundFrameRects) {
      if (!isFrameHiddenByAncestor(fid, frameByIdAll)) extendBox(rect.x, rect.y, rect.w, rect.h);
    }
  }
  if (!Number.isFinite(newMinX)) {
    for (const n of layoutNodes) {
      const pos = placed.get(n.id);
      if (pos) { const s = sizeOf(n.id); extendBox(pos.x, pos.y, s.w, s.h); }
    }
  }

  let shiftX = origCx - (newMinX + newMaxX) / 2;
  if (isPartial) {
    const countFlow = (edgesSubset: ReadonlyArray<LayoutEdge>) => {
      let leftFlow = 0;
      let rightFlow = 0;
      for (const e of edgesSubset) {
        const fa = allNodeMap.get(e.from);
        const ta = allNodeMap.get(e.to);
        if (!fa || !ta) continue;
        const dx = nodeCenterX(ta, sizeOf) - nodeCenterX(fa, sizeOf);
        if (dx < -SIDE_THRESHOLD_PX) leftFlow += 1;
        else if (dx > SIDE_THRESHOLD_PX) rightFlow += 1;
      }
      return { leftFlow, rightFlow };
    };
    const solidEdges = directedEdges.filter((e) => !e.dashed);
    const primary = solidEdges.length > 0 ? countFlow(solidEdges) : { leftFlow: 0, rightFlow: 0 };
    const { leftFlow, rightFlow } =
      primary.leftFlow + primary.rightFlow > 0 ? primary : countFlow(directedEdges);
    if (leftFlow > 0 && rightFlow === 0) {
      shiftX = origBounds.maxX - newMaxX;
    } else if (leftFlow === 0) {
      shiftX = origBounds.minX - newMinX;
    }
  }
  const shiftY = origCy - (newMinY + newMaxY) / 2;

  for (const n of layoutNodes) {
    const pos = placed.get(n.id);
    if (!pos) continue;
    n.x = Math.round(pos.x + shiftX);
    n.y = Math.round(pos.y + shiftY);
  }

  // Clear stale manual bends & explicit port locks only on edges inside the layout scope
  for (const e of layer.edges) {
    if (!scopeIdSet.has(e.from) || !scopeIdSet.has(e.to)) continue;
    if (e.bend) delete e.bend;
    if (e.fromSide) delete e.fromSide;
    if (e.toSide) delete e.toSide;
  }

  refitAffectedStageFrames(
    layer,
    allNodeMap,
    sizeOf,
    activeFrameMembers,
    scopeIdSet,
    pinnedFrameIds,
    isPartial,
    shiftX,
    shiftY,
    compoundFrameRects
  );

  if (isPartial) {
    const afterResolved = resolveLayerGeometry(layer, measuredSizes);
    resolveSubsetExternalCollisions(layer, scopeIdSet, (n) => sizeOf(n.id), afterResolved.frameRects);
    if ((layer.frames?.length ?? 0) > 0) {
      const movedBodies = new Set<string>(layoutNodes.map((n) => bodyIdForNode(n, frameByNode, frameByIdAll)));
      const lockedBodies = new Set<string>(Array.from(pinnedFrameIds, (id) => `frame:${id}`));
      resolveSpatialBodyCollisions(layer, movedBodies, (n) => sizeOf(n.id), {
        lockUpper: false,
        lockedBodyIds: lockedBodies.size > 0 ? lockedBodies : undefined,
        frameMembershipOverride: frameMembers,
      });
    }
    if (pinnedFrameIds.size > 0) {
      resolvePinnedFrameCollisions(layer, pinnedFrameIds, (n) => sizeOf(n.id), frameMembers);
    }
  } else {
    if ((layer.frames?.length ?? 0) > 0) {
      const collidingFrames = findCollidingFrameBodyIds(
        layer,
        (n) => sizeOf(n.id),
        undefined,
        undefined,
        frameMembers
      );
      for (const pid of pinnedFrameIds) collidingFrames.delete(`frame:${pid}`);
      if (collidingFrames.size > 0) {
        const lockedBodies = new Set<string>(Array.from(pinnedFrameIds, (id) => `frame:${id}`));
        resolveSpatialBodyCollisions(layer, collidingFrames, (n) => sizeOf(n.id), {
          lockUpper: true,
          lockedBodyIds: lockedBodies.size > 0 ? lockedBodies : undefined,
          frameMembershipOverride: frameMembers,
        });
      }
    }
    if (pinnedFrameIds.size > 0) {
      resolvePinnedFrameCollisions(layer, pinnedFrameIds, (n) => sizeOf(n.id), frameMembers);
    }
  }

  return true;
}
