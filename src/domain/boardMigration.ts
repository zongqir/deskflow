import type { Board, CanvasLayer, CardNode } from "../../shared/types.js";
import { normalizeFlowState } from "../../shared/orbSpecs.js";
import { BOARD_SCHEMA_VERSION, estimateCardBox, resolveCardBox, sanitizeLayerOwnership, type CardBoxSize } from "./cardBox.js";
import { buildFrameMap, isFrameHiddenByAncestor, sortFramesParentFirst } from "./frameTree.js";
import { detectPureDirectedTree, layoutPureTree } from "./treeLayout.js";

/**
 * Materialize explicit `n.frameId` on legacy layers that have StageFrames but zero explicit `frameId`s,
 * preventing the first explicit `frameId` write from silently orphaning all other existing frames.
 * Invoked once at the migration ingress boundary so runtime paths stay 100% explicit.
 */
export function materializeImplicitFrameIds(
  layer: CanvasLayer,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>
): boolean {
  const frames = sortFramesParentFirst(layer.frames);
  if (frames.length === 0) return false;
  if (layer.nodes.some((n) => Boolean(n.frameId))) return false;
  const frameById = buildFrameMap(frames);
  let mutated = false;
  for (const n of layer.nodes) {
    const s = resolveCardBox(n, measuredSizes);
    const cx = n.x + s.w / 2;
    const cy = n.y + s.h / 2;
    for (let i = frames.length - 1; i >= 0; i--) {
      const f = frames[i];
      if (isFrameHiddenByAncestor(f.id, frameById)) continue;
      if (cx >= f.x && cx <= f.x + f.w && cy >= f.y && cy <= f.y + f.h) {
        n.frameId = f.id;
        mutated = true;
        break;
      }
    }
  }
  return mutated;
}

function materializeLegacyFramesRecursive(layer: CanvasLayer): boolean {
  let mutated = materializeImplicitFrameIds(layer);
  for (const n of layer.nodes) {
    if (n.children && (n.children.nodes.length > 0 || (n.children.frames?.length ?? 0) > 0)) {
      if (materializeLegacyFramesRecursive(n.children)) mutated = true;
    }
  }
  return mutated;
}

interface LegacyTreeFields {
  parentId?: string;
  branchSide?: string;
  order?: number;
  branchEdge?: { label?: string; dashed?: boolean; routing?: "curve" | "ortho" };
  clarity?: string;
}

/** Losslessly convert any stale legacy `parentId` fields (e.g. from offline localStorage) into plain EdgeItems */
function flattenLegacyParentIdsInLayer(layer: CanvasLayer): boolean {
  let mutated = false;
  const nodeIds = new Set(layer.nodes.map((n) => n.id));
  const existingPairs = new Set(layer.edges.map((e) => `${e.from}->${e.to}`));

  for (const n of layer.nodes) {
    const raw = n as CardNode & LegacyTreeFields;
    if (raw.parentId) {
      if (raw.parentId !== n.id && nodeIds.has(raw.parentId)) {
        const key = `${raw.parentId}->${n.id}`;
        if (!existingPairs.has(key)) {
          existingPairs.add(key);
          layer.edges.push({
            id: `e-mig-${raw.parentId}-${n.id}`,
            from: raw.parentId,
            to: n.id,
            ...(raw.branchEdge?.label ? { label: raw.branchEdge.label } : {}),
            ...(raw.branchEdge?.dashed ? { dashed: true } : {}),
            ...(raw.branchEdge?.routing ? { routing: raw.branchEdge.routing } : {}),
          });
        }
      }
      delete raw.parentId;
      mutated = true;
    }
    if (raw.branchSide !== undefined) {
      delete raw.branchSide;
      mutated = true;
    }
    if (raw.order !== undefined) {
      delete raw.order;
      mutated = true;
    }
    if (raw.branchEdge !== undefined) {
      delete raw.branchEdge;
      mutated = true;
    }
    if (raw.clarity !== undefined || !n.flow) {
      n.flow = normalizeFlowState(n.flow ?? raw.clarity);
      delete raw.clarity;
      mutated = true;
    }
    if (n.weight === -1 && n.flow === "active") {
      n.flow = "none";
      mutated = true;
    }
    if (n.children && (n.children.nodes.length > 0 || (n.children.frames?.length ?? 0) > 0)) {
      if (flattenLegacyParentIdsInLayer(n.children)) mutated = true;
    }
  }
  return mutated;
}

function alignCleanV1PureTreesInPlace(layer: CanvasLayer): void {
  if (layer.edges.length === 0) return;
  const nodeMap = new Map(layer.nodes.map((n) => [n.id, n]));
  const adj = new Map<string, Set<string>>();
  for (const n of layer.nodes) adj.set(n.id, new Set());
  for (const e of layer.edges) {
    if (!nodeMap.has(e.from) || !nodeMap.has(e.to)) continue;
    adj.get(e.from)!.add(e.to);
    adj.get(e.to)!.add(e.from);
  }
  const visited = new Set<string>();
  for (const n of layer.nodes) {
    if (visited.has(n.id)) continue;
    const comp: CardNode[] = [];
    const queue = [n.id];
    visited.add(n.id);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const node = nodeMap.get(cur);
      if (node) comp.push(node);
      for (const nb of adj.get(cur) ?? []) {
        if (!visited.has(nb)) {
          visited.add(nb);
          queue.push(nb);
        }
      }
    }
    if (comp.length < 2) continue;
    const compIds = new Set(comp.map((c) => c.id));
    const compEdges = layer.edges.filter((e) => compIds.has(e.from) && compIds.has(e.to));
    if (compEdges.some((e) => Boolean(e.bend || e.fromSide || e.toSide))) continue;
    const tree = detectPureDirectedTree(comp, compEdges);
    if (!tree) continue;
    const root = nodeMap.get(tree.rootId)!;
    const origX = root.x;
    const origY = root.y;
    const laid = layoutPureTree(tree, (id) => {
      const cn = nodeMap.get(id);
      return cn ? estimateCardBox(cn) : { w: 120, h: 48 };
    });
    const laidRoot = laid.positions.get(tree.rootId) ?? { x: 0, y: 0 };
    const dx = origX - laidRoot.x;
    const dy = origY - laidRoot.y;
    for (const c of comp) {
      const p = laid.positions.get(c.id);
      if (p) {
        c.x = Math.round(p.x + dx);
        c.y = Math.round(p.y + dy);
      }
    }
  }
}

function migrateLayerV1ToV2InPlace(layer: CanvasLayer): void {
  const frames = layer.frames ?? [];
  for (const n of layer.nodes) {
    if (!n.frameId && frames.length > 0) {
      const hit = frames.find(
        (f) => n.x >= f.x && n.x <= f.x + f.w && n.y >= f.y && n.y <= f.y + f.h
      );
      if (hit) n.frameId = hit.id;
    }
    const box = estimateCardBox(n);
    n.x = Math.round(n.x - box.w / 2);
    n.y = Math.round(n.y - box.h / 2);
    if (n.children && (n.children.nodes.length > 0 || (n.children.frames?.length ?? 0) > 0)) {
      migrateLayerV1ToV2InPlace(n.children);
    }
  }
  flattenLegacyParentIdsInLayer(layer);
  alignCleanV1PureTreesInPlace(layer);
  sanitizeLayerOwnership(layer);
}

function hasAnyLegacyTreeFields(layer: CanvasLayer): boolean {
  for (const n of layer.nodes) {
    const raw = n as CardNode & LegacyTreeFields;
    if (
      raw.parentId !== undefined ||
      raw.branchSide !== undefined ||
      raw.order !== undefined ||
      raw.branchEdge !== undefined ||
      raw.clarity !== undefined ||
      !n.flow ||
      (n.weight === -1 && n.flow === "active")
    ) {
      return true;
    }
    if (n.children && n.children.nodes.length > 0 && hasAnyLegacyTreeFields(n.children)) {
      return true;
    }
  }
  return false;
}

const verifiedV2Boards = new WeakSet<Board>();

/**
 * Idempotent v1 -> v2 single-track board migration:
 * - Converts legacy center-anchored (x, y) to canonical top-left (x, y) and backfills explicit frameId.
 * - Losslessly flattens any legacy `parentId` links from older caches into unified EdgeItems.
 */
export function migrateBoardToV2(board: Board): Board {
  if (verifiedV2Boards.has(board)) return board;
  const needsV1Migration = board.schemaVersion !== BOARD_SCHEMA_VERSION;
  const needsLegacyFlatten = hasAnyLegacyTreeFields(board.root);
  if (!needsV1Migration && !needsLegacyFlatten) {
    verifiedV2Boards.add(board);
    return board;
  }
  const cloned = structuredClone(board);
  if (needsV1Migration) {
    migrateLayerV1ToV2InPlace(cloned.root);
    materializeLegacyFramesRecursive(cloned.root);
    cloned.schemaVersion = BOARD_SCHEMA_VERSION;
  } else {
    flattenLegacyParentIdsInLayer(cloned.root);
    sanitizeLayerOwnership(cloned.root);
  }
  verifiedV2Boards.add(cloned);
  return cloned;
}
